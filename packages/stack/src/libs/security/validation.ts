import {z} from "zod";
import type {Role} from "@shared/roles";

export const noPayloadSchema = z.union([z.undefined(), z.object({}).strict()]);
export type NoPayload = z.infer<typeof noPayloadSchema>;

/**
 * Password policy for new passwords: 10 to 256 characters. Argon2id has no
 * input-length limit; the upper bound only caps the hashing input size.
 */
const newPasswordField = z.string().min(10).max(256);
/** A password being checked (login, re-confirmation): any length up to the cap. */
const passwordField = z.string().min(1).max(256);
const usernameField = z.string().trim().min(1).max(64);
const otpField = z.string().regex(/^\d{6}$/);

export const authCredentialsSchema = z.object({
    username: usernameField,
    password: passwordField,
}).strict();

export type AuthCredentialsPayload = z.infer<typeof authCredentialsSchema>;

/** First-run setup: the owner's credentials plus the setup token. */
export const setupStartSchema = z.object({
    username: usernameField,
    password: newPasswordField,
    setupToken: z.string().min(1).max(512),
}).strict();

export type SetupStartPayload = z.infer<typeof setupStartSchema>;

export const otpTokenSchema = z.object({
    token: otpField,
}).strict();

export type OtpTokenPayload = z.infer<typeof otpTokenSchema>;

export const changePasswordSchema = z.object({
    currentPassword: passwordField,
    newPassword: newPasswordField,
}).strict();

export type ChangePasswordPayload = z.infer<typeof changePasswordSchema>;

export const passwordConfirmSchema = z.object({
    password: passwordField,
}).strict();

export type PasswordConfirmPayload = z.infer<typeof passwordConfirmSchema>;

/** Actor confirmation for administrative deletion (never the target's password). */
export const deleteUserSchema = z.object({currentPassword: passwordField}).strict();

export const revokeSessionSchema = z.object({
    password: passwordField,
    sessionID: z.string().min(1, "Session ID is required"),
}).strict();

export type RevokeSessionPayload = z.infer<typeof revokeSessionSchema>;

/**
 * A new access token. `roles` are role names of the user and only count
 * without `fullAccess`. Expiry: a future `expiresAt`, or `idleDays` (expires
 * after that many days without use), or neither (never expires).
 */
export const createAccessTokenSchema = z.object({
    password: passwordField,
    name: z.string().trim().min(1).max(100),
    fullAccess: z.boolean(),
    roles: z.array(z.string().min(1).max(64)).max(100),
    expiresAt: z.iso.datetime({offset: true}).nullable(),
    idleDays: z.number().int().min(1).max(3650).nullable(),
}).strict()
    .refine(token => token.expiresAt === null || token.idleDays === null, {message: "Set expiresAt or idleDays, not both."})
    .refine(token => token.expiresAt === null || Date.parse(token.expiresAt) > Date.now(), {message: "expiresAt must be in the future.", path: ["expiresAt"]});

export type CreateAccessTokenPayload = z.infer<typeof createAccessTokenSchema>;

export const mfaDisableSchema = z.object({
    password: passwordField,
    token: otpField,
}).strict();

export type MfaDisablePayload = z.infer<typeof mfaDisableSchema>;

/**
 * Body of a "create user" request (the built-in POST /api/users): a
 * username, a password following the stack's password policy and optional
 * roles, which must be configured role names (duplicates are removed), plus
 * the actor's currentPassword for re-authentication.
 * Whether the caller may grant those roles is checked separately (canGrantRole).
 */
export function createUserSchema(configuredRoles: readonly Role[]) {
    const known = new Set<string>(configuredRoles);

    return z.object({
        username: usernameField,
        password: newPasswordField,
        currentPassword: passwordField,
        roles: z.array(z.string().refine(role => known.has(role), {message: "Unknown role"}))
            .max(64)
            .default([])
            .transform(roles => [...new Set(roles)] as Role[]),
    }).strict();
}

export type CreateUserPayload = z.infer<ReturnType<typeof createUserSchema>>;

/**
 * Body of a "change roles" request (the built-in PUT /api/users/:id/roles):
 * the complete new role list (configured names, duplicates removed) and the
 * actor's currentPassword. Whether the caller may make the change is checked
 * separately (canGrantRole on the old and the new roles).
 */
export function updateUserRolesSchema(configuredRoles: readonly Role[]) {
    return createUserSchema(configuredRoles).pick({roles: true, currentPassword: true}).strict();
}

export type UpdateUserRolesPayload = z.infer<ReturnType<typeof updateUserRolesSchema>>;

const channelSubscriptions = z.array(z.object({
    event: z.string().min(1).max(100),
    minLevel: z.string().min(1).max(32).nullable(),
}).strict()).max(100);

const channelFields = {
    name: z.string().trim().min(1).max(100),
    settings: z.record(z.string().min(1).max(64), z.string().max(2048))
        .refine(record => Object.keys(record).length <= 20, {message: "At most 20 settings."}),
    events: channelSubscriptions,
    enabled: z.boolean(),
};

/** POST /api/notifications/channels. `shared` channels need an admin. */
export const createChannelSchema = z.object({
    scope: z.enum(["personal", "shared"]),
    type: z.string().min(1).max(32),
    ...channelFields,
    enabled: channelFields.enabled.optional(),
}).strict();

export type CreateChannelPayload = z.infer<typeof createChannelSchema>;

/** PATCH /api/notifications/channels/:id: only the given fields change. */
export const updateChannelSchema = z.object(channelFields).partial().strict();

export type UpdateChannelPayload = z.infer<typeof updateChannelSchema>;

export const confirmChannelSchema = z.object({
    token: z.string().min(1).max(200),
}).strict();
