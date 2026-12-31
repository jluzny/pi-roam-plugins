// Pure: the three usage readers and what their answers mean, with a stand-in fetch and time.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type EpochMs,
	epochOf,
	PluginError,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { builtInKindOf, type ProviderId } from "@earendil-works/pi-roam/v1/providers";
import {
	codexAccountId,
	evaluateUsage,
	type FetchLike,
	type LiveLookup,
	type LiveProviderRef,
	readClaudeUsage,
	readCodexUsage,
	readOpenCodeGoUsage,
	readProviderUsage,
	readProviderUsageReport,
	USER_AGENT,
	windowsReading,
} from "../plugin/usage.ts";

const NOW = epochOf(Date.parse("2026-01-01T00:00:00Z"));
const HOUR = 60 * 60 * 1000;
const plus = (ms: number): EpochMs => epochOf(NOW + ms);

type Call = { readonly url: string; readonly init: RequestInit };
function fake(answer: (call: Call) => Response | Promise<Response>): { fetch: FetchLike; calls: Call[] } {
	const calls: Call[] = [];
	const fetch: FetchLike = async (url, init) => {
		const call = { url, init };
		calls.push(call);
		return answer(call);
	};
	return { fetch, calls };
}

const json = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const headersOf = (init: RequestInit): Record<string, string> =>
	Object.fromEntries(new Headers(init.headers).entries());

describe("the live provider path", () => {
	const provider = "provider-1" as ProviderId;
	const claudeKind = builtInKindOf("anthropic")!.name;
	const goKind = builtInKindOf("opencode-go")!.name;

	it("goes kind -> authorize -> Claude reader with the stand-in fetch", async () => {
		const reset = new Date(plus(HOUR)).toISOString();
		const mock = fake(() => json({ limits: [{ kind: "weekly_all", percent: 100, resets_at: reset, scope: null }] }));
		let held = 0;
		let released = 0;
		let authorized = 0;
		const lookup: LiveLookup = {
			kindOf: async (asked) => {
				assert.equal(asked, provider);
				return claudeKind;
			},
			hold: async (asked) => {
				assert.equal(asked, provider);
				held++;
				return {
					info: { value: { status: "signedIn", method: "oauth" } },
					authorize: async (args, ctx) => {
						authorized++;
						assert.deepEqual(args, {});
						assert.equal(ctx, context);
						return { auth: { apiKey: "claude-access" } };
					},
					release: () => {
						released++;
					},
				};
			},
		};
		const usage = await readProviderUsage({
			provider,
			now: NOW,
			fetch: mock.fetch,
			context,
			lookup,
		});
		assert.deepEqual(usage, { kind: "windows", windows: [{ percent: 100, reset, scope: null }] });
		assert.deepEqual(evaluateUsage(usage, "claude-sonnet-5-5", NOW), { kind: "closed", resetAt: plus(HOUR) });
		assert.deepEqual([held, authorized, released], [1, 1, 1]);
		assert.equal(mock.calls[0]?.url, "https://api.anthropic.com/api/oauth/usage");
		assert.equal(headersOf(mock.calls[0]!.init).authorization, "Bearer claude-access");
	});

	it("stops waiting when its context aborts while finding or holding the provider", async () => {
		for (const where of ["kind", "hold"] as const) {
			const controller = new AbortController();
			const hanging = new Promise<never>(() => {});
			const held: LiveProviderRef = {
				info: { value: { status: "signedIn", method: "oauth" } },
				authorize: async () => ({ auth: { apiKey: "key" } }),
				release: () => {},
			};
			const call = readProviderUsage({
				provider,
				now: NOW,
				fetch: fake(() => json({})).fetch,
				context: withAbortSignal(controller.signal, context),
				lookup: {
					kindOf: async () => (where === "kind" ? hanging : claudeKind),
					hold: async () => (where === "hold" ? hanging : held),
				},
			});
			const timer = setTimeout(() => controller.abort(), 20);
			try {
				const outcome = await Promise.race([
					call.then(
						() => "finished" as const,
						() => "aborted" as const,
					),
					new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 300)),
				]);
				assert.equal(outcome, "aborted", `the provider lookup (${where}) stops when its context aborts`);
			} finally {
				clearTimeout(timer);
			}
		}
	});

	it("uses the right sign-in and refuses a custom base URL before any fetch", async () => {
		const mock = fake(() =>
			json({ usage: { rolling: { percent: 100, resetsAt: new Date(plus(HOUR)).toISOString() } } }),
		);
		let released = 0;
		const usage = await readProviderUsage({
			provider,
			now: NOW,
			fetch: mock.fetch,
			context,
			lookup: {
				kindOf: async () => goKind,
				hold: async () => ({
					info: { value: { status: "signedIn", method: "api_key" } },
					authorize: async () => ({ auth: { apiKey: "go-key" } }),
					release: () => {
						released++;
					},
				}),
			},
		});
		assert.deepEqual(usage, {
			kind: "windows",
			windows: [{ percent: 100, blocked: false, reset: new Date(plus(HOUR)).toISOString(), span: "fiveHour" }],
		});
		assert.equal(mock.calls[0]?.url, "https://opencode.ai/zen/go/v1/usage");
		assert.equal(headersOf(mock.calls[0]!.init).authorization, "Bearer go-key");
		assert.equal(released, 1);

		let authorizes = 0;
		const wrongMethod = await readProviderUsage({
			provider,
			now: NOW,
			fetch: mock.fetch,
			context,
			lookup: {
				kindOf: async () => claudeKind,
				hold: async () => ({
					info: { value: { status: "signedIn", method: "api_key" } },
					authorize: async () => {
						authorizes++;
						return { auth: { apiKey: "wrong" } };
					},
					release: () => {},
				}),
			},
		});
		assert.deepEqual(wrongMethod, { kind: "none" });
		assert.equal(authorizes, 0);

		const calls = mock.calls.length;
		const custom = await readProviderUsage({
			provider,
			now: NOW,
			fetch: mock.fetch,
			context,
			lookup: {
				kindOf: async () => claudeKind,
				hold: async () => ({
					info: { value: { status: "signedIn", method: "oauth" } },
					authorize: async () => ({ auth: { apiKey: "token", baseUrl: "https://example.test" } }),
					release: () => {},
				}),
			},
		});
		assert.deepEqual(custom, { kind: "none" });
		assert.equal(mock.calls.length, calls, "no reader fetch for a custom base URL");
	});
});

