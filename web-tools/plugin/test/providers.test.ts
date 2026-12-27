// The providers' adapters over a fake fetch: request shapes, answer mapping, fallback and errors, without the network.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { FetchArgs, SearchArgs } from "../own.ts";
import { type FetchLike, fetchPages, type Keys, search, WebError } from "../providers.ts";

const KEYS: Keys = { tavily: "tvly-test", exa: "exa-test" };

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function searchArgs(overrides: Partial<SearchArgs> = {}): SearchArgs {
	return {
		query: "pi roam",
		provider: "auto",
		intent: "general",
		profile: "balanced",
		maxResults: 5,
		includeDomains: [],
		excludeDomains: [],
		...overrides,
	};
}

function fetchArgs(overrides: Partial<FetchArgs> = {}): FetchArgs {
	return { urls: ["https://example.com/a"], provider: "auto", maxCharacters: 12_000, ...overrides };
}

describe("search", () => {
	it("asks Tavily with the key and maps its results", async () => {
		let seen: { url: string; init: RequestInit | undefined } | undefined;
		const fetchFn: FetchLike = async (url, init) => {
			seen = { url, init };
			return jsonResponse({
				results: [
					{
						title: "Pi Roam",
						url: "https://pi.dev/roam",
						content: "One Pi per person.",
						score: 0.9,
						published_date: "2026-01-02",
					},
				],
			});
		};
		const answer = await search(searchArgs(), KEYS, fetchFn);
		assert.equal(seen?.url, "https://api.tavily.com/search");
		assert.equal((seen?.init?.headers as Record<string, string>).authorization, "Bearer tvly-test");
		const body = JSON.parse(String(seen?.init?.body));
		assert.deepEqual([body.query, body.max_results, body.search_depth], ["pi roam", 5, "basic"]);
		assert.equal(answer.provider, "tavily");
		assert.deepEqual(answer.results, [
			{
				title: "Pi Roam",
				url: "https://pi.dev/roam",
				snippet: "One Pi per person.",
				provider: "tavily",
				publishedAt: "2026-01-02",
				score: 0.9,
			},
		]);
		assert.equal(answer.truncated, false);
	});

	it("routes semantic intent to Exa and joins its highlights", async () => {
		let seen: { url: string; init: RequestInit | undefined } | undefined;
		const fetchFn: FetchLike = async (url, init) => {
			seen = { url, init };
			return jsonResponse({
				results: [
					{
						title: "Docs",
						url: "https://docs.example.com/",
						highlights: ["first highlight", "second highlight"],
						author: "Ann",
						publishedDate: "2026-02-03",
					},
				],
			});
		};
		const answer = await search(searchArgs({ intent: "semantic" }), KEYS, fetchFn);
		assert.equal(seen?.url, "https://api.exa.ai/search");
		assert.equal((seen?.init?.headers as Record<string, string>)["x-api-key"], "exa-test");
		assert.equal(answer.provider, "exa");
		assert.equal(answer.results[0]?.snippet, "first highlight […] second highlight");
		assert.equal(answer.results[0]?.author, "Ann");
	});

	it("falls back to Exa when Tavily fails under auto", async () => {
		const fetchFn: FetchLike = async (url) =>
			url.includes("tavily")
				? jsonResponse({ detail: "upstream down" }, 503)
				: jsonResponse({ results: [{ title: "Exa hit", url: "https://example.org/", highlights: ["found"] }] });
		const answer = await search(searchArgs(), KEYS, fetchFn);
		assert.equal(answer.provider, "exa");
		assert.equal(answer.results[0]?.title, "Exa hit");
	});

	it("does not fall back when the provider was named", async () => {
		const fetchFn: FetchLike = async () => jsonResponse({ detail: "upstream down" }, 503);
		await assert.rejects(search(searchArgs({ provider: "tavily" }), KEYS, fetchFn), (error: unknown) => {
			assert.ok(error instanceof WebError);
			assert.equal(error.kind, "upstream");
			assert.equal(error.retryable, true);
			return true;
		});
	});

	it("says which variable to set when the key is missing", async () => {
		const fetchFn: FetchLike = async () => jsonResponse({});
		await assert.rejects(search(searchArgs({ provider: "tavily" }), {}, fetchFn), /TAVILY_API_KEY/);
	});

	it("refuses a key the provider rejects, naming the variable", async () => {
		const fetchFn: FetchLike = async () => jsonResponse({ detail: "Invalid API key" }, 401);
		await assert.rejects(
			search(searchArgs({ provider: "tavily" }), KEYS, fetchFn),
			/Tavily refused the API key.*TAVILY_API_KEY/,
		);
	});
});

