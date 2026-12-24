/**
 * Structural types for the subset of a generated Prisma client that
 * toto-stack calls. Any client generated from a schema containing the
 * stack's base models (User, UserRole, Role, Session, SetupLock,
 * NotificationChannel, AccessToken, AccessTokenRole) satisfies it -
 * including `$extends(...)` clients and the in-memory fake used in tests.
 * Apps may add columns/models; they are preserved at runtime.
 *
 * Each method lists exactly the argument shape the stack passes, so
 * TypeScript checks the app's generated client against the real queries.
 */

/** A Role row. */
export type StackRoleRow = {
    id: number;
    name: string;
};

/** A User row (base columns). */
export type StackUserRow = {
    id: number;
    username: string;
    password: string;
    otpSecret: string | null;
    otpEnabled: boolean;
    otpLastUsedStep: number | null;
    createdAt: Date;
    updatedAt: Date;
};

/** A UserRole row with its role. */
export type StackUserRoleRow = {
    id: number;
    userId: number;
    roleId: number;
    role: StackRoleRow;
};

/** A User row including `roles: {include: {role: true}}`. */
export type StackUserWithRoles = StackUserRow & {roles: StackUserRoleRow[]};

/** A Session row. */
export type StackSessionRow = {
    id: string;
    userId: number | null;
    data: unknown;
    ipAddress: string | null;
    userAgent: string | null;
    createdAt: Date;
    lastSeenAt: Date;
    expiresAt: Date;
};

/**
 * The user columns loaded to authenticate a request: no password or TOTP
 * secret. `otpEnabled` decides whether an owner/admin may sign in.
 * Used for the user joined to a session and for Bearer lookups.
 */
export const SESSION_USER_SELECT = {
    id: true,
    username: true,
    otpEnabled: true,
    roles: {select: {role: {select: {name: true}}}},
} as const;

/** A user loaded with SESSION_USER_SELECT. */
export type StackSessionUser = {
    id: number;
    username: string;
    otpEnabled: boolean;
    roles: {role: {name: string}}[];
};

/** An AccessToken row. */
export type StackAccessTokenRow = {
    id: number;
    userId: number;
    name: string;
    tokenHash: string;
    fullAccess: boolean;
    expiresAt: Date | null;
    idleDays: number | null;
    lastUsedAt: Date | null;
    createdAt: Date;
};

const TOKEN_ROLES_SELECT = {select: {userRole: {select: {role: {select: {name: true}}}}}} as const;
type StackTokenRoles = {roles: {userRole: {role: {name: string}}}[]};

/** What authenticating a Bearer token loads: the token's limits, its roles and its user (no credential columns). */
export const TOKEN_AUTH_SELECT = {
    id: true, fullAccess: true, expiresAt: true, idleDays: true, lastUsedAt: true,
    roles: TOKEN_ROLES_SELECT,
    user: {select: SESSION_USER_SELECT},
} as const;
export type StackTokenAuthRow = Pick<StackAccessTokenRow, "id" | "fullAccess" | "expiresAt" | "idleDays" | "lastUsedAt"> & StackTokenRoles & {
    user: StackSessionUser;
};

/** A token as the account screen lists it; the hash stays internal. */
export const TOKEN_LIST_SELECT = {
    id: true, name: true, fullAccess: true, expiresAt: true, idleDays: true, lastUsedAt: true, createdAt: true,
    roles: TOKEN_ROLES_SELECT,
} as const;
export type StackTokenListRow = Omit<StackAccessTokenRow, "userId" | "tokenHash"> & StackTokenRoles;

/** Session metadata only; never read the session payload for account listings. */
export const ACCOUNT_SESSION_SELECT = {
    id: true, ipAddress: true, userAgent: true, createdAt: true, lastSeenAt: true, expiresAt: true,
} as const;
export type StackAccountSessionRow = Pick<StackSessionRow, keyof typeof ACCOUNT_SESSION_SELECT>;

