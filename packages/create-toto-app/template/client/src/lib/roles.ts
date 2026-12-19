import {Role} from "toto-stack/shared";

/** Display names for role keys. Add a label for each role your app defines in createServer({roles}). */
const ROLE_LABELS: Record<string, string> = {
    [Role.OWNER]: "Owner",
    [Role.ADMIN]: "Administrator",
};

/** The display name of a role key; unlabelled keys are humanized ("custom-role" -> "Custom role"). */
export function roleLabel(role: string): string {
    const words = role.replace(/[-_.:]+/g, " ").trim();
    return ROLE_LABELS[role] ?? (words.charAt(0).toUpperCase() + words.slice(1));
}

/** Display names of a user's roles, or `none` when the user has no role. */
export function roleLabels(roles: readonly string[], none: string): string {
    return roles.length > 0 ? roles.map(roleLabel).join(", ") : none;
}
