// The web providers' HTTP adapters: Tavily (search, extract) and Exa (search, contents), over a fetch given in.
// Pure of Pi Roam: tests give a fake fetch, so no network and no keys are needed.

import type {
	FetchAnswer,
	FetchArgs,
	FetchDocument,
	FetchFailure,
	ProviderName,
	SearchAnswer,
	SearchArgs,
	SearchResult,
} from "./own.ts";

/** A fetch, as the server's `fetch` or a test's stand-in. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** The providers' keys, as the server reads them from the login shell's environment. */
export type Keys = { readonly tavily?: string; readonly exa?: string };

/** What a provider call failed with: which provider, what kind, and whether trying again may help. */
export class WebError extends Error {
	readonly provider: ProviderName;
	readonly kind: "authentication" | "rate_limit" | "timeout" | "upstream" | "validation" | "cancelled" | "unknown";
	readonly retryable: boolean;
	readonly status: number | undefined;

	constructor(provider: ProviderName, kind: WebError["kind"], message: string, retryable = false, status?: number) {
		super(message);
		this.name = "WebError";
		this.provider = provider;
		this.kind = kind;
		this.retryable = retryable;
		this.status = status;
	}
}

/** How long one provider request may take. */
const TIMEOUT_MS = 30_000;

/** The most characters a search snippet keeps. */
const SNIPPET_CHARS = 1_000;

/** The most characters a search result's title keeps. */
const TITLE_CHARS = 300;

/** The most characters a provider's error detail keeps. */
const ERROR_CHARS = 300;

const LABEL: Readonly<Record<ProviderName, string>> = { tavily: "Tavily", exa: "Exa" };

const KEY_NAME: Readonly<Record<ProviderName, string>> = { tavily: "TAVILY_API_KEY", exa: "EXA_API_KEY" };

/** A failure as the adapters track it, with whether trying again may help. */
type Failure = FetchFailure & { readonly retryable: boolean };

/** A fetch's answer as the adapters build it, before the retry hints are dropped. */
type Fetched = Omit<FetchAnswer, "failures"> & { readonly failures: readonly Failure[] };

/** Searches the public web: `auto` picks Tavily (Exa for semantic or code intent), with Exa as fallback. */
export async function search(
	input: SearchArgs,
	keys: Keys,
	fetchFn: FetchLike,
	signal?: AbortSignal,
): Promise<SearchAnswer> {
	const first = initialProvider(input, keys);
	try {
		const answer = await searchWith(first, input, keys, fetchFn, signal);
		if (input.provider === "auto" && first === "tavily" && answer.results.length === 0 && hasKey(keys, "exa")) {
			return await searchWith("exa", input, keys, fetchFn, signal);
		}
		return answer;
	} catch (error) {
		if (
			input.provider === "auto" &&
			first === "tavily" &&
			error instanceof WebError &&
			error.retryable &&
			hasKey(keys, "exa")
		) {
			return await searchWith("exa", input, keys, fetchFn, signal);
		}
		throw error;
	}
}

/** Fetches public pages: `auto` picks Tavily, with Exa as fallback when Tavily fails or gets nothing. */
export async function fetchPages(
	input: FetchArgs,
	keys: Keys,
	fetchFn: FetchLike,
	signal?: AbortSignal,
): Promise<FetchAnswer> {
	const first: ProviderName = input.provider === "auto" ? "tavily" : input.provider;
	try {
		const answer = await fetchWith(first, input, keys, fetchFn, signal);
		const retryableOnly = answer.failures.length > 0 && answer.failures.every((failure) => failure.retryable);
		if (
			input.provider === "auto" &&
			first === "tavily" &&
			answer.documents.length === 0 &&
			(answer.failures.length === 0 || retryableOnly) &&
			hasKey(keys, "exa")
		) {
			return strip(await fetchWith("exa", input, keys, fetchFn, signal));
		}
		return strip(answer);
	} catch (error) {
		if (
			input.provider === "auto" &&
			first === "tavily" &&
			error instanceof WebError &&
			error.retryable &&
			hasKey(keys, "exa")
		) {
			return strip(await fetchWith("exa", input, keys, fetchFn, signal));
		}
		throw error;
	}
}

