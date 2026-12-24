import {lookup as lookupCallback} from "node:dns";
import {lookup} from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import {BlockList, isIP, type LookupFunction} from "node:net";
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
 * Loopback, private, shared (CGNAT), link-local, multicast and reserved ranges,
 * plus the IPv6 forms that embed an IPv4 address (IPv4-compatible ::/96, NAT64,
 * 6to4 and Teredo). IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) are checked
 * against the IPv4 ranges by BlockList itself; a ::ffff:0:0/96 rule would
 * match every IPv4 address.
 */
const NON_PUBLIC = new BlockList();
for (const [network, prefix] of [
    ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
    ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as const) {
    NON_PUBLIC.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
    ["::", 96], ["64:ff9b::", 96], ["2001::", 32], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8],
] as const) {
    NON_PUBLIC.addSubnet(network, prefix, "ipv6");
}

function isNonPublic(address: string): boolean {
    return NON_PUBLIC.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
}

const notPublic = (label: string, host: string) => new Error(`${label}: ${host} is not a public address, and personal channels can't reach the local network`);

/**
 * Rejects when the URL's host is or resolves to a non-public address. A
 * check before saving and sending; the request itself (postJson with
 * publicOnly) checks again at connect time, on the address it connects to.
 */
export async function assertPublicHost(url: URL, label: string): Promise<void> {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = isIP(host) ? [host] : (await lookup(host, {all: true, verbatim: true}).catch(() => [])).map(entry => entry.address);
    if (addresses.length === 0) {
        throw new Error(`${label}: ${host} could not be resolved`);
    }

    if (addresses.some(isNonPublic)) {
        throw notPublic(label, host);
    }
}

/**
 * dns.lookup for the connection itself that refuses non-public answers. The
 * socket connects to exactly the addresses checked here, so a DNS answer that
 * changes after assertPublicHost (rebinding) can't reach the local network.
 */
export const publicLookup: LookupFunction = (hostname, options, callback) => {
    lookupCallback(hostname, {family: options.family, hints: options.hints, all: true}, (err, addresses) => {
        if (err) return callback(err, []);
        if (addresses.length === 0 || addresses.some(({address}) => isNonPublic(address))) {
            return callback(Object.assign(new Error(`${hostname} is not a public address`), {code: "ENOTPUBLIC"}), []);
        }
        if (options.all) return callback(null, addresses);
        callback(null, addresses[0].address, addresses[0].family);
    });
};

type Reply = {status: number; text(): Promise<string>; body?: ReadableStream | null};

/** A POST over node:http(s) whose connection goes through publicLookup (fetch can't take a lookup without undici). */
function postPublic(url: URL, body: string, headers: Record<string, string>, timeoutMs: number): Promise<Reply> {
    return new Promise((resolve, reject) => {
        const request = (url.protocol === "https:" ? https : http).request(url, {
            method: "POST",
            headers: {...headers, "Content-Length": String(Buffer.byteLength(body))},
            lookup: publicLookup,
            signal: AbortSignal.timeout(timeoutMs),
        }, response => {
            let text = "";
            response.setEncoding("utf8");
            response.on("data", (chunk: string) => {
                // Only an error excerpt is ever read.
                if (text.length <= MAX_ERROR_BODY_LENGTH) text += chunk;
            });
            response.on("error", () => undefined);
            response.on("close", () => resolve({status: response.statusCode ?? 0, text: async () => text}));
        });
        request.on("error", reject);
        request.end(body);
    });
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

    const json = JSON.stringify(body);
    const allHeaders = {"Content-Type": "application/json", ...headers};
    let response: Reply;
    try {
        // Redirects aren't followed: node:http never does, and fetch fails on them.
        response = publicOnly
            ? await postPublic(url, json, allHeaders, timeoutMs)
            : await fetch(url, {method: "POST", headers: allHeaders, body: json, signal: AbortSignal.timeout(timeoutMs), redirect: "error"});
    } catch (err) {
        if (isTimeout(err)) {
            throw new Error(`${label} timed out after ${timeoutMs} ms`, {cause: err});
        }
        if ((err as {code?: unknown}).code === "ENOTPUBLIC") {
            throw notPublic(label, url.hostname);
        }
        throw new Error(`${label} request failed: ${describe(err)}`, {cause: err});
    }

    if (response.status < 200 || response.status > 299) {
        const text = await response.text().catch(() => "");
        const excerpt = text.length > MAX_ERROR_BODY_LENGTH ? `${text.slice(0, MAX_ERROR_BODY_LENGTH)}...` : text;
        throw new Error(`${label} responded with status ${response.status}${excerpt ? `: ${excerpt}` : ""}`);
    }

    // Release the connection.
    await response.body?.cancel().catch(() => undefined);
}

function isTimeout(err: unknown): boolean {
    const {name, cause} = (err ?? {}) as {name?: unknown; cause?: {name?: unknown}};
    return name === "TimeoutError" || cause?.name === "TimeoutError";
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
