// Wire types of /api/notifications (dates are ISO strings).

export type NotificationEventInfo = {
    key: string;
    label: string;
    description?: string;
    /** Lowest first; empty when the event has no levels. */
    levels: string[];
};

export type NotificationChannelFieldInfo = {
    key: string;
    label: string;
    kind: "text" | "url" | "email";
    secret: boolean;
    optional: boolean;
    placeholder?: string;
    help?: string;
};

export type NotificationChannelTypeInfo = {
    key: string;
    label: string;
    fields: NotificationChannelFieldInfo[];
};

/** A channel receives `event` from `minLevel` up (null: every level). */
export type NotificationSubscription = {
    event: string;
    minLevel: string | null;
};

/**
 * - active: delivers
 * - unconfirmed: an email channel waiting for its confirmation link
 * - off: turned off by its owner
 * - suspended: turned off after repeated failed deliveries (turn it on to retry)
 */
export type NotificationChannelStatus = "active" | "unconfirmed" | "off" | "suspended";

export type NotificationChannelView = {
    id: number;
    /** shared channels belong to the app and are managed by admins. */
    scope: "personal" | "shared";
    type: string;
    name: string;
    /** Secret values are masked (e.g. "••••3f9a"). */
    settings: Record<string, string>;
    events: NotificationSubscription[];
    enabled: boolean;
    status: NotificationChannelStatus;
    lastDeliveredAt: string | null;
    /** The last delivery error, for the channel's owner. */
    lastError: string | null;
    createdAt: string;
};

/** GET /api/notifications */
export type NotificationOverview = {
    events: NotificationEventInfo[];
    types: NotificationChannelTypeInfo[];
    /** The user's own channels, then the shared ones (admins only). */
    channels: NotificationChannelView[];
    canManageShared: boolean;
    /** False while OTP_ENCRYPTION_KEY is unset: channels can't be added. */
    ready: boolean;
};
