// The reserve's local contracts on the server: the reserve state the store and gate read, and the per-session
// liveness the gate reads.

import {
	arr,
	bool,
	EpochMs,
	map,
	method,
	nul,
	obj,
	SessionId,
	type Static,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { AskAnswer, ReservePercent } from "./contract.ts";
import { autoResumePlugin } from "./plugin.ts";

/** One held conversation of a session, as the page sees it: until when, and which conversation. */
export const HoldingEntry = obj({ conversation: ConversationKey, until: EpochMs });
export type HoldingEntry = Static<typeof HoldingEntry>;

/** The reserve's state for the server's objects: the setting's percent and places, the passes and who is held. */
export const AutoResumeReserve = autoResumePlugin.local("reserve-store", {
	version: 1,
	params: {},
	members: {
		/** The percent kept for the 5-hour window, clamped to 0..90. */
		percent: ReservePercent,
		/** The marked places (workspace ids). */
		operational: arr(WorkspaceId),
		/** Each session's Resume-now pass (`NO_TIME`: none), ending with its window. */
		passes: map(EpochMs),
		/** Who is held now, by session: its held conversations and their hold's end. */
		holding: map(arr(HoldingEntry)),
		/** Sets the percent kept. */
		setReserve: method(obj({ percent: ReservePercent }), nul()),
		/** Marks or unmarks a place. */
		setOperational: method(obj({ workspace: WorkspaceId, on: bool() }), nul()),
		/** A worker's question before a model request, for its session: go, or wait `forMs`. */
		ask: method(
			obj({ session: SessionId, conversation: ConversationKey, provider: ProviderId, model: ModelId }),
			AskAnswer,
		),
		/** The conversation no longer waits. */
		left: method(obj({ session: SessionId, conversation: ConversationKey }), nul()),
		/** The worker's gate object ended: nothing of its session is held. */
		leftAll: method(obj({ session: SessionId }), nul()),
		/** Resume now: frees the whole session until its window's reset, past the lanes. */
		resumeNow: method(obj({ session: SessionId }), nul()),
		/** The session is gone for good: its pass and its mark go. */
		forgetSession: method(obj({ session: SessionId }), nul()),
	},
});

/**
 * Whether session `session` may be held at all (rules 1 and 2, live) and its Resume-now pass (rule 3): read in a local
 * object, as the server, so its `Gives` answer is the server's.
 */
export const AutoResumeActive = autoResumePlugin.local("reserve-active", {
	version: 1,
	params: { session: SessionId },
	members: { active: bool(), pass: EpochMs },
});
