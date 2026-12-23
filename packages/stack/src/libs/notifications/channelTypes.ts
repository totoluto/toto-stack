import type {NotificationChannelType} from "@server/libs/notifications/types";
import type {EmailService} from "@server/libs/services/EmailService";
import {DiscordHandler} from "@server/libs/notifications/handlers/DiscordHandler";
import {EmailHandler} from "@server/libs/notifications/handlers/EmailHandler";
import {GenericWebhookHandler} from "@server/libs/notifications/handlers/GenericWebhookHandler";
import {GotifyHandler} from "@server/libs/notifications/handlers/GotifyHandler";
import {NtfyHandler} from "@server/libs/notifications/handlers/NtfyHandler";
import {SlackHandler} from "@server/libs/notifications/handlers/SlackHandler";
import {TelegramHandler} from "@server/libs/notifications/handlers/TelegramHandler";

/** The channel types every app has. Email is offered only while SMTP is configured. */
export function builtinChannelTypes(emailService: EmailService): Record<string, NotificationChannelType> {
    return {
        discord: {
            label: "Discord",
            fields: [{key: "webhookUrl", label: "Webhook URL", kind: "url", secret: true,
                placeholder: "https://discord.com/api/webhooks/...", help: "Channel settings > Integrations > Webhooks > New Webhook."}],
            createHandler: (settings, options) => new DiscordHandler(settings.webhookUrl, options),
        },
        telegram: {
            label: "Telegram",
            fields: [
                {key: "botToken", label: "Bot token", kind: "text", secret: true, placeholder: "123456:ABC-...", help: "Create a bot with @BotFather."},
                {key: "chatId", label: "Chat ID", kind: "text", placeholder: "-1001234567890", help: "A numeric chat id or @channelname the bot can post to."},
            ],
            createHandler: (settings, options) => new TelegramHandler(settings.botToken, settings.chatId, options),
        },
        ntfy: {
            label: "ntfy",
            fields: [
                {key: "topicUrl", label: "Topic URL", kind: "url", secret: true, placeholder: "https://ntfy.sh/my-topic",
                    help: "On ntfy.sh anyone who knows the topic can read it: pick a long, random name."},
                {key: "accessToken", label: "Access token", kind: "text", secret: true, optional: true, placeholder: "tk_...", help: "Only for protected topics."},
            ],
            createHandler: (settings, options) => new NtfyHandler(settings.topicUrl, settings.accessToken, options),
        },
        gotify: {
            label: "Gotify",
            fields: [
                {key: "serverUrl", label: "Server URL", kind: "url", placeholder: "https://gotify.example.com"},
                {key: "appToken", label: "Application token", kind: "text", secret: true, help: "Apps > Create application in Gotify."},
            ],
            createHandler: (settings, options) => new GotifyHandler(settings.serverUrl, settings.appToken, options),
        },
        slack: {
            label: "Slack",
            fields: [{key: "webhookUrl", label: "Webhook URL", kind: "url", secret: true, placeholder: "https://hooks.slack.com/services/..."}],
            createHandler: (settings, options) => new SlackHandler(settings.webhookUrl, options),
        },
        email: {
            label: "Email",
            fields: [{key: "address", label: "Email address", kind: "email", placeholder: "you@example.com", help: "We send a confirmation link first."}],
            available: emailService.isConfigured,
            createHandler: settings => new EmailHandler(emailService, settings.address),
        },
        webhook: {
            label: "Webhook",
            fields: [{key: "url", label: "URL", kind: "url", secret: true, placeholder: "https://example.com/hooks/alerts",
                help: "Receives a POST with {title, message, metadata, timestamp} as JSON."}],
            createHandler: (settings, options) => new GenericWebhookHandler(settings.url, options),
        },
    };
}
