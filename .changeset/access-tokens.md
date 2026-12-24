---
"toto-stack": major
"create-toto-app": major
---

Access tokens replace the single API key per user. A user creates any number of named tokens (from a session, with password confirmation), each with all of their roles (`fullAccess`, follows later changes) or a subset, and an expiry: never, a date, or a number of days after the last use. Token roles reference the user's `UserRole` rows, so taking a role from a user removes it from their tokens; changing a user's roles now only deletes the removed assignments. A password change deletes every token.

Token creation, role replacement and password changes lock the user's row, so concurrent requests can't merge roles, exceed the token limit or create a token that outlives a password change. A token's last use is recorded only for accepted requests.

Breaking: `POST /api/account/password` and `POST /api/account/mfa/disable` are session only (a token's roles can be narrower than its user's). `POST`/`DELETE /api/account/api-key`, `User.apiKey`, `account.apiKeyEnabled` and `UserService.issueApiKey`/`revokeApiKey`/`getByApiKey`/`hashApiKey`/`API_KEY_PREFIX` are removed. New: `POST /api/account/tokens`, `DELETE /api/account/tokens/:id`, `tokens` in `GET /api/account`, `services.accessTokenService`, the `AccessToken` and `AccessTokenRole` models and the error codes `TOKEN_NOT_FOUND`, `TOKEN_LIMIT` and `TOKEN_ROLE_NOT_OWNED`. The template migration `2_access_tokens` moves existing API keys into tokens, so keys in use keep working; see the upgrade guide.

Security fixes: a password hash upgrade at login only replaces the hash it verified, so it can't undo a concurrent password change. Password changes and turning MFA on or off sign out the other sessions in the same transaction. Pending TOTP secrets (setup, enrollment at sign-in, account MFA) are sealed with `OTP_ENCRYPTION_KEY` in the session row. Personal notification channels check the address again at connect time, so DNS rebinding can't reach the local network, and IPv6 forms that embed an IPv4 address count as non-public. `UserService.updatePassword`, `enableMfa` and `disableMfa` take an optional `keepSessionId` and sign out the user's other sessions themselves.
