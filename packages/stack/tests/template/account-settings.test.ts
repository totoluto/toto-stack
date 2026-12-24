// @vitest-environment happy-dom
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {createElement as h} from "react";
import {act, cleanup, fireEvent, render, screen, waitFor, within} from "@testing-library/react";
import {clearCsrfToken} from "toto-stack/client";
import {AccountSettings} from "@client/components/settings/AccountSettings";

afterEach(cleanup);
const requests: {path: string; body: unknown; method: string}[] = [];
const currentSession = {id: "opaque-current", current: true, ipAddress: null, userAgent: null, createdAt: "2026-11-01T10:00:00Z", lastSeenAt: "2026-11-19T10:00:00Z", expiresAt: "2026-12-01T10:00:00Z"};
const otherSession = {...currentSession, id: "opaque/handle:do-not-parse", current: false, ipAddress: "192.0.2.10", userAgent: "Mozilla/5.0 (X11; Linux x86_64) Firefox/132.0"};
let sessionsRevoked = false;
let failure = false;
let accountFailure = false;
type Token = {id: number; name: string; fullAccess: boolean; roles: string[]; expiresAt: string | null; idleDays: number | null; lastUsedAt: string | null; createdAt: string};
let tokens: Token[] = [];
let releaseAccount: (() => void) | undefined;
beforeEach(() => {
    requests.length = 0;
    failure = false;
    sessionsRevoked = false;
    accountFailure = false;
    tokens = [];
    releaseAccount = undefined;
    clearCsrfToken();
    vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit = {}) => {
        if (path === "/api/auth/csrf") return new Response(JSON.stringify({status: "success", data: {token: "csrf"}}));
        if (path === "/api/account") {
            if (releaseAccount) await new Promise<void>(resolve => {releaseAccount = resolve;});
            return new Response(JSON.stringify(accountFailure ? {status: "error", message: "Account unavailable"} : {status: "success", data: {account: {id: 1, username: "alice", roles: ["editor", "viewer"], otpEnabled: false, mfaRequired: false}, sessions: sessionsRevoked ? [currentSession] : [currentSession, otherSession], tokens}}), {status: accountFailure ? 503 : 200});
        }
        if (!failure && path === "/api/account/tokens") {
            const body = JSON.parse(String(init.body));
            tokens = [{id: tokens.length + 1, name: body.name, fullAccess: body.fullAccess, roles: body.roles, expiresAt: body.idleDays ? new Date(Date.now() + body.idleDays * 86_400_000).toISOString() : body.expiresAt, idleDays: body.idleDays, lastUsedAt: null, createdAt: "2026-12-24T10:00:00Z"}, ...tokens];
        }
        if (!failure && path.startsWith("/api/account/tokens/")) tokens = tokens.filter(token => `/api/account/tokens/${token.id}` !== path);
        if (!failure && path === "/api/account/password") {tokens = []; sessionsRevoked = true;}
        requests.push({path, body: init.body ? JSON.parse(String(init.body)) : undefined, method: init.method ?? "GET"});
        return new Response(JSON.stringify(failure
            ? {status: "error", message: "Password confirmation failed.", code: "PASSWORD_CONFIRMATION_FAILED"}
            : {status: "success", data: path === "/api/account/tokens" ? {id: tokens[0]?.id, token: "toto_example"} : path.endsWith("/start") ? {qrCode: "data:image/png;base64,", key: "MANUALKEY"} : undefined}), {status: failure ? 403 : 200});
    }));
});

function change(label: string, value: string) {
    fireEvent.change(screen.getByLabelText(label, {exact: true}), {target: {value}});
}

async function createToken(name: string, fill: () => void = () => {}) {
    fireEvent.click(screen.getByRole("button", {name: "New token"}));
    change("Name", name);
    fill();
    change("Your password", "my-password");
    fireEvent.click(screen.getByRole("button", {name: "Create token"}));
    await screen.findByDisplayValue("toto_example");
}

it("loads the account before enabling account actions", async () => {
    releaseAccount = () => {};
    render(h(AccountSettings));
    expect(screen.getByText("Loading account…")).toBeTruthy();
    expect(screen.queryByRole("button", {name: "New token"})).toBeNull();
    releaseAccount();
    await screen.findByText("No tokens yet.");
});

it("shows load failure without unsafe controls and retries", async () => {
    accountFailure = true;
    render(h(AccountSettings));
    expect((await screen.findByRole("alert")).textContent).toBe("Account unavailable");
    expect(screen.queryByRole("button", {name: "New token"})).toBeNull();
    accountFailure = false;
    fireEvent.click(screen.getByRole("button", {name: "Retry"}));
    await screen.findByText("No tokens yet.");
});

