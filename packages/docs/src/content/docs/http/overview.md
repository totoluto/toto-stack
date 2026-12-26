---
title: HTTP API overview
description: Authentication, CSRF, response envelopes, errors, and limits shared by the HTTP API.
sidebar:
  order: 1
---

All framework and scaffolded app endpoints are mounted under `/api`.

| Ownership | Reference | Installed with |
| --- | --- | --- |
| Framework | [Authentication](/toto-stack/http/auth/), [Account](/toto-stack/http/account/), [Users](/toto-stack/http/users/), [Notifications](/toto-stack/http/notifications/), [Health](/toto-stack/http/health/) | `toto-stack`; always mounted |
| App-owned template | [Status](/toto-stack/http/template/) | `create-toto-app`; editable routes passed to `createServer({routes})` |

Framework security behavior ships with the package. Template routes belong to the generated app: apps may change or remove them, in which case the paths below need not exist. Framework routes mount before app routes; do not reuse their paths.

Start with the conventions below before using an endpoint. Body schemas live in [validation.ts](https://github.com/totoluto/toto-stack/blob/master/packages/stack/src/libs/security/validation.ts); `createUserSchema` and `updateUserRolesSchema` are also exported for app code.

## Conventions

**Envelope.** Every response except `GET /api/health` uses the [standard envelope](#errors): `{status, message, data?, code?, details?}`. Every error carries a `code` (see [Errors](#errors)). Branch on `code`, not `message`.

**Authentication.** A request authenticates in one of two ways:
- **Session cookie:** `connect.sid` in development, `__Host-connect.sid` in production, or your `session.cookieName`.
- **API key:** send an `Authorization` header with the `Bearer` scheme followed by your API key. A request with a Bearer header is authenticated **only** by the key. Its cookies are ignored, and an invalid key gives 401 on protected endpoints; there is no fallback to the session. The public `/api/auth/me` instead returns the `login` state.

**CSRF.** `POST`, `PUT`, `PATCH` and `DELETE` requests under `/api` need an `X-CSRF-Token` header, unless they use Bearer authentication.
- Get the token from `GET /api/auth/csrf`.
- A missing or invalid token gives **403 `CSRF_INVALID`**.
- The CSRF check runs before authentication, so an unauthenticated POST without a token gets 403, not 401.

**Origin.** A request whose `Origin` header isn't in the allowlist gets **403 `ORIGIN_NOT_ALLOWED`** on every path. Requests without `Origin` (curl, server-to-server) pass. `OPTIONS` preflights answer 204.

**Bodies.**
- Use JSON (`Content-Type: application/json`), at most `http.bodyLimit` (default 10 KB).
- Larger bodies get **413 `PAYLOAD_TOO_LARGE`**, malformed JSON **400 `INVALID_JSON`**, and an unsupported encoding or charset **415 `UNSUPPORTED_MEDIA_TYPE`**. The messages are generic; the parser's detail is only logged.
- Schema-validated bodies are strict: unknown fields are rejected with **400 `VALIDATION_FAILED`**, and `details` is `[{path, message}]`.

**Auth failures** (endpoints marked *signed in* or *admin*):
- **401 `UNAUTHORIZED`** (`"Unauthorized access."`) when there is no valid session or access token.
- **403 `FORBIDDEN`** (`"Missing permissions"`) when the user lacks the role.

**Overload.** Endpoints that check a password (login, setup start, and the account and users endpoints with password confirmation) can answer **503 `OVERLOADED`** with `Retry-After: 1` when too many password hashes are already queued (`security.passwordHashing`). Retry after a moment.

**Rate limits.**
- Requests that pass origin/preflight handling, static files included, count against a global limit of **1000 requests per minute per client IP**. Responses carry `X-RateLimit-Limit`, `X-RateLimit-Remaining` and `X-RateLimit-Reset` headers.
- The endpoints below list their additional limits.
- When a limit is exceeded, the response is **429 `RATE_LIMITED`** with a `Retry-After` header (seconds).
- The client IP is Express' `req.ip`, which honours `TRUST_PROXY`. IPv6 clients are grouped per /64, or per /56 for `POST /api/auth/login` and `POST /api/auth/setup/start`, so an attacker can't multiply the budget by rotating the /64s of one delegation.

Unknown `/api` paths answer 404 `NOT_FOUND` (`"API endpoint does not exist"`).

**Notation:**
- *public*: no authentication.
- *signed in*: any authenticated user.
- *admin*: `admin` or `owner`.
- *session only*: requests with a Bearer header are rejected with **400 `BEARER_NOT_ALLOWED`**, because these endpoints read or write session state.


## Your own routes

`BaseRoute` subclasses passed to `createServer({routes})` are mounted under `/api` after the framework routes. The same CSRF and authentication middleware applies; authentication and roles are selected per endpoint. See [BaseRoute](https://github.com/totoluto/toto-stack/blob/master/packages/stack/src/routes/BaseRoute.ts) and the [framework mounting code](https://github.com/totoluto/toto-stack/blob/master/packages/stack/src/routes/index.ts).

## Reference coverage

Endpoint entries use headings of the form `` ### `METHOD /api/path` ``. From the repository root, run `node packages/docs/scripts/check-http.mjs` to compare these pages with registered framework and template routes. From `packages/docs`, run `node scripts/check-http.mjs`. The checker follows the current literal route arrays, server mount prefixes, and `BaseRoute` path registrations. It rejects dynamic paths or route lists rather than guessing. It verifies explicit endpoint coverage, not implicit Express `HEAD` handling, middleware `OPTIONS` responses, response behavior, or prose.

## Errors

Every API response uses one envelope:

```ts
type WebResponse<T> = {
    status: "success" | "error";
    message: string;
    data?: T;        // success responses
    code?: string;   // machine-readable error code: set on every error the stack sends (an ErrorCode)
    details?: unknown; // e.g. validation issues: [{path, message}]
};
```

`GET /api/health` is the only exception: health checkers expect a plain object, so it returns one. Branch on `code` in clients, never on `message`.

**`ErrorCode`** is exported from all three entries (`toto-stack`, `toto-stack/client`, `toto-stack/shared`). Every error response the stack sends carries one; your own routes may add codes of their own (`AppError(status, message, {code})`).

**Generic codes,** sent by any route, or derived from the status when nothing more specific applies:

| Code | Status | Meaning |
|---|---|---|
| `BAD_REQUEST` | 400 | Malformed request (no more specific code). |
| `INVALID_JSON` | 400 | The body is not valid JSON (`"Malformed JSON request body."`). |
| `VALIDATION_FAILED` | 400 | The body failed schema validation; `details` lists `{path, message}` issues. |
| `UNAUTHORIZED` | 401 | Not signed in: no, expired or ended session, or an invalid or expired access token. |
| `FORBIDDEN` | 403 | Signed in, but missing the required role. |
| `NOT_FOUND` | 404 | No such endpoint or resource (`"API endpoint does not exist"` under `/api`, `"Not Found"` elsewhere). |
| `CONFLICT` | 409 | Conflicts with the current state (no more specific code). |
| `PAYLOAD_TOO_LARGE` | 413 | The body exceeds `http.bodyLimit`. |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | Unsupported body encoding or charset. |
| `RATE_LIMITED` | 429 | A rate limit was hit; see `Retry-After`. |
| `OVERLOADED` | 503 | Too many password checks are queued (`security.passwordHashing`); retry after `Retry-After: 1`. |
| `INTERNAL_ERROR` | 500 | Unexpected server error. Details are logged, not sent. |
| `SERVICE_UNAVAILABLE` | 503 | Temporarily unavailable (no more specific code). |

**5xx responses.** In production, a 5xx carries its own message and code only if the error is exposed (`AppError(..., {expose: true})`, like `OVERLOADED`). Otherwise it gets the status text and the status's generic code (`INTERNAL_ERROR` or `SERVICE_UNAVAILABLE`). In development the real message and code are sent. Body-parser failures always get the generic messages above; the parser's detail goes only to the log.

**Specific codes:**

| Code | Status | Meaning |
|---|---|---|
| `CSRF_INVALID` | 403 | Missing or invalid `X-CSRF-Token`. Fetch a new token from `GET /api/auth/csrf` and retry (`apiFetch` does this). |
| `ORIGIN_NOT_ALLOWED` | 403 | The `Origin` header isn't in the allowlist. |
| `BEARER_NOT_ALLOWED` | 400 | A session-only endpoint was called with `Authorization: Bearer`. |
| `BEARER_REQUIRED` | 400 | An endpoint acting on the calling access token was called without one. |
| `SETUP_COMPLETED` | 403 | Setup is already done (also when a concurrent setup won). |
| `SETUP_TOKEN_INVALID` | 403 | Wrong setup token. |
| `SETUP_TOKEN_CHANGED` | 403 | The setup token changed since `/setup/start` (for example a restart with a generated token); start again. |
| `SETUP_NOT_STARTED` | 400 | `/setup/verify` without a live `/setup/start`. |
| `MFA_NOT_PENDING` | 401 | `/login/verify` or `/login/enroll` without a live pending sign-in; log in again. |
| `MFA_INVALID` | 400 | Wrong, expired or already used TOTP code (account endpoints). |
| `MFA_ALREADY_ENABLED` | 409 | |
| `MFA_NOT_ENABLED` | 409 | |
| `MFA_ENROLLMENT_NOT_STARTED` | 400 | `/account/mfa/verify` without a live `/account/mfa/start`. |
| `MFA_REQUIRED` | 403 | Owners and admins can't turn MFA off. |
| `PASSWORD_CONFIRMATION_FAILED` | 403 | The current password given for a sensitive change is wrong. |
| `USERNAME_TAKEN` | 409 | |
| `ROLE_NOT_GRANTABLE` | 403 | Only an owner may grant `owner`/`admin`. |
| `INVALID_USER_ID` | 400 | |
| `USER_NOT_FOUND` | 404 | |
| `CANNOT_DELETE_SELF` | 400 | |
| `CANNOT_CHANGE_OWN_ROLES` | 400 | |
| `USER_PROTECTED` | 403 | Owners can't be deleted or have their roles changed; admins can't delete or change admins. |
| `TOKEN_NOT_FOUND` | 404 | No such access token, or another user's. |
| `TOKEN_LIMIT` | 409 | The user already has 25 access tokens. |
| `TOKEN_ROLE_NOT_OWNED` | 400 | A token can only get roles its user has. |
| `NOTIFICATIONS_NOT_READY` | 503 | `OTP_ENCRYPTION_KEY` is unset, so notification channels can't be stored. |
| `CHANNEL_NOT_FOUND` | 404 | No such notification channel, or one the user may not manage. |
| `CHANNEL_LIMIT` | 409 | The owner already has 10 channels. |
| `INVALID_CHANNEL` | 400 | Unknown channel type, event or level, or invalid settings; the message says which. |
| `CHANNEL_UNCONFIRMED` | 409 | The email channel's address isn't confirmed yet. |
| `INVALID_CONFIRMATION` | 400 | The confirmation link is malformed, expired, for an older address or for someone else's channel. |
| `DELIVERY_FAILED` | 502 / 503 | A test notification or confirmation email could not be sent. |
| `INVALID_RESPONSE` | (client only) | `apiFetch`: the response wasn't the API's JSON envelope, e.g. a proxy's HTML error page. Never sent by the server. |

A wrong password or TOTP code at login is **not** an error. `POST /api/auth/login` answers 200 with `authState: "login"` (wrong credentials), `"otp"` (MFA code required) or `"mfa-setup"` (an owner/admin must enroll); `/login/verify` and `/login/enroll` answer with the same state again for a wrong code.
