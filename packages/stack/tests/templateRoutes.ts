// The scaffolded app's API routes (create-toto-app/template/server/routes:
// notifications, status). The test servers mount them like the
// template's server/index.ts does, so the suite covers the stack together
// with the routes every new app starts with. Their "toto-stack" imports
// resolve to src/ here (vitest.config.ts, tsconfig.json).
import type {AppServices, BaseRoute} from "toto-stack";
import {routes as templateRoutes} from "../../create-toto-app/template/server/routes";

type RouteFactory = (services: AppServices) => BaseRoute[];

/** The template's routes followed by the given ones. */
export const withTemplateRoutes = (routes?: RouteFactory): RouteFactory =>
    services => [...templateRoutes(services), ...(routes?.(services) ?? [])];
