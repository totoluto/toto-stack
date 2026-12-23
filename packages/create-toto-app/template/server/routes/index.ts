import type {Services} from "../services";
import {StatusRoute} from "./StatusRoute";

/**
 * The app's API routes, mounted under /api by createServer({routes}) in
 * server/index.ts. They are yours: edit, remove or add routes here. Each
 * route gets the services it needs through its constructor.
 *
 * The stack provides auth (/api/auth/*), account security (/api/account/*),
 * user management (/api/users), notification channels (/api/notifications)
 * and /api/health. It mounts those first, so don't reuse their paths.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- used by the routes you add
export const routes = (services: Services) => [
    new StatusRoute(),
    // npx toto-cli add route <Name> inserts new routes above this line.
];
