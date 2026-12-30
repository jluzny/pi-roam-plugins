// The server side: the switch, the stored rows and timer, a worker's reports and a conversation's pause.

import {
	type Admission,
	type AdmitSelf,
	allow,
	constant,
	contribute,
	defineFacet,
	deny,
	forbidden,
	type PiRoamPrincipal,
	type SessionId,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import { callerKey, SessionAccess, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { UsageSources } from "./contract.server.ts";
import { AutoResumeSettings, Pause, Reports } from "./contract.ts";
import { autoResumePlugin } from "./plugin.ts";
import { AutoResumeStore, serveStore } from "./store.ts";

type PauseTick = "read" | "send";
type Granted = { granted: PauseTick[] };

const PAUSE_ALL: Admission<Granted> = allow({ granted: ["read", "send"] });
const NOT_LET_IN = deny("auto-resume: not let in on this session");

/** People let in on the session hold the pause; `read` comes with their Read, `send` with their Send. */
function admitPause(
	{ session }: { readonly session: SessionId; readonly conversation: unknown },
	principal: PiRoamPrincipal,
	self: AdmitSelf,
): Watchable<Admission<Granted>> {
	if (principal.kind === "server") return constant(PAUSE_ALL);
	if (principal.kind !== "person") return constant(deny("auto-resume: only people see a pause"));
	const access = self.get(SessionAccess, { session, callerKey: callerKey(principal) }).answer;
	return self.derive([access], ([answer]) => {
		if (answer === null) return NOT_LET_IN;
		const granted: PauseTick[] = [];
		if (answer.ticks.includes("read")) granted.push("read");
		if (answer.ticks.includes("send")) granted.push("send");
		return granted.length === 0 ? NOT_LET_IN : allow({ granted });
	});
}

export default defineFacet((host) => {
	host.serve(UsageSources, { compose: (table) => table[0]?.value });
	serveStore(host);
	contribute(host, autoResumePlugin.id("cleanup"), (self) => {
		const store = self.get(AutoResumeStore, {});
		self.contribute(SessionRemoved, async (session, ctx) => {
			await store.forgetSession({ session }, ctx);
		});
	});
	thingServer(host, AutoResumeSettings, {
		implement: ({ self }) => {
			const store = self.get(AutoResumeStore, {});
			return {
				on: () => store.on,
				set: async ({ on }, ctx) => {
					await store.set({ on }, ctx);
					return null;
				},
				check: (_args, ctx) => store.usage({}, ctx),
			};
		},
		making: async ({ workspace }, ctx) => {
			// The seed is made in Pi itself; a copy made anywhere below it would flip this Pi's one switch.
			const pi = await (await ctx.get(Things, {})).pi({}, ctx);
			if (workspace !== pi) throw forbidden("auto-resume: the setting lives only in Pi");
		},
	});
	host.serve(
		Reports,
		(_params, principal, _admitted, self) => {
			const store = self.get(AutoResumeStore, {});
			return {
				failed: async (report, ctx) => {
					if (principal.kind !== "worker") return null;
					await store.failed({ session: principal.session, report }, ctx);
					return null;
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "worker" ? allow({}) : deny("auto-resume: only a session's worker reports")),
			accepts: { 1: { methods: { failed: { args: (args) => args } } } },
		},
	);
	host.serve(
		Pause,
		({ session, conversation }, _principal, _admitted, self) => {
			const store = self.get(AutoResumeStore, {});
			const row = self.liveQuery(store.row.one, { session, conversation }, { first: 1 });
			return {
				row: () => self.derive([row], ([{ rows }]) => rows[0] ?? null),
				resumeNow: async (ctx) => {
					await store.resumeNow({ session, conversation }, ctx);
					return null;
				},
				cancel: async (ctx) => {
					await store.cancel({ session, conversation }, ctx);
					return null;
				},
			};
		},
		{ admit: admitPause },
	);
});
