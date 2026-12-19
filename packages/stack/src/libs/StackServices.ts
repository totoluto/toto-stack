import {SessionStore} from "@server/libs/SessionStore";
import {NotificationService} from "@server/libs/services/NotificationService";
import {EmailService} from "@server/libs/services/EmailService";
import {UserService} from "@server/libs/services/UserService";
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
    readonly notificationService: NotificationService;
    readonly emailService: EmailService;
    readonly userService: UserService;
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
    const mfaService = new MfaService({issuer: config.security.totpIssuer, encryptionKey: config.security.otpEncryptionKey});

    return {
        config,
        prisma,
        sessionStore,
        sessionService,
        notificationService: new NotificationService(),
        emailService: new EmailService(config.email),
        userService,
        mfaService,
        authRateLimiter: new AuthRateLimiter(config.security.rateLimitStore),
        authService: new AuthService(userService, mfaService, sessionService, config.security.sessionSecret),
        setupService: new SetupService(userService, config.security.setupToken),
        requestSecurity: new RequestSecurity(config),
    };
}
