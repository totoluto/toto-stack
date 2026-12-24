// @vitest-environment happy-dom
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {createElement as h} from "react";
import {cleanup, fireEvent, render, screen, waitFor, within} from "@testing-library/react";
import {clearCsrfToken, UserAuthState, UserContext, type UserContextType} from "toto-stack/client";
import {UsersSettings} from "@client/components/settings/UsersSettings";
import {roleLabel} from "@client/lib/roles";

const users = [
    {id: 1, username: "primary-owner", roles: ["owner"], otpEnabled: true, createdAt: "2026-01-01T00:00:00Z"},
    {id: 2, username: "current-admin", roles: ["admin"], otpEnabled: false, createdAt: "2026-01-02T00:00:00Z"},
    {id: 3, username: "other-admin", roles: ["admin"], otpEnabled: true, createdAt: "2026-01-03T00:00:00Z"},
    {id: 4, username: "app-user", roles: ["editor"], otpEnabled: false, createdAt: "2026-01-04T00:00:00Z"},
];
const ROLES = ["owner", "admin", "editor", "custom-role", "unknown-role"];
const MFA_ROLES = ["owner", "admin", "custom-role"];
const envelope = (data: unknown, status = 200, message = "", code?: string, details?: unknown) => new Response(
    JSON.stringify({status: status < 400 ? "success" : "error", data, message, code, details}),
    {status, headers: {"Content-Type": "application/json"}},
);
function mount(roles = ["admin"], id = 2) {
    const value: UserContextType = {
        user: {id, username: "actor", roles}, loading: false, authStage: UserAuthState.AUTHENTICATED,
        setUser: () => undefined, setAuthStage: () => undefined, logout: async () => undefined,
    };
    return render(h(UserContext.Provider, {value}, h(UsersSettings)));
}
function mockApi(handler?: (url: string, init: RequestInit) => Response | Promise<Response> | undefined) {
    const fetch = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const url = String(input);
        if (url === "/api/auth/csrf") return envelope({token: "token"});
        const answer = handler?.(url, init);
        if (answer) return answer;
        if (url === "/api/users" && (!init.method || init.method === "GET")) return envelope({users, roles: ROLES, mfaRoles: MFA_ROLES});
        throw new Error(`Unexpected request: ${init.method} ${url}`);
    });
    vi.stubGlobal("fetch", fetch);
    return fetch;
}
const row = (name: string) => within(screen.getByRole("row", {name: new RegExp(name)}));
const disabled = (element: HTMLElement) => (element as HTMLButtonElement).disabled;

beforeEach(clearCsrfToken);
afterEach(cleanup);

it("labels role keys instead of showing them raw", () => {
    expect(["owner", "admin", "custom-role", "billing_viewer"].map(roleLabel)).toEqual(["Owner", "Administrator", "Custom role", "Billing viewer"]);
});

