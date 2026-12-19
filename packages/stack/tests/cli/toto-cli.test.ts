import {afterEach, describe, expect, it} from "vitest";
import {spawnSync} from "node:child_process";
import {cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";

const BIN = path.resolve(import.meta.dirname, "../../bin/toto-cli.js");
const TEMPLATE_SERVER = path.resolve(import.meta.dirname, "../../../create-toto-app/template/server");
const dirs: string[] = [];

/** A temp app with the template's server/ directory (routes and services indexes included). */
function app(): string {
    const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "toto-cli-"));
    dirs.push(dir);
    cpSync(TEMPLATE_SERVER, path.join(dir, "server"), {recursive: true, filter: src => !src.includes(`${path.sep}public`)});
    return dir;
}

function cli(cwd: string, ...args: string[]) {
    const result = spawnSync(process.execPath, [BIN, ...args], {cwd, encoding: "utf8"});
    return {code: result.status, stdout: result.stdout, stderr: result.stderr};
}

const read = (dir: string, file: string) => readFileSync(path.join(dir, file), "utf8");

afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true});
});

describe("toto-cli add", () => {
    it("writes a route and registers it in the routes factory", () => {
        const dir = app();
        const result = cli(dir, "add", "route", "invoice-items", "--roles", "admin,editor");
        expect(result.code, result.stderr).toBe(0);

        expect(read(dir, "server/routes/InvoiceItemsRoute.ts")).toContain(`super("/invoice-items", {roles: ["admin", "editor"]});`);
        const index = read(dir, "server/routes/index.ts");
        expect(index).toContain(`import {InvoiceItemsRoute} from "./InvoiceItemsRoute";`);
        expect(index).toMatch(/new InvoiceItemsRoute\(\),\n {4}\/\/ npx toto-cli add route/);
    });

    it("supports public routes and custom paths", () => {
        const dir = app();
        expect(cli(dir, "add", "route", "PingRoute", "--public", "--path", "/health/ping").code).toBe(0);
        expect(read(dir, "server/routes/PingRoute.ts")).toContain(`super("/health/ping", {auth: false});`);
    });

    it("writes a service and registers it in createServices()", () => {
        const dir = app();
        expect(cli(dir, "add", "service", "invoice").code).toBe(0);

        expect(read(dir, "server/services/InvoiceService.ts")).toContain("export class InvoiceService {");
        const index = read(dir, "server/services/index.ts");
        expect(index).toContain(`import {InvoiceService} from "./InvoiceService";`);
        expect(index).toContain("invoiceService: new InvoiceService(stack.prisma),");
    });

    it("never overwrites a file and rejects invalid input", () => {
        const dir = app();
        expect(cli(dir, "add", "route", "Ping").code).toBe(0);
        const before = read(dir, "server/routes/index.ts");

        const again = cli(dir, "add", "route", "Ping");
        expect(again.code).toBe(1);
        expect(again.stderr).toContain("already exists");
        expect(read(dir, "server/routes/index.ts")).toBe(before);

        expect(cli(dir, "add", "route", "../evil").stderr).toContain("Invalid name");
        expect(cli(dir, "add", "route", "X", "--path", "/../x").stderr).toContain("Invalid --path");
        expect(cli(dir, "add", "route", "X", "--public", "--roles", "admin").stderr).toContain("exclude each other");
        expect(cli(dir, "add", "widget", "X").stderr).toContain("Unknown generator");
        expect(existsSync(path.join(dir, "server/routes/XRoute.ts"))).toBe(false);
    });

    it("prints manual registration steps when the marker is gone", () => {
        const dir = app();
        writeFileSync(path.join(dir, "server/routes/index.ts"), "export const routes = () => [];\n");
        const result = cli(dir, "add", "route", "Ping");
        expect(result.code).toBe(0);
        expect(result.stdout).toContain("Register it yourself");
        expect(result.stdout).toContain("new PingRoute(),");
    });

    it("refuses to run outside an app", () => {
        const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "toto-cli-empty-"));
        dirs.push(dir);
        expect(cli(dir, "add", "route", "Ping").stderr).toContain("No server/ directory");
    });
});
