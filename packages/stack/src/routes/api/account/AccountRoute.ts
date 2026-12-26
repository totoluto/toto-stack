import type {Request, Response} from "express";
import {BaseRoute} from "@server/routes/BaseRoute";
import {AppError, sendError} from "@server/libs/ErrorHandler";
import {ErrorCode} from "@shared/errorCodes";
import {respond} from "@server/libs/utils/helpers";
import {AuthService} from "@server/libs/security/AuthService";
import type {AuthRateLimiter} from "@server/libs/security/AuthRateLimiter";
import type MfaService from "@server/libs/security/MfaService";
import type {UserService} from "@server/libs/services/UserService";
import type {AccessTokenService} from "@server/libs/services/AccessTokenService";
import {
    changePasswordSchema,
    createAccessTokenSchema,
    mfaDisableSchema,
    otpTokenSchema,
    passwordConfirmSchema,
    revokeSessionSchema
} from "@server/libs/security/validation";
import {rateLimitClientKey} from "@server/libs/security/clientIp";
import {checkRateLimit, rejectBearer, requirePasswordConfirmed} from "@server/libs/security/routeGuards";

/**
 * The signed-in user's own credentials. Every sensitive change requires the
 * current password (rate-limited per account and IP, since each check costs
 * a full password hash). Password and MFA changes sign out the user's other
 * sessions.
 */
export class AccountRoute extends BaseRoute {
    constructor(
        private readonly authService: AuthService,
        private readonly userService: UserService,
        private readonly accessTokens: AccessTokenService,
        private readonly mfaService: MfaService,
        private readonly authRateLimiter: AuthRateLimiter,
    ) {
        super("/account");
    }

