---
"toto-stack": major
"create-toto-app": major
---

Notifications are now channels that users and admins manage in Settings > Notifications, instead of handlers configured in code. Every user adds their own channels (Discord, Slack, Telegram, email, webhook, ntfy, Gotify) and picks per channel which events they receive and from which level up; admins also manage shared channels. Apps declare their events in `createServer({notifications: {events}})`, raise them with `notificationService.notify(event, payload, {level, users})`, and can add channel types (`notifications.channelTypes`), for example push notifications.

**Breaking:** `notifications.handlers`, `sendToAll`, `sendToHandlers`, `registerHandler`, `listHandlers`, `hasHandler`, `sendNotificationSchema`, the template's `NotificationRoute` and the codes `NO_HANDLERS` and `UNKNOWN_HANDLER` are removed. The new `NotificationChannel` model needs a migration (template: `1_notification_channels`), and channels need `OTP_ENCRYPTION_KEY`. Personal channels can't reach the local network, and email channels receive nothing until their address is confirmed. See the upgrade notes for 2.0.
