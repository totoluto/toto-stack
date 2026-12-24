import {FormEvent, useState} from "react";
import {FaKey, FaMobileAlt} from "react-icons/fa";
import {apiFetch} from "toto-stack/client";
import {useSubmit} from "@client/hooks/useSubmit";
import type {AccessToken} from "@client/hooks/useAccount";
import {CopyField} from "@client/components/CopyField";
import {roleLabel} from "@client/lib/roles";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEVICE_IDLE_DAYS = 90;

const EXPIRY_OPTIONS = [
    {value: "30", label: "In 30 days"},
    {value: "90", label: "In 90 days"},
    {value: "365", label: "In 1 year"},
    {value: "device", label: `${DEVICE_IDLE_DAYS} days after last use (devices)`},
    {value: "never", label: "Never"},
];

function formatDate(iso: string): string {
    return new Date(iso).toLocaleDateString(undefined, {dateStyle: "medium"});
}

function accessSummary(token: AccessToken): string {
    if (token.fullAccess) return "Full access";
    return token.roles.length > 0 ? token.roles.map(roleLabel).join(", ") : "No roles";
}

function usageSummary(token: AccessToken, now: number): string {
    const used = token.lastUsedAt ? `Last used ${formatDate(token.lastUsedAt)}` : "Never used";
    if (token.expiresAt === null) return `${used} · Never expires`;
    if (Date.parse(token.expiresAt) <= now) return `${used} · Expired ${formatDate(token.expiresAt)}`;
    return `${used} · ${token.idleDays !== null ? "Unless used, expires" : "Expires"} ${formatDate(token.expiresAt)}`;
}

/** A token just created: its plaintext is only in the create response. */
export type CreatedToken = {id: number; token: string};

/** Shows a new token's plaintext once. AccountSettings owns it, so a failed account refresh doesn't lose it. */
export function CreatedTokenNotice({created, onDone}: {created: CreatedToken; onDone: () => void}) {
    return <div className="settings-secret settings-feedback success" role="status">
        <p>Token created. Copy it now: you won't be able to see it again.</p>
        <CopyField label="New access token" value={created.token}/>
        <button type="button" className="settings-button secondary" onClick={onDone}>Done</button>
    </div>;
}

type AccessTokensSettingsProps = {
    tokens: AccessToken[];
    roles: string[];
    created: CreatedToken | null;
    onCreated: (created: CreatedToken | null) => void;
    onChange: () => Promise<void>;
};

/** The user's access tokens: list, create (shown once) and delete. Token management needs the session, not a token. */
export function AccessTokensSettings({tokens, roles, created, onCreated, onChange}: AccessTokensSettingsProps) {
    const [creating, setCreating] = useState(false);
    const [deleting, setDeleting] = useState<AccessToken | null>(null);
    const remove = useSubmit();
    // Read once per mount: expiry labels don't need to tick while the page is open.
    const [now] = useState(() => Date.now());

    return <section className="plate-panel settings-card" aria-labelledby="tokens-heading">
        <div className="channel-card-header">
            <div>
                <h2 id="tokens-heading">Access tokens</h2>
                <p className="settings-hint">Let scripts, CI jobs and devices call the API as you with <code>Authorization: Bearer</code>. A token can use all of your roles or only the ones you pick, and is shown once. Changing your password deletes every token.</p>
            </div>
            {!creating && <button type="button" className="settings-button" onClick={() => {setCreating(true); onCreated(null);}}>New token</button>}
        </div>

        {created && <CreatedTokenNotice created={created} onDone={() => onCreated(null)}/>}

        {creating && <TokenForm roles={roles} onCancel={() => setCreating(false)} onCreated={async token => {
            setCreating(false);
            onCreated(token);
            await onChange();
        }}/>}

        {tokens.length === 0 && !creating && <p className="channel-empty">No tokens yet.</p>}
        {tokens.length > 0 && <ul className="channel-list">{tokens.map(token => {
            const expired = token.expiresAt !== null && Date.parse(token.expiresAt) <= now;
            return <li key={token.id}>
                <span className="channel-icon" aria-hidden="true">{token.idleDays !== null ? <FaMobileAlt/> : <FaKey/>}</span>
                <div className="channel-info">
                    <div className="channel-heading">
                        <strong>{token.name}</strong>
                        {expired ? <span className="channel-status warning">Expired</span> : <span className={`channel-status${token.fullAccess ? "" : " success"}`}>{accessSummary(token)}</span>}
                    </div>
                    <p className="channel-meta">Created {formatDate(token.createdAt)} · {usageSummary(token, now)}</p>
                    {deleting?.id === token.id && <div className="settings-confirm">
                        <p>Delete “{token.name}”? Anything that uses it loses access right away.</p>
                        <div className="settings-actions">
                            <button type="button" className="settings-button settings-danger" disabled={remove.loading} onClick={() => void remove.run(async () => {
                                await apiFetch(`/api/account/tokens/${token.id}`, {method: "DELETE"});
                                setDeleting(null);
                                if (created?.id === token.id) onCreated(null);
                                await onChange();
                            })}>{remove.loading ? "Deleting…" : "Delete token"}</button>
                            <button type="button" className="settings-button secondary" disabled={remove.loading} onClick={() => setDeleting(null)}>Cancel</button>
                        </div>
                        {remove.error && <p className="settings-feedback" role="alert">{remove.error}</p>}
                    </div>}
                </div>
                {deleting?.id !== token.id && <div className="channel-actions">
                    <button type="button" className="settings-button secondary" aria-label={`Delete ${token.name}`} onClick={() => setDeleting(token)}>Delete</button>
                </div>}
            </li>;
        })}</ul>}
    </section>;
}

