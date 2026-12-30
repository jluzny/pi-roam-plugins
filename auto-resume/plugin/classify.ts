// Pure: whether a failed run's text is a usage limit or an overload, and the reset time it states.

import { type EpochMs, epochOf } from "@earendil-works/pi-roam/v1";

/** A stated reset further ahead than this is not believed: a monthly one can't exceed 31 days. */
export const RESET_AHEAD_MS = 32 * 24 * 60 * 60 * 1000;

/** What a failed run's text says: a limit to wait out, an overload to retry, a server or connection trouble to retry
 * on fixed intervals, or nothing to resume for. */
export type Verdict = "limit" | "overload" | "trouble" | "never";

/** Which kind of trouble a failed run's text describes. */
export type TroubleCause = "connection" | "server";

/** The classification: the verdict and, for a limit whose text states one, its reset time. */
export type Classification = { readonly verdict: Verdict; readonly resetAt?: EpochMs };

/** Texts that are a subscription limit before anything else: Go's own text also mentions a balance. */
const LIMITS_FIRST = [
	"gousagelimiterror",
	"freeusagelimiterror",
	"usage_limit_reached",
	"subscription_sharing_usage_limit_exceeded",
	"chatgpt usage limit",
];

/** Texts the old classifier never resumed: checked first, so limits and overloads keep their old results. */
const NEVER_FIRST = [
	"context window",
	"context length",
	"invalid api key",
	"invalid_api_key",
	"authentication",
	"unauthorized",
	"unauthorised",
	"invalid token",
	"(401)",
	"status 401",
	"insufficient_quota",
	"insufficient credits",
	"model not found",
	"model unavailable",
	"insufficient_credits",
	"requires available credits",
	"balance is too low",
	"extra usage",
	"extra_usage",
	"spend limit",
	"enforced_spend_limit_reached",
	"subscription_sharing_workplace_individual_usage_limit_exceeded",
];

/** New never texts: checked after limits and overloads, so a real limit that mentions one still pauses. */
const NEVER_NEW = [
	"context too long",
	"context_length_exceeded",
	"maximum context",
	"prompt is too long",
	"input is too long",
	"too many tokens",
	"content policy",
	"content_policy",
	"content filter",
	"content_filter",
	"content filtering",
	"policy violation",
	"violates our usage polic",
	"safety system",
	"safety block",
	"blocked by safety",
	"moderation",
	"invalid request",
	"invalid_request",
	"bad request",
	"certificate",
	"self signed",
	"self-signed",
	"self_signed",
	"cert_",
	"err_tls",
	"tls_cert",
	"unable to verify",
	"unable_to_verify",
	"issuer_cert",
	"depth_zero",
	"ssl routines",
	"sslv3",
	"cancelled",
	"canceled",
	"aborted by",
	"request was aborted",
	"request aborted",
	"this operation was aborted",
	"abort was called",
	"user aborted",
];

/** Standalone HTTP statuses that are a server error worth retrying. 529 is an overload (checked before). */
const SERVER_STATUSES = [500, 502, 503, 504, 520, 524] as const;

/** Standalone HTTP statuses that mean a client problem: never retried (401/402/403 keep the old status check). */
const NEVER_STATUSES = [400, 404, 413, 422] as const;

/** Texts that describe a server-side error. */
const SERVER_TEXT = [
	"server_error",
	"server error",
	"internal server error",
	"internal error",
	"bad gateway",
	"service unavailable",
	"gateway timeout",
	"upstream request failed",
	"temporarily unavailable",
];

/** Texts that describe a dropped or failed connection, including every provider stream's end text in pi-ai. */
const CONNECTION_TEXT = [
	"econnreset",
	"etimedout",
	"eai_again",
	"enotfound",
	"econnrefused",
	"econnaborted",
	"enetunreach",
	"ehostunreach",
	"epipe",
	"getaddrinfo",
	"socket hang up",
	"fetch failed",
	"premature close",
	"the link closed",
	"nghttp2_internal_error",
	"err_http2_stream_error",
	"stream closed with error code",
	"stream closed before response.completed",
	"stream disconnected before completion",
	"ended without a stop reason",
	"stream ended before message_stop",
	"stream ended before a terminal response event",
	"stream ended before interaction.completed",
	"stream ended without a finish reason",
	"stream ended without finish_reason",
	"stream ended without a terminal event",
	"ended without a finish reason",
	"websocket closed",
	"websocket error",
	"websocket idle timeout",
	"connection error",
	"response has no body",
	"response with no body",
	"no response body",
	"connection reset",
	"connection refused",
	"connection closed",
	"connection lost",
	"connection aborted",
	"network error",
	"network_error",
	"other side closed",
	"upstream connect",
	"reset before headers",
	"timed out",
	"due to timeout",
	"request timeout",
	"connection timeout",
	"timeout exceeded",
	"timeout error",
	"timeout waiting",
	"read timeout",
	"write timeout",
	"socket timeout",
	"header timeout",
	"connect timeout",
];

