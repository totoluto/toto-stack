import type {Request, Response} from "express";
import {AppError, sendError} from "@server/libs/ErrorHandler";
import {AuthRateLimiter, RateLimitResult} from "@server/libs/security/AuthRateLimiter";
import {usesBearerAuth} from "@server/libs/security/RequestSecurity";
import {ErrorCode} from "@shared/errorCodes";
import type {PrismaUserType} from "@shared/types/user";
import type {UserService} from "@server/libs/services/UserService";
import {rateLimitClientKey} from "@server/libs/security/clientIp";

/**
 * Endpoints that read or write session state (login, MFA, setup, logout,
 * MFA enrollment) refuse Bearer requests. Those skip CSRF and are
 * authenticated only by their key, so they must not touch a session.
 */
export function rejectBearer(req: Request): void {
    if (usesBearerAuth(req)) {
        throw new AppError(400, "This endpoint uses the session; send it without an Authorization header.", {code: ErrorCode.BEARER_NOT_ALLOWED});
    }
}

/** Sends a 429 (code RATE_LIMITED) with Retry-After when the limit is exceeded. Returns true if the request may proceed. */
export function checkRateLimit(res: Response, result: RateLimitResult, what: string): boolean {
    if (result.allowed) {
        return true;
    }

    if (result.retryAfterSeconds) {
        res.setHeader("Retry-After", String(result.retryAfterSeconds));
    }

    sendError(res, 429, `Too many ${what}. Try again in ${AuthRateLimiter.formatRetryAfter(result.retryAfterSeconds)}.`, {code: ErrorCode.RATE_LIMITED});
    return false;
}

/**
 * Confirms the current password of the request's user (a 403 or 429 is sent
 * otherwise and null returned). Account and admin operations share the same
 * per-account rate-limit budget, since each check costs a full password hash.
 */
export async function requirePasswordConfirmed(
    req: Request,
    res: Response,
    password: string,
    {userService, authRateLimiter}: {userService: UserService; authRateLimiter: AuthRateLimiter},
): Promise<PrismaUserType | null> {
    if (!req.user) {
        throw new AppError(401, "Unauthorized access.", {code: ErrorCode.UNAUTHORIZED});
    }

    const limit = await authRateLimiter.consumeReauth(rateLimitClientKey(req), req.user.id);
    if (!checkRateLimit(res, limit, "password confirmations")) return null;

    const user = await userService.getById(req.user.id);
    if (!user || !(await userService.verifyPassword(user, password))) {
        sendError(res, 403, "Password confirmation failed.", {code: ErrorCode.PASSWORD_CONFIRMATION_FAILED});
        return null;
    }

    return user;
}