    protected registerRoutes(): void {
        const {userService, accessTokens, mfaService, authRateLimiter} = this;
        const confirmPassword = (req: Request, res: Response, password: string) =>
            requirePasswordConfirmed(req, res, password, {userService, authRateLimiter});

        this.get("/", async (req, res) => {
            rejectBearer(req);
            res.setHeader("Cache-Control", "no-store");
            const {id} = this.currentUser(req);
            const {account, sessions} = await userService.getAccount(id, req.sessionID);
            const tokens = await accessTokens.list(id);
            return respond(res, 200, "success", "Account settings", {account: {...account, mfaRequired: this.authService.requiresMfa(account.roles)}, sessions, tokens});
        });

        // Changing the password also deletes the access tokens and signs out every other session.
        // Password and MFA changes need a session: a token's roles may be narrower than the account's.
        this.post("/password", changePasswordSchema, async (req, res, {currentPassword, newPassword}) => {
            rejectBearer(req);
            const user = await confirmPassword(req, res, currentPassword);
            if (!user) return;

            await userService.updatePassword(user.id, newPassword, req.sessionID);

            return respond(res, 200, "success", "Password updated");
        });

        // Token management needs a session: a token can't create or delete tokens, only delete itself (below).
        this.post("/tokens", createAccessTokenSchema, async (req, res, {password, expiresAt, ...input}) => {
            rejectBearer(req);
            const user = await confirmPassword(req, res, password);
            if (!user) return;

            const created = await accessTokens.create(user.id, {...input, expiresAt: expiresAt === null ? null : new Date(expiresAt)}, user.password);
            res.setHeader("Cache-Control", "no-store");
            return respond(res, 201, "success", "Access token created", created);
        });

        // A device signing out. Registered before /tokens/:id, which would take "current" as an id.
        this.delete("/tokens/current", async (req, res) => {
            const user = this.currentUser(req);
            if (!user.token) {
                throw new AppError(400, "This endpoint deletes the access token it is called with; send it with Authorization: Bearer.", {code: ErrorCode.BEARER_REQUIRED});
            }
            if (!(await accessTokens.revoke(user.id, user.token.id))) {
                return sendError(res, 404, "Access token not found.", {code: ErrorCode.TOKEN_NOT_FOUND});
            }

            return respond(res, 200, "success", "Access token deleted");
        });

        this.delete("/tokens/:id", async (req, res) => {
            rejectBearer(req);
            if (!(await accessTokens.revoke(this.currentUser(req).id, tokenId(req)))) {
                return sendError(res, 404, "Access token not found.", {code: ErrorCode.TOKEN_NOT_FOUND});
            }

            return respond(res, 200, "success", "Access token deleted");
        });

        // Enrollment state lives in the session, so these two need a session (no Bearer).
        this.post("/mfa/start", passwordConfirmSchema, async (req, res, {password}) => {
            rejectBearer(req);
            const user = await confirmPassword(req, res, password);
            if (!user) return;

            if (user.otpEnabled) {
                return sendError(res, 409, "MFA is already enabled.", {code: ErrorCode.MFA_ALREADY_ENABLED});
            }

            const {secret, qrCode} = await mfaService.generate(user.username);
            // Sealed like the stored secret: the session lives in the database too.
            req.session.mfaSetup = {secret: mfaService.sealSecret(secret), expiresAt: Date.now() + AuthService.OTP_MAX_AGE};

            return respond(res, 200, "success", "MFA enrollment started", {qrCode, key: secret});
        });

        this.post("/mfa/verify", otpTokenSchema, async (req, res, {token}) => {
            rejectBearer(req);
            const {id: userId} = this.currentUser(req);
            const pending = req.session.mfaSetup;
            if (!pending || !(pending.expiresAt > Date.now())) {
                delete req.session.mfaSetup;
                return sendError(res, 400, "No MFA enrollment in progress.", {code: ErrorCode.MFA_ENROLLMENT_NOT_STARTED});
            }

            const ip = rateLimitClientKey(req);
            if (!checkRateLimit(res, await authRateLimiter.consumeOtp(ip, userId), "MFA attempts")) {
                return;
            }

            const secret = mfaService.openSecret(pending.secret);
            const step = mfaService.verify(token, secret);
            if (step === null) {
                return sendError(res, 400, "Invalid MFA token.", {code: ErrorCode.MFA_INVALID});
            }

            delete req.session.mfaSetup;
            // Sessions established without the second factor end with it.
            if (!(await userService.enableMfa(userId, mfaService.sealSecret(secret), step, req.sessionID))) {
                return sendError(res, 409, "MFA is already enabled.", {code: ErrorCode.MFA_ALREADY_ENABLED});
            }

            await authRateLimiter.otpSucceeded(ip, userId);

            return respond(res, 200, "success", "MFA enabled");
        });

        this.post("/mfa/disable", mfaDisableSchema, async (req, res, {password, token}) => {
            rejectBearer(req);
            if (this.authService.requiresMfa(this.currentUser(req).roles)) {
                return sendError(res, 403, "Your roles require MFA, so it can't be turned off.", {code: ErrorCode.MFA_REQUIRED});
            }

            const user = await confirmPassword(req, res, password);
            if (!user) return;

            if (!user.otpEnabled || !user.otpSecret) {
                return sendError(res, 409, "MFA is not enabled.", {code: ErrorCode.MFA_NOT_ENABLED});
            }

            const ip = rateLimitClientKey(req);
            if (!checkRateLimit(res, await authRateLimiter.consumeOtp(ip, user.id), "MFA attempts")) {
                return;
            }

            if (!(await this.authService.verifyUserOtp(user, token))) {
                return sendError(res, 400, "Invalid MFA token.", {code: ErrorCode.MFA_INVALID});
            }

            await userService.disableMfa(user.id, req.sessionID);
            await authRateLimiter.otpSucceeded(ip, user.id);

            return respond(res, 200, "success", "MFA disabled");
        });

        this.post("/revoke-session", revokeSessionSchema, async (req, res, {password, sessionID}) => {
            const user = await confirmPassword(req, res, password);
            if (!user) return;

            await userService.revokeSession(user.id, sessionID);

            return respond(res, 200, "success", "Session revoked");
        });
    }
}

function tokenId(req: Request): number {
    const id = req.params.id;
    if (typeof id !== "string" || !/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2_147_483_647) {
        throw new AppError(404, "Access token not found.", {code: ErrorCode.TOKEN_NOT_FOUND});
    }

    return Number(id);
}
