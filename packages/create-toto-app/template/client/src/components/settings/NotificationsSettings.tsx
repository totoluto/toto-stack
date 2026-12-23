import {type ReactNode, useEffect, useState} from "react";
import {useSearchParams} from "react-router";
import {FaBell, FaDiscord, FaEnvelope, FaLink, FaServer, FaSlack, FaTelegramPlane} from "react-icons/fa";
import {apiFetch} from "toto-stack/client";
import type {NotificationChannelView, NotificationOverview} from "toto-stack/shared";
import {useSubmit} from "@client/hooks/useSubmit";
import {errorMessage} from "@client/lib/apiErrors";
import {ChannelForm} from "@client/components/settings/NotificationChannelForm";

const ICONS: Record<string, ReactNode> = {
    discord: <FaDiscord/>, telegram: <FaTelegramPlane/>, slack: <FaSlack/>, email: <FaEnvelope/>,
    ntfy: <FaBell/>, gotify: <FaServer/>, webhook: <FaLink/>,
};

const STATUS: Record<NotificationChannelView["status"], {label: string; tone: string}> = {
    active: {label: "Active", tone: "success"},
    unconfirmed: {label: "Awaiting confirmation", tone: "warning"},
    off: {label: "Off", tone: "muted"},
    suspended: {label: "Turned off after errors", tone: "error"},
};

type Editing = {scope: "personal" | "shared"; channel?: NotificationChannelView};

