// The server facet's store: one local object per host over the three frozen tables, the one Core and the backend.
import { AsyncLocalStorage } from "node:async_hooks";
import * as pi from "@earendil-works/pi-roam/v1";
import { callerOf, RequestOutcomeOf, raiseAsServer, ServerRuntime, Things } from "@earendil-works/pi-roam/v1/server";
import { listProfiles, suggestProfile } from "../backends/index.ts";
import * as c from "../contract.ts";
import * as core from "../core/index.ts";
import * as iface from "../interface.ts";
import { messages } from "../messages.ts";
import { NoticeEntry, WaitingNotice } from "../notice.ts";
import { type NoticeRow, NoticesTable } from "../notice-store.ts";
import { hermesBridgePlugin } from "../plugin.ts";
import * as tables from "../store.ts";
import { createProfilesBackend } from "./backend.ts";
import * as rules from "./rules.ts";

export const HermesBridgeStore = hermesBridgePlugin.local("store", {
	version: 3,
	params: {},
	members: {
		/** The settings rows as stored; `composed` makes a row, `readOnly` and `choice` into the settings. */
		settings: pi.queries(c.StoredSettings, { ofThing: pi.obj({ thing: c.SettingsId }) }),
		readOnly: pi.queries(c.StoredListedSkill, { ofThing: pi.obj({ thing: c.SettingsId }) }),
		choice: pi.queries(c.StoredSkillsChoice, { ofThing: pi.obj({ thing: c.SettingsId }) }),
		created: pi.queries(c.CreatedEntry, { ofThing: pi.obj({ thing: c.SettingsId }) }),
		/** A row while the thing's recording is switched off. */
		recordOff: pi.queries(pi.obj({ off: pi.bool() }), { ofThing: pi.obj({ thing: c.SettingsId }) }),
		changes: pi.queries(c.Change, { ofThing: pi.obj({ thing: c.SettingsId }) }),
		notices: pi.queries(NoticeEntry, { ofThing: pi.obj({ thing: c.SettingsId }) }),
	},
});

type WArgs = { thing: string; session: string; conversation: string; onServerMachine: boolean };
type CArgs = WArgs & { toolCall: string; origin: c.WorkerOrigin };
type ProfileList = { profiles: string[]; suggested: string[]; canConnect: boolean; problem: string | null };
type X = pi.Ctx<pi.PiRoamPrincipal>;
export type Ops = {
	init(thing: c.SettingsId, patch: c.SomeSettings, workspace: pi.WorkspaceId, by: pi.Source, x: X): Promise<null>;
	set(thing: c.SettingsId, patch: c.SomeSettings, workspace: pi.WorkspaceId, caller: pi.Caller, x: X): Promise<null>;
	/** An agent's change (the `setup` tick): the Settings page's rules, and nothing loosened (`core/agent.ts`). */
	configure(thing: c.SettingsId, patch: c.SomeSettings, caller: pi.Caller, x: X): Promise<null>;
	/** What an agent can choose from (the `inspect` tick): no change, memory or skill text. */
	choices(thing: c.SettingsId, at: pi.WorkspaceId | undefined, caller: pi.Caller, x: X): Promise<c.Choices>;
	approve(thing: string, id: string, by: string | null, x: X): Promise<null>;
	reject(thing: string, id: string, by: string | null, x: X): Promise<null>;
	undo(thing: string, id: string, by: string | null, x: X): Promise<null>;
	removeCreated(thing: string, entry: c.CreatedEntry, x: X): Promise<null>;
	removeThing(thing: string, x: X): Promise<null>;
	profiles(thing: string, workspace: pi.WorkspaceId, caller: pi.Caller, x: X): Promise<ProfileList>;
	skillsOf(
		thing: string,
		profile: string,
		workspace: pi.WorkspaceId,
		caller: pi.Caller,
		x: X,
	): Promise<core.SkillsOfAnswer>;
	connection(thing: string, x: X): Promise<core.ConnectionsAnswer>;
	/** The recorded conversations of `thing` with their sessions' names; no text. */
	recorded(thing: string, x: X): Promise<c.RecordedConversation[]>;
	deleteRecorded(thing: string, only: core.RecordedAt | undefined, x: X): Promise<null>;
	record(a: WArgs & { messages: readonly core.Typed[] }, x: X): Promise<iface.Result<{ recorded: number }>>;
	prompt(a: WArgs & { tools: readonly string[] }, x: X): Promise<core.PromptAnswer>;
	recall(a: WArgs & { message: string }, x: X): Promise<core.RecallAnswer>;
	offer(a: WArgs, x: X): Promise<core.OfferAnswer>;
	review(a: WArgs, x: X): Promise<core.ReviewAnswer>;
	memoryChange(
		a: CArgs & { target: iface.Target; changes: readonly iface.MemoryChange[] },
		x: X,
	): Promise<core.ChangeAnswer>;
	providerCall(a: CArgs & { name: string; args: iface.Json }, x: X): Promise<core.CallAnswer>;
	skillRead(a: WArgs & { name: string; file?: string }, x: X): Promise<core.SkillReadAnswer>;
	skillChange(a: CArgs & { changes: readonly iface.SkillChange[] }, x: X): Promise<core.ChangeAnswer>;
	search(
		a: WArgs & { ask: { query: string } | { session: string; around: string } },
		x: X,
	): Promise<core.SearchAnswer>;
};

