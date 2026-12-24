import crypto from "node:crypto";
import {AppError} from "@server/libs/ErrorHandler";
import {lockUser} from "@server/libs/services/UserService";
import {ErrorCode} from "@shared/errorCodes";
import {
    TOKEN_AUTH_SELECT, TOKEN_LIST_SELECT,
    type StackPrismaClient, type StackSessionUser, type StackTokenAuthRow, type StackTokenListRow,
} from "@server/libs/prisma/StackPrismaClient";

/** Recognisable prefix of access tokens (secret scanners can match `toto_` + 43 base64url characters). */
export const ACCESS_TOKEN_PREFIX = "toto_";
const TOKEN_PATTERN = /^toto_[A-Za-z0-9_-]{43}$/;
export const MAX_TOKENS = 25;

/** Last use is recorded, and an idle token's expiry moved, at most this often. */
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type AccessTokenInput = {
    name: string;
    /** All of the user's roles, also ones granted later; `roles` is ignored then. */
    fullAccess: boolean;
    /** Role names the user has. */
    roles: readonly string[];
    /** Fixed expiry; null with `idleDays` null: never expires. */
    expiresAt: Date | null;
    /** Expires after this many days without use (device tokens); excludes `expiresAt`. */
    idleDays: number | null;
};

/** A token as the account screen shows it. */
export type AccessTokenSummary = Omit<StackTokenListRow, "roles"> & {roles: string[]};

/** A token's user and the roles it may use; `token` goes back to recordUse once the request is accepted. */
export type TokenIdentity = {user: StackSessionUser; roles: string[]; token: StackTokenAuthRow};

/** SHA-256 (base64url) of a token: the only form that is stored. */
export function hashAccessToken(token: string): string {
    return crypto.createHash("sha256").update(token).digest("base64url");
}

/**
 * A user's access tokens: Bearer credentials for scripts, CI and devices.
 * A token's roles point at the user's own UserRole rows, so taking a role
 * from the user removes it from the token (cascade); a full-access token
 * follows the user's roles as they change.
 */
export class AccessTokenService {
    public constructor(private readonly prisma: StackPrismaClient) {}

    /**
     * The user and roles of a token, or null when it is malformed, unknown or
     * expired. Malformed tokens never reach the database; credential columns
     * are never loaded. Doesn't record use: the caller still applies the MFA
     * rule, and only an accepted request may count (recordUse).
     */
    public async find(token: string): Promise<TokenIdentity | null> {
        if (!TOKEN_PATTERN.test(token)) {
            return null;
        }

        const row = await this.prisma.accessToken.findUnique({where: {tokenHash: hashAccessToken(token)}, select: TOKEN_AUTH_SELECT});
        const now = Date.now();
        if (!row || (row.expiresAt !== null && row.expiresAt.getTime() <= now)) {
            return null;
        }

        const roles = row.fullAccess ? row.user.roles.map(({role}) => role.name) : row.roles.map(({userRole}) => userRole.role.name);
        return {user: row.user, roles, token: row};
    }

    public async list(userId: number): Promise<AccessTokenSummary[]> {
        const rows = await this.prisma.accessToken.findMany({where: {userId}, select: TOKEN_LIST_SELECT, orderBy: {createdAt: "desc"}});
        return rows.map(({roles, ...token}) => ({...token, roles: roles.map(({userRole}) => userRole.role.name)}));
    }

    /**
     * Creates a token and returns its id and plaintext (`toto_` + 32 random
     * bytes, base64url), which exists only in this response. With
     * `passwordHash` (the hash the caller just confirmed the password
     * against), only while the user still has it, so a token can't outlive a
     * password change that ran after the confirmation. Throws AppError 403
     * then, 404 for an unknown user, 400 when a role isn't the user's and 409
     * at MAX_TOKENS.
     */
    public async create(userId: number, input: AccessTokenInput, passwordHash?: string): Promise<{id: number; token: string}> {
        const token = `${ACCESS_TOKEN_PREFIX}${crypto.randomBytes(32).toString("base64url")}`;
        const expiresAt = input.idleDays !== null ? new Date(Date.now() + input.idleDays * DAY_MS) : input.expiresAt;

        const {id} = await this.prisma.$transaction(async tx => {
            // Locked first: concurrent creations count each other, and a password change waits or wins.
            if (!(await lockUser(tx, userId, passwordHash))) {
                throw passwordHash === undefined
                    ? new AppError(404, "User not found.", {code: ErrorCode.USER_NOT_FOUND})
                    : new AppError(403, "Password confirmation failed.", {code: ErrorCode.PASSWORD_CONFIRMATION_FAILED});
            }
            if (await tx.accessToken.count({where: {userId}}) >= MAX_TOKENS) {
                throw new AppError(409, `There are already ${MAX_TOKENS} tokens; delete one first.`, {code: ErrorCode.TOKEN_LIMIT});
            }

            const owned = await tx.userRole.findMany({where: {userId}, select: {id: true, role: {select: {name: true}}}});
            const userRoleIds = input.fullAccess ? [] : [...new Set(input.roles)].map(name => {
                const userRole = owned.find(({role}) => role.name === name);
                if (!userRole) throw new AppError(400, `You don't have the role "${name}".`, {code: ErrorCode.TOKEN_ROLE_NOT_OWNED});
                return userRole.id;
            });

            return tx.accessToken.create({
                data: {
                    userId,
                    name: input.name,
                    tokenHash: hashAccessToken(token),
                    fullAccess: input.fullAccess,
                    expiresAt,
                    idleDays: input.idleDays,
                    roles: {create: userRoleIds.map(id => ({userRole: {connect: {id}}}))},
                },
                select: {id: true},
            });
        });

        return {id, token};
    }

    /** Deletes one of the user's tokens. Returns false if it doesn't exist (or isn't theirs). */
    public async revoke(userId: number, tokenId: number): Promise<boolean> {
        const {count} = await this.prisma.accessToken.deleteMany({where: {userId, id: tokenId}});
        return count > 0;
    }

    /** Records an accepted request: last use, and an idle token's new expiry. */
    public async recordUse(row: StackTokenAuthRow): Promise<void> {
        const now = Date.now();
        if (row.lastUsedAt !== null && now - row.lastUsedAt.getTime() < TOUCH_INTERVAL_MS) {
            return;
        }

        // The condition keeps concurrent requests from recording the same use twice.
        await this.prisma.accessToken.updateMany({
            where: {id: row.id, OR: [{lastUsedAt: null}, {lastUsedAt: {lt: new Date(now - TOUCH_INTERVAL_MS)}}]},
            data: {lastUsedAt: new Date(now), ...(row.idleDays !== null ? {expiresAt: new Date(now + row.idleDays * DAY_MS)} : {})},
        });
    }
}
