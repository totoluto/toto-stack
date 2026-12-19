import {BaseRoute} from "@server/routes/BaseRoute";
import type {StackPrismaClient} from "@server/libs/prisma/StackPrismaClient";

/**
 * Unauthenticated health endpoint for load balancers / uptime monitors.
 * Reports process uptime and database connectivity (503 when the DB is down).
 * Deliberately NOT the WebResponse envelope: `{status: "ok" | "degraded",
 * uptimeSeconds, db: "ok" | "down"}` is what health checkers expect.
 */
export class HealthRoute extends BaseRoute {
    constructor(private readonly prisma: StackPrismaClient) {
        super("/health", {auth: false});
    }

    protected registerRoutes(): void {
        this.get("/", async (_req, res) => {
            const health = {
                status: "ok",
                uptimeSeconds: Math.floor(process.uptime()),
                db: "ok",
            };

            try {
                await this.prisma.$queryRaw`SELECT 1`;
            } catch {
                health.status = "degraded";
                health.db = "down";
            }

            return res.status(health.db === "ok" ? 200 : 503).json(health);
        });
    }
}
