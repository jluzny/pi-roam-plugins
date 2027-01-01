import { defineFacet } from "@earendil-works/pi-roam/v1";
import { fauxAssistantMessage, fauxProvider, fauxText } from "@earendil-works/pi-roam/v1/worker";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { OtherModelProvider } from "./contract.ts";

export default defineFacet((_host, self) => {
	thingHarness(self, OtherModelProvider);
	const faux = fauxProvider({ provider: "faux" });
	self.contribute(ModelProviderCode, [
		{
			kind: OtherModelProvider.name,
			load: async () => ({
				...faux.provider,
				streamSimple: (model, context, options) => {
					(globalThis as Record<symbol, unknown[]>)[Symbol.for("hermes-bridge.test-model-calls")]?.push(model.id);
					faux.setResponses([fauxAssistantMessage([fauxText("Nothing to save.")])]);
					return faux.provider.streamSimple(model, context, options);
				},
			}),
		},
	]);
});
