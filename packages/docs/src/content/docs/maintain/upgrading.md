---
title: Upgrading
description: Upgrade framework dependencies, copied template files, and Prisma models safely.
sidebar:
  order: 1
---

## Versioning policy

`toto-stack` and `create-toto-app` are released together with the **same version number**: they form a Changesets "fixed" group. A scaffolded app depends on `toto-stack@^<version of the create-toto-app that generated it>`.

Versions follow [semantic versioning](https://semver.org):

| Bump | Example | May contain |
|---|---|---|
| patch | 1.0.0 → 1.0.1 | Bug and security fixes. |
| minor | 1.0.x → 1.1.0 | Backwards-compatible features. No schema changes. |
| major | 1.x → 2.0.0 | **Breaking changes**: API, configuration, HTTP behaviour or **Prisma schema**. |

`npm update toto-stack` brings in minors and patches within your major. Moving to a new major is an explicit step (`npm install toto-stack@^2.0.0`), following the notes below. Only the latest major line receives security fixes.

Every release has notes in the package changelogs (`packages/stack/CHANGELOG.md` and `packages/create-toto-app/CHANGELOG.md`, maintained by Changesets and shipped in both npm packages) and on the GitHub releases page. Breaking changes and schema changes are called out there.

## What updates and what doesn't

| Part of your app | Where it comes from | How it updates |
|---|---|---|
| Server framework: auth, sessions, CSRF, rate limits, the built-in routes (`/api/auth`, `/api/account`, `/api/users`, `/api/notifications`, `/api/health`), `toto-stack/client` (`apiFetch`, `UserProvider`, `NavLinkRole`) | the `toto-stack` package | Version bump, as above |
| Prisma models (`User`, `Role`, `UserRole`, `Session`, `SetupLock`, `NotificationChannel`) | **copied** into your `schema.prisma` | Manually; see [Schema changes](#schema-changes) |
| Client UI (login, MFA and setup screens, layout, styles), `server/index.ts`, the app's routes in `server/routes` (`/api/status`), Dockerfile, compose files, `sample.env`, scripts | **copied** once by `create-toto-app` | Not automatically; port the changes you want |

To see what changed in the template between two releases, diff `packages/create-toto-app/template` between the two release tags (`create-toto-app@<version>`), e.g. `git diff create-toto-app@0.1.0 create-toto-app@0.2.0 -- packages/create-toto-app/template`. Alternatively, scaffold a throwaway app with the new version (`npm create toto-app@<version> tmp-app`) and compare it with yours.

## Upgrading from 1.x to 2.0

Notifications are now channels that users and admins set up in the settings, instead of handlers configured in code.

1. **Schema:** add the `NotificationChannel` model and the `notificationChannels` back-relation on `User` from `toto-stack/prisma/base.prisma`, then create a migration (the template's `prisma/migrations/1_notification_channels` has the SQL). It only adds a table.
2. **Set `OTP_ENCRYPTION_KEY`** if you haven't: channel settings are stored encrypted with it, and channels can't be added without it.
3. **Configuration:** `notifications.handlers` is gone. Declare the events your app sends instead, and recreate the destinations as channels in the UI:

   ```ts
   createServer({
       prisma,
       notifications: {events: {"contact.received": {label: "New contact request"}}},
   });
   ```

4. **Sending:** replace `sendToAll(payload)` and `sendToHandlers(ids, payload)` with `notify(event, payload, {users})`. Shared channels get every event they subscribe to; personal channels only when their user is in `users`. `registerHandler`, `listHandlers` and `hasHandler` are gone; a custom destination becomes a channel type (`notifications.channelTypes`). Results are reported per channel (`{channelId, ok}`).
5. **Routes:** delete `server/routes/NotificationRoute.ts` and its line in `server/routes/index.ts`; `/api/notifications` is built in now. `sendNotificationSchema`, `SendNotificationPayload`, `NotificationHandlers` and the codes `NO_HANDLERS` and `UNKNOWN_HANDLER` are removed.
6. **Client:** port the template's `NotificationsSettings.tsx`, `NotificationChannelForm.tsx`, the channel styles in `settings.css`, and make the notifications section of `Settings.tsx` visible to every user. Confirmation emails link to `/admin/settings?section=notifications&confirm=<token>`.

## Upgrading from 1.0 to 1.1

No breaking changes. The new `PUT /api/users/:id/roles` endpoint is mounted automatically. To let admins use it from your client, port the role editor (`EditRoles` and the "Edit roles" button) from the template's `client/src/components/settings/UsersSettings.tsx`.

## Upgrading from 0.x to 1.0

Install `toto-stack@^1.0.0`. No Prisma migration is required.

**Constructor injection replaces the `Dependencies` object.**

- **Routes:** drop the `dependencies` constructor parameter and the second `super()` argument, and take the services a route uses as constructor parameters instead:

  ```ts
  // before
  constructor(dependencies: Dependencies) { super("/todos", dependencies, {roles: [Role.ADMIN]}); }
  // after
  constructor(private readonly users: UserService) { super("/todos", {roles: [Role.ADMIN]}); }
  ```

  Replace `this.dependencies.x` with the injected field. `this.authService` and `this.requirePasswordConfirmed()` are gone from `BaseRoute`; inject what you need.
- **`routes`** is a factory: change `server/routes/index.ts` from a `RouteClass[]` array to `export const routes = (services: Services) => [new StatusRoute(), new NotificationRoute(services.notificationService)]`.
- **`services`, `cronJobs`, `backgroundServices`, hooks** keep their shape, but receive the services object (`StackServices` plus your app services). Pass each class what it needs (`new NightlyReport(services.prisma)`).
- **Types:** delete the `declare module "toto-stack" { interface CustomServices {...} }` augmentation; app service types are inferred from the `services` factory. `Dependencies`, `CustomServices`, `StackState` and `RouteClass` are removed; use `StackServices` and `AppServices<YourServices>`. `server.dependencies` is now `server.services`.
- To use `toto-cli add service`, add the template's `server/services/index.ts` (`createServices()` and the `Services` type) and pass `services: createServices` to `createServer()`. Keep the marker comments in both index files; the generator inserts above them.

**Admins need two-factor authentication.** After the upgrade, every owner or admin without MFA is asked to enroll an authenticator at their next sign-in, and their existing sessions and API keys stop authenticating until they do. Make sure they sign in promptly: until then, anyone with their password could enroll. Port the template's `Auth.tsx`/`TOTPSetupForm.tsx` changes (the `mfa-setup` state) to your client, or your admins can't complete that step.

**Template changes worth porting:** the role picker and role labels (`client/src/lib/roles.ts`), the redesigned landing page, sign-in card and dashboard, the new logo (`client/src/assets/logo.svg`), and the `/*` root route in `AppRouter.tsx`.

## Upgrade checklist

1. Read the changelog entries between your version and the target. Note breaking changes, new configuration and schema changes.
2. Bump the package: `npm install toto-stack@^<new version>`.
3. Apply any [schema changes](#schema-changes).
4. Run `npm run typecheck`. Changed APIs and a schema that no longer matches `StackPrismaClient` both show up as type errors.
5. Start the app in development. If the configuration is invalid, a `ConfigError` lists every problem.
6. Port template changes you want: UI fixes, Dockerfile, compose files.
7. Deploy. The template's `migrate` service applies migrations before the new app starts.

## Schema changes

The template ships one initial migration (`0_init`) for the complete schema. A major release may change the models in `toto-stack/prisma/base.prisma`, for example by adding a column or an index. The new code expects the new schema, so the migration and the code change ship together.

1. **Compare the models.** The changelog lists the schema changes. You can also diff `node_modules/toto-stack/prisma/base.prisma` of the old and new versions, for example by keeping a copy before upgrading.
2. **Apply the changes** to the stack's models in your `prisma/schema.prisma`, keeping your own columns, relations and models.
3. **Create a migration** in development:

   ```bash
   npx prisma migrate dev --name toto-stack-<version>
   npx prisma generate
   ```

   Review the generated SQL before committing it. Watch for:
   - new `NOT NULL` columns on tables that already have rows (they need a default or a data step);
   - dropped or renamed columns (Prisma drops and re-adds a renamed column unless you edit the SQL);
   - long-running index builds on large tables.
4. **Commit** the migration directory together with the dependency bump.
5. **Deploy.** `prisma migrate deploy` runs the migration before the new app version starts (the `migrate` service, or `npm run db:deploy`). Prisma migrations only go forward: back up the database first, and roll back by restoring the backup or with a new migration.

If you run several instances with rolling deploys, old app instances run against the new schema for a moment. Additive changes (new nullable columns, new tables, new indexes) are safe. The release notes say when a change isn't.

## Keeping the dependency overrides

Generated apps carry npm `overrides` (`mariadb`, `mysql2`, `deepmerge-ts`) that replace vulnerable versions pinned by `@prisma/adapter-mariadb@7.10.0`.

- Keep them until a Prisma 7 release updates its pin.
- Check with `npm ls mariadb` and `npm audit --omit=dev`.
- npm honours `overrides` only in the root `package.json` of the project being installed, which is why the monorepo's own overrides don't reach your app.

## Toolchain versions

- **Node.js:** `>=22.22.0`. CI tests 22.22.0, the latest 22.x, 24.x and 26.x.
- **Prisma:** 7.x. Prisma 8 is not supported. Keep `prisma` and `@prisma/client` on `^7` rather than relying on an unpinned npm tag.
- **React** 18/19 and **react-router** 7/8 for `toto-stack/client`.
