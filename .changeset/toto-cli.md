---
"toto-stack": minor
"create-toto-app": minor
---

Add the `toto-cli` code generator, shipped as a bin of `toto-stack`: `npx toto-cli add route <Name> [--path] [--public] [--roles]` and `npx toto-cli add service <Name>` write the file and register it. The template gains `server/services/index.ts` (`createServices()` and the `Services` type) and marker comments the generator inserts above.
