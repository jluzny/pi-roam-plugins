// The three usage readers: Claude's sign-in, OpenCode Go and OpenAI Codex, ported from MIT-licensed adapters
// (see LICENSE-THIRD-PARTY). The fetch and clock are passed in.

import { awaitWithContext, type Context, type EpochMs, epochOf, PluginError } from "@earendil-works/pi-roam/v1";
import { builtInKindOf, type ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { parseTimeValue, RESET_AHEAD_MS } from "./classify.ts";
import type { UsageProblem } from "./contract.ts";
import type { Reading } from "./rules.ts";

/** A fetch, as the server's or a test's. */
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** The user agent every request names: this plugin, not a browser or an app. */
export const USER_AGENT = "pi-roam-auto-resume/0.1";

/** The read budget of the ported readers. */
const TIMEOUT_MS = 15_000;
const BODY_MAX = 65_536;

const URLS = {
	claude: "https://api.anthropic.com/api/oauth/usage",
	codex: "https://chatgpt.com/backend-api/wham/usage",
	opencodeGo: "https://opencode.ai/zen/go/v1/usage",
} as const;

/** Which limit window a provider's answer holds: only a 5-hour one can hold work for the reserve. */
export type UsageSpan = "fiveHour";

/** A window as the readers see it: Claude's scoped limits and legacy model-family fields included. */
export type UsageWindow = {
	readonly percent?: unknown;
	readonly blocked?: boolean;
	readonly reset?: unknown;
	readonly scope?: unknown;
	readonly family?: string;
	/** The window's name as people read it ("5-hour limit", "weekly", "rolling"). */
	readonly label?: string;
	/** The window's span, for the reserve: the 5-hour window only; labels are for people. */
	readonly span?: UsageSpan;
};

/** What a provider's endpoint answered before any one model is considered. */
export type UsageSnapshot =
	| { readonly kind: "unknown" }
	| { readonly kind: "windows"; readonly windows: readonly UsageWindow[] };

/** A provider's cached answer, or no endpoint at all. */
export type ProviderUsage = UsageSnapshot | { readonly kind: "none" };

/** A usage reading and, when it failed, why; the reason never holds a body, a token or an account id. */
export type UsageRead = { readonly usage: ProviderUsage; readonly problem?: UsageProblem };

/** One model provider thing as the live reader needs it. */
export type LiveProviderRef = {
	readonly info: {
		readonly value: { readonly status: string; readonly method: string };
	};
	readonly authorize?: (
		args: Record<string, never>,
		context: Context,
	) => Promise<{ readonly auth: { readonly apiKey?: string; readonly baseUrl?: string } }>;
	release(): void;
};

/** How the live reader finds and holds a model provider. */
export type LiveLookup = {
	kindOf(provider: ProviderId): Promise<string | null>;
	hold(provider: ProviderId): Promise<LiveProviderRef>;
};

/** A snapshot reader's answer: its windows, or why no usable answer came. */
type SnapshotReport =
	| { readonly kind: "windows"; readonly windows: readonly UsageWindow[] }
	| { readonly kind: "failed"; readonly problem: UsageProblem };

/** A JSON answer: its object, or why the GET did not give one. */
type JsonAnswer =
	| { readonly kind: "data"; readonly data: Record<string, unknown> }
	| { readonly kind: "failed"; readonly problem: UsageProblem };

/** A window's percent when it is usable: a finite number of at least 0. */
function usablePercent(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * The names of an answer's top-level fields, letters, digits and underscore only, at most 12 names of 40 characters;
 * never a value.
 */
export function answerFields(data: Record<string, unknown>): string[] {
	const seen = new Set<string>();
	const names: string[] = [];
	for (const key of Object.keys(data)) {
		const clean = key.replace(/[^A-Za-z0-9_]/g, "").slice(0, 40);
		if (clean === "" || seen.has(clean)) continue;
		seen.add(clean);
		names.push(clean);
		if (names.length >= 12) break;
	}
	return names;
}

/**
 * The answer of one set of windows at `now`: spent windows at 100% or more or marked rate-limited; a window whose
 * reset has passed counts as open. A window without a usable percent never makes the answer open: while nothing is
 * spent, any such window makes it unknown. A window marked blocked counts as spent and never as open. Several spent
 * windows take the latest reset; one spent window without a usable reset makes the answer closed with no reset. No
 * usable or blocked window is unknown, never open.
 */
export function windowsReading(windows: readonly UsageWindow[], now: EpochMs): Reading {
	if (windows.length === 0) return { kind: "unknown" };
	let blocked = false;
	let missing = false;
	let unusable = false;
	let latest: EpochMs | undefined;
	let counted = 0;
	for (const window of windows) {
		if (typeof window !== "object" || window === null) continue;
		const percent = usablePercent(window.percent);
		const marked = window.blocked === true;
		const reset = parseTimeValue(window.reset);
		if (percent === undefined) {
			if (!marked) {
				unusable = true;
				continue;
			}
			// An unusable window marked blocked counts as spent, never as open.
			counted++;
			blocked = true;
			if (reset === undefined || reset <= now || reset > now + RESET_AHEAD_MS) missing = true;
			else latest = latest === undefined ? reset : epochOf(Math.max(latest, reset));
			continue;
		}
		counted++;
		if (!marked && percent < 100) continue;
		// Its reset has passed: the window counts as open.
		if (reset !== undefined && reset <= now) continue;
		blocked = true;
		if (reset === undefined || reset > now + RESET_AHEAD_MS) missing = true;
		else latest = latest === undefined ? reset : epochOf(Math.max(latest, reset));
	}
	if (counted === 0) return { kind: "unknown" };
	if (!blocked) return unusable ? { kind: "unknown" } : { kind: "open" };
	return missing || latest === undefined ? { kind: "closed" } : { kind: "closed", resetAt: latest };
}

/** One GET of JSON, with a 15 s timeout, no redirects, and a 64 KB body limit. */
async function getJson(
	url: string,
	headers: Readonly<Record<string, string>>,
	fetch: FetchLike,
	signal?: AbortSignal,
): Promise<JsonAnswer> {
	const timeout = AbortSignal.timeout(TIMEOUT_MS);
	const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
	let response: Response;
	try {
		response = await fetch(url, {
			method: "GET",
			headers: { accept: "application/json", "user-agent": USER_AGENT, ...headers },
			redirect: "error",
			signal: combined,
		});
	} catch (error) {
		if (timeout.aborted || isTimeoutError(error)) return { kind: "failed", problem: { kind: "timedOut" } };
		if (signal?.aborted === true) throw error;
		return { kind: "failed", problem: { kind: "refused" } };
	}
	if (response.status !== 200) {
		void response.body?.cancel().catch(() => {});
		return { kind: "failed", problem: { kind: "refused", status: response.status } };
	}
	const body = response.body;
	if (body === null) return { kind: "failed", problem: { kind: "notJson" } };
	const reader = body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > BODY_MAX) {
				await reader.cancel();
				return { kind: "failed", problem: { kind: "tooLarge" } };
			}
			chunks.push(value);
		}
	} catch (error) {
		if (timeout.aborted || isTimeoutError(error)) return { kind: "failed", problem: { kind: "timedOut" } };
		if (signal?.aborted === true) throw error;
		return { kind: "failed", problem: { kind: "notJson" } };
	} finally {
		try {
			reader.releaseLock();
		} catch {
			// Already released by cancel.
		}
	}
	try {
		const data: unknown = JSON.parse(new TextDecoder().decode(join(chunks, size)));
		if (typeof data !== "object" || data === null || Array.isArray(data)) {
			return { kind: "failed", problem: { kind: "notJson" } };
		}
		return { kind: "data", data: data as Record<string, unknown> };
	} catch {
		return { kind: "failed", problem: { kind: "notJson" } };
	}
}

