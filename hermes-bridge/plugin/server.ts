// The server facet: the settings kind (state from the store's live queries, edit methods mapped to the store's
// operations), its making/deleted hooks, and the worker remote whose place and machine come from the admitted session.
import * as pi from "@earendil-works/pi-roam/v1";
import { givesTo, ServerRuntime, serveRequestTypes, thingServer } from "@earendil-works/pi-roam/v1/server";
import * as c from "./contract.ts";
import { keepChanges } from "./core/index.ts";
import { NoticeState, WaitingNotice } from "./notice.ts";
import { followQuiet, isQuiet, QUIET_TEXT } from "./server/quiet.ts";
import { placeForSession, worksOnServerMachine } from "./server/rules.ts";
import { composed, HermesBridgeStore, type Ops, serveStore } from "./server/store.ts";

const STATE_LIMIT = 1_000;
const personName = (x: pi.Ctx<pi.PiRoamPrincipal>): string | null =>
	x.principal?.kind === "person" ? x.principal.name : null;
const REMOTE = [
	"prompt",
	"recall",
	"offer",
	"review",
	"memoryChange",
	"providerCall",
	"skillRead",
	"skillChange",
	"search",
	"record",
] as const;

export default pi.defineFacet((host, self) => {
	// The waiting notice's request type (`notice.ts`): the server raises one per place whose changes wait.
	serveRequestTypes(self, [WaitingNotice]);
	const ops: Ops = serveStore(host);
	thingServer(host, c.SettingsKind, {
		implement: ({ thing, workspace, caller, self }) => {
			const store = self.get(HermesBridgeStore, {});
			const settingsRow = self.liveQuery(store.settings.ofThing, { thing }, { first: 1 });
			const createdRows = self.liveQuery(store.created.ofThing, { thing }, { first: STATE_LIMIT });
			const readOnlyRows = self.liveQuery(store.readOnly.ofThing, { thing }, { first: STATE_LIMIT });
			const choiceRows = self.liveQuery(store.choice.ofThing, { thing }, { first: 1 });
			const offRows = self.liveQuery(store.recordOff.ofThing, { thing }, { first: 1 });
			// An agent without Admin gets nothing of a setting from above where "Inherit things" is off (`quiet.ts`).
			const runtime = self.registry(ServerRuntime);
			const gives = givesTo(self, workspace, caller);
			const admin = (answers: Readonly<Record<string, { ticks: readonly string[] }>>): boolean =>
				answers[workspace]?.ticks.includes("share") === true;
			let hiding: pi.Watchable<boolean> | undefined;
			const hidden = (): pi.Watchable<boolean> => {
				if (hiding === undefined) {
					if (caller.kind !== "agent") hiding = pi.constant(false);
					else {
						const quiet = self.follow(followQuiet(() => runtime.value.host, thing, workspace));
						hiding = self.derive([gives, quiet], ([answers, is]) => is && !admin(answers));
					}
				}
				return hiding;
			};
			const field =
				<K extends keyof c.StoredSettings>(key: K) =>
				() =>
					self.derive([settingsRow, hidden()], ([{ rows }, no]) => {
						const defaults: c.StoredSettings = c.DEFAULT_SETTINGS;
						return no ? defaults[key] : (rows[0]?.[key] ?? defaults[key]);
					});
			return {
				backend: field("backend"),
				mode: field("mode"),
				profile: field("profile"),
				skills: () =>
					self.derive([settingsRow, readOnlyRows, choiceRows, hidden()], ([{ rows }, marks, choice, no]) =>
						no
							? c.DEFAULT_SETTINGS.skills
							: composed(rows[0] ?? c.DEFAULT_SETTINGS, marks.rows, choice.rows[0], false).skills,
					),
				providerTools: field("providerTools"),
				reviewModel: field("reviewModel"),
				record: () => self.derive([offRows, hidden()], ([{ rows }, no]) => no || rows.length === 0),
				created: () => self.derive([createdRows, hidden()], ([{ rows }, no]) => (no ? [] : rows)),
				// Built only when the granted holder's changes member is read (the edit tick alone gives it).
				changes: () => {
					const changeRows = self.liveQuery(store.changes.ofThing, { thing }, { first: STATE_LIMIT });
					return self.derive([changeRows], ([{ rows }]) => keepChanges(rows));
				},
				set: (patch, x) => ops.set(thing, patch, workspace, caller, x),
				configure: (patch, x) => ops.configure(thing, patch, caller, x),
				choices: async ({ at }, x) => {
					if (
						caller.kind === "agent" &&
						!admin((await pi.until(gives, (v) => v !== undefined, x))!) &&
						(await runtime.value.host.root((root) => isQuiet(root, thing, workspace), x))
					) {
						throw pi.forbidden(`hermes-bridge: ${QUIET_TEXT}`);
					}
					return ops.choices(thing, at, caller, x);
				},
				approve: ({ id }, x) => ops.approve(thing, id, personName(x), x),
				reject: ({ id }, x) => ops.reject(thing, id, personName(x), x),
				undo: ({ id }, x) => ops.undo(thing, id, personName(x), x),
				removeCreated: (entry, x) => ops.removeCreated(thing, entry, x),
				profiles: (x) => ops.profiles(thing, workspace, caller, x),
				skillsOf: ({ profile }, x) => ops.skillsOf(thing, profile, workspace, caller, x),
				connection: (x) => ops.connection(thing, x),
				recorded: (_, x) => ops.recorded(thing, x),
				deleteRecorded: ({ only }, x) => ops.deleteRecorded(thing, only, x),
			};
		},
		// Version 1's skill choice had no read-only flag; a change sent without one keeps what an entry has.
		accepts: {
			// Version 2 had no record switch: a change sent without it keeps it.
			2: { methods: { set: { args: (old) => old }, configure: { args: (old) => old } } },
			1: {
				state: {
					skills: (current) => ({
						choose: current.choose,
						listed: current.listed.map(({ profile, name }) => ({ profile, name })),
					}),
				},
				methods: { set: { args: (old) => old } },
			},
		},
		making: async ({ thing, workspace, input, by }, x) => {
			await x.get(HermesBridgeStore, {});
			await ops.init(thing as c.SettingsId, input, workspace, by, x);
		},
		deleted: async (thing, x) => {
			await x.get(HermesBridgeStore, {});
			await ops.removeThing(thing, x);
		},
	});

	// The server's own word on a place's waiting notice: the page answers only the request named here, never a
	// decision from its own (lagging) view of the change log.
	host.serve(
		NoticeState,
		({ thing }, _principal, _admitted, self) => {
			const store = self.get(HermesBridgeStore, {});
			const settingsRow = self.liveQuery(store.settings.ofThing, { thing }, { first: 1 });
			const changeRows = self.liveQuery(store.changes.ofThing, { thing }, { first: STATE_LIMIT });
			const noticeRows = self.liveQuery(store.notices.ofThing, { thing }, { first: 1 });
			return {
				closing: self.derive([settingsRow, changeRows, noticeRows], ([settings, changes, notices]) => {
					const on = settings.rows[0];
					const waiting = changes.rows.filter((row) => row.status === "waiting").length;
					// A change waits and the bridge is on: nothing to close, whatever the page shows. Otherwise the open
					// notice of the place (the server's row) is the one the page may close.
					if (on !== undefined && on.backend === "hermes" && on.profile !== "" && waiting > 0) return "";
					return notices.rows[0]?.request ?? "";
				}),
			};
		},
		{
			admit: (_params, principal) =>
				pi.constant(
					principal.kind === "person"
						? pi.allow({})
						: pi.deny("hermes-bridge: only a person reads a waiting notice"),
				),
		},
	);

	host.serve(
		c.HermesBridgeWorker,
		(_params, _principal, admitted, self) => {
			self.get(HermesBridgeStore, {});
			const runtime = self.registry(ServerRuntime);
			const session = admitted.session;
			const withPlace =
				<A extends { conversation: string }, R>(
					run: (root: pi.Ctx<pi.PiRoamPrincipal>, thing: string, a: A, onServerMachine: boolean) => Promise<R>,
				) =>
				(a: A, x: pi.Ctx<pi.PiRoamPrincipal>): Promise<R> =>
					runtime.value.host.root(async (root) => {
						const thing = (await placeForSession(root, session)) ?? "";
						const on = await worksOnServerMachine(root, session, a.conversation).catch(() => false);
						return run(root, thing, a, on);
					}, x);
			const wrap = (name: (typeof REMOTE)[number]) =>
				withPlace((r, thing, a, on) => {
					const args = { ...a, thing, session, onServerMachine: on };
					return (ops[name] as (args: never, ctx: typeof r) => Promise<unknown>)(args as never, r) as never;
				});
			return Object.fromEntries(REMOTE.map((name) => [name, wrap(name)])) as never;
		},
		{
			admit: (_params, principal) =>
				pi.constant(
					principal.kind === "worker"
						? pi.allow({ session: principal.session })
						: pi.deny("hermes-bridge: a session's worker only"),
				),
		},
	);
});