function TokenForm({roles, onCreated, onCancel}: {roles: string[]; onCreated: (created: CreatedToken) => Promise<void>; onCancel: () => void}) {
    const {loading, error, run} = useSubmit();
    // Full access follows future roles too (e.g. a promotion to admin), so it has to be chosen on purpose.
    const [fullAccess, setFullAccess] = useState(false);
    const [selected, setSelected] = useState<string[]>([]);

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const expiry = String(data.get("expiry"));
        void run(async () => {
            const created = await apiFetch<CreatedToken>("/api/account/tokens", {method: "POST", body: JSON.stringify({
                password: data.get("password"),
                name: data.get("name"),
                fullAccess,
                roles: fullAccess ? [] : selected,
                expiresAt: /^\d+$/.test(expiry) ? new Date(Date.now() + Number(expiry) * DAY_MS).toISOString() : null,
                idleDays: expiry === "device" ? DEVICE_IDLE_DAYS : null,
            })});
            await onCreated(created);
        });
    }

    return <form className="settings-form channel-form" onSubmit={submit} aria-label="New access token" aria-busy={loading}>
        <fieldset disabled={loading}>
            <div className="channel-form-grid">
                <label>Name<input name="name" required maxLength={100} placeholder="e.g. CI deploy, Toto's iPhone" autoComplete="off"/></label>
                <label>Expires<select name="expiry" defaultValue="90">{EXPIRY_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
            </div>
            <fieldset className="form-field role-picker">
                <legend>Access</legend>
                <div className="role-options">
                    <label className="role-option"><input type="radio" name="access" checked={!fullAccess} onChange={() => setFullAccess(false)}/><span>Only selected roles</span></label>
                    <label className="role-option"><input type="radio" name="access" checked={fullAccess} onChange={() => setFullAccess(true)}/><span>Full access</span></label>
                </div>
                <p className="settings-hint">{fullAccess
                    ? "Every role you have, also roles you get later, such as admin."
                    : "Only the roles you tick. A role taken from you is taken from the token too."}</p>
            </fieldset>
            {!fullAccess && <fieldset className="form-field role-picker">
                <legend>Roles</legend>
                {roles.length > 0
                    ? <div className="role-options">{roles.map(role => <label className="role-option" key={role}>
                        <input type="checkbox" checked={selected.includes(role)} onChange={event => setSelected(event.target.checked ? [...selected, role] : selected.filter(entry => entry !== role))}/>
                        <span>{roleLabel(role)}</span>
                    </label>)}</div>
                    : <p className="settings-hint">You have no roles. Without any, the token can only use what every signed-in user can.</p>}
            </fieldset>}
            <label>Your password<input name="password" type="password" autoComplete="current-password" required maxLength={256}/></label>
        </fieldset>
        {error && <p className="settings-feedback" role="alert">{error}</p>}
        <div className="settings-actions">
            <button type="submit" className="settings-button" disabled={loading}>{loading ? "Creating…" : "Create token"}</button>
            <button type="button" className="settings-button secondary" disabled={loading} onClick={onCancel}>Cancel</button>
        </div>
    </form>;
}