describe("windows", () => {
	it("takes the latest reset of several spent windows", () => {
		const answer = windowsReading(
			[
				{ percent: 100, reset: Math.floor(plus(HOUR) / 1000) },
				{ percent: 100, reset: new Date(plus(3 * HOUR)).toISOString() },
				{ percent: 99.9, reset: new Date(plus(20 * HOUR)).toISOString() },
			],
			NOW,
		);
		assert.deepEqual(answer, { kind: "closed", resetAt: plus(3 * HOUR) });
	});

	it("is closed with no reset when any spent window has none", () => {
		const answer = windowsReading(
			[{ percent: 100, reset: new Date(plus(HOUR)).toISOString() }, { blocked: true }],
			NOW,
		);
		assert.deepEqual(answer, { kind: "closed" });
	});

	it("counts a window whose reset has passed as open", () => {
		assert.deepEqual(windowsReading([{ percent: 100, reset: Math.floor(plus(-HOUR) / 1000) }], NOW), {
			kind: "open",
		});
		assert.deepEqual(windowsReading([{ blocked: true, percent: 50, reset: plus(-1) }], NOW), { kind: "open" });
	});

	it("never reads an unusable window as open, and an unusable one marked blocked never counts as open", () => {
		assert.deepEqual(windowsReading([{ percent: "high" }, { percent: 10 }], NOW), { kind: "unknown" });
		assert.deepEqual(windowsReading([{ percent: null, blocked: false }, { percent: 10 }], NOW), { kind: "unknown" });
		// Marked blocked without a usable percent: never open, even with a past reset.
		assert.deepEqual(windowsReading([{ blocked: true, reset: plus(-1) }], NOW), { kind: "closed" });
		assert.deepEqual(windowsReading([{ blocked: true, reset: plus(HOUR) }], NOW), {
			kind: "closed",
			resetAt: plus(HOUR),
		});
		assert.deepEqual(windowsReading([{ blocked: true }, { percent: 10 }], NOW), { kind: "closed" });
	});

	it("is open below 100%, and unknown with no windows or none usable", () => {
		assert.deepEqual(windowsReading([{ percent: 99.9 }], NOW), { kind: "open" });
		assert.deepEqual(windowsReading([], NOW), { kind: "unknown" });
		assert.deepEqual(windowsReading([{ percent: "high" }], NOW), { kind: "unknown" });
		assert.deepEqual(windowsReading([{ percent: Number.NaN }], NOW), { kind: "unknown" });
		assert.deepEqual(windowsReading([{}, { percent: null }], NOW), { kind: "unknown" });
		assert.deepEqual(windowsReading([{ percent: 100, reset: plus(40 * 24 * HOUR) }], NOW), { kind: "closed" });
	});
});