describe("Users settings", () => {
    it("requires the actor password for creation and clears both secrets at submission", async () => {
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const fetch = mockApi(async (url, init) => {
            if (init.method === "POST") {
                await held;
                return envelope({user: {id: 5}}, 201);
            }
            return envelope({users, roles: ROLES, mfaRoles: MFA_ROLES});
        });
        mount();
        await screen.findByRole("table", {name: "Users"});
        const confirmation = screen.getByLabelText("Your current password") as HTMLInputElement;
        expect(confirmation.type).toBe("password");
        expect(confirmation.autocomplete).toBe("current-password");
        expect(confirmation.maxLength).toBe(256);
        expect(confirmation.required).toBe(true);
        fireEvent.change(screen.getByLabelText("Username"), {target: {value: "new-user"}});
        fireEvent.change(screen.getByLabelText("Password"), {target: {value: "new-password-123"}});
        fireEvent.submit(screen.getByRole("form", {name: "Create user"}));
        expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
        fireEvent.change(confirmation, {target: {value: "actor-password-123"}});
        fireEvent.submit(screen.getByRole("form", {name: "Create user"}));
        expect(confirmation.value).toBe("");
        expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
        await waitFor(() => expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1));
        const post = fetch.mock.calls.find(([, init]) => init?.method === "POST")!;
        expect(JSON.parse(String(post[1]?.body))).toEqual({username: "new-user", password: "new-password-123", roles: [], currentPassword: "actor-password-123"});
        release();
        await screen.findByText("User created.");
        expect(confirmation.value).toBe("");
    });
    it.each([
        {status: 400, code: "VALIDATION_FAILED", message: "Invalid request", details: [{path: "roles.0", message: "Unknown role"}], expected: "roles.0: Unknown role", roles: "unknown-role"},
        {status: 409, code: "USERNAME_TAKEN", message: "Username already taken.", expected: "Username already taken.", roles: ""},
        {status: 403, code: "ROLE_NOT_GRANTABLE", message: "You may not grant this role.", expected: "You may not grant this role.", roles: "editor"},
        {status: 403, code: "PASSWORD_CONFIRMATION_FAILED", message: "Current password is incorrect.", expected: "Current password is incorrect.", roles: ""},
        {status: 429, code: "RATE_LIMITED", message: "Too many requests. Try again later.", expected: "Too many requests. Try again later.", roles: ""},
    ])("surfaces $code from the server, clears passwords and permits corrected retries", async ({status, code, message, details, expected, roles}) => {
        let posts = 0;
        const fetch = mockApi((url, init) => init.method === "POST" ? (++posts === 1
            ? envelope(undefined, status, message, code, details)
            : envelope({user: {id: 5, username: "new-user", roles: []}}, 201)) : undefined);
        mount();
        await screen.findByRole("table", {name: "Users"});
        fireEvent.change(screen.getByLabelText("Username"), {target: {value: "new-user"}});
        fireEvent.change(screen.getByLabelText("Password"), {target: {value: "new-password-123"}});
        fireEvent.change(within(screen.getByRole("form", {name: "Create user"})).getByLabelText("Your current password"), {target: {value: "actor-password-123"}});
        if (roles) fireEvent.click(screen.getByRole("checkbox", {name: roleLabel(roles)}));
        fireEvent.submit(screen.getByRole("form", {name: "Create user"}));
        expect((await screen.findByRole("alert")).textContent).toBe(expected);
        expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
        expect((screen.getByLabelText("Your current password") as HTMLInputElement).value).toBe("");
        expect((screen.getByLabelText("Username") as HTMLInputElement).value).toBe("new-user");
        const post = fetch.mock.calls.find(([, init]) => init?.method === "POST")!;
        expect(JSON.parse(String(post[1]?.body))).toEqual({username: "new-user", password: "new-password-123", roles: roles ? [roles] : [], currentPassword: "actor-password-123"});
        expect(screen.queryByText("User created.")).toBeNull();
        if (roles) fireEvent.click(screen.getByRole("checkbox", {name: roleLabel(roles)}));
        fireEvent.change(screen.getByLabelText("Password"), {target: {value: "retry-password-123"}});
        fireEvent.change(screen.getByLabelText("Your current password"), {target: {value: "retry-actor-password"}});
        fireEvent.submit(screen.getByRole("form", {name: "Create user"}));
        await screen.findByText("User created.");
        expect(screen.queryByRole("alert")).toBeNull();
        expect(posts).toBe(2);
        expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
        expect((screen.getByLabelText("Your current password") as HTMLInputElement).value).toBe("");
        const retry = fetch.mock.calls.filter(([, init]) => init?.method === "POST")[1];
        expect(JSON.parse(String(retry[1]?.body))).toEqual({username: "new-user", password: "retry-password-123", roles: [], currentPassword: "retry-actor-password"});
    });

    it.each([
        [403, "USER_PROTECTED", "Owner accounts cannot be deleted."],
        [404, "USER_NOT_FOUND", "User not found."],
        [403, "PASSWORD_CONFIRMATION_FAILED", "Current password is incorrect."],
        [429, "RATE_LIMITED", "Too many requests. Try again later."],
    ])("shows a server delete rejection (%s) without removing the user or claiming success", async (status, code, message) => {
        const fetch = mockApi((url, init) => init.method === "DELETE" ? envelope(undefined, status, message, code) : undefined);
        mount();
        await screen.findByRole("table", {name: "Users"});
        fireEvent.click(row("app-user").getByRole("button", {name: "Delete app-user"}));
        fireEvent.change(row("app-user").getByLabelText("Your current password"), {target: {value: "actor-password-123"}});
        fireEvent.click(row("app-user").getByRole("button", {name: "Confirm delete app-user"}));
        expect((await screen.findByRole("alert")).textContent).toBe(message);
        expect(screen.getByRole("row", {name: /app-user/})).toBeTruthy();
        expect(screen.queryByText("User deleted.")).toBeNull();
        expect((row("app-user").getByLabelText("Your current password") as HTMLInputElement).value).toBe("");
        expect(disabled(row("app-user").getByRole("button", {name: "Confirm delete app-user"}))).toBe(true);
        const request = fetch.mock.calls.find(([, init]) => init?.method === "DELETE")!;
        expect(JSON.parse(String(request[1]?.body))).toEqual({currentPassword: "actor-password-123"});
        fireEvent.change(row("app-user").getByLabelText("Your current password"), {target: {value: "retry-actor-password"}});
        expect(disabled(row("app-user").getByRole("button", {name: "Confirm delete app-user"}))).toBe(false);
    });

    it("separates successful creation from a failed list refresh and offers retry", async () => {
        let gets = 0;
        mockApi((url, init) => {
            if (init.method === "POST") return envelope({user: {id: 5}}, 201);
            if (++gets === 2) return envelope(undefined, 403, "Missing permissions", "FORBIDDEN");
            return undefined;
        });
        mount();
        await screen.findByRole("table", {name: "Users"});
        fireEvent.change(screen.getByLabelText("Username"), {target: {value: "new-user"}});
        fireEvent.change(screen.getByLabelText("Password"), {target: {value: "new-password-123"}});
        fireEvent.change(within(screen.getByRole("form", {name: "Create user"})).getByLabelText("Your current password"), {target: {value: "actor-password-123"}});
        fireEvent.submit(screen.getByRole("form", {name: "Create user"}));
        expect((await screen.findByRole("alert")).textContent).toContain("permission");
        expect(screen.getByText("User created.")).toBeTruthy();
        expect(screen.queryByRole("table", {name: "Users"})).toBeNull();
        fireEvent.click(screen.getByRole("button", {name: "Retry loading users"}));
        await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
        await screen.findByRole("table", {name: "Users"});
        expect(gets).toBe(3);
    });

    it("shows an explicit empty state when no users are returned", async () => {
        mockApi(() => envelope({users: [], roles: ROLES}));
        mount();
        expect(await screen.findByText("No users found.")).toBeTruthy();
    });
    it("requires cancellable inline confirmation before deleting, then refreshes the list", async () => {
        let deleted = false;
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const fetch = mockApi(async (url, init) => {
            if (init.method === "DELETE") {
                await held;
                deleted = true;
                return envelope(undefined);
            }
            return envelope({users: deleted ? users.filter(user => user.id !== 4) : users, roles: ROLES, mfaRoles: MFA_ROLES});
        });
        mount();
        await screen.findByRole("table", {name: "Users"});
        fireEvent.click(row("app-user").getByRole("button", {name: "Delete app-user"}));
        expect(row("app-user").getByText("Delete app-user? This also signs them out of all sessions.")).toBeTruthy();
        expect(fetch.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
        const confirmation = row("app-user").getByLabelText("Your current password") as HTMLInputElement;
        expect(confirmation.type).toBe("password");
        expect(confirmation.autocomplete).toBe("current-password");
        expect(confirmation.maxLength).toBe(256);
        expect(disabled(row("app-user").getByRole("button", {name: "Confirm delete app-user"}))).toBe(true);
        fireEvent.click(row("app-user").getByRole("button", {name: "Confirm delete app-user"}));
        expect(fetch.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
        fireEvent.change(confirmation, {target: {value: "cancelled-password"}});
        fireEvent.click(row("app-user").getByRole("button", {name: "Cancel"}));
        expect(screen.queryByRole("button", {name: "Confirm delete app-user"})).toBeNull();
        fireEvent.click(row("app-user").getByRole("button", {name: "Delete app-user"}));
        expect((row("app-user").getByLabelText("Your current password") as HTMLInputElement).value).toBe("");
        fireEvent.change(row("app-user").getByLabelText("Your current password"), {target: {value: "actor-password-123"}});
        fireEvent.click(row("app-user").getByRole("button", {name: "Confirm delete app-user"}));
        expect((row("app-user").getByLabelText("Your current password") as HTMLInputElement).value).toBe("");
        await waitFor(() => expect(fetch.mock.calls.filter(([, init]) => init?.method === "DELETE")).toHaveLength(1));
        const request = fetch.mock.calls.find(([, init]) => init?.method === "DELETE")!;
        expect(String(request[0])).toBe("/api/users/4");
        expect(JSON.parse(String(request[1]?.body))).toEqual({currentPassword: "actor-password-123"});
        expect(disabled(screen.getByRole("button", {name: "Deleting…"}))).toBe(true);
        expect(disabled(screen.getByRole("button", {name: "Create user"}))).toBe(true);
        release();
        await screen.findByRole("table", {name: "Users"});
        await waitFor(() => expect(screen.queryByRole("row", {name: /app-user/})).toBeNull());
        expect(fetch.mock.calls.filter(([url, init]) => String(url) === "/api/users" && (!init?.method || init.method === "GET"))).toHaveLength(2);
        expect(screen.getByText("User deleted.")).toBeTruthy();
    });
    it("clears deletion confirmation when changing target without affecting creation confirmation", async () => {
        mockApi();
        mount(["owner"], 1);
        await screen.findByRole("table", {name: "Users"});
        fireEvent.change(screen.getByLabelText("Your current password"), {target: {value: "create-password"}});
        fireEvent.click(row("app-user").getByRole("button", {name: "Delete app-user"}));
        fireEvent.change(row("app-user").getByLabelText("Your current password"), {target: {value: "delete-password"}});
        fireEvent.click(row("other-admin").getByRole("button", {name: "Delete other-admin"}));
        expect((row("other-admin").getByLabelText("Your current password") as HTMLInputElement).value).toBe("");
        fireEvent.click(row("app-user").getByRole("button", {name: "Delete app-user"}));
        expect((row("app-user").getByLabelText("Your current password") as HTMLInputElement).value).toBe("");
        expect((within(screen.getByRole("form", {name: "Create user"})).getByLabelText("Your current password") as HTMLInputElement).value).toBe("create-password");
    });
    it("offers every configured role as a checkbox, with owner and admin locked for admins", async () => {
        mockApi();
        mount();
        await screen.findByRole("table", {name: "Users"});
        const group = within(screen.getByRole("group", {name: "Roles"}));
        expect(group.getAllByRole("checkbox").map(box => (box as HTMLInputElement).value)).toEqual(ROLES);
        expect(disabled(group.getByRole("checkbox", {name: "Owner"}))).toBe(true);
        expect(disabled(group.getByRole("checkbox", {name: "Administrator"}))).toBe(true);
        expect(disabled(group.getByRole("checkbox", {name: "Editor"}))).toBe(false);
    });
    it("creates an owner-selected account, clears its password, blocks duplicate submissions and refreshes users", async () => {
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        let created = false;
        const fetch = mockApi(async (url, init) => {
            if (url !== "/api/users") return envelope(undefined, 404);
            if (init.method === "POST") {
                await held;
                created = true;
                return envelope({user: {id: 5, username: "new-user", roles: ["owner", "admin", "custom-role"]}}, 201);
            }
            return envelope({users: created ? [...users, {...users[3], id: 5, username: "new-user"}] : users, roles: ROLES, mfaRoles: MFA_ROLES});
        });
        mount(["owner"], 1);
        await screen.findByRole("table", {name: "Users"});
        expect(disabled(row("other-admin").getByRole("button", {name: "Delete other-admin"}))).toBe(false);
        fireEvent.change(screen.getByLabelText("Username"), {target: {value: " new-user "}});
        fireEvent.change(screen.getByLabelText("Password"), {target: {value: "new-password-123"}});
        fireEvent.change(within(screen.getByRole("form", {name: "Create user"})).getByLabelText("Your current password"), {target: {value: "actor-password-123"}});
        for (const role of ["Owner", "Administrator", "Custom role"]) fireEvent.click(screen.getByRole("checkbox", {name: role}));
        expect(screen.getByText(/require two-factor authentication, set up at the first sign-in/)).toBeTruthy();
        const form = screen.getByRole("form", {name: "Create user"});
        fireEvent.submit(form);
        fireEvent.submit(form);
        await waitFor(() => expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1));
        expect(disabled(screen.getByRole("button", {name: "Creating user…"}))).toBe(true);
        expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
        expect((screen.getByLabelText("Your current password") as HTMLInputElement).value).toBe("");
        const post = fetch.mock.calls.find(([, init]) => init?.method === "POST")!;
        expect(JSON.parse(String(post[1]?.body))).toEqual({username: "new-user", password: "new-password-123", roles: ["owner", "admin", "custom-role"], currentPassword: "actor-password-123"});
        expect(new Headers(post[1]?.headers).get("X-CSRF-Token")).toBe("token");
        release();
        await screen.findByRole("row", {name: /new-user/});
        expect(screen.getByText("User created.")).toBeTruthy();
    });
    it("retries a failed list request without an unhandled rejection", async () => {
        let attempts = 0;
        mockApi(url => url === "/api/users" && ++attempts === 1
            ? Promise.reject(new TypeError("offline")) : undefined);
        mount();
        expect((await screen.findByRole("alert")).textContent).toContain("Can't reach the server");
        fireEvent.click(screen.getByRole("button", {name: "Retry loading users"}));
        await screen.findByRole("table", {name: "Users"});
        expect(attempts).toBe(2);
    });
    it("lists account roles, MFA and creation date with protected and self actions disabled for admins", async () => {
        mockApi();
        mount();
        expect(screen.getByText("Loading users…")).toBeTruthy();
        await screen.findByRole("table", {name: "Users"});
        expect(row("primary-owner").getByText("Owner")).toBeTruthy();
        expect(row("primary-owner").getByText("Enabled")).toBeTruthy();
        expect(row("app-user").getByText("Editor")).toBeTruthy();
        expect(row("app-user").getByText("2026-01-04")).toBeTruthy();
        for (const name of ["primary-owner", "current-admin", "other-admin"]) {
            expect(disabled(row(name).getByRole("button", {name: `Delete ${name}`}))).toBe(true);
        }
        expect(disabled(row("app-user").getByRole("button", {name: "Delete app-user"}))).toBe(false);
    });

    it("edits another user's roles inline with the actor password, locking what the actor may not change", async () => {
        const fetch = mockApi((url, init) => init.method === "PUT" ? envelope({user: {id: 4, username: "app-user", roles: ["custom-role"]}}) : undefined);
        mount();
        await screen.findByRole("table", {name: "Users"});
        for (const name of ["primary-owner", "current-admin", "other-admin"]) {
            expect(disabled(row(name).getByRole("button", {name: `Edit roles of ${name}`}))).toBe(true);
        }

        fireEvent.click(row("app-user").getByRole("button", {name: "Edit roles of app-user"}));
        const editor = within(screen.getByRole("form", {name: "Roles of app-user"}));
        expect((editor.getByRole("checkbox", {name: "Editor"}) as HTMLInputElement).checked).toBe(true);
        expect(disabled(editor.getByRole("checkbox", {name: "Administrator"}))).toBe(true);
        fireEvent.click(editor.getByRole("checkbox", {name: "Editor"}));
        fireEvent.click(editor.getByRole("checkbox", {name: "Custom role"}));
        expect(disabled(editor.getByRole("button", {name: "Save roles"}))).toBe(true);
        fireEvent.change(editor.getByLabelText("Your current password"), {target: {value: "actor-password-123"}});
        fireEvent.click(editor.getByRole("button", {name: "Save roles"}));

        await screen.findByText("Roles of app-user updated.");
        const request = fetch.mock.calls.find(([, init]) => init?.method === "PUT")!;
        expect(String(request[0])).toBe("/api/users/4/roles");
        expect(JSON.parse(String(request[1]?.body))).toEqual({roles: ["custom-role"], currentPassword: "actor-password-123"});
        expect(screen.queryByRole("form", {name: "Roles of app-user"})).toBeNull();
    });

    it("warns an owner that promoting a user without MFA signs them out until they enroll", async () => {
        mockApi();
        mount(["owner"], 1);
        await screen.findByRole("table", {name: "Users"});
        fireEvent.click(row("app-user").getByRole("button", {name: "Edit roles of app-user"}));
        const editor = within(screen.getByRole("form", {name: "Roles of app-user"}));
        fireEvent.click(editor.getByRole("checkbox", {name: "Administrator"}));
        expect(editor.getByText(/two-factor authentication at the next sign-in/)).toBeTruthy();
    });
});
