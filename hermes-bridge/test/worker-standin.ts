// A test stand-in for the server facet: it serves the
// `HermesBridgeWorker` remote over the real `Core` with the in-memory backend and store (`plugin/core`,
// `test/memory-backend.ts`) and a settings value the test sets. What it assumes about the real server, to check at
// integration:
//
// - The remote is admitted for the session's worker (`admission: { session }`) and the place and settings in effect
//   come from that session, not from the request. Here the place is always `thing-1` and one core serves every
//   admitted session.
// - The core's answers are the remote's answers as they are (no rewriting); `offer`, `prompt`, `recall`, `skillRead`
//   and the change calls take the conversation and pass it to the core, with `onServerMachine` true while the
//   conversation works on the server's machine and false on another machine (here a test says which conversations
//   work elsewhere).
// - `toolCall` and `origin` reach the core as the worker sent them (the server does not derive either; `person` is
//   refused by the contract's `WorkerOrigin` schema before the call arrives).
// - A call the core has answered is what the worker gets: the stand-in's gates (`gates`, a test facility) only hold
//   an answer back, they change nothing of it.

import { allow, constant, defineFacet, deny, type Facet, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { HermesBridgeWorker, type Settings, type SomeSettings } from "../plugin/contract.ts";
import { CORE_DEFAULTS, Core } from "../plugin/core/index.ts";
import type { Info } from "../plugin/interface.ts";
import { MemoryStore } from "./core-testing.ts";
import { type MemoryBackend, memoryBackend } from "./memory-backend.ts";

/** A hook a test can set to hold a remote method's answer after the core ran it (e.g. to restart the worker then). */
export type StandInGates = Partial<Record<string, () => Promise<void>>>;

/** The stand-in's state and the server facet serving `HermesBridgeWorker` from it. */
export type WorkerStandIn = {
	readonly facet: Facet<PiRoamPrincipal>;
	readonly core: Core;
	readonly store: MemoryStore;
	readonly backend: MemoryBackend;
	/** The place (settings thing) the core works for. */
	readonly thing: string;
	/** The settings in effect now. */
	settings(): Settings;
	/** Applies a settings patch through the core (`setSettings`), as a person's `set` would. */
	apply(patch: SomeSettings): Promise<Settings>;
	/** Conversations that work on another machine (`onServerMachine: false`). */
	readonly offMachine: Set<string>;
	/** Every remote call the worker made, by method name, in order. */
	readonly calls: string[];
	/** The messages `recall` was asked for, in order. */
	readonly recallMessages: string[];
	/** The `toolCall` of every change call (memoryChange, skillChange, providerCall), in order. */
	readonly toolCalls: string[];
	/** How long each remote method took, in ms, by method name, in order. */
	readonly durations: Record<string, number[]>;
	/** Gates a test may set: awaited after the core answered, before the answer returns to the worker. */
	readonly gates: StandInGates;
	/** Resolves once `calls` contains `method` (at once if it already does); rejects when `context` aborts. */
	waitUntil(method: string, context?: { readonly abortSignal?: AbortSignal }): Promise<void>;
	/** Resolves once `calls` holds `method` `count` times; rejects when `context` aborts. */
	waitForCalls(method: string, count: number, context?: { readonly abortSignal?: AbortSignal }): Promise<void>;
};

/** Makes the stand-in: the core over a fresh store and in-memory backend, with `settings` saved for `thing`. */
export function workerStandIn(options?: {
	readonly settings?: Partial<Settings>;
	readonly backend?: MemoryBackend;
	readonly sectionWaitMs?: number;
}): WorkerStandIn {
	const store = new MemoryStore();
	const backend = options?.backend ?? memoryBackend();
	const core = new Core({ store, backend, sectionWaitMs: options?.sectionWaitMs });
	const thing = "thing-1";
	const initial: Settings = { ...CORE_DEFAULTS, ...(options?.settings ?? {}) };
	// Store first, then read back: `settings()` follows every `saveSettings` the core does.
	store.saveSettings(thing, initial);
	const settings = (): Settings => store.getSettings(thing) ?? CORE_DEFAULTS;
	const offMachine = new Set<string>();
	const calls: string[] = [];
	const recallMessages: string[] = [];
	const toolCalls: string[] = [];
	const durations: Record<string, number[]> = {};
	const gates: StandInGates = {};
	const waiters: Array<{ method: string; count: number; resolve: () => void }> = [];
	const timesCalled = (method: string): number => calls.filter((call) => call === method).length;
	const record = (method: string): void => {
		calls.push(method);
		for (const waiter of [...waiters]) {
			if (waiter.method !== method || timesCalled(method) < waiter.count) continue;
			waiters.splice(waiters.indexOf(waiter), 1);
			waiter.resolve();
		}
	};
	const timed = async <T>(method: string, run: () => Promise<T>): Promise<T> => {
		const started = performance.now();
		try {
			return await run();
		} finally {
			const list = durations[method] ?? [];
			list.push(performance.now() - started);
			durations[method] = list;
		}
	};
	const call = (session: string, conversation: string) => ({
		thing,
		settings: settings(),
		session,
		conversation,
		onServerMachine: !offMachine.has(conversation),
	});
	const gate = async (method: string): Promise<void> => {
		const hold = gates[method];
		if (hold !== undefined) await hold();
	};
	const facet = defineFacet((host) => {
		host.serve(
			HermesBridgeWorker,
			(_params, _principal, admitted, _self) => ({
				prompt: async ({ conversation, tools }) => {
					record("prompt");
					return await timed("prompt", () => core.prompt(call(admitted.session, conversation), tools));
				},
				recall: async ({ conversation, message }) => {
					record("recall");
					recallMessages.push(message);
					return await timed("recall", () => core.recall(call(admitted.session, conversation), message));
				},
				offer: async ({ conversation }) => {
					record("offer");
					return await timed("offer", () => core.offer(call(admitted.session, conversation)));
				},
				review: async ({ conversation }) => {
					record("review");
					return await timed("review", () => core.review(call(admitted.session, conversation)));
				},
				memoryChange: async ({ conversation, toolCall, origin, target, changes }) => {
					record("memoryChange");
					toolCalls.push(toolCall);
					const answer = await timed("memoryChange", () =>
						core.memoryChange({ ...call(admitted.session, conversation), toolCall }, target, changes, origin),
					);
					await gate("memoryChange");
					return answer;
				},
				providerCall: async ({ conversation, toolCall, origin, name, args }) => {
					record("providerCall");
					toolCalls.push(toolCall);
					const answer = await timed("providerCall", () =>
						core.providerCall({ ...call(admitted.session, conversation), toolCall }, name, args, origin),
					);
					await gate("providerCall");
					return answer;
				},
				skillRead: async ({ conversation, name, file }) => {
					record("skillRead");
					return await timed("skillRead", () => core.skillRead(call(admitted.session, conversation), name, file));
				},
				skillChange: async ({ conversation, toolCall, origin, changes }) => {
					record("skillChange");
					toolCalls.push(toolCall);
					const answer = await timed("skillChange", () =>
						core.skillChange({ ...call(admitted.session, conversation), toolCall }, changes, origin),
					);
					await gate("skillChange");
					return answer;
				},
				record: async ({ conversation, messages }) => {
					record("record");
					await gate("record");
					return await timed("record", () => core.record(call(admitted.session, conversation), messages));
				},
				search: async ({ conversation, ask }) => {
					record("search");
					return await timed("search", () => core.search(call(admitted.session, conversation), ask));
				},
			}),
			{
				admit: (_params, principal) =>
					constant(
						principal.kind === "worker"
							? allow({ session: principal.session })
							: deny("hermes-bridge: a session's worker only"),
					),
			},
		);
	});
	const waitForCalls = (
		method: string,
		count: number,
		context?: { readonly abortSignal?: AbortSignal },
	): Promise<void> => {
		if (timesCalled(method) >= count) return Promise.resolve();
		return new Promise<void>((resolve, reject) => {
			waiters.push({ method, count, resolve });
			const signal = context?.abortSignal;
			signal?.addEventListener(
				"abort",
				() => reject(signal.reason instanceof Error ? signal.reason : new Error("aborted")),
				{ once: true },
			);
		});
	};
	return {
		facet,
		core,
		store,
		backend,
		thing,
		settings,
		apply: async (patch) => {
			const result = await core.setSettings(thing, patch);
			if (!result.ok) throw new Error(`stand-in setSettings failed: ${result.message}`);
			return result.settings;
		},
		offMachine,
		calls,
		recallMessages,
		toolCalls,
		durations,
		gates,
		waitUntil: (method, context) => waitForCalls(method, 1, context),
		waitForCalls,
	};
}

/** A memory backend whose open never answers: the core's 500 ms waits time out on it. */
export function hangingBackend(base: MemoryBackend = memoryBackend()): MemoryBackend {
	return {
		name: "hanging",
		open: () => new Promise<Awaited<ReturnType<MemoryBackend["open"]>>>((_resolve) => {}),
		profile: (name) => base.profile(name),
	};
}

/** The memory backend with some abilities turned off (or changed): what open answers with its abilities patched. */
export function withAbilities(base: MemoryBackend, patch: Partial<Info["abilities"]>): MemoryBackend {
	return {
		name: base.name,
		async open(at) {
			const opened = await base.open(at);
			if (!opened.ok) return opened;
			return { ...opened, info: { ...opened.info, abilities: { ...opened.info.abilities, ...patch } } };
		},
		profile: (name) => base.profile(name),
	};
}