/** The provider a search starts with: the one named, or `auto`'s pick. */
function initialProvider(input: SearchArgs, keys: Keys): ProviderName {
	if (input.provider !== "auto") return input.provider;
	if ((input.intent === "semantic" || input.intent === "code") && hasKey(keys, "exa")) return "exa";
	return "tavily";
}

function hasKey(keys: Keys, provider: ProviderName): boolean {
	const key = provider === "tavily" ? keys.tavily : keys.exa;
	return key !== undefined && key !== "";
}

function keyFor(provider: ProviderName, keys: Keys): string {
	const key = provider === "tavily" ? keys.tavily : keys.exa;
	if (key === undefined || key === "") {
		throw new WebError(
			provider,
			"authentication",
			`${LABEL[provider]} is not configured: set ${KEY_NAME[provider]} in your shell startup files (for example ~/.zshrc); Pi picks it up without a restart.`,
		);
	}
	return key;
}

async function searchWith(
	provider: ProviderName,
	input: SearchArgs,
	keys: Keys,
	fetchFn: FetchLike,
	signal: AbortSignal | undefined,
): Promise<SearchAnswer> {
	const key = keyFor(provider, keys);
	return provider === "tavily" ? searchTavily(input, key, fetchFn, signal) : searchExa(input, key, fetchFn, signal);
}

async function fetchWith(
	provider: ProviderName,
	input: FetchArgs,
	keys: Keys,
	fetchFn: FetchLike,
	signal: AbortSignal | undefined,
): Promise<Fetched> {
	const key = keyFor(provider, keys);
	return provider === "tavily" ? fetchTavily(input, key, fetchFn, signal) : fetchExa(input, key, fetchFn, signal);
}

function strip(answer: Fetched): FetchAnswer {
	return {
		provider: answer.provider,
		documents: answer.documents,
		failures: answer.failures.map(({ url, error }) => ({ url, error })),
	};
}

async function searchTavily(
	input: SearchArgs,
	key: string,
	fetchFn: FetchLike,
	signal: AbortSignal | undefined,
): Promise<SearchAnswer> {
	const payload = await requestJson<{ results?: unknown }>(
		"tavily",
		"https://api.tavily.com/search",
		{
			method: "POST",
			headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
			body: JSON.stringify({
				query: input.query,
				max_results: input.maxResults,
				search_depth: input.profile === "fast" ? "fast" : input.profile === "thorough" ? "advanced" : "basic",
				include_raw_content: false,
				include_answer: false,
				...(input.includeDomains.length ? { include_domains: input.includeDomains } : {}),
				...(input.excludeDomains.length ? { exclude_domains: input.excludeDomains } : {}),
				...(input.publishedAfter ? { start_date: input.publishedAfter.slice(0, 10) } : {}),
				...(input.publishedBefore ? { end_date: input.publishedBefore.slice(0, 10) } : {}),
			}),
		},
		fetchFn,
		signal,
	);
	const raw = Array.isArray(payload.results) ? payload.results : [];
	let truncated = raw.length > input.maxResults;
	const results: SearchResult[] = [];
	for (const value of raw.slice(0, input.maxResults)) {
		if (!value || typeof value !== "object") continue;
		const row = value as Record<string, unknown>;
		const url = publicUrl(row.url);
		if (url === undefined) {
			truncated = true;
			continue;
		}
		const title = clip(row.title, TITLE_CHARS) ?? url;
		const snippet = clip(row.content, SNIPPET_CHARS) ?? "";
		const publishedAt = clip(row.published_date, 64);
		const score = finite(row.score);
		results.push({
			title,
			url,
			snippet,
			provider: "tavily",
			...(publishedAt === undefined ? {} : { publishedAt }),
			...(score === undefined ? {} : { score }),
		});
	}
	return { provider: "tavily", query: input.query, results, truncated };
}

