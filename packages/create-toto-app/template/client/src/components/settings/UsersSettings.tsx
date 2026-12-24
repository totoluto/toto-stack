import {type FormEvent, useEffect, useState} from "react";
import {useSubmit} from "@client/hooks/useSubmit";
import {apiFetch, canGrantRole, Role, useUser} from "toto-stack/client";
import {requiresMfa} from "toto-stack/shared";
import {roleLabel} from "@client/lib/roles";
import {errorMessage} from "@client/lib/apiErrors";

type ListedUser = {
    id: number;
    username: string;
    roles: string[];
    otpEnabled: boolean;
    createdAt: string;
};

export function UsersSettings() {
    const {user} = useUser();
    const [users, setUsers] = useState<ListedUser[]>([]);
    // Every configured role name (built-in and app-defined), as reported by the server.
    const [availableRoles, setAvailableRoles] = useState<string[]>([]);
    const [mfaRoles, setMfaRoles] = useState<string[]>([]);
    const [loading, setLoading] = useState(true);
    const [listError, setListError] = useState<string | null>(null);
    const [revision, setRevision] = useState(0);
    const [username, setUsername] = useState("");
    const [password, setPassword] = useState("");
    const [currentPassword, setCurrentPassword] = useState("");
    const [selectedRoles, setSelectedRoles] = useState<string[]>([]);
    const [success, setSuccess] = useState<string | null>(null);
    const [confirmId, setConfirmId] = useState<number | null>(null);
    const [deletePassword, setDeletePassword] = useState("");
    const [deletingId, setDeletingId] = useState<number | null>(null);
    const [editingId, setEditingId] = useState<number | null>(null);
    const {loading: pending, error, run} = useSubmit();

    function protectedReason(target: ListedUser): string | undefined {
        if (target.id === user?.id) return "You cannot delete your own account.";
        if (target.roles.includes(Role.OWNER)) return "Owner accounts cannot be deleted.";
        if (!target.roles.every(role => canGrantRole(user?.roles, role))) return "Only an owner can delete this user.";
        return undefined;
    }

    function editReason(target: ListedUser): string | undefined {
        if (target.id === user?.id) return "You cannot change your own roles.";
        if (target.roles.includes(Role.OWNER)) return "Owner roles cannot be changed.";
        if (!target.roles.every(role => canGrantRole(user?.roles, role))) return "Only an owner can change this user.";
        return undefined;
    }

    function saveRoles(target: ListedUser, roles: string[], confirmPassword: string) {
        void run(async () => {
            setSuccess(null);
            await apiFetch(`/api/users/${target.id}/roles`, {method: "PUT", body: JSON.stringify({roles, currentPassword: confirmPassword})});
            setEditingId(null);
            setSuccess(`Roles of ${target.username} updated.`);
            refresh();
        });
    }

    function deleteUser(target: ListedUser) {
        if (confirmId !== target.id || protectedReason(target) || !deletePassword) return;
        void run(async () => {
            setSuccess(null);
            setDeletingId(target.id);
            const payload = {currentPassword: deletePassword};
            setDeletePassword("");
            try {
                await apiFetch(`/api/users/${target.id}`, {method: "DELETE", body: JSON.stringify(payload)});
                setConfirmId(null);
                setSuccess("User deleted.");
                refresh();
            } finally {
                setDeletingId(null);
            }
        });
    }

    function createUser(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!currentPassword) return;
        void run(async () => {
            setSuccess(null);
            const roles = selectedRoles;
            const payload = {username: username.trim(), password, roles, currentPassword};
            setPassword("");
            setCurrentPassword("");
            if (!roles.every(role => canGrantRole(user?.roles, role))) {
                throw new Error("Only owners can grant Owner or Administrator.");
            }
            await apiFetch("/api/users", {method: "POST", body: JSON.stringify(payload)});
            setUsername("");
            setSelectedRoles([]);
            setSuccess("User created.");
            refresh();
        });
    }

    useEffect(() => {
        let active = true;
        void apiFetch<{users: ListedUser[]; roles: string[]; mfaRoles: string[]}>("/api/users").then(data => {
            if (!active) return;
            setUsers(data.users);
            setAvailableRoles(data.roles);
            setMfaRoles(data.mfaRoles);
        }).catch((error: unknown) => {
            if (active) setListError(errorMessage(error));
        }).finally(() => {
            if (active) setLoading(false);
        });
        return () => { active = false; };
    }, [revision]);

    function toggleRole(role: string, checked: boolean) {
        setSelectedRoles(current => checked ? [...current, role] : current.filter(selected => selected !== role));
    }

    function refresh() {
        setLoading(true);
        setListError(null);
        setRevision(value => value + 1);
    }

    return <section className="plate-panel settings-card" aria-labelledby="users-title">
        <h2 id="users-title">Users</h2>
        {listError && <div className="settings-feedback"><p role="alert">{listError}</p><button type="button" className="settings-button secondary" onClick={refresh}>Retry loading users</button></div>}
        {loading ? <p role="status">Loading users…</p> : !listError && <div className="settings-table-wrap">
            <table className="settings-table" aria-label="Users">
                <thead><tr><th scope="col">Username</th><th scope="col">Roles</th><th scope="col">MFA</th><th scope="col">Created</th><th scope="col">Actions</th></tr></thead>
                <tbody>{users.length === 0 && !listError && <tr><td colSpan={5}>No users found.</td></tr>}{users.map(target => <tr key={target.id}>
                    <th scope="row">{target.username}</th>
                    <td>{target.roles.map(role => <span className="status-pill" key={role} title={role}>{roleLabel(role)}</span>)}</td>
                    <td>{target.otpEnabled ? "Enabled" : "Not enabled"}</td>
                    <td>{target.createdAt.slice(0, 10)}</td>
                    <td>{editingId === target.id ? <EditRoles target={target} availableRoles={availableRoles} mfaRoles={mfaRoles} actorRoles={user?.roles} pending={pending}
                        onSave={(roles, confirmPassword) => saveRoles(target, roles, confirmPassword)} onCancel={() => setEditingId(null)} />
                    : confirmId === target.id ? <div className="settings-danger">
                        <p id={`delete-user-${target.id}`}>Delete {target.username}? This also signs them out of all sessions.</p>
                        <div className="form-field"><label htmlFor={`delete-password-${target.id}`}>Your current password</label>
                            <input id={`delete-password-${target.id}`} name="currentPassword" type="password" autoComplete="current-password" required maxLength={256} value={deletePassword} disabled={pending} onChange={event => setDeletePassword(event.target.value)} /></div>
                        <div className="settings-actions">
                            <button type="button" className="settings-button settings-danger" aria-label={deletingId === target.id ? "Deleting…" : `Confirm delete ${target.username}`} aria-describedby={`delete-user-${target.id}`} disabled={pending || !deletePassword || !!protectedReason(target)} onClick={() => deleteUser(target)}>{deletingId === target.id ? "Deleting…" : "Confirm delete"}</button>
                            <button type="button" className="settings-button secondary" disabled={pending} onClick={() => { setConfirmId(null); setDeletePassword(""); }}>Cancel</button>
                        </div>
                    </div> : <>
                        <button type="button" className="settings-button secondary" aria-label={`Edit roles of ${target.username}`} aria-describedby={editReason(target) ? `locked-user-${target.id}` : undefined}
                            disabled={pending || !!editReason(target)} onClick={() => { setEditingId(target.id); setConfirmId(null); }}>Edit roles</button>
                        {editReason(target) && <p id={`locked-user-${target.id}`} hidden>{editReason(target)}</p>}
                        <button type="button" className="settings-button settings-danger" aria-label={`Delete ${target.username}`} aria-describedby={protectedReason(target) ? `protected-user-${target.id}` : undefined}
                            disabled={pending || !!protectedReason(target)} onClick={() => { setConfirmId(target.id); setEditingId(null); setDeletePassword(""); }}>Delete</button>
                        {protectedReason(target) && <p id={`protected-user-${target.id}`}>{protectedReason(target)}</p>}
                    </>}</td>
                </tr>)}</tbody>
            </table>
        </div>}
        <form className="settings-form" aria-labelledby="create-user-title" onSubmit={createUser} aria-busy={pending}>
            <h3 id="create-user-title">Create user</h3>
            <div className="form-field"><label htmlFor="users-username">Username</label>
                <input id="users-username" name="username" autoComplete="off" required maxLength={64} value={username} disabled={pending} onChange={event => setUsername(event.target.value)} /></div>
            <div className="form-field"><label htmlFor="users-password">Password</label>
                <input id="users-password" name="password" type="password" autoComplete="new-password" required minLength={10} maxLength={256} value={password} disabled={pending} onChange={event => setPassword(event.target.value)} aria-describedby="users-password-help" />
                <p id="users-password-help">Use 10–256 characters. The new user can change their password in Account.</p></div>
            <div className="form-field"><label htmlFor="users-current-password">Your current password</label>
                <input id="users-current-password" name="currentPassword" type="password" autoComplete="current-password" required maxLength={256} value={currentPassword} disabled={pending} onChange={event => setCurrentPassword(event.target.value)} /></div>
            <fieldset className="form-field role-picker" aria-describedby="users-roles-help" disabled={pending}>
                <legend>Roles</legend>
                <div className="role-options">{availableRoles.map(role => <label className="role-option" key={role}>
                    <input type="checkbox" name="roles" value={role} checked={selectedRoles.includes(role)} disabled={!canGrantRole(user?.roles, role)} onChange={event => toggleRole(role, event.target.checked)} />
                    <span>{roleLabel(role)}</span>
                </label>)}</div>
                <p id="users-roles-help">Leave all unchecked for no roles. Only owners can grant Owner or Administrator.{requiresMfa(selectedRoles, mfaRoles) && " These roles require two-factor authentication, set up at the first sign-in."}</p>
            </fieldset>
            <div className="settings-actions"><button type="submit" className="settings-button" disabled={pending}>{pending && deletingId === null ? "Creating user…" : "Create user"}</button></div>
        </form>
        {error && <p className="settings-feedback" role="alert">{error}</p>}
        {success && <p className="settings-feedback success" role="status">{success}</p>}
    </section>;
}

