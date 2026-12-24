import {beforeEach, describe, expect, it} from "vitest";
import {Express} from "express";
import {Agent} from "supertest";
import {UserAuthState} from "@shared/types/user";
import {advanceClock, agentFor, createOwnerContext, del, postJson, putJson, signIn, totp} from "./helpers";
import type {FakePrisma} from "./fakePrisma";

const OWNER_PASSWORD = "owner-secret-password";
const ADMIN_PASSWORD = "admin-secret-password";
const MEMBER_PASSWORD = "member-secret-pass";

// Each test starts from a fresh database with only the owner.
describe("user management", () => {
    let app: Express;
    let prisma: FakePrisma;
    let owner: Agent;

    beforeEach(async () => {
        ({app, prisma, owner} = await createOwnerContext({}, "owner", OWNER_PASSWORD));
    });

    async function createUser(username: string, password: string, roles: string[] = []): Promise<number> {
        const res = await postJson(owner, "/api/users", {currentPassword: OWNER_PASSWORD, username, password, roles});
        expect(res.status, JSON.stringify(res.body)).toBe(201);
        return res.body.data.user.id;
    }

    async function login(username: string, password: string): Promise<Agent> {
        const agent = agentFor(app);
        const {res} = await signIn(agent, username, password);
        expect(res.body.data.authState).toBe(UserAuthState.AUTHENTICATED);
        return agent;
    }

    async function issueKey(agent: Agent, password: string, name = "CI"): Promise<string> {
        const res = await postJson(agent, "/api/account/tokens", {password, name, fullAccess: true, roles: [], expiresAt: null, idleDays: null});
        expect(res.status).toBe(201);
        return res.body.data.token;
    }

    it("lets an owner create users without handing out access tokens", async () => {
        const res = await postJson(owner, "/api/users", {currentPassword: OWNER_PASSWORD, username: "admin", password: ADMIN_PASSWORD, roles: ["admin"]});

        expect(res.status).toBe(201);
        expect(res.body.data.user.roles).toContain("admin");
        expect(res.body.data.token).toBeUndefined();

        // Users create their own tokens
        const key = await issueKey(await login("admin", ADMIN_PASSWORD), ADMIN_PASSWORD);
        expect(key).toMatch(/^toto_/);

        const memberRes = await postJson(owner, "/api/users", {currentPassword: OWNER_PASSWORD, username: "member", password: MEMBER_PASSWORD, roles: []});
        expect(memberRes.status).toBe(201);
    });

    it("rejects duplicate usernames", async () => {
        await createUser("admin", ADMIN_PASSWORD, ["admin"]);
        const res = await postJson(owner, "/api/users", {currentPassword: OWNER_PASSWORD, username: "admin", password: "another-password", roles: []});

        expect(res.status).toBe(409);
    });

    it("treats usernames that differ only in case as duplicates (utf8mb4_unicode_ci)", async () => {
        await createUser("alice", MEMBER_PASSWORD);
        const res = await postJson(owner, "/api/users", {currentPassword: OWNER_PASSWORD, username: "ALICE", password: "another-password", roles: []});

        expect(res.status).toBe(409);
        expect(res.body.code).toBe("USERNAME_TAKEN");
    });

    it("lists users without exposing secrets", async () => {
        await createUser("admin", ADMIN_PASSWORD, ["admin"]);
        await createUser("member", MEMBER_PASSWORD);
        // Give the admin a key and the owner has a TOTP secret, so every secret column is set
        await issueKey(await login("admin", ADMIN_PASSWORD), ADMIN_PASSWORD);

        const res = await owner.get("/api/users");

        expect(res.status).toBe(200);
        const usernames = res.body.data.users.map((user: {username: string}) => user.username);
        expect(usernames).toEqual(expect.arrayContaining(["owner", "admin", "member"]));
        for (const user of res.body.data.users) {
            expect(user.password).toBeUndefined();
            expect(user.tokens).toBeUndefined();
            expect(user.otpSecret).toBeUndefined();
            expect(user.otpLastUsedStep).toBeUndefined();
        }
        // The query itself selects no secret columns
        const listing = prisma.$fake.calls.filter(call => call.model === "user" && call.operation === "findMany").at(-1);
        expect(Object.keys((listing?.args as {select: object}).select).sort()).toEqual(["createdAt", "id", "otpEnabled", "roles", "username"]);
    });

    it("denies user management to non-admin users", async () => {
        await createUser("member", MEMBER_PASSWORD);
        const member = await login("member", MEMBER_PASSWORD);

        const res = await member.get("/api/users");
        expect(res.status).toBe(403);
    });

    it("authenticates API clients via hashed Bearer tokens", async () => {
        await createUser("admin", ADMIN_PASSWORD, ["admin"]);
        const key = await issueKey(await login("admin", ADMIN_PASSWORD), ADMIN_PASSWORD);

        const ok = await agentFor(app).get("/api/users").set("Authorization", `Bearer ${key}`);
        expect(ok.status).toBe(200);

        const bad = await agentFor(app).get("/api/users").set("Authorization", "Bearer not-a-real-key");
        expect(bad.status).toBe(401);
    });

    it("deletes one access token and keeps the others", async () => {
        await createUser("admin", ADMIN_PASSWORD, ["admin"]);
        const admin = await login("admin", ADMIN_PASSWORD);
        const oldKey = await issueKey(admin, ADMIN_PASSWORD, "old");

        const denied = await postJson(admin, "/api/account/tokens", {password: "wrong-password", name: "x", fullAccess: true, roles: [], expiresAt: null, idleDays: null});
        expect(denied.status).toBe(403);

        const newKey = await issueKey(admin, ADMIN_PASSWORD, "new");
        const old = (await admin.get("/api/account")).body.data.tokens.find((token: {name: string}) => token.name === "old");
        expect((await del(admin, `/api/account/tokens/${old.id}`)).status).toBe(200);
        expect((await del(admin, `/api/account/tokens/${old.id}`)).body.code).toBe("TOKEN_NOT_FOUND");

        const viaOld = await agentFor(app).get("/api/users").set("Authorization", `Bearer ${oldKey}`);
        expect(viaOld.status).toBe(401);

        const viaNew = await agentFor(app).get("/api/users").set("Authorization", `Bearer ${newKey}`);
        expect(viaNew.status).toBe(200);
    });

    it("changes the password with confirmation and invalidates the old one", async () => {
        await createUser("member", MEMBER_PASSWORD);
        const member = await login("member", MEMBER_PASSWORD);

        const denied = await postJson(member, "/api/account/password", {currentPassword: "wrong-password", newPassword: "brand-new-password"});
        expect(denied.status).toBe(403);

        const ok = await postJson(member, "/api/account/password", {currentPassword: MEMBER_PASSWORD, newPassword: "brand-new-password"});
        expect(ok.status).toBe(200);

        const freshAgent = agentFor(app);
        const failed = await postJson(freshAgent, "/api/auth/login", {username: "member", password: MEMBER_PASSWORD});
        expect(failed.body.data.user).toBeNull();

        const success = await postJson(freshAgent, "/api/auth/login", {username: "member", password: "brand-new-password"});
        expect(success.body.data.authState).toBe(UserAuthState.AUTHENTICATED);
    });

    it("enrolls and disables MFA with password + token confirmation", async () => {
        await createUser("member", MEMBER_PASSWORD);
        const member = await login("member", MEMBER_PASSWORD);

        const start = await postJson(member, "/api/account/mfa/start", {password: MEMBER_PASSWORD});
        expect(start.status).toBe(200);
        const secret = start.body.data.key;

        const verify = await postJson(member, "/api/account/mfa/verify", {token: totp(secret)});
        expect(verify.status).toBe(200);

        const again = await postJson(member, "/api/account/mfa/start", {password: MEMBER_PASSWORD});
        expect(again.status).toBe(409);

        // Move to the next TOTP step so the disable token isn't a replay
        advanceClock(31_000);

        const disable = await postJson(member, "/api/account/mfa/disable", {password: MEMBER_PASSWORD, token: totp(secret)});
        expect(disable.status).toBe(200);
    });

    it("makes a new admin enroll MFA at the first sign-in and keeps it required", async () => {
        await createUser("admin", ADMIN_PASSWORD, ["admin"]);
        const admin = agentFor(app);

        const login = await postJson(admin, "/api/auth/login", {username: "admin", password: ADMIN_PASSWORD});
        expect(login.body.data).toMatchObject({user: null, authState: UserAuthState.MFA_SETUP, qrCode: expect.stringMatching(/^data:image\/png/)});
        const secret: string = login.body.data.key;
        // Not signed in yet: the pending enrollment grants nothing
        expect((await admin.get("/api/account")).status).toBe(401);
        expect((await admin.get("/api/auth/me")).body.data.authState).toBe(UserAuthState.LOGIN);

        const wrong = await postJson(admin, "/api/auth/login/enroll", {token: totp(secret) === "000000" ? "111111" : "000000"});
        expect(wrong.body.data).toEqual({user: null, authState: UserAuthState.MFA_SETUP});

        const enrolled = await postJson(admin, "/api/auth/login/enroll", {token: totp(secret)});
        expect(enrolled.body.data.authState).toBe(UserAuthState.AUTHENTICATED);
        expect((await admin.get("/api/account")).body.data.account.otpEnabled).toBe(true);

        // The next sign-in asks for the code, and MFA can't be turned off
        advanceClock(31_000);
        const disable = await postJson(admin, "/api/account/mfa/disable", {password: ADMIN_PASSWORD, token: totp(secret)});
        expect(disable.status).toBe(403);
        expect(disable.body.code).toBe("MFA_REQUIRED");

        const next = await postJson(agentFor(app), "/api/auth/login", {username: "admin", password: ADMIN_PASSWORD});
        expect(next.body.data.authState).toBe(UserAuthState.OTP);
    });

    it("rate-limits enrollment codes like sign-in codes", async () => {
        await createUser("admin", ADMIN_PASSWORD, ["admin"]);
        const admin = agentFor(app);
        const login = await postJson(admin, "/api/auth/login", {username: "admin", password: ADMIN_PASSWORD});
        const wrong = totp(login.body.data.key) === "000000" ? "111111" : "000000";

        const statuses: number[] = [];
        for (let attempt = 0; attempt < 6; attempt++) {
            statuses.push((await postJson(admin, "/api/auth/login/enroll", {token: wrong})).status);
        }
        expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]);
        expect(statuses[5]).toBe(429);
    });

    it("rejects enrollment without a pending admin login", async () => {
        const res = await postJson(agentFor(app), "/api/auth/login/enroll", {token: "123456"});
        expect(res.status).toBe(401);
        expect(res.body.code).toBe("MFA_NOT_PENDING");
    });

    it("stops authenticating an admin whose MFA is off (existing sessions and access tokens)", async () => {
        await createUser("member", MEMBER_PASSWORD);
        const member = await login("member", MEMBER_PASSWORD);
        const key = await issueKey(member, MEMBER_PASSWORD);

        // Promoted outside the API (e.g. in the database): MFA is now required
        const user = await prisma.user.findUnique({where: {username: "member"}, select: {id: true}});
        const adminRole = await prisma.role.findUnique({where: {name: "admin"}});
        await prisma.userRole.create({data: {userId: user!.id, roleId: adminRole!.id}});

        expect((await member.get("/api/account")).status).toBe(401);
        expect((await agentFor(app).get("/api/account").set("Authorization", `Bearer ${key}`)).status).toBe(401);
    });

    it("protects against self-deletion and owner deletion", async () => {
        const memberId = await createUser("member", MEMBER_PASSWORD);
        const users = await owner.get("/api/users");
        const ownerId = users.body.data.users.find((user: {username: string}) => user.username === "owner").id;

        const self = await del(owner, `/api/users/${ownerId}`, {currentPassword: OWNER_PASSWORD});
        expect(self.status).toBe(400);

        const missing = await del(owner, "/api/users/9999", {currentPassword: OWNER_PASSWORD});
        expect(missing.status).toBe(404);

        const deleted = await del(owner, `/api/users/${memberId}`, {currentPassword: OWNER_PASSWORD});
        expect(deleted.status).toBe(200);
    });

    it("changes another user's roles with password confirmation", async () => {
        const memberId = await createUser("member", MEMBER_PASSWORD);
        const member = await login("member", MEMBER_PASSWORD);
        expect((await member.get("/api/users")).status).toBe(403);

        const wrong = await putJson(owner, `/api/users/${memberId}/roles`, {currentPassword: "wrong-password-123", roles: ["admin"]});
        expect(wrong.status).toBe(403);

        const unknown = await putJson(owner, `/api/users/${memberId}/roles`, {currentPassword: OWNER_PASSWORD, roles: ["nope"]});
        expect(unknown.status).toBe(400);

        const promoted = await putJson(owner, `/api/users/${memberId}/roles`, {currentPassword: OWNER_PASSWORD, roles: ["admin", "admin"]});
        expect(promoted.status, JSON.stringify(promoted.body)).toBe(200);
        expect(promoted.body.data.user.roles).toEqual(["admin"]);

        // The promoted session is now an admin without MFA, so it stops authenticating until it enrolls.
        expect((await member.get("/api/users")).status).toBe(401);

        const demoted = await putJson(owner, `/api/users/${memberId}/roles`, {currentPassword: OWNER_PASSWORD, roles: []});
        expect(demoted.body.data.user.roles).toEqual([]);
        const listed = await owner.get("/api/users");
        expect(listed.body.data.users.find((user: {id: number}) => user.id === memberId).roles).toEqual([]);
    });

    it("keeps admins from changing admins, owners and themselves", async () => {
        const adminId = await createUser("admin", ADMIN_PASSWORD, ["admin"]);
        const otherAdminId = await createUser("other-admin", ADMIN_PASSWORD, ["admin"]);
        const memberId = await createUser("member", MEMBER_PASSWORD);
        const ownerId = (await owner.get("/api/users")).body.data.users.find((user: {username: string}) => user.username === "owner").id;
        const admin = agentFor(app);
        await signIn(admin, "admin", ADMIN_PASSWORD);

        const change = (id: number, roles: string[]) => putJson(admin, `/api/users/${id}/roles`, {currentPassword: ADMIN_PASSWORD, roles});
        expect((await change(adminId, [])).body.code).toBe("CANNOT_CHANGE_OWN_ROLES");
        expect((await change(otherAdminId, [])).body.code).toBe("USER_PROTECTED");
        expect((await change(ownerId, [])).body.code).toBe("USER_PROTECTED");
        expect((await change(memberId, ["admin"])).body.code).toBe("ROLE_NOT_GRANTABLE");
        expect((await change(9999, [])).status).toBe(404);
        expect((await putJson(admin, "/api/users/0x1/roles", {currentPassword: ADMIN_PASSWORD, roles: []})).status).toBe(400);
    });

    it("requires MFA for app roles listed in security.mfaRoles", async () => {
        ({app, owner} = await createOwnerContext({roles: ["docker-admin", "viewer"], security: {mfaRoles: ["docker-admin"]}}, "owner", OWNER_PASSWORD));
        const users = await owner.get("/api/users");
        expect(users.body.data.mfaRoles).toEqual(["owner", "admin", "docker-admin"]);

        await createUser("ops", MEMBER_PASSWORD, ["docker-admin"]);
        await createUser("reader", MEMBER_PASSWORD, ["viewer"]);

        const ops = agentFor(app);
        const pending = await postJson(ops, "/api/auth/login", {username: "ops", password: MEMBER_PASSWORD});
        expect(pending.body.data.authState).toBe(UserAuthState.MFA_SETUP);
        const enrolled = await postJson(ops, "/api/auth/login/enroll", {token: totp(pending.body.data.key)});
        expect(enrolled.body.data.authState).toBe(UserAuthState.AUTHENTICATED);
        expect((await ops.get("/api/account")).body.data.account).toMatchObject({otpEnabled: true, mfaRequired: true});

        advanceClock(31_000);
        const disable = await postJson(ops, "/api/account/mfa/disable", {password: MEMBER_PASSWORD, token: totp(pending.body.data.key)});
        expect(disable.body.code).toBe("MFA_REQUIRED");

        const reader = await login("reader", MEMBER_PASSWORD);
        expect((await reader.get("/api/account")).body.data.account.mfaRequired).toBe(false);
    });
});