describe("Claude", () => {
	const auth = { access: "token", model: "claude-sonnet-5-5", now: NOW, fetch: undefined as unknown as FetchLike };

	it("reads limits, ignores extra usage and even another model's spent window", async () => {
		const fakeFetch = fake(() =>
			json({
				limits: [
					{ kind: "session", percent: 50 },
					{ kind: "extra_usage", percent: 100 },
					{
						kind: "weekly_scoped",
						percent: 100,
						resets_at: new Date(plus(2 * HOUR)).toISOString(),
						scope: { model: { display_name: "Opus" } },
					},
					{
						kind: "weekly_scoped",
						percent: 100,
						resets_at: new Date(plus(HOUR)).toISOString(),
						scope: { model: { display_name: "Claude Sonnet 5.5" } },
					},
				],
			}),
		);
		const answer = await readClaudeUsage({ ...auth, fetch: fakeFetch.fetch });
		assert.deepEqual(answer, { kind: "closed", resetAt: plus(HOUR) });
		const [call] = fakeFetch.calls;
		assert.equal(call?.url, "https://api.anthropic.com/api/oauth/usage");
		assert.equal(call?.init.redirect, "error");
		const headers = headersOf(call!.init);
		assert.deepEqual(
			{
				authorization: headers.authorization,
				version: headers["anthropic-version"],
				beta: headers["anthropic-beta"],
				ua: headers["user-agent"],
			},
			{ authorization: "Bearer token", version: "2023-06-01", beta: "oauth-2025-04-20", ua: USER_AGENT },
		);
	});

	it("treats a null scope as unscoped and null windows as absent", async () => {
		const spent = fake(() =>
			json({
				limits: [
					{ kind: "session", percent: 100, resets_at: new Date(plus(2 * HOUR)).toISOString(), scope: null },
					{ kind: "weekly_all", percent: 100, resets_at: new Date(plus(5 * HOUR)).toISOString(), scope: null },
				],
			}),
		);
		assert.deepEqual(await readClaudeUsage({ ...auth, fetch: spent.fetch }), {
			kind: "closed",
			resetAt: plus(5 * HOUR),
		});
		const open = fake(() =>
			json({
				limits: [{ kind: "session", percent: 10, resets_at: new Date(plus(HOUR)).toISOString(), scope: null }],
			}),
		);
		assert.deepEqual(await readClaudeUsage({ ...auth, fetch: open.fetch }), { kind: "open" });
		const legacy = fake(() =>
			json({
				five_hour: null,
				seven_day: { utilization: 100, resets_at: new Date(plus(4 * HOUR)).toISOString() },
				seven_day_opus: null,
			}),
		);
		assert.deepEqual(await readClaudeUsage({ ...auth, fetch: legacy.fetch }), {
			kind: "closed",
			resetAt: plus(4 * HOUR),
		});
	});

	it("passes an unusable window through and is unknown when none is usable", async () => {
		const mixed = fake(() =>
			json({
				limits: [
					{ kind: "session", percent: null },
					{ kind: "weekly_scoped", percent: 20, resets_at: new Date(plus(HOUR)).toISOString() },
				],
			}),
		);
		assert.deepEqual(await readClaudeUsage({ ...auth, fetch: mixed.fetch }), { kind: "unknown" });
		const unusable = fake(() =>
			json({
				limits: [{ kind: "session", percent: "x" }, { kind: "mystery_kind", percent: 50 }, "not a window"],
			}),
		);
		assert.deepEqual(await readClaudeUsage({ ...auth, fetch: unusable.fetch }), { kind: "unknown" });
	});

	it("keeps an unknown kind at 100% as a limit and never reads an unusable window as open", async () => {
		const reset = new Date(plus(2 * HOUR)).toISOString();
		const session = { kind: "session", percent: 20, resets_at: reset };
		const unknownSpent = fake(() =>
			json({
				limits: [session, { kind: "monthly_all", percent: 100, resets_at: reset }],
			}),
		);
		assert.deepEqual(await readClaudeUsage({ ...auth, fetch: unknownSpent.fetch }), {
			kind: "closed",
			resetAt: plus(2 * HOUR),
		});
		const unusableWeekly = fake(() =>
			json({
				limits: [session, { kind: "weekly_all", percent: null, resets_at: reset }],
			}),
		);
		assert.deepEqual(await readClaudeUsage({ ...auth, fetch: unusableWeekly.fetch }), { kind: "unknown" });
	});

	it("cannot tell an unlabelled spent scope from its own: unknown", async () => {
		const { fetch } = fake(() => json({ limits: [{ kind: "weekly_scoped", percent: 100, scope: {} }] }));
		assert.deepEqual(await readClaudeUsage({ ...auth, fetch }), { kind: "unknown" });
	});

	it("reads the older per-window fields, only its own model family", async () => {
		const sonnet = fake(() =>
			json({
				five_hour: { utilization: 50 },
				seven_day: { utilization: 100, resets_at: new Date(plus(4 * HOUR)).toISOString() },
				seven_day_opus: { utilization: 100, resets_at: new Date(plus(9 * HOUR)).toISOString() },
			}),
		);
		assert.deepEqual(await readClaudeUsage({ ...auth, fetch: sonnet.fetch }), {
			kind: "closed",
			resetAt: plus(4 * HOUR),
		});
		const opus = fake(() =>
			json({ seven_day_opus: { utilization: 100, resets_at: new Date(plus(9 * HOUR)).toISOString() } }),
		);
		assert.deepEqual(await readClaudeUsage({ ...auth, model: "claude-opus-5", fetch: opus.fetch }), {
			kind: "closed",
			resetAt: plus(9 * HOUR),
		});
	});

	it("says unknown on refusals, malformed answers and oversized bodies", async () => {
		for (const response of [
			() => json({ error: "denied" }, 401),
			() => new Response("not json", { status: 200 }),
			() => json(["array"]),
			() => new Response("x".repeat(65_537), { status: 200 }),
			() => Promise.reject(new Error("network")),
		]) {
			const { fetch } = fake(response as () => Response);
			assert.deepEqual(await readClaudeUsage({ ...auth, fetch }), { kind: "unknown" });
		}
	});
});

