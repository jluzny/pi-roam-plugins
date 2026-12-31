// The reserve on the server: the `reserve` document, the hold rule's memory (`holding`), the wake-up lanes for held
// releases, and the reads that keep a provider's 5-hour reading fresh. Trusted code only.

import {
	BACKGROUND_CONTEXT as background,
	type Context,
	type Ctx,
	type EpochMs,
	epochNow,
	type FacetHost,
	isChordError,
	NO_TIME,
	type PiRoamPrincipal,
	reportError,
	type SessionId,
	sleep,
	untilAborted,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { callerKey, Gives, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { autoResumePlugin } from "./plugin.ts";
import {
	activeFor,
	clampPercent,
	FIVE_HOUR,
	heldUntil,
	pathOf,
	type ReadState,
	type ReserveReading,
	ReserveValue,
	readDue,
} from "./reserve.ts";
import { AutoResumeActive, AutoResumeReserve, type HoldingEntry } from "./reserve-object.ts";
import { reserveHourMs, retryDelayMs, type Timing, timingFromEnv } from "./rules.ts";
import { AutoResumeStore } from "./store.ts";

/** The `reserve` document: the percent kept, the marked places and each session's Resume-now pass. */
const ReserveDoc = autoResumePlugin.document("reserve", {
	schema: ReserveValue,
	version: 1,
	initial: () => ({ keep: { [FIVE_HOUR]: 0 }, places: [], passes: {} }),
	persist: true,
	checkpointWhen: () => true,
});

/** One held conversation in memory (the holding map's value). */
type Held = {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	readonly provider: ProviderId;
	readonly model: ModelId;
	readonly until: EpochMs;
	readonly resetAt: EpochMs;
};

const holdKey = (session: SessionId, conversation: ConversationKey) => `${session}\u0000${conversation}`;
const laneKeyOf = (provider: ProviderId, model: ModelId) => `${provider}\u0000${model}`;

/** Serves the reserve's objects and the per-session liveness on `host`. */
export function serveReserve(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(AutoResumeReserve, (_params, self) => {
		const doc = self.document(ReserveDoc);
		const store = self.get(AutoResumeStore, {});
		const runtime = self.registry(ServerRuntime);
		const asServer = <T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>, ctx: Context) =>
			runtime.value.host.root(fn, ctx);
		const timings = () => timingFromEnv();

		const holding = new Map<string, Held>();
		const holdingState = self.writable<Record<string, HoldingEntry[]>>({});
		// The lane slot a session took for its release, and when: its other conversations leave with it.
		const sessionSlots = new Map<string, { readonly lane: string; readonly at: EpochMs }>();
		// Read cadence per provider: last attempt's state and the start times of the last hour's reads.
		const attempts = new Map<string, ReadState>();
		const readTimes = new Map<string, EpochMs[]>();
		const readingNow = new Set<string>();

		const publish = () => {
			const next: Record<string, HoldingEntry[]> = {};
			for (const entry of holding.values()) {
				const list = next[entry.session];
				if (list === undefined) next[entry.session] = [{ conversation: entry.conversation, until: entry.until }];
				else list.push({ conversation: entry.conversation, until: entry.until });
			}
			try {
				holdingState.set(next);
			} catch {
				// The attempt ended while a call was settling; nothing is held for a dead object.
			}
		};

		const putHolding = (next: Held) => {
			const key = holdKey(next.session, next.conversation);
			const before = holding.get(key);
			if (
				before !== undefined &&
				before.provider === next.provider &&
				before.model === next.model &&
				before.until === next.until &&
				before.resetAt === next.resetAt
			)
				return;
			holding.set(key, next);
			publish();
		};

		const dropHolding = (key: string) => {
			if (!holding.delete(key)) return;
			publish();
		};

		const dropSession = (session: SessionId) => {
			let changed = false;
			for (const [key, entry] of holding) {
				if (entry.session !== session) continue;
				holding.delete(key);
				changed = true;
			}
			if (changed) publish();
		};

		const clearHolding = () => {
			if (holding.size === 0) return;
			holding.clear();
			publish();
		};

		// Stored marks minus only the places positively known to be gone (a Gives answer arrived without the place).
		// An unknown place (a failed lookup or an ended watch) keeps its mark, and a new mark applies at once.
		const gonePlaces = self.writable<WorkspaceId[]>([]);
		const knownGone = new Set<WorkspaceId>();
		const serverKey = callerKey({ kind: "server" });
		const effectivePlaces = (): readonly WorkspaceId[] => doc.value.places.filter((id) => !knownGone.has(id));

		self.onLive(async (context) => {
			const tasks = new Map<WorkspaceId, number>();
			const stops = new Map<WorkspaceId, { token: number; stop: () => Promise<unknown> }>();
			let nextToken = 0;
			const aborted = () => context.abortSignal?.aborted === true;
			const alive = (place: WorkspaceId, token: number) => !aborted() && tasks.get(place) === token;
			const publishGone = () => {
				try {
					gonePlaces.set([...knownGone]);
				} catch {
					return;
				}
				if (effectivePlaces().length === 0) clearHolding();
			};
			const setPlace = (place: WorkspaceId, state: "gone" | "live" | "unknown") => {
				const gone = state === "gone";
				if (knownGone.has(place) === gone) return;
				if (gone) knownGone.add(place);
				else knownGone.delete(place);
				publishGone();
			};
			const watchPlace = async (place: WorkspaceId, token: number) => {
				let failures = 0;
				while (alive(place, token)) {
					try {
						const gives = await context.get(Gives, { workspace: place, callerKey: serverKey });
						if (!alive(place, token)) return;
						const watched = await gives.answers.watch(context);
						if (!alive(place, token)) {
							void watched.stop().catch(() => {});
							return;
						}
						stops.set(place, { token, stop: () => watched.stop() });
						const apply = () => {
							if (!alive(place, token)) return;
							setPlace(place, Object.hasOwn(watched.value as object, place) ? "live" : "gone");
						};
						apply();
						watched.start(async () => {
							apply();
						});
						await watched.closed;
						const current = stops.get(place);
						if (current?.token === token) stops.delete(place);
						if (!alive(place, token)) return;
						// The watch ended on its own: the place is unknown again until a retry answers.
						setPlace(place, "unknown");
					} catch {
						if (!alive(place, token)) return;
						setPlace(place, "unknown");
					}
					failures++;
					try {
						await sleep(retryDelayMs(failures, timingFromEnv()), context);
					} catch {
						return;
					}
				}
			};
			const stopPlace = (place: WorkspaceId) => {
				tasks.delete(place);
				const watcher = stops.get(place);
				stops.delete(place);
				if (watcher !== undefined) void watcher.stop().catch(() => {});
				setPlace(place, "unknown");
			};
			const sync = async () => {
				const places = new Set(doc.value.places);
				for (const place of [...tasks.keys()]) if (!places.has(place)) stopPlace(place);
				for (const place of places) {
					if (tasks.has(place)) continue;
					const token = ++nextToken;
					tasks.set(place, token);
					setPlace(place, "unknown");
					void watchPlace(place, token);
				}
			};
			let queue: Promise<void> = Promise.resolve();
			const requestSync = () => {
				queue = queue.then(sync, sync);
				return queue;
			};
			let docWatch: Awaited<ReturnType<typeof doc.watch>> | undefined;
			try {
				docWatch = await doc.watch(context);
				docWatch.start(async () => {
					await requestSync();
				});
				await requestSync();
				await untilAborted(context);
			} finally {
				if (docWatch !== undefined) void docWatch.stop().catch(() => {});
				for (const place of [...tasks.keys()]) tasks.delete(place);
				for (const watcher of stops.values()) void watcher.stop().catch(() => {});
				stops.clear();
			}
		});

		/** The last attempt's state of `provider`: in memory, else the persisted reading (a success) or none. */
		const stateOf = (provider: ProviderId): ReadState => {
			const known = attempts.get(provider);
			const saved = store.readings.value[provider];
			// A success from another caller (a resume, the Settings check) is newer than any attempt this object knew.
			if (saved !== undefined && (known === undefined || saved.readAt > known.lastAt))
				return { lastAt: saved.readAt, failed: false, percent: saved.percent };
			if (known !== undefined) return known;
			return { lastAt: NO_TIME, failed: false, percent: undefined };
		};

		/** Starts one background read of `provider` when the cadence says one is due; never awaited by `ask`. */
		const maybeRead = (provider: ProviderId, keep: number, now: EpochMs, t: Timing) => {
			if (readingNow.has(provider)) return;
			const state = stateOf(provider);
			const hour = reserveHourMs(t);
			const times = (readTimes.get(provider) ?? []).filter((at) => at > now - hour && at <= now);
			if (!readDue(state, keep, times, now, t)) return;
			readTimes.set(provider, [...times, now]);
			readingNow.add(provider);
			// Provisional: a failure until the read says otherwise, so a concurrent ask does not start another.
			attempts.set(provider, { lastAt: now, failed: true, percent: state.percent });
			const failed = (at: EpochMs) => {
				readingNow.delete(provider);
				attempts.set(provider, { lastAt: at, failed: true, percent: state.percent });
			};
			let pending: Promise<ReserveReading | null>;
			try {
				pending = store.readShared({ provider, maxAge: 0 }, background);
			} catch (error) {
				failed(epochNow());
				if (background.abortSignal?.aborted !== true)
					reportError("auto-resume: a reserve usage read", error, background);
				return;
			}
			void pending.then(
				(saved) => {
					readingNow.delete(provider);
					if (saved !== null && saved !== undefined)
						attempts.set(provider, { lastAt: saved.readAt, failed: false, percent: saved.percent });
					else attempts.set(provider, { lastAt: epochNow(), failed: true, percent: state.percent });
				},
				(error: unknown) => {
					failed(epochNow());
					if (background.abortSignal?.aborted !== true && !isChordError(error, "released"))
						reportError("auto-resume: a reserve usage read", error, background);
				},
			);
		};

		const keep = () => clampPercent(doc.value.keep[FIVE_HOUR] ?? 0);

		/** Drops a pass that has ended from the document, so the gate's `pass` goes back to 0 at its window's reset. */
		const prunePass = (session: SessionId, stored: EpochMs) => {
			if (stored === NO_TIME || stored > epochNow()) return;
			if (doc.value.passes[session] !== stored) return;
			void asServer(async (root) => {
				await doc.change((draft) => {
					if (draft.passes[session] !== stored) return;
					const passes = { ...draft.passes };
					delete passes[session];
					draft.passes = passes;
				}, root);
			}, background).catch((error: unknown) => {
				if (background.abortSignal?.aborted !== true && !isChordError(error, "released"))
					reportError("auto-resume: clearing an ended pass", error, background);
			});
		};

		// The switch off frees everyone at once.
		self.on(store.on, ({ value }) => {
			if (!value) clearHolding();
		});

		const percent = self.derive([doc], ([value]) => clampPercent(value.keep[FIVE_HOUR] ?? 0));
		// The store writes `reserve-readings` only while the reserve is above 0; it learns the current value here.
		self.on(percent, async ({ value }, ctx) => {
			try {
				await store.setReserveKeep({ percent: value }, ctx);
			} catch (error) {
				if (ctx.abortSignal?.aborted !== true && !isChordError(error, "released")) throw error;
			}
		});

		return {
			percent,
			operational: self.derive([doc, gonePlaces], ([value, gone]) =>
				value.places.filter((id) => !gone.includes(id)),
			),
			passes: self.derive([doc], ([value]) => value.passes),
			holding: self.derive([holdingState], ([value]) => value),
			setReserve: ({ percent }, ctx) =>
				asServer(async (root) => {
					const next = clampPercent(percent);
					if (doc.value.keep[FIVE_HOUR] !== next) {
						await doc.change((draft) => {
							draft.keep = { ...draft.keep, [FIVE_HOUR]: next };
						}, root);
					}
					if (next <= 0) clearHolding();
					return null;
				}, ctx),
			setOperational: ({ workspace, on }, ctx) =>
				asServer(async (root) => {
					if (doc.value.places.includes(workspace) !== on) {
						await doc.change((draft) => {
							const places = draft.places;
							draft.places = on ? [...places, workspace] : places.filter((id) => id !== workspace);
						}, root);
					}
					// A mark makes sessions there inactive: their gates wake and report `left`, and when no live place is
					// marked at all nothing can be held, so the memory goes at once.
					if (effectivePlaces().length === 0) clearHolding();
					return null;
				}, ctx),
			ask: async ({ session, conversation, provider, model }) => {
				const now = epochNow();
				const t = timings();
				const percent = keep();
				const storedPass = doc.value.passes[session];
				if (storedPass !== undefined) prunePass(session, storedPass);
				maybeRead(provider, percent, now, t);
				const reading = store.readings.value[provider];
				const key = holdKey(session, conversation);
				const held = holding.get(key);
				const end = heldUntil(reading, percent, now, t);
				if (end !== undefined) {
					putHolding({
						session,
						conversation,
						provider,
						model,
						until: end,
						resetAt: reading?.resetAt ?? NO_TIME,
					});
					return { kind: "hold" as const, forMs: Math.max(0, end - now) };
				}
				if (held === undefined) return { kind: "go" as const };
				// A hold that was in force is over. Within its same window, the reset may have passed while its margin
				// (or a lane slot) still runs: wait it out.
				if (reading !== undefined && reading.resetAt !== NO_TIME && reading.resetAt <= now && held.until > now) {
					return { kind: "hold" as const, forMs: held.until - now };
				}
				const lane = laneKeyOf(provider, model);
				const claimed = await store.claimLane({ provider, model }, background);
				if (claimed.kind === "claimed") {
					sessionSlots.set(session, { lane, at: claimed.at });
					dropSession(session);
					return { kind: "go" as const };
				}
				const slot = sessionSlots.get(session);
				if (slot !== undefined && slot.lane === lane && slot.at === claimed.at) {
					// Another conversation of this session took the slot: they leave together.
					dropHolding(key);
					return { kind: "go" as const };
				}
				putHolding({
					session,
					conversation,
					provider,
					model,
					until: claimed.until,
					resetAt: held.resetAt,
				});
				return { kind: "hold" as const, forMs: Math.max(1, claimed.until - now) };
			},
			left: async ({ session, conversation }) => {
				dropHolding(holdKey(session, conversation));
				return null;
			},
			leftAll: async ({ session }) => {
				dropSession(session);
				return null;
			},
			resumeNow: ({ session }, ctx) =>
				asServer(async (root) => {
					const entries = [...holding.values()].filter((entry) => entry.session === session);
					if (entries.length === 0) return null;
					let reset = NO_TIME;
					let until = NO_TIME;
					for (const entry of entries) {
						if (entry.resetAt > reset) reset = entry.resetAt;
						if (entry.until > until) until = entry.until;
					}
					const pass = reset > NO_TIME ? reset : until;
					await doc.change((draft) => {
						const passes = { ...draft.passes };
						const now = epochNow();
						for (const id of Object.keys(passes)) if ((passes[id] ?? 0) <= now) delete passes[id];
						passes[session] = pass;
						draft.passes = passes;
					}, root);
					dropSession(session);
					return null;
				}, ctx),
			forgetSession: ({ session }, ctx) =>
				asServer(async (root) => {
					dropSession(session);
					sessionSlots.delete(session);
					const value = doc.value;
					if (!value.places.includes(session) && !Object.hasOwn(value.passes, session)) return null;
					await doc.change((draft) => {
						if (draft.places.includes(session)) draft.places = draft.places.filter((id) => id !== session);
						if (Object.hasOwn(draft.passes, session)) {
							const passes = { ...draft.passes };
							delete passes[session];
							draft.passes = passes;
						}
					}, root);
					return null;
				}, ctx),
		};
	});

	host.serve(AutoResumeActive, ({ session }, self) => {
		const store = self.get(AutoResumeStore, {});
		const reserve = self.get(AutoResumeReserve, {});
		const answers = self.get(Gives, { workspace: session, callerKey: callerKey({ kind: "server" }) }).answers;
		const active = self.derive(
			[store.on, reserve.percent, reserve.operational, answers],
			([on, percent, places, given]) => {
				const path = pathOf(given, session);
				return path !== undefined && activeFor({ on, keep: percent, places }, path);
			},
		);
		const pass = self.derive([reserve.passes], ([passes]) => passes[session] ?? NO_TIME);
		return {
			active: self.derive([active], ([value]) => value),
			pass: self.derive([pass], ([value]) => value),
		};
	});
}
