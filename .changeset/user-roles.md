---
"toto-stack": minor
"create-toto-app": minor
---

Add `PUT /api/users/:id/roles` so owners and admins can change another user's roles, with the same rules as creating and deleting users (password confirmation, grantable roles only, owners and your own account protected). The template's Users settings get an inline role editor.