describe("OpenCode Go", () => {
	it("reads rolling, weekly and monthly, a rate-limited mark counting as spent", async () => {
		const mock = fake(() =>
			json({
				usage: {
					rolling: { status: "rate-limited", percent: 31.4, resetsAt: new Date(plus(HOUR)).toISOString() },
					weekly: { status: "active", percent: 100, resetsAt: Math.floor(plus(3 * HOUR) / 1000) },
				},
			}),
		);
		const answer = await readOpenCodeGoUsage({ apiKey: "key", now: NOW, fetch: mock.fetch });
		assert.deepEqual(answer, { kind: "closed", resetAt: plus(3 * HOUR) });
		assert.equal(mock.calls[0]?.url, "https://opencode.ai/zen/go/v1/usage");
		assert.equal(headersOf(mock.calls[0]!.init).authorization, "Bearer key");
	});

	it("treats null windows as absent", async () => {
		const mock = fake(() =>
			json({
				usage: {
					rolling: { percent: 20 },
					weekly: null,
					monthly: { percent: 100, resetsAt: new Date(plus(4 * HOUR)).toISOString() },
				},
			}),
		);
		assert.deepEqual(await readOpenCodeGoUsage({ apiKey: "key", now: NOW, fetch: mock.fetch }), {
			kind: "closed",
			resetAt: plus(4 * HOUR),
		});
	});

	it("never treats an unusable or blocked window as open, and is unknown with none usable", async () => {
		const past = new Date(plus(-HOUR)).toISOString();
		const blocked = fake(() =>
			json({
				usage: {
					rolling: { status: "rate-limited", percent: null, resetsAt: past },
					weekly: { percent: 20, resetsAt: new Date(plus(HOUR)).toISOString() },
				},
			}),
		);
		assert.deepEqual(await readOpenCodeGoUsage({ apiKey: "key", now: NOW, fetch: blocked.fetch }), {
			kind: "closed",
		});
		const none = fake(() => json({ usage: { rolling: { percent: null }, monthly: {}, weekly: "x" } }));
		assert.deepEqual(await readOpenCodeGoUsage({ apiKey: "key", now: NOW, fetch: none.fetch }), {
			kind: "unknown",
		});
	});

	it("never reads an unusable window as open", async () => {
		const reset = new Date(plus(HOUR)).toISOString();
		const mock = fake(() =>
			json({
				usage: {
					rolling: { percent: null, resetsAt: reset },
					weekly: { percent: 20, resetsAt: reset },
				},
			}),
		);
		assert.deepEqual(await readOpenCodeGoUsage({ apiKey: "key", now: NOW, fetch: mock.fetch }), {
			kind: "unknown",
		});
	});

	it("is unknown for refusal and malformed usage", async () => {
		for (const response of [
			() => json({ usage: { rolling: { percent: "x" } } }),
			() => json({}),
			() => json({ error: "no" }, 403),
		]) {
			const { fetch } = fake(response);
			assert.deepEqual(await readOpenCodeGoUsage({ apiKey: "key", now: NOW, fetch }), { kind: "unknown" });
		}
	});
});

