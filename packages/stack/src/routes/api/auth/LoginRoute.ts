import {BaseRoute} from "@server/routes/BaseRoute";
import {sendError} from "@server/libs/ErrorHandler";
import {ErrorCode} from "@shared/errorCodes";
import {respond} from "@server/libs/utils/helpers";
import type {AuthService, LoginResult} from "@server/libs/security/AuthService";
import type {AuthRateLimiter} from "@server/libs/security/AuthRateLimiter";
import {authCredentialsSchema, otpTokenSchema} from "@server/libs/security/validation";
import {rateLimitClientKey} from "@server/libs/security/clientIp";
import {checkRateLimit, rejectBearer} from "@server/libs/security/routeGuards";
import type {LoginDeviceTrust} from "@server/libs/security/LoginDeviceTrust";
import {UserAuthState, UserStatusType} from "@shared/types/user";

export class LoginRoute extends BaseRoute {
    constructor(
        private readonly authService: AuthService,
        private readonly authRateLimiter: AuthRateLimiter,
        private readonly devices: LoginDeviceTrust,
    ) {
        super("/auth/login", {auth: false});
    }

    protected registerRoutes(): void {
        const {devices} = this;

        // A new login always replaces a pending MFA login or setup of the session (no dead-ends).
        this.post("/", authCredentialsSchema, async (req, res, {username, password}) => {
            rejectBearer(req);
            // IPv6 per /56: an attacker can't multiply the per-IP budget by rotating /64s
            const ip = rateLimitClientKey(req, 56);
            const trustedDevice = devices.trustedDevice(req, username);
            const limit = await this.authRateLimiter.consumeLogin(ip, username, trustedDevice);

            if (!checkRateLimit(res, limit, "login attempts")) {
                return;
            }

            const result = await this.authService.login(req, username, password);

            if (result.authState !== UserAuthState.LOGIN) {
                await this.authRateLimiter.loginSucceeded(ip, username, trustedDevice);
            }

            if (result.user) {
                devices.remember(req, res, result.user.username);
            }

            return respond<LoginResult>(res, 200, "success", "Login processed", result);
        });

        this.post("/verify", otpTokenSchema, async (req, res, {token}) => {
            rejectBearer(req);

            const pending = this.authService.pendingMfa(req);
            if (!pending) {
                return sendError(res, 401, "No MFA verification pending", {code: ErrorCode.MFA_NOT_PENDING});
            }

            const ip = rateLimitClientKey(req);
            if (!checkRateLimit(res, await this.authRateLimiter.consumeOtp(ip, pending.userId), "MFA attempts")) {
                return;
            }

            const result = await this.authService.verifyMfa(req, token);
            if (result.user) {
                await this.authRateLimiter.otpSucceeded(ip, result.user.id);
                devices.remember(req, res, result.user.username);
            }

            return respond<UserStatusType>(res, 200, "success", "MFA verification processed", result);
        });

        // Owners and admins without MFA enroll here before their first sign-in completes.
        this.post("/enroll", otpTokenSchema, async (req, res, {token}) => {
            rejectBearer(req);

            const pending = this.authService.pendingEnrollment(req);
            if (!pending) {
                return sendError(res, 401, "No MFA enrollment pending", {code: ErrorCode.MFA_NOT_PENDING});
            }

            const ip = rateLimitClientKey(req);
            if (!checkRateLimit(res, await this.authRateLimiter.consumeOtp(ip, pending.userId), "MFA attempts")) {
                return;
            }

            const result = await this.authService.completeEnrollment(req, token);
            if (result.user) {
                await this.authRateLimiter.otpSucceeded(ip, result.user.id);
                devices.remember(req, res, result.user.username);
            }

            return respond<UserStatusType>(res, 200, "success", "MFA enrollment processed", result);
        });
    }
}
