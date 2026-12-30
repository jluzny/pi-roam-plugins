// Pure: what a failed run's text is, and the reset time it states.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type EpochMs, epochOf } from "@earendil-works/pi-roam/v1";
import { classify, statedReset, troubleCause } from "../plugin/classify.ts";

const NOW = epochOf(Date.parse("2026-01-01T00:00:00Z"));
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const plus = (ms: number): EpochMs => epochOf(NOW + ms);

describe("limits, overloads and never", () => {
	it("takes the real Claude and Go limit texts as limits", () => {
		const claude = classify(
			'400 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit."}}',
			"anthropic",
			NOW,
		);
		assert.deepEqual(claude, { verdict: "limit" });
		const go = classify(
			"429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly, resets in 18d 12h. Use balance to continue.",
			"opencode-go",
			NOW,
		);
		assert.deepEqual(go, { verdict: "limit", resetAt: plus(18 * DAY + 13 * HOUR) });
		assert.deepEqual(
			classify(
				'429 {"type":"error","error":{"type":"rate_limit_error","message":"Rate limit exceeded. Please try again later."}}',
				"opencode-go",
				NOW,
			),
			{ verdict: "limit" },
		);
	});

	it("reads overloads before the rate-limit words they may carry", () => {
		assert.deepEqual(
			classify(
				"The model is temporarily at capacity upstream. This is not your API key's rate limit.",
				"compatible",
				NOW,
			),
			{ verdict: "overload" },
		);
		assert.deepEqual(classify("HTTP 529 from the gateway", "openai", NOW), { verdict: "overload" });
	});

	it("never resumes billing, credit or sign-in problems", () => {
		for (const [text, provider] of [
			[
				'404 {"error":{"code":"insufficient_credits_for_paid_model","message":"Your balance is too low."}}',
				"compatible",
			],
			["402 Payment Required: insufficient credits", "compatible"],
			["This model requires available credits", "radius"],
			["invalid api key", "anthropic"],
			["context window exceeded", "anthropic"],
			["You have exceeded your spend limit", "openai"],
			['{"code":"enforced_spend_limit_reached"}', "radius"],
			["subscription_sharing_workplace_individual_usage_limit_exceeded", "openai"],
			["HTTP status 403 forbidden", "compatible"],
			["quota exceeded and billing", "compatible"],
		] as const) {
			assert.equal(classify(text, provider, NOW).verdict, "never", text);
		}
	});

	it("does not take a billing link in a rate-limit text as a billing problem", () => {
		assert.equal(
			classify(
				"Rate limit reached for gpt-4. Please visit https://platform.openai.com/account/billing to manage your plan.",
				"openai",
				NOW,
			).verdict,
			"limit",
		);
		assert.equal(classify("429 rate_limit_error: see /settings/billing", "openai", NOW).verdict, "limit");
		assert.equal(classify("billing is disabled", "openai", NOW).verdict, "never");
	});

	it("takes the Codex text and its rounded wait", () => {
		const codex = classify("You have hit your ChatGPT usage limit. Try again in ~145 min.", "openai-codex", NOW);
		assert.deepEqual(codex, { verdict: "limit", resetAt: plus(146 * 60 * 1000) });
	});

	it("resumes a Radius text only when it states a future reset", () => {
		const without =
			'402 {"error":{"code":"insufficient_credits_for_paid_model","message":"Your balance is too low."}}';
		assert.equal(classify(without, "radius", NOW).verdict, "never");
		const withReset = `${without} The budget renews; resets at 2026-01-20T00:00:00Z`;
		const answer = classify(withReset, "radius", NOW);
		assert.deepEqual(answer, { verdict: "limit", resetAt: epochOf(Date.parse("2026-01-20T00:00:00Z")) });
		// The same text is no limit for another provider.
		assert.equal(classify(withReset, "compatible", NOW).verdict, "never");
	});

	it("reads generic too-many-requests and standalone statuses", () => {
		assert.equal(classify("429 Too Many Requests", "openai", NOW).verdict, "limit");
		assert.equal(classify("Please try again later (rate_limit)", "openai", NOW).verdict, "limit");
		assert.equal(classify("quota exhausted", "openai", NOW).verdict, "limit");
		assert.equal(classify("HTTP 429", "openai", NOW).verdict, "limit");
		// A status inside a longer number or identifier is no status.
		assert.equal(classify("request 4290 bytes", "openai", NOW).verdict, "never");
		assert.equal(classify("req_429 failed", "openai", NOW).verdict, "never");
		assert.equal(classify("about 1,429 items", "openai", NOW).verdict, "never");
		assert.equal(classify("free tier FreeUsageLimitError", "opencode-go", NOW).verdict, "limit");
		assert.equal(classify("usage_limit_reached", "openai", NOW).verdict, "limit");
		assert.equal(classify("subscription_sharing_usage_limit_exceeded", "openai", NOW).verdict, "limit");
	});
});

