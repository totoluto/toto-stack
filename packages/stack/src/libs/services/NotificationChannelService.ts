import crypto from "node:crypto";
import {AppError} from "@server/libs/ErrorHandler";
import {Logger} from "@server/libs/Logger";
import {ErrorCode} from "@shared/errorCodes";
import {hasAnyRole, Role} from "@shared/roles";
import type {SessionUserType} from "@shared/types/user";
import type {
    NotificationChannelStatus,
    NotificationChannelView,
    NotificationOverview,
    NotificationSubscription,
} from "@shared/types/notifications";
import type {NotificationChannelField, NotificationChannelType} from "@server/libs/notifications/types";
import type {StackNotificationChannelRow, StackPrismaClient} from "@server/libs/prisma/StackPrismaClient";
import type {AuthRateLimiter} from "@server/libs/security/AuthRateLimiter";
import type {EmailService} from "@server/libs/services/EmailService";
import {CHANNEL_SETTINGS_AAD, MAX_CHANNEL_FAILURES, subscriptions, type NotificationService} from "@server/libs/services/NotificationService";
import {assertPublicHost, requireHttpUrl} from "@server/libs/notifications/handlers/http";
import {seal} from "@server/libs/security/secretBox";
import {escapeHtml} from "@server/libs/utils/html";

/** Per owner: each user, and the shared channels together. */
export const MAX_CHANNELS = 10;
/** The settings page of the template; the confirmation link points there. */
export const CONFIRMATION_PATH = "/admin/settings?section=notifications";
const CONFIRMATION_TTL_MS = 24 * 60 * 60 * 1000;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type ChannelInput = {
    type: string;
    name: string;
    settings: Record<string, string>;
    events: NotificationSubscription[];
    enabled?: boolean;
};

export type ChannelChange = Partial<Omit<ChannelInput, "type">>;

/** A saved channel; `confirmationSent` is set when a confirmation email was due. */
export type ChannelSaved = {channel: NotificationChannelView; confirmationSent?: boolean};

export type NotificationChannelServiceOptions = {
    encryptionKey: Buffer | undefined;
    /** Signs confirmation links (the session secret). */
    secret: string;
    /** The app's public origin, for links in emails. */
    origin: string;
};

/**
 * The channels users and admins manage in the settings: validation, sealed
 * storage, masking and email confirmation. Users see and change only their
 * own channels; shared channels (userId null) are for admins.
 */
export class NotificationChannelService {
    private readonly logger = new Logger("NotificationChannelService");

    constructor(
        private readonly prisma: StackPrismaClient,
        private readonly notifications: NotificationService,
        private readonly emailService: EmailService,
        private readonly authRateLimiter: AuthRateLimiter,
        private readonly options: NotificationChannelServiceOptions,
    ) {}

    /** Whether channels can be stored (OTP_ENCRYPTION_KEY is set). */
    public get ready(): boolean {
        return this.options.encryptionKey !== undefined;
    }

    public async overview(user: SessionUserType): Promise<NotificationOverview> {
        const canManageShared = isAdmin(user);
        const rows = await this.prisma.notificationChannel.findMany({
            where: {OR: canManageShared ? [{userId: user.id}, {userId: null}] : [{userId: user.id}]},
            orderBy: {id: "asc"},
        });
        // Personal channels first.
        const channels = [...rows.filter(row => row.userId !== null), ...rows.filter(row => row.userId === null)];

        return {
            events: this.notifications.listEvents().map(([key, event]) => ({key, label: event.label, description: event.description, levels: [...event.levels ?? []]})),
            types: this.notifications.listChannelTypes().map(([key, type]) => ({
                key,
                label: type.label,
                fields: type.fields.map(field => ({...field, secret: field.secret ?? false, optional: field.optional ?? false})),
            })),
            channels: channels.map(row => this.view(row)),
            canManageShared,
            ready: this.ready,
        };
    }

