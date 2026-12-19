#!/usr/bin/env node
// toto-cli: code generators for a toto-stack app (create-toto-app layout).
// Zero dependencies; run it from the app's root directory.
import {existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync} from "node:fs";
import path from "node:path";
import {parseArgs} from "node:util";
import {pathToFileURL} from "node:url";

const USAGE = `Usage: toto-cli add <route|service> <Name> [options]

  add route <Name>     server/routes/<Name>Route.ts, registered in server/routes/index.ts
      --path <path>    Mount path below /api (default: /<name-in-kebab-case>)
      --public         No authentication required
      --roles <a,b>    Required roles (any of them; owner/admin hierarchy applies)
  add service <Name>   server/services/<Name>Service.ts, registered in server/services/index.ts

  -h, --help           Show this help

Run it from your app's root directory (the one with server/).
`;

const GENERATORS = {
    route: {
        dir: "server/routes",
        suffix: "Route",
        marker: "// npx toto-cli add route <Name> inserts new routes above this line.",
        entry: (className) => `new ${className}(),`,
        source: (className, {path: mountPath, public: isPublic, roles}) => {
            const options = isPublic ? ", {auth: false}" : roles.length > 0 ? `, {roles: [${roles.map((role) => JSON.stringify(role)).join(", ")}]}` : "";
            const access = isPublic ? "public" : roles.length > 0 ? `roles: ${roles.join(", ")}` : "any signed-in user";
            return `import {BaseRoute, respond} from "toto-stack";

/** /api${mountPath} (${access}). Take the services this route needs as constructor parameters. */
export class ${className} extends BaseRoute {
    constructor() {
        super(${JSON.stringify(mountPath)}${options});
    }

    protected registerRoutes(): void {
        this.get("/", (_req, res) => {
            return respond(res, 200, "success", ${JSON.stringify(className.replace(/Route$/, ""))});
        });
    }
}
`;
        },
    },
    service: {
        dir: "server/services",
        suffix: "Service",
        marker: "// npx toto-cli add service <Name> inserts new services above this line.",
        entry: (className) => `${className[0].toLowerCase()}${className.slice(1)}: new ${className}(stack.prisma),`,
        source: (className) => `import type {StackPrismaClient} from "toto-stack";

/** Built in server/services/index.ts; routes and jobs receive it through their constructor. */
export class ${className} {
    constructor(private readonly prisma: StackPrismaClient) {}
}
`,
    },
};

class CliError extends Error {}

/** "invoice-item", "invoiceItem" or "InvoiceItemRoute" -> "InvoiceItem" (without the kind's suffix). */
export function toPascalCase(name, suffix = "") {
    if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(name)) {
        throw new CliError(`Invalid name "${name}": use letters, digits, "-" and "_", starting with a letter.`);
    }
    const pascal = name.split(/[-_]+/).filter(Boolean).map((part) => part[0].toUpperCase() + part.slice(1)).join("");
    const base = suffix && pascal.endsWith(suffix) && pascal !== suffix ? pascal.slice(0, -suffix.length) : pascal;
    if (!base) throw new CliError(`Invalid name "${name}".`);
    return base;
}

export function toKebabCase(pascal) {
    return pascal.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Z])([A-Z][a-z])/g, "$1-$2").toLowerCase();
}

/** Adds the import after the last import and the entry above the marker. Returns false when the marker is missing. */
export function register(source, {importLine, entry, marker}) {
    const lines = source.split("\n");
    const markerIndex = lines.findIndex((line) => line.trim() === marker);
    if (markerIndex === -1) return false;

    const indent = lines[markerIndex].match(/^\s*/)[0];
    lines.splice(markerIndex, 0, `${indent}${entry}`);
    const lastImport = lines.findLastIndex((line) => line.startsWith("import "));
    lines.splice(lastImport + 1, 0, importLine);
    return lines.join("\n");
}

function parseRoles(value) {
    const roles = (value ?? "").split(",").map((role) => role.trim()).filter(Boolean);
    for (const role of roles) {
        if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(role)) throw new CliError(`Invalid role "${role}".`);
    }
    return roles;
}

function add(kind, name, values, cwd, stdout) {
    const generator = GENERATORS[kind];
    if (!generator) throw new CliError(`Unknown generator "${kind}". Use "route" or "service".`);
    if (!name) throw new CliError(`Missing <Name>: toto-cli add ${kind} <Name>`);
    if (!existsSync(path.join(cwd, "server"))) {
        throw new CliError("No server/ directory here. Run toto-cli from your app's root directory.");
    }

    const base = toPascalCase(name, generator.suffix);
    const className = `${base}${generator.suffix}`;
    const mountPath = values.path ?? `/${toKebabCase(base)}`;
    if (!/^\/[a-z0-9][a-z0-9/_-]*$/.test(mountPath) || mountPath.includes("//") || mountPath.endsWith("/")) {
        throw new CliError(`Invalid --path "${mountPath}": use a lowercase path like /invoices or /billing/invoices.`);
    }
    if (values.public && values.roles) throw new CliError("--public and --roles exclude each other.");

    const dir = path.join(cwd, generator.dir);
    const file = path.join(dir, `${className}.ts`);
    if (existsSync(file)) throw new CliError(`${path.relative(cwd, file)} already exists.`);

    mkdirSync(dir, {recursive: true});
    writeFileSync(file, generator.source(className, {path: mountPath, public: values.public, roles: parseRoles(values.roles)}), {flag: "wx"});
    stdout.write(`Created ${path.relative(cwd, file)}\n`);

    const index = path.join(dir, "index.ts");
    const entry = generator.entry(className);
    const importLine = `import {${className}} from "./${className}";`;
    const updated = existsSync(index) && register(readFileSync(index, "utf8"), {importLine, entry, marker: generator.marker});
    if (updated) {
        writeFileSync(index, updated);
        stdout.write(`Registered it in ${path.relative(cwd, index)}\n`);
    } else {
        stdout.write(`Register it yourself in ${path.relative(cwd, index)} (marker comment not found):\n  ${importLine}\n  ${entry}\n`);
    }
}

/** Runs the CLI and returns the exit code. I/O is injectable for tests. */
export function main({argv = process.argv.slice(2), cwd = process.cwd(), stdout = process.stdout, stderr = process.stderr} = {}) {
    try {
        const {values, positionals} = parseArgs({
            args: argv,
            allowPositionals: true,
            options: {
                path: {type: "string"},
                public: {type: "boolean"},
                roles: {type: "string"},
                help: {type: "boolean", short: "h"},
            },
        });
        if (values.help || positionals.length === 0) {
            stdout.write(USAGE);
            return values.help ? 0 : 1;
        }
        const [command, kind, name, ...extra] = positionals;
        if (command !== "add") throw new CliError(`Unknown command "${command}".`);
        if (extra.length > 0) throw new CliError(`Unexpected arguments: ${extra.join(" ")}`);
        add(kind, name, values, cwd, stdout);
        return 0;
    } catch (error) {
        if (!(error instanceof CliError) && !(error instanceof TypeError && error.code?.startsWith("ERR_PARSE_ARGS"))) throw error;
        stderr.write(`toto-cli: ${error.message}\n\n${USAGE}`);
        return 1;
    }
}

function isEntrypoint() {
    if (!process.argv[1]) return false;
    try {
        return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
    } catch {
        return false;
    }
}

if (isEntrypoint()) process.exitCode = main();
