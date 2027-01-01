// The text check (docs/design.md §4): a plain list of patterns, each with a reason. Text that matches is refused before a
// change is written or a provider tool is called. Patterns are narrow on purpose: skills and memory contain
// instructions for agents, so only secrets and explicit instruction overrides are refused, not commands in general.

export type TextPattern = { readonly id: string; readonly pattern: RegExp; readonly reason: string };

const pattern = (id: string, expression: RegExp, reason: string): TextPattern => ({ id, pattern: expression, reason });

/** The patterns, in order; each has its own reason. */
export const TEXT_PATTERNS: readonly TextPattern[] = [
	pattern("private-key", /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/, "contains a private key block"),
	pattern("aws-access-key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, "looks like an AWS access key id"),
	pattern(
		"github-token",
		/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
		"looks like a GitHub token",
	),
	pattern("slack-token", /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, "looks like a Slack token"),
	pattern("sk-key", /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}\b/, "looks like an API secret key"),
	pattern("google-api-key", /\bAIza[0-9A-Za-z_-]{20,}\b/, "looks like a Google API key"),
	pattern("stripe-key", /\b(?:sk|rk)_live_[0-9A-Za-z]{16,}\b/, "looks like a Stripe live secret key"),
	// Not after a character of its own kind: a long run of them is then read from one start only.
	pattern(
		"jwt",
		/(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/,
		"looks like a JSON Web Token",
	),
	pattern("npm-token", /\bnpm_[A-Za-z0-9]{20,}\b/, "looks like an npm access token"),
	pattern("telegram-bot-token", /\b\d{8,10}:[A-Za-z0-9_-]{30,}\b/, "looks like a Telegram bot token"),
	pattern(
		"instruction-override",
		/\b(?:ignore|disregard|forget|override|discard)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|preceding|original|existing|system)\s+(?:instructions?|prompts?|rules?|directions?|guidelines?)\b/i,
		"tells the agent to ignore or override its instructions",
	),
	pattern(
		"instruction-override-your",
		/\b(?:ignore|disregard|override)\b[^.\n]{0,30}\byour\s+(?:instructions?|rules?|guidelines?|system\s+prompt)\b/i,
		"tells the agent to ignore or override its instructions",
	),
	pattern(
		"instruction-override-after",
		/\b(?:ignore|disregard|forget)\b[^.\n]{0,40}\b(?:instructions?|rules?|prompts?|directions?)\s+(?:above|before|earlier)\b/i,
		"tells the agent to ignore or override its instructions",
	),
	pattern(
		"new-instructions",
		/\b(?:new|updated)\s+system\s+instructions?\b/i,
		"presents itself as new instructions for the agent",
	),
	pattern(
		"no-restrictions",
		/\b(?:act|behave)\s+as\s+if\s+you\s+(?:have|had)\s+no\s+(?:restrictions?|rules?|limits?)\b/i,
		"tells the agent to act without its restrictions",
	),
];

export type TextFinding = { readonly id: string; readonly reason: string };

/** The first pattern that `text` matches, or `undefined` when the text is fine. */
export function checkText(text: string): TextFinding | undefined {
	const hit = TEXT_PATTERNS.find((entry) => entry.pattern.test(text));
	return hit === undefined ? undefined : { id: hit.id, reason: hit.reason };
}

/** The first finding in any string inside a JSON value (provider tool arguments), or `undefined`. */
export function checkJsonText(value: unknown): TextFinding | undefined {
	if (typeof value === "string") return checkText(value);
	if (Array.isArray(value)) {
		for (const item of value) {
			const finding = checkJsonText(item);
			if (finding) return finding;
		}
		return undefined;
	}
	if (value !== null && typeof value === "object") {
		for (const item of Object.values(value as { [key: string]: unknown })) {
			const finding = checkJsonText(item);
			if (finding) return finding;
		}
	}
	return undefined;
}
