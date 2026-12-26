import {beforeAll, beforeEach, describe, expect, it} from "vitest";
import request from "supertest";
import type {Express} from "express";
import type {Agent} from "supertest";
import {advanceClock, agentFor, del, issueToken, postJson, putJson} from "../helpers";
import type {Server} from "toto-stack";
import {createUserVia, fakePrisma, loginAgent, serverWithOwner, sleep} from "./support";

const ADMIN_PASSWORD = "admin-password-123";
const ALICE_PASSWORD = "alice-password-123";
const DAY = 24 * 60 * 60 * 1000;

describe("role granting (H1)", () => {
    let app: Express;
    let owner: Agent;
    let admin: Agent;

    beforeEach(async () => {
        ({app, owner} = await serverWithOwner({roles: ["editor"]}));
        await createUserVia(owner, "admin", ADMIN_PASSWORD, ["admin"]);
        admin = await loginAgent(app, "admin", ADMIN_PASSWORD);
    });

    it("an admin cannot create an owner or an admin", async () => {
        for (const roles of [["owner"], ["admin"], ["editor", "admin"]]) {
            const res = await postJson(admin, "/api/users", {currentPassword: ADMIN_PASSWORD, username: `x-${roles.join("-")}`, password: "some-password-123", roles});
            expect(res.status).toBe(403);
            expect(res.body.code).toBe("ROLE_NOT_GRANTABLE");
        }
        expect((await fakePrisma.user.findMany()).map(user => user.username).sort()).toEqual(["admin", "owner"]);
    });

    it("an admin can grant app roles; an owner can grant admin", async () => {
        const editor = await postJson(admin, "/api/users", {currentPassword: ADMIN_PASSWORD, username: "ed", password: "editor-password-1", roles: ["editor", "editor"]});
        expect(editor.status).toBe(201);
        expect(editor.body.data.user.roles).toEqual(["editor"]);

        const second = await postJson(owner, "/api/users", {currentPassword: "owner-password-123", username: "admin2", password: ADMIN_PASSWORD, roles: ["admin"]});
        expect(second.status).toBe(201);
    });

    it("rejects unknown roles", async () => {
        const res = await postJson(owner, "/api/users", {currentPassword: "owner-password-123", username: "ghost", password: "ghost-password-1", roles: ["superuser"]});
        expect(res.status).toBe(400);
    });

    it("admins cannot delete owners or admins; owners can delete admins", async () => {
        await createUserVia(admin, "ed", "editor-password-1", ["editor"], ADMIN_PASSWORD);
        await createUserVia(owner, "admin2", ADMIN_PASSWORD, ["admin"]);
        const users = await fakePrisma.user.findMany();
        const idOf = (name: string) => users.find(user => user.username === name)!.id;

        expect((await del(admin, `/api/users/${idOf("owner")}`, {currentPassword: ADMIN_PASSWORD})).status).toBe(403);
        expect((await del(admin, `/api/users/${idOf("admin2")}`, {currentPassword: ADMIN_PASSWORD})).status).toBe(403);
        expect((await del(admin, `/api/users/${idOf("admin")}`, {currentPassword: ADMIN_PASSWORD})).status).toBe(400); // self
        expect((await del(owner, `/api/users/${idOf("owner")}`, {currentPassword: "owner-password-123"})).status).toBe(400); // self
        expect((await del(admin, `/api/users/${idOf("ed")}`, {currentPassword: ADMIN_PASSWORD})).status).toBe(200);
        expect((await del(owner, `/api/users/${idOf("admin2")}`, {currentPassword: "owner-password-123"})).status).toBe(200);
    });

    it("a delete racing another delete answers 404, not 500", async () => {
        const id = await createUserVia(owner, "racer", "racer-password-1");
        const findUnique = fakePrisma.user.findUnique;
        fakePrisma.user.findUnique = async args => {
            const user = await findUnique(args);
            await sleep(10); // both requests see the user before either deletes it
            return user;
        };

        try {
            const [first, second] = await Promise.all([del(owner, `/api/users/${id}`, {currentPassword: "owner-password-123"}), del(owner, `/api/users/${id}`, {currentPassword: "owner-password-123"})]);
            expect([first.status, second.status].sort()).toEqual([200, 404]);
            expect([first, second].find(res => res.status === 404)!.body.code).toBe("USER_NOT_FOUND");
        } finally {
            fakePrisma.user.findUnique = findUnique;
        }
    });

    it("maps a concurrent duplicate username to 409, not 500 (L3)", async () => {
        const create = fakePrisma.user.create;
        fakePrisma.user.create = async args => {
            await sleep(10);
            return create(args);
        };

        try {
            const [first, second] = await Promise.all([
                postJson(owner, "/api/users", {username: "twin", password: "twin-password-1", roles: [], currentPassword: "owner-password-123"}),
                postJson(owner, "/api/users", {username: "twin", password: "twin-password-1", roles: [], currentPassword: "owner-password-123"}),
            ]);
            expect([first.status, second.status].sort()).toEqual([201, 409]);
            expect([first, second].find(res => res.status === 409)!.body.code).toBe("USERNAME_TAKEN");
        } finally {
            fakePrisma.user.create = create;
        }
    });
});

