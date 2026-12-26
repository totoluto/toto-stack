---
title: Account security
description: Manage your password, access tokens, MFA enrollment, and individual sessions.
sidebar:
  order: 3
---

*Framework. Signed in.* [Shared request rules](/toto-stack/http/overview/) apply. The endpoints act on the caller's own account.

### `GET /api/account`

*Session only.* No body. Returns **200** with the standard success envelope and `Cache-Control: no-store`:

```ts
{
  status: "success",
  message: "Account settings",
  data: {
    account: {
      id: number,
      username: string,
      roles: string[],
      otpEnabled: boolean,
      mfaRequired: boolean // the roles require MFA (owner, admin, security.mfaRoles), so it can't be turned off
    },
    sessions: [{
      id: string,
      current: boolean,
      ipAddress: string | null,
      userAgent: string | null,
      createdAt: Date,
      lastSeenAt: Date,
      expiresAt: Date
    }],
    tokens: [{
      id: number,
      name: string,
      fullAccess: boolean,     // all of the user's roles, also ones granted later
      roles: string[],         // without fullAccess: the roles the token may use
      expiresAt: Date | null,  // null: never expires
      idleDays: number | null, // set: expiresAt moves to last use + idleDays
      lastUsedAt: Date | null,
      createdAt: Date
    }]
  }
}
```

Dates are serialized as ISO 8601 strings in JSON. Only sessions belonging to the caller with `expiresAt > now` are listed, newest `lastSeenAt` first. `current` identifies the session making the request. The credential flags reflect the stored account state.

Session `id` is an opaque handle: SHA-256 of the raw session ID, encoded as base64url. Pass it as `sessionID` to the revocation endpoint below. Neither raw session IDs nor session payloads, passwords, tokens, token hashes or OTP secrets are returned. Tokens are listed newest first, expired ones included until they are deleted.

Anonymous requests receive **401 `UNAUTHORIZED`**. Bearer authentication is not supported: a valid Bearer request receives **400 `BEARER_NOT_ALLOWED`**, including requests that also carry a session cookie.

## Password confirmation

Endpoints that take `password` or `currentPassword` check the caller's existing password (a string of 1–256 characters):
- A wrong password gives **403 `PASSWORD_CONFIRMATION_FAILED`**.
- Every password-confirmation attempt counts against a shared budget of **10 per actor/account and 30 per IP per 15 minutes**, successful or not. The account endpoints and `POST`/`PUT`/`DELETE /api/users` share these counters; switching endpoints or between session and Bearer authentication does not grant a separate budget.

### `POST /api/account/password`

*Session only.* Body: `{currentPassword, newPassword}`. `newPassword` is 10–256 characters.

200 `"Password updated"`. It also **deletes all of the user's access tokens** and signs out the user's **other sessions**.

## Access tokens

Bearer credentials for scripts, CI and devices: `Authorization: Bearer <token>`. A token acts as its user, with either all of the user's current roles (`fullAccess`) or the roles it was given. Those point at the user's own role assignments, so taking a role from the user takes it from the token too, and a new role reaches only full-access tokens. The MFA rule follows the user's roles: if they require MFA and the user has none, no token of theirs authenticates. Creating and deleting tokens, changing the password and turning MFA off need a session: a token can't manage tokens or the account's credentials. The one exception: a token can delete itself, so a device can sign out.

### `POST /api/account/tokens`

*Session only.* Body: `{password, name, fullAccess, roles, expiresAt, idleDays}`.

- `name`: 1–100 characters.
- `roles`: role names the user has; ignored with `fullAccess: true`. Without full access and without roles, the token can only use what every signed-in user can.
- Expiry: `expiresAt` (an ISO 8601 date in the future), or `idleDays` (1–3650: the token expires that many days after its last use, for devices), or both `null` (never expires).