/** The settings of a stored row: its usable skill choice, with the read-only flags of `marks` and the record switch. */
export const composed = (
	row: c.StoredSettings,
	marks: readonly { readonly profile: string; readonly name: string }[],
	saved: c.StoredSkillsChoice | undefined,
	recordOff: boolean,
): c.Settings =>
	withReadOnly({ ...row, record: !recordOff, skills: core.usableSkillChoice(row.skills, row.profile, saved) }, marks);

/** `settings` with the read-only flags of `marks` on their listed entries. */
const withReadOnly = (
	settings: c.Settings,
	marks: readonly { readonly profile: string; readonly name: string }[],
): c.Settings => ({
	...settings,
	skills: {
		choose: settings.skills.choose,
		listed: settings.skills.listed.map(({ profile, name }) =>
			marks.some((m) => m.profile === profile && m.name === name)
				? { profile, name, readOnly: true }
				: { profile, name },
		),
	},
});
const markFromRow = (r: { profile: string; name: string }) => ({ profile: r.profile, name: r.name });
const settingsFromRow = (r: tables.SettingsRow): c.StoredSettings => ({
	backend: r.backend,
	mode: r.mode,
	profile: r.profile,
	skills: r.skills,
	providerTools: r.providerTools,
	reviewModel: r.reviewModel,
});
// The row's `thing` is its key, not part of the contract's CreatedEntry (`{ profile, name }`).
const createdFromRow = (r: tables.CreatedRow): c.CreatedEntry => ({ profile: r.profile, name: r.name });
const changeFromRow = (r: tables.ChangeRow): c.Change => ({
	...r,
	folder: r.folder ?? null,
	reverse: r.reverse ?? null,
	result: r.result ?? null,
	after: r.after ?? null,
	reason: r.reason ?? null,
	by: r.by ?? null,
});
const changeRow = (ch: c.Change): tables.ChangeRow => {
	const row: Record<string, unknown> = { ...ch, thing: ch.thing };
	for (const key of ["folder", "reverse", "result", "after", "reason", "by"]) if (row[key] === null) delete row[key];
	return row as never;
};
const PROBLEMS: Record<string, "serverProfilesMissing" | "serverProfilesFailed" | "serverProfilesUnreadable"> = {
	"the hermes command was not found": "serverProfilesMissing",
	"hermes profile list failed": "serverProfilesFailed",
	"the output of hermes profile list could not be read": "serverProfilesUnreadable",
};
const problemText = (p: string | null): string | null =>
	p === null ? null : PROBLEMS[p] === undefined ? p : messages.in(undefined)(PROBLEMS[p]);
const z = (v: { message?: unknown; reason?: unknown }): never => {
	throw pi.invalid("args", `hermes-bridge: ${String(v.message ?? v.reason)}`);
};
const checkOrigin = (o: string): void => {
	if (o !== "agent" && o !== "review") throw pi.invalid("args", "bad origin");
};
const collect = async <T>(rows: AsyncIterable<T>): Promise<T[]> => {
	const out: T[] = [];
	for await (const row of rows) out.push(row);
	return out;
};
const folderFor = (root: X, w: pi.WorkspaceId) => rules.projectFolderOf(root, w).catch(() => undefined);

