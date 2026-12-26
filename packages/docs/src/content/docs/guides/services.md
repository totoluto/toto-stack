---
title: Services
description: Share typed application services and use notifications, email, and structured logging.
sidebar:
  order: 3
---

Services, routes and jobs get what they need through their constructor (constructor injection). `createServer()` is the one place that wires them: the `services` factory receives the stack's services and returns your own; `routes`, `cronJobs`, `backgroundServices` and the hooks then receive both, fully typed. Keep domain logic in services rather than duplicating it across routes and jobs. This page also covers the notification, email, and logging services available out of the box.

## Custom services

Generate a service with `npx toto-cli add service AuditLog`: it writes `server/services/AuditLogService.ts` and registers it in `createServices()` (`server/services/index.ts`). Written by hand, a service is a plain class:

```ts
// server/services/AuditLogService.ts
import {Logger, type ResolvedStackConfig} from "toto-stack";

export class AuditLogService {
    private readonly log = new Logger("Audit");

    constructor(private readonly config: ResolvedStackConfig) {}

    record(userId: number, action: string): void {
        this.log.info(action, {userId, production: !this.config.isDev});
    }
}
```

```ts
// server/services/index.ts
import type {AppServices, StackServices} from "toto-stack";
import {AuditLogService} from "./AuditLogService";

export function createServices(stack: StackServices) {
    return {
        auditLogService: new AuditLogService(stack.config),
    };
}

/** What routes, jobs and hooks receive: the stack's services and the app's. */
export type Services = AppServices<ReturnType<typeof createServices>>;
```

```ts
// server/index.ts (excerpt)
const server = createServer({
    prisma,
    services: createServices,
    routes,                      // (services: Services) => [new AuditRoute(services.auditLogService), ...]
    hooks: {
        onReady: services => services.auditLogService.record(0, "server started"),
    },
});
```

- Pass each class only the services it uses. Tests then construct it directly with fakes: `new AuditRoute(fakeAuditLog)`.
- App service types are inferred from the factory; no module augmentation is needed.
- A service name that clashes with a stack service throws at construction.
- The stack's services (`StackServices`) are `config`, `prisma`, `sessionStore`, `sessionService`, `notificationService`, `notificationChannelService`, `emailService`, `userService`, `mfaService`, `authRateLimiter`, `authService`, `setupService` and `requestSecurity`.

## Notifications

Notifications go to **channels** that users and admins set up in the settings (Settings > Notifications, backed by [`/api/notifications`](/toto-stack/http/notifications/)), never to destinations in code. Each user manages their own channels; admins also manage shared ones, such as a team Discord. Each channel picks the events it receives, from a minimum level up.

The app declares what it can send and raises it:

```ts
import {createServer} from "toto-stack";
import {prisma} from "./prisma.js";

createServer({
    prisma,
    notifications: {
        events: {
            "invoice.paid": {label: "Invoice paid"},
            "backup.failed": {label: "Backup failed", levels: ["warning", "critical"]},
        },
    },
});

// In a service that received services.notificationService:
await notificationService.notify("backup.failed", {title: "Backup failed", message: "nas: disk full"}, {level: "critical", users: [ownerId]});
```

- **Who receives it:** every enabled shared channel subscribed to the event, and the subscribed personal channels of the users in `users`. Pass the users who may see what the event is about; the stack doesn't know your permissions.
- `notify()` never rejects for delivery failures: channels are sent to in parallel, each outcome is stored on the channel (last delivery, last error) and failures are logged. After 10 failures in a row a channel turns itself off. It throws a `TypeError` for an undeclared event or level.
- Delivery runs in the server process without a queue: a notification being sent during a crash is lost.

**Channel types.** Discord, Slack, Telegram, email (while SMTP is configured), webhook (`{title, message, metadata, timestamp}` as JSON), ntfy and Gotify are built in. Add your own, for example push notifications for a companion app:

```ts
import type {NotificationChannelType} from "toto-stack";

const push: NotificationChannelType = {
    label: "Phone app",
    fields: [{key: "deviceToken", label: "Device token", kind: "text", secret: true}],
    createHandler: settings => ({send: payload => pushService.send(settings.deviceToken, payload)}),
};

createServer({prisma, notifications: {events, channelTypes: () => ({push})}});
```

- `fields` become the form in the settings. Values are strings; `url` fields must be http(s), `email` fields addresses. A type with an `email` field delivers nothing until the address is confirmed through the link mailed to it.
- `secret` fields are never sent back to the browser in full.
- `send` gets the payload from `notify()` plus `event` (the event key, unset for test sends) and the payload's optional `ref`, which says what it is about (e.g. `"monitor/8"`) so an app can open it. The built-in handlers show neither.
- `createHandler` returns an object with `send(payload): Promise<void>` that rejects when delivery fails. Throw a `TypeError` for invalid settings: users see its message. Pass `options.publicOnly` on to HTTP requests (the built-in handlers take it as an option): it keeps personal channels off the server's local network. A custom handler that makes its own requests must check the address it connects to, not only the URL beforehand, or DNS rebinding gets around the check.

Channel settings are stored encrypted with `OTP_ENCRYPTION_KEY`; without it, channels can't be added. The handler classes (`DiscordHandler`, `SlackHandler`, `TelegramHandler`, `EmailHandler`, `GenericWebhookHandler`, `NtfyHandler`, `GotifyHandler`) are exported for your own types: they validate their settings at construction, time out after 5 s (`{timeoutMs}`), don't follow redirects and escape text for each target's markup.

## Email

Email is enabled when `email.smtp` is configured or `SMTP_HOST` is set; `SMTP_FROM` is then required.

```ts
import type {EmailService} from "toto-stack";

export async function sendWelcome(emailService: EmailService, to: string): Promise<void> {
    if (!emailService.isConfigured) return;
    await emailService.send({to, subject: "Welcome", text: "Your account is ready."});
}
```

- `send()` rejects when email isn't configured or the SMTP server refuses the message. When email isn't configured, a single warning is logged at the first attempt.
- nodemailer is loaded on the first send and uses one pooled connection, which closes after 30 s idle and on `stop()`.
- **Escape every value you interpolate into `html`.** The stack doesn't template your HTML.

## Logging

```ts
import {getRequestId, Logger} from "toto-stack";

const log = new Logger("Billing");
log.info("Invoice created", {invoiceId: 42});
log.error("Charge failed", new Error("card declined")); // Errors are serialized under `err`
log.debug(`request ${getRequestId() ?? "-"}`);
```

- **Production:** one JSON object per line on stdout (pino): `{level, time, service, requestId?, msg, ...fields}`.
- **Development:** readable lines. Warnings and errors go to stderr.
- **Levels:** `debug`, `info`, `warn`, `error` and `silent`. Set the level with `logger.level` or `LOG_LEVEL`.
- **Process-wide.** Loggers and `console` are process-global, so two things are not per server instance:
  - the level and format: the most recently created server sets them;
  - the console patch: the first server started with `logger.patchConsole` (default `true`) installs it, and stopping that server undoes it.
- **Console:** while the patch is active, `console.log/info/debug/warn/error` go through the logger, tagged `console`.
- **Request ids:** every request gets a random id, never taken from the client and echoed in the `X-Request-Id` response header. `getRequestId()` returns it inside a request, and JSON logs include it.
- **Secrets:** the stack never logs passwords, tokens or keys. The generated one-time setup token is written directly to stderr instead of the log, so it stays out of log pipelines. See [Security](/toto-stack/operate/security/#first-run-setup).

## Resource ownership

Services are constructed by `createServer()`, before listening. Start timers and connections in a [background service](/toto-stack/guides/background-jobs/) or lifecycle hook, not as import-time side effects. Close long-lived websocket connections in `beforeShutdown`, and release application resources such as Prisma in `onShutdown`. Also release them if startup fails, because ready-only shutdown hooks do not run on every failed startup.

See [Architecture](/toto-stack/start/architecture/#server-lifecycle) for lifecycle ordering and the [TypeScript API](/toto-stack/api/) for service contracts.
