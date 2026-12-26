import type {
    NotificationChannelType,
    NotificationEventDefinition,
    NotificationPayload,
    NotificationResult,
    NotificationSendResult,
} from "@server/libs/notifications/types";
import type {StackNotificationChannelRow, StackPrismaClient} from "@server/libs/prisma/StackPrismaClient";
import type {NotificationSubscription} from "@shared/types/notifications";
import {Logger} from "@server/libs/Logger";
import {open} from "@server/libs/security/secretBox";
import {truncate} from "@server/libs/notifications/handlers/http";

/** Associated data of sealed channel settings (see secretBox). */
export const CHANNEL_SETTINGS_AAD = "toto-stack/notification-channel/v1";
/** A channel turns itself off after this many failed deliveries in a row. */
export const MAX_CHANNEL_FAILURES = 10;

const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export type NotifyOptions = {
    /** The event's level, one of its declared `levels` (required when it has levels). */
    level?: string;
    /**
     * Users whose personal channels may receive this event: those allowed to
     * see what it is about. Shared channels always receive it. Default: none.
     */
    users?: readonly number[];
};

/**
 * Delivers app events to notification channels. The app declares its events
 * (createServer({notifications: {events}})) and raises them with notify();
 * users and admins pick per channel which events they receive.
 */
export class NotificationService {
    private readonly events = new Map<string, NotificationEventDefinition>();
    private readonly types = new Map<string, NotificationChannelType>();
    private readonly logger = new Logger("NotificationService");

    constructor(
        private readonly prisma: StackPrismaClient,
        /** OTP_ENCRYPTION_KEY; without it no channel can be stored or opened. */
        private readonly encryptionKey: Buffer | undefined,
        channelTypes: Record<string, NotificationChannelType> = {},
    ) {
        for (const [key, type] of Object.entries(channelTypes)) {
            this.registerChannelType(key, type);
        }
    }

    public registerEvent(key: string, event: NotificationEventDefinition): void {
        if (!KEY_PATTERN.test(key)) {
            throw new TypeError(`Notification event key "${key}" must be 1-100 letters, digits, ".", "_" or "-".`);
        }
        if (!event?.label) {
            throw new TypeError(`Notification event "${key}" needs a label.`);
        }
        if (event.levels && (event.levels.length === 0 || new Set(event.levels).size !== event.levels.length)) {
            throw new TypeError(`Notification event "${key}": levels must be a non-empty list without duplicates.`);
        }

        this.events.set(key, event);
    }

    public registerChannelType(key: string, type: NotificationChannelType): void {
        if (!KEY_PATTERN.test(key) || key.length > 32) {
            throw new TypeError(`Notification channel type "${key}" must be 1-32 letters, digits, ".", "_" or "-".`);
        }
        if (this.types.has(key)) {
            throw new TypeError(`Notification channel type "${key}" is already registered.`);
        }
        if (typeof type?.createHandler !== "function" || !Array.isArray(type.fields)) {
            throw new TypeError(`Notification channel type "${key}" needs fields and a createHandler(settings) function.`);
        }

        this.types.set(key, type);
    }

    public listEvents(): [string, NotificationEventDefinition][] {
        return [...this.events];
    }

    public event(key: string): NotificationEventDefinition | undefined {
        return this.events.get(key);
    }

    /** The available channel types (unavailable ones, e.g. email without SMTP, are left out). */
    public listChannelTypes(): [string, NotificationChannelType][] {
        return [...this.types].filter(([, type]) => type.available !== false);
    }

    public channelType(key: string): NotificationChannelType | undefined {
        return this.types.get(key);
    }

    /** Whether channels of this type wait for a confirmed email address. */
    public needsConfirmation(typeKey: string): boolean {
        return this.types.get(typeKey)?.fields.some(field => field.kind === "email") ?? false;
    }

