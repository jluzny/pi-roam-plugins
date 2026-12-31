// The page side: the pause chip under a session's composer, the resumed note in the transcript and the one switch.

import { Button, Stack, Text } from "@earendil-works/elanor-react";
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
import { useCallback, useEffect, useRef, useState } from "react";
import styles from "./auto-resume.module.css";
import {
	AutoResumeSettings,
	type NoteData,
	Pause,
	ResumeNote,
	type UsageProblem,
	type UsageReport,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { autoResumePlugin } from "./plugin.ts";
import { HeldPart, ReserveSettings } from "./reserve.tsx";
import { UNREACHED_LIMIT } from "./rules.ts";

const READ = ["row"] as const;
const ACTIVITY = ["activity"] as const;
const SETTINGS_READ = ["on", "reserve", "operational"] as const;

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	composerPart(self, {
		slot: "below",
		part: autoResumePlugin.id("pause"),
		component: PausePart,
	});
	composerPart(self, {
		slot: "below",
		part: autoResumePlugin.id("held"),
		component: HeldPart,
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
	const { from, now, cause } = entry.data;
	const text =
		cause === "connection"
			? t("resumedAfterConnection", from, now)
			: cause === "server"
				? t("resumedAfterServerError", from, now)
				: t("resumedAfterLimit", from, now);
	return (
		<div className={styles.note} data-auto-resume-note="">
			{text}
		</div>
	);
}

/** The one switch in Settings, and for an editor one line per connected provider under it. */
function AutoResumeSettingsPart({
	held,
	readOnly,
}: ThingSettingsProps<typeof AutoResumeSettings, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const edit = readOnly ? undefined : held.can.edit;
	const action = useAction(held);
	const checkAction = useAction();
	const [report, setReport] = useState<UsageReport>();
	const started = useRef(false);
	const check = useCallback(async () => {
		if (edit === undefined) return;
		const result = await checkAction.run((ctx) => edit.check({}, ctx));
		if (result.kind === "done") setReport(result.value);
	}, [checkAction, edit]);
	// Only a person who may edit reads the providers, once when the page opens; the button checks again.
	useEffect(() => {
		if (edit === undefined || started.current) return;
		started.current = true;
		void check();
	}, [check, edit]);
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
			<ReserveSettings edit={edit} operational={held.data.operational} percent={held.data.reserve} />
			{report === undefined ? null : <UsageLines report={report} />}
			{edit === undefined ? null : (
				<>
					<Stack direction="row" align="center" gap="xSmall">
						<Button
							density="compact"
							disabled={checkAction.pending}
							hierarchy="secondary"
							data-auto-resume-check=""
							onClick={() => void check()}
						>
							{t("checkAgain")}
						</Button>
						{checkAction.pending ? <RowNote data-auto-resume-checking="">{t("checking")}</RowNote> : null}
					</Stack>
					<ErrorLine text={checkAction.error} />
				</>
			)}
			<ErrorLine text={action.error} />
		</Stack>
	);
}

/** The lines under the switch: what each connected provider answered, when it was checked, and the others. */
function UsageLines({ report }: { readonly report: UsageReport }) {
	const { t } = useMessages(messages);
	const reason = (problem: UsageProblem): string => {
		switch (problem.kind) {
			case "refused":
				return problem.status === undefined ? t("reasonRefused") : t("reasonRefusedWith", problem.status);
			case "timedOut":
				return t("reasonTimedOut");
			case "notSignedIn":
				return t("reasonNotSignedIn");
			case "customAddress":
				return t("reasonCustomAddress");
			case "piRefused":
				return t("reasonPiRefused", problem.code);
			case "notJson":
				return t("reasonNotJson");
			case "tooLarge":
				return t("reasonTooLarge");
			case "noLimits":
				return t("reasonNoLimits", problem.fields.join(", "));
			case "couldntOpen":
				return t("reasonCouldntOpen");
		}
	};
	const line = (provider: UsageReport["providers"][number]): string => {
		if (provider.state.kind === "unreadable")
			return t("usageUnreadable", provider.label, reason(provider.state.problem));
		const windows = provider.state.windows
			.map((window) => {
				const reset = window.resetAt === undefined ? "" : t("windowReset", window.resetAt);
				if (window.blocked) return t("windowBlocked", window.label, reset);
				return window.percent === undefined
					? t("windowBlocked", window.label, reset)
					: t("windowUsed", window.label, window.percent, reset);
			})
			.join("; ");
		return t("usageRead", provider.label, windows);
	};
	return (
		<div className={styles.usage}>
			<Stack gap="xxSmall">
				{report.providers.map((provider) => (
					<Stack gap="xxSmall" key={provider.provider}>
						<Text data-auto-resume-usage={provider.provider}>{line(provider)}</Text>
						<RowNote data-auto-resume-checked={provider.provider}>{t("checkedAt", provider.checkedAt)}</RowNote>
					</Stack>
				))}
				{report.other.length === 0 ? null : (
					<RowNote data-auto-resume-other="">{t("usageNoReset", report.other.join(", "))}</RowNote>
				)}
			</Stack>
		</div>
	);
}
