import type {Request, Response} from "express";
import {BaseRoute} from "@server/routes/BaseRoute";
import {canGrantRole, Role} from "@shared/roles";
import {createUserSchema, deleteUserSchema} from "@server/libs/security/validation";
import {ErrorCode} from "@shared/errorCodes";
import {respond} from "@server/libs/utils/helpers";
import {sendError} from "@server/libs/ErrorHandler";
import type {UserService} from "@server/libs/services/UserService";
import type {AuthRateLimiter} from "@server/libs/security/AuthRateLimiter";
import {checkRateLimit, requirePasswordConfirmed} from "@server/libs/security/routeGuards";
import {rateLimitClientKey} from "@server/libs/security/clientIp";

/**
 * /api/users: user management for admins and owners.
 *
 * Keep these rules when you change this route:
 * - Mutations require the actor's current password, including with Bearer.
 *   Creation is additionally throttled before either password hash.
 * - Only an owner may grant `owner` or `admin`; an admin may grant app roles.
 * - Deleting a user requires being allowed to grant every role it holds (an
 *   admin can't delete an admin). Owners are never deleted, and nobody
 *   deletes their own account here.
 * - Responses never contain password hashes, TOTP secrets or API keys. New
 *   users have no API key; each user issues their own (/api/account/api-key).
 * - userService.createUser() turns a taken username (also when created
 *   concurrently) into a 409 USERNAME_TAKEN.
 */
export class UsersRoute extends BaseRoute {
    /** @param roles - every configured role name (built-in and app-defined) */
    constructor(
        private readonly userService: UserService,
        private readonly authRateLimiter: AuthRateLimiter,
        private readonly roles: readonly string[],
    ) {
        super("/users", {roles: [Role.ADMIN]});
    }

    protected registerRoutes(): void {
        const {userService, authRateLimiter} = this;
        const confirmPassword = (req: Request, res: Response, password: string) =>
            requirePasswordConfirmed(req, res, password, {userService, authRateLimiter});

        this.get("/", async (_req, res) => {
            const users = await userService.listUsers();

            return respond(res, 200, "success", "Users retrieved", {
                // The configured role names, so a client can offer them for new users.
                roles: this.roles,
                users: users.map(user => ({
                    id: user.id,
                    username: user.username,
                    otpEnabled: user.otpEnabled,
                    createdAt: user.createdAt,
                    roles: user.roles.map(userRole => userRole.role.name),
                })),
            });
        });

        // The stack's password policy and the configured role names.
        this.post("/", createUserSchema(this.roles), async (req, res, {username, password, currentPassword, roles}) => {
            const actor = this.currentUser(req);
            const forbidden = roles.filter(role => !canGrantRole(actor.roles, role));
            if (forbidden.length > 0) {
                return sendError(res, 403, `You may not grant the role(s): ${forbidden.join(", ")}.`, {code: ErrorCode.ROLE_NOT_GRANTABLE});
            }

            const limit = await authRateLimiter.consumeUserCreation(rateLimitClientKey(req), actor.id);
            if (!checkRateLimit(res, limit, "user creation attempts")) return;
            if (!(await confirmPassword(req, res, currentPassword))) return;

            const user = await userService.createUser(username, password, roles);

            return respond(res, 201, "success", "User created", {
                user: {
                    id: user.id,
                    username: user.username,
                    roles: user.roles.map(userRole => userRole.role.name),
                },
            });
        });

        this.delete("/:id", deleteUserSchema, async (req, res, {currentPassword}) => {
            const actor = this.currentUser(req);
            const id = req.params.id;
            const userId = Number(id);
            // Prisma's Int is signed 32-bit. Reject coercible aliases (hex,
            // exponent notation, whitespace) and overflow before querying it.
            if (typeof id !== "string" || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(userId) || userId > 2_147_483_647) {
                return sendError(res, 400, "Invalid user id.", {code: ErrorCode.INVALID_USER_ID});
            }

            if (userId === actor.id) {
                return sendError(res, 400, "You cannot delete your own account.", {code: ErrorCode.CANNOT_DELETE_SELF});
            }

            const target = await userService.getSessionUser(userId);
            if (!target) {
                return sendError(res, 404, "User not found.", {code: ErrorCode.USER_NOT_FOUND});
            }

            const targetRoles = target.roles.map(userRole => userRole.role.name);
            if (targetRoles.includes(Role.OWNER)) {
                return sendError(res, 403, "Owner accounts cannot be deleted.", {code: ErrorCode.USER_PROTECTED});
            }

            if (!targetRoles.every(role => canGrantRole(actor.roles, role))) {
                return sendError(res, 403, "Only an owner can delete this user.", {code: ErrorCode.USER_PROTECTED});
            }

            if (!(await confirmPassword(req, res, currentPassword))) return;

            // False when the user was deleted concurrently.
            if (!(await userService.deleteUser(userId))) {
                return sendError(res, 404, "User not found.", {code: ErrorCode.USER_NOT_FOUND});
            }

            return respond(res, 200, "success", "User deleted");
        });
    }
}
