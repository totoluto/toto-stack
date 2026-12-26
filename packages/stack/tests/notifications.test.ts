import {afterEach, describe, expect, it, vi} from "vitest";
import request from "supertest";
import type {NotificationChannelType, NotificationPayload, StackConfig} from "toto-stack";
import {createTestContext, enableMfa, issueToken} from "./helpers";
import {captureLogs} from "./correctness/support";

const KEY = "4f1c2b0e9d8a7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b";
const events = {
    "monitor.down": {label: "Monitor down"},
    "alert.raised": {label: "Security alert", levels: ["low", "high", "critical"]},
};

/** A channel type that records what it would send, keyed by its "inbox" setting. */
function memoryType(sent: Array<{inbox: string; payload: NotificationPayload}>, extraFields: NotificationChannelType["fields"] = []): NotificationChannelType {
    return {
        label: "Memory",
        fields: [{key: "inbox", label: "Inbox", kind: "text", secret: true}, ...extraFields],
        createHandler: settings => ({
            send: async payload => {
                if (settings.inbox.startsWith("broken")) throw new Error("upstream refused: token=REMOTE-DETAIL");
                sent.push({inbox: settings.inbox, payload});
            },
        }),
    };
}

async function setup(config: Partial<Omit<StackConfig, "prisma">> = {}, extraFields?: NotificationChannelType["fields"]) {
    const sent: Array<{inbox: string; payload: NotificationPayload}> = [];
    const {app, server, prisma} = await createTestContext({
        security: {otpEncryptionKey: KEY},
        notifications: {events, channelTypes: () => ({memory: memoryType(sent, extraFields)})},
        ...config,
    });
    const {userService} = server.services;
    const boss = await userService.createUser("boss", "a-long-password", ["owner"]);
    await enableMfa(server.services, boss.id);
    const member = await userService.createUser("member", "a-long-password", []);
    const other = await userService.createUser("other", "a-long-password", []);
    const as = async (id: number) => {
        const key = await issueToken(server.services, id);
        const auth = (req: request.Test) => req.set("Authorization", `Bearer ${key}`);
        return {
            get: (path: string) => auth(request(app).get(path)),
            post: (path: string, body: object = {}) => auth(request(app).post(path)).send(body),
            patch: (path: string, body: object) => auth(request(app).patch(path)).send(body),
            del: (path: string) => auth(request(app).delete(path)),
        };
    };

    return {app, server, prisma, sent, boss, member, other, admin: await as(boss.id), user: await as(member.id), stranger: await as(other.id)};
}

const channel = (scope: string, inbox: string, subscriptions: object[] = [{event: "monitor.down", minLevel: null}], extra: Record<string, string> = {}) =>
    ({scope, type: "memory", name: `${scope} channel`, settings: {inbox, ...extra}, events: subscriptions});

