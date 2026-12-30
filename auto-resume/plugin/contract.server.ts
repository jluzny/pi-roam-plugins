// A stand-in for the live usage endpoints: only another plugin's code can contribute one, never a setting or a page.
// For tests: the server runs in the test's process, so a test plugin's source can answer the endpoints itself.

import type { Ctx, EpochMs, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import type { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { autoResumePlugin } from "./plugin.ts";
import type { Reading } from "./rules.ts";

/** Reads the usage of `provider` for `model` as of `now`, instead of the three real readers. */
export type UsageSource = (
	provider: ProviderId,
	model: ModelId,
	now: EpochMs,
	context: Ctx<PiRoamPrincipal>,
) => Promise<Reading>;

/** The one stand-in a test plugin contributes, if any; the first by plugin name wins. */
export const UsageSources = autoResumePlugin.registry<UsageSource, UsageSource | undefined>("usage-sources", {
	version: 1,
});