async function searchExa(
	input: SearchArgs,
	key: string,
	fetchFn: FetchLike,
	signal: AbortSignal | undefined,
): Promise<SearchAnswer> {
	const payload = await requestJson<{ results?: unknown }>(
		"exa",
		"https://api.exa.ai/search",
		{
			method: "POST",
			headers: { "x-api-key": key, "content-type": "application/json" },
			body: JSON.stringify({
				query: input.query,
				numResults: input.maxResults,
				type: input.profile === "fast" ? "fast" : input.profile === "thorough" ? "deep-lite" : "auto",
				contents: { highlights: { maxCharacters: SNIPPET_CHARS } },
				...(input.includeDomains.length ? { includeDomains: input.includeDomains } : {}),
				...(input.excludeDomains.length ? { excludeDomains: input.excludeDomains } : {}),
				...(input.publishedAfter ? { startPublishedDate: input.publishedAfter } : {}),
				...(input.publishedBefore ? { endPublishedDate: input.publishedBefore } : {}),
			}),
		},
		fetchFn,
		signal,
	);
	const raw = Array.isArray(payload.results) ? payload.results : [];
	let truncated = raw.length > input.maxResults;
	const results: SearchResult[] = [];
	for (const value of raw.slice(0, input.maxResults)) {
		if (!value || typeof value !== "object") continue;
		const row = value as Record<string, unknown>;
		const url = publicUrl(row.url);
		if (url === undefined) {
			truncated = true;
			continue;
		}
		const title = clip(row.title, TITLE_CHARS) ?? url;
		const highlights = Array.isArray(row.highlights) ? row.highlights : [];
		const snippets = highlights
			.map((item) => clip(item, SNIPPET_CHARS))
			.filter((item): item is string => item !== undefined)
			.slice(0, 2);
		const publishedAt = clip(row.publishedDate, 64);
		const author = clip(row.author, 200);
		const score = finite(row.score);
		results.push({
			title,
			url,
			snippet: snippets.join(" […] "),
			provider: "exa",
			...(publishedAt === undefined ? {} : { publishedAt }),
			...(author === undefined ? {} : { author }),
			...(score === undefined ? {} : { score }),
		});
	}
	return { provider: "exa", query: input.query, results, truncated };
}

async function fetchTavily(
	input: FetchArgs,
	key: string,
	fetchFn: FetchLike,
	signal: AbortSignal | undefined,
): Promise<Fetched> {
	const payload = await requestJson<{ results?: unknown; failed_results?: unknown }>(
		"tavily",
		"https://api.tavily.com/extract",
		{
			method: "POST",
			headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
			body: JSON.stringify({
				urls: input.urls,
				extract_depth: "basic",
				format: "markdown",
				...(input.focus ? { query: input.focus } : {}),
			}),
		},
		fetchFn,
		signal,
	);
	const rawResults = Array.isArray(payload.results) ? payload.results : [];
	const rawFailures = Array.isArray(payload.failed_results) ? payload.failed_results : [];
	const documents: FetchDocument[] = [];
	const failures: Failure[] = [];
	for (const value of rawResults) {
		if (!value || typeof value !== "object") continue;
		const row = value as Record<string, unknown>;
		const url = matchUrl(row.url, input.urls);
		const content = text(row.raw_content);
		if (url === undefined || content === undefined) continue;
		const clipped = content.length > input.maxCharacters;
		documents.push({
			url,
			title: clip(row.title, 500) ?? url,
			provider: "tavily",
			content: clipped ? content.slice(0, input.maxCharacters) : content,
			truncated: clipped,
		});
	}
	for (const value of rawFailures) {
		if (!value || typeof value !== "object") continue;
		const row = value as Record<string, unknown>;
		const url = matchUrl(row.url, input.urls);
		if (url === undefined) continue;
		failures.push({ url, error: clip(row.error, ERROR_CHARS) ?? "extract failed", retryable: true });
	}
	return reconcile("tavily", input.urls, documents, failures);
}

