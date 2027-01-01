// Test only: a second model provider kind, one model the session's settings don't name. Unlike the test harness's own
// faux provider, only the providers plugin's worker part gives it, as in a real session.

import { editor, obj, plugin } from "@earendil-works/pi-roam/v1";
import { type ModelId, ModelProvider } from "@earendil-works/pi-roam/v1/providers";

export const otherPlugin = plugin("test.model-code");

export const OtherModelProvider = otherPlugin.thing("other", {
	implements: ModelProvider,
	version: 2,
	make: { atLeast: editor, for: "people" },
	ticks: {},
	input: obj({}),
});

/** Its one model's id. */
export const OTHER_MODEL = "other-review" as ModelId;

export const OTHER_DEFINITION = {
	id: OTHER_MODEL,
	name: OTHER_MODEL,
	api: "faux",
	provider: "faux",
	baseUrl: "http://localhost:0",
	reasoning: false,
	input: ["text" as const],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 128_000,
	maxTokens: 16_384,
};
