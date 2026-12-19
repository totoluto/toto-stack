import {BaseRoute} from "@server/routes/BaseRoute";
import {respond} from "@server/libs/utils/helpers";
import {UserAuthState, UserStatusType} from "@shared/types/user";
import type {AuthService} from "@server/libs/security/AuthService";
import type {SetupService} from "@server/libs/security/SetupService";
import {usesBearerAuth} from "@server/libs/security/RequestSecurity";

/**
 * GET /api/auth/me: the auth state of the caller. Only reveals what the SPA
 * needs to pick a screen: setup / setup-verify / otp / login, or the user's
 * id, username and roles. Roles come from the database, not the session.
 * Before setup the "setup" state is public (the SPA shows the setup form),
 * but completing setup requires the setup token.
 */
export class MeRoute extends BaseRoute {
    constructor(
        private readonly authService: AuthService,
        private readonly setupService: SetupService,
    ) {
        super("/auth/me", {auth: false});
    }

    protected registerRoutes(): void {
        this.get("/", async (req, res) => {
            const bearer = usesBearerAuth(req);

            if (!bearer && !(await this.setupService.isComplete())) {
                const setup = req.session.setup;
                const state = setup && setup.expiresAt > Date.now() ? UserAuthState.SETUP_VERIFY : UserAuthState.SETUP;
                return respond<UserStatusType>(res, 200, "success", "Setup required", {user: null, authState: state});
            }

            if (!bearer && this.authService.pendingMfa(req)) {
                return respond<UserStatusType>(res, 200, "success", "MFA verification pending", {
                    user: null,
                    authState: UserAuthState.OTP,
                });
            }

            // Authenticated once per request, in front of every API route.
            const user = req.user;
            if (!user) {
                return respond<UserStatusType>(res, 200, "success", "Not authenticated", {
                    user: null,
                    authState: UserAuthState.LOGIN,
                });
            }

            return respond<UserStatusType>(res, 200, "success", "Authenticated", {
                user,
                authState: UserAuthState.AUTHENTICATED,
            });
        });
    }
}