it("changes the password with current-password confirmation and clears credentials", async () => {
    render(h(AccountSettings));
    await screen.findByText("No tokens yet.");
    change("Current password", "old-password");
    change("New password", "new-password-123");
    change("Confirm new password", "new-password-123");
    fireEvent.click(screen.getByRole("button", {name: "Update password"}));
    await screen.findByText("Password updated. Other sessions are signed out and your access tokens are deleted.");
    expect(requests).toEqual([{path: "/api/account/password", body: {currentPassword: "old-password", newPassword: "new-password-123"}, method: "POST"}]);
    expect((screen.getByLabelText("Current password", {exact: true}) as HTMLInputElement).value).toBe("");
});

it("rejects mismatched passwords without sending a request", async () => {
    render(h(AccountSettings));
    await screen.findByText("No tokens yet.");
    change("Current password", "old-password");
    change("New password", "new-password-123");
    change("Confirm new password", "different-password");
    fireEvent.click(screen.getByRole("button", {name: "Update password"}));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "The new passwords do not match.");
    expect(requests).toEqual([]);
});

it("shows API errors instead of announcing success", async () => {
    failure = true;
    render(h(AccountSettings));
    await screen.findByText("No tokens yet.");
    change("Current password", "wrong");
    change("New password", "new-password-123");
    change("Confirm new password", "new-password-123");
    fireEvent.click(screen.getByRole("button", {name: "Update password"}));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("Password confirmation failed."));
    expect(screen.queryByText(/Password updated\./)).toBeNull();
});

it("creates a full-access token only when chosen, shows it once and lists it without the secret", async () => {
    render(h(AccountSettings));
    await screen.findByText("No tokens yet.");
    await createToken("CI deploy", () => {
        expect((screen.getByLabelText("Only selected roles") as HTMLInputElement).checked).toBe(true);
        fireEvent.click(screen.getByLabelText("Full access"));
    });
    const body = requests[0].body as {expiresAt: string};
    expect(requests[0]).toEqual({path: "/api/account/tokens", method: "POST", body: {password: "my-password", name: "CI deploy", fullAccess: true, roles: [], expiresAt: expect.any(String), idleDays: null}});
    expect(Date.parse(body.expiresAt) - Date.now()).toBeGreaterThan(89 * 24 * 60 * 60 * 1000);

    const row = (await screen.findByText("CI deploy")).closest("li")!;
    expect(within(row).getByText("Full access")).toBeTruthy();
    expect(within(row).getByText(/Never used · Expires/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", {name: "Done"}));
    expect(screen.queryByDisplayValue("toto_example")).toBeNull();
});

it("creates a device token limited to picked roles", async () => {
    render(h(AccountSettings));
    await screen.findByText("No tokens yet.");
    await createToken("Phone", () => {
        fireEvent.click(screen.getByLabelText("Viewer"));
        change("Expires", "device");
    });
    expect(requests[0].body).toEqual({password: "my-password", name: "Phone", fullAccess: false, roles: ["viewer"], expiresAt: null, idleDays: 90});
    const row = (await screen.findByText("Phone")).closest("li")!;
    expect(within(row).getByText("Viewer")).toBeTruthy();
    expect(within(row).getByText(/Unless used, expires/)).toBeTruthy();
});

it("deletes a token only after confirming", async () => {
    tokens = [{id: 7, name: "Old script", fullAccess: true, roles: [], expiresAt: null, idleDays: null, lastUsedAt: "2026-12-20T10:00:00Z", createdAt: "2026-12-01T10:00:00Z"}];
    render(h(AccountSettings));
    const row = (await screen.findByText("Old script")).closest("li")!;
    expect(within(row).getByText(/Last used .* · Never expires/)).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", {name: "Delete Old script"}));
    expect(requests).toEqual([]);
    fireEvent.click(within(row).getByRole("button", {name: "Delete token"}));
    await screen.findByText("No tokens yet.");
    expect(requests[0]).toEqual({path: "/api/account/tokens/7", body: undefined, method: "DELETE"});
});

it("hides the new token's plaintext once that token is deleted", async () => {
    render(h(AccountSettings));
    await screen.findByText("No tokens yet.");
    await createToken("Short-lived");
    const row = (await screen.findByText("Short-lived")).closest("li")!;
    fireEvent.click(within(row).getByRole("button", {name: "Delete Short-lived"}));
    fireEvent.click(within(row).getByRole("button", {name: "Delete token"}));
    await screen.findByText("No tokens yet.");
    expect(screen.queryByDisplayValue("toto_example")).toBeNull();
});

it("keeps the new token's plaintext when the refresh after creating it fails", async () => {
    render(h(AccountSettings));
    await screen.findByText("No tokens yet.");
    fireEvent.click(screen.getByRole("button", {name: "New token"}));
    change("Name", "CI");
    change("Your password", "my-password");
    accountFailure = true;
    fireEvent.click(screen.getByRole("button", {name: "Create token"}));
    expect((await screen.findByRole("alert")).textContent).toBe("Account unavailable");
    expect(screen.getByDisplayValue("toto_example")).toBeTruthy();
});

it("marks expired tokens", async () => {
    tokens = [{id: 3, name: "Expired one", fullAccess: false, roles: ["editor"], expiresAt: "2026-01-01T00:00:00Z", idleDays: null, lastUsedAt: null, createdAt: "2025-12-01T10:00:00Z"}];
    render(h(AccountSettings));
    const row = (await screen.findByText("Expired one")).closest("li")!;
    expect(within(row).getByText("Expired")).toBeTruthy();
    expect(within(row).getByText(/Never used · Expired/)).toBeTruthy();
});

it("refreshes again after overlapping mutations and awaits the final account snapshot", async () => {
    let releaseStale!: () => void;
    let releaseLatest!: () => void;
    const staleRead = new Promise<void>(resolve => {releaseStale = resolve;});
    const latestRead = new Promise<void>(resolve => {releaseLatest = resolve;});
    const fetch = globalThis.fetch;
    let accountReads = 0;
    vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit = {}) => {
        const read = path === "/api/account" ? ++accountReads : 0;
        // Capture the backend snapshot before holding the response in flight.
        const response = await fetch(path, init);
        if (read === 2) await staleRead;
        if (read === 3) await latestRead;
        return response;
    }));
    try {
        render(h(AccountSettings));
        await screen.findByText("No tokens yet.");
        fireEvent.click(screen.getByRole("button", {name: "New token"}));
        change("Name", "CI");
        change("Your password", "my-password");
        fireEvent.click(screen.getByRole("button", {name: "Create token"}));
        await waitFor(() => expect(accountReads).toBe(2));
        change("Current password", "my-password");
        change("New password", "new-password-123");
        change("Confirm new password", "new-password-123");
        await act(async () => {
            fireEvent.click(screen.getByRole("button", {name: "Update password"}));
        });
        expect(requests.map(request => request.path)).toEqual(["/api/account/tokens", "/api/account/password"]);
        await act(async () => {releaseStale();});
        await waitFor(() => expect(accountReads).toBe(3));
        expect(screen.queryByText(/Password updated\./)).toBeNull();
        await act(async () => {releaseLatest();});
        await screen.findByText(/Password updated\./);
        expect(screen.getByText("No tokens yet.")).toBeTruthy();
        expect(screen.queryByText("Firefox · Computer")).toBeNull();
        expect(screen.queryByRole("button", {name: "Saving…"})).toBeNull();
        expect(accountReads).toBe(3);
    } finally {
        await act(async () => {releaseStale(); releaseLatest();});
    }
});

