---
"toto-stack": major
"create-toto-app": major
---

Replace the shared `Dependencies` object with constructor injection. Routes, services and jobs take the services they use as constructor parameters; `createServer()` wires them through factories (`routes: services => [new TodoRoute(services.userService)]`). App service types are inferred from the `services` factory, so the `CustomServices` augmentation is gone. `Dependencies`, `CustomServices`, `StackState` and `RouteClass` are removed; use `StackServices` and `AppServices`. `server.dependencies` is now `server.services`. See the upgrading guide.