/** Whether a failure is the timeout's, wherever it came from. */
export function isTimeoutError(error: unknown): boolean {
	return (
		(typeof error === "object" &&
			error !== null &&
			"name" in error &&
			(error as { readonly name?: unknown }).name === "TimeoutError") ||
		false
	);
}

function join(chunks: readonly Uint8Array[], size: number): Uint8Array<ArrayBuffer> {
	const all = new Uint8Array(new ArrayBuffer(size));
	let at = 0;
	for (const chunk of chunks) {
		all.set(chunk, at);
		at += chunk.byteLength;
	}
	return all;
}

/** `value` lower-cased with runs of other characters made one dash, trimmed. */
function normalize(value: string): string {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

/** The model name of a Claude scoped window's scope, if it names one. */
function scopeModelName(scope: unknown): string | undefined {
	const name =
		typeof scope === "object" && scope !== null
			? (scope as { model?: { display_name?: unknown } }).model?.display_name
			: undefined;
	return typeof name === "string" && name.trim() !== "" ? name : undefined;
}

/** Whether Claude's scoped window applies to `model`: `undefined` when its scope names no model. */
function scopeApplies(scope: unknown, model: string): boolean | undefined {
	const name = scopeModelName(scope);
	if (name === undefined) return undefined;
	const target = normalize(name);
	return target !== "" && normalize(model).includes(target);
}

/** A cached provider snapshot evaluated for one model at `now`. */
export function evaluateUsage(usage: ProviderUsage, model: string, now: EpochMs): Reading {
	if (usage.kind === "none") return { kind: "none" };
	if (usage.kind === "unknown") return { kind: "unknown" };
	const windows: UsageWindow[] = [];
	for (const window of usage.windows) {
		if (window.family !== undefined && !model.toLowerCase().includes(window.family)) continue;
		if (window.scope !== undefined && window.scope !== null) {
			const applies = scopeApplies(window.scope, model);
			if (applies === false) continue;
			if (applies === undefined) {
				if (typeof window.percent === "number" && window.percent >= 100) return { kind: "unknown" };
				continue;
			}
		}
		windows.push(window);
	}
	return windowsReading(windows, now);
}

/**
 * Whether a window of a provider snapshot had its reset after `at` and no later than `now`: evaluating that snapshot
 * now would treat the window as open without a read after its reset.
 */
export function windowResetPassedSince(usage: ProviderUsage, at: EpochMs, now: EpochMs): boolean {
	if (usage.kind !== "windows") return false;
	return usage.windows.some((window) => {
		if (typeof window !== "object" || window === null) return false;
		const reset = parseTimeValue(window.reset);
		return reset !== undefined && reset > at && reset <= now;
	});
}

/**
 * The whole live path for provider `provider`: its kind, its sign-in method, `authorize`, then the provider's reader with
 * the stand-in fetch. The reference held from the lookup is released after the read.
 */
export async function readProviderUsageReport(args: {
	readonly provider: ProviderId;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly context: Context;
	readonly lookup: LiveLookup;
}): Promise<UsageRead> {
	const { provider, now, fetch, context, lookup } = args;
	return awaitWithContext(
		(async (): Promise<UsageRead> => {
			const failed = (problem: UsageProblem): UsageRead => ({ usage: { kind: "unknown" }, problem });
			let kind: string | null;
			try {
				kind = await lookup.kindOf(provider);
			} catch (error) {
				if (context.abortSignal?.aborted === true) throw error;
				if (isTimeoutError(error)) return failed({ kind: "timedOut" });
				return failed({ kind: "couldntOpen" });
			}
			if (kind === null) return { usage: { kind: "none" } };
			const type =
				kind === builtInKindOf("anthropic")?.name
					? "anthropic"
					: kind === builtInKindOf("opencode-go")?.name
						? "opencode-go"
						: kind === builtInKindOf("openai-codex")?.name
							? "openai-codex"
							: undefined;
			if (type === undefined) return { usage: { kind: "none" } };
			const holding = lookup.hold(provider);
			let ref: LiveProviderRef;
			try {
				ref = await awaitWithContext(holding, context);
			} catch (error) {
				void holding.then(
					(late) => late.release(),
					() => {},
				);
				if (context.abortSignal?.aborted === true) throw error;
				if (isTimeoutError(error)) return failed({ kind: "timedOut" });
				return failed({ kind: "couldntOpen" });
			}
			try {
				const info = ref.info.value;
				if (info.status !== "signedIn") return failed({ kind: "notSignedIn" });
				const rightMethod = type === "opencode-go" ? "api_key" : "oauth";
				if (info.method !== rightMethod) return { usage: { kind: "none" } };
				if (ref.authorize === undefined) return failed({ kind: "couldntOpen" });
				let auth: { readonly auth: { readonly apiKey?: string; readonly baseUrl?: string } };
				try {
					auth = await ref.authorize({}, context);
				} catch (error) {
					if (context.abortSignal?.aborted === true) throw error;
					if (isTimeoutError(error)) return failed({ kind: "timedOut" });
					if (error instanceof PluginError) {
						if (error.code === "pi.providers.sign-in-again") return failed({ kind: "notSignedIn" });
						return failed({ kind: "piRefused", code: errorCode(error.code) });
					}
					return failed({ kind: "couldntOpen" });
				}
				// Never send a token to another address than the built-in one.
				if (auth.auth.baseUrl !== undefined) {
					return { usage: { kind: "none" }, problem: { kind: "customAddress" } };
				}
				const key = auth.auth.apiKey;
				if (key === undefined || key === "") return failed({ kind: "notSignedIn" });
				const signal = context.abortSignal;
				const report =
					type === "anthropic"
						? await readClaudeUsageReport({ access: key, now, fetch, signal })
						: type === "opencode-go"
							? await readOpenCodeGoUsageReport({ apiKey: key, now, fetch, signal })
							: await readCodexUsageReport({ access: key, now, fetch, signal });
				if (report.kind === "failed") return failed(report.problem);
				return { usage: { kind: "windows", windows: report.windows } };
			} finally {
				ref.release();
			}
		})(),
		context,
	);
}

/** Pi's own error code, kept to letters, digits and a few separators, at most 100 characters. */
function errorCode(code: string): string {
	const clean = code.replace(/[^A-Za-z0-9._:-]/g, "").slice(0, 100);
	return clean === "" ? "unknown" : clean;
}

/** The live read as resumes use it: only the usage, without the failure's reason. */
export async function readProviderUsage(args: {
	readonly provider: ProviderId;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly context: Context;
	readonly lookup: LiveLookup;
}): Promise<ProviderUsage> {
	return withoutLabels((await readProviderUsageReport(args)).usage);
}

/** Windows without their display labels, as the cache and resumes keep them. */
function withoutLabels(usage: ProviderUsage): ProviderUsage {
	if (usage.kind !== "windows") return usage;
	return {
		kind: "windows",
		windows: usage.windows.map(({ label: _label, ...rest }) => rest),
	};
}

/** Strips display labels and keeps the shape `UsageSnapshot` had before labels. */
function snapshotOf(report: SnapshotReport): UsageSnapshot {
	if (report.kind === "failed") return { kind: "unknown" };
	return { kind: "windows", windows: report.windows.map(({ label: _label, ...rest }) => rest) };
}

/** The Claude window kinds we know: `five_hour` (or `session`) and weekly; any other kind counts only when spent. */
function claudeKind(kind: unknown): "five_hour" | "weekly" | undefined {
	if (kind === "five_hour" || kind === "session") return "five_hour";
	if (typeof kind === "string" && (kind.startsWith("seven_day") || kind.startsWith("weekly"))) return "weekly";
	return undefined;
}

/** The name of a Claude limit kind, with its scoped model when it names one. */
function claudeLabel(kind: "five_hour" | "weekly", scope: unknown): string {
	const base = kind === "five_hour" ? "5-hour limit" : "weekly";
	const scoped = scope !== undefined && scope !== null;
	if (!scoped) return base;
	const model = scopeModelName(scope);
	return model === undefined ? `one model's ${base}` : `${model} ${base}`;
}

/** Claude's sign-in windows before model scoping: `limits` when present, else the older per-window fields. */
async function readClaudeUsageReport(args: {
	readonly access: string;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly signal?: AbortSignal;
}): Promise<SnapshotReport> {
	const { access, fetch, signal } = args;
	const answer = await getJson(
		URLS.claude,
		{
			authorization: `Bearer ${access}`,
			"anthropic-version": "2023-06-01",
			"anthropic-beta": "oauth-2025-04-20",
		},
		fetch,
		signal,
	);
	if (answer.kind === "failed") return answer;
	const data = answer.data;
	const windows: UsageWindow[] = [];
	if (Array.isArray(data.limits) && data.limits.length > 0) {
		for (const row of data.limits) {
			if (typeof row !== "object" || row === null) continue;
			const limit = row as { kind?: unknown; percent?: unknown; resets_at?: unknown; scope?: unknown };
			if (limit.kind === "extra_usage" || limit.kind === "spending") continue;
			const kind = claudeKind(limit.kind);
			const percent = usablePercent(limit.percent);
			if (kind === undefined) {
				// An unknown kind at 100% or more is still a spent limit; below it, the kind carries no meaning we know.
				if (percent === undefined || percent < 100) continue;
				windows.push({
					percent,
					reset: limit.resets_at,
					...(limit.scope === undefined ? {} : { scope: limit.scope }),
					label: "limit",
				});
				continue;
			}
			// A model's 5-hour window is not the shared one: only an unscoped 5-hour limit can hold work.
			const shared = kind === "five_hour" && (limit.scope === undefined || limit.scope === null);
			windows.push({
				...(percent === undefined ? {} : { percent }),
				reset: limit.resets_at,
				...(limit.scope === undefined ? {} : { scope: limit.scope }),
				...(shared ? { span: "fiveHour" as const } : {}),
				label: claudeLabel(kind, limit.scope),
			});
		}
	} else {
		const legacy: readonly (readonly [string, string | undefined])[] = [
			["five_hour", undefined],
			["seven_day", undefined],
			["seven_day_sonnet", "sonnet"],
			["seven_day_opus", "opus"],
		];
		for (const [name, family] of legacy) {
			const w = data[name];
			if (w === undefined || w === null) continue;
			if (typeof w !== "object") continue;
			const window = w as { utilization?: unknown; resets_at?: unknown };
			const percent = usablePercent(window.utilization);
			windows.push({
				...(percent === undefined ? {} : { percent }),
				reset: window.resets_at,
				...(family === undefined ? {} : { family }),
				...(name === "five_hour" ? { span: "fiveHour" as const } : {}),
				label:
					name === "five_hour"
						? "5-hour limit"
						: name === "seven_day"
							? "weekly"
							: name === "seven_day_sonnet"
								? "Sonnet weekly"
								: "Opus weekly",
			});
		}
	}
	if (!windows.some((window) => usablePercent(window.percent) !== undefined))
		return { kind: "failed", problem: { kind: "noLimits", fields: answerFields(data) } };
	return { kind: "windows", windows };
}

/** Claude's sign-in windows before model scoping: `limits` when present, else the older per-window fields. */
export async function readClaudeUsageSnapshot(args: {
	readonly access: string;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly signal?: AbortSignal;
}): Promise<UsageSnapshot> {
	return snapshotOf(await readClaudeUsageReport(args));
}

/** Claude's sign-in usage: `limits` when present, else the older per-window fields, for `model`. */
export async function readClaudeUsage(args: {
	readonly access: string;
	readonly model: string;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly signal?: AbortSignal;
}): Promise<Reading> {
	const report = await readClaudeUsageReport(args);
	if (report.kind === "failed") return { kind: "unknown" };
	return evaluateUsage({ kind: "windows", windows: report.windows }, args.model, args.now);
}

/** OpenCode Go's windows before evaluation. */
async function readOpenCodeGoUsageReport(args: {
	readonly apiKey: string;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly signal?: AbortSignal;
}): Promise<SnapshotReport> {
	const { apiKey, fetch, signal } = args;
	const answer = await getJson(URLS.opencodeGo, { authorization: `Bearer ${apiKey}` }, fetch, signal);
	if (answer.kind === "failed") return answer;
	const usage = answer.data.usage;
	const windows: UsageWindow[] = [];
	if (typeof usage === "object" && usage !== null) {
		for (const name of ["rolling", "weekly", "monthly"] as const) {
			const w = (usage as Record<string, unknown>)[name];
			if (w === undefined || w === null) continue;
			if (typeof w !== "object") continue;
			const window = w as { percent?: unknown; status?: unknown; resetsAt?: unknown };
			const blocked = window.status === "rate-limited";
			const percent = usablePercent(window.percent);
			windows.push({
				...(percent === undefined ? {} : { percent }),
				blocked,
				reset: window.resetsAt,
				...(name === "rolling" ? { span: "fiveHour" as const } : {}),
				label: name,
			});
		}
	}
	if (!windows.some((window) => usablePercent(window.percent) !== undefined || window.blocked === true))
		return { kind: "failed", problem: { kind: "noLimits", fields: answerFields(answer.data) } };
	return { kind: "windows", windows };
}

/** OpenCode Go's windows before evaluation. */
export async function readOpenCodeGoUsageSnapshot(args: {
	readonly apiKey: string;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly signal?: AbortSignal;
}): Promise<UsageSnapshot> {
	return snapshotOf(await readOpenCodeGoUsageReport(args));
}

/** OpenCode Go's usage: rolling, weekly and monthly windows. */
export async function readOpenCodeGoUsage(args: {
	readonly apiKey: string;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly signal?: AbortSignal;
}): Promise<Reading> {
	const report = await readOpenCodeGoUsageReport(args);
	if (report.kind === "failed") return { kind: "unknown" };
	return evaluateUsage({ kind: "windows", windows: report.windows }, "", args.now);
}

/** The ChatGPT account id in a Codex access token's claim, if it has one. */
export function codexAccountId(access: string): string | undefined {
	const part = access.split(".")[1];
	if (part === undefined || part === "") return undefined;
	try {
		const payload: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
		const auth = (payload as Record<string, unknown> | null)?.["https://api.openai.com/auth"];
		const id = (auth as Record<string, unknown> | undefined)?.chatgpt_account_id;
		return typeof id === "string" && id.length > 0 ? id : undefined;
	} catch {
		return undefined;
	}
}

/** The length of the window the reserve reads, and how far off it may be: about 5 hours. */
const FIVE_HOUR_SECONDS = 5 * 60 * 60;
const FIVE_HOUR_SLACK_SECONDS = 30 * 60;

/** Whether a window's stated length is about 5 hours. */
function isFiveHourLength(value: unknown): boolean {
	return (
		typeof value === "number" &&
		Number.isFinite(value) &&
		Math.abs(value - FIVE_HOUR_SECONDS) <= FIVE_HOUR_SLACK_SECONDS
	);
}

/** Codex's two rate-limit windows before evaluation. */
async function readCodexUsageReport(args: {
	readonly access: string;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly signal?: AbortSignal;
}): Promise<SnapshotReport> {
	const { access, fetch, signal } = args;
	const accountId = codexAccountId(access);
	if (accountId === undefined) return { kind: "failed", problem: { kind: "notSignedIn" } };
	const answer = await getJson(
		URLS.codex,
		{ authorization: `Bearer ${access}`, "chatgpt-account-id": accountId },
		fetch,
		signal,
	);
	if (answer.kind === "failed") return answer;
	const limit = answer.data.rate_limit;
	const windows: UsageWindow[] = [];
	if (typeof limit === "object" && limit !== null) {
		const found: {
			readonly name: "primary_window" | "secondary_window";
			readonly percent: number | undefined;
			readonly reset: unknown;
			readonly seconds: unknown;
		}[] = [];
		for (const name of ["primary_window", "secondary_window"] as const) {
			const w = (limit as Record<string, unknown>)[name];
			if (w === undefined || w === null) continue;
			if (typeof w !== "object") continue;
			const window = w as { used_percent?: unknown; reset_at?: unknown; limit_window_seconds?: unknown };
			found.push({
				name,
				percent: usablePercent(window.used_percent),
				reset: window.reset_at,
				seconds: window.limit_window_seconds,
			});
		}
		// The window whose stated length is about 5 hours, else the primary window.
		const fiveHour =
			found.find((window) => isFiveHourLength(window.seconds))?.name ??
			(found.some((window) => window.name === "primary_window") ? "primary_window" : undefined);
		for (const window of found) {
			windows.push({
				...(window.percent === undefined ? {} : { percent: window.percent }),
				reset: window.reset,
				...(window.name === fiveHour ? { span: "fiveHour" as const } : {}),
				label: window.name === "primary_window" ? "5-hour limit" : "weekly",
			});
		}
	}
	if (!windows.some((window) => usablePercent(window.percent) !== undefined))
		return { kind: "failed", problem: { kind: "noLimits", fields: answerFields(answer.data) } };
	return { kind: "windows", windows };
}

/** Codex's two rate-limit windows before evaluation. */
export async function readCodexUsageSnapshot(args: {
	readonly access: string;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly signal?: AbortSignal;
}): Promise<UsageSnapshot> {
	return snapshotOf(await readCodexUsageReport(args));
}

/** Codex's usage: its two rate-limit windows. */
export async function readCodexUsage(args: {
	readonly access: string;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly signal?: AbortSignal;
}): Promise<Reading> {
	const report = await readCodexUsageReport(args);
	if (report.kind === "failed") return { kind: "unknown" };
	return evaluateUsage({ kind: "windows", windows: report.windows }, "", args.now);
}
