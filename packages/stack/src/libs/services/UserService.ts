import {Role} from "@shared/roles";
import {PrismaUserType} from "@shared/types/user";
import {
    ACCOUNT_SESSION_SELECT, SESSION_USER_SELECT,
    StackPrismaClient, type StackAccountSessionRow, type StackSessionUser, type StackTransactionClient,
} from "@server/libs/prisma/StackPrismaClient";
import {PasswordHasher, PasswordHasherOptions} from "@server/libs/security/PasswordHasher";
import {AppError} from "@server/libs/ErrorHandler";
import {Logger} from "@server/libs/Logger";
import {ErrorCode} from "@shared/errorCodes";
import {opaqueSessionId} from "@server/libs/security/sessionId";

const INCLUDE_ROLES = {roles: {include: {role: true}}} as const;

export type FirstOwnerInput = {
    username: string;
    /** Already hashed (PasswordHasher format). */
    passwordHash: string;
    /** The stored (possibly sealed) TOTP secret. */
    otpSecret: string;
    /** The TOTP step used to confirm enrollment (replay protection). */
    otpLastUsedStep: number;
};

/**
 * Locks the user's row until the transaction ends, so writes that start with it
 * run one after the other. Call it first: MariaDB takes a transaction's read
 * snapshot at its first plain read, so reads after the lock see what the
 * previous holder committed. With `passwordHash`, only while the user still has
 * that password. Returns false if not (or the user doesn't exist).
 */
export async function lockUser(tx: StackTransactionClient, userId: number, passwordHash?: string): Promise<boolean> {
    const where = passwordHash === undefined ? {id: userId} : {id: userId, password: passwordHash};
    const {count} = await tx.user.updateMany({where, data: {updatedAt: new Date()}});
    return count > 0;
}

/** User accounts and their credentials (access tokens: AccessTokenService). */
export class UserService {
    private readonly hasher: PasswordHasher;
    private readonly logger = new Logger("UserService");

    public constructor(private readonly prisma: StackPrismaClient, hashing: PasswordHasherOptions = {}) {
        this.hasher = new PasswordHasher(hashing);
    }

    public hashPassword(password: string): Promise<string> {
        return this.hasher.hash(password);
    }

    /**
     * Creates a user (without access tokens; users create their own).
     * Throws AppError(409) when the username is taken.
     */
    public async createUser(username: string, password: string, roles: readonly Role[] = []): Promise<PrismaUserType> {
        const passwordHash = await this.hasher.hash(password);

        try {
            return await this.prisma.user.create({
                data: {
                    username,
                    password: passwordHash,
                    roles: {create: [...new Set(roles)].map(role => ({role: {connect: {name: role}}}))},
                },
                include: INCLUDE_ROLES,
            });
        } catch (err) {
            throw mapUniqueViolation(err);
        }
    }

    /**
     * Creates the first owner atomically. Inside one transaction it re-checks
     * that no user exists, creates the owner, and inserts the singleton
     * SetupLock row (fixed primary key 1). A concurrent second setup fails
     * (on that primary key, the username, or the database's write-conflict
     * check) and rolls back, whatever the isolation level. Returns null if
     * another setup won or users already exist; other errors are rethrown.
     */
    public async createFirstOwner(input: FirstOwnerInput): Promise<PrismaUserType | null> {
        try {
            return await this.prisma.$transaction(async tx => {
                if ((await tx.user.count()) > 0) {
                    return null;
                }

                const user = await tx.user.create({
                    data: {
                        username: input.username,
                        password: input.passwordHash,
                        otpEnabled: true,
                        otpSecret: input.otpSecret,
                        otpLastUsedStep: input.otpLastUsedStep,
                        roles: {create: [{role: {connect: {name: Role.OWNER}}}]},
                    },
                    include: INCLUDE_ROLES,
                });

                await tx.setupLock.create({data: {id: 1, userId: user.id}});
                return user;
            });
        } catch (err) {
            // The loser of a concurrent setup fails in a database-specific way:
            // P2002 on the lock row or the username, a write conflict (MariaDB
            // >= 11.6 with innodb_snapshot_isolation: error 1020 / P2039), or a
            // deadlock. Rather than matching codes, ask the database: if a user
            // exists now, setup was completed elsewhere. Otherwise it's a real error.
            if (await this.hasAnyUsers().catch(() => false)) {
                return null;
            }

            throw err;
        }
    }

