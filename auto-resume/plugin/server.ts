// The server side: the switch, the stored rows and timer, a worker's reports, the reserve's gate and a session's pause.

import {
	type Admission,
	type AdmitSelf,
	allow,
	BACKGROUND_CONTEXT as background,
	constant,
	contribute,
	defineFacet,
	deny,
	epochNow,
	forbidden,
	NO_TIME,
	type PiRoamPrincipal,
	type SessionId,
	untilAborted,
	type Watchable,
} from "@earendil-works/pi-roam/v1";
import { callerKey, SessionAccess, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { UsageSources } from "./contract.server.ts";
import { AutoResumeSettings, Gate, Held, Pause, Reports } from "./contract.ts";
import { autoResumePlugin } from "./plugin.ts";
import { AutoResumeActive, AutoResumeReserve } from "./reserve-object.ts";
import { serveReserve } from "./reserve-store.ts";
import { AutoResumeStore, serveStore } from "./store.ts";

type SessionTick = "read" | "send";
type Granted = { granted: SessionTick[] };

const ALL_TICKS: Admission<Granted> = allow({ granted: ["read", "send"] });
const NOT_LET_IN = deny("auto-resume: not let in on this session");

/** People let in on the session hold its ticks; `read` comes with their Read, `send` with their Send. */
function admitPeople(what: string) {
	return (
		{ session }: { readonly session: SessionId; readonly conversation?: unknown },
		principal: PiRoamPrincipal,
		self: AdmitSelf,
	): Watchable<Admission<Granted>> => {
		if (principal.kind === "server") return constant(ALL_TICKS);
		if (principal.kind !== "person") return constant(deny(`auto-resume: only people see ${what}`));
		const access = self.get(SessionAccess, { session, callerKey: callerKey(principal) }).answer;
		return self.derive([access], ([answer]) => {
			if (answer === null) return NOT_LET_IN;
			const granted: SessionTick[] = [];
			if (answer.ticks.includes("read")) granted.push("read");
			if (answer.ticks.includes("send")) granted.push("send");
			return granted.length === 0 ? NOT_LET_IN : allow({ granted });
		});
	};
}

const admitPause = admitPeople("a pause");
const admitHeld = admitPeople("a hold");

export default defineFacet((host) => {
	host.serve(UsageSources, { compose: (table) => table[0]?.value });
	serveStore(host);
	serveReserve(host);
	contribute(host, autoResumePlugin.id("cleanup"), (self) => {
		const store = self.get(AutoResumeStore, {});
		const reserve = self.get(AutoResumeReserve, {});
		self.contribute(SessionRemoved, async (session, ctx) => {
			await store.forgetSession({ session }, ctx);
			await reserve.forgetSession({ session }, ctx);
		});
	});
	thingServer(host, AutoResumeSettings, {
		implement: ({ self }) => {
			const store = self.get(AutoResumeStore, {});
			const reserve = self.get(AutoResumeReserve, {});
			return {
				on: () => store.on,
				reserve: () => reserve.percent,
				operational: () => reserve.operational,
				set: async ({ on }, ctx) => {
					await store.set({ on }, ctx);
					return null;
				},
				setReserve: async ({ percent }, ctx) => {
					await reserve.setReserve({ percent }, ctx);
					return null;
				},
				setOperational: async ({ workspace, on }, ctx) => {
					await reserve.setOperational({ workspace, on }, ctx);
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
		Gate,
		(_params, principal, _admitted, self) => {
			if (principal.kind !== "worker") throw forbidden("auto-resume: only a session's worker asks the gate");
			const session = principal.session;
			const active = self.get(AutoResumeActive, { session });
			const reserve = self.get(AutoResumeReserve, {});
			self.onLive(async (ctx) => {
				try {
					await untilAborted(ctx);
				} finally {
					// The worker's gate object ended: nothing of its session is held for the page.
					void reserve.leftAll({ session }, background).catch(() => {});
				}
			});
			return {
				active: self.derive([active.active], ([value]) => value),
				pass: self.derive([active.pass], ([value]) => value),
				ask: async ({ conversation, provider, model }, ctx) => {
					const now = epochNow();
					const pass = active.pass.value;
					if (active.active.value !== true || (typeof pass === "number" && pass > now)) {
						await reserve.left({ session, conversation }, ctx).catch(() => {});
						return { kind: "go" as const };
					}
					return await reserve.ask({ session, conversation, provider, model }, ctx);
				},
				left: async ({ conversation }, ctx) => {
					await reserve.left({ session, conversation }, ctx);
					return null;
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(
					principal.kind === "worker" ? allow({}) : deny("auto-resume: only a session's worker asks the gate"),
				),
		},
	);
	host.serve(
		Held,
		({ session }, _principal, _admitted, self) => {
			const reserve = self.get(AutoResumeReserve, {});
			const active = self.get(AutoResumeActive, { session });
			const held = self.derive([active.active, reserve.percent, reserve.holding], ([isActive, percent, holding]) => {
				if (!isActive) return null;
				const entries = holding[session];
				if (entries === undefined || entries.length === 0) return null;
				let until = NO_TIME;
				for (const entry of entries) if (entry.until > until) until = entry.until;
				return until === NO_TIME ? null : { until, percent };
			});
			return {
				held: () => self.derive([held], ([value]) => value),
				resumeNow: async (ctx) => {
					await reserve.resumeNow({ session }, ctx);
					return null;
				},
			};
		},
		{ admit: admitHeld },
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
