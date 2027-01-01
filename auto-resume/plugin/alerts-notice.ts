// What auto-resume uses of the optional Alerts plugin: a copy of its notice contract, so this folder stands alone.
// Contracts bind by name and version, and by fingerprint too (the shape and every limit): a copy must be exact.
// Never edit `Notice` v1; add a version with `evolve`. test/package.test.ts keeps this copy equal to Alerts'.
import {
	arr,
	EpochMs,
	method,
	obj,
	oneOf,
	opt,
	PersonId,
	plugin,
	type RequestId,
	SessionId,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";

const alertsPlugin = plugin("jluzny.alerts");

export const ALERTS_PLUGIN_NAME = alertsPlugin.name;

export const SessionEvent = obj({
	kind: oneOf("needsYou", "failed", "finished"),
	event: str({ min: 1, max: 200 }),
	at: EpochMs,
	/** The first line of the answer or the question. */
	text: opt(str({ max: 200 })),
	/** Why it failed: Durable's code. */
	reason: opt(str({ max: 100 })),
	/** When auto-resume expects work to go on, for a failure at a usage limit. */
	pausedUntil: opt(EpochMs),
	/** The request waiting, its type, and whom it is for (left out: everyone who may answer). */
	request: opt(obj({ id: str<RequestId>({ min: 1, max: 128 }), type: str({ max: 200 }), to: opt(arr(PersonId)) })),
});
export type SessionEvent = Static<typeof SessionEvent>;

export const Notice = alertsPlugin.local("notice", {
	version: 1,
	params: {},
	members: {
		// `also`: another event key to record with it before pushing, so its own worker report stays quiet.
		send: method(obj({ session: SessionId, event: SessionEvent, also: opt(str()) })),
		silence: method(obj({ session: SessionId, event: str() })),
	},
});
