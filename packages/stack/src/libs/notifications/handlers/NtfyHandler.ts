import {NotificationHandler, NotificationHandlerOptions, NotificationPayload} from "@server/libs/notifications/types";
import {plainMessage, postJson, requireHttpUrl, resolveHttpOptions, truncate, type HttpOptions} from "@server/libs/notifications/handlers/http";

const TOPIC_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Publishes to an ntfy topic (ntfy.sh or self-hosted), e.g. `https://ntfy.sh/homelab-alerts`. */
export class NtfyHandler implements NotificationHandler {
    private readonly server: URL;
    private readonly topic: string;
    private readonly http: HttpOptions;

    /** @param accessToken - for protected topics (`tk_...`); sent as a Bearer token. */
    constructor(topicUrl: string, private readonly accessToken?: string, options?: NotificationHandlerOptions) {
        const url = requireHttpUrl(topicUrl, "ntfy topic URL");
        const segments = url.pathname.split("/").filter(Boolean);
        this.topic = segments.pop() ?? "";
        if (!TOPIC_PATTERN.test(this.topic) || url.search || url.hash) {
            throw new TypeError("ntfy topic URL must end with the topic name, e.g. https://ntfy.sh/my-topic.");
        }

        // JSON messages are published to the server root, with the topic in the body.
        this.server = new URL(`/${segments.join("/")}`, url.origin);
        this.http = resolveHttpOptions(options, "NtfyHandler");
    }

    async send(payload: NotificationPayload): Promise<void> {
        const body = {
            topic: this.topic,
            title: truncate(payload.title, 250),
            message: truncate(plainMessage(payload), 4000),
        };
        const headers: Record<string, string> = this.accessToken ? {Authorization: `Bearer ${this.accessToken}`} : {};

        await postJson(this.server, body, this.http, "ntfy", headers);
    }
}
