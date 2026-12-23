---
title: Template endpoints
description: The app-owned liveness example.
sidebar:
  order: 6
---

These endpoints are **app-owned examples**, not framework guarantees. They ship in the `create-toto-app` template and are mounted only when the app passes its `routes` to `createServer`. They can be edited or removed. [Shared request rules](/toto-stack/http/overview/) still apply, including CSRF for cookie-session mutations and the global rate limit.

## Status

### `GET /api/status`

*Template (`server/routes/StatusRoute.ts`). Public.* Liveness. 200 `"Server is up and running"`. Doesn't touch the database; a request without a session cookie also costs no session lookup.


## Source

[Template registration](https://github.com/totoluto/toto-stack/blob/master/packages/create-toto-app/template/server/routes/index.ts) and [StatusRoute](https://github.com/totoluto/toto-stack/blob/master/packages/create-toto-app/template/server/routes/StatusRoute.ts).