export function NotificationsSettings() {
    const [overview, setOverview] = useState<NotificationOverview | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [editing, setEditing] = useState<Editing | null>(null);
    const [notice, setNotice] = useState<{tone: "success" | "warning"; text: string} | null>(null);
    const [search, setSearch] = useSearchParams();
    const action = useSubmit();

    const [revision, setRevision] = useState(0);
    const reload = () => setRevision(value => value + 1);

    useEffect(() => {
        let active = true;
        apiFetch<NotificationOverview>("/api/notifications").then(data => {
            if (!active) return;
            setOverview(data);
            setLoadError(null);
        }).catch((error: unknown) => {
            if (active) setLoadError(errorMessage(error));
        });
        return () => { active = false; };
    }, [revision]);

    // The link in a confirmation email opens this page with ?confirm=<token>.
    const token = search.get("confirm");
    useEffect(() => {
        if (!token) return;
        apiFetch<{channel: NotificationChannelView}>("/api/notifications/confirm", {method: "POST", body: JSON.stringify({token})})
            .then(({channel}) => setNotice({tone: "success", text: `${channel.name} is confirmed and receives notifications now.`}))
            .catch((error: unknown) => setNotice({tone: "warning", text: errorMessage(error)}))
            .finally(() => {
                setSearch(params => { params.delete("confirm"); return params; }, {replace: true});
                reload();
            });
    }, [token, setSearch]);

    function run(task: () => Promise<string | void>) {
        void action.run(async () => {
            setNotice(null);
            try {
                const text = await task();
                if (text) setNotice({tone: "success", text});
            } finally {
                reload();
            }
        });
    }

    function saved(message: string, confirmationSent?: boolean) {
        setEditing(null);
        reload();
        setNotice(confirmationSent === false
            ? {tone: "warning", text: `${message} The confirmation email could not be sent; use "Resend link" in a few minutes.`}
            : {tone: "success", text: confirmationSent ? `${message} Open the link we emailed to start receiving notifications.` : message});
    }

    function remove(channel: NotificationChannelView) {
        if (!window.confirm(`Remove ${channel.name}? It stops receiving notifications.`)) return;
        setEditing(null);
        run(async () => {
            await apiFetch(`/api/notifications/channels/${channel.id}`, {method: "DELETE"});
            return `${channel.name} removed.`;
        });
    }

    /** One button per state: test an active channel, re-send a confirmation, or turn a stopped one back on. */
    function primaryAction(channel: NotificationChannelView) {
        const [label, task] = channel.status === "unconfirmed"
            ? ["Resend link", async () => {
                await apiFetch(`/api/notifications/channels/${channel.id}/confirmation`, {method: "POST", body: "{}"});
                return `We sent a new confirmation link for ${channel.name}.`;
            }]
            : channel.enabled
                ? ["Send test", async () => {
                    await apiFetch(`/api/notifications/channels/${channel.id}/test`, {method: "POST", body: "{}"});
                    return `Test notification sent to ${channel.name}.`;
                }]
                : ["Turn on", async () => {
                    await apiFetch(`/api/notifications/channels/${channel.id}`, {method: "PATCH", body: JSON.stringify({enabled: true})});
                    return `${channel.name} is on again.`;
                }];
        return <button type="button" className="settings-button secondary" disabled={action.loading} onClick={() => run(task)}>{label}</button>;
    }

    if (loadError) {
        return <section className="plate-panel settings-card">
            <p className="settings-feedback" role="alert">{loadError}</p>
            <div className="settings-actions"><button type="button" className="settings-button secondary" onClick={reload}>Retry</button></div>
        </section>;
    }
    if (!overview) return <p role="status">Loading notification settings…</p>;

    const groups = [
        {scope: "personal" as const, title: "Your channels", hint: "Where you get notified. Only you see these.", show: true},
        {scope: "shared" as const, title: "Shared channels", hint: "Team channels managed by admins. They receive every event they subscribe to.", show: overview.canManageShared},
    ].filter(group => group.show);

    return <div className="settings-stack">
        {!overview.ready && <p className="settings-feedback warning" role="status">
            Notification channels are stored encrypted. Set <code>OTP_ENCRYPTION_KEY</code> on the server to add them.
        </p>}
        {overview.events.length === 0 && <p className="settings-feedback" role="status">This app doesn't send any notifications yet.</p>}
        {action.error && <p className="settings-feedback" role="alert">{action.error}</p>}
        {notice && <p className={`settings-feedback ${notice.tone}`} role="status">{notice.text}</p>}

        {groups.map(group => {
            const channels = overview.channels.filter(channel => channel.scope === group.scope);
            const formHere = editing?.scope === group.scope;
            return <section key={group.scope} className="plate-panel settings-card" aria-labelledby={`channels-${group.scope}`}>
                <div className="channel-card-header">
                    <div>
                        <h2 id={`channels-${group.scope}`}>{group.title}</h2>
                        <p className="settings-hint">{group.hint}</p>
                    </div>
                    {!formHere && <button type="button" className="settings-button" disabled={!overview.ready || action.loading}
                        onClick={() => setEditing({scope: group.scope})}>Add channel</button>}
                </div>

                {formHere && !editing.channel && <ChannelForm overview={overview} scope={group.scope} onSaved={saved} onCancel={() => setEditing(null)}/>}

                {channels.length === 0 && !formHere && <p className="channel-empty">No channels yet.</p>}
                {channels.length > 0 && <ul className="channel-list">{channels.map(channel => {
                    const type = overview.types.find(entry => entry.key === channel.type);
                    if (formHere && editing.channel?.id === channel.id) {
                        return <li key={channel.id} className="channel-editing">
                            <ChannelForm overview={overview} scope={group.scope} channel={channel} onSaved={saved} onCancel={() => setEditing(null)} onRemove={() => remove(channel)}/>
                        </li>;
                    }

                    const status = STATUS[channel.status];
                    return <li key={channel.id}>
                        <span className="channel-icon" aria-hidden="true">{ICONS[channel.type] ?? <FaBell/>}</span>
                        <div className="channel-info">
                            <div className="channel-heading">
                                <strong>{channel.name}</strong>
                                <span className={`channel-status ${status.tone}`}>{status.label}</span>
                            </div>
                            <p className="channel-meta">{type?.label ?? channel.type} · {subscriptionSummary(overview, channel)}</p>
                            {channel.lastError && channel.status !== "active"
                                ? <p className="channel-error">Last error: {channel.lastError}</p>
                                : <p className="channel-meta">{channel.lastDeliveredAt ? `Last delivery ${formatDate(channel.lastDeliveredAt)}` : "Nothing delivered yet"}
                                    {channel.lastError && <span className="channel-error"> · last attempt failed: {channel.lastError}</span>}</p>}
                        </div>
                        <div className="channel-actions">
                            {primaryAction(channel)}
                            <button type="button" className="settings-button secondary" disabled={action.loading}
                                onClick={() => setEditing({scope: group.scope, channel})}>Edit</button>
                        </div>
                    </li>;
                })}</ul>}
            </section>;
        })}
    </div>;
}

/** "Monitor down, Security alert from high", or "all events" */
function subscriptionSummary(overview: NotificationOverview, channel: NotificationChannelView): string {
    if (channel.events.length === 0) return "no events selected";
    if (channel.events.length === overview.events.length && channel.events.every(entry => entry.minLevel === null)) return "all events";
    return channel.events.map(({event, minLevel}) => {
        const label = overview.events.find(entry => entry.key === event)?.label ?? event;
        return minLevel ? `${label} from ${minLevel}` : label;
    }).join(", ");
}

function formatDate(iso: string): string {
    return new Date(iso).toLocaleString(undefined, {dateStyle: "medium", timeStyle: "short"});
}