describe("a stated reset", () => {
	it("reads resets_at as ISO and as epoch seconds or milliseconds", () => {
		const iso = plus(5 * HOUR);
		assert.equal(statedReset(`{"resets_at":"${new Date(iso).toISOString()}"}`, NOW), iso);
		const seconds = Math.floor((NOW + 2 * HOUR) / 1000);
		assert.equal(statedReset(`"resets_at": ${seconds}`, NOW), epochOf(seconds * 1000));
		const millis = plus(3 * HOUR);
		assert.equal(statedReset(`"resets_at": ${millis}`, NOW), millis);
	});

	it("reads resets_in_seconds, within 32 days", () => {
		assert.equal(statedReset('{"resets_in_seconds":10}', NOW), plus(10_000));
		assert.equal(statedReset('{"resets_in_seconds":900000000}', NOW), undefined);
		assert.equal(statedReset('{"resets_in_seconds":0}', NOW), undefined);
	});

	it("adds one of the smallest unit shown to rounded durations", () => {
		assert.equal(statedReset("resets in 18d 12h", NOW), plus(18 * DAY + 13 * HOUR));
		assert.equal(statedReset("resets in 3h", NOW), plus(4 * HOUR));
		assert.equal(statedReset("Try again in ~145 min.", NOW), plus(146 * 60 * 1000));
		assert.equal(statedReset("try again in 45s", NOW), plus(46_000));
	});

	it("reads an ISO time after resets at or resets on, strictly", () => {
		assert.equal(statedReset("resets at 2026-01-01T01:33:20+01:00", NOW), plus((33 * 60 + 20) * 1000));
		assert.equal(statedReset("resets on 2026-01-02T00:00:00Z", NOW), plus(DAY));
		assert.equal(statedReset("resets at 2026-02-30T00:00:00Z", NOW), undefined);
		assert.equal(statedReset("resets at 2026-01-01T00:00:00", NOW), undefined, "no timezone");
	});

	it("ignores resets already passed or too far ahead", () => {
		assert.equal(statedReset(`{"resets_at":${plus(-1000)}}`, NOW), undefined);
		assert.equal(statedReset(`{"resets_at":"${new Date(NOW - HOUR).toISOString()}"}`, NOW), undefined);
		assert.equal(statedReset(`{"resets_at":${plus(40 * DAY)}}`, NOW), undefined);
	});
});

describe("server errors and dropped connections", () => {
	const TROUBLE: readonly (readonly [string, "connection" | "server"])[] = [
		["503 : Radius organization config lookup failed", "server"],
		["the link closed", "connection"],
		["terminated: Stream closed with error code NGHTTP2_INTERNAL_ERROR (ERR_HTTP2_STREAM_ERROR)", "connection"],
		["Stream ended without finish_reason", "connection"],
		['504: {"type":"server_error","message":"Upstream request failed: Endpoint timed out."}', "server"],
		[
			'503: {"status":503,"code":"usage_window_unavailable","message":"Hermes usage checks are temporarily unavailable. Please try again in a moment."}',
			"server",
		],
		["HTTP 500 internal error", "server"],
		["502 bad gateway", "server"],
		["520 from the edge", "server"],
		["524 gateway timeout", "server"],
		['{"type":"api_error","message":"Unable to complete this request right now."}', "server"],
		["read ECONNRESET", "connection"],
		["connect ETIMEDOUT 203.0.113.10:443", "connection"],
		["getaddrinfo EAI_AGAIN api.example.test", "connection"],
		["getaddrinfo ENOTFOUND api.example.test", "connection"],
		["connect ECONNREFUSED 127.0.0.1:443", "connection"],
		["Error: socket hang up", "connection"],
		["TypeError: fetch failed", "connection"],
		["Error: premature close", "connection"],
	];
	for (const [text, cause] of TROUBLE) {
		it(`resumes: ${text}`, () => {
			const answer = classify(text, "anthropic", NOW);
			assert.deepEqual(answer, { verdict: "trouble" }, text);
			assert.equal(troubleCause(text), cause, text);
		});
	}

	it("keeps 529 an overload as today", () => {
		assert.deepEqual(classify("529 overloaded_error", "anthropic", NOW), { verdict: "overload" });
	});

	it("never resumes a 4xx, policy, context, TLS, cancellation or an unclear text", () => {
		for (const text of [
			"HTTP 400 bad request",
			"HTTP 401 unauthorized",
			"HTTP 402 payment required",
			"HTTP 403 forbidden",
			"HTTP 404 not found",
			"HTTP 413 payload too large",
			"HTTP 422 unprocessable entity",
			"400 context_length_exceeded: maximum context length is 128000 tokens",
			"This prompt is too long for the model's context window",
			"blocked by our content policy",
			"content_filter triggered",
			"invalid_request_error: invalid request",
			"request failed: unable to verify the first certificate",
			"Error: self-signed certificate in certificate chain",
			"CERT_HAS_EXPIRED",
			"ERR_TLS_CERT_ALTNAME_INVALID",
			"Request was aborted",
			"Operation was aborted by user",
			"cancelled by the user",
			"something unexpected broke",
			"HTTP 525",
		] as const)
			assert.equal(classify(text, "anthropic", NOW).verdict, "never", text);
	});

	it("takes status numbers only as standalone statuses", () => {
		for (const text of [
			"req_503 failed",
			"id-500 failed",
			"request 5030 bytes",
			"about 1,504 items",
			"count 503,000 rows",
			"version 1.503",
			"code 4290",
		] as const)
			assert.equal(classify(text, "anthropic", NOW).verdict, "never", text);
	});
});