/** Texts that mean the request was throttled or a quota is spent. */
const LIMITS = [/usage limit/i, /rate[ _-]limit/i, /too many requests/i, /quota (?:exceeded|exhausted)/i];

/** The old status pattern for 401, 402, 403, 429 and 529, kept exactly as 923b818 had it. */
function oldStatus(text: string, code: number): boolean {
	return new RegExp(`(?<![a-z0-9_,])${code}(?![a-z0-9_])`, "i").test(text);
}

/** A new status code as a standalone number: not inside a word, identifier, decimal or grouped number. */
function standaloneStatus(text: string, code: number): boolean {
	return new RegExp(`(?<![a-z0-9_.,-])${code}(?![a-z0-9_]|,\\d|\\.\\d)`, "i").test(text);
}

/** A server status with a status context (start, HTTP/status/error label or JSON status field), not a count. */
function serverStatus(text: string, code: number): boolean {
	const prefix =
		'(?:^\\s*|["\'([{\\]]\\s*|\\b(?:http(?:\\s+status)?|status(?:\\s+code)?|error(?:\\s+code)?|code|response|returned|received)\\b\\s*[:=]?\\s*|"?status"?\\s*:\\s*|"?code"?\\s*:\\s*)';
	return new RegExp(`${prefix}${code}(?![a-z0-9_]|,\\d|\\.\\d)`, "i").test(text);
}

/** Whether `text` carries `api_error` as a word of its own. */
function apiError(text: string): boolean {
	return /(?<![a-z0-9_])api_error(?![a-z0-9_])/i.test(text);
}

/** Whether `text` describes a server-side server error. */
function serverTrouble(text: string): boolean {
	return SERVER_STATUSES.some((code) => serverStatus(text, code)) || apiError(text) || hasAny(text, SERVER_TEXT);
}

/** Whether `text` describes a dropped connection or failed request transport. */
function connectionTrouble(text: string): boolean {
	const trimmed = text.trim();
	if (/^terminated(?::|$)/i.test(trimmed) || /:\s*terminated$/i.test(trimmed)) return true;
	if (/^(?:request\s+|connection\s+|operation\s+)?timeout$/i.test(trimmed)) return true;
	return hasAny(text, CONNECTION_TEXT);
}

/** Which kind of trouble `text` describes (a server error if it has one, else a connection failure). */
export function troubleCause(text: string): TroubleCause {
	return serverTrouble(text) ? "server" : "connection";
}

/** A billing problem, not a mere link or path to a billing page in another error's text. */
function billingProblem(text: string): boolean {
	const withoutLinks = text
		.replace(/\[[^\]]*\]\([^)]*\)/g, " ")
		.replace(/https?:\/\/[^\s)\]>"']+/gi, " ")
		.replace(/\/[^\s)\]>"']*billing[^\s)\]>"']*/gi, " ");
	return /(?<![a-z0-9_])billing(?![a-z0-9_])/i.test(withoutLinks);
}

/** Whether `text` has one of `phrases`. */
function hasAny(text: string, phrases: readonly string[]): boolean {
	const lower = text.toLowerCase();
	return phrases.some((phrase) => lower.includes(phrase));
}

/**
 * The time `text` states for a reset, as epoch milliseconds, if it is after `now` and no more than 32 days ahead.
 * Reads `resets_at` (ISO or epoch), `resets_in_seconds`, a rounded duration ("resets in 18d 12h", "Try again in
 * ~145 min") and an ISO time after "resets at" or "resets on".
 */
