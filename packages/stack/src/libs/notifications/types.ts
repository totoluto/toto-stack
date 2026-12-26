export interface NotificationPayload {
    title: string;
    message: string;
    /** Extra key/value pairs shown by the handlers. `color` ("#rrggbb") sets the Discord/Slack accent colour. */
    metadata?: Record<string, unknown>;
    /** Default: the time NotificationService sends it. */
    timestamp?: Date;
    /** What it is about, for channels that open it in an app (e.g. "monitor/8"). The built-in handlers don't show it. */
    ref?: string;
    /** The event key; `notify()` sets it (unset for test sends). The built-in handlers don't show it. */
    event?: string;
}

/**
 * Delivers a notification to one destination. `send` must reject when the
 * notification was not delivered, and should not take longer than a few
 * seconds (the built-in handlers time out after 5 s by default).
 */
export interface NotificationHandler {
    send(payload: NotificationPayload): Promise<void>;
}

/** Options shared by the built-in HTTP handlers. */
export type NotificationHandlerOptions = {
    /** Abort the HTTP request after this many ms. Default: 5000. */
    timeoutMs?: number;
    /**
     * Refuse hosts that resolve to loopback, private, link-local or other
     * non-public addresses. The stack sets it for personal channels. Default: false.
     */
    publicOnly?: boolean;
};

/** An event the app raises, declared in `createServer({notifications: {events}})`. */
export type NotificationEventDefinition = {
    /** Shown in the channel settings, e.g. "Monitor down". */
    label: string;
    description?: string;
    /**
     * Severity levels of this event, lowest first (e.g. `["low", "high", "critical"]`).
     * Channels subscribe from a minimum level up. Omit for events without levels.
     */
    levels?: readonly string[];
};

/** One setting of a channel type, rendered as a form field. Values are strings. */
export type NotificationChannelField = {
    /** Key in the settings object. */
    key: string;
    label: string;
    /**
     * `url` must be an http(s) URL, `email` an email address. A channel whose
     * type has an `email` field delivers nothing until that address is
     * confirmed through the link sent to it.
     */
    kind: "text" | "url" | "email";
    /** Never sent back to the browser in full; leaving it out of an update keeps the stored value. */
    secret?: boolean;
    /** Default: required. */
    optional?: boolean;
    placeholder?: string;
    help?: string;
};

/**
 * A kind of channel users can add, e.g. Discord. The stack ships Discord,
 * Slack, Telegram, email, webhook, ntfy and Gotify; apps add their own with
 * `createServer({notifications: {channelTypes}})`.
 */
export interface NotificationChannelType {
    label: string;
    fields: readonly NotificationChannelField[];
    /**
     * Builds the handler from a channel's settings (already checked against
     * `fields`). Throw a TypeError for invalid settings: its message is shown
     * to the user. Pass `options.publicOnly` on to HTTP requests.
     */
    createHandler(settings: Readonly<Record<string, string>>, options: {publicOnly: boolean}): NotificationHandler;
    /** False hides the type, e.g. email while SMTP isn't configured. Default: true. */
    available?: boolean;
}

/** Outcome of one channel. The error is for server-side logging; don't send it to clients. */
export type NotificationResult =
    | {readonly channelId: number; readonly ok: true}
    | {readonly channelId: number; readonly ok: false; readonly error: Error};

export type NotificationSendResult = {
    /** One entry per channel the event went to. */
    readonly results: readonly NotificationResult[];
    /** Number of channels that received the notification. */
    readonly delivered: number;
    /** Number of channels that failed. */
    readonly failed: number;
};
