---
"toto-stack": minor
"create-toto-app": minor
---

App roles can require MFA like owner and admin: `security: {mfaRoles: ["docker-admin"]}`. Such users enroll at their next sign-in and can't turn MFA off. `GET /api/account` returns `account.mfaRequired`, `GET /api/users` returns `mfaRoles`, and `requiresMfa(roles, mfaRoles)` takes the list; the template's settings use them.