describe("Codex", () => {
	const claim = (payload: unknown) => `h.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.s`;
	const access = claim({ "https://api.openai.com/auth": { chatgpt_account_id: "acct-1" } });

	it("takes the account id from the token's claim and sends it", async () => {
		assert.equal(codexAccountId(access), "acct-1");
		assert.equal(codexAccountId("not-a-jwt"), undefined);
		const mock = fake(() =>
			json({
				rate_limit: {
					primary_window: { used_percent: 100, reset_at: Math.floor(plus(HOUR) / 1000) },
					secondary_window: { used_percent: 100, reset_at: Math.floor(plus(2 * HOUR) / 1000) },
				},
			}),
		);
		const answer = await readCodexUsage({ access, now: NOW, fetch: mock.fetch });
		assert.deepEqual(answer, { kind: "closed", resetAt: plus(2 * HOUR) });
		assert.equal(mock.calls[0]?.url, "https://chatgpt.com/backend-api/wham/usage");
		const headers = headersOf(mock.calls[0]!.init);
		assert.deepEqual([headers.authorization, headers["chatgpt-account-id"]], [`Bearer ${access}`, "acct-1"]);
	});

	it("treats a null window as absent", async () => {
		const mock = fake(() =>
			json({
				rate_limit: {
					primary_window: { used_percent: 100, reset_at: Math.floor(plus(HOUR) / 1000) },
					secondary_window: null,
				},
			}),
		);
		assert.deepEqual(await readCodexUsage({ access, now: NOW, fetch: mock.fetch }), {
			kind: "closed",
			resetAt: plus(HOUR),
		});
	});

	it("never reads an unusable window as open", async () => {
		const reset = Math.floor(plus(HOUR) / 1000);
		const mock = fake(() =>
			json({
				rate_limit: {
					primary_window: { used_percent: "100", reset_at: reset },
					secondary_window: { used_percent: 20, reset_at: reset },
				},
			}),
		);
		assert.deepEqual(await readCodexUsage({ access, now: NOW, fetch: mock.fetch }), { kind: "unknown" });
	});

	it("says unknown without an account id, and for malformed answers", async () => {
		const { fetch, calls } = fake(() => json({}));
		assert.deepEqual(await readCodexUsage({ access: "no-claim", now: NOW, fetch }), { kind: "unknown" });
		assert.equal(calls.length, 0);
		const bad = fake(() => json({ rate_limit: { primary_window: "x" } }));
		assert.deepEqual(await readCodexUsage({ access, now: NOW, fetch: bad.fetch }), { kind: "unknown" });
	});
});