async function fetchExa(
	input: FetchArgs,
	key: string,
	fetchFn: FetchLike,
	signal: AbortSignal | undefined,
): Promise<Fetched> {
	const payload = await requestJson<{ results?: unknown; statuses?: unknown }>(
		"exa",
		"https://api.exa.ai/contents",
		{
			method: "POST",
			headers: { "x-api-key": key, "content-type": "application/json" },
			body: JSON.stringify({
				urls: input.urls,
				text: { maxCharacters: input.maxCharacters },
				...(input.focus ? { highlights: { query: input.focus, maxCharacters: input.maxCharacters } } : {}),
			}),
		},
		fetchFn,
		signal,
	);
	const rawResults = Array.isArray(payload.results) ? payload.results : [];
	const rawStatuses = Array.isArray(payload.statuses) ? payload.statuses : [];
	const documents: FetchDocument[] = [];
	const failures: Failure[] = [];
	for (const value of rawResults) {
		if (!value || typeof value !== "object") continue;
		const row = value as Record<string, unknown>;
		const url = matchUrl(row.url, input.urls);
		const content = text(row.text);
		if (url === undefined || content === undefined) continue;
		const clipped = content.length > input.maxCharacters;
		const publishedAt = clip(row.publishedDate, 64);
		const author = clip(row.author, 200);
		documents.push({
			url,
			title: clip(row.title, 500) ?? url,
			provider: "exa",
			content: clipped ? content.slice(0, input.maxCharacters) : content,
			truncated: clipped,
			...(publishedAt === undefined ? {} : { publishedAt }),
			...(author === undefined ? {} : { author }),
		});
	}
	for (const value of rawStatuses) {
		if (!value || typeof value !== "object") continue;
		const row = value as Record<string, unknown>;
		if (row.status === "success") continue;
		const url = matchUrl(row.id ?? row.url, input.urls);
		if (url === undefined) continue;
		const error = row.error && typeof row.error === "object" ? (row.error as Record<string, unknown>) : {};
		const code = clip(error.tag ?? error.error ?? row.status, ERROR_CHARS) ?? "contents failed";
		const httpStatus = typeof error.httpStatusCode === "number" ? error.httpStatusCode : undefined;
		const retryable =
			httpStatus === 429 || (httpStatus !== undefined && httpStatus >= 500) || code === "CRAWL_UNKNOWN_ERROR";
		failures.push({ url, error: code, retryable });
	}
	return reconcile("exa", input.urls, documents, failures);
}

/** Puts the outcomes in the requested URLs' order: a document, or a failure (a missing outcome is one). */
function reconcile(
	provider: ProviderName,
	requested: readonly string[],
	documents: readonly FetchDocument[],
	failures: readonly Failure[],
): Fetched {
	const byUrl = new Map<string, FetchDocument>();
	for (const document of documents) if (!byUrl.has(document.url)) byUrl.set(document.url, document);
	const failed = new Map<string, Failure>();
	for (const failure of failures) if (!failed.has(failure.url)) failed.set(failure.url, failure);
	const keptDocuments: FetchDocument[] = [];
	const keptFailures: Failure[] = [];
	for (const url of requested) {
		const document = byUrl.get(url);
		if (document !== undefined) {
			keptDocuments.push(document);
			continue;
		}
		keptFailures.push(
			failed.get(url) ?? { url, error: "the provider returned no content for this URL", retryable: true },
		);
	}
	return { provider, documents: keptDocuments, failures: keptFailures };
}

/** The requested URL a provider's returned URL answers, or the returned URL itself when none matches. */
function matchUrl(value: unknown, requested: readonly string[]): string | undefined {
	const url = publicUrl(value);
	if (url === undefined) return undefined;
	const key = urlKey(url);
	return requested.find((candidate) => urlKey(candidate) === key) ?? url;
}

