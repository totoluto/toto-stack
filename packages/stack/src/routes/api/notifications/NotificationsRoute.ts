import type {Request} from "express";
import {BaseRoute} from "@server/routes/BaseRoute";
import {AppError, sendError} from "@server/libs/ErrorHandler";
import {ErrorCode} from "@shared/errorCodes";
import {respond} from "@server/libs/utils/helpers";
import {confirmChannelSchema, createChannelSchema, noPayloadSchema, updateChannelSchema} from "@server/libs/security/validation";
import {checkRateLimit} from "@server/libs/security/routeGuards";
import type {AuthRateLimiter} from "@server/libs/security/AuthRateLimiter";
import type {NotificationChannelService} from "@server/libs/services/NotificationChannelService";

/**
 * /api/notifications: every signed-in user manages their own channels; admins
 * also manage the shared ones. Secret settings never leave the server in
 * full, and remote delivery errors are only shown to the channel's managers.
 * Bearer access tokens are accepted (a companion app registers its own channel).
 */
export class NotificationsRoute extends BaseRoute {
    constructor(
        private readonly channels: NotificationChannelService,
        private readonly authRateLimiter: AuthRateLimiter,
    ) {
        super("/notifications");
    }

    protected registerRoutes(): void {
        const {channels, authRateLimiter} = this;

        this.get("/", async (req, res) => {
            res.setHeader("Cache-Control", "no-store");
            return respond(res, 200, "success", "Notification settings", await channels.overview(this.currentUser(req)));
        });

        this.post("/channels", createChannelSchema, async (req, res, {scope, ...input}) => {
            const saved = await channels.create(this.currentUser(req), scope, input);
            return respond(res, 201, "success", "Channel added", saved);
        });

        this.patch("/channels/:id", updateChannelSchema, async (req, res, change) => {
            const saved = await channels.update(this.currentUser(req), channelId(req), change);
            return respond(res, 200, "success", "Channel updated", saved);
        });

        this.delete("/channels/:id", async (req, res) => {
            await channels.remove(this.currentUser(req), channelId(req));
            return respond(res, 200, "success", "Channel removed");
        });

        this.post("/channels/:id/test", noPayloadSchema, async (req, res) => {
            const user = this.currentUser(req);
            if (!checkRateLimit(res, await authRateLimiter.consumeNotificationSend(user.id), "Test notifications")) {
                return;
            }

            const {delivered, channel} = await channels.test(user, channelId(req));
            if (!delivered) {
                return sendError(res, 502, "The test notification could not be delivered.", {code: ErrorCode.DELIVERY_FAILED, details: {channel}});
            }

            return respond(res, 200, "success", "Test notification sent", {channel});
        });

        this.post("/channels/:id/confirmation", noPayloadSchema, async (req, res) => {
            const sent = await channels.resendConfirmation(this.currentUser(req), channelId(req));
            if (!sent) {
                return sendError(res, 503, "The confirmation email could not be sent right now; try again in a few minutes.", {code: ErrorCode.DELIVERY_FAILED});
            }

            return respond(res, 200, "success", "Confirmation email sent");
        });

        this.post("/confirm", confirmChannelSchema, async (req, res, {token}) => {
            const channel = await channels.confirm(this.currentUser(req), token);
            return respond(res, 200, "success", "Email address confirmed", {channel});
        });
    }
}

function channelId(req: Request): number {
    const id = req.params.id;
    if (typeof id !== "string" || !/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2_147_483_647) {
        throw new AppError(404, "Notification channel not found.", {code: ErrorCode.CHANNEL_NOT_FOUND});
    }

    return Number(id);
}
