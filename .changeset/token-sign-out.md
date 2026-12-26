---
"toto-stack": minor
"create-toto-app": minor
---

`DELETE /api/account/tokens/current` lets an access token delete itself, so a device can sign out without a session. Called without a token it answers 400 `BEARER_REQUIRED`.