    public async create(user: SessionUserType, scope: "personal" | "shared", input: ChannelInput): Promise<ChannelSaved> {
        const key = this.requireKey();
        if (scope === "shared" && !isAdmin(user)) {
            throw new AppError(403, "Only admins manage shared channels.", {code: ErrorCode.FORBIDDEN});
        }

        const userId = scope === "shared" ? null : user.id;
        if (await this.prisma.notificationChannel.count({where: {userId}}) >= MAX_CHANNELS) {
            throw new AppError(409, `There are already ${MAX_CHANNELS} channels; remove one first.`, {code: ErrorCode.CHANNEL_LIMIT});
        }

        const type = this.requireType(input.type);
        const settings = await this.checkSettings(type, input.settings, undefined, userId !== null);
        const row = await this.prisma.notificationChannel.create({data: {
            userId,
            type: input.type,
            name: input.name,
            settings: seal(JSON.stringify(settings), key, CHANNEL_SETTINGS_AAD),
            events: this.checkSubscriptions(input.events),
            enabled: input.enabled ?? true,
        }});

        return this.saved(user, row, type, settings);
    }

    public async update(user: SessionUserType, id: number, change: ChannelChange): Promise<ChannelSaved> {
        const row = await this.find(user, id);
        const type = this.requireType(row.type);
        const data: Parameters<StackPrismaClient["notificationChannel"]["update"]>[0]["data"] = {};
        let changedEmail = false;
        let settings: Record<string, string> | undefined;

        if (change.settings) {
            const key = this.requireKey();
            const previous = this.notifications.openSettings(row);
            settings = await this.checkSettings(type, change.settings, previous, row.userId !== null);
            data.settings = seal(JSON.stringify(settings), key, CHANNEL_SETTINGS_AAD);

            const email = emailField(type);
            changedEmail = email !== undefined && previous[email.key]?.toLowerCase() !== settings[email.key]?.toLowerCase();
            if (changedEmail) data.verifiedAt = null;
        }
        if (change.name !== undefined) data.name = change.name;
        if (change.events) data.events = this.checkSubscriptions(change.events);
        if (change.enabled !== undefined) {
            data.enabled = change.enabled;
            // Turning a channel back on gives it a fresh start after failures.
            if (change.enabled) data.failures = 0;
        }

        const updated = await this.prisma.notificationChannel.update({where: {id}, data});
        return changedEmail && settings ? this.saved(user, updated, type, settings) : {channel: this.view(updated)};
    }

    public async remove(user: SessionUserType, id: number): Promise<void> {
        await this.find(user, id);
        await this.prisma.notificationChannel.delete({where: {id}});
    }

    /** Sends a test notification. False when it could not be delivered (the error is stored on the channel). */
    public async test(user: SessionUserType, id: number): Promise<{delivered: boolean; channel: NotificationChannelView}> {
        const row = await this.find(user, id);
        if (this.notifications.needsConfirmation(row.type) && row.verifiedAt === null) {
            throw new AppError(409, "Confirm the email address first.", {code: ErrorCode.CHANNEL_UNCONFIRMED});
        }

        const result = await this.notifications.deliver([row], {
            title: "Test notification",
            message: `The channel "${row.name}" works. Notifications you subscribed to will arrive here.`,
        });
        const updated = await this.prisma.notificationChannel.findUnique({where: {id}});

        return {delivered: result.delivered === 1, channel: this.view(updated ?? row)};
    }

    /** Sends the confirmation link of an email channel again. */
    public async resendConfirmation(user: SessionUserType, id: number): Promise<boolean> {
        const row = await this.find(user, id);
        const type = this.requireType(row.type);
        if (!emailField(type) || row.verifiedAt !== null) {
            throw new AppError(409, "This channel has nothing to confirm.", {code: ErrorCode.CONFLICT});
        }

        const saved = await this.saved(user, row, type, this.notifications.openSettings(row));
        return saved.confirmationSent ?? false;
    }

