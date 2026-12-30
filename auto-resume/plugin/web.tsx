// The page side: the pause chip under a session's composer, the resumed note in the transcript and the one switch.

import { Button, Stack } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	ErrorLine,
	RefreshIcon,
	RowList,
	RowNote,
	SwitchRow,
	type ThingSettingsProps,
	thingPage,
	useAction,
	useHeld,
	useMessages,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import {
	type ComposerButtonProps,
	composerPart,
	type EntryRendererProps,
	entryRenderer,
} from "@earendil-works/pi-roam/v1/web/transcript";
import styles from "./auto-resume.module.css";
import { AutoResumeSettings, type NoteData, Pause, ResumeNote } from "./contract.ts";
import { messages } from "./messages.ts";
import { autoResumePlugin } from "./plugin.ts";
import { UNREACHED_LIMIT } from "./rules.ts";

const READ = ["row"] as const;
const ACTIVITY = ["activity"] as const;
const SETTINGS_READ = ["on"] as const;

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	composerPart(self, {
		slot: "below",
		part: autoResumePlugin.id("pause"),
		component: PausePart,
	});
	entryRenderer(self, ResumeNote, ResumeNoteRow);
	thingPage(self, AutoResumeSettings, {
		title: messages.message("title"),
		icon: RefreshIcon,
		views: [],
		configuration: true,
		settings: { component: AutoResumeSettingsPart, read: SETTINGS_READ },
	});
});

/** The pause chip under a session's composer: only while its main conversation has a waiting or stopped row. */
function PausePart({ where }: ComposerButtonProps) {
	if (where.session === undefined || where.conversation === undefined) return null;
	return <PauseChip conversation={where.conversation} session={where.session} />;
}

function PauseChip({
	session,
	conversation,
}: {
	readonly session: NonNullable<ComposerButtonProps["where"]["session"]>;
	readonly conversation: ConversationKey;
}) {
	const { t } = useMessages(messages);
	const workspace = useWorkspace(session, ACTIVITY);
	const hold = useHeld(Pause, { session, conversation }, READ);
	const action = useAction();
	if (hold.kind !== "ready") return null;
	const { row } = hold.held.data;
	// Only while the session's conversation is failed: a person's new message or a successful run hides the chip at once.
	if (row === null || row.state === "sent" || row.state === "sending") return null;
	if (workspace.kind !== "ready" || workspace.held.data.activity.attention !== "failed") return null;
	const text =
		row.state === "blocked"
			? row.throws >= UNREACHED_LIMIT
				? t("couldntResume")
				: t("stoppedAfter", row.attempts)
			: row.resetAt !== 0
				? t("pausedUntil", row.resetAt)
				: t("tryingAgain", row.sendAt);
	const send = hold.held.can.send;
	return (
		<div className={styles.chip} data-auto-resume-chip="">
			<span>{text}</span>
			{send === undefined ? null : (
				<>
					<Button
						density="compact"
						disabled={action.pending}
						hierarchy="secondary"
						data-auto-resume-now=""
						onClick={() => void action.run((ctx) => send.resumeNow(ctx))}
					>
						{t("resumeNow")}
					</Button>
					<Button
						density="compact"
						disabled={action.pending}
						hierarchy="tertiary"
						data-auto-resume-cancel=""
						onClick={() => void action.run((ctx) => send.cancel(ctx))}
					>
						{t("cancel")}
					</Button>
				</>
			)}
			{action.error === undefined ? null : <ErrorLine text={action.error} />}
		</div>
	);
}

/** The muted transcript line of a resumed conversation. */
function ResumeNoteRow({ entry }: EntryRendererProps<NoteData>) {
	const { t } = useMessages(messages);
	const { from, now } = entry.data;
	return (
		<div className={styles.note} data-auto-resume-note="">
			{t("resumedAfterLimit", from, now)}
		</div>
	);
}

/** The one switch in Settings. */
function AutoResumeSettingsPart({
	held,
	readOnly,
}: ThingSettingsProps<typeof AutoResumeSettings, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	return (
		<Stack gap="small">
			<RowNote>{t("switchNote")}</RowNote>
			<RowList>
				<SwitchRow
					checked={held.data.on}
					data={{ "data-auto-resume-switch": "" }}
					disabled={action.pending}
					label={t("switchLabel")}
					onChange={edit === undefined ? undefined : (on) => void action.run((ctx) => edit.set({ on }, ctx))}
				/>
			</RowList>
			<ErrorLine text={action.error} />
		</Stack>
	);
}
