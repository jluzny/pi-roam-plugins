// Records auto-resume's notices in a global list a test reads, and can be told to refuse sends.
import { defineFacet, invalid } from "@earendil-works/pi-roam/v1";
import { Notice } from "../../../alerts/plugin/contract.server.ts";

export type FakeAlertsCall = {
	readonly kind: "send" | "silence";
	readonly session: string;
	readonly event: string;
	readonly failed?: boolean;
};

const calls = (): FakeAlertsCall[] => {
	const found = Reflect.get(globalThis, "autoResumeFakeAlertsCalls");
	if (Array.isArray(found)) return found as FakeAlertsCall[];
	const made: FakeAlertsCall[] = [];
	Reflect.set(globalThis, "autoResumeFakeAlertsCalls", made);
	return made;
};

export default defineFacet((host) => {
	host.serve(Notice, (_params, _self) => ({
		send: async ({ session, event }, _ctx) => {
			const fail = Reflect.get(globalThis, "autoResumeFakeAlertsFail") as string | undefined;
			const readyAt = Reflect.get(globalThis, "autoResumeFakeAlertsReadyAt") as number | undefined;
			const notReady = typeof readyAt === "number" && Date.now() < readyAt;
			const failed = notReady || fail === "all" || (fail === "stop" && event.event.startsWith("stop:"));
			calls().push({ kind: "send", session, event: event.event, ...(failed ? { failed: true } : {}) });
			if (failed) throw invalid("args", "fake alerts: send refused");
			return null;
		},
		silence: async ({ session, event }, _ctx) => {
			calls().push({ kind: "silence", session, event });
			return null;
		},
	}));
});
