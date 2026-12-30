// Version 1 of auto-resume's wire contracts, as a worker and server built at 923b818 carry them.

import {
	bool,
	EpochMs,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Server,
	Session,
	SessionId,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { autoResumePlugin } from "../plugin/plugin.ts";

export const OldFailureReport = obj({
	conversation: ConversationKey,
	task: int({ min: 1 }),
	first: int({ min: 0 }),
	byPerson: bool(),
	provider: ProviderId,
	model: ModelId,
	failedAt: EpochMs,
	resetAt: opt(EpochMs),
	verdict: opt(oneOf("limit", "overload")),
	silent: opt(bool()),
});

export const OldReports = autoResumePlugin.remote("reports", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: { failed: method(OldFailureReport, nul()) },
});

export const OldGoArgs = obj({
	conversation: ConversationKey,
	task: int({ min: 1 }),
	provider: ProviderId,
	model: ModelId,
	from: EpochMs,
	automatic: opt(bool()),
});

export const OldResume = autoResumePlugin.remote("resume", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: { go: method(OldGoArgs, oneOf("sent", "superseded", "model", "notready")) },
});