    /** Confirms an email channel with the token from its link. Only the channel's owner can confirm it. */
    public async confirm(user: SessionUserType, token: string): Promise<NotificationChannelView> {
        const invalid = () => new AppError(400, "This confirmation link is invalid or has expired.", {code: ErrorCode.INVALID_CONFIRMATION});
        const match = /^(\d{1,10})\.(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(token);
        if (!match || Number(match[2]) < Date.now()) throw invalid();

        const id = Number(match[1]);
        const row = await this.find(user, id).catch(() => { throw invalid(); });
        const email = emailField(this.requireType(row.type));
        const address = email ? this.notifications.openSettings(row)[email.key] : undefined;
        const expected = address ? this.confirmationToken(id, Number(match[2]), address) : "";
        if (!address || expected.length !== token.length || !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(token))) {
            throw invalid();
        }

        const updated = row.verifiedAt ? row : await this.prisma.notificationChannel.update({where: {id}, data: {verifiedAt: new Date()}});
        return this.view(updated);
    }

    /** The channel when the user may manage it; 404 otherwise (shared channels for admins only). */
    private async find(user: SessionUserType, id: number): Promise<StackNotificationChannelRow> {
        const row = await this.prisma.notificationChannel.findUnique({where: {id}});
        const allowed = row && (row.userId === null ? isAdmin(user) : row.userId === user.id);
        if (!row || !allowed) {
            throw new AppError(404, "Notification channel not found.", {code: ErrorCode.CHANNEL_NOT_FOUND});
        }

        return row;
    }

    private requireKey(): Buffer {
        if (!this.options.encryptionKey) {
            throw new AppError(503, "Set OTP_ENCRYPTION_KEY to store notification channels.", {code: ErrorCode.NOTIFICATIONS_NOT_READY, expose: true});
        }

        return this.options.encryptionKey;
    }

    private requireType(key: string): NotificationChannelType {
        const type = this.notifications.channelType(key);
        if (!type || type.available === false) {
            throw new AppError(400, `The channel type "${key}" is not available.`, {code: ErrorCode.INVALID_CHANNEL});
        }

        return type;
    }

    /**
     * The complete settings of a channel: `given` over `previous`. A secret
     * left out or empty keeps its stored value; other empty values clear it.
     */
    private async checkSettings(
        type: NotificationChannelType,
        given: Record<string, string>,
        previous: Record<string, string> | undefined,
        publicOnly: boolean,
    ): Promise<Record<string, string>> {
        const fail = (message: string) => new AppError(400, message, {code: ErrorCode.INVALID_CHANNEL});
        const unknown = Object.keys(given).filter(key => !type.fields.some(field => field.key === key));
        if (unknown.length > 0) throw fail(`Unknown setting "${unknown[0]}".`);

        const settings: Record<string, string> = {};
        for (const field of type.fields) {
            const raw = given[field.key];
            const keep = raw === undefined || (field.secret && raw === "");
            const value = (keep ? previous?.[field.key] ?? "" : raw).trim();
            if (!value) {
                if (!field.optional) throw fail(`${field.label} is required.`);
                continue;
            }

            await checkValue(field, value, publicOnly).catch((err: Error) => { throw fail(err.message); });
            settings[field.key] = value;
        }

        try {
            type.createHandler(settings, {publicOnly});
        } catch (err) {
            throw fail(err instanceof TypeError ? err.message : "These settings are invalid.");
        }

        return settings;
    }

    private checkSubscriptions(entries: NotificationSubscription[]): NotificationSubscription[] {
        const seen = new Map<string, NotificationSubscription>();
        for (const {event, minLevel} of entries) {
            const definition = this.notifications.event(event);
            if (!definition) {
                throw new AppError(400, `Unknown event "${event}".`, {code: ErrorCode.INVALID_CHANNEL});
            }
            if (minLevel !== null && !definition.levels?.includes(minLevel)) {
                throw new AppError(400, `The event "${definition.label}" has no level "${minLevel}".`, {code: ErrorCode.INVALID_CHANNEL});
            }

            seen.set(event, {event, minLevel});
        }

        return [...seen.values()];
    }

