// Pure: the three usage readers and what their answers mean, with a stand-in fetch and time.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type EpochMs, epochOf } from "@earendil-works/pi-roam/v1";
import {
	codexAccountId,
	type FetchLike,
	readClaudeUsage,
	readCodexUsage,
	readOpenCodeGoUsage,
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
		assert.deepEqual(windowsReading([{ blocked: true, reset: plus(-1) }], NOW), { kind: "open" });
	});

	it("is open below 100%, unknown with no windows and unknown with malformed ones", () => {
		assert.deepEqual(windowsReading([{ percent: 99.9 }], NOW), { kind: "open" });
		assert.deepEqual(windowsReading([], NOW), { kind: "unknown" });
		assert.deepEqual(windowsReading([{ percent: "high" }], NOW), { kind: "unknown" });
		assert.deepEqual(windowsReading([{ percent: Number.NaN }], NOW), { kind: "unknown" });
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

	it("says unknown without an account id, and for malformed answers", async () => {
		const { fetch, calls } = fake(() => json({}));
		assert.deepEqual(await readCodexUsage({ access: "no-claim", now: NOW, fetch }), { kind: "unknown" });
		assert.equal(calls.length, 0);
		const bad = fake(() => json({ rate_limit: { primary_window: "x" } }));
		assert.deepEqual(await readCodexUsage({ access, now: NOW, fetch: bad.fetch }), { kind: "unknown" });
	});
});