/** A NotificationChannel row. `userId` null marks a shared channel. */
export type StackNotificationChannelRow = {
    id: number;
    userId: number | null;
    type: string;
    name: string;
    /** The settings as sealed JSON ("enc:v1:..."). */
    settings: string;
    /** NotificationSubscription[] */
    events: unknown;
    enabled: boolean;
    verifiedAt: Date | null;
    failures: number;
    lastDeliveredAt: Date | null;
    lastError: string | null;
    createdAt: Date;
    updatedAt: Date;
};

type NotificationChannelWrite = {
    type: string;
    name: string;
    settings: string;
    events: {event: string; minLevel: string | null}[];
    enabled: boolean;
    verifiedAt: Date | null;
    failures: number;
    lastDeliveredAt: Date | null;
    lastError: string | null;
};

type NotificationChannelOwner = {userId: number | null} | {userId: {in: number[]}};

/** A JSON object as stored in the Session.data column. */
export type StackJsonObject = {[key: string]: StackJsonValue};
export type StackJsonValue = string | number | boolean | null | StackJsonObject | StackJsonValue[];

type IncludeRoles = {roles: {include: {role: true}}};
type SessionUserSelect = typeof SESSION_USER_SELECT;
type UserUniqueWhere = {id: number} | {username: string};

type UserCreateData = {
    username: string;
    password: string;
    otpEnabled?: boolean;
    otpSecret?: string | null;
    otpLastUsedStep?: number | null;
    roles?: {create: {role: {connect: {name: string}}}[]};
};

type SetupLockDelegate = {
    create(args: {data: {id: number; userId: number}}): Promise<unknown>;
};

type SessionWrite = {
    data: StackJsonObject;
    expiresAt: Date;
    lastSeenAt: Date;
    userId: number | null;
    ipAddress: string | null;
    userAgent: string | null;
};

type SessionWhere = {
    id?: string | {not: string} | {in: string[]};
    userId?: number;
    expiresAt?: {lt: Date};
};

/** The columns the session store reads per request, with the session's user (one query). */
type SessionLoadSelect = {
    data: true;
    createdAt: true;
    lastSeenAt: true;
    expiresAt: true;
    user: {select: SessionUserSelect};
};

/** A Session row loaded by the session store. `data` is the session as a JSON object. */
export type StackSessionLoadRow = Pick<StackSessionRow, "data" | "createdAt" | "lastSeenAt" | "expiresAt"> & {
    user: StackSessionUser | null;
};