/** The inline role editor of one user row: the complete new role list plus the actor's password. */
function EditRoles({target, availableRoles, mfaRoles, actorRoles, pending, onSave, onCancel}: {
    target: ListedUser;
    availableRoles: string[];
    mfaRoles: string[];
    actorRoles: string[] | undefined;
    pending: boolean;
    onSave: (roles: string[], currentPassword: string) => void;
    onCancel: () => void;
}) {
    const [roles, setRoles] = useState(target.roles);
    const [currentPassword, setCurrentPassword] = useState("");
    const promotesToMfa = requiresMfa(roles, mfaRoles) && !target.otpEnabled;

    function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (currentPassword) onSave(roles, currentPassword);
    }

    return <form className="settings-form" aria-label={`Roles of ${target.username}`} onSubmit={submit}>
        <fieldset className="form-field role-picker" disabled={pending}>
            <legend>Roles of {target.username}</legend>
            <div className="role-options">{availableRoles.map(role => <label className="role-option" key={role}>
                <input type="checkbox" checked={roles.includes(role)} disabled={!canGrantRole(actorRoles, role)}
                    onChange={event => setRoles(current => event.target.checked ? [...current, role] : current.filter(selected => selected !== role))} />
                <span>{roleLabel(role)}</span>
            </label>)}</div>
            {promotesToMfa && <p>{target.username} sets up two-factor authentication at the next sign-in and is signed out until then.</p>}
        </fieldset>
        <div className="form-field"><label htmlFor={`roles-password-${target.id}`}>Your current password</label>
            <input id={`roles-password-${target.id}`} type="password" autoComplete="current-password" required maxLength={256} value={currentPassword} disabled={pending} onChange={event => setCurrentPassword(event.target.value)} /></div>
        <div className="settings-actions">
            <button type="submit" className="settings-button" disabled={pending || !currentPassword}>Save roles</button>
            <button type="button" className="settings-button secondary" disabled={pending} onClick={onCancel}>Cancel</button>
        </div>
    </form>;
}
