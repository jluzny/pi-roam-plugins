// The three usage readers: Claude's sign-in, OpenCode Go and OpenAI Codex, ported from MIT-licensed adapters
// (see LICENSE-THIRD-PARTY). The fetch and clock are passed in.

import { awaitWithContext, type Context, type EpochMs, epochOf } from "@earendil-works/pi-roam/v1";
import { builtInKindOf, type ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { parseTimeValue, RESET_AHEAD_MS } from "./classify.ts";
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

/** A window as the readers see it: Claude's scoped limits and legacy model-family fields included. */
export type UsageWindow = {
	readonly percent?: unknown;
	readonly blocked?: boolean;
	readonly reset?: unknown;
	readonly scope?: unknown;
	readonly family?: string;
};

/** What a provider's endpoint answered before any one model is considered. */
export type UsageSnapshot =
	| { readonly kind: "unknown" }
	| { readonly kind: "windows"; readonly windows: readonly UsageWindow[] };

/** A provider's cached answer, or no endpoint at all. */
export type ProviderUsage = UsageSnapshot | { readonly kind: "none" };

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

/**
 * The answer of one set of windows at `now`: spent windows at 100% or more or marked rate-limited; a window whose
 * reset has passed counts as open. Several spent windows take the latest reset; one spent window without a usable reset
 * makes the answer closed with no reset. No windows is unknown.
 */
export function windowsReading(windows: readonly UsageWindow[], now: EpochMs): Reading {
	if (windows.length === 0) return { kind: "unknown" };
	let blocked = false;
	let missing = false;
	let latest: EpochMs | undefined;
	for (const window of windows) {
		if (typeof window !== "object" || window === null) return { kind: "unknown" };
		const percent = window.percent;
		if (window.blocked !== true && (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0)) {
			return { kind: "unknown" };
		}
		if (window.blocked !== true && (percent as number) < 100) continue;
		const reset = parseTimeValue(window.reset);
		// Its reset has passed: the window counts as open.
		if (reset !== undefined && reset <= now) continue;
		blocked = true;
		if (reset === undefined || reset > now + RESET_AHEAD_MS) missing = true;
		else latest = latest === undefined ? reset : epochOf(Math.max(latest, reset));
	}
	if (!blocked) return { kind: "open" };
	return missing || latest === undefined ? { kind: "closed" } : { kind: "closed", resetAt: latest };
}

/** One GET of JSON, with a 15 s timeout, no redirects, and a 64 KB body limit. */
async function getJson(
	url: string,
	headers: Readonly<Record<string, string>>,
	fetch: FetchLike,
	signal?: AbortSignal,
): Promise<Record<string, unknown> | undefined> {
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
	} catch {
		return undefined;
	}
	if (response.status !== 200) return undefined;
	const body = response.body;
	if (body === null) return undefined;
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
				return undefined;
			}
			chunks.push(value);
		}
	} catch {
		return undefined;
	} finally {
		try {
			reader.releaseLock();
		} catch {
			// Already released by cancel.
		}
	}
	try {
		const data: unknown = JSON.parse(new TextDecoder().decode(join(chunks, size)));
		return typeof data === "object" && data !== null && !Array.isArray(data)
			? (data as Record<string, unknown>)
			: undefined;
	} catch {
		return undefined;
	}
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

