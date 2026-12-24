<div align="center">
  <img src="packages/docs/src/assets/logo.svg" width="96" alt="toto-stack logo">
  <h1>toto-stack</h1>
  <p>A secure foundation for full-stack TypeScript apps: authentication, roles, sessions and deployment are done, so you write the product.</p>
  <p>
    <a href="https://www.npmjs.com/package/toto-stack"><img alt="npm" src="https://img.shields.io/npm/v/toto-stack?style=flat-square&color=4f63d6"></a>
    <img alt="Node 22.22+" src="https://img.shields.io/badge/Node-22.22+-87a2ff?style=flat-square">
    <img alt="Express 5" src="https://img.shields.io/badge/Express-5-87a2ff?style=flat-square">
    <img alt="Prisma 7" src="https://img.shields.io/badge/Prisma-7-87a2ff?style=flat-square">
    <img alt="React 19" src="https://img.shields.io/badge/React-19-87a2ff?style=flat-square">
    <img alt="MIT" src="https://img.shields.io/badge/license-MIT-a9bcff?style=flat-square">
  </p>
</div>

![toto-stack architecture: browser through Traefik into createServer, middleware, built-in and app routes, injected services, Prisma and MariaDB](packages/docs/src/assets/architecture.svg)

## What you get

- **Sign-in done right.** First-run owner setup, Argon2id passwords, TOTP two-factor authentication (required for owners and admins), access tokens and session revocation.
- **Secure by default.** Prisma-backed sessions with idle and absolute timeouts, CSRF protection, an origin allowlist, helmet/CSP and rate limits.
- **Roles and users.** Owner/admin hierarchy plus your own roles, built-in user management, role-aware React navigation.
- **Plain constructor injection.** Routes and services take what they need; `createServer()` wires them, fully typed.
- **Generators.** `npx toto-cli add route` and `add service` write the file and register it.
- **Ready to ship.** Background services, cron jobs, notifications (email, Discord, Slack, Telegram), Docker Compose with Traefik and HTTPS, migrations and health checks.

## Quick start

Requires Node.js 22.22+ and Docker.

```bash
npm create toto-app@latest my-app && cd my-app
npm install
docker compose up -d --wait db && npm run db:deploy
npm run dev                      # client on http://localhost:3000, API on :3001
```

Open http://localhost:3000/login and create the owner with the `SETUP_TOKEN` from the generated `.env`.

## Documentation

Everything lives on the **[documentation site](https://totoluto.github.io/toto-stack/)**:

| | |
|---|---|
| [Quick start](https://totoluto.github.io/toto-stack/start/quick-start/) · [Architecture](https://totoluto.github.io/toto-stack/start/architecture/) | Create an app, or add toto-stack to an existing one |
| [Routes](https://totoluto.github.io/toto-stack/guides/routes/) · [Services](https://totoluto.github.io/toto-stack/guides/services/) · [Jobs](https://totoluto.github.io/toto-stack/guides/background-jobs/) | Build your app |
| [Configuration](https://totoluto.github.io/toto-stack/operate/configuration/) · [Deployment](https://totoluto.github.io/toto-stack/operate/deployment/) · [Security](https://totoluto.github.io/toto-stack/operate/security/) | Configure, deploy and the security model |
| [HTTP API](https://totoluto.github.io/toto-stack/http/overview/) · [TypeScript API](https://totoluto.github.io/toto-stack/api/) · [CLI](https://totoluto.github.io/toto-stack/reference/cli/) | Reference |
| [Upgrading](https://totoluto.github.io/toto-stack/maintain/upgrading/) · [Contributing](https://totoluto.github.io/toto-stack/maintain/contributing/) | Maintain |

## Packages

| Package | |
|---|---|
| [`toto-stack`](packages/stack) | The framework: server (`toto-stack`), React helpers (`toto-stack/client`), shared types (`toto-stack/shared`) and the `toto-cli` generator |
| [`create-toto-app`](packages/create-toto-app) | Scaffolds a ready-to-run app from [`template/`](packages/create-toto-app/template) |
| [`packages/docs`](packages/docs) | The documentation site (Astro Starlight) |

## Development

```bash
npm ci
npm run check          # build, lint, typecheck, tests, template build
npm run docs:dev       # documentation site
```

See [Contributing](https://totoluto.github.io/toto-stack/maintain/contributing/) for test suites, conventions and releases. Report vulnerabilities privately: [security policy](https://totoluto.github.io/toto-stack/operate/security/#reporting-a-vulnerability).

<p align="center"><sub>MIT © totoluto</sub></p>