describe("reports for the settings page", () => {
	const provider = "provider-report" as ProviderId;
	const claudeKind = builtInKindOf("anthropic")!.name;
	const goKind = builtInKindOf("opencode-go")!.name;
	const reportLookup = (
		info: { status: string; method: string },
		auth: { apiKey?: string; baseUrl?: string } = { apiKey: "secret-token" },
	): LiveLookup => ({
		kindOf: async () => claudeKind,
		hold: async () => ({
			info: { value: info },
			authorize: async () => ({ auth }),
			release: () => {},
		}),
	});

	it("reports a refusal with its HTTP status and never the body or token", async () => {
		const mock = fake(() => new Response("private-error-body", { status: 429 }));
		const out = await readProviderUsageReport({
			provider,
			now: NOW,
			fetch: mock.fetch,
			context,
			lookup: reportLookup({ status: "signedIn", method: "oauth" }),
		});
		assert.deepEqual(out, { usage: { kind: "unknown" }, problem: { kind: "refused", status: 429 } });
		const shown = JSON.stringify(out);
		assert.doesNotMatch(shown, /private-error-body|secret-token/);
	});

	it("tells a timeout, a non-JSON or oversized answer, no limits and a plain refusal apart", async () => {
		const timeout = await readProviderUsageReport({
			provider,
			now: NOW,
			fetch: async () => {
				throw new DOMException("timed out", "TimeoutError");
			},
			context,
			lookup: reportLookup({ status: "signedIn", method: "oauth" }),
		});
		assert.deepEqual(timeout, { usage: { kind: "unknown" }, problem: { kind: "timedOut" } });
		for (const [response, problem] of [
			[() => new Response("not json", { status: 200 }), { kind: "notJson" }],
			[() => json(["array"]), { kind: "notJson" }],
			[() => json({}), { kind: "noLimits", fields: [] }],
			[() => new Response("x".repeat(65_537), { status: 200 }), { kind: "tooLarge" }],
		] as const) {
			const out = await readProviderUsageReport({
				provider,
				now: NOW,
				fetch: fake(response as () => Response).fetch,
				context,
				lookup: reportLookup({ status: "signedIn", method: "oauth" }),
			});
			assert.deepEqual(out, { usage: { kind: "unknown" }, problem });
		}
		const refused = await readProviderUsageReport({
			provider,
			now: NOW,
			fetch: async () => {
				throw new TypeError("fetch failed");
			},
			context,
			lookup: reportLookup({ status: "signedIn", method: "oauth" }),
		});
		assert.deepEqual(refused, { usage: { kind: "unknown" }, problem: { kind: "refused" } });
	});

	it("names the answer's top-level fields for no known limits, sanitized and capped, never values", async () => {
		const answer: Record<string, unknown> = {
			alpha_key: "private-value",
			"beta-key!": "another-value",
			"!": "dropped name",
			["x".repeat(60)]: "long-name-value",
		};
		for (let i = 0; i < 12; i++) answer[`n${i}`] = i;
		const out = await readProviderUsageReport({
			provider,
			now: NOW,
			fetch: fake(() => json(answer)).fetch,
			context,
			lookup: reportLookup({ status: "signedIn", method: "oauth" }),
		});
		const expected = ["alpha_key", "betakey", "x".repeat(40), ...Array.from({ length: 9 }, (_, i) => `n${i}`)];
		assert.deepEqual(out, { usage: { kind: "unknown" }, problem: { kind: "noLimits", fields: expected } });
		assert.doesNotMatch(JSON.stringify(out), /private-value|another-value|long-name-value/);
		const noLimits = await readProviderUsageReport({
			provider,
			now: NOW,
			fetch: fake(() =>
				json({
					limits: [
						{ kind: "session", percent: null },
						{ kind: "mystery_kind", percent: 50 },
					],
					error: "secret-error-body",
				}),
			).fetch,
			context,
			lookup: reportLookup({ status: "signedIn", method: "oauth" }),
		});
		assert.deepEqual(noLimits, {
			usage: { kind: "unknown" },
			problem: { kind: "noLimits", fields: ["limits", "error"] },
		});
		assert.doesNotMatch(JSON.stringify(noLimits), /secret-error-body|secret-token/);
	});

	it("reports a provider it couldn't open or gave no Use, and skips blocked or unusable windows safely", async () => {
		const kindError = await readProviderUsageReport({
			provider,
			now: NOW,
			fetch: fake(() => json({})).fetch,
			context,
			lookup: {
				kindOf: async () => {
					throw new Error("kind read failed");
				},
				hold: async () => {
					throw new Error("never held");
				},
			},
		});
		assert.deepEqual(kindError, { usage: { kind: "unknown" }, problem: { kind: "couldntOpen" } });
		const holdError = await readProviderUsageReport({
			provider,
			now: NOW,
			fetch: fake(() => json({})).fetch,
			context,
			lookup: {
				kindOf: async () => claudeKind,
				hold: async () => {
					throw new Error("forbidden");
				},
			},
		});
		assert.deepEqual(holdError, { usage: { kind: "unknown" }, problem: { kind: "couldntOpen" } });
		let calls = 0;
		const noUse = await readProviderUsageReport({
			provider,
			now: NOW,
			fetch: async () => {
				calls++;
				return json({});
			},
			context,
			lookup: {
				kindOf: async () => claudeKind,
				hold: async () => ({
					info: { value: { status: "signedIn", method: "oauth" } },
					release: () => {},
				}),
			},
		});
		assert.deepEqual(noUse, { usage: { kind: "unknown" }, problem: { kind: "couldntOpen" } });
		assert.equal(calls, 0);
		const goUnusable = await readProviderUsageReport({
			provider: "provider-go-report" as ProviderId,
			now: NOW,
			fetch: fake(() =>
				json({
					usage: {
						rolling: { status: "rate-limited", percent: null, resetsAt: new Date(plus(-HOUR)).toISOString() },
						weekly: { percent: 20, resetsAt: new Date(plus(HOUR)).toISOString() },
					},
				}),
			).fetch,
			context,
			lookup: {
				kindOf: async () => goKind,
				hold: async () => ({
					info: { value: { status: "signedIn", method: "api_key" } },
					authorize: async () => ({ auth: { apiKey: "go-secret-token" } }),
					release: () => {},
				}),
			},
		});
		assert.equal(goUnusable.problem, undefined);
		const windows = goUnusable.usage.kind === "windows" ? goUnusable.usage.windows : [];
		assert.deepEqual(
			windows.map((window) => ({ label: window.label, percent: window.percent, blocked: window.blocked })),
			[
				{ label: "rolling", percent: undefined, blocked: true },
				{ label: "weekly", percent: 20, blocked: false },
			],
		);
		assert.deepEqual(evaluateUsage(goUnusable.usage, "", NOW), { kind: "closed" });
	});

	it("reports a failed sign-in refresh as not signed in, and another Pi refusal with its own code", async () => {
		const refresh = await readProviderUsageReport({
			provider,
			now: NOW,
			fetch: fake(() => json({})).fetch,
			context,
			lookup: {
				...reportLookup({ status: "signedIn", method: "oauth" }),
				hold: async () => ({
					info: { value: { status: "signedIn", method: "oauth" } },
					authorize: async () => {
						throw new PluginError("pi.providers.sign-in-again", "providers: needs a sign-in again");
					},
					release: () => {},
				}),
			},
		});
		assert.deepEqual(refresh, { usage: { kind: "unknown" }, problem: { kind: "notSignedIn" } });
		const failed = await readProviderUsageReport({
			provider,
			now: NOW,
			fetch: fake(() => json({})).fetch,
			context,
			lookup: {
				...reportLookup({ status: "signedIn", method: "oauth" }),
				hold: async () => ({
					info: { value: { status: "signedIn", method: "oauth" } },
					authorize: async () => {
						throw new PluginError("pi.providers.auth-failed", "providers: its request auth failed");
					},
					release: () => {},
				}),
			},
		});
		assert.deepEqual(failed, {
			usage: { kind: "unknown" },
			problem: { kind: "piRefused", code: "pi.providers.auth-failed" },
		});
		const needsModel = await readProviderUsageReport({
			provider,
			now: NOW,
			fetch: fake(() => json({})).fetch,
			context,
			lookup: {
				...reportLookup({ status: "signedIn", method: "oauth" }),
				hold: async () => ({
					info: { value: { status: "signedIn", method: "oauth" } },
					authorize: async () => {
						throw new PluginError("pi.providers.needs-model", "providers: needs-model");
					},
					release: () => {},
				}),
			},
		});
		assert.deepEqual(needsModel, {
			usage: { kind: "unknown" },
			problem: { kind: "piRefused", code: "pi.providers.needs-model" },
		});
		const other = await readProviderUsageReport({
			provider,
			now: NOW,
			fetch: fake(() => json({})).fetch,
			context,
			lookup: {
				...reportLookup({ status: "signedIn", method: "oauth" }),
				hold: async () => ({
					info: { value: { status: "signedIn", method: "oauth" } },
					authorize: async () => {
						throw new TypeError("not a PluginError");
					},
					release: () => {},
				}),
			},
		});
		assert.deepEqual(other, { usage: { kind: "unknown" }, problem: { kind: "couldntOpen" } });
	});

	it("reports a sign-in that is gone and a custom address, without fetching", async () => {
		let calls = 0;
		const fetch: FetchLike = async () => {
			calls++;
			return json({});
		};
		const signedOut = await readProviderUsageReport({
			provider,
			now: NOW,
			fetch,
			context,
			lookup: reportLookup({ status: "signInAgain", method: "oauth" }),
		});
		assert.deepEqual(signedOut, { usage: { kind: "unknown" }, problem: { kind: "notSignedIn" } });
		const custom = await readProviderUsageReport({
			provider,
			now: NOW,
			fetch,
			context,
			lookup: reportLookup(
				{ status: "signedIn", method: "oauth" },
				{ apiKey: "key", baseUrl: "https://example.test" },
			),
		});
		assert.deepEqual(custom, { usage: { kind: "none" }, problem: { kind: "customAddress" } });
		assert.equal(calls, 0);
	});

	it("labels the windows it read for people", async () => {
		const reset = new Date(plus(HOUR)).toISOString();
		const mock = fake(() =>
			json({
				limits: [
					{ kind: "five_hour", percent: 43, resets_at: reset },
					{ kind: "seven_day", percent: 61, resets_at: reset },
					{ kind: "weekly_scoped", percent: 40, resets_at: reset, scope: { model: { display_name: "Opus" } } },
					{ kind: "weekly_scoped", percent: 20, resets_at: reset, scope: {} },
				],
			}),
		);
		const out = await readProviderUsageReport({
			provider,
			now: NOW,
			fetch: mock.fetch,
			context,
			lookup: reportLookup({ status: "signedIn", method: "oauth" }),
		});
		assert.equal(out.problem, undefined);
		assert.equal(out.usage.kind, "windows");
		const windows = out.usage.kind === "windows" ? out.usage.windows : [];
		assert.deepEqual(
			windows.map((window) => ({ label: window.label, percent: window.percent, reset: window.reset })),
			[
				{ label: "5-hour limit", percent: 43, reset },
				{ label: "weekly", percent: 61, reset },
				{ label: "Opus weekly", percent: 40, reset },
				{ label: "one model's weekly", percent: 20, reset },
			],
		);
	});
});
