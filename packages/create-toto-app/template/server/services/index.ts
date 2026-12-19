import type {AppServices, StackServices} from "toto-stack";

/**
 * The app's own services, built once per server from the stack's services
 * (createServer({services}) in server/index.ts). Pass each service only what
 * it needs; routes, jobs and hooks then receive them next to the stack's.
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- used by the services you add
export function createServices(stack: StackServices) {
    return {
        // npx toto-cli add service <Name> inserts new services above this line.
    };
}

/** What routes, jobs and hooks receive: the stack's services and the app's. */
export type Services = AppServices<ReturnType<typeof createServices>>;
