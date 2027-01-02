// The Hermes bridge on a session's worker: one always-installed extension (`HarnessPlugins`)
// carrying the prompt section, the recall section and, behind code mode, the namespace `hermes_bridge` with the tools
// the place offers; the review's parts join it (`extensionFor`). With nothing offered the extension has no namespace
// and no tool, so the `codemode` section lists none and no section text is shown.
//
// The place's settings thing is held live by the worker's shaping part (`thingHarness` below): its state decides the
// tools at once (turned off: none; another mode: other descriptions), so a request never shows an earlier state's
// tools. The same part's `ready` fetches a fresh offer before a submit or a resume of Durable's work: the request
// after a settings change, and a restarted worker's rerun of a replay-safe tool, both see the offer now in effect.
//
// The worker keeps no settings of its own: every question goes through the worker remote (`HermesBridgeWorker`,
// contract.ts), admitted by the worker's own session, which resolves the place and the profile.

import {
	BACKGROUND_CONTEXT,
	type Context,
	contribute,
	defineFacet,
	type NativeWatchable,
	type Reference,
} from "@earendil-works/pi-roam/v1";
import {
	type Extension,
	type PromptSection,
	ROOT_CONVERSATION_ID,
	section,
	WorkerRuntime,
	withChordHost,
} from "@earendil-works/pi-roam/v1/worker";
import {
	againAll,
	againWhen,
	type HarnessPart,
	HarnessPlugins,
	type HeldThing,
	SessionHarness,
	SessionSettings,
	thingHarness,
	thingTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { type BackendChoice, type Mode, type ProfileName, type ProviderTools, SettingsKind } from "./contract.ts";
import { hermesBridgePlugin } from "./plugin.ts";
import { SETTINGS_AGENT_TOOLS } from "./worker/agent-tools.ts";
import { extensionFor } from "./worker/extension.ts";
import { fetchOffer, OFFER_NONE, type Offer, sameOffer } from "./worker/offer.ts";
import { createRecording } from "./worker/record.ts";
import { callRemote, patient, type RemoteCall } from "./worker/remote.ts";
import { createSections, PROMPT_SECTION } from "./worker/sections.ts";
import { ALL_TOOL_NAMES, toolsFor } from "./worker/tools.ts";

type SettingsRef = Reference<typeof SettingsKind.contract>;

/**
 * The fields of the held settings thing's reference the part reads (the `read` tick grants them): state members are
 * live watchables, which `againWhen` follows to give the part again when the place's settings change.
 */
type SettingsState = {
	readonly backend: NativeWatchable<BackendChoice>;
	readonly mode: NativeWatchable<Mode>;
	readonly profile: NativeWatchable<ProfileName>;
	readonly providerTools: NativeWatchable<ProviderTools>;
};
const stateOf = (ref: SettingsRef | undefined): SettingsState | undefined =>
	ref as unknown as SettingsState | undefined;

export default defineFacet((host, self) => {
	/** The shaping part over the held settings thing (made below): set once the worker object exists. */
	let held: ((things: readonly HeldThing<typeof SettingsKind>[]) => HarnessPart) | undefined;
	thingHarness(self, SettingsKind, (things) => held?.(things) ?? {});
	// The kind's own tools (make, config, configure): there whether or not a setting is held.
	thingTools(self, SettingsKind, SETTINGS_AGENT_TOOLS);
	contribute(host, hermesBridgePlugin.id("worker"), (worker) => {
		const harness = worker.registry(SessionHarness);
		const settings = worker.registry(SessionSettings);
		const runtime = worker.registry(WorkerRuntime);
		/** The conversation the `offer` calls ask for. */
		const conversation = String(ROOT_CONVERSATION_ID);
		let offer: Offer = OFFER_NONE;
		const review = { settings, offer: () => offer };
		const call: RemoteCall = callRemote;
		const wait = patient();
		const base = createSections({ harness, call, wait });
		// Made once: its tasks keep their names across every rebuilt extension.
		const recording = createRecording({ harness, settings, offer: () => offer });
		let connected = false;
		// The harness calls a part's `ready` once per session settings value, not once per message: when the first
		// offer comes back before the companion answered (loading) or with its open failed (off), every model request
		// asks for the offer again, so the next message gets the tools once the companion is up (docs/design.md §2, §4). The
		// same when the server gives no section: it may have turned the place off without the held thing changing
		// ("Inherit things" switched off above it), and the tools then follow on the next request.
		const prompt: PromptSection = section(PROMPT_SECTION, async (input, context) => {
			const text = await base.prompt.render(input, context);
			if (connected && (offer.state !== "ready" || !text)) void refresh(background());
			return text;
		});
		const sections = { prompt, recall: base.recall };
		let extension: Extension = extensionFor(offer, sections, review, recording);
		const extensions = worker.writable<readonly Extension[]>([extension]);
		worker.contribute(HarnessPlugins, extensions);
		const setOffer = (next: Offer) => {
			if (sameOffer(offer, next)) return;
			offer = next;
			extension = extensionFor(offer, sections, review, recording);
			extensions.set([extension]);
		};
		/**
		 * Waits until the agent the harness resolves carries the tools of the offer now, with their descriptions: the
		 * request that follows sees them (and none once the place is off), also on a worker's first request and right
		 * after a settings change.
		 */
		const inEffect = async (context: Context): Promise<void> => {
			const open = harness.value;
			if (open === undefined) return;
			const root = await open.durable.root(context);
			const wanted = new Map(toolsFor(offer).map((tool) => [tool.name, tool.description]));
			for (;;) {
				const agent = await root.agent(context);
				const have = new Map(agent.callable.map((tool) => [tool.name, tool.description]));
				const same = ALL_TOOL_NAMES.every((name) => have.get(name) === wanted.get(name));
				if (same) return;
				if (context.abortSignal?.aborted === true) return;
				await new Promise((resolve) => setTimeout(resolve, 2));
			}
		};
		/** A context with the worker's host, for calls made outside a harness context (the held settings thing). */
		const background = (): Context => withChordHost(runtime.value.host, BACKGROUND_CONTEXT);
		/** Fetches a fresh offer with the local deadline; no answer keeps the offer we have. */
		const refresh = async (context: Context): Promise<void> => {
			const next = await fetchOffer(call, conversation, context, wait);
			if (next !== undefined) setOffer(next);
		};
		/** The place's settings as the held thing gives them: the tools follow at once, a fresh offer says the rest. */
		const follow = (ref: SettingsRef | undefined): void => {
			const state = stateOf(ref);
			const mode = state?.mode.value ?? "ask-first";
			connected = state?.backend.value === "hermes" && state.profile.value !== "";
			if (!connected) {
				setOffer({ ...OFFER_NONE, mode });
				return;
			}
			if (offer.mode !== mode) setOffer({ ...offer, mode });
			void refresh(background());
		};
		held = (things) => {
			const ref = things.at(-1)?.ref;
			const state = stateOf(ref);
			follow(ref);
			return {
				// A submit or a resume waits for a fresh offer installed: the request (and a rerun after a restart) sees it.
				ready: async (context) => {
					follow(ref);
					await refresh(background());
					await inEffect(context);
				},
				...(state === undefined
					? {}
					: {
							again: againAll(
								againWhen([state.backend], (value) => value),
								againWhen([state.mode], (value) => value),
								againWhen([state.profile], (value) => value),
								againWhen([state.providerTools], (value) => JSON.stringify(value)),
							),
						}),
			};
		};
	});
});