/** Whether Claude's scoped window applies to `model`: `undefined` when its scope names no model. */
function scopeApplies(scope: unknown, model: string): boolean | undefined {
	const name =
		typeof scope === "object" && scope !== null
			? (scope as { model?: { display_name?: unknown } }).model?.display_name
			: undefined;
	if (typeof name !== "string") return undefined;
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
 * The whole live path for provider `provider`: its kind, its sign-in method, `authorize`, then the provider's reader with
 * the stand-in fetch. The reference held from the lookup is released after the read.
 */
export async function readProviderUsage(args: {
	readonly provider: ProviderId;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly context: Context;
	readonly lookup: LiveLookup;
}): Promise<ProviderUsage> {
	const { provider, now, fetch, context, lookup } = args;
	return awaitWithContext(
		(async () => {
			const kind = await lookup.kindOf(provider);
			if (kind === null) return { kind: "none" as const };
			const type =
				kind === builtInKindOf("anthropic")?.name
					? "anthropic"
					: kind === builtInKindOf("opencode-go")?.name
						? "opencode-go"
						: kind === builtInKindOf("openai-codex")?.name
							? "openai-codex"
							: undefined;
			if (type === undefined) return { kind: "none" as const };
			const holding = lookup.hold(provider);
			let ref: LiveProviderRef;
			try {
				ref = await awaitWithContext(holding, context);
			} catch (error) {
				void holding.then(
					(late) => late.release(),
					() => {},
				);
				throw error;
			}
			try {
				const info = ref.info.value;
				if (info.status !== "signedIn") return { kind: "unknown" as const };
				const rightMethod = type === "opencode-go" ? "api_key" : "oauth";
				if (info.method !== rightMethod) return { kind: "none" as const };
				if (ref.authorize === undefined) return { kind: "unknown" as const };
				const auth = await ref.authorize({}, context);
				if (auth.auth.baseUrl !== undefined) return { kind: "none" as const };
				const key = auth.auth.apiKey;
				if (key === undefined || key === "") return { kind: "unknown" as const };
				const signal = context.abortSignal;
				if (type === "anthropic") return readClaudeUsageSnapshot({ access: key, now, fetch, signal });
				if (type === "opencode-go") return readOpenCodeGoUsageSnapshot({ apiKey: key, now, fetch, signal });
				return readCodexUsageSnapshot({ access: key, now, fetch, signal });
			} finally {
				ref.release();
			}
		})(),
		context,
	);
}
/** Claude's sign-in windows before model scoping: `limits` when present, else the older per-window fields. */
export async function readClaudeUsageSnapshot(args: {
	readonly access: string;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly signal?: AbortSignal;
}): Promise<UsageSnapshot> {
	const { access, fetch, signal } = args;
	const data = await getJson(
		URLS.claude,
		{
			authorization: `Bearer ${access}`,
			"anthropic-version": "2023-06-01",
			"anthropic-beta": "oauth-2025-04-20",
		},
		fetch,
		signal,
	);
	if (data === undefined) return { kind: "unknown" };
	const windows: UsageWindow[] = [];
	if (Array.isArray(data.limits) && data.limits.length > 0) {
		for (const row of data.limits) {
			if (typeof row !== "object" || row === null) return { kind: "unknown" };
			const limit = row as { kind?: unknown; percent?: unknown; resets_at?: unknown; scope?: unknown };
			if (limit.kind === "extra_usage" || limit.kind === "spending") continue;
			windows.push({
				percent: limit.percent,
				reset: limit.resets_at,
				...(limit.scope === undefined ? {} : { scope: limit.scope }),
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
			if (typeof w !== "object") return { kind: "unknown" };
			const window = w as { utilization?: unknown; resets_at?: unknown };
			windows.push({
				percent: window.utilization,
				reset: window.resets_at,
				...(family === undefined ? {} : { family }),
			});
		}
	}
	return { kind: "windows", windows };
}

/** Claude's sign-in usage: `limits` when present, else the older per-window fields, for `model`. */
export async function readClaudeUsage(args: {
	readonly access: string;
	readonly model: string;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly signal?: AbortSignal;
}): Promise<Reading> {
	return evaluateUsage(await readClaudeUsageSnapshot(args), args.model, args.now);
}

/** OpenCode Go's windows before evaluation. */
export async function readOpenCodeGoUsageSnapshot(args: {
	readonly apiKey: string;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly signal?: AbortSignal;
}): Promise<UsageSnapshot> {
	const { apiKey, fetch, signal } = args;
	const data = await getJson(URLS.opencodeGo, { authorization: `Bearer ${apiKey}` }, fetch, signal);
	const usage = data?.usage;
	if (typeof usage !== "object" || usage === null) return { kind: "unknown" };
	const windows: UsageWindow[] = [];
	for (const name of ["rolling", "weekly", "monthly"] as const) {
		const w = (usage as Record<string, unknown>)[name];
		if (w === undefined || w === null) continue;
		if (typeof w !== "object") return { kind: "unknown" };
		const window = w as { percent?: unknown; status?: unknown; resetsAt?: unknown };
		windows.push({ percent: window.percent, blocked: window.status === "rate-limited", reset: window.resetsAt });
	}
	return { kind: "windows", windows };
}

/** OpenCode Go's usage: rolling, weekly and monthly windows. */
export async function readOpenCodeGoUsage(args: {
	readonly apiKey: string;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly signal?: AbortSignal;
}): Promise<Reading> {
	return evaluateUsage(await readOpenCodeGoUsageSnapshot(args), "", args.now);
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

/** Codex's two rate-limit windows before evaluation. */
export async function readCodexUsageSnapshot(args: {
	readonly access: string;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly signal?: AbortSignal;
}): Promise<UsageSnapshot> {
	const { access, fetch, signal } = args;
	const accountId = codexAccountId(access);
	if (accountId === undefined) return { kind: "unknown" };
	const data = await getJson(
		URLS.codex,
		{ authorization: `Bearer ${access}`, "chatgpt-account-id": accountId },
		fetch,
		signal,
	);
	const limit = data?.rate_limit;
	if (typeof limit !== "object" || limit === null) return { kind: "unknown" };
	const windows: UsageWindow[] = [];
	for (const name of ["primary_window", "secondary_window"] as const) {
		const w = (limit as Record<string, unknown>)[name];
		if (w === undefined || w === null) continue;
		if (typeof w !== "object") return { kind: "unknown" };
		const window = w as { used_percent?: unknown; reset_at?: unknown };
		windows.push({ percent: window.used_percent, reset: window.reset_at });
	}
	return { kind: "windows", windows };
}

/** Codex's usage: its two rate-limit windows. */
export async function readCodexUsage(args: {
	readonly access: string;
	readonly now: EpochMs;
	readonly fetch: FetchLike;
	readonly signal?: AbortSignal;
}): Promise<Reading> {
	return evaluateUsage(await readCodexUsageSnapshot(args), "", args.now);
}
