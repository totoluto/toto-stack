import {Role} from "@shared/roles";

export type SessionUserType = {
    id: number;
    username: string;
    /** Role names, including app-defined roles. For a token request: the token's roles. */
    roles: Role[];
    /**
     * Set when the request is authenticated by an access token. With
     * `fullAccess: false` the token is limited to `roles`: app permissions
     * that don't come from roles (per-record grants, ownership) should not
     * apply to it, since the user didn't give them to the token.
     */
    token?: {id: number; fullAccess: boolean};
};

export enum UserAuthState {
    AUTHENTICATED = "authenticated",
    LOGIN = "login",
    OTP = "otp",
    SETUP = "setup",
    SETUP_VERIFY = "setup-verify",
    /** Password verified, but the owner/admin account has no MFA yet: enroll before signing in. */
    MFA_SETUP = "mfa-setup",
}

/** Structural shape of the stack's base Role model. */
export type PrismaRoleType = {
    id: number;
    name: string;
};

/**
 * Structural shape of a User row including roles, matching the stack's base
 * Prisma models. Apps may extend the User model with extra columns; those
 * are invisible here but preserved at runtime.
 */
export type PrismaUserType = {
    id: number;
    username: string;
    password: string;
    otpSecret: string | null;
    otpEnabled: boolean;
    /** Last accepted TOTP time step (replay protection). */
    otpLastUsedStep: number | null;
    createdAt: Date;
    updatedAt: Date;
    roles: {
        id: number;
        userId: number;
        roleId: number;
        role: PrismaRoleType;
    }[];
};

export type UserStatusType = {
    user: SessionUserType | null;
    authState: UserAuthState;
};
