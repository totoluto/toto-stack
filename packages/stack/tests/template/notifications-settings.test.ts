// @vitest-environment happy-dom
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {createElement as h} from "react";
import {cleanup, fireEvent, render, screen, waitFor, within} from "@testing-library/react";
import {MemoryRouter, useLocation} from "react-router";
import {clearCsrfToken} from "toto-stack/client";
import type {NotificationChannelView, NotificationOverview} from "toto-stack/shared";
import {NotificationsSettings} from "@client/components/settings/NotificationsSettings";

beforeEach(() => clearCsrfToken());
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {status, headers: {"Content-Type": "application/json"}});
const envelope = (data: unknown) => json({status: "success", message: "", data});

const channel = (overrides: Partial<NotificationChannelView>): NotificationChannelView => ({
    id: 1, scope: "personal", type: "ntfy", name: "Phone", settings: {topicUrl: "••••x7k2"},
    events: [{event: "monitor.down", minLevel: null}], enabled: true, status: "active",
    lastDeliveredAt: null, lastError: null, createdAt: "2026-12-20T09:00:00.000Z", ...overrides,
});

function overview(overrides: Partial<NotificationOverview> = {}): NotificationOverview {
    return {
        events: [
            {key: "monitor.down", label: "Monitor down", levels: []},
            {key: "alert.raised", label: "Security alert", levels: ["low", "high", "critical"]},
        ],
        types: [
            {key: "ntfy", label: "ntfy", fields: [
                {key: "topicUrl", label: "Topic URL", kind: "url", secret: true, optional: false},
                {key: "accessToken", label: "Access token", kind: "text", secret: true, optional: true},
            ]},
            {key: "discord", label: "Discord", fields: [{key: "webhookUrl", label: "Webhook URL", kind: "url", secret: true, optional: false}]},
        ],
        channels: [
            channel({}),
            channel({id: 2, type: "discord", name: "Telegram backup", status: "suspended", enabled: false, lastError: "status 403: blocked"}),
            channel({id: 3, scope: "shared", type: "discord", name: "#ops", events: [{event: "monitor.down", minLevel: null}, {event: "alert.raised", minLevel: null}]}),
        ],
        canManageShared: true,
        ready: true,
        ...overrides,
    };
}

/** Answers GET /api/notifications with `data` and records every other call. */
function stubApi(data: NotificationOverview, answer: (url: string, body: unknown) => Response = () => envelope({})) {
    const calls: Array<{url: string; method: string; body: unknown}> = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input);
        if (url === "/api/auth/csrf") return envelope({token: "csrf-test"});
        if (url === "/api/notifications" && (init.method ?? "GET") === "GET") return envelope(data);
        const body = init.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({url, method: init.method ?? "GET", body});
        return answer(url, body);
    }));
    return calls;
}

function Location() {
    return h("output", {"aria-label": "location"}, useLocation().search);
}

function show(entry = "/admin/settings?section=notifications") {
    render(h(MemoryRouter, {initialEntries: [entry]}, h(NotificationsSettings), h(Location)));
}

describe("Notification settings", () => {
    it("lists the user's channels with their state and the shared ones for admins", async () => {
        stubApi(overview());
        show();

        const personal = within((await screen.findByRole("heading", {name: "Your channels"})).closest("section")!);
        expect(personal.getByText("Phone")).toBeTruthy();
        expect(personal.getByText("ntfy · Monitor down")).toBeTruthy();
        expect(personal.getByText("Turned off after errors")).toBeTruthy();
        expect(personal.getByText("Last error: status 403: blocked")).toBeTruthy();
        expect(personal.getByRole("button", {name: "Turn on"})).toBeTruthy();

        const shared = within(screen.getByRole("heading", {name: "Shared channels"}).closest("section")!);
        expect(shared.getByText("Discord · all events")).toBeTruthy();
    });

    it("hides shared channels from non-admins and disables adding without an encryption key", async () => {
        stubApi(overview({canManageShared: false, ready: false, channels: []}));
        show();

        expect(await screen.findByText("No channels yet.")).toBeTruthy();
        expect(screen.queryByRole("heading", {name: "Shared channels"})).toBeNull();
        expect((screen.getByRole("button", {name: "Add channel"}) as HTMLButtonElement).disabled).toBe(true);
        expect(screen.getByText(/OTP_ENCRYPTION_KEY/)).toBeTruthy();
    });

    it("adds a personal channel with its settings and chosen events", async () => {
        const calls = stubApi(overview({channels: []}), () => envelope({channel: channel({id: 9})}));
        show();
        fireEvent.click(within((await screen.findByRole("heading", {name: "Your channels"})).closest("section")!).getByRole("button", {name: "Add channel"}));

        const form = within(screen.getByRole("form", {name: "Add channel"}));
        fireEvent.click(form.getByRole("radio", {name: "Discord"}));
        fireEvent.change(form.getByLabelText("Name"), {target: {value: " Desk "}});
        fireEvent.change(form.getByLabelText("Webhook URL"), {target: {value: "https://discord.com/api/webhooks/1/x"}});
        fireEvent.click(form.getByRole("checkbox", {name: "Monitor down"}));
        fireEvent.change(form.getByRole("combobox", {name: "Minimum level for Security alert"}), {target: {value: "high"}});
        fireEvent.click(form.getByRole("button", {name: "Add channel"}));

        await screen.findByText("Desk added.");
        expect(calls).toEqual([{url: "/api/notifications/channels", method: "POST", body: {
            name: "Desk", settings: {webhookUrl: "https://discord.com/api/webhooks/1/x"},
            events: [{event: "alert.raised", minLevel: "high"}], enabled: true, scope: "personal", type: "discord",
        }}]);
    });

    it("keeps a stored secret when it is left empty while editing", async () => {
        const calls = stubApi(overview(), () => envelope({channel: channel({name: "Phone 2"})}));
        show();
        const row = (await screen.findByText("Phone")).closest("li")!;
        fireEvent.click(within(row).getByRole("button", {name: "Edit"}));

        const form = within(screen.getByRole("form", {name: "Edit Phone"}));
        expect((form.getByLabelText("Topic URL") as HTMLInputElement).placeholder).toBe("Saved (••••x7k2), leave empty to keep");
        fireEvent.change(form.getByLabelText("Name"), {target: {value: "Phone 2"}});
        fireEvent.click(form.getByRole("button", {name: "Save channel"}));

        await screen.findByText("Phone 2 saved.");
        expect(calls[0]).toEqual({url: "/api/notifications/channels/1", method: "PATCH", body: {
            name: "Phone 2", settings: {}, events: [{event: "monitor.down", minLevel: null}], enabled: true,
        }});
    });

    it("confirms an email channel from the link and drops the token from the address", async () => {
        const calls = stubApi(overview(), () => envelope({channel: channel({name: "me@example.com"})}));
        show("/admin/settings?section=notifications&confirm=1.1798000000000.sig");

        await screen.findByText("me@example.com is confirmed and receives notifications now.");
        expect(calls).toEqual([{url: "/api/notifications/confirm", method: "POST", body: {token: "1.1798000000000.sig"}}]);
        await waitFor(() => expect(screen.getByRole("status", {name: "location"}).textContent).toBe("?section=notifications"));
    });
});
