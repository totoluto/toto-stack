---
"create-toto-app": minor
"toto-stack": minor
---

`create-toto-app` now makes the initial commit ("Initial commit from create-toto-app") after `git init`, keeping the generated `.env` out of it. Without a git identity the repository is still created, with a note to commit the staged files yourself.
