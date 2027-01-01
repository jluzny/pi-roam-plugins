// The review note in the transcript: the `entryRenderer` of the `ReviewNote` entry (contract.ts).
// It draws what a review did, from the entry's data only (it holds no changed text, because viewers can read it): the
// summary, one line per change (skill name, changed scripts, saved or waiting), the model and the tokens, and a link to
// the settings for the text, approval and Undo. It has no controls of its own, so a viewer sees the same note without
// any action.

import { Chip, Link, Stack, Text } from "@earendil-works/elanor-react";
import { inEffectOf, RowNote, useLinks, useMessages, useThings } from "@earendil-works/pi-roam/v1/web";
import type { EntryRendererProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type ChangePart, type ChangeStatus, type ReviewNoteData, SettingsKind } from "../contract.ts";
import { messages } from "../messages.ts";

/** The Settings face of a thing, as `useLinks` takes it. */
const SETTINGS = { kind: "settings" } as const;

type PartKey = "partMemory" | "partSkills" | "partProvider";
type StatusKey =
	| "statusRunning"
	| "statusWaiting"
	| "statusSaved"
	| "statusRejected"
	| "statusFailed"
	| "statusUncertain"
	| "statusUndone";

const PART_LABELS: Readonly<Record<ChangePart, PartKey>> = {
	memory: "partMemory",
	skills: "partSkills",
	provider: "partProvider",
};

const STATUS_LABELS: Readonly<Record<ChangeStatus, StatusKey>> = {
	running: "statusRunning",
	waiting: "statusWaiting",
	saved: "statusSaved",
	rejected: "statusRejected",
	failed: "statusFailed",
	uncertain: "statusUncertain",
	undone: "statusUndone",
};

const OUTCOMES = {
	done: { key: "noteOutcomeDone", semantic: "positive" },
	nothing: { key: "noteOutcomeNothing", semantic: "neutral" },
	failed: { key: "noteOutcomeFailed", semantic: "negative" },
} as const;

/** What a change line names: the skill's name, else its part (memory file or provider tool). */
function whatOf(t: (key: PartKey) => string, change: ReviewNoteData["changes"][number]): string {
	return change.part === "skills" && change.name !== null && change.name !== ""
		? change.name
		: t(PART_LABELS[change.part]);
}

/** The review note: the entry renderer of `ReviewNote`. */
export function ReviewNoteBody({ entry, session }: EntryRendererProps<ReviewNoteData>) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const listed = useThings(session, { kind: SettingsKind });
	const row = listed.kind === "ready" ? inEffectOf(listed.rows, SettingsKind.name) : undefined;
	const href =
		row === undefined
			? undefined
			: links.href({ kind: "thing", workspace: row.from ?? session, thing: row.thing }, SETTINGS);
	const { trigger, outcome, summary, changes, model, tokens } = entry.data;
	const shown = OUTCOMES[outcome];
	return (
		<Stack data-note="" data-note-outcome={outcome} data-note-trigger={trigger} gap="xxSmall">
			<Stack align="center" direction="row" gap="xSmall" wrap="wrap">
				<Chip.Root data-note-kind="" density="compact" semantic="neutral" variant="soft">
					<Chip.Label>{t("noteTitle")}</Chip.Label>
				</Chip.Root>
				{trigger === "refine" ? (
					<Chip.Root data-note-refine="" density="compact" semantic="neutral" variant="soft">
						<Chip.Label>{t("noteRefine")}</Chip.Label>
					</Chip.Root>
				) : null}
				<Chip.Root data-note-outcome-chip="" density="compact" semantic={shown.semantic} variant="outline">
					<Chip.Label>{t(shown.key)}</Chip.Label>
				</Chip.Root>
			</Stack>
			<Text data-note-summary="">{summary}</Text>
			{changes.map((change) => (
				<Stack
					data-note-change={change.id}
					data-note-part={change.part}
					data-note-status={change.status}
					gap="xxSmall"
					key={change.id}
				>
					<Text data-note-change-line="">
						{t("noteChangeLine", whatOf(t, change), t(STATUS_LABELS[change.status]))}
					</Text>
					{change.scripts.length === 0 ? null : (
						<RowNote data={{ "data-note-scripts": change.scripts.join(",") }}>
							{t("scriptChanged", change.scripts.join(", "))}
						</RowNote>
					)}
				</Stack>
			))}
			<RowNote data={{ "data-note-model": model, "data-note-tokens": String(tokens) }}>
				{t("noteModel", model)} · {t("noteTokens", tokens)}
			</RowNote>
			{href === undefined ? null : (
				<Link data-note-settings="" href={href}>
					{t("noteSettingsLink")}
				</Link>
			)}
		</Stack>
	);
}
