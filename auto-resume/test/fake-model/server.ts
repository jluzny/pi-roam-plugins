// The fake model provider on the server: its thing's script, its one model and authorize.
import {
	arr,
	constant,
	defineFacet,
	invalid,
	json,
	method,
	obj,
	opt,
	str,
	ThingId,
	type Tx,
} from "@earendil-works/pi-roam/v1";
import { DEFAULT_PROMPT_CACHE, type ModelsRefreshedAt, PromptCache } from "@earendil-works/pi-roam/v1/providers";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	ModelDefinitions,
	ModelRows,
	modelInfo,
	modelRows,
	setPromptCache,
} from "@earendil-works/pi-roam/v1/server/providers";
import { FAKE_MODELS, FAKE_PROVIDER, FakeModelProvider, fakePlugin, SCRIPT_ENV } from "./contract.ts";

const Scripts = fakePlugin.table("scripts", {
	version: 1,
	columns: { thing: ThingId, script: json(arr(str()), { version: 1 }) },
	key: ["thing"],
});

const ScriptStore = fakePlugin.local("script-store", {
	version: 1,
	params: {},
	members: {
		put: method(obj({ thing: ThingId, script: opt(arr(str())) })),
		get: method(obj({ thing: ThingId }), arr(str())),
		remove: method(obj({ thing: ThingId })),
	},
});

const PromptCacheValue = fakePlugin.thingValue(FakeModelProvider, "prompt-cache", {
	version: 1,
	schema: PromptCache,
	empty: DEFAULT_PROMPT_CACHE,
});

const Rows = fakePlugin.local("model-rows", { version: 1, params: {}, members: { rows: ModelRows } });
const INFOS = FAKE_MODELS.map(modelInfo);

export default defineFacet((host, self) => {
	host.serve(Rows, (_params, object) => ({ rows: modelRows(object, constant(INFOS)) }));
	host.serve(ScriptStore, (_params, object) => {
		const scripts = object.table(Scripts);
		const read = (thing: ThingId, tx: Tx) => tx.get(scripts, { thing });
		return {
			put: ({ thing, script }, ctx) =>
				object.tx(async (tx) => {
					tx.put(scripts, { thing, script: script ?? ["ok"] });
					return null;
				}, ctx),
			get: ({ thing }, ctx) => object.tx(async (tx) => (await read(thing, tx))?.script ?? ["ok"], ctx),
			remove: ({ thing }, ctx) =>
				object.tx(async (tx) => {
					tx.delete(scripts, { thing });
					return null;
				}, ctx),
		};
	});
	thingServer(host, FakeModelProvider, {
		values: [PromptCacheValue],
		implement: ({ thing, self: object }) => {
			const store = object.get(ScriptStore, {});
			const promptCache = PromptCacheValue.at(object, thing);
			return {
				info: constant({
					providerType: FAKE_PROVIDER,
					providerName: "Scripted",
					method: "api_key" as const,
					status: "signedIn" as const,
					catalog: { kind: "listed" as const },
				}),
				models: object.list("models", object.get(Rows, {}).rows).value,
				authorize: async (_args, ctx) => ({
					auth: { apiKey: "test" },
					env: { [SCRIPT_ENV]: JSON.stringify(await store.get({ thing }, ctx)) },
				}),
				signInAgain: async () => {
					throw invalid("args", "auto-resume fake model: nothing to sign in to");
				},
				modelsRefreshedAt: constant<ModelsRefreshedAt>({ kind: "none" }),
				refreshModels: async () => {
					throw invalid("args", "auto-resume fake model: nothing to refresh");
				},
				promptCache: promptCache.value,
				setPromptCache: (change, ctx) => setPromptCache(promptCache, change, ctx),
			};
		},
		making: async ({ thing, input }, ctx) => {
			await (await ctx.get(ScriptStore, {})).put({ thing, script: input.script }, ctx);
		},
		deleted: async (thing, ctx) => {
			await (await ctx.get(ScriptStore, {})).remove({ thing }, ctx);
		},
	});
	self.contribute(ModelDefinitions, [
		{
			kind: FakeModelProvider.name,
			definition: async (_thing, model) => FAKE_MODELS.find(({ id }) => id === model),
			typed: async () => [],
		},
	]);
});
