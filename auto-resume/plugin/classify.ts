// Pure: whether a failed run's text is a usage limit or an overload, and the reset time it states.

import { type EpochMs, epochOf } from "@earendil-works/pi-roam/v1";

/** A stated reset further ahead than this is not believed: a monthly one can't exceed 31 days. */
export const RESET_AHEAD_MS = 32 * 24 * 60 * 60 * 1000;

/** What a failed run's text says: a limit to wait out, an overload to retry, or nothing to resume for. */
export type Verdict = "limit" | "overload" | "never";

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

/** Texts that are never resumed: authentication, context, and billing or credit problems. */
const NEVER = [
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

/** Texts that mean the request was throttled or a quota is spent. */
const LIMITS = [/usage limit/i, /rate[ _-]limit/i, /too many requests/i, /quota (?:exceeded|exhausted)/i];

/** A status code as a number of its own: not inside a word, identifier or comma-grouped number. */
function status(text: string, code: number): boolean {
	return new RegExp(`(?<![a-z0-9_,])${code}(?![a-z0-9_])`, "i").test(text);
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
	if (hasAny(text, NEVER) || billingProblem(text) || status(text, 401) || status(text, 402) || status(text, 403))
		return { verdict: "never" };
	if (text.toLowerCase().includes("at capacity") || text.toLowerCase().includes("overloaded") || status(text, 529))
		return { verdict: "overload" };
	if (LIMITS.some((pattern) => pattern.test(text)) || status(text, 429)) return limit();
	return { verdict: "never" };
}