export interface StackPrismaClient {
    user: {
        create(args: {
            data: UserCreateData;
            include: IncludeRoles;
        }): Promise<StackUserWithRoles>;
        delete(args: {where: {id: number}; include?: {roles: true}}): Promise<unknown>;
        /** The full user (credentials included), for login and credential checks. */
        findFirst(args: {where?: {id?: number; username?: string}; include: IncludeRoles}): Promise<StackUserWithRoles | null>;
        /** Unique-index lookups of the credential-free columns (authentication). */
        findUnique(args: {where: UserUniqueWhere; select: SessionUserSelect}): Promise<StackSessionUser | null>;
        /** Account identity and credential flags. */
        findUniqueOrThrow(args: {where: {id: number}; select: SessionUserSelect}): Promise<StackSessionUser>;
        findMany(args: {
            select: {id: true; username: true; otpEnabled: true; createdAt: true; roles: IncludeRoles["roles"]};
        }): Promise<(Pick<StackUserRow, "id" | "username" | "otpEnabled" | "createdAt"> & {roles: StackUserRoleRow[]})[]>;
        update(args: {
            where: {id: number};
            data: {password?: string; otpSecret?: string | null; otpEnabled?: boolean; otpLastUsedStep?: number | null};
        }): Promise<unknown>;
        updateMany(args: {
            where: {
                id: number;
                otpEnabled?: boolean;
                password?: string;
                OR?: ({otpLastUsedStep: null} | {otpLastUsedStep: {lt: number}})[];
            };
            data: {otpEnabled?: boolean; otpSecret?: string; otpLastUsedStep?: number; updatedAt?: Date; password?: string};
        }): Promise<{count: number}>;
        count(): Promise<number>;
    };
    setupLock: SetupLockDelegate;
    role: {
        findMany(args: {select: {name: true}}): Promise<{name: string}[]>;
        upsert(args: {where: {name: string}; create: {name: string}; update: Record<string, never>}): Promise<unknown>;
    };
    session: {
        findUnique(args: {where: {id: string}; select: SessionLoadSelect}): Promise<StackSessionLoadRow | null>;
        // One structural shape keeps generated Prisma's generic delegate assignable.
        findMany(args: {
            where: {userId?: number; expiresAt: {lt?: Date; gt?: Date}};
            select: {id: true} | typeof ACCOUNT_SESSION_SELECT;
            take?: number;
            orderBy?: {lastSeenAt: "desc"};
        }): Promise<{id: string}[] | StackAccountSessionRow[]>;
        create(args: {data: SessionWrite & {id: string; createdAt: Date}}): Promise<unknown>;
        updateMany(args: {where: {id: string}; data: Partial<SessionWrite>}): Promise<{count: number}>;
        deleteMany(args: {where: SessionWhere}): Promise<{count: number}>;
    };
    notificationChannel: {
        findMany(args: {where: {enabled?: boolean; OR: NotificationChannelOwner[]}; orderBy: {id: "asc"}}): Promise<StackNotificationChannelRow[]>;
        findUnique(args: {where: {id: number}}): Promise<StackNotificationChannelRow | null>;
        count(args: {where: {userId: number | null}}): Promise<number>;
        create(args: {data: Pick<NotificationChannelWrite, "type" | "name" | "settings" | "events" | "enabled"> & {userId: number | null}}): Promise<StackNotificationChannelRow>;
        update(args: {where: {id: number}; data: Partial<NotificationChannelWrite>}): Promise<StackNotificationChannelRow>;
        updateMany(args: {where: {id: number}; data: Partial<NotificationChannelWrite>}): Promise<{count: number}>;
        delete(args: {where: {id: number}}): Promise<unknown>;
    };
    accessToken: {
        findUnique(args: {where: {tokenHash: string}; select: typeof TOKEN_AUTH_SELECT}): Promise<StackTokenAuthRow | null>;
        findMany(args: {where: {userId: number}; select: typeof TOKEN_LIST_SELECT; orderBy: {createdAt: "desc"}}): Promise<StackTokenListRow[]>;
        count(args: {where: {userId: number}}): Promise<number>;
        /** Records use at most every few minutes (the `lastUsedAt` condition), so authenticating rarely writes. */
        updateMany(args: {
            where: {id: number; OR: ({lastUsedAt: null} | {lastUsedAt: {lt: Date}})[]};
            data: {lastUsedAt: Date; expiresAt?: Date};
        }): Promise<{count: number}>;
        deleteMany(args: {where: {userId: number; id?: number}}): Promise<{count: number}>;
    };
    $queryRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<unknown>;
    /** Interactive transaction (first-owner setup, changing a user's roles or password, creating a token). */
    $transaction<R>(fn: (tx: StackTransactionClient) => Promise<R>): Promise<R>;
}

/** The delegates the stack uses inside $transaction. */
export type StackTransactionClient = {
    user: Pick<StackPrismaClient["user"], "count" | "create" | "findUnique" | "update" | "updateMany">;
    setupLock: SetupLockDelegate;
    session: Pick<StackPrismaClient["session"], "deleteMany">;
    userRole: {
        findMany(args: {where: {userId: number}; select: {id: true; role: {select: {name: true}}}}): Promise<{id: number; role: {name: string}}[]>;
        deleteMany(args: {where: {id: {in: number[]}}}): Promise<{count: number}>;
        create(args: {data: {user: {connect: {id: number}}; role: {connect: {name: string}}}}): Promise<unknown>;
    };
    accessToken: Pick<StackPrismaClient["accessToken"], "deleteMany" | "count"> & {
        create(args: {
            data: {
                userId: number;
                name: string;
                tokenHash: string;
                fullAccess: boolean;
                expiresAt: Date | null;
                idleDays: number | null;
                roles: {create: {userRole: {connect: {id: number}}}[]};
            };
            select: {id: true};
        }): Promise<{id: number}>;
    };
};
