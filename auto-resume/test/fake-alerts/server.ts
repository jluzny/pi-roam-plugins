// Records auto-resume's notices in a global list a test reads, and can be told to refuse sends.
import { defineFacet, invalid } from "@earendil-works/pi-roam/v1";
import { Notice } from "../../../alerts/plugin/contract.server.ts";

export type FakeAlertsCall = {
	readonly kind: "send" | "silence";
	readonly session: string;
	readonly event: string;
	readonly also?: string;
	readonly failed?: boolean;
};

const recorded = (): string[] => {
	const found = Reflect.get(globalThis, "autoResumeFakeAlertsRecorded");
	if (Array.isArray(found)) return found as string[];
	const made: string[] = [];
	Reflect.set(globalThis, "autoResumeFakeAlertsRecorded", made);
	return made;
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
		send: async ({ session, event, also }, _ctx) => {
			// Like Alerts: an event key already recorded is accepted and not pushed again.
			if (recorded().includes(`${session}/${event.event}`)) return null;
			const fail = Reflect.get(globalThis, "autoResumeFakeAlertsFail") as string | undefined;
			const readyAt = Reflect.get(globalThis, "autoResumeFakeAlertsReadyAt") as number | undefined;
			const notReady = typeof readyAt === "number" && Date.now() < readyAt;
			const failStopSession = Reflect.get(globalThis, "autoResumeFakeAlertsFailStopSession") as string | undefined;
			const failLookup = Reflect.get(globalThis, "autoResumeFakeAlertsFailLookup") === true;
			const failed =
				notReady ||
				failLookup ||
				fail === "all" ||
				(fail === "stop" && event.event.startsWith("stop:")) ||
				(failStopSession !== undefined && session === failStopSession && event.event.startsWith("stop:"));
			const after = Reflect.get(globalThis, "autoResumeFakeAlertsFailAfterRecord") === true;
			calls().push({
				kind: "send",
				session,
				event: event.event,
				...(also === undefined ? {} : { also }),
				...(failed ? { failed: true } : {}),
			});
			const delayMs = Reflect.get(globalThis, "autoResumeFakeAlertsDelayMs") as number | undefined;
			if (typeof delayMs === "number" && delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
			if (failLookup) {
				recorded().push(`${session}/${event.event}`);
				throw invalid("args", "fake alerts: lookup refused");
			}
			if (failed && !after) throw invalid("args", "fake alerts: send refused");
			recorded().push(`${session}/${event.event}`);
			if (also !== undefined) recorded().push(`${session}/${also}`);
			if (failed && after) throw invalid("args", "fake alerts: send refused");
			return null;
		},
		silence: async ({ session, event }, _ctx) => {
			calls().push({ kind: "silence", session, event });
			recorded().push(`${session}/${event}`);
			return null;
		},
	}));
});