/** A URL as a key for matching: no fragment, a lower-case host, no trailing slash on a path. */
function urlKey(value: string): string {
	try {
		const url = new URL(value);
		url.hash = "";
		const path = url.pathname.length > 1 && url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url.pathname;
		return `${url.protocol}//${url.host.toLowerCase()}${path}${url.search}`;
	} catch {
		return value;
	}
}

async function requestJson<T>(
	provider: ProviderName,
	url: string,
	init: RequestInit,
	fetchFn: FetchLike,
	signal: AbortSignal | undefined,
): Promise<T> {
	const label = LABEL[provider];
	const timeout = AbortSignal.timeout(TIMEOUT_MS);
	const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
	let response: Response;
	try {
		response = await fetchFn(url, { ...init, signal: combined });
	} catch (error) {
		if (signal?.aborted === true) throw new WebError(provider, "cancelled", `${label} request was cancelled.`);
		if (timeout.aborted) throw new WebError(provider, "timeout", `${label} request timed out.`, true);
		throw new WebError(provider, "upstream", `${label} network request failed: ${errorText(error)}`, true);
	}
	let body: string;
	try {
		body = await response.text();
	} catch (error) {
		if (signal?.aborted === true) throw new WebError(provider, "cancelled", `${label} request was cancelled.`);
		throw new WebError(provider, "upstream", `${label} response could not be read: ${errorText(error)}`, true);
	}
	if (!response.ok) throw responseError(provider, response.status, body);
	try {
		return JSON.parse(body) as T;
	} catch {
		throw new WebError(provider, "upstream", `${label} answered with invalid JSON.`, false, response.status);
	}
}

function responseError(provider: ProviderName, status: number, body: string): WebError {
	const label = LABEL[provider];
	const detail = providerDetail(body);
	const suffix = detail === undefined ? "" : ` (${detail})`;
	if (status === 401 || status === 403) {
		return new WebError(
			provider,
			"authentication",
			`${label} refused the API key (HTTP ${status})${suffix}. Check ${KEY_NAME[provider]} in your shell startup files.`,
			false,
			status,
		);
	}
	if (status === 402) {
		return new WebError(
			provider,
			"authentication",
			`${label} payment or quota check failed (HTTP 402)${suffix}.`,
			false,
			status,
		);
	}
	if (status === 429) {
		return new WebError(provider, "rate_limit", `${label} rate limit reached (HTTP 429)${suffix}.`, true, status);
	}
	if (status === 408) {
		return new WebError(provider, "timeout", `${label} request timed out (HTTP 408)${suffix}.`, true, status);
	}
	if (status >= 500) {
		return new WebError(provider, "upstream", `${label} service failed (HTTP ${status})${suffix}.`, true, status);
	}
	if (status === 400 || status === 409 || status === 422) {
		return new WebError(
			provider,
			"validation",
			`${label} rejected the request (HTTP ${status})${suffix}.`,
			false,
			status,
		);
	}
	return new WebError(provider, "unknown", `${label} request failed (HTTP ${status})${suffix}.`, false, status);
}

/** A provider's error detail from its body, clipped: a string, or a JSON error's message or tag. */
function providerDetail(body: string): string | undefined {
	try {
		const parsed = JSON.parse(body) as Record<string, unknown>;
		const detail = parsed.detail ?? parsed.error ?? parsed.message;
		if (typeof detail === "string") return clip(detail, ERROR_CHARS);
		if (detail && typeof detail === "object") {
			const record = detail as Record<string, unknown>;
			const message = record.error ?? record.message ?? record.tag;
			if (typeof message === "string") return clip(message, ERROR_CHARS);
		}
	} catch {
		// Not JSON: the body itself, clipped below.
	}
	return clip(body, ERROR_CHARS);
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function clip(value: unknown, max: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	if (trimmed === "") return undefined;
	return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
}

function text(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function finite(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function publicUrl(value: unknown): string | undefined {
	const raw = text(value);
	if (raw === undefined) return undefined;
	try {
		const url = new URL(raw);
		return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
	} catch {
		return undefined;
	}
}