describe("/api/notifications", () => {
    let capture: ReturnType<typeof captureLogs> | undefined;
    afterEach(() => {
        capture?.restore();
        capture = undefined;
        vi.restoreAllMocks();
    });

    it("lets every user manage their own channels and only admins the shared ones", async () => {
        const {admin, user, stranger} = await setup();

        const mine = await user.post("/api/notifications/channels", channel("personal", "member-inbox-0001"));
        expect(mine.status).toBe(201);
        expect(mine.body.data.channel).toMatchObject({scope: "personal", status: "active", settings: {inbox: "••••0001"}});
        const id = mine.body.data.channel.id;

        expect((await user.post("/api/notifications/channels", channel("shared", "x"))).status).toBe(403);
        expect((await admin.post("/api/notifications/channels", channel("shared", "ops-inbox-00002"))).status).toBe(201);

        const overview = (await user.get("/api/notifications")).body.data;
        expect(overview).toMatchObject({canManageShared: false, ready: true});
        expect(overview.channels.map((c: {scope: string}) => c.scope)).toEqual(["personal"]);
        expect(overview.events).toEqual([
            {key: "monitor.down", label: "Monitor down", levels: []},
            {key: "alert.raised", label: "Security alert", levels: ["low", "high", "critical"]},
        ]);
        expect(overview.types.map((t: {key: string}) => t.key)).toContain("ntfy");
        // Email needs SMTP, which the test server doesn't have.
        expect(overview.types.map((t: {key: string}) => t.key)).not.toContain("email");
        expect((await admin.get("/api/notifications")).body.data.channels.map((c: {scope: string}) => c.scope)).toEqual(["shared"]);

        for (const attempt of [stranger.patch(`/api/notifications/channels/${id}`, {name: "mine now"}), stranger.del(`/api/notifications/channels/${id}`), stranger.post(`/api/notifications/channels/${id}/test`)]) {
            expect((await attempt).body.code).toBe("CHANNEL_NOT_FOUND");
        }
        // Admins don't see or change other users' personal channels either.
        expect((await admin.del(`/api/notifications/channels/${id}`)).status).toBe(404);
        expect((await user.del(`/api/notifications/channels/${id}`)).status).toBe(200);
    });

    it("stores settings sealed, never returns secrets and keeps a secret left empty on update", async () => {
        const {user, prisma} = await setup();
        const created = await user.post("/api/notifications/channels", channel("personal", "secret-inbox-1234"));
        const id = created.body.data.channel.id;

        expect(JSON.stringify(prisma.$fake.rows("notificationChannel"))).not.toContain("secret-inbox");
        expect((await user.get("/api/notifications")).text).not.toContain("secret-inbox");

        const renamed = await user.patch(`/api/notifications/channels/${id}`, {name: "Phone", settings: {inbox: ""}});
        expect(renamed.body.data.channel).toMatchObject({name: "Phone", settings: {inbox: "••••1234"}});
        expect((await user.post(`/api/notifications/channels/${id}/test`)).status).toBe(200);
    });

    it("validates types, settings, events and levels", async () => {
        const {user} = await setup();
        const create = (body: object) => user.post("/api/notifications/channels", body);

        expect((await create({...channel("personal", "a"), type: "pager"})).body.message).toBe('The channel type "pager" is not available.');
        expect((await create({...channel("personal", "a"), settings: {inbox: "a", extra: "x"}})).body.message).toBe('Unknown setting "extra".');
        expect((await create({...channel("personal", ""), settings: {}})).body.message).toBe("Inbox is required.");
        expect((await create(channel("personal", "a", [{event: "nope", minLevel: null}]))).body.message).toBe('Unknown event "nope".');
        expect((await create(channel("personal", "a", [{event: "monitor.down", minLevel: "high"}]))).body.code).toBe("INVALID_CHANNEL");
        expect((await create({...channel("personal", "a"), type: "discord", settings: {webhookUrl: "ftp://x"}})).body.message).toBe("Webhook URL must use http or https (got \"ftp:\").");
    });

    it("keeps personal channels off the local network but allows it for shared ones", async () => {
        const {admin, user} = await setup();
        const hook = (scope: string) => ({scope, type: "webhook", name: "Home Assistant", settings: {url: "http://192.168.1.20:8123/api/webhook/x"}, events: []});

        const personal = await user.post("/api/notifications/channels", hook("personal"));
        expect(personal.status).toBe(400);
        expect(personal.body.message).toBe("URL: 192.168.1.20 is not a public address, and personal channels can't reach the local network");
        expect((await user.post("/api/notifications/channels", {...hook("personal"), settings: {url: "http://[::1]/x"}})).status).toBe(400);
        expect((await admin.post("/api/notifications/channels", hook("shared"))).status).toBe(201);
    });

    it("limits channels per owner", async () => {
        const {user} = await setup();
        for (let i = 0; i < 10; i++) {
            expect((await user.post("/api/notifications/channels", channel("personal", `inbox-${i}`))).status).toBe(201);
        }

        const res = await user.post("/api/notifications/channels", channel("personal", "one-too-many"));
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("CHANNEL_LIMIT");
    });

    it("refuses channels while OTP_ENCRYPTION_KEY is unset", async () => {
        const {user} = await setup({security: {}});

        expect((await user.get("/api/notifications")).body.data.ready).toBe(false);
        const res = await user.post("/api/notifications/channels", channel("personal", "x"));
        expect(res.status).toBe(503);
        expect(res.body.code).toBe("NOTIFICATIONS_NOT_READY");
    });

    it("reports a failed test send with the channel's error, and suspends a channel after 10 failures", async () => {
        capture = captureLogs();
        const {user} = await setup();
        const id = (await user.post("/api/notifications/channels", channel("personal", "broken-inbox"))).body.data.channel.id;

        const failed = await user.post(`/api/notifications/channels/${id}/test`);
        expect(failed.status).toBe(502);
        expect(failed.body.code).toBe("DELIVERY_FAILED");
        expect(failed.body.details.channel).toMatchObject({status: "active", lastError: "upstream refused: token=REMOTE-DETAIL"});

        for (let i = 1; i < 10; i++) await user.post(`/api/notifications/channels/${id}/test`);
        const suspended = (await user.get("/api/notifications")).body.data.channels[0];
        expect(suspended).toMatchObject({enabled: false, status: "suspended"});

        expect((await user.post(`/api/notifications/channels/${id}/test`)).status).toBe(429);
        const resumed = await user.patch(`/api/notifications/channels/${id}`, {enabled: true});
        expect(resumed.body.data.channel.status).toBe("active");
    });
});

