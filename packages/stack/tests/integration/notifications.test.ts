import {expect, it, vi} from "vitest";
import type {NotificationPayload} from "toto-stack";
import {Logger} from "@server/libs/Logger";
import {agentFor, completeSetup, del, postJson} from "../helpers";
import {createRealServer, describeDb, useDatabase} from "./support";

const KEY = "4f1c2b0e9d8a7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b";

describeDb("notification channels on MariaDB", () => {
    const db = useDatabase();

    it("stores, delivers to and records channels, and removes them with their user", async () => {
        const sent: NotificationPayload[] = [];
        const {app, server} = await createRealServer(db.prisma(), {
            security: {otpEncryptionKey: KEY},
            notifications: {
                events: {"alert.raised": {label: "Alert", levels: ["low", "high"]}},
                channelTypes: () => ({memory: {
                    label: "Memory",
                    fields: [{key: "inbox", label: "Inbox", kind: "text", secret: true}],
                    createHandler: () => ({send: async payload => void sent.push(payload)}),
                }}),
            },
        });
        const owner = agentFor(app);
        await completeSetup(owner, "owner", "owner-password-123");
        const created = await postJson(owner, "/api/users", {username: "bob", password: "bob-password-1234", roles: [], currentPassword: "owner-password-123"});
        const bob: {id: number} = created.body.data.user;
        const channels = () => db.prisma().notificationChannel.findMany({where: {OR: [{userId: null}, {userId: {in: [bob.id]}}]}, orderBy: {id: "asc"}});

        const shared = await postJson(owner, "/api/notifications/channels", {
            scope: "shared", type: "memory", name: "Ops", settings: {inbox: "ops-inbox"}, events: [{event: "alert.raised", minLevel: "high"}],
        });
        expect(shared.status).toBe(201);
        // A personal channel of bob, written through the service as the route would.
        await server.services.notificationChannelService.create({id: bob.id, username: "bob", roles: []}, "personal", {
            type: "memory", name: "Bob", settings: {inbox: "bob-inbox"}, events: [{event: "alert.raised", minLevel: null}],
        });

        const result = await server.services.notificationService.notify("alert.raised", {title: "t", message: "m"}, {level: "high", users: [bob.id]});
        expect(result).toMatchObject({delivered: 2, failed: 0});
        expect(sent).toHaveLength(2);

        const rows = await channels();
        expect(rows.map(row => [row.userId, row.lastDeliveredAt !== null, row.settings.startsWith("enc:v1:")])).toEqual([[null, true, true], [bob.id, true, true]]);
        expect(rows[1].events).toEqual([{event: "alert.raised", minLevel: null}]);

        expect((await del(owner, `/api/users/${bob.id}`, {currentPassword: "owner-password-123"})).status).toBe(200);
        expect((await channels()).map(row => row.userId)).toEqual([null]);
    });

    it("records the status of a channel that gets several notifications at once", async () => {
        const {app, server} = await createRealServer(db.prisma(), {
            security: {otpEncryptionKey: KEY},
            notifications: {
                events: {"monitor.down": {label: "Monitor down"}},
                channelTypes: () => ({memory: {label: "Memory", fields: [], createHandler: () => ({send: async () => undefined})}}),
            },
        });
        const owner = agentFor(app);
        await completeSetup(owner, "owner", "owner-password-123");
        await postJson(owner, "/api/notifications/channels", {scope: "shared", type: "memory", name: "Ops", settings: {}, events: [{event: "monitor.down", minLevel: null}]});
        const warn = vi.spyOn(Logger.prototype, "warn");

        // Like a host going down: every monitor on it reports at the same moment.
        const results = await Promise.all(Array.from({length: 8}, (_, i) =>
            server.services.notificationService.notify("monitor.down", {title: `monitor ${i} is down`, message: "m"})));

        expect(results.every(result => result.delivered === 1)).toBe(true);
        expect(warn.mock.calls.filter(([message]) => String(message).startsWith("Could not record"))).toEqual([]);
        warn.mockRestore();
    });
});