describe("fetchPages", () => {
	it("extracts with Tavily and reconciles documents and failures in the requested order", async () => {
		const fetchFn: FetchLike = async (url, init) => {
			assert.equal(url, "https://api.tavily.com/extract");
			const body = JSON.parse(String(init?.body));
			assert.deepEqual(body.urls, ["https://example.com/a", "https://example.com/b"]);
			return jsonResponse({
				results: [{ url: "https://example.com/a/", title: "A", raw_content: "# A\nBody" }],
				failed_results: [{ url: "https://example.com/b", error: "not found" }],
			});
		};
		const answer = await fetchPages(
			fetchArgs({ urls: ["https://example.com/a", "https://example.com/b"] }),
			KEYS,
			fetchFn,
		);
		assert.equal(answer.provider, "tavily");
		assert.deepEqual(
			answer.documents.map((document) => [document.url, document.title, document.content]),
			[["https://example.com/a", "A", "# A\nBody"]],
		);
		assert.deepEqual(answer.failures, [{ url: "https://example.com/b", error: "not found" }]);
	});

	it("clips a page at maxCharacters and marks it truncated", async () => {
		const fetchFn: FetchLike = async () =>
			jsonResponse({ results: [{ url: "https://example.com/a", title: "A", raw_content: "x".repeat(2_000) }] });
		const answer = await fetchPages(fetchArgs({ maxCharacters: 1_000 }), KEYS, fetchFn);
		assert.equal(answer.documents[0]?.content.length, 1_000);
		assert.equal(answer.documents[0]?.truncated, true);
	});

	it("reads Exa contents and its statuses", async () => {
		const fetchFn: FetchLike = async (url, init) => {
			assert.equal(url, "https://api.exa.ai/contents");
			const body = JSON.parse(String(init?.body));
			assert.deepEqual(body.urls, ["https://example.com/a", "https://example.com/b"]);
			return jsonResponse({
				results: [{ url: "https://example.com/a", title: "A", text: "Exa body", author: "Ann" }],
				statuses: [
					{ id: "https://example.com/a", status: "success" },
					{
						id: "https://example.com/b",
						status: "error",
						error: { tag: "SOURCE_NOT_AVAILABLE", httpStatusCode: 404 },
					},
				],
			});
		};
		const answer = await fetchPages(
			fetchArgs({ provider: "exa", urls: ["https://example.com/a", "https://example.com/b"] }),
			KEYS,
			fetchFn,
		);
		assert.equal(answer.provider, "exa");
		assert.equal(answer.documents[0]?.content, "Exa body");
		assert.equal(answer.documents[0]?.author, "Ann");
		assert.deepEqual(answer.failures, [{ url: "https://example.com/b", error: "SOURCE_NOT_AVAILABLE" }]);
	});

	it("falls back to Exa when Tavily gets nothing under auto", async () => {
		const fetchFn: FetchLike = async (url) =>
			url.includes("tavily")
				? jsonResponse({ results: [], failed_results: [{ url: "https://example.com/a", error: "timeout" }] })
				: jsonResponse({ results: [{ url: "https://example.com/a", title: "A", text: "Exa body" }], statuses: [] });
		const answer = await fetchPages(fetchArgs(), KEYS, fetchFn);
		assert.equal(answer.provider, "exa");
		assert.equal(answer.documents[0]?.content, "Exa body");
	});
});
