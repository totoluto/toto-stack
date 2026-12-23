// @vitest-environment happy-dom
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {createElement as h} from "react";
import {cleanup, fireEvent, render, screen} from "@testing-library/react";
import {clearCsrfToken} from "toto-stack/client";
import {ServiceSettings} from "@client/components/settings/ServiceSettings";

beforeEach(() => clearCsrfToken());
afterEach(cleanup);
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {status, headers: {"Content-Type": "application/json"}});

describe("Service settings", () => {
    it("disables duplicate checks while pending and rejects a malformed readiness response", async () => {
        let release!: (response: Response) => void;
        const held = new Promise<Response>(resolve => { release = resolve; });
        const fetch = vi.fn(() => held);
        vi.stubGlobal("fetch", fetch);
        render(h(ServiceSettings));
        fireEvent.click(screen.getByRole("button", {name: "Check health"}));
        const pending = screen.getByRole("button", {name: "Checking health…"}) as HTMLButtonElement;
        expect(pending.disabled).toBe(true);
        fireEvent.click(pending);
        expect(fetch).toHaveBeenCalledTimes(1);
        release(json({status: "success", data: {status: "ok", db: "ok", uptimeSeconds: 42}}));
        expect((await screen.findByRole("alert")).textContent).toContain("Unexpected health response");
        expect(screen.queryByLabelText("Service status")).toBeNull();
        expect((screen.getByRole("button", {name: "Check health"}) as HTMLButtonElement).disabled).toBe(false);
    });
    it("shows degraded 503 readiness and retries a network failure", async () => {
        const fetch = vi.fn()
            .mockRejectedValueOnce(new TypeError("offline"))
            .mockResolvedValueOnce(json({status: "degraded", db: "down", uptimeSeconds: 9}, 503))
            .mockResolvedValueOnce(json({message: "bad gateway"}, 502));
        vi.stubGlobal("fetch", fetch);
        render(h(ServiceSettings));
        fireEvent.click(screen.getByRole("button", {name: "Check health"}));
        expect((await screen.findByRole("alert")).textContent).toContain("Can't reach the server");
        fireEvent.click(screen.getByRole("button", {name: "Check health"}));
        await screen.findByText("9 seconds");
        expect(screen.queryByRole("alert")).toBeNull();
        expect(screen.getByLabelText("Service status").textContent).toBe("degraded");
        expect(screen.getByLabelText("Database status").textContent).toBe("down");
        fireEvent.click(screen.getByRole("button", {name: "Check health"}));
        await screen.findByRole("alert");
        expect(screen.queryByLabelText("Service status")).toBeNull();
    });
    it("checks health only on demand and reads its plain response", async () => {
        const fetch = vi.fn(async (input: RequestInfo | URL) => {
            expect(String(input)).toBe("/api/health");
            return json({status: "ok", db: "ok", uptimeSeconds: 1234});
        });
        vi.stubGlobal("fetch", fetch);
        render(h(ServiceSettings));
        expect(fetch).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole("button", {name: "Check health"}));
        await screen.findByText("1234 seconds");
        expect(screen.getByLabelText("Service status").textContent).toBe("ok");
        expect(screen.getByLabelText("Database status").textContent).toBe("ok");
        expect(String(fetch.mock.calls[0]?.[0])).toBe("/api/health");
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});