    /** The saved channel, sending the confirmation email when the type has an unconfirmed address. */
    private async saved(user: SessionUserType, row: StackNotificationChannelRow, type: NotificationChannelType, settings: Record<string, string>): Promise<ChannelSaved> {
        const email = emailField(type);
        if (!email || row.verifiedAt !== null) {
            return {channel: this.view(row)};
        }

        // Counted like test sends, so the settings can't be used to mail strangers in a loop.
        const limit = await this.authRateLimiter.consumeNotificationSend(user.id);
        if (!limit.allowed) {
            return {channel: this.view(row), confirmationSent: false};
        }

        const address = settings[email.key];
        const link = `${this.options.origin}${CONFIRMATION_PATH}&confirm=${this.confirmationToken(row.id, Date.now() + CONFIRMATION_TTL_MS, address)}`;
        try {
            await this.emailService.send({
                to: address,
                subject: "Confirm your notification email",
                text: `Open this link to receive notifications at ${address}:\n\n${link}\n\nThe link works for 24 hours, while you are signed in. If you didn't ask for this, ignore this email.`,
                html: `<p>Open this link to receive notifications at ${escapeHtml(address)}:</p><p><a href="${escapeHtml(link)}">Confirm the address</a></p>`
                    + "<p><small>The link works for 24 hours, while you are signed in. If you didn't ask for this, ignore this email.</small></p>",
            });
            return {channel: this.view(row), confirmationSent: true};
        } catch (err) {
            this.logger.warn(`Could not send the confirmation email of channel ${row.id}`, {err, channelId: row.id});
            return {channel: this.view(row), confirmationSent: false};
        }
    }

    /** `<id>.<expiry ms>.<HMAC>`; the HMAC covers the address, so changing it voids older links. */
    private confirmationToken(id: number, expires: number, address: string): string {
        const signature = crypto.createHmac("sha256", this.options.secret)
            .update(`notification-confirm\n${id}\n${expires}\n${address.toLowerCase()}`)
            .digest("base64url");
        return `${id}.${expires}.${signature}`;
    }

    private view(row: StackNotificationChannelRow): NotificationChannelView {
        const type = this.notifications.channelType(row.type);
        let stored: Record<string, string> = {};
        try {
            stored = this.notifications.openSettings(row);
        } catch {
            // Shown without settings; saving new ones repairs the channel.
        }

        const settings: Record<string, string> = {};
        for (const field of type?.fields ?? []) {
            const value = stored[field.key];
            if (value !== undefined) settings[field.key] = field.secret ? mask(value) : value;
        }

        return {
            id: row.id,
            scope: row.userId === null ? "shared" : "personal",
            type: row.type,
            name: row.name,
            settings,
            events: subscriptions(row),
            enabled: row.enabled,
            status: this.status(row),
            lastDeliveredAt: row.lastDeliveredAt?.toISOString() ?? null,
            lastError: row.lastError,
            createdAt: row.createdAt.toISOString(),
        };
    }

    private status(row: StackNotificationChannelRow): NotificationChannelStatus {
        if (!row.enabled) return row.failures >= MAX_CHANNEL_FAILURES ? "suspended" : "off";
        return this.notifications.needsConfirmation(row.type) && row.verifiedAt === null ? "unconfirmed" : "active";
    }
}

async function checkValue(field: NotificationChannelField, value: string, publicOnly: boolean): Promise<void> {
    if (value.length > 2048) {
        throw new Error(`${field.label} is too long.`);
    }
    if (field.kind === "email" && (value.length > 254 || !EMAIL_PATTERN.test(value))) {
        throw new Error(`${field.label} must be an email address.`);
    }
    if (field.kind === "url") {
        const url = requireHttpUrl(value, field.label);
        if (publicOnly) await assertPublicHost(url, field.label);
    }
}

function emailField(type: NotificationChannelType): NotificationChannelField | undefined {
    return type.fields.find(field => field.kind === "email");
}

function isAdmin(user: SessionUserType): boolean {
    return hasAnyRole(user.roles, [Role.ADMIN]);
}

function mask(value: string): string {
    return value.length > 12 ? `••••${value.slice(-4)}` : "••••";
}
