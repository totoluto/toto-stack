---
title: Contributing
description: Develop the repository, run checks, follow public API conventions, and prepare changesets.
sidebar:
  order: 3
---

Set up the repository, choose the right tests, and prepare a focused pull request. For application maintenance rather than framework development, see [Upgrading](/toto-stack/maintain/upgrading/).

To report a security vulnerability, **don't open an issue**; follow the [reporting policy](/toto-stack/operate/security/#reporting-a-vulnerability).

## Development setup

**Requirements:**
- **Node.js ≥ 22.22.0.** CI tests 22.22.0, 22.x, 24.x and 26.x, and `.nvmrc` selects 24. The minimum covers the runtime, React Router 8 and the build/lint toolchain.
- **npm**, which comes with Node. The repository uses npm workspaces and a v3 lockfile; please don't commit pnpm, Yarn or Bun lockfiles.
- **Docker** for the MariaDB integration tests and for running the template app locally. On macOS, Docker Desktop or [Colima](https://github.com/abiosoft/colima) (`colima start`) both work.

```bash
git clone https://github.com/totoluto/toto-stack.git
cd toto-stack
npm ci
npm run build:stack
npm run check
```

**Repository layout:**
- `packages/stack`: the `toto-stack` package.
  - `src/`: the server code.
  - `src/client/` and `src/client.ts`: the `toto-stack/client` entry.
  - `src/shared/` and `src/shared.ts`: the `toto-stack/shared` entry.
  - `prisma/base.prisma`: the models apps copy.
  - `tests/`: the test suites. They also cover the template's code: the test servers mount the template's `server/routes` (so notification tests exercise the copied routes, while user management tests exercise the built-in routes), and `tests/template` tests its client components (happy-dom).
- `packages/create-toto-app`: the CLI (`index.js`, zero dependencies) and its tests (`test/`).
- `packages/create-toto-app/template`: the generated app. It is a workspace member, so in this repository it consumes the local `toto-stack` build exactly like an app consumes the published package.
- `scripts/`: repository tooling, such as the packed-artifact tests.
- `packages/docs`: the documentation site, with manual content under `src/content/docs`.

## Scripts and test suites

The template is a workspace member that consumes the **built** `toto-stack`, so build the stack before running or typechecking the template.

| Script | What it does |
|---|---|
| `npm run dev` | Runs the template app (Vite client on :3000, `tsx watch` server on :3001). Needs the template's `.env` and a database; see below. |
| `npm run build` | `build:stack`, then `build:app`. |
| `npm run build:stack` | Builds `toto-stack` with tsdown into `packages/stack/dist`. |
| `npm run build:app` | Builds the template: Prisma client, Vite client, esbuild server bundle. |
| `npm run lint` / `npm run typecheck` | ESLint over the repository; `tsc` for the stack, then the template. |
| `npm run check` | `build:stack`, `lint`, `typecheck`, `test`, `build:app`. Run it before every pull request; CI runs it too. |
| `npm run docs:dev` / `npm run docs:check` | Serves this site; validates it (see [Documentation](#documentation)). |

| Test command | Needs | When |
|---|---|---|
| `npm test` | nothing | Always. Stack unit and HTTP tests against an in-memory fake Prisma client, plus the CLI tests. Some use the built `dist/`, so run `build:stack` first. |
| `npm run test:coverage` / `npm run test:shuffle -w toto-stack` | nothing | Coverage thresholds; random order (no order dependencies). |
| `npm run test:integration` | MariaDB 11, `TOTO_TEST_DATABASE_URL` | When touching sessions, setup, users, the Prisma contract or the schema. The database is **dropped and recreated**, so its name must contain `test`. Without the variable the suite is skipped; `TOTO_TEST_DB_REQUIRED=1` makes that a failure. |
| `npm run test:artifact` | network on first run | When touching packaging (`exports`, `files`, `bin`, build config, dependencies). Packs both packages and tests the tarballs as npm users get them. `-- --node 22,24,26` repeats the runtime checks on other Node versions. |
| `npm run test:scaffold` | network | When touching the CLI or the template. `-- --db-url mysql://…test…` also migrates and boots the app; `--docker` builds the images; `--docker-db <container>` runs them against that MariaDB. |

A disposable MariaDB for the database-backed suites:

```bash
docker run -d --rm --name toto-mariadb-test -e MARIADB_ROOT_PASSWORD=test -e MARIADB_DATABASE=toto_test -p 127.0.0.1:3307:3306 mariadb:11
TOTO_TEST_DATABASE_URL=mysql://root:test@127.0.0.1:3307/toto_test npm run test:integration
docker stop toto-mariadb-test
```

**Running the template app locally.** The template reads `packages/create-toto-app/template/.env`, which is git-ignored and never packed:

```bash
cd packages/create-toto-app/template
cp sample.env .env    # replace the SESSION_SECRET placeholder; set SETUP_TOKEN and both MYSQL_* passwords
docker compose up -d --wait db
npm run db:deploy
cd ../../.. && npm run dev
```

**CI** runs the unit tests on Node 22.22.0, 22.x, 24.x and 26.x. The CLI tests also run on **Windows**, so keep `create-toto-app` free of POSIX-only paths and shell commands. Dependabot proposes updates for npm dependencies, GitHub Actions, and the template's Node base image and Compose images.

**Writing tests:**
- **Bug fixes** come with a regression test.
- **New suites** go in new files grouped by topic (`packages/stack/tests/<topic>/*.test.ts`).
- **Fakes:** HTTP tests use the in-memory fake Prisma client (`tests/fakePrisma.ts`). Each test app gets its own fake database, and tests must not depend on their order; `npm run test:shuffle -w toto-stack` checks that.
- **Real database:** behaviour that depends on real database semantics (transactions, unique constraints, JSON columns) belongs in the integration suite.

## Coding conventions

- **TypeScript strict mode** everywhere. Avoid `any`, non-null assertions on request data, and casts that hide real type errors. In routes, use `this.currentUser(req)` rather than `req.user!`.
- **Formatting:** follow the style of the file you edit (4-space indentation, double quotes, `import {x} from "y"` without spaces inside braces in the stack). Don't reformat files wholesale. ESLint (`npm run lint`) must pass.
- **Imports:**
  - Inside `packages/stack/src`, use the `@server/*` and `@shared/*` path aliases.
  - Every runtime import must be a declared `dependency` or `peerDependency`. The build fails if code from `node_modules` would be bundled.
  - Re-export types with `export type {…}`.
- **Public API:** everything exported from `src/index.ts`, `src/client.ts` and `src/shared.ts` is public contract.
  - Export services as types only.
  - Keep `client` and `shared` free of Node and server code.
  - Changing the public API needs a changeset that says so.
- **Errors:**
  - Send errors through `AppError`/`sendError` in the standard envelope.
  - New client-visible error conditions get a stable `code` in `ErrorCode` (`packages/stack/src/shared/errorCodes.ts`, exported from all three entries).
  - Every error response the stack sends carries a code; unexposed 5xx errors send only the status's generic code.
  - Never return internal or remote error text to clients.
- **Validation:** request bodies are validated with strict zod schemas, through the `BaseRoute` helpers.
- **Logging:** use `new Logger("Service")`, not `console`. Never log secrets, tokens, password hashes or raw usernames in security contexts.
- **Configuration:** new settings go through `StackConfig` and `resolveConfig`, which also handles any environment fallback. Code outside the config layer doesn't read `process.env`. Invalid values become `ConfigError` issues.
- **No custom cryptography.** Use established libraries (`@node-rs/argon2`, otplib) and standard `node:crypto` primitives (AES-GCM, HMAC, HKDF, `timingSafeEqual`, `randomBytes`). Don't implement algorithms or invent formats; see [Cryptography](/toto-stack/operate/security/#cryptography).
- **No import-time side effects.** The package is `sideEffects: false`; timers start in `start()` and stop in `stop()`.
- **Schema changes:**
  - Change `packages/stack/prisma/base.prisma` and the models in the template's `prisma/schema.prisma` together.
  - Add a template migration.
  - Describe the change in the changeset ([upgrade procedure](/toto-stack/maintain/upgrading/#schema-changes)).
- **Documentation:**
  - This site is the single source of truth. Update the relevant pages and the changeset in the same pull request as the behaviour change; the READMEs only link here.
  - Code snippets in the docs must compile against the package.

### Why there are `overrides` in two places

`@prisma/adapter-mariadb@7.10.0` pins a `mariadb` driver version with known vulnerabilities, and pulls in other affected transitive versions. npm `overrides` replace them (`mariadb`, `mysql2`, `deepmerge-ts`).

**npm honours `overrides` only in the root `package.json` of the project being installed**, so the override has to live in two places:
- **The root `package.json`** covers installs of this monorepo, including the template as a workspace member. npm ignores overrides in workspace `package.json` files.
- **The template's `package.json`** ships the same overrides to every generated app, where the app is the root project.

Keep these database dependency overrides identical, and remove them from both places once Prisma updates its pin. The monorepo also has a docs-only Starlight override that does not belong in generated apps. Check with `npm ls mariadb` and `npm audit --omit=dev`, in the repository and in a freshly scaffolded app.

## Commits and pull requests

- Use **[Conventional Commits](https://www.conventionalcommits.org/)**: `type(scope): summary`.
  - Types in use: `feat`, `fix`, `perf`, `refactor`, `test`, `build`, `ci`, `docs`, `chore`.
  - Mark breaking changes with `!` (`fix(sessions)!: …`) and explain them in the body.
- Keep commits small and logical.
- Before opening a pull request, run `npm run check`.
- Add a changeset for any user-visible change (below).

## Changesets

Releases are managed with [Changesets](https://github.com/changesets/changesets). For every pull request that changes published behaviour (`toto-stack`, `create-toto-app` or the template it ships), add a changeset:

```bash
npm run changeset
```

1. Pick the affected package(s) and the bump: **major** for anything breaking, including Prisma schema changes, **minor** for new features, **patch** for fixes.
2. Write the summary for users: what changed, and what they must do.
3. Call out schema changes and breaking changes explicitly.

The two packages form a **fixed group**: they are always released together with the same version. The CLI stamps that version into generated apps as `toto-stack: ^<version>`.

Docs-only and test-only changes don't need a changeset. The changelogs (`packages/*/CHANGELOG.md`) are written by Changesets; don't edit them by hand.

## Releases

Publishing happens only from GitHub Actions; nobody publishes from a laptop.

1. Merged changesets accumulate on `master`. On every push, [`release.yml`](https://github.com/totoluto/toto-stack/blob/master/.github/workflows/release.yml) opens or updates a **"chore(release): version packages"** pull request (`npm run version-packages`). It bumps both versions, writes the changelogs, updates the template's `toto-stack` range and refreshes the lockfile.
2. A maintainer reviews and merges that pull request.
3. If publishing is enabled, the workflow runs `npm run check` on the merged commit, packs both packages, and publishes them with **npm trusted publishing** (GitHub OIDC, in the `npm` environment) with provenance. No long-lived npm token exists. It then pushes the `toto-stack@x.y.z` and `create-toto-app@x.y.z` tags and creates GitHub releases.

Pull requests opened by the workflow's `GITHUB_TOKEN` don't trigger CI; the publish job re-runs the checks itself.

`master` is protected by a ruleset: changes land through pull requests with linear history (squash or rebase merge), the "Lint, typecheck, build app, audit" check, and the CodeQL gate (no new high-severity alerts).

### One-time maintainer setup

1. **Trusted publishing** on npmjs.com, for both `toto-stack` and `create-toto-app` (Settings → Trusted publishing): publisher GitHub Actions, user `totoluto`, repository `toto-stack`, workflow `release.yml`, environment `npm`. Then set "Publishing access" to *Require two-factor authentication and disallow tokens*. Trusted publishers can only be configured for packages that already exist, so the very first version was published by hand (`npx changeset publish`).
2. **The `npm` environment** (Settings → Environments), restricted to `master`, optionally with required reviewers.
3. **Workflow pull requests:** Settings → Actions → General → "Allow GitHub Actions to create and approve pull requests".
4. **Enable publishing:** repository variable `NPM_PUBLISH_ENABLED` = `true`. Without it, the workflow only reports unpublished versions.
5. **Code scanning:** with code scanning enabled (Settings → Code security), set the repository variable `CODE_SCANNING_ENABLED` = `true` so `codeql.yml` uploads its results.

## Documentation

This site (`packages/docs`, Astro Starlight, private workspace) is the only documentation. `npm run docs:check` runs the HTTP route coverage tests, compares endpoint documentation with the route registrations, checks Astro/TypeScript, generates the TypeScript API reference, validates internal links and builds the static site.

- Edit guides in `src/content/docs/`; give each page a title, description and sidebar order.
- Each HTTP endpoint heading in `src/content/docs/http/` must contain its exact method and `/api` path, or the coverage check fails.
- Pages under `src/content/docs/api/` are generated from the public entry points and git-ignored: improve source comments instead.
- Internal links must work under the `/toto-stack/` base path. Images live in `src/assets/` (the logo and architecture diagram are also used by the README).
- The Documentation workflow validates every pull request; a build on `master` deploys to GitHub Pages (Settings → Pages → source "GitHub Actions"). The site follows `master` and may include unreleased changes.
- Astro 6 / Starlight 0.40 keep the Node 22.22.0 minimum; upgrade that toolchain as a compatible set.