describe("access tokens (H11)", () => {
    let app: Express;
    let owner: Agent;
    let server: Server;
    const createAlice = (roles: string[] = []) => createUserVia(owner, "alice", ALICE_PASSWORD, roles);
    const tokenBody = (input: object = {}) => ({password: ALICE_PASSWORD, name: "CI", fullAccess: true, roles: [], expiresAt: null, idleDays: null, ...input});
    const createToken = async (agent: Agent, input: object = {}): Promise<string> => {
        const res = await postJson(agent, "/api/account/tokens", tokenBody(input));
        expect(res.status, JSON.stringify(res.body)).toBe(201);
        return res.body.data.token;
    };
    const me = (token: string) => request(app).get("/api/auth/me").set("Authorization", `Bearer ${token}`);

    beforeEach(async () => {
        ({app, owner, server} = await serverWithOwner({roles: ["editor", "viewer"]}));
    });

    it("POST /users never returns a token and users start without one", async () => {
        const res = await postJson(owner, "/api/users", {currentPassword: "owner-password-123", username: "alice", password: ALICE_PASSWORD, roles: []});
        expect(res.status).toBe(201);
        expect(JSON.stringify(res.body)).not.toMatch(/token|toto_/i);
        expect(await fakePrisma.accessToken.count()).toBe(0);
    });

    it("creates a prefixed token on the user's own request (with re-auth), stores only its hash", async () => {
        await createAlice();
        const alice = await loginAgent(app, "alice", ALICE_PASSWORD);

        expect((await postJson(alice, "/api/account/tokens", tokenBody({password: "wrong-password"}))).status).toBe(403);

        const token = await createToken(alice);
        expect(token).toMatch(/^toto_[A-Za-z0-9_-]{43}$/);

        const stored = (await fakePrisma.accessToken.findFirst())!.tokenHash;
        expect(stored).not.toBe(token);
        expect(stored).not.toContain(token.slice(5));
        expect((await me(token)).body.data.user.username).toBe("alice");
    });

    it("manages tokens only from a session: a token can't create or delete tokens", async () => {
        await createAlice();
        const alice = await loginAgent(app, "alice", ALICE_PASSWORD);
        const token = await createToken(alice);
        const {id} = (await fakePrisma.accessToken.findFirst())!;

        const viaToken = await request(app).post("/api/account/tokens").set("Authorization", `Bearer ${token}`).send(tokenBody());
        expect(viaToken.body.code).toBe("BEARER_NOT_ALLOWED");
        expect((await request(app).delete(`/api/account/tokens/${id}`).set("Authorization", `Bearer ${token}`)).body.code).toBe("BEARER_NOT_ALLOWED");

        expect((await del(alice, `/api/account/tokens/${id}`)).status).toBe(200);
        expect((await me(token)).body.data.user).toBeNull();
    });

    it("lets a token delete itself, and only itself", async () => {
        await createAlice();
        const alice = await loginAgent(app, "alice", ALICE_PASSWORD);
        const phone = await createToken(alice, {name: "phone", idleDays: 90});
        const laptop = await createToken(alice, {name: "laptop", fullAccess: false, roles: []});
        const signOut = (token: string) => request(app).delete("/api/account/tokens/current").set("Authorization", `Bearer ${token}`);

        expect((await del(alice, "/api/account/tokens/current")).body.code).toBe("BEARER_REQUIRED");

        const res = await signOut(laptop);
        expect(res.status).toBe(200);
        expect((await me(laptop)).body.data.user).toBeNull();
        expect((await me(phone)).body.data.user.username).toBe("alice");
        expect((await signOut(laptop)).status).toBe(401);
    });

    it("deletes only the caller's own tokens", async () => {
        await createAlice();
        const alice = await loginAgent(app, "alice", ALICE_PASSWORD);
        const ownerToken = await createToken(owner, {password: "owner-password-123"});
        const {id} = (await fakePrisma.accessToken.findFirst())!;

        for (const path of [`/api/account/tokens/${id}`, "/api/account/tokens/0", "/api/account/tokens/abc"]) {
            const res = await del(alice, path);
            expect(res.status, path).toBe(404);
            expect(res.body.code).toBe("TOKEN_NOT_FOUND");
        }
        expect((await me(ownerToken)).body.data.user.username).toBe("owner");
    });

    it("deletes every token and the other sessions when the password changes", async () => {
        await createAlice();
        const alice = await loginAgent(app, "alice", ALICE_PASSWORD);
        const otherDevice = await loginAgent(app, "alice", ALICE_PASSWORD);
        const tokens = [await createToken(alice), await createToken(alice, {name: "phone", idleDays: 90})];

        const changed = await postJson(alice, "/api/account/password", {currentPassword: ALICE_PASSWORD, newPassword: "alice-new-password-1"});
        expect(changed.status).toBe(200);

        for (const token of tokens) expect((await me(token)).body.data.user).toBeNull();
        expect(await fakePrisma.accessToken.count()).toBe(0);
        expect((await otherDevice.get("/api/auth/me")).body.data.authState).toBe("login");
        expect((await alice.get("/api/auth/me")).body.data.authState).toBe("authenticated");
    });

    it("gives a limited token only its roles, and a full-access token the user's current roles", async () => {
        const aliceId = await createAlice(["viewer"]);
        const alice = await loginAgent(app, "alice", ALICE_PASSWORD);
        const limited = await createToken(alice, {fullAccess: false, roles: ["viewer"]});
        const none = await createToken(alice, {fullAccess: false, roles: []});
        const full = await createToken(alice);
        const setRoles = (roles: string[]) => putJson(owner, `/api/users/${aliceId}/roles`, {roles, currentPassword: "owner-password-123"});

        expect((await me(limited)).body.data.user.roles).toEqual(["viewer"]);
        expect((await me(none)).body.data.user.roles).toEqual([]);
        expect((await me(full)).body.data.user.roles).toEqual(["viewer"]);
        // Apps see which kind of token it is, e.g. to leave out permissions that don't come from roles.
        const ids = (await fakePrisma.accessToken.findMany({orderBy: {id: "asc"}})).map(row => row.id);
        expect((await me(limited)).body.data.user.token).toEqual({id: ids[0], fullAccess: false});
        expect((await me(full)).body.data.user.token).toEqual({id: ids[2], fullAccess: true});
        expect((await alice.get("/api/auth/me")).body.data.user.token).toBeUndefined();

        const notOwned = await postJson(alice, "/api/account/tokens", tokenBody({fullAccess: false, roles: ["editor"]}));
        expect(notOwned.status).toBe(400);
        expect(notOwned.body.code).toBe("TOKEN_ROLE_NOT_OWNED");

        // A new role reaches only the full-access token.
        expect((await setRoles(["viewer", "editor"])).status).toBe(200);
        expect((await me(limited)).body.data.user.roles).toEqual(["viewer"]);
        expect((await me(full)).body.data.user.roles.sort()).toEqual(["editor", "viewer"]);

        // The MFA rule follows the user's roles: an admin without MFA has no working token, also not a limited one.
        expect((await setRoles(["viewer", "admin"])).status).toBe(200);
        expect((await me(limited)).body.data.user).toBeNull();
        expect((await me(full)).body.data.user).toBeNull();
    });

    it("takes a role from the user's tokens when it is taken from the user, and keeps the others", async () => {
        const aliceId = await createAlice(["editor", "viewer"]);
        const alice = await loginAgent(app, "alice", ALICE_PASSWORD);
        const both = await createToken(alice, {fullAccess: false, roles: ["editor", "viewer"]});
        const rowsBefore = await fakePrisma.accessTokenRole.count();

        const changed = await putJson(owner, `/api/users/${aliceId}/roles`, {roles: ["viewer"], currentPassword: "owner-password-123"});
        expect(changed.status).toBe(200);

        expect((await me(both)).body.data.user.roles).toEqual(["viewer"]);
        expect(await fakePrisma.accessTokenRole.count()).toBe(rowsBefore - 1);
    });

    it("stops a token at its expiry; an idle token's expiry moves with use", async () => {
        await createAlice();
        const alice = await loginAgent(app, "alice", ALICE_PASSWORD);
        const dated = await createToken(alice, {expiresAt: new Date(Date.now() + 2 * DAY).toISOString()});
        const idle = await createToken(alice, {name: "phone", idleDays: 3});

        advanceClock(2 * DAY + 1);
        expect((await me(dated)).body.data.user).toBeNull();
        expect((await me(idle)).body.data.user.username).toBe("alice");

        advanceClock(2 * DAY);
        expect((await me(idle)).body.data.user.username).toBe("alice");
        advanceClock(3 * DAY + 1);
        expect((await me(idle)).body.data.user).toBeNull();
    });

    it("refuses password and MFA changes with a token: its roles may be narrower than the account's", async () => {
        await createAlice();
        const alice = await loginAgent(app, "alice", ALICE_PASSWORD);
        const token = await createToken(alice);
        const bearer = (path: string, body: object) => request(app).post(path).set("Authorization", `Bearer ${token}`).send(body);

        expect((await bearer("/api/account/password", {currentPassword: ALICE_PASSWORD, newPassword: "alice-new-password-1"})).body.code).toBe("BEARER_NOT_ALLOWED");
        expect((await bearer("/api/account/mfa/disable", {password: ALICE_PASSWORD, token: "123456"})).body.code).toBe("BEARER_NOT_ALLOWED");
        expect((await me(token)).body.data.user.username).toBe("alice");
    });

    it("refuses to create a token once the confirmed password has changed", async () => {
        const aliceId = await createAlice();
        const confirmedHash = (await fakePrisma.user.findFirst({where: {id: aliceId}}))!.password;
        await server.services.userService.updatePassword(aliceId, "alice-new-password-1");

        const input = {name: "late", fullAccess: true, roles: [], expiresAt: null, idleDays: null};
        await expect(server.services.accessTokenService.create(aliceId, input, confirmedHash)).rejects.toMatchObject({status: 403, code: "PASSWORD_CONFIRMATION_FAILED"});
        expect(await fakePrisma.accessToken.count()).toBe(0);
    });

    it("records use only for accepted requests, so a refused one doesn't extend an idle token", async () => {
        const aliceId = await createAlice();
        const alice = await loginAgent(app, "alice", ALICE_PASSWORD);
        const token = await createToken(alice, {name: "phone", idleDays: 3});
        const before = (await fakePrisma.accessToken.findFirst())!;

        // Promoted outside the API: admins need MFA, so her tokens stop authenticating.
        const adminRole = await fakePrisma.role.findUnique({where: {name: "admin"}});
        await fakePrisma.userRole.create({data: {userId: aliceId, roleId: adminRole!.id}});
        advanceClock(DAY);
        expect((await me(token)).body.data.user).toBeNull();

        const after = (await fakePrisma.accessToken.findFirst())!;
        expect(after.lastUsedAt).toBeNull();
        expect(after.expiresAt).toEqual(before.expiresAt);
    });

    it("validates the expiry and the token count", async () => {
        const aliceId = await createAlice();
        const alice = await loginAgent(app, "alice", ALICE_PASSWORD);
        for (const input of [{expiresAt: new Date(Date.now() - 1000).toISOString()}, {expiresAt: new Date(Date.now() + DAY).toISOString(), idleDays: 3}, {idleDays: 0}, {name: " "}]) {
            expect((await postJson(alice, "/api/account/tokens", tokenBody(input))).status, JSON.stringify(input)).toBe(400);
        }

        for (let i = 0; i < 25; i++) await issueToken(server.services, aliceId, {name: `t${i}`});
        const full = await postJson(alice, "/api/account/tokens", tokenBody());
        expect(full.status).toBe(409);
        expect(full.body.code).toBe("TOKEN_LIMIT");
    });

    it("rejects malformed tokens without a database lookup", async () => {
        let lookups = 0;
        const findUnique = fakePrisma.accessToken.findUnique;
        fakePrisma.accessToken.findUnique = async args => {
            lookups++;
            return findUnique(args);
        };

        try {
            for (const header of ["Bearer garbage", "Bearer ", "Bearer", `Bearer toto_${"a".repeat(10)}`]) {
                expect((await request(app).get("/api/users").set("Authorization", header)).status).toBe(401);
            }
            expect(lookups).toBe(0);
        } finally {
            fakePrisma.accessToken.findUnique = findUnique;
        }
    });
});

