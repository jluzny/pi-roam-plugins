// The waiting notice: one request per place in the Inbox of the people who may approve there, raised and reconciled
// by the server when a change waits and nothing at the place is announced (docs/design.md §2, "The waiting notice").
// Names only the place's settings thing: no memory or skill text, no skill name, nothing a lock screen could show
// beyond the place itself. The card (`web/notice.tsx`) counts the place's waiting changes live and leads to the
// change log; answering it approves nothing (approving stays the settings kind's own, rights-checked `approve`).
//
// Pi Roam's request API lets neither a plugin nor the server withdraw a request (only a person who asked, or the
// session that did), so the server raises and names; the person's page closes the request the server names
// (`NoticeState`), and a close that raced with a new waiting change is reconciled: the server raises a new notice.

import { editor, obj, Server, type Static, str } from "@earendil-works/pi-roam/v1";
import type { SettingsId } from "./contract.ts";
import { messages } from "./messages.ts";
import { hermesBridgePlugin } from "./plugin.ts";

/** How long a notice may stay open before Pi expires it: the longest lifetime a request may have. */
export const NOTICE_LASTS_MS = 90 * 24 * 60 * 60 * 1000;

/** What a waiting notice names: the settings thing of the place whose changes wait (where its change log is). */
export const WaitingInput = obj({ thing: str({ min: 1, max: 200 }) });
/** What a waiting notice's input is. */
export type WaitingInput = { readonly thing: string };

/**
 * The waiting notice (`hermes-bridge.waiting`): raised by the server as the plugin (`raiseAsServer`) in the workspace
 * the settings thing lives in, so its recipients are the people whose role there reaches Editor — those who may
 * approve the place's changes, and nobody else. It is answered by a person of that place (Editor there), with the
 * empty answer: the notice is only a notice. Its lifetime is the longest Pi allows, so a notice of a long-waiting
 * change does not quietly expire; when one does expire, the server raises it again.
 */
export const WaitingNotice = hermesBridgePlugin.request("waiting", {
	version: 1,
	input: WaitingInput,
	answer: obj({}),
	lasts: NOTICE_LASTS_MS,
	title: messages.message("noticeTitle"),
	answeredBy: { atLeast: editor },
	describe: () => messages.in(undefined)("noticeTitle"),
	waiting: messages.in(undefined)("noticeClearing"),
});

/** One notice row, as the page reads the place's notice state from the server. */
export const NoticeEntry = obj({ thing: str(), request: str() });
/** A notice row's shape (see `NoticeEntry`). */
export type NoticeEntry = Static<typeof NoticeEntry>;

/**
 * The server's own word on the notice of the settings thing `thing`: `closing`, the open notice request the person's
 * page should answer because nothing waits at that place any more (the bridge is off, or its settings thing is gone);
 * `""` while a change waits there or there is nothing to close. The page never decides this from its own view, which
 * lags: it answers only the request the server names, and the server raises a new notice when a close raced with a
 * new waiting change. Only people read it; it holds no content.
 */
export const NoticeState = hermesBridgePlugin.remote("notice", {
	version: 1,
	params: { thing: str<SettingsId>() },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { closing: str() },
});
