// The test model provider kind: one scripted model whose answers can be text or a failed response.
import { arr, editor, obj, opt, plugin, str } from "@earendil-works/pi-roam/v1";
import { type ModelId, ModelProvider, type ProviderTypeId } from "@earendil-works/pi-roam/v1/providers";

export const fakePlugin = plugin("local.auto-resume-fake-model");
export const FakeModelProvider = fakePlugin.thing("scripted", {
	implements: ModelProvider,
	version: 2,
	make: { atLeast: editor, for: "people" },
	ticks: {},
	input: obj({ script: opt(arr(str({ max: 10_000 }))) }),
});
export const FAKE_PROVIDER = "auto-resume-fake" as ProviderTypeId;
export const FAKE_MODEL = "scripted-1" as ModelId;
export const FAKE_MODELS = [
	{
		id: FAKE_MODEL,
		name: "Scripted",
		api: "faux",
		provider: FAKE_PROVIDER,
		baseUrl: "http://localhost:0",
		reasoning: false,
		input: ["text" as const],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 128_000,
		maxTokens: 16_384,
	},
];
export const SCRIPT_ENV = "AUTO_RESUME_FAKE_SCRIPT";
/** The script the worker's faux code answers with for a built-in Claude provider (no provider auth env reaches it). */
export const CLAUDE_SCRIPT_ENV = "AUTO_RESUME_FAKE_CLAUDE_SCRIPT";
