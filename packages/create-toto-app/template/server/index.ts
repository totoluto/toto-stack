import path from "node:path";
import {ConfigError, createServer} from "toto-stack";
import prisma from "./prisma";
import {routes} from "./routes";
import {createServices} from "./services";

/** Logs a startup failure (config errors without a stack trace) and exits. */
async function fail(message: string, err: unknown): Promise<never> {
    console.error(message, err instanceof ConfigError ? err.message : err);
    await prisma.$disconnect().catch(() => undefined);
    process.exit(1);
}

// Configuration comes from the environment (see sample.env); options set here win.
const server = await Promise.resolve().then(() => createServer({
    prisma,
    // The built client next to this file: server/public in development
    // (after `npm run build:client`), dist/public in the production bundle.
    frontend: {dir: path.join(import.meta.dirname, "public")},
    // The app's own services (server/services), built from the stack's.
    services: createServices,
    // The app's API routes: see server/routes. The stack adds the sign-in
    // flow (/api/auth), /api/account, /api/users, /api/notifications and /api/health.
    routes,
    // SIGINT/SIGTERM: drain requests, stop jobs, then onShutdown; a second
    // signal exits immediately.
    shutdown: {handleSignals: true},
    hooks: {
        // The app owns the Prisma client: the stack never disconnects it.
        // onShutdown runs last, when nothing uses the database anymore.
        onShutdown: () => prisma.$disconnect(),
        // onHttpServerCreated: (http, services) => attachSocketIo(http, services.sessionService),
    },
    // Extend here as the app grows:
    // roles: ["editor"],
    // Events users can subscribe to in Settings > Notifications; raise them
    // with services.notificationService.notify("invoice.paid", {title, message}, {users: [ownerId]}).
    // notifications: {events: {"invoice.paid": {label: "Invoice paid"}}},
    // backgroundServices: (services) => [new MyWorker(services.invoices)],
    // cronJobs: (services) => [new MyNightlyJob(services.prisma)],
    // session: {absoluteTimeout: 7 * 24 * 60 * 60 * 1000, idleTimeout: 24 * 60 * 60 * 1000},
})).catch((err) => fail("Invalid configuration:", err));

// A failed start has already cleaned up the server; release the database too.
await server.start().catch((err) => fail("Failed to start the server:", err));