    /** Deletes a user (cascading roles, sessions and tokens). Returns false if it no longer exists (e.g. a concurrent delete). */
    public async deleteUser(userID: number): Promise<boolean> {
        try {
            await this.prisma.user.delete({where: {id: userID}, include: {roles: true}});
            return true;
        } catch (err) {
            if (typeof err === "object" && err !== null && (err as {code?: unknown}).code === "P2025") {
                return false;
            }
            throw err;
        }
    }

    /**
     * Replaces a user's roles in one transaction and returns the updated user,
     * or null if the user doesn't exist. Sessions pick the change up on their
     * next request, since roles are loaded per request.
     *
     * Only removed roles are deleted: a kept role keeps its UserRole row, and
     * with it the access tokens that use it (they cascade from that row).
     */
    public async setRoles(userID: number, roles: readonly Role[]): Promise<StackSessionUser | null> {
        return this.prisma.$transaction(async tx => {
            // Concurrent replacements would otherwise both diff against the same old roles and merge.
            if (!(await lockUser(tx, userID))) return null;

            const wanted = new Set<string>(roles);
            const current = await tx.userRole.findMany({where: {userId: userID}, select: {id: true, role: {select: {name: true}}}});
            const removed = current.filter(({role}) => !wanted.has(role.name)).map(({id}) => id);
            if (removed.length > 0) await tx.userRole.deleteMany({where: {id: {in: removed}}});

            const kept = new Set(current.map(({role}) => role.name));
            for (const role of wanted) {
                if (!kept.has(role)) await tx.userRole.create({data: {user: {connect: {id: userID}}, role: {connect: {name: role}}}});
            }

            return tx.user.findUnique({where: {id: userID}, select: SESSION_USER_SELECT});
        });
    }

    /** The full user (credentials included), for login. */
    public async getByUsername(username: string): Promise<PrismaUserType | null> {
        return this.prisma.user.findFirst({where: {username}, include: INCLUDE_ROLES});
    }

    /** The full user (credentials included), for MFA and password checks. */
    public async getById(userID: number): Promise<PrismaUserType | null> {
        return this.prisma.user.findFirst({where: {id: userID}, include: INCLUDE_ROLES});
    }

    /** Id, username and role names only (no credential columns), for authentication and authorization checks. */
    public async getSessionUser(userID: number): Promise<StackSessionUser | null> {
        return this.prisma.user.findUnique({where: {id: userID}, select: SESSION_USER_SELECT});
    }

    /** Safe account details and active session handles for the signed-in browser. */
    public async getAccount(userId: number, currentSessionId: string) {
        const user = await this.prisma.user.findUniqueOrThrow({where: {id: userId}, select: SESSION_USER_SELECT}).catch(err => {
            if (typeof err === "object" && err !== null && err.code === "P2025") {
                throw new AppError(401, "Unauthorized access.", {code: ErrorCode.UNAUTHORIZED});
            }
            throw err;
        });
        const sessions = await this.prisma.session.findMany({
            where: {userId, expiresAt: {gt: new Date()}},
            select: ACCOUNT_SESSION_SELECT,
            orderBy: {lastSeenAt: "desc"},
        }) as StackAccountSessionRow[]; // Exactly the ACCOUNT_SESSION_SELECT projection above.
        return {
            account: {id: user.id, username: user.username, roles: user.roles.map(({role}) => role.name), otpEnabled: user.otpEnabled},
            sessions: sessions.map(({id, ...metadata}) => ({...metadata, id: opaqueSessionId(id), current: id === currentSessionId})),
        };
    }

    public async hasAnyUsers(): Promise<boolean> {
        return (await this.prisma.user.count()) > 0;
    }

    public async listUsers(): Promise<{id: number; username: string; otpEnabled: boolean; createdAt: Date; roles: PrismaUserType['roles']}[]> {
        return this.prisma.user.findMany({
            select: {
                id: true,
                username: true,
                otpEnabled: true,
                createdAt: true,
                roles: {include: {role: true}},
            },
        });
    }

    /**
     * Checks a password against the user's hash. Argon2id hashes with other
     * parameters than the configured ones are replaced by a current hash
     * after a successful check;
     * `user.password` is updated to the stored value.
     */
    public async verifyPassword(user: Pick<PrismaUserType, "id" | "password">, password: string): Promise<boolean> {
        const {valid, needsRehash} = await this.hasher.verify(password, user.password);

        if (valid && needsRehash) {
            try {
                const upgraded = await this.hasher.hash(password);
                // Only over the hash just verified: a password change in between must not be undone.
                const {count} = await this.prisma.user.updateMany({where: {id: user.id, password: user.password}, data: {password: upgraded}});
                if (count === 1) user.password = upgraded;
            } catch (err) {
                // The login itself succeeded; the next one retries the upgrade.
                this.logger.warn(`Could not upgrade the password hash of user ${user.id}: ${err instanceof Error ? err.message : String(err)}`);
            }
        }

        return valid;
    }

