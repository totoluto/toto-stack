---
"toto-stack": minor
"create-toto-app": minor
---

Channel handlers get the event key (`payload.event`, set by `notify()`) and an optional `payload.ref` that says what the notification is about (e.g. `"monitor/8"`), so a channel type for an app can open the right screen. The built-in handlers show neither.
