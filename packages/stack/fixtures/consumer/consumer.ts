// Type-level consumer test: compiled against the BUILT package (dist d.ts) by dist.test.ts.
import type {SessionData} from "express-session";
import {BaseRoute, createServer, Role} from "toto-stack";
import type {Request, Response, StackConfig, StackServices, UserService} from "toto-stack";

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

// express-session augmentation survives in the d.ts
export const token: SessionData["csrfToken"] = "token";
