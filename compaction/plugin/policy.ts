// What Pi's run settings must say for a conversation to be summarized from a chosen size.
//
// Pi (Durable) has two points, both counted from the end of a model's context: near the end it stops to summarize, and
// some way before that it starts a summary in the background. The second is moved so an agent isn't held up; the first
// stays where Pi has it unless a size to pause at is chosen, for when a background summary fails or falls behind.
//
// `reserveTokens` also bounds a summary's answer (80% of it, thinking included), so pausing earlier gives it more room.

import { WHEN_FULL } from "./contract.ts";

/** Pi's own policy (Durable's `DEFAULT_COMPACTION_POLICY`), which its packages don't export; a test compares them. */
export const PI_POLICY = { reserveTokens: 16_384, backgroundTokens: 32_768 } as const;

export type SizedModel = { readonly provider: string; readonly model: string; readonly contextWindow: number };

export type Override = { reserveTokens?: number; backgroundTokens?: number };

/**
 * What `modelOverrides` takes for `models`: the background point of each that starts later than `after` by itself, and
 * the pause of each that comes later than `pauseAt`. Nothing for one whose context is too small for either.
 */
export function overridesFor(
	models: readonly SizedModel[],
	after: number,
	pauseAt: number = WHEN_FULL,
): Record<string, Override> {
	return Object.fromEntries(
		models.flatMap(({ provider, model, contextWindow }) => {
			const override: Override = {};
			let pause = contextWindow - PI_POLICY.reserveTokens;
			if (pauseAt !== WHEN_FULL && pauseAt < pause) {
				pause = pauseAt;
				override.reserveTokens = contextWindow - pauseAt;
			}
			const backgroundTokens = pause - after;
			if (after !== WHEN_FULL && backgroundTokens > PI_POLICY.backgroundTokens)
				override.backgroundTokens = backgroundTokens;
			return Object.keys(override).length === 0 ? [] : [[`${provider}/${model}`, override]];
		}),
	);
}
