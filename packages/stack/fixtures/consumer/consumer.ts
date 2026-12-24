// Type-level consumer test: compiled against the BUILT package (dist d.ts) by dist.test.ts.
import type {SessionData} from "express-session";
import {BaseRoute, createServer, requiresMfa, Role} from "toto-stack";
import {GotifyHandler} from "toto-stack";
import type {AccessTokenSummary, NotificationChannelType, SessionUserType, NotificationOverview, Request, Response, StackConfig, StackServices, UserService} from "toto-stack";

class Greeter {
    constructor(private readonly users: UserService) {}

    async greet(id: number): Promise<string> {
        return `hi ${(await this.users.getById(id))?.username}`;
    }
}

export class HelloRoute extends BaseRoute {
    constructor(private readonly greeter: Greeter) {
        super("/hello", {roles: [Role.ADMIN, "editor"]});
    }

    protected registerRoutes(): void {
        this.get("/", async (req: Request, res: Response) => {
            // Express.Request augmentation survives in the d.ts
            const id: number | undefined = req.user?.id;
            res.json({message: await this.greeter.greet(id ?? 0)});
        });
    }
}

// @ts-expect-error unknown services are still errors
export const missing = (services: StackServices) => services.notAService;

declare const prisma: StackConfig["prisma"];
// App services are inferred from the factory and typed in routes, jobs and hooks
createServer({
    prisma,
    services: stack => ({greeter: new Greeter(stack.userService)}),
    routes: services => [new HelloRoute(services.greeter)],
    hooks: {onReady: services => void services.greeter.greet(1)},
});
// @ts-expect-error routes only see the services that exist
createServer({prisma, routes: services => [new HelloRoute(services.greeter)]});

// Events and channel types are declared in the config; notify() raises an event for chosen users
const pager: NotificationChannelType = {
    label: "Pager",
    fields: [{key: "url", label: "Server URL", kind: "url"}, {key: "token", label: "Token", kind: "text", secret: true}],
    createHandler: (settings, options) => new GotifyHandler(settings.url, settings.token, options),
};
createServer({
    prisma,
    notifications: {events: {"deploy.failed": {label: "Deploy failed", levels: ["low", "high"]}}, channelTypes: () => ({pager})},
    hooks: {onReady: services => void services.notificationService.notify("deploy.failed", {title: "t", message: "m"}, {level: "high", users: [1]})},
});
export const overviewEvents = (overview: NotificationOverview): string[] => overview.events.map(event => event.key);

// App roles can require MFA like owner and admin; the shared check takes the resolved list
createServer({prisma, roles: ["docker-admin"], security: {mfaRoles: ["docker-admin"]}});

// A limited token's request: leave out permissions that don't come from roles
export const limitedToken = (user: SessionUserType): boolean => user.token !== undefined && !user.token.fullAccess;

// Access tokens: all or some of the user's roles, and an expiry
export const listTokens = async (services: StackServices): Promise<AccessTokenSummary[]> => {
    await services.accessTokenService.create(1, {name: "CI", fullAccess: false, roles: ["editor"], expiresAt: null, idleDays: 90});
    return services.accessTokenService.list(1);
};
export const mustEnroll: boolean = requiresMfa(["docker-admin"], ["owner", "admin", "docker-admin"]);

// express-session augmentation survives in the d.ts
export const token: SessionData["csrfToken"] = "token";