    /** Same cost as verifyPassword, for unknown usernames (no timing difference). Always false. */
    public verifyDummyPassword(password: string): Promise<false> {
        return this.hasher.verifyDummy(password);
    }

    /**
     * Sets a new password and, in the same transaction, deletes the user's
     * access tokens and signs out their sessions except `keepSessionId`: a
     * failure can't leave old credentials working after the change.
     */
    public async updatePassword(userId: number, newPassword: string, keepSessionId?: string): Promise<void> {
        const password = await this.hasher.hash(newPassword);
        await this.prisma.$transaction(async tx => {
            await tx.user.update({where: {id: userId}, data: {password}});
            await tx.accessToken.deleteMany({where: {userId}});
            await tx.session.deleteMany({where: otherSessions(userId, keepSessionId)});
        });
    }

    /**
     * Records a used TOTP step if it is newer than the last one, atomically
     * (conditional update). Returns false when the step was already used,
     * e.g. by a concurrent request with the same code. `otpSecret` re-stores
     * the secret in the same write (used to encrypt a secret stored in
     * plaintext before an encryption key was configured).
     */
    public async recordOtpStep(userId: number, step: number, otpSecret?: string): Promise<boolean> {
        const {count} = await this.prisma.user.updateMany({
            where: {
                id: userId,
                otpEnabled: true,
                OR: [{otpLastUsedStep: null}, {otpLastUsedStep: {lt: step}}],
            },
            data: {otpLastUsedStep: step, ...(otpSecret !== undefined ? {otpSecret} : {})},
        });

        return count === 1;
    }

    /** Enables MFA with an enrolled secret. Returns false if MFA was already enabled (e.g. a concurrent enrollment). */
    /**
     * Turns MFA on (unless it already is) and, in the same transaction, signs
     * out the user's sessions except `keepSessionId`, which were established
     * without the second factor. Returns false if MFA was on already.
     */
    public async enableMfa(userId: number, otpSecret: string, otpLastUsedStep: number, keepSessionId?: string): Promise<boolean> {
        return this.prisma.$transaction(async tx => {
            const {count} = await tx.user.updateMany({
                where: {id: userId, otpEnabled: false},
                data: {otpEnabled: true, otpSecret, otpLastUsedStep},
            });
            if (count !== 1) return false;

            await tx.session.deleteMany({where: otherSessions(userId, keepSessionId)});
            return true;
        });
    }

    /** Turns MFA off and, in the same transaction, signs out the user's sessions except `keepSessionId`. */
    public async disableMfa(userId: number, keepSessionId?: string): Promise<void> {
        await this.prisma.$transaction(async tx => {
            await tx.user.update({
                where: {id: userId},
                data: {otpEnabled: false, otpSecret: null, otpLastUsedStep: null},
            });
            await tx.session.deleteMany({where: otherSessions(userId, keepSessionId)});
        });
    }

    public async revokeSession(userId: number, sessionID: string): Promise<void> {
        const sessions = await this.prisma.session.findMany({
            where: {userId, expiresAt: {gt: new Date()}},
            select: {id: true},
        });
        // Fall back to the legacy raw ID; deletion remains scoped to the caller.
        const resolvedId = sessions.find(({id}) => opaqueSessionId(id) === sessionID)?.id ?? sessionID;
        await this.prisma.session.deleteMany({
            where: {
                userId,
                id: resolvedId
            },
        });
    }

    public async revokeOtherSessions(userId: number, keepSessionId?: string): Promise<void> {
        await this.prisma.session.deleteMany({where: otherSessions(userId, keepSessionId)});
    }
}

function otherSessions(userId: number, keepSessionId?: string) {
    return keepSessionId ? {userId, id: {not: keepSessionId}} : {userId};
}

function isUniqueViolation(err: unknown): boolean {
    return typeof err === "object" && err !== null && (err as {code?: unknown}).code === "P2002";
}

/** P2002 on create (concurrent duplicate username) becomes a 409 instead of a 500. */
function mapUniqueViolation(err: unknown): unknown {
    return isUniqueViolation(err) ? new AppError(409, "Username already exists.", {code: ErrorCode.USERNAME_TAKEN, cause: err}) : err;
}