    /**
     * Sends an event to every enabled, subscribed channel: the shared ones and
     * the personal ones of `options.users`. Never rejects for delivery
     * failures (they are recorded on the channel and logged); throws a
     * TypeError for an undeclared event or level.
     */
    public async notify(event: string, payload: NotificationPayload, options: NotifyOptions = {}): Promise<NotificationSendResult> {
        const definition = this.events.get(event);
        if (!definition) {
            throw new TypeError(`Unknown notification event "${event}"; declare it in createServer({notifications: {events}}).`);
        }

        const levels = definition.levels ?? [];
        const rank = options.level === undefined ? -1 : levels.indexOf(options.level);
        if (levels.length > 0 ? rank < 0 : options.level !== undefined) {
            throw new TypeError(`Notification event "${event}" has no level "${String(options.level)}".`);
        }

        const users = [...new Set(options.users ?? [])];
        const channels = await this.prisma.notificationChannel.findMany({
            where: {enabled: true, OR: users.length > 0 ? [{userId: null}, {userId: {in: users}}] : [{userId: null}]},
            orderBy: {id: "asc"},
        });

        const recipients = channels.filter(channel => {
            const subscription = subscriptions(channel).find(entry => entry.event === event);
            if (!subscription) return false;
            if (subscription.minLevel !== null && rank < levels.indexOf(subscription.minLevel)) return false;
            return !this.needsConfirmation(channel.type) || channel.verifiedAt !== null;
        });

        return this.deliver(recipients, {...payload, event});
    }

    /**
     * Sends to the given channels in parallel and records each outcome on its
     * channel. A failing or slow channel never blocks the others.
     * shortcut: in-process and without retries; a crash mid-send loses the
     * notification. Add a queue when deliveries must survive restarts.
     */
    public async deliver(channels: readonly StackNotificationChannelRow[], payload: NotificationPayload): Promise<NotificationSendResult> {
        const stamped: NotificationPayload = {...payload, timestamp: payload.timestamp ?? new Date()};

        const settled = await Promise.allSettled(channels.map(channel => this.send(channel, stamped)));
        const results = await Promise.all(settled.map(async (outcome, index): Promise<NotificationResult> => {
            const channel = channels[index];
            const error = outcome.status === "rejected" ? toError(outcome.reason) : undefined;
            await this.record(channel, error);
            return error ? {channelId: channel.id, ok: false, error} : {channelId: channel.id, ok: true};
        }));

        const delivered = results.filter(result => result.ok).length;
        return {results, delivered, failed: results.length - delivered};
    }

    /** The decrypted settings of a channel. Throws when they can't be opened (e.g. the key changed). */
    public openSettings(channel: Pick<StackNotificationChannelRow, "settings">): Record<string, string> {
        if (!this.encryptionKey) {
            throw new Error("OTP_ENCRYPTION_KEY is not set, so channel settings can't be read.");
        }

        try {
            return JSON.parse(open(channel.settings, this.encryptionKey, CHANNEL_SETTINGS_AAD)) as Record<string, string>;
        } catch (err) {
            throw new Error("The channel settings can't be decrypted; was OTP_ENCRYPTION_KEY changed?", {cause: err});
        }
    }

    private async send(channel: StackNotificationChannelRow, payload: NotificationPayload): Promise<void> {
        const type = this.types.get(channel.type);
        if (!type) {
            throw new Error(`The channel type "${channel.type}" is no longer available.`);
        }

        // Personal channels must not reach the server's own network.
        const handler = type.createHandler(this.openSettings(channel), {publicOnly: channel.userId !== null});
        await handler.send(payload);
    }

    private async record(channel: StackNotificationChannelRow, error: Error | undefined): Promise<void> {
        const failures = error ? channel.failures + 1 : 0;
        if (error) {
            this.logger.warn(`Notification channel ${channel.id} (${channel.type}) failed`, {err: error, channelId: channel.id, failures});
        }

        const data = error
            ? {failures, lastError: truncate(error.message, 300), enabled: failures < MAX_CHANNEL_FAILURES}
            : {failures, lastError: null, lastDeliveredAt: new Date()};
        // One UPDATE without a read: Prisma's update() reads the row in a transaction, which
        // MariaDB's snapshot isolation aborts when the same channel gets several notifications at once.
        // shortcut: concurrent failures count from the same stale value and may undercount; increment in SQL if that matters.
        // A lost status update must not turn a delivered notification into a failed send.
        await this.prisma.notificationChannel.updateMany({where: {id: channel.id}, data})
            .catch((err: unknown) => this.logger.warn(`Could not record the delivery status of channel ${channel.id}`, {err}));
    }
}

/** The stored subscriptions of a channel. */
export function subscriptions(channel: Pick<StackNotificationChannelRow, "events">): NotificationSubscription[] {
    return Array.isArray(channel.events) ? channel.events as NotificationSubscription[] : [];
}

function toError(reason: unknown): Error {
    return reason instanceof Error ? reason : new Error(String(reason));
}