| Response | When |
|---|---|
| 201 `data: {id, token}` | Created. The token is `toto_` followed by 43 base64url characters, shown **only in this response** (sent with `Cache-Control: no-store`); only its SHA-256 hash is stored. |
| 403 `PASSWORD_CONFIRMATION_FAILED` | Wrong password, or the password changed between the check and the insert. |
| 400 `VALIDATION_FAILED` | Both expiry fields set, `expiresAt` in the past, or an invalid field. |
| 400 `TOKEN_ROLE_NOT_OWNED` | A role in `roles` isn't one of the user's. |
| 409 `TOKEN_LIMIT` | The user already has 25 tokens. |

Creation, role changes and password changes of one user run one after another (they lock the user's row), so the limit holds under concurrent requests and a token can't outlive a password change. Last use is recorded only for requests the token authenticated, at most every 5 minutes, so `lastUsedAt` and an idle token's `expiresAt` can lag by that much.

### `DELETE /api/account/tokens/current`

*Bearer only.* Deletes the access token the request is authenticated with, e.g. when an app signs out. No body, no password confirmation.

| Response | When |
|---|---|
| 200 `"Access token deleted"` | Deleted; the token stops working immediately. |
| 400 `BEARER_REQUIRED` | Called without an access token (with a session). |

### `DELETE /api/account/tokens/:id`

*Session only.* No body, no password confirmation. 200 `"Access token deleted"`, or **404 `TOKEN_NOT_FOUND`** when the id is malformed, unknown or another user's.

### `POST /api/account/mfa/start`

*Session only.* Body: `{password}`.

| Response | When |
|---|---|
| 200 `data: {qrCode, key}` | Enrollment started; it lives in the session for 10 minutes. |
| 409 `MFA_ALREADY_ENABLED` | |

### `POST /api/account/mfa/verify`

*Session only.* Body: `{token}`, a string of exactly 6 digits.

| Response | When |
|---|---|
| 200 `"MFA enabled"` | MFA is on. The user's other sessions are signed out. |
| 400 `MFA_ENROLLMENT_NOT_STARTED` | No live enrollment. |
| 400 `MFA_INVALID` | Wrong code. |
| 409 `MFA_ALREADY_ENABLED` | |

Rate limits per 10 minutes: 20 per IP, 5 per account and IP, and 10 per account. These counters are shared with [login verification](/toto-stack/http/auth/). On success the IP attempt is refunded and the account+IP counter is cleared; the account-wide attempt remains counted.

### `POST /api/account/mfa/disable`

*Session only.* Body: `{password, token}`, the password plus a current 6-digit TOTP code.

| Response | When |
|---|---|
| 200 `"MFA disabled"` | MFA is off. The user's other sessions are signed out. |
| 400 `MFA_INVALID` | Wrong or reused code. |
| 409 `MFA_NOT_ENABLED` | |

Rate limits: password confirmation, then the same shared MFA limits as enrollment verification (20 per IP, 5 per account and IP, and 10 per account per 10 minutes). On success the IP attempt is refunded and the account+IP counter is cleared; the account-wide attempt and password-confirmation attempts remain counted.

### `POST /api/account/revoke-session`

Body: `{password, sessionID}`, the current password plus the opaque `sessions[].id` from `GET /api/account`. Opaque handles resolve only against the caller's active sessions. Legacy raw session IDs remain accepted for backwards compatibility (including expired sessions); deletion is always scoped to the caller. No TOTP code is required.

| Response | When |
|---|---|
| 200 `"Session revoked"` | Any matching session belonging to the caller was deleted; a missing or foreign session ID is a successful no-op. |


## Source

[AccountRoute](https://github.com/totoluto/toto-stack/blob/master/packages/stack/src/routes/api/account/AccountRoute.ts), [UserService](https://github.com/totoluto/toto-stack/blob/master/packages/stack/src/libs/services/UserService.ts) and [AccessTokenService](https://github.com/totoluto/toto-stack/blob/master/packages/stack/src/libs/services/AccessTokenService.ts).
