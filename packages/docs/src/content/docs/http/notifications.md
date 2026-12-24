---
title: Notifications
description: Notification channels every user manages, shared channels for admins, test sends and email confirmation.
sidebar:
  order: 5
---

*Framework. Any signed-in user; Bearer access tokens are accepted.* Users manage their own channels; admins (and owners) also manage the shared ones. A channel a user may not manage answers 404 `CHANNEL_NOT_FOUND`, whether it exists or not. See [Notifications](/toto-stack/guides/services/#notifications) for how apps declare and raise events.

Channel settings are sealed with `OTP_ENCRYPTION_KEY`; without it, adding or changing settings answers 503 `NOTIFICATIONS_NOT_READY`. Secret settings are never returned in full, only masked (`"••••3f9a"`).

### `GET /api/notifications`

200 `data: NotificationOverview`:

| Field | Content |
|---|---|
| `events` | `[{key, label, description?, levels}]`: what the app can send; `levels` lowest first, empty when the event has none. |
| `types` | `[{key, label, fields: [{key, label, kind, secret, optional, placeholder?, help?}]}]`: the available channel types. Email is listed only while SMTP is configured. |
| `channels` | The user's channels, then the shared ones (admins only), as `NotificationChannelView`: `{id, scope, type, name, settings, events, enabled, status, lastDeliveredAt, lastError, createdAt}`. `status` is `active`, `unconfirmed` (email waiting for its link), `off` or `suspended` (turned off after 10 failed deliveries in a row). |
| `canManageShared` | Whether the user may manage shared channels. |
| `ready` | False while `OTP_ENCRYPTION_KEY` is unset. |

Sent with `Cache-Control: no-store`.

### `POST /api/notifications/channels`

Body (strict): `{scope: "personal" | "shared", type, name (1-100), settings: {key: string}, events: [{event, minLevel | null}], enabled?}`.

- `settings` must match the type's fields: required fields present, `url` fields http(s), `email` fields an address. Personal channels must point at public addresses; loopback, private and link-local targets answer 400. Shared channels may use the local network.
- `events` subscribes to declared events, each from `minLevel` up (`null`: every level).
- At most 10 channels per user, and 10 shared ones: 409 `CHANNEL_LIMIT`.

201 `data: {channel, confirmationSent?}`. For a type with an email field, a confirmation link is mailed (`confirmationSent`); the channel stays `unconfirmed` and receives nothing until it is opened. 400 `INVALID_CHANNEL` names the invalid type, setting, event or level. 403 `FORBIDDEN` for a shared channel without admin rights.

### `PATCH /api/notifications/channels/:id`

Body (strict): any of `name`, `settings`, `events`, `enabled`. Only the given fields change. A secret setting that is left out or empty keeps its stored value. Changing an email address needs a new confirmation (`confirmationSent`). Turning a channel on resets its failure count. 200 `data: {channel, confirmationSent?}`.

### `DELETE /api/notifications/channels/:id`

200. Channels are also removed with their user.

### `POST /api/notifications/channels/:id/test`

Sends a test notification. 200 `data: {channel}` when it arrived; 502 `DELIVERY_FAILED` with `details: {channel}` (its `lastError` says why) when not; 409 `CHANNEL_UNCONFIRMED` for an unconfirmed email channel. Test sends and confirmation emails share a limit of 10 per user in 10 minutes (429).

### `POST /api/notifications/channels/:id/confirmation`

Mails the confirmation link of an unconfirmed email channel again. 200, or 503 `DELIVERY_FAILED` when it could not be sent (SMTP error or the limit above). 409 `CONFLICT` when there is nothing to confirm.

### `POST /api/notifications/confirm`

Body (strict): `{token}` from the link (`/admin/settings?section=notifications&confirm=<token>`, valid 24 hours). Only the channel's owner can confirm it, so a link that reaches someone else is useless to them. 200 `data: {channel}`; 400 `INVALID_CONFIRMATION` for an expired token, one for an older address, or someone else's channel.

## Source

[NotificationsRoute](https://github.com/totoluto/toto-stack/blob/master/packages/stack/src/routes/api/notifications/NotificationsRoute.ts), [NotificationChannelService](https://github.com/totoluto/toto-stack/blob/master/packages/stack/src/libs/services/NotificationChannelService.ts) and [NotificationService](https://github.com/totoluto/toto-stack/blob/master/packages/stack/src/libs/services/NotificationService.ts).
