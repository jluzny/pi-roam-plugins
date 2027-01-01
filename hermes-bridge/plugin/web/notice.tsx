// The waiting notice's page part (`docs/design.md` §2, "The waiting notice"): the notice's card in the Inbox (the place's
// waiting changes counted live, and the way to the change log) and the piece that closes the notice once the server
// says nothing waits at the place any more. Both act as the person looking: the notice is theirs in the Inbox because
// they may approve there, and answering it approves nothing; approving and rejecting stay the settings kind's own
// rights-checked methods, on the change log page.
//
// Neither closes a notice on its own view: `NoticeState` is the server's word, computed from its own rows
// (`server.ts`), so a page that still shows an old change log closes nothing the server does not name.

import { ButtonLink, Stack, Text } from "@earendil-works/elanor-react";
import { BACKGROUND_CONTEXT, Request } from "@earendil-works/pi-roam/v1";
import {
	type RequestFormProps,
	RowNote,
	useHeld,
	useLinks,
	useMessages,
	useThing,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useEffect, useRef } from "react";
import { type Change, type SettingsId, SettingsKind } from "../contract.ts";
import { messages } from "../messages.ts";
import { NoticeState, type WaitingInput } from "../notice.ts";

/** The card's props: the notice's input (the place's settings thing) and its empty answer. */
type Props = RequestFormProps<WaitingInput, Record<string, never>>;

/** Which settings thing a notice names, when its input reads as one. */
export function noticeThingOf(input: unknown): string | undefined {
	if (input === null || typeof input !== "object") return undefined;
	const thing = (input as { thing?: unknown }).thing;
	return typeof thing === "string" && thing !== "" ? thing : undefined;
}

/** How many of `changes` wait for approval. */
export function waitingCountOf(changes: readonly Change[] | undefined): number | undefined {
	if (changes === undefined) return undefined;
	let count = 0;
	for (const change of changes) if (change.status === "waiting") count += 1;
	return count;
}

/** Whether the server's word names `request` as the notice to close (nothing waits at the place any more). */
export function closesNotice(closing: string | undefined, request: string): boolean {
	return closing !== undefined && closing !== "" && closing === request;
}

/** The notice's line in the Inbox list, the transcript's card and the sheet: the title alone, no count, no content. */
export function WaitingNoticeLine(_props: { readonly input: WaitingInput }): ReactNode {
	const { t } = useMessages(messages);
	return <>{t("noticeTitle")}</>;
}

/** The notice's card: the place's waiting changes counted live, and the link to the change log. */
export function WaitingNoticeForm(form: Props) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const thing = form.input.thing as SettingsId;
	const hold = useThing(SettingsKind, form.workspace, thing, []);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const changes = useWatch(held?.can.edit?.changes);
	const waiting = waitingCountOf(changes);
	// Only the server's word closes a notice: the card's own view may lag, and a failed or missing read closes nothing.
	const state = useHeld(NoticeState, { thing }, ["closing"]);
	const closing = state.kind === "ready" ? state.held.data.closing : undefined;
	const stale = closesNotice(closing, form.request);
	const href = links.href({ kind: "thing", workspace: form.workspace, thing }, { kind: "settings" });
	return (
		<Stack data-web-notice="" gap="small">
			{waiting === undefined ? null : (
				<Text data-web-notice-count={waiting}>
					{waiting === 1 ? t("noticeCountOne") : t("noticeCount", waiting)}
				</Text>
			)}
			{stale ? (
				<RowNote data={{ "data-web-notice-stale": "" }}>{t("noticeNothing")}</RowNote>
			) : (
				<ButtonLink data-web-notice-open="" href={href}>
					{t("noticeOpen")}
				</ButtonLink>
			)}
			{stale && form.canAnswer ? <AnswerOnce answer={form.answer} /> : null}
		</Stack>
	);
}

/**
 * Closes the notice the server names to close, as the signed-in person: the change log page does it through here. The
 * notice's own card closes through its form's answer. Nothing of the page's own view decides; an answer that raced
 * with a new waiting change is reconciled by the server, which raises a new notice then.
 */
export function NoticeCloser({ thing }: { readonly thing: SettingsId }) {
	const state = useHeld(NoticeState, { thing }, ["closing"]);
	const closing = state.kind === "ready" ? state.held.data.closing : undefined;
	if (closing === undefined || closing === "") return null;
	return <CloseNamed request={closing} />;
}

/** Answers the request `request` once, as the person, when the server grants them `respond` there. Draws nothing. */
function CloseNamed({ request }: { readonly request: string }) {
	const hold = useHeld(Request, { request: request as never }, []);
	const sent = useRef(false);
	useEffect(() => {
		if (hold.kind !== "ready" || sent.current) return;
		const respond = hold.held.can.respond?.answer;
		if (respond === undefined) return;
		sent.current = true;
		void respond({ answer: {} }, BACKGROUND_CONTEXT).catch(() => undefined);
	}, [hold]);
	return null;
}

/** Hands the form's empty answer in once. Draws nothing. */
function AnswerOnce({ answer }: { readonly answer: (value: Record<string, never>) => void | Promise<void> }) {
	const sent = useRef(false);
	useEffect(() => {
		if (sent.current) return;
		sent.current = true;
		void answer({});
	}, [answer]);
	return null;
}