/** Serves the store and returns the operations, backed by the live local object. */
export function serveStore(host: pi.FacetHost<pi.PiRoamPrincipal>): Ops {
	let live: Ops | undefined;
	host.serve(HermesBridgeStore, (_params, self) => {
		const st = self.table(tables.SettingsTable);
		const ct = self.table(tables.CreatedTable);
		const cht = self.table(tables.ChangesTable);
		const rot = self.table(tables.ReadOnlyTable);
		const cot = self.table(tables.ChoiceTable);
		const nt = self.table(NoticesTable);
		const oft = self.table(tables.RecordOffTable);
		const rt = self.table(tables.RecordedTable);
		const runtime = self.registry(ServerRuntime);
		const als = new AsyncLocalStorage<X>();
		const now = (): X => {
			const x = als.getStore();
			if (x === undefined) throw new Error("hermes-bridge: store outside a call");
			return x;
		};
		const inCall = <T>(x: X, fn: () => Promise<T>): Promise<T> => als.run(x, fn);
		const root = <T>(x: X, fn: (r: X) => Promise<T>): Promise<T> => runtime.value.host.root(fn, x);
		const qCreated = (t: string) => pi.query(tables.CreatedTable).where((r) => pi.eq(r.thing, t as c.SettingsId));
		const qNotices = (t: string) => pi.query(NoticesTable).where((r) => pi.eq(r.thing, t as c.SettingsId));
		const noticeFromRow = (r: NoticeRow): NoticeEntry => ({ thing: r.thing, request: r.request });
		const qChanges = (t: string) => pi.query(tables.ChangesTable).where((r) => pi.eq(r.thing, t as c.SettingsId));
		const qSettings = (t: c.SettingsId) => pi.query(tables.SettingsTable).where((r) => pi.eq(r.thing, t));
		const qReadOnly = (t: string) => pi.query(tables.ReadOnlyTable).where((r) => pi.eq(r.thing, t as c.SettingsId));
		/** A thing's stored settings with their read-only flags; `undefined` when it has no row. */
		const storedSettings = async (t: string, x: X): Promise<c.Settings | undefined> => {
			const r = await st.get({ thing: t as c.SettingsId }, x);
			if (r === undefined) return undefined;
			const marks = (await collect(rot.rows(qReadOnly(t), x))).map(markFromRow);
			const saved = await cot.get({ thing: t as c.SettingsId }, x);
			const off = await oft.get({ thing: t as c.SettingsId }, x);
			return composed(settingsFromRow(r), marks, saved?.skills, off !== undefined);
		};
		const qRecorded = (t: string) => pi.query(tables.RecordedTable).where((r) => pi.eq(r.thing, t as c.SettingsId));
		const createdOf = async (t: string, x: X): Promise<c.CreatedEntry[]> =>
			(await collect(ct.rows(qCreated(t), x))).map(createdFromRow);
		const changesOf = async (t: string, x: X): Promise<c.Change[]> =>
			(await collect(cht.rows(qChanges(t), x))).map(changeFromRow);

		/** Writes the change (trimming finished rows); false when the settings are gone or 'from' no longer matches. */
		const saveChange = (ch: c.Change, from?: c.ChangeStatus): Promise<boolean> =>
			self.tx(async (tx) => {
				if ((await tx.get(st, { thing: ch.thing as c.SettingsId })) === undefined) return false;
				if (from !== undefined && (await tx.get(cht, { key: ch.key }))?.status !== from) return false;
				tx.put(cht, changeRow(ch));
				const existing = (await collect(tx.rows(cht, qChanges(ch.thing)))).map(changeFromRow);
				const kept = new Set(core.keepChanges([...existing.filter((r) => r.key !== ch.key), ch]).map((r) => r.key));
				for (const r of existing) if (r.key !== ch.key && !kept.has(r.key)) tx.delete(cht, { key: r.key });
				return true;
			}, now());

		const store: core.CoreStore = {
			getSettings: (t) => storedSettings(t, now()),
			// The flags go in their own table, in the same transaction: a row never shows without them.
			saveSettings: (t, s) =>
				self.tx(async (tx) => {
					const thing = t as c.SettingsId;
					const listed = s.skills.listed.map(({ profile, name }) => ({ profile, name }));
					const skills = { choose: s.skills.choose, listed };
					const { record, ...fields } = s;
					tx.put(st, { thing, ...fields, skills });
					if (record) tx.delete(oft, { thing });
					else tx.put(oft, { thing });
					tx.put(cot, { thing, skills });
					const marked = s.skills.listed.filter((entry) => entry.readOnly === true);
					for (const old of await collect(tx.rows(rot, qReadOnly(t)))) {
						if (!marked.some((e) => e.profile === old.profile && e.name === old.name)) {
							tx.delete(rot, { thing, profile: old.profile, name: old.name });
						}
					}
					for (const { profile, name } of marked) tx.put(rot, { thing, profile, name });
				}, now()),
			listCreated: (t) => createdOf(t, now()),
			addCreated: (t, e) =>
				self.tx(async (tx) => {
					if ((await tx.get(st, { thing: t as c.SettingsId })) !== undefined)
						tx.put(ct, { thing: t as c.SettingsId, profile: e.profile, name: e.name });
				}, now()),
			removeCreated: (t, e) =>
				self.tx((tx) => tx.delete(ct, { thing: t as c.SettingsId, profile: e.profile, name: e.name }), now()),
			changeByKey: async (key) => {
				const r = await cht.get({ key }, now());
				return r === undefined ? undefined : changeFromRow(r);
			},
			changeById: async (id) => {
				const page = await cht.page(
					pi.query(tables.ChangesTable).where((r) => pi.eq(r.id, id)),
					1,
					now(),
				);
				return page.items[0] === undefined ? undefined : changeFromRow(page.items[0]);
			},
			putChange: (ch) => saveChange(ch),
			claimChange: (ch, from) => saveChange(ch, from),
			listChanges: (t) => changesOf(t, now()),
			listRecorded: async (t) => [...(await collect(rt.rows(qRecorded(t), now())))],
			putRecorded: (row) =>
				self.tx(async (tx) => {
					if ((await tx.get(st, { thing: row.thing as c.SettingsId })) !== undefined)
						tx.put(rt, { ...row, thing: row.thing as c.SettingsId, entries: [...row.entries] });
				}, now()),
			deleteRecorded: ({ thing, profile, session, conversation }) =>
				self.tx((tx) => tx.delete(rt, { thing: thing as c.SettingsId, profile, session, conversation }), now()),
		};

		/** How long a notice's own bookkeeping may wait for reads of the things layer (never a change's). */
		const NOTICE_WAIT_MS = 10_000;
		const noticeDeadline = (x: X): X => pi.withAbortSignal(AbortSignal.timeout(NOTICE_WAIT_MS), x) as X;
		/** A request's state now: `open`, `gone`, or the kind of its outcome (`resolved`, `declined`, `expired`, `closed`). */
		const requestState = async (x: X, request: string): Promise<string> => {
			const { outcome } = await x.get(RequestOutcomeOf, { request: request as pi.RequestId });
			const state = await pi.until(outcome, (value) => value !== undefined, noticeDeadline(x));
			return (state as { kind?: string } | undefined)?.kind ?? "gone";
		};
		/** The place (workspace) settings thing `thing` lives in; `""` once the thing is gone. */
		const placeOfThing = async (x: X, thing: string): Promise<string> => {
			const ref = await x.get(pi.ThingPlace, { thing: thing as pi.ThingId });
			try {
				const workspace = await pi.until(ref.workspace, (value) => typeof value === "string", noticeDeadline(x));
				return workspace ?? "";
			} finally {
				ref.release();
			}
		};
		/** How often the notice reconcile sweeps every place, as a safety net behind the calls that run it at once. */
		const NOTICE_SWEEP_MS = 5_000;
		/** Whether the bridge of `thing` is on: its settings exist, the backend is Hermes and a profile is chosen. */
		const bridgeOn = async (thing: string, x: X): Promise<boolean> => {
			const row = await st.get({ thing: thing as c.SettingsId }, x);
			return row !== undefined && row.backend === "hermes" && row.profile !== "";
		};
		/** How many changes of `thing` wait for a person's approval. */
		const waitingCount = async (thing: string, x: X): Promise<number> => {
			let count = 0;
			for (const row of await collect(cht.rows(qChanges(thing), x))) if (row.status === "waiting") count += 1;
			return count;
		};
		/**
		 * The one reconcile of a place's waiting notice (`docs/design.md` §2, "The waiting notice"): whatever waits there and
		 * the bridge is on gets exactly one open notice; nothing waiting gets none. Runs in the thing's own lane, so it
		 * never overlaps `set` or `removeThing` for that thing:
		 * - something waits and no notice of the place is open: raise one (`raiseAsServer`), as the plugin, in the
		 *   workspace the settings thing lives in — the people whose role there reaches Editor, and nobody else;
		 * - nothing waits: the row of a notice that settled is dropped; an open one stays for the person's page to
		 *   close (the server names it in `NoticeState`), and the row goes once it is closed;
		 * - the settings thing is gone: raise nothing (the page closes the notice it still had open).
		 * It names only the settings thing: no memory or skill text, no skill name. Never throws into a change: the
		 * caller reports one line, without content.
		 */
		const reconcileNotice = async (x: X, thing: string): Promise<void> => {
			const row = await nt.get({ thing: thing as c.SettingsId }, x);
			const open = row !== undefined && (await requestState(x, row.request)) === "open";
			const pending = (await bridgeOn(thing, x)) && (await waitingCount(thing, x)) > 0;
			if (!pending) {
				if (row !== undefined && !open) await self.tx((tx) => tx.delete(nt, { thing: row.thing }), x);
				return;
			}
			if (open) return;
			const workspace = await placeOfThing(x, thing);
			if (workspace === "") return;
			// The settings thing may have gone while the place was read: nothing is raised for a thing that is gone.
			if ((await st.get({ thing: thing as c.SettingsId }, x)) === undefined) return;
			const things = await x.get(Things, {});
			try {
				const raised = await raiseAsServer(
					things,
					WaitingNotice,
					{
						workspace: workspace as pi.WorkspaceId,
						input: { thing },
						why: "",
						by: { kind: "plugin", plugin: hermesBridgePlugin.name, name: "waiting" },
					},
					x,
				);
				await self.tx((tx) => tx.put(nt, { thing: thing as c.SettingsId, request: raised.request }), x);
			} finally {
				things.release();
			}
		};
		/**
		 * Reconciles `thing`'s notice after the work that asked for it is done and answered: the caller's answer never
		 * waits for it and never fails because of it. One log line on failure, without any content.
		 */
		const notifyNotice = (thing: string): void => {
			// Its own root context: the call that changed the thing is sealed once it is answered. Nothing here may reach
			// that call's own answer, not even a host that is closing.
			try {
				void runtime.value.host
					.root(
						(own) =>
							lane(thing, () => reconcileNotice(own, thing)).catch(() => {
								// One line, without content: never the change's own failure.
								pi.reportWarning("hermes-bridge: the waiting notice was not reconciled", own);
							}),
						pi.BACKGROUND_CONTEXT,
					)
					.catch(() => undefined);
			} catch {
				// The caller's answer stands: only the notice is behind.
			}
		};
		/** Reconciles every place that has changes waiting or a notice row: the sweep and the start. */
		const reconcileAll = async (x: X): Promise<void> => {
			const things = new Set<string>();
			for (const row of await collect(
				cht.rows(
					pi.query(tables.ChangesTable).where((r) => pi.eq(r.status, "waiting")),
					x,
				),
			))
				things.add(row.thing);
			for (const row of await collect(nt.rows(pi.query(NoticesTable), x))) things.add(row.thing);
			for (const thing of things) {
				try {
					await lane(thing, () => reconcileNotice(x, thing));
				} catch (error) {
					if (x.abortSignal?.aborted === true) throw error;
					pi.reportWarning("hermes-bridge: the waiting notice was not reconciled", x);
				}
			}
		};
		/** The sweep of the reconcile loop: one line on failure, never a throw that would restart the loop's backoff. */
		const sweepNotices = async (x: X): Promise<void> => {
			try {
				await reconcileAll(x);
			} catch (_error) {
				if (x.abortSignal?.aborted === true) return;
				pi.reportWarning("hermes-bridge: the waiting notices were not reconciled", x);
			}
		};

		const lanes = new Map<string, Promise<unknown>>();
		const lane = <T>(key: string, fn: () => Promise<T>): Promise<T> => {
			const next = (lanes.get(key) ?? Promise.resolve()).then(fn, fn);
			const tail = next.catch(() => undefined);
			lanes.set(key, tail);
			void tail.then(() => lanes.get(key) === tail && lanes.delete(key));
			return next;
		};
		const lock = <T>(x: X, key: string, fn: () => Promise<T>): Promise<T> => inCall(x, () => lane(key, fn));

		/** The place a settings thing lives in, where an agent's machine right is read; refused once it is gone. */
		const ownPlace = async (x: X, thing: string): Promise<pi.WorkspaceId> => {
			const workspace = await placeOfThing(x, thing);
			if (workspace === "") throw pi.invalid("args", "hermes-bridge: this settings thing was removed");
			return workspace as pi.WorkspaceId;
		};

		const bundle = self.open<{ core: core.Core; backend: ReturnType<typeof createProfilesBackend> }>(
			async (context) => {
				const backend = createProfilesBackend({
					isOff: async (p) => (await st.get({ thing: p as c.SettingsId }, context))?.backend !== "hermes",
					signal: () => als.getStore()?.abortSignal,
				});
				// A context of its own: the call that started a load is sealed once it is answered.
				const detach = <T>(run: () => Promise<T>): Promise<T> =>
					runtime.value.host.root((own) => inCall(own, run), pi.BACKGROUND_CONTEXT);
				const log = (line: string): void => pi.reportWarning(line, context);
				return { backend, core: new core.Core({ store, backend, detach, log }) };
			},
			async ({ core: instance, backend }) => {
				try {
					await instance.close();
				} finally {
					await backend.close();
				}
			},
		);
		const engine = (): core.Core => bundle.value.core;

		self.onLive(async (x) => {
			await inCall(x, async () => {
				const rows = await collect(
					cht.rows(
						pi.query(tables.ChangesTable).where((r) => pi.eq(r.status, "running")),
						x,
					),
				);
				for (const t of new Set(rows.map((r) => r.thing))) await engine().settleRunning(t);
			});
			// The waiting notices: reconciled at start (a change that committed before its notice was raised, one queued
			// before this update, a notice that settled while the server was down), then swept as a safety net behind the
			// calls that reconcile at once (a raise that failed, a notice closed or expired while a change still waits).
			await sweepNotices(x);
			for (;;) {
				try {
					await pi.sleep(NOTICE_SWEEP_MS, x);
				} catch {
					return; // The server ended: the live context is aborted.
				}
				if (x.abortSignal?.aborted === true) return;
				await sweepNotices(x);
			}
		});

		const place = async (t: string) => ({ thing: t, settings: await engine().getSettings(t) });
		const wcall = async (a: WArgs): Promise<core.WorkerCall> => ({
			thing: a.thing,
			settings: await engine().getSettings(a.thing),
			session: a.session,
			conversation: a.conversation,
			onServerMachine: a.onServerMachine,
		});
		const settle = (v: unknown): null => {
			if (v && typeof v === "object" && (v as { ok?: unknown }).ok === false) z(v as never);
			return null;
		};
		const ccall = async (a: CArgs): Promise<core.ChangeCall> => {
			checkOrigin(a.origin);
			return { ...(await wcall(a)), toolCall: a.toolCall };
		};

		/** Refuses an agent's change from `base` to `next` that would loosen anything (`core/agent.ts`). */
		const notLooser = (base: c.Settings, next: c.Settings): void => {
			const why = core.agentLoosening(base, next);
			if (why !== null) throw pi.forbidden(`hermes-bridge: ${why}`);
		};
		/**
		 * What an agent's new setting at `w` is measured against: the setting in effect there. None for an agent where
		 * Hermes was turned off (Disable here, Inherit things off): making one there would turn it back on.
		 */
		const inheritedAt = async (w: pi.WorkspaceId, x: X): Promise<c.Settings> => {
			const { near, off } = await root(x, (r) => rules.settingsAt(r, w));
			if (off) {
				throw pi.forbidden(
					"hermes-bridge: Hermes is turned off here (Disable here, or Inherit things off), so an agent makes no " +
						"setting here; a person turns it on again or makes one.",
				);
			}
			return (near === undefined ? undefined : await storedSettings(near, x)) ?? c.DEFAULT_SETTINGS;
		};

		live = {
			init: async (t, p, w, by, x) => {
				const answer = await lock(x, t, async () => {
					const next = rules.initialSettings(p);
					const base = by.kind === "agent" ? await inheritedAt(w, now()) : undefined;
					if (base !== undefined) notLooser(base, next);
					if (rules.needsMachineRight(c.DEFAULT_SETTINGS, next, []))
						await root(x, (r) => rules.requireMachine(r, w, callerOf(by)));
					if (base !== undefined) settle(await engine().checkAgentChoice(t, base, next));
					return settle(await engine().setSettings(t, p));
				});
				notifyNotice(t);
				return answer;
			},
			set: async (t, p, w, caller, x) => {
				const answer = await lock(x, t, async () => {
					const cur = await storedSettings(t, now());
					if (cur === undefined) throw pi.invalid("args", "hermes-bridge: this settings thing was removed");
					if (rules.needsMachineRight(cur, rules.mergeSettings(cur, p), await createdOf(t, now())))
						await root(x, (r) => rules.requireMachine(r, w, caller));
					return settle(await engine().setSettings(t, p));
				});
				// Turning the bridge off or on, or changing its mode or profile, changes what the notice should be.
				notifyNotice(t);
				return answer;
			},
			configure: async (t, p, caller, x) => {
				if (caller.kind !== "agent") throw pi.forbidden("hermes-bridge: configure is for agents");
				// One lane with `set`: what is checked is what is changed, or nothing is.
				const answer = await lock(x, t, async () => {
					const cur = await storedSettings(t, now());
					if (cur === undefined) throw pi.invalid("args", "hermes-bridge: this settings thing was removed");
					const next = rules.mergeSettings(cur, p);
					notLooser(cur, next);
					if (rules.needsMachineRight(cur, next, await createdOf(t, now()))) {
						// The right at the place the thing lives in, wherever the agent holds it.
						await root(x, async (r) => rules.requireMachine(r, await ownPlace(r, t), caller));
					}
					settle(await engine().checkAgentChoice(t, cur, next));
					return settle(await engine().setSettings(t, p));
				});
				notifyNotice(t);
				return answer;
			},
			choices: (t, at, caller, x) =>
				inCall(x, async () => {
					const settings = await engine().getSettings(t);
					const made = await createdOf(t, now());
					const canConnect = await root(x, async (r) => rules.machineAllowed(r, await ownPlace(r, t), caller));
					let profiles = rules.usedProfiles(settings, made);
					let problem: string | null = null;
					if (canConnect) {
						const listed = await listProfiles();
						profiles = [...new Set([...listed.profiles, ...profiles])];
						problem = problemText(listed.problem);
					}
					// Without the machine right nothing is started for a setting that is off.
					const probe = canConnect || settings.backend === "hermes";
					const answer = await engine().choices({ thing: t, settings }, profiles, probe);
					const where = at ?? (await root(x, (r) => ownPlace(r, t)));
					const inEffect = (await root(x, (r) => rules.settingsAt(r, where))).near === t;
					return { ...answer, canConnect, problem, inEffect };
				}),
			approve: async (t, id, by, x) => {
				const answer = await inCall(x, async () => settle(await engine().approve(await place(t), id, by)));
				notifyNotice(t);
				return answer;
			},
			reject: async (t, id, by, x) => {
				const answer = await inCall(x, async () => settle(await engine().reject(await place(t), id, by)));
				notifyNotice(t);
				return answer;
			},
			undo: async (t, id, by, x) => {
				const answer = await inCall(x, async () => settle(await engine().undo(await place(t), id, by)));
				notifyNotice(t);
				return answer;
			},
			removeCreated: (t, e, x) => inCall(x, async () => settle(await engine().removeCreated(t, e))),
			removeThing: (t, x) =>
				lock(x, t, async () => {
					// A notice still open stays named (its row stays too) so the person's card can close it; a notice that
					// settled goes with its thing. Nothing is raised for a removed thing: the reconcile runs in this lane
					// and finds the settings gone.
					const row = await nt.get({ thing: t as c.SettingsId }, now());
					const open = row !== undefined && (await requestState(now(), row.request)) === "open";
					await self.tx((tx) => {
						tx.delete(st, { thing: t as c.SettingsId });
						tx.deleteWhere(ct, (r) => pi.eq(r.thing, t as c.SettingsId));
						tx.deleteWhere(rot, (r) => pi.eq(r.thing, t as c.SettingsId));
						tx.delete(cot, { thing: t as c.SettingsId });
						tx.delete(oft, { thing: t as c.SettingsId });
						tx.deleteWhere(rt, (r) => pi.eq(r.thing, t as c.SettingsId));
						tx.deleteWhere(cht, (r) => pi.eq(r.thing, t as c.SettingsId));
						if (!open) tx.delete(nt, { thing: t as c.SettingsId });
					}, now());
					await engine().closeThing(t);
					return null;
				}),
			profiles: (t, w, caller, x) =>
				inCall(x, async () => {
					const s = await engine().getSettings(t);
					const made = await createdOf(t, now());
					if (!(await root(x, (r) => rules.machineAllowed(r, w, caller))))
						return { profiles: rules.usedProfiles(s, made), suggested: [], canConnect: false, problem: null };
					const listed = await listProfiles();
					let suggested: string[] = [];
					if (s.profile === "") {
						const folder = await root(x, (r) => folderFor(r, w));
						if (folder !== undefined) suggested = await suggestProfile(folder);
					}
					const profiles = [...listed.profiles];
					return { profiles, suggested, canConnect: true, problem: problemText(listed.problem) };
				}),
			skillsOf: (t, p, w, caller, x) =>
				inCall(x, async () => {
					const s = await engine().getSettings(t);
					if (s.backend === "off") return iface.failure("unavailable", messages.in(undefined)("serverBackendOff"));
					if (
						!rules.usedProfiles(s, await createdOf(t, now())).includes(p) &&
						!(await root(x, (r) => rules.machineAllowed(r, w, caller)))
					)
						return iface.failure("refused", messages.in(undefined)("serverProfileNotAllowed"));
					return await engine().skillsOf(await place(t), p);
				}),
			connection: (t, x) => inCall(x, async () => engine().connectionInfo(await place(t))),
			recorded: (t, x) =>
				inCall(x, async () => {
					const names = new Map<string, string>();
					const rows = await engine().recorded(t);
					for (const { session } of rows) {
						if (names.has(session)) continue;
						// Read as the caller: a session they may not see stays unnamed.
						const name = await rules.sessionName(x, session as pi.SessionId).catch(() => "");
						names.set(session, name);
					}
					return rows.map((row) => ({ ...row, name: names.get(row.session) ?? "" }));
				}),
			deleteRecorded: (t, only, x) => inCall(x, async () => settle(await engine().deleteRecorded(t, only))),
			record: (a, x) => inCall(x, async () => engine().record(await wcall(a), a.messages)),
			prompt: (a, x) => inCall(x, async () => engine().prompt(await wcall(a), [...a.tools])),
			recall: (a, x) => inCall(x, async () => engine().recall(await wcall(a), a.message)),
			offer: (a, x) => inCall(x, async () => engine().offer(await wcall(a))),
			review: (a, x) => inCall(x, async () => engine().review(await wcall(a))),
			memoryChange: (a, x) =>
				inCall(x, async () => {
					const answer = await engine().memoryChange(await ccall(a), a.target, [...a.changes], a.origin);
					if (answer.ok && answer.kind === "waiting") notifyNotice(a.thing);
					return answer;
				}),
			providerCall: (a, x) =>
				inCall(x, async () => {
					const call = await ccall(a);
					const answer = await engine().providerCall(call, a.name, a.args, a.origin);
					if (answer.ok && answer.kind === "waiting") notifyNotice(a.thing);
					return answer;
				}),
			skillRead: (a, x) => inCall(x, async () => engine().skillRead(await wcall(a), a.name, a.file)),
			skillChange: (a, x) =>
				inCall(x, async () => {
					const answer = await engine().skillChange(await ccall(a), [...a.changes], a.origin);
					if (answer.ok && answer.kind === "waiting") notifyNotice(a.thing);
					return answer;
				}),
			search: (a, x) => inCall(x, async () => engine().search(await wcall(a), a.ask)),
		};

		return {
			recordOff: self.queries(
				oft,
				{ map: () => ({ off: true }) },
				{
					ofThing: ({ thing }: { thing: c.SettingsId }) =>
						pi.query(tables.RecordOffTable).where((r) => pi.eq(r.thing, thing)),
				},
			),
			settings: self.queries(
				st,
				{ map: settingsFromRow },
				{ ofThing: ({ thing }: { thing: c.SettingsId }) => qSettings(thing) },
			),
			readOnly: self.queries(
				rot,
				{ map: markFromRow },
				{ ofThing: ({ thing }: { thing: c.SettingsId }) => qReadOnly(thing) },
			),
			choice: self.queries(
				cot,
				{ map: (r: { skills: c.StoredSkillsChoice }) => r.skills },
				{
					ofThing: ({ thing }: { thing: c.SettingsId }) =>
						pi.query(tables.ChoiceTable).where((r) => pi.eq(r.thing, thing)),
				},
			),
			created: self.queries(
				ct,
				{ map: createdFromRow },
				{ ofThing: ({ thing }: { thing: c.SettingsId }) => qCreated(thing) },
			),
			changes: self.queries(
				cht,
				{ map: changeFromRow },
				{ ofThing: ({ thing }: { thing: c.SettingsId }) => qChanges(thing) },
			),
			notices: self.queries(
				nt,
				{ map: noticeFromRow },
				{ ofThing: ({ thing }: { thing: c.SettingsId }) => qNotices(thing) },
			),
		};
	});
	return new Proxy({} as Ops, {
		get(_t, k) {
			if (live === undefined) throw new Error("hermes-bridge: the store is not live");
			return Reflect.get(live, k);
		},
	});
}
