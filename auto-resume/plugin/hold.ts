// The reserve's worker side: before every model request, ask the server's gate and wait while it says to hold. The run
// stays an ordinary unfinished run (no failure, no paused row); a Stop ends it, and an ended object lets one request go.

import {
	awaitWithContext,
	BACKGROUND_CONTEXT,
	type Context,
	contribute,
	type FacetHost,
	type PiRoamPrincipal,
	type Reference,
	sleep,
	until,
	untilAborted,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { Gate } from "./contract.ts";
import { autoResumePlugin } from "./plugin.ts";
import { gateAskMs, gateKnownMs, gateLeftMs, gateStopMs, gateWaitMs, retryDelayMs, timingFromEnv } from "./rules.ts";

/**
 * Contributes the hold as an object of its own: an object is live only once its remotes answer, so in the watcher's
 * object a broken gate would stop failure reports too.
 */
export function contributeHold(host: FacetHost<PiRoamPrincipal>): void {
	contribute(host, autoResumePlugin.id("hold"), (self) => {
		const ended = new AbortController();
		let gate: Reference<typeof Gate> | undefined;
		// Set once a request waited gateKnownMs for a gate or its active value and gave up: later requests never wait
		// again for this hold object (they still read the gate's active value when it becomes known).
		let waitedForGate = false;
		const ready = Promise.withResolvers<Reference<typeof Gate> | undefined>();
		// The gate is acquired in the live routine, never in the factory: declaring it there held the object (and so its
		// hook) back until the remote answered, and a worker's first request could go out unasked meanwhile. A failed
		// acquisition is retried with backoff; requests never wait on the retry. The hook is installed at once; it
		// waits for the gate up to gateKnownMs once, and a broken gate fails open.
		self.onLive(async (context) => {
			void (async () => {
				let attempts = 0;
				for (;;) {
					try {
						const found = await context.get(Gate, {});
						gate = found;
						ready.resolve(found);
						return;
					} catch {
						if (context.abortSignal?.aborted === true) return;
						attempts++;
						try {
							await sleep(retryDelayMs(attempts, timingFromEnv()), context);
						} catch {
							return;
						}
					}
				}
			})();
			try {
				await untilAborted(context);
			} finally {
				ended.abort(new Error("auto-resume: the hold object ended"));
			}
		});

		/** `context` bounded by `ms`, this object's end and the caller's own cancellation. */
		const bounded = (ms: number, context: Context) =>
			withAbortSignal(AbortSignal.any([AbortSignal.timeout(ms), ended.signal]), context);

		/**
		 * Waits `ms`, less when the gate turns inactive, the pass changes, this object ends or the run is stopped.
		 * Resolves either way: the caller looks at what ended the wait.
		 */
		const wait = async (ms: number, context: Context) => {
			const current = gate;
			if (current === undefined) return;
			const pass = current.pass.value;
			const wake = new AbortController();
			const watching = bounded(ms, withAbortSignal(wake.signal, context));
			const stop = () => wake.abort();
			// A watch that ends or fails is no reason to stop waiting: only a value that should end the wait is.
			void until(current.active, (value) => value === false, watching).then(stop, () => {});
			void until(current.pass, (value) => value !== pass, watching).then(stop, () => {});
			try {
				await sleep(ms, watching);
			} catch {
				// Woke early, or `context` or this object ended.
			}
		};

		/** Holds `conversation`'s request until the gate lets it go, the hold's end, or the run is stopped. */
		const hold = async (
			conversation: ConversationKey,
			provider: ProviderId,
			model: ModelId,
			context: Context,
		): Promise<void> => {
			const t = timingFromEnv();
			context.abortSignal?.throwIfAborted();
			const activeNow = (): boolean | undefined => {
				const current = gate;
				if (current === undefined) return undefined;
				const value: boolean | undefined = current.active.value;
				return value;
			};
			const first = activeNow();
			if (first === false) return;
			if (first !== true) {
				// The gate and its `active` are unknown for a moment at a worker's start: wait for both once; unknown is go.
				if (waitedForGate) return;
				const limit = bounded(gateKnownMs(t), context);
				try {
					const current = await awaitWithContext(ready.promise, limit);
					if (current !== undefined) {
						const value = await until(current.active, (v) => v !== undefined, limit);
						if (value !== true) return;
					}
				} catch {
					context.abortSignal?.throwIfAborted();
					if (!ended.signal.aborted) waitedForGate = true;
					return;
				}
				context.abortSignal?.throwIfAborted();
			}
			const current = gate;
			if (current === undefined) return;
			let end = 0;
			let held = false;
			try {
				for (;;) {
					try {
						const answer = await current.ask({ conversation, provider, model }, bounded(gateAskMs(t), context));
						if (answer.kind === "go") return;
						held = true;
						end = Date.now() + answer.forMs;
					} catch {
						// Unreachable or too slow: the earlier hold's end stands (none: go).
						context.abortSignal?.throwIfAborted();
					}
					const left = end - Date.now();
					if (left <= 0) return;
					await wait(Math.min(left, gateWaitMs(t)), context);
					context.abortSignal?.throwIfAborted();
					if (ended.signal.aborted) {
						// A stopping worker aborts the run right after this object ends: give it the time, so no request goes.
						try {
							await sleep(gateStopMs(t), context);
						} catch {
							// The run was stopped meanwhile: rethrown below.
						}
						context.abortSignal?.throwIfAborted();
						return;
					}
					if (current.active.value === false) return;
				}
			} finally {
				if (held && !ended.signal.aborted) {
					// Cleanup: a stopped run's context must not cancel it, and it is never waited for.
					const cleanup = withAbortSignal(
						AbortSignal.any([AbortSignal.timeout(gateLeftMs(t)), ended.signal]),
						BACKGROUND_CONTEXT,
					);
					void current.left({ conversation }, cleanup).catch(() => {});
				}
			}
		};

		self.contribute(HarnessPlugins, [
			defineExtension({
				name: autoResumePlugin.id("hold"),
				hooks: [
					hook(GenerationTask, {
						beforeRequest: async (_request, api, context) => {
							const agent = await api.agent(context);
							const model = agent.model;
							if (model === undefined) return undefined;
							await hold(
								conversationKey(api.conversationId),
								model.provider as ProviderId,
								model.modelId as ModelId,
								context,
							);
							return undefined;
						},
					}),
				],
			}),
		]);
	});
}
