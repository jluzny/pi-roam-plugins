import { constant, defineFacet, invalid } from "@earendil-works/pi-roam/v1";
import {
	DEFAULT_PROMPT_CACHE,
	type ModelsRefreshedAt,
	type ProviderTypeId,
} from "@earendil-works/pi-roam/v1/providers";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { ModelDefinitions, ModelRows, modelInfo, modelRows } from "@earendil-works/pi-roam/v1/server/providers";
import { OTHER_DEFINITION, OtherModelProvider, otherPlugin } from "./contract.ts";

const Rows = otherPlugin.local("model-rows", { version: 1, params: {}, members: { rows: ModelRows } });
const INFOS = [modelInfo(OTHER_DEFINITION)];

export default defineFacet((host, self) => {
	host.serve(Rows, (_params, object) => ({ rows: modelRows(object, constant(INFOS)) }));
	const refused = async () => {
		throw invalid("args", "test.model-code: nothing to do");
	};
	thingServer(host, OtherModelProvider, {
		implement: ({ self: object }) => ({
			info: constant({
				providerType: "faux" as ProviderTypeId,
				providerName: "Other",
				method: "api_key" as const,
				status: "signedIn" as const,
				catalog: { kind: "listed" as const },
			}),
			models: object.list("models", object.get(Rows, {}).rows).value,
			authorize: async () => ({ auth: { apiKey: "test" } }),
			signInAgain: refused,
			modelsRefreshedAt: constant<ModelsRefreshedAt>({ kind: "none" }),
			refreshModels: refused,
			promptCache: constant(DEFAULT_PROMPT_CACHE),
			setPromptCache: refused,
		}),
	});
	self.contribute(ModelDefinitions, [
		{ kind: OtherModelProvider.name, definition: async () => OTHER_DEFINITION, typed: async () => [] },
	]);
});
