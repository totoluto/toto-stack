import type {Request, Response} from "express";
import {BaseRoute} from "@server/routes/BaseRoute";
import {canGrantRole, Role} from "@shared/roles";
import {createUserSchema, deleteUserSchema, updateUserRolesSchema} from "@server/libs/security/validation";
import {ErrorCode} from "@shared/errorCodes";
import {respond} from "@server/libs/utils/helpers";
import {sendError} from "@server/libs/ErrorHandler";
import type {UserService} from "@server/libs/services/UserService";
import type {StackSessionUser} from "@server/libs/prisma/StackPrismaClient";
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
 * - Deleting a user or changing its roles requires being allowed to grant
 *   every role it holds, and for a change also every new role (an admin
 *   can't delete or demote an admin). Owners are never deleted or changed
 *   here, and nobody deletes their own account or changes their own roles.
 * - Responses never contain password hashes, TOTP secrets or access tokens.
 *   New users have no tokens; each user creates their own (/api/account/tokens).
 * - userService.createUser() turns a taken username (also when created
 *   concurrently) into a 409 USERNAME_TAKEN.
 */
export class UsersRoute extends BaseRoute {
    /** @param roles - every configured role name (built-in and app-defined) */
    constructor(
        private readonly userService: UserService,
        private readonly authRateLimiter: AuthRateLimiter,
        private readonly roles: readonly string[],
        private readonly mfaRoles: readonly string[],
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
                // Roles that must use MFA, so a client can say so before promoting someone.
                mfaRoles: this.mfaRoles,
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

        this.put("/:id/roles", updateUserRolesSchema(this.roles), async (req, res, {roles, currentPassword}) => {
            const actor = this.currentUser(req);
            const target = await this.findTarget(req, res, "change your own roles", ErrorCode.CANNOT_CHANGE_OWN_ROLES);
            if (!target) return;

            const current = target.roles.map(userRole => userRole.role.name);
            if (current.includes(Role.OWNER)) {
                return sendError(res, 403, "Owner roles cannot be changed.", {code: ErrorCode.USER_PROTECTED});
            }
            if (!current.every(role => canGrantRole(actor.roles, role))) {
                return sendError(res, 403, "Only an owner can change this user.", {code: ErrorCode.USER_PROTECTED});
            }

            const forbidden = roles.filter(role => !canGrantRole(actor.roles, role));
            if (forbidden.length > 0) {
                return sendError(res, 403, `You may not grant the role(s): ${forbidden.join(", ")}.`, {code: ErrorCode.ROLE_NOT_GRANTABLE});
            }

            if (!(await confirmPassword(req, res, currentPassword))) return;

            // Null when the user was deleted concurrently.
            const updated = await userService.setRoles(target.id, roles);
            if (!updated) {
                return sendError(res, 404, "User not found.", {code: ErrorCode.USER_NOT_FOUND});
            }

            return respond(res, 200, "success", "Roles updated", {
                user: {id: updated.id, username: updated.username, roles: updated.roles.map(userRole => userRole.role.name)},
            });
        });

        this.delete("/:id", deleteUserSchema, async (req, res, {currentPassword}) => {
            const actor = this.currentUser(req);
            const target = await this.findTarget(req, res, "delete your own account", ErrorCode.CANNOT_DELETE_SELF);
            if (!target) return;

            const targetRoles = target.roles.map(userRole => userRole.role.name);
            if (targetRoles.includes(Role.OWNER)) {
                return sendError(res, 403, "Owner accounts cannot be deleted.", {code: ErrorCode.USER_PROTECTED});
            }

            if (!targetRoles.every(role => canGrantRole(actor.roles, role))) {
                return sendError(res, 403, "Only an owner can delete this user.", {code: ErrorCode.USER_PROTECTED});
            }

            if (!(await confirmPassword(req, res, currentPassword))) return;

            // False when the user was deleted concurrently.
            if (!(await userService.deleteUser(target.id))) {
                return sendError(res, 404, "User not found.", {code: ErrorCode.USER_NOT_FOUND});
            }

            return respond(res, 200, "success", "User deleted");
        });
    }

    /** The user named by `:id`, or null after sending 400 (bad id, or the actor's own account) or 404. */
    private async findTarget(req: Request, res: Response, selfAction: string, selfCode: typeof ErrorCode.CANNOT_DELETE_SELF | typeof ErrorCode.CANNOT_CHANGE_OWN_ROLES): Promise<StackSessionUser | null> {
        const id = req.params.id;
        const userId = Number(id);
        // Prisma's Int is signed 32-bit. Reject coercible aliases (hex,
        // exponent notation, whitespace) and overflow before querying it.
        if (typeof id !== "string" || !/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(userId) || userId > 2_147_483_647) {
            sendError(res, 400, "Invalid user id.", {code: ErrorCode.INVALID_USER_ID});
            return null;
        }

        if (userId === this.currentUser(req).id) {
            sendError(res, 400, `You cannot ${selfAction}.`, {code: selfCode});
            return null;
        }

        const target = await this.userService.getSessionUser(userId);
        if (!target) sendError(res, 404, "User not found.", {code: ErrorCode.USER_NOT_FOUND});
        return target;
    }
}