it("lists owned session metadata and revokes only a selected non-current opaque handle", async () => {
    render(h(AccountSettings));
    await screen.findByText("Firefox · Computer");
    expect(screen.queryByLabelText("Session ID")).toBeNull();
    const current = screen.getByText("Current session").closest("li")!;
    expect(within(current).queryByRole("button", {name: "Revoke session"})).toBeNull();
    expect(within(current).getByText(/Use Log out/)).toBeTruthy();
    const other = screen.getByText("Firefox · Computer").closest("li")!;
    expect(within(other).getByText(/192\.0\.2\.10/)).toBeTruthy();
    expect(other.querySelectorAll("time")).toHaveLength(3);
    expect(other.querySelector("time")!.textContent).not.toBe(otherSession.createdAt);
    fireEvent.click(within(other).getByRole("button", {name: "Revoke session"}));
    expect(requests).toEqual([]);
    change("Password for session", "my-password");
    sessionsRevoked = true;
    fireEvent.click(screen.getByRole("button", {name: "Confirm revoke session"}));
    await screen.findByText("Session revoked.");
    expect(requests[0]).toEqual({path: "/api/account/revoke-session", body: {password: "my-password", sessionID: otherSession.id}, method: "POST"});
    await waitFor(() => expect(screen.queryByText("Firefox · Computer")).toBeNull());
    expect(screen.queryByLabelText("Password for session")).toBeNull();
});

it.each([
    ["Mozilla/5.0 (iPhone) Version/18.0 Mobile/15E148 Safari/604.1", "Safari · Phone"],
    ["Mozilla/5.0 (iPad) Version/18.0 Mobile/15E148 Safari/604.1", "Safari · Tablet"],
    ["Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Safari/537.36", "Chrome · Tablet"],
    ["Mozilla/5.0 (Linux; Android 14) Chrome/130.0 Mobile Safari/537.36", "Chrome · Phone"],
    ["Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36 Edg/130.0", "Edge · Computer"],
    ["Unrecognized client", "Unknown device"],
])("shows a compact device label for %s", async (userAgent, label) => {
    const fetch = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
        if (path !== "/api/account") return fetch(path, init);
        return new Response(JSON.stringify({status: "success", data: {account: {roles: []}, sessions: [{...otherSession, userAgent}], tokens: []}}));
    }));
    render(h(AccountSettings));
    const row = (await screen.findByText(label)).closest("li")!;
    expect(row.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    const details = row.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(within(details).getByText(userAgent)).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", {name: "Revoke session"}));
    expect(await screen.findByLabelText("Password for session")).toBeTruthy();
});