export function statedReset(text: string, now: EpochMs): EpochMs | undefined {
	const candidates: EpochMs[] = [];
	const at = /"?resets_at"?\s*:\s*(?:"([^"]+)"|(\d+))/i.exec(text);
	if (at !== null) {
		const value = at[1] !== undefined ? parseIso(at[1]) : parseEpoch(at[2]!);
		if (value !== undefined) candidates.push(value);
	}
	const seconds = /"?resets_in_seconds"?\s*:\s*(\d+)/i.exec(text);
	if (seconds !== null) {
		const count = Number(seconds[1]);
		if (Number.isSafeInteger(count) && count > 0) candidates.push(epochOf(now + count * 1000));
	}
	for (const match of text.matchAll(
		/(?:resets?\s+in|try\s+again\s+in)\s*~?\s*((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b[\s,]*)+)/gi,
	)) {
		const duration = parseDuration(match[1]!);
		if (duration !== undefined) candidates.push(epochOf(now + duration));
	}
	for (const match of text.matchAll(/resets?\s+(?:at|on)\s+(\S+)/gi)) {
		const value = parseIso(match[1]!.replace(/[.,;)]+$/, ""));
		if (value !== undefined) candidates.push(value);
	}
	return candidates.find((value) => value > now && value <= now + RESET_AHEAD_MS);
}

/** A timestamp as epoch milliseconds: a number in seconds or milliseconds, or an ISO 8601 time with a timezone. */
export function parseTimeValue(value: unknown): EpochMs | undefined {
	if (typeof value === "number") {
		return Number.isFinite(value) && value > 0 ? epochOf(value > 1e11 ? value : value * 1000) : undefined;
	}
	if (typeof value === "string") return parseIso(value);
	return undefined;
}

/** A duration as a rounded-to-later value: one of its smallest unit is added. */
function parseDuration(text: string): number | undefined {
	let total = 0;
	let smallest = Number.POSITIVE_INFINITY;
	for (const match of text.matchAll(/(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/gi)) {
		const unit = match[2]!.toLowerCase();
		const scale = unit.startsWith("d")
			? 86_400_000
			: unit.startsWith("h")
				? 3_600_000
				: unit.startsWith("m")
					? 60_000
					: 1_000;
		total += Number(match[1]) * scale;
		smallest = Math.min(smallest, scale);
	}
	return Number.isFinite(smallest) ? total + smallest : undefined;
}

/** An epoch in seconds or milliseconds. */
function parseEpoch(text: string): EpochMs | undefined {
	return parseTimeValue(Number(text));
}

/** An ISO 8601 time with a timezone, strictly checked (no rolled-over dates). */
function parseIso(text: string): EpochMs | undefined {
	const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/i.exec(text);
	if (match === null) return undefined;
	const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [
		number,
		number,
		number,
		number,
		number,
		number,
	];
	const fraction = match[7] ?? "";
	const zone = match[8]!.toUpperCase();
	if (month < 1 || month > 12 || day < 1 || hour > 23 || minute > 59 || second > 59) return undefined;
	const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
	const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
	if (day > days) return undefined;
	let offset = 0;
	if (zone !== "Z") {
		const sign = zone[0] === "+" ? 1 : -1;
		const [hours, minutes] = zone.slice(1).split(":").map(Number) as [number, number];
		if (hours > 23 || minutes > 59) return undefined;
		offset = sign * (hours * 60 + minutes) * 60_000;
	}
	const millis = fraction === "" ? 0 : Number(fraction.slice(0, 3).padEnd(3, "0"));
	const utc = Date.UTC(year, month - 1, day, hour, minute, second, millis);
	return epochOf(utc - offset);
}

/**
 * Classifies the error `text` of a failed run of provider `provider` (its pi-ai provider type: "radius",
 * "opencode-go", "anthropic", "openai-codex", "openai", "compatible", ...), at `now`.
 */
export function classify(text: string, provider: string, now: EpochMs): Classification {
	const resetAt = statedReset(text, now);
	const limit = (): Classification => (resetAt === undefined ? { verdict: "limit" } : { verdict: "limit", resetAt });
	if (hasAny(text, LIMITS_FIRST)) return limit();
	if (provider === "radius" && resetAt !== undefined) return { verdict: "limit", resetAt };
	if (
		hasAny(text, NEVER_FIRST) ||
		billingProblem(text) ||
		oldStatus(text, 401) ||
		oldStatus(text, 402) ||
		oldStatus(text, 403)
	)
		return { verdict: "never" };
	if (text.toLowerCase().includes("at capacity") || text.toLowerCase().includes("overloaded") || oldStatus(text, 529))
		return { verdict: "overload" };
	if (LIMITS.some((pattern) => pattern.test(text)) || oldStatus(text, 429)) return limit();
	if (hasAny(text, NEVER_NEW) || NEVER_STATUSES.some((code) => standaloneStatus(text, code)))
		return { verdict: "never" };
	if (serverTrouble(text) || connectionTrouble(text)) return { verdict: "trouble" };
	return { verdict: "never" };
}