describe("notificationService.notify", () => {
    it("reaches the shared channels and the personal channels of the given users that subscribed, from their minimum level", async () => {
        const {server, admin, user, stranger, member, other, sent} = await setup();
        await admin.post("/api/notifications/channels", channel("shared", "ops", [{event: "monitor.down", minLevel: null}, {event: "alert.raised", minLevel: null}]));
        await user.post("/api/notifications/channels", channel("personal", "member", [{event: "alert.raised", minLevel: "high"}]));
        await stranger.post("/api/notifications/channels", channel("personal", "other", [{event: "alert.raised", minLevel: null}]));
        const off = await user.post("/api/notifications/channels", {...channel("personal", "member-off", [{event: "alert.raised", minLevel: null}]), enabled: false});
        expect(off.status).toBe(201);
        const {notificationService} = server.services;
        const inboxes = () => sent.splice(0).map(entry => entry.inbox).sort();

        await notificationService.notify("alert.raised", {title: "SSH brute force", message: "from 203.0.113.9"}, {level: "low", users: [member.id]});
        expect(inboxes()).toEqual(["ops"]);

        await notificationService.notify("alert.raised", {title: "SSH brute force", message: "from 203.0.113.9"}, {level: "critical", users: [member.id]});
        expect(inboxes()).toEqual(["member", "ops"]);

        const result = await notificationService.notify("monitor.down", {title: "Down", message: "gitea"}, {users: [member.id, other.id]});
        expect(inboxes()).toEqual(["ops"]);
        expect(result).toMatchObject({delivered: 1, failed: 0});
        expect(sent).toEqual([]);
    });

    it("hands the event key and the ref to the channel handlers", async () => {
        const {server, admin, sent} = await setup();
        await admin.post("/api/notifications/channels", channel("shared", "ops"));

        await server.services.notificationService.notify("monitor.down", {title: "Down", message: "gitea", ref: "monitor/8", event: "spoofed"});
        expect(sent[0].payload).toMatchObject({event: "monitor.down", ref: "monitor/8"});
    });

    it("rejects undeclared events and levels", async () => {
        const {server} = await setup();
        const {notificationService} = server.services;

        await expect(notificationService.notify("nope", {title: "t", message: "m"})).rejects.toThrow(/Unknown notification event "nope"/);
        await expect(notificationService.notify("alert.raised", {title: "t", message: "m"})).rejects.toThrow(/no level "undefined"/);
        await expect(notificationService.notify("monitor.down", {title: "t", message: "m"}, {level: "high"})).rejects.toThrow(/no level "high"/);
        expect(() => notificationService.registerEvent("bad key!", {label: "x"})).toThrow(TypeError);
        expect(() => notificationService.registerChannelType("discord", memoryType([]))).toThrow(/already registered/);
    });
});

describe("email confirmation", () => {
    const emailField = [{key: "address", label: "Email address", kind: "email" as const}];

    it("delivers to an email channel only after its owner opened the link sent to the address", async () => {
        const {server, user, stranger, member, sent} = await setup({security: {otpEncryptionKey: KEY, allowedOrigins: ["https://app.example.com"]}}, emailField);
        const mails: Array<{to: string | string[]; text?: string}> = [];
        vi.spyOn(server.services.emailService, "send").mockImplementation(async mail => void mails.push(mail));

        const created = await user.post("/api/notifications/channels", channel("personal", "mail", undefined, {address: "Member@Example.com"}));
        expect(created.body.data).toMatchObject({confirmationSent: true, channel: {status: "unconfirmed"}});
        expect(mails[0].to).toBe("Member@Example.com");
        const token = /https:\/\/app\.example\.com\/admin\/settings\?section=notifications&confirm=(\S+)/.exec(mails[0].text ?? "")![1];

        await server.services.notificationService.notify("monitor.down", {title: "t", message: "m"}, {users: [member.id]});
        expect(sent).toEqual([]);
        expect((await user.post(`/api/notifications/channels/${created.body.data.channel.id}/test`)).body.code).toBe("CHANNEL_UNCONFIRMED");

        expect((await stranger.post("/api/notifications/confirm", {token})).body.code).toBe("INVALID_CONFIRMATION");
        expect((await user.post("/api/notifications/confirm", {token: token.replace(/.$/, c => (c === "A" ? "B" : "A"))})).status).toBe(400);
        const confirmed = await user.post("/api/notifications/confirm", {token});
        expect(confirmed.body.data.channel.status).toBe("active");

        await server.services.notificationService.notify("monitor.down", {title: "t", message: "m"}, {users: [member.id]});
        expect(sent.map(entry => entry.inbox)).toEqual(["mail"]);

        // A new address needs a new confirmation; the old link is void.
        const changed = await user.patch(`/api/notifications/channels/${created.body.data.channel.id}`, {settings: {address: "new@example.com"}});
        expect(changed.body.data).toMatchObject({confirmationSent: true, channel: {status: "unconfirmed"}});
        expect((await user.post("/api/notifications/confirm", {token})).status).toBe(400);
    });
});