describe("Bearer requests and CSRF (L1)", () => {
    let app: Express;
    let owner: Agent;

    beforeAll(async () => {
        ({app, owner} = await serverWithOwner());
    });

    it("a junk Bearer header plus a session cookie neither skips CSRF nor authenticates via the session", async () => {
        const body = {username: "nocsrf", password: "nocsrf-password-1", roles: ["admin"], currentPassword: "owner-password-123"};

        const noCsrf = await owner.post("/api/users").send(body);
        expect(noCsrf.status).toBe(403);
        expect(noCsrf.body.code).toBe("CSRF_INVALID");

        const junkBearer = await owner.post("/api/users").set("Authorization", "Bearer garbage").send(body);
        expect(junkBearer.status).toBe(401);

        const lowercase = await owner.post("/api/users").set("Authorization", "bearer garbage").send(body);
        expect(lowercase.status).toBe(401);

        expect(await fakePrisma.user.findFirst({where: {username: "nocsrf"}})).toBeNull();
    });

    it("non-Bearer Authorization (e.g. proxy Basic auth) keeps session auth and CSRF", async () => {
        const basic = `Basic ${Buffer.from("proxy:pass").toString("base64")}`;
        const res = await owner.post("/api/users").set("Authorization", basic).send({username: "viaBasic", password: "basic-password-1", roles: [], currentPassword: "owner-password-123"});
        expect(res.status).toBe(403);
        expect(res.body.code).toBe("CSRF_INVALID");

        expect((await owner.get("/api/users").set("Authorization", basic)).status).toBe(200);
    });

    it("session endpoints refuse Bearer requests", async () => {
        const bearer = "Bearer whatever";
        for (const path of ["/api/auth/login", "/api/auth/logout", "/api/auth/setup/start", "/api/auth/login/verify"]) {
            const payload = path.endsWith("verify") ? {token: "123456"} : path.endsWith("logout") ? {} : {username: "owner", password: "owner-password-123", setupToken: "x"};
            const res = await agentFor(app).post(path).set("Authorization", bearer).send(payload);
            expect(res.status, path).toBe(400);
        }
    });
});
