import {afterAll, afterEach, beforeAll, describe, expect, it, vi} from "vitest";
import http from "node:http";
import type {AddressInfo} from "node:net";
import {DiscordHandler, GenericWebhookHandler, GotifyHandler, NtfyHandler, SlackHandler, TelegramHandler} from "@server/libs/notifications";
import type {NotificationPayload} from "@server/libs/notifications";
import {assertPublicHost} from "@server/libs/notifications/handlers/http";

const payload: NotificationPayload = {title: "Deploy", message: "Release 1.2 is live", timestamp: new Date("2026-01-02T03:04:05Z")};

// A local webhook receiver: /ok -> 204, /fail -> 500 with a body, /slow -> never answers in time.
let server: http.Server;
let base: string;
const received: Array<{path: string; body: unknown}> = [];

beforeAll(async () => {
    server = http.createServer((req, res) => {
        let raw = "";
        req.on("data", chunk => (raw += chunk));
        req.on("end", () => {
            received.push({path: req.url ?? "", body: raw ? JSON.parse(raw) : undefined});
            if (req.url === "/ok") return void res.writeHead(204).end();
            if (req.url === "/fail") return void res.writeHead(500, {"Content-Type": "text/plain"}).end("internal: token=SECRET-REMOTE-DETAIL");
            if (req.url === "/slow") return void setTimeout(() => res.writeHead(204).end(), 2_000);
            res.writeHead(404).end();
        });
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
});

describe("HTTP handlers", () => {
    it("time out a slow webhook and report remote errors for the server log", async () => {
        const slow = await new GenericWebhookHandler(`${base}/slow`, {timeoutMs: 150}).send(payload).catch(e => e);
        expect(slow.message).toBe("Webhook timed out after 150 ms");

        const failed = await new GenericWebhookHandler(`${base}/fail`).send(payload).catch(e => e);
        expect(failed.message).toBe("Webhook responded with status 500: internal: token=SECRET-REMOTE-DETAIL");

        await new GenericWebhookHandler(`${base}/ok`).send(payload);
        expect(received.at(-1)).toEqual({path: "/ok", body: {title: "Deploy", message: "Release 1.2 is live", timestamp: "2026-01-02T03:04:05.000Z"}});
    });

    it("refuse non-public hosts with publicOnly, before any request", async () => {
        const before = received.length;
        const error = await new GenericWebhookHandler(`${base}/ok`, {publicOnly: true}).send(payload).catch(e => e);

        expect(error.message).toBe("Webhook: 127.0.0.1 is not a public address, and personal channels can't reach the local network");
        expect(received.length).toBe(before);
    });

    it("let public IPv4 and IPv6 addresses through publicOnly and stop IPv4-mapped local ones", async () => {
        for (const host of ["93.184.215.14", "[2606:4700::6810:84e5]"]) {
            await expect(assertPublicHost(new URL(`https://${host}/hook`), "URL")).resolves.toBeUndefined();
        }
        for (const host of ["10.0.0.5", "[::ffff:127.0.0.1]", "[::1]", "[fe80::1]"]) {
            await expect(assertPublicHost(new URL(`https://${host}/hook`), "URL")).rejects.toThrow("is not a public address");
        }
    });
});

describe("built-in handlers", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it("validate their configuration at construction", () => {
        expect(() => new GenericWebhookHandler("")).toThrow(/valid http\(s\) URL/);
        expect(() => new DiscordHandler("ftp://example.com/hook")).toThrow(/http or https/);
        expect(() => new SlackHandler("javascript:alert(1)")).toThrow(/http or https/);
        expect(() => new GenericWebhookHandler("https://example.com/hook", {timeoutMs: 0})).toThrow(/timeoutMs/);
        expect(() => new TelegramHandler("123:abc/../../x", "42")).toThrow(/bot token/);
        expect(() => new TelegramHandler("123:abc", "not a chat")).toThrow(/chat ID/);
        expect(() => new TelegramHandler("123456:AA-bb_CC", -100123)).not.toThrow();
        expect(() => new NtfyHandler("https://ntfy.sh/")).toThrow(/end with the topic name/);
        expect(() => new NtfyHandler("https://ntfy.sh/topic?x=1")).toThrow(/end with the topic name/);
        expect(() => new GotifyHandler("https://gotify.example", " ")).toThrow(/application token/);
    });

    it("publish ntfy messages to the server root and Gotify messages with the token in a header", async () => {
        const calls: Array<{url: string; headers: Record<string, string>; body: unknown}> = [];
        vi.stubGlobal("fetch", vi.fn(async (url: URL, init: RequestInit) => {
            calls.push({url: url.href, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body))});
            return new Response(null, {status: 200});
        }));
        const withMetadata = {...payload, metadata: {stack: "gitea", color: "#ff0000"}};

        await new NtfyHandler("https://ntfy.example/alerts/homelab-42", "tk_secret").send(withMetadata);
        await new GotifyHandler("https://gotify.example/base/", "AppToken").send(withMetadata);

        expect(calls[0]).toEqual({
            url: "https://ntfy.example/alerts",
            headers: {"Content-Type": "application/json", Authorization: "Bearer tk_secret"},
            body: {topic: "homelab-42", title: "Deploy", message: "Release 1.2 is live\n\nstack: gitea"},
        });
        expect(calls[1]).toEqual({
            url: "https://gotify.example/base/message",
            headers: {"Content-Type": "application/json", "X-Gotify-Key": "AppToken"},
            body: {title: "Deploy", message: "Release 1.2 is live\n\nstack: gitea", priority: 5},
        });
    });

    it("escape user content where markup is rendered (Telegram HTML, Slack), and never ping in Discord", async () => {
        const bodies: Record<string, unknown> = {};
        vi.stubGlobal("fetch", vi.fn(async (url: URL, init: RequestInit) => {
            bodies[url.hostname] = JSON.parse(String(init.body));
            return new Response(null, {status: 200});
        }));
        const hostile: NotificationPayload = {
            title: "<b>x</b> & <!channel>",
            message: "<script>alert(1)</script> @everyone",
            metadata: {"<i>key</i>": "<a href='x'>v</a>", color: "#FF0000", nested: {a: 1}},
            timestamp: payload.timestamp,
        };

        await new TelegramHandler("123:abc", "42").send(hostile);
        await new SlackHandler("https://hooks.slack.example/x").send(hostile);
        await new DiscordHandler("https://discord.example/api/webhooks/1/x").send(hostile);

        const telegram = bodies["api.telegram.org"] as {text: string; parse_mode: string};
        expect(telegram.parse_mode).toBe("HTML");
        expect(telegram.text).toBe(
            "<b>&lt;b&gt;x&lt;/b&gt; &amp; &lt;!channel&gt;</b>\n&lt;script&gt;alert(1)&lt;/script&gt; @everyone\n\n"
            + "<b>&lt;i&gt;key&lt;/i&gt;:</b> &lt;a href=&#39;x&#39;&gt;v&lt;/a&gt;\n<b>nested:</b> {&quot;a&quot;:1}",
        );

        const slack = (bodies["hooks.slack.example"] as {attachments: Array<Record<string, unknown>>}).attachments[0];
        expect(slack.title).toBe("&lt;b&gt;x&lt;/b&gt; &amp; &lt;!channel&gt;");
        expect(slack.text).toBe("&lt;script&gt;alert(1)&lt;/script&gt; @everyone");
        expect(slack.color).toBe("#ff0000");
        expect(slack.fields).toEqual([
            {title: "&lt;i&gt;key&lt;/i&gt;", value: "&lt;a href='x'&gt;v&lt;/a&gt;", short: true},
            {title: "nested", value: "{\"a\":1}", short: true},
        ]);

        const discord = bodies["discord.example"] as {allowed_mentions: unknown; embeds: Array<Record<string, unknown>>};
        expect(discord.allowed_mentions).toEqual({parse: []});
        expect(discord.embeds[0]).toMatchObject({color: 0xff0000, timestamp: "2026-01-02T03:04:05.000Z"});
    });

    it("never put the Telegram bot token into error messages", async () => {
        vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));

        const error = await new TelegramHandler("123:SECRETTOKEN", "42").send(payload).catch(e => e);

        expect(error.message).toBe("Telegram API request failed: fetch failed");
        expect(String(error.message)).not.toContain("SECRETTOKEN");
    });
});
