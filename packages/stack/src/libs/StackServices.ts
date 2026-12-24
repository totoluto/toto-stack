import {SessionStore} from "@server/libs/SessionStore";
import {NotificationService} from "@server/libs/services/NotificationService";
import {NotificationChannelService} from "@server/libs/services/NotificationChannelService";
import {builtinChannelTypes} from "@server/libs/notifications/channelTypes";
import {parseEncryptionKey} from "@server/libs/security/secretBox";
import {EmailService} from "@server/libs/services/EmailService";
import {UserService} from "@server/libs/services/UserService";
import {AccessTokenService} from "@server/libs/services/AccessTokenService";
import MfaService from "@server/libs/security/MfaService";
import {AuthRateLimiter} from "@server/libs/security/AuthRateLimiter";
import {AuthService} from "@server/libs/security/AuthService";
import {RequestSecurity} from "@server/libs/security/RequestSecurity";
import {SetupService} from "@server/libs/security/SetupService";
import {SessionService} from "@server/libs/security/SessionService";
import type {StackPrismaClient} from "@server/libs/prisma/StackPrismaClient";
import type {ResolvedStackConfig} from "@server/libs/config/StackConfig";

/**
 * The services the stack builds for one server. createServer() passes them
 * to the app's factories (`services`, `routes`, `cronJobs`, hooks...), which
 * hand each class only the services it needs through its constructor.
 */
export type StackServices = {
    /** The resolved configuration (read-only). */
    readonly config: ResolvedStackConfig;
    readonly prisma: StackPrismaClient;
    readonly sessionStore: SessionStore;
    /** Session cookie, middleware and sign-in lifecycle. */
    readonly sessionService: SessionService;
    /** Declared events, channel types and delivery: `notify(event, payload, {users})`. */
    readonly notificationService: NotificationService;
    /** The channels users and admins manage under /api/notifications. */
    readonly notificationChannelService: NotificationChannelService;
    readonly emailService: EmailService;
    readonly userService: UserService;
    /** Users' Bearer tokens (/api/account/tokens). */
    readonly accessTokenService: AccessTokenService;
    readonly mfaService: MfaService;
    readonly authRateLimiter: AuthRateLimiter;
    readonly authService: AuthService;
    /** First-run owner setup (setup token, atomic owner creation). */
    readonly setupService: SetupService;
    /** Origin allowlist + CSRF, shared by the middleware and the CSRF route. */
    readonly requestSecurity: RequestSecurity;
};

/** The composition root of the stack's own services: each one gets exactly its collaborators. */
export function createStackServices(prisma: StackPrismaClient, config: ResolvedStackConfig): StackServices {
    const sessionStore = new SessionStore(prisma, config.session);
    const sessionService = new SessionService(config, sessionStore);
    const userService = new UserService(prisma, config.security.passwordHashing);
    const accessTokenService = new AccessTokenService(prisma);
    const mfaService = new MfaService({issuer: config.security.totpIssuer, encryptionKey: config.security.otpEncryptionKey});
    const emailService = new EmailService(config.email);
    const authRateLimiter = new AuthRateLimiter(config.security.rateLimitStore);
    const encryptionKey = config.security.otpEncryptionKey === undefined ? undefined : parseEncryptionKey(config.security.otpEncryptionKey) ?? undefined;
    const notificationService = new NotificationService(prisma, encryptionKey, builtinChannelTypes(emailService));

    return {
        config,
        prisma,
        sessionStore,
        sessionService,
        notificationService,
        notificationChannelService: new NotificationChannelService(prisma, notificationService, emailService, authRateLimiter, {
            encryptionKey,
            secret: config.security.sessionSecret,
            origin: config.security.allowedOrigins[0] ?? `http://localhost:${config.http.port}`,
        }),
        emailService,
        userService,
        accessTokenService,
        mfaService,
        authRateLimiter,
        authService: new AuthService(userService, accessTokenService, mfaService, sessionService, config.security.sessionSecret, config.security.mfaRoles),
        setupService: new SetupService(userService, config.security.setupToken),
        requestSecurity: new RequestSecurity(config),
    };
}
