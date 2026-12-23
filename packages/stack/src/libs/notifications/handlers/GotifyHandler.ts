import {NotificationHandler, NotificationHandlerOptions, NotificationPayload} from "@server/libs/notifications/types";
import {plainMessage, postJson, requireHttpUrl, resolveHttpOptions, truncate, type HttpOptions} from "@server/libs/notifications/handlers/http";

/** Pushes a message to a Gotify server with an application token. */
export class GotifyHandler implements NotificationHandler {
    private readonly url: URL;
    private readonly http: HttpOptions;

    constructor(serverUrl: string, private readonly appToken: string, options?: NotificationHandlerOptions) {
        const server = requireHttpUrl(serverUrl, "Gotify server URL");
        if (!appToken?.trim()) {
            throw new TypeError("Gotify needs an application token.");
        }

        this.url = new URL(`${server.pathname.replace(/\/+$/, "")}/message`, server.origin);
        this.http = resolveHttpOptions(options, "GotifyHandler");
    }

    async send(payload: NotificationPayload): Promise<void> {
        const body = {title: truncate(payload.title, 250), message: truncate(plainMessage(payload), 4000), priority: 5};

        // The token goes in a header, so it never shows up in URLs or error messages.
        await postJson(this.url, body, this.http, "Gotify", {"X-Gotify-Key": this.appToken.trim()});
    }
}
