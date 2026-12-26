# toto-stack

## 3.2.0

### Minor Changes

- Channel handlers get the event key (`payload.event`, set by `notify()`) and an optional `payload.ref` that says what the notification is about (e.g. `"monitor/8"`), so a channel type for an app can open the right screen. The built-in handlers show neither. [#85](https://github.com/totoluto/toto-stack/pull/85) by [@totoluto](https://github.com/totoluto)

- `DELETE /api/account/tokens/current` lets an access token delete itself, so a device can sign out without a session. Called without a token it answers 400 `BEARER_REQUIRED`. [#85](https://github.com/totoluto/toto-stack/pull/85) by [@totoluto](https://github.com/totoluto)

## 3.1.0

### Minor Changes

- `req.user.token` (`{id, fullAccess}`) marks requests authenticated by an access token, also in `GET /api/auth/me`. Apps with permissions that don't come from roles, such as per-record grants, can leave them out for limited tokens. [#83](https://github.com/totoluto/toto-stack/pull/83) by [@totoluto](https://github.com/totoluto)

## 3.0.0

### Major Changes

- Access tokens replace the single API key per user. A user creates any number of named tokens (from a session, with password confirmation), each with all of their roles (`fullAccess`, follows later changes) or a subset, and an expiry: never, a date, or a number of days after the last use. Token roles reference the user's `UserRole` rows, so taking a role from a user removes it from their tokens; changing a user's roles now only deletes the removed assignments. A password change deletes every token. [#81](https://github.com/totoluto/toto-stack/pull/81) by [@totoluto](https://github.com/totoluto)

    Token creation, role replacement and password changes lock the user's row, so concurrent requests can't merge roles, exceed the token limit or create a token that outlives a password change. A token's last use is recorded only for accepted requests.

    Breaking: `POST /api/account/password` and `POST /api/account/mfa/disable` are session only (a token's roles can be narrower than its user's). `POST`/`DELETE /api/account/api-key`, `User.apiKey`, `account.apiKeyEnabled` and `UserService.issueApiKey`/`revokeApiKey`/`getByApiKey`/`hashApiKey`/`API_KEY_PREFIX` are removed. New: `POST /api/account/tokens`, `DELETE /api/account/tokens/:id`, `tokens` in `GET /api/account`, `services.accessTokenService`, the `AccessToken` and `AccessTokenRole` models and the error codes `TOKEN_NOT_FOUND`, `TOKEN_LIMIT` and `TOKEN_ROLE_NOT_OWNED`. The template migration `2_access_tokens` moves existing API keys into tokens, so keys in use keep working; see the upgrade guide.

    Security fixes: a password hash upgrade at login only replaces the hash it verified, so it can't undo a concurrent password change. Password changes and turning MFA on or off sign out the other sessions in the same transaction. Pending TOTP secrets (setup, enrollment at sign-in, account MFA) are sealed with `OTP_ENCRYPTION_KEY` in the session row. Personal notification channels check the address again at connect time, so DNS rebinding can't reach the local network, and IPv6 forms that embed an IPv4 address count as non-public. `UserService.updatePassword`, `enableMfa` and `disableMfa` take an optional `keepSessionId` and sign out the user's other sessions themselves.

## 2.1.0

### Minor Changes

- App roles can require MFA like owner and admin: `security: {mfaRoles: ["docker-admin"]}`. Such users enroll at their next sign-in and can't turn MFA off. `GET /api/account` returns `account.mfaRequired`, `GET /api/users` returns `mfaRoles`, and `requiresMfa(roles, mfaRoles)` takes the list; the template's settings use them. [#79](https://github.com/totoluto/toto-stack/pull/79) by [@totoluto](https://github.com/totoluto)

## 2.0.1

### Patch Changes

- Fix two notification channel bugs: personal channels refused every IPv4 address (the IPv4-mapped IPv6 range in the local-network check matched all IPv4 hosts, so Discord, Slack, Telegram and ntfy.sh answered "not a public address"), and on MariaDB 11.8 a channel getting several notifications at once lost its delivery status ("Record has changed since last read"). [#77](https://github.com/totoluto/toto-stack/pull/77) by [@totoluto](https://github.com/totoluto)

## 2.0.0

### Major Changes

- Notifications are now channels that users and admins manage in Settings > Notifications, instead of handlers configured in code. Every user adds their own channels (Discord, Slack, Telegram, email, webhook, ntfy, Gotify) and picks per channel which events they receive and from which level up; admins also manage shared channels. Apps declare their events in `createServer({notifications: {events}})`, raise them with `notificationService.notify(event, payload, {level, users})`, and can add channel types (`notifications.channelTypes`), for example push notifications. [#74](https://github.com/totoluto/toto-stack/pull/74) by [@totoluto](https://github.com/totoluto)

    **Breaking:** `notifications.handlers`, `sendToAll`, `sendToHandlers`, `registerHandler`, `listHandlers`, `hasHandler`, `sendNotificationSchema`, the template's `NotificationRoute` and the codes `NO_HANDLERS` and `UNKNOWN_HANDLER` are removed. The new `NotificationChannel` model needs a migration (template: `1_notification_channels`), and channels need `OTP_ENCRYPTION_KEY`. Personal channels can't reach the local network, and email channels receive nothing until their address is confirmed. See the upgrade notes for 2.0.

### Patch Changes

- Update dependencies: helmet 9 (`security.csp` directive values must be strings or arrays, and invalid ones are now errors instead of warnings), tsdown 0.23.10, mysql2 3.27 and, in the template, tsx 4.23.16, Node 26.15.1 and Traefik 3.8.2. [#76](https://github.com/totoluto/toto-stack/pull/76) by [@totoluto](https://github.com/totoluto)

## 1.1.0

### Minor Changes

- Add `PUT /api/users/:id/roles` so owners and admins can change another user's roles, with the same rules as creating and deleting users (password confirmation, grantable roles only, owners and your own account protected). The template's Users settings get an inline role editor. [#70](https://github.com/totoluto/toto-stack/pull/70) by [@totoluto](https://github.com/totoluto)

## 1.0.0

### Major Changes

- Require two-factor authentication for admins as well as owners. An owner or admin without MFA gets the new `mfa-setup` state (with a QR code) after the password step and signs in only after enrolling through `POST /api/auth/login/enroll`. Existing sessions and API keys of owners/admins without MFA stop authenticating, and `POST /api/account/mfa/disable` answers `403 MFA_REQUIRED` for them. The template's sign-in screen handles the enrollment and its settings hide the turn-off for these accounts. [#58](https://github.com/totoluto/toto-stack/pull/58) by [@totoluto](https://github.com/totoluto)

- Replace the shared `Dependencies` object with constructor injection. Routes, services and jobs take the services they use as constructor parameters; `createServer()` wires them through factories (`routes: services => [new TodoRoute(services.userService)]`). App service types are inferred from the `services` factory, so the `CustomServices` augmentation is gone. `Dependencies`, `CustomServices`, `StackState` and `RouteClass` are removed; use `StackServices` and `AppServices`. `server.dependencies` is now `server.services`. See the upgrading guide. [#58](https://github.com/totoluto/toto-stack/pull/58) by [@totoluto](https://github.com/totoluto)

### Minor Changes

- `create-toto-app` now makes the initial commit ("Initial commit from create-toto-app") after `git init`, keeping the generated `.env` out of it. Without a git identity the repository is still created, with a note to commit the staged files yourself. [#58](https://github.com/totoluto/toto-stack/pull/58) by [@totoluto](https://github.com/totoluto)

- New `>_` logo in the template (also used as the favicon). Documentation now lives only on the documentation site; the package READMEs link there. [#61](https://github.com/totoluto/toto-stack/pull/61) by [@totoluto](https://github.com/totoluto)

- Show role labels instead of raw role keys in the template (users table, role picker, dashboard, settings). Labels live in `client/src/lib/roles.ts`; unlabelled app roles are humanized (`custom-role` becomes "Custom role"). [#60](https://github.com/totoluto/toto-stack/pull/60) by [@totoluto](https://github.com/totoluto)

- `GET /api/users` also returns the configured role names (`roles`). The template's "Create user" form offers them as a multi-select (checkbox chips) instead of a comma-separated text field, with owner and admin locked for admins. [#58](https://github.com/totoluto/toto-stack/pull/58) by [@totoluto](https://github.com/totoluto)

- Redesign the template's landing page (top bar, hero with a getting-started terminal, feature grid, footer), tighten the sign-in card, and replace the dashboard's placeholder panels with the account details and accurate next steps (`toto-cli` generators). [#58](https://github.com/totoluto/toto-stack/pull/58) by [@totoluto](https://github.com/totoluto)

- Add the `toto-cli` code generator, shipped as a bin of `toto-stack`: `npx toto-cli add route <Name> [--path] [--public] [--roles]` and `npx toto-cli add service <Name>` write the file and register it. The template gains `server/services/index.ts` (`createServices()` and the `Services` type) and marker comments the generator inserts above. [#58](https://github.com/totoluto/toto-stack/pull/58) by [@totoluto](https://github.com/totoluto)

## 0.2.1

### Patch Changes

- Complete account settings with MFA and API-key status, active-session details, and password-confirmed session revocation. Add a session-only account summary that returns opaque revocation handles without exposing credentials or session data. [#41](https://github.com/totoluto/toto-stack/pull/41) by [@totoluto](https://github.com/totoluto)

## 0.2.0

### Minor Changes

- Promote user management to a built-in API: `GET`/`POST /api/users` and `DELETE /api/users/:id` are now mounted by the framework without app routes. Preserve admin/owner authorization, protected accounts, strict creation validation and secret-free responses. Reject malformed or out-of-range deletion IDs before database access, and load only identity and roles for deletion authorization. [#24](https://github.com/totoluto/toto-stack/pull/24) by [@totoluto](https://github.com/totoluto)

    Existing apps should remove their copied `UsersRoute.ts` and its registration from `server/routes/index.ts`; framework endpoints take precedence over app routes at the same paths. Review any local customizations and move app-specific extensions to distinct paths. No Prisma migration is required.

- Breaking: raise the minimum Node.js version from 22.12 to 22.22.0. Upgrade Node before installing this release or scaffolding an app. [#28](https://github.com/totoluto/toto-stack/pull/28) by [@totoluto](https://github.com/totoluto)

    Refresh runtime, client and build dependencies, including Express, Chalk 6, React Router 8, Vite 8 and the Node 26 container image. Update lint tooling together for ESLint 10 compatibility and retain TypeScript 5 while typescript-eslint does not support TypeScript 7.

    Serve SPA deep links correctly when the public directory has a hidden deployment parent, without relaxing public-root dotfile protection.

## 0.1.1

### Patch Changes

- cc611a9: Add a session revoke api for user managed session invalidation

## 0.1.0

Initial release: a security-focused foundation for Express 5 + Prisma 7 apps. ESM only; Node.js ≥ 22.12, so CommonJS apps load it through `require(esm)`.

- **Server (`createServer`):**
    - Configuration is validated once, from options and environment variables, and every problem is reported together in a `ConfigError`. Development mode is opt-in (`NODE_ENV=development|test`).
    - Lifecycle with `beforeShutdown`/`onShutdown` hooks, request draining and optional signal handling.
- **Authentication:**
    - Password login with TOTP MFA via otplib (RFC 6238, ±1 step, persistent replay protection, optional AES-256-GCM encryption of secrets).
    - First-run owner setup protected by a setup token, with atomic owner creation.
    - Argon2id password hashing (`@node-rs/argon2`, OWASP baseline, configurable; rehashed on login when the parameters change) with bounded load shedding (`security.passwordHashing`, 503 `OVERLOADED`).
    - Only established cryptographic libraries and `node:crypto` primitives; no custom algorithms.
- **Sessions:** Prisma-backed, with absolute and idle timeouts and a `__Host-` cookie in production. No resurrection of revoked sessions; one database read per authenticated request.
- **Protection:** CSRF (session-bound and signed anonymous tokens), origin allowlist, helmet/CSP, and rate limits with a pluggable `RateLimitStore`. Login device cookies keep users from being locked out of browsers they signed in from before.
- **Authorization:** configurable string roles with `owner`/`admin` semantics and add-only role sync. Users issue and revoke their own `toto_` API keys (Bearer).
- **Built-in endpoints** only for what the sign-in flow and account security need: auth (setup, login, MFA, logout, current user, CSRF), the signed-in user's account (password, MFA, API key) and health. One error envelope, in which every error carries a stable `ErrorCode`. Everything else, including user management, notifications and status, is app routes; `createUserSchema` and `sendNotificationSchema` are exported for them.
- **Extensibility:** `BaseRoute` with per-endpoint auth, roles and zod 4 body validation; custom services (`CustomServices`); cron jobs (validated, no overlap); background services; notification handlers (webhook, Discord, Slack, Telegram, email); config-driven SMTP email; structured logging.
- **Client and shared entries:**
    - `toto-stack/client`: `apiFetch` with automatic CSRF handling and typed `ApiError`, `configureApiClient`, `UserProvider`/`useUser`, `NavLinkRole` (React 18/19, react-router 7/8).
    - `toto-stack/shared`: client-safe roles, types and error codes.
- **Prisma models** ship in `toto-stack/prisma/base.prisma` (MySQL/MariaDB).
