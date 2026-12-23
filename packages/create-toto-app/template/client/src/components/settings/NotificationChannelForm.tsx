import {type FormEvent, useState} from "react";
import {apiFetch} from "toto-stack/client";
import type {NotificationChannelView, NotificationOverview, NotificationSubscription} from "toto-stack/shared";
import {useSubmit} from "@client/hooks/useSubmit";

type Props = {
    overview: NotificationOverview;
    scope: "personal" | "shared";
    /** Edits this channel; adds a new one when absent. */
    channel?: NotificationChannelView;
    onSaved: (message: string, confirmationSent?: boolean) => void;
    onCancel: () => void;
    onRemove?: () => void;
};

/** Adds or edits one channel: its type, settings and the events it receives. */
export function ChannelForm({overview, scope, channel, onSaved, onCancel, onRemove}: Props) {
    const [typeKey, setTypeKey] = useState(channel?.type ?? overview.types[0]?.key ?? "");
    const [name, setName] = useState(channel?.name ?? "");
    // Secrets start empty: leaving them empty keeps the stored value.
    const [settings, setSettings] = useState<Record<string, string>>(() => {
        const type = overview.types.find(entry => entry.key === channel?.type);
        return Object.fromEntries((type?.fields ?? []).filter(field => !field.secret).map(field => [field.key, channel?.settings[field.key] ?? ""]));
    });
    const [enabled, setEnabled] = useState(channel?.enabled ?? true);
    const [events, setEvents] = useState<NotificationSubscription[]>(channel?.events ?? overview.events.map(event => ({event: event.key, minLevel: null})));
    const {loading, error, run} = useSubmit();
    const type = overview.types.find(entry => entry.key === typeKey);
    const prefix = channel ? `channel-${channel.id}` : `channel-new-${scope}`;

    function setEvent(key: string, subscribed: boolean, minLevel: string | null = null) {
        setEvents(current => subscribed
            ? [...current.filter(entry => entry.event !== key), {event: key, minLevel}]
            : current.filter(entry => entry.event !== key));
    }

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!type) return;
        void run(async () => {
            const body = {name: name.trim(), settings, events, enabled};
            const result = channel
                ? await apiFetch<{confirmationSent?: boolean}>(`/api/notifications/channels/${channel.id}`, {method: "PATCH", body: JSON.stringify(body)})
                : await apiFetch<{confirmationSent?: boolean}>("/api/notifications/channels", {method: "POST", body: JSON.stringify({...body, scope, type: type.key})});
            onSaved(channel ? `${body.name} saved.` : `${body.name} added.`, result.confirmationSent);
        });
    }

    return <form className="settings-form channel-form" onSubmit={submit} aria-label={channel ? `Edit ${channel.name}` : "Add channel"} aria-busy={loading}>
        {channel && <h3 className="channel-form-title">Edit {type?.label ?? channel.type} channel</h3>}
        {!channel && <fieldset className="form-field role-picker" disabled={loading}>
            <legend>Service</legend>
            <div className="role-options">{overview.types.map(entry => <label className="role-option" key={entry.key}>
                <input type="radio" name={`${prefix}-type`} value={entry.key} checked={typeKey === entry.key} onChange={() => { setTypeKey(entry.key); setSettings({}); }}/>
                <span>{entry.label}</span>
            </label>)}</div>
        </fieldset>}

        <div className="channel-form-grid">
            <div className="form-field"><label htmlFor={`${prefix}-name`}>Name</label>
                <input id={`${prefix}-name`} required maxLength={100} value={name} disabled={loading} placeholder={type ? `My ${type.label}` : ""} onChange={event => setName(event.target.value)}/></div>
            {type?.fields.map(field => {
                const stored = channel?.settings[field.key];
                return <div className="form-field" key={`${typeKey}-${field.key}`}>
                    <label htmlFor={`${prefix}-${field.key}`}>{field.optional ? `${field.label} (optional)` : field.label}</label>
                    <input id={`${prefix}-${field.key}`} type={field.secret ? "password" : field.kind === "text" ? "text" : field.kind} autoComplete="off"
                        required={!field.optional && !(field.secret && stored)} maxLength={2048} disabled={loading}
                        placeholder={field.secret && stored ? `Saved (${stored}), leave empty to keep` : field.placeholder}
                        value={settings[field.key] ?? ""} onChange={event => setSettings(current => ({...current, [field.key]: event.target.value}))}
                        aria-describedby={field.help ? `${prefix}-${field.key}-help` : undefined}/>
                    {field.help && <p id={`${prefix}-${field.key}-help`}>{field.help}</p>}
                </div>;
            })}
        </div>

        {overview.events.length > 0 && <fieldset className="form-field channel-events" disabled={loading}>
            <legend>Notify me about</legend>
            {overview.events.map(definition => {
                const subscription = events.find(entry => entry.event === definition.key);
                return <div className="channel-event" key={definition.key}>
                    <label>
                        <input type="checkbox" checked={Boolean(subscription)} onChange={event => setEvent(definition.key, event.target.checked, subscription?.minLevel ?? null)}/>
                        <span>{definition.label}{definition.description && <small>{definition.description}</small>}</span>
                    </label>
                    {definition.levels.length > 0 && <select aria-label={`Minimum level for ${definition.label}`} disabled={!subscription}
                        value={subscription?.minLevel ?? ""} onChange={event => setEvent(definition.key, true, event.target.value || null)}>
                        <option value="">Every level</option>
                        {definition.levels.map(level => <option key={level} value={level}>{level} and above</option>)}
                    </select>}
                </div>;
            })}
        </fieldset>}

        <label className="channel-enabled">
            <input type="checkbox" checked={enabled} disabled={loading} onChange={event => setEnabled(event.target.checked)}/>
            <span>Send notifications to this channel</span>
        </label>

        {error && <p className="settings-feedback" role="alert">{error}</p>}
        <div className="settings-actions">
            <button type="submit" className="settings-button" disabled={loading || !type}>{loading ? "Saving…" : channel ? "Save channel" : "Add channel"}</button>
            <button type="button" className="settings-button secondary" disabled={loading} onClick={onCancel}>Cancel</button>
            {onRemove && <button type="button" className="settings-button settings-danger channel-remove" disabled={loading} onClick={onRemove}>Remove channel</button>}
        </div>
    </form>;
}
