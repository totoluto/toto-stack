---
"toto-stack": minor
"create-toto-app": minor
---

`req.user.token` (`{id, fullAccess}`) marks requests authenticated by an access token, also in `GET /api/auth/me`. Apps with permissions that don't come from roles, such as per-record grants, can leave them out for limited tokens.
