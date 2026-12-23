import {lookup} from "node:dns/promises";
import {BlockList, isIP} from "node:net";
import type {NotificationHandlerOptions} from "@server/libs/notifications/types";

export const DEFAULT_NOTIFICATION_TIMEOUT_MS = 5_000;
const MAX_ERROR_BODY_LENGTH = 300;

/** Validates a handler URL at construction time (http/https only). */
export function requireHttpUrl(value: unknown, label: string): URL {
    let url: URL;
    try {
        url = new URL(String(value));
    } catch {
        throw new TypeError(`${label} must be a valid http(s) URL.`);
    }

    if (url.protocol !== "https:" && url.protocol !== "http:") {
        throw new TypeError(`${label} must use http or https (got "${url.protocol}").`);
    }

    return url;
}

export type HttpOptions = {readonly timeoutMs: number; readonly publicOnly: boolean};

export function resolveHttpOptions(options: NotificationHandlerOptions | undefined, label: string): HttpOptions {
    const timeoutMs = options?.timeoutMs ?? DEFAULT_NOTIFICATION_TIMEOUT_MS;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new TypeError(`${label}: timeoutMs must be a positive number (got ${String(timeoutMs)}).`);
    }

    return {timeoutMs, publicOnly: options?.publicOnly ?? false};
}

/**
 * Loopback, private, shared (CGNAT), link-local, multicast and reserved ranges.
 * IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) are checked against the IPv4
 * ranges by BlockList itself; a ::ffff:0:0/96 rule would match every IPv4 address.
 */
const NON_PUBLIC = new BlockList();
for (const [network, prefix] of [
    ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
    ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as const) {
    NON_PUBLIC.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
    ["::", 127], ["64:ff9b::", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) {
    NON_PUBLIC.addSubnet(network, prefix, "ipv6");
}

/**
 * Rejects when the URL's host is or resolves to a non-public address.
 * shortcut: the address is checked before fetch resolves it again, so a DNS
 * answer that changes in between (rebinding) slips through; pin the checked
 * address in a custom dispatcher if personal channels must be airtight.
 */
export async function assertPublicHost(url: URL, label: string): Promise<void> {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = isIP(host) ? [host] : (await lookup(host, {all: true, verbatim: true}).catch(() => [])).map(entry => entry.address);
    if (addresses.length === 0) {
        throw new Error(`${label}: ${host} could not be resolved`);
    }

    if (addresses.some(address => NON_PUBLIC.check(address, isIP(address) === 6 ? "ipv6" : "ipv4"))) {
        throw new Error(`${label}: ${host} is not a public address, and personal channels can't reach the local network`);
    }
}

/**
 * POSTs JSON and rejects on network errors, timeouts and non-2xx statuses.
 * The error message may contain (a truncated) remote response body: log it,
 * never return it to clients. `label` must not contain secrets (the URL of
 * some services embeds a token, so it is never part of the message).
 */
export async function postJson(url: URL, body: unknown, {timeoutMs, publicOnly}: HttpOptions, label: string, headers: Record<string, string> = {}): Promise<void> {
    if (publicOnly) {
        await assertPublicHost(url, label);
    }

    let response: Response;
    try {
        response = await fetch(url, {
            method: "POST",
            headers: {"Content-Type": "application/json", ...headers},
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(timeoutMs),
            redirect: "error",
        });
    } catch (err) {
        if (err instanceof DOMException && err.name === "TimeoutError") {
            throw new Error(`${label} timed out after ${timeoutMs} ms`, {cause: err});
        }
        throw new Error(`${label} request failed: ${describe(err)}`, {cause: err});
    }

    if (!response.ok) {
        const text = await response.text().catch(() => "");
        const excerpt = text.length > MAX_ERROR_BODY_LENGTH ? `${text.slice(0, MAX_ERROR_BODY_LENGTH)}...` : text;
        throw new Error(`${label} responded with status ${response.status}${excerpt ? `: ${excerpt}` : ""}`);
    }

    // Release the connection.
    await response.body?.cancel().catch(() => undefined);
}

function describe(err: unknown): string {
    if (!(err instanceof Error)) return String(err);
    const cause = err.cause instanceof Error ? ` (${err.cause.message})` : "";
    return `${err.message}${cause}`;
}

/** Renders a metadata value as text. */
export function formatValue(value: unknown): string {
    if (typeof value === "string") return value;
    if (value instanceof Date) return value.toISOString();
    if (value === null || typeof value !== "object") return String(value);
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}

/** Metadata entries to display (without the `color` styling key). */
export function metadataEntries(metadata: Record<string, unknown> | undefined): Array<[string, string]> {
    return Object.entries(metadata ?? {})
        .filter(([key]) => key !== "color")
        .map(([key, value]) => [key, formatValue(value)]);
}

/** The message followed by one "key: value" line per metadata entry, for plain-text services. */
export function plainMessage(payload: {message: string; metadata?: Record<string, unknown>}): string {
    const entries = metadataEntries(payload.metadata);
    return entries.length > 0 ? `${payload.message}\n\n${entries.map(([key, value]) => `${key}: ${value}`).join("\n")}` : payload.message;
}

/** Accent colour from `metadata.color` ("#rrggbb"), else the default. */
export function accentColor(metadata: Record<string, unknown> | undefined): string {
    const color = metadata?.color;
    return typeof color === "string" && /^#?[0-9a-f]{6}$/i.test(color)
        ? `#${color.replace(/^#/, "").toLowerCase()}`
        : "#72a8ca";
}

export function truncate(text: string, max: number): string {
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
