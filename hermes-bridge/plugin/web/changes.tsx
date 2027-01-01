// The settings page's changes: the waiting ones with Approve and Reject, and the recent ones
// with Undo. A change shows its part, profile, folder, old and new text, who made it (agent, review or person) and
// names the scripts it changes.

import { Button, Chip, CodeSnippet, Stack, Text } from "@earendil-works/elanor-react";
import { formatTime } from "@earendil-works/pi-roam/v1";
import { ErrorLine, RowHeading, RowNote, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { Change, ChangeOrigin, ChangePart, ChangeStatus } from "../contract.ts";
import { messages } from "../messages.ts";
import { changeView, failureMessage } from "./model.ts";

/** What the changes part shows and does. */
export type ChangesProps = {
	/** The change log (`newest first`), or `undefined` for a reader without Edit (who sees no change text). */
	readonly changes: readonly Change[] | undefined;
	readonly pending: boolean;
	readonly error: string | undefined;
	/** Given only to an editor who may act here. */
	readonly onApprove?: (id: string) => void;
	readonly onReject?: (id: string) => void;
	readonly onUndo?: (id: string) => void;
};

type StatusKey =
	| "statusRunning"
	| "statusWaiting"
	| "statusSaved"
	| "statusRejected"
	| "statusFailed"
	| "statusUncertain"
	| "statusUndone";

const ORIGIN_LABELS: Readonly<Record<ChangeOrigin, "originAgent" | "originReview" | "originPerson">> = {
	agent: "originAgent",
	review: "originReview",
	person: "originPerson",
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

const STATUS_SEMANTICS: Readonly<Record<ChangeStatus, "neutral" | "positive" | "warning" | "negative">> = {
	running: "neutral",
	waiting: "warning",
	saved: "positive",
	rejected: "neutral",
	failed: "negative",
	uncertain: "warning",
	undone: "neutral",
};

const PART_LABELS: Readonly<Record<ChangePart, "partMemory" | "partSkills" | "partProvider">> = {
	memory: "partMemory",
	skills: "partSkills",
	provider: "partProvider",
};

const WHEN: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };

/** `at` as a short local time, or as it came when it isn't a time. */
function whenText(at: string): string {
	const ms = Date.parse(at);
	return Number.isFinite(ms) ? formatTime(ms, WHEN) : at;
}

/** The waiting changes and the recent ones. */
export function ChangesSection({ changes, pending, error, onApprove, onReject, onUndo }: ChangesProps) {
	const { t } = useMessages(messages);
	if (changes === undefined) {
		return <RowNote data={{ "data-web-changes-hidden": "" }}>{t("changesHidden")}</RowNote>;
	}
	const waiting = changes.filter((change) => change.status === "waiting");
	const recent = changes.filter((change) => change.status !== "waiting");
	return (
		<Stack data-web-changes="" gap="small">
			<RowHeading>{t("waitingHeading")}</RowHeading>
			{waiting.length === 0 ? (
				<RowNote data={{ "data-web-waiting-none": "" }}>{t("waitingNone")}</RowNote>
			) : (
				<Stack data-web-waiting="" gap="small">
					{waiting.map((change) => (
						<ChangeCard
							change={change}
							key={change.id}
							onApprove={onApprove}
							onReject={onReject}
							onUndo={onUndo}
							pending={pending}
						/>
					))}
				</Stack>
			)}
			<RowHeading>{t("recentHeading")}</RowHeading>
			{recent.length === 0 ? (
				<RowNote data={{ "data-web-recent-none": "" }}>{t("recentNone")}</RowNote>
			) : (
				<Stack data-web-recent="" gap="small">
					{recent.map((change) => (
						<ChangeCard
							change={change}
							key={change.id}
							onApprove={onApprove}
							onReject={onReject}
							onUndo={onUndo}
							pending={pending}
						/>
					))}
				</Stack>
			)}
			<ErrorLine text={error} />
		</Stack>
	);
}

/** One change: its origin, status, part, profile, folder, texts and scripts, and its actions. */
function ChangeCard({
	change,
	pending,
	onApprove,
	onReject,
	onUndo,
}: {
	readonly change: Change;
	readonly pending: boolean;
	readonly onApprove?: (id: string) => void;
	readonly onReject?: (id: string) => void;
	readonly onUndo?: (id: string) => void;
}) {
	const { t } = useMessages(messages);
	const view = changeView(change);
	const part = t(PART_LABELS[change.part]);
	const what = view.skill === null ? t("profilePart", part, change.profile) : `${view.skill} · ${change.profile}`;
	const message = failureMessage(change.result);
	const approve = change.status === "waiting" && onApprove !== undefined;
	const reject = change.status === "waiting" && onReject !== undefined;
	const undo = change.status === "saved" && change.reverse !== null && onUndo !== undefined;
	return (
		<Stack data-web-change={change.id} data-web-status={change.status} gap="xxSmall">
			<Stack align="center" direction="row" gap="xSmall" wrap="wrap">
				<Chip.Root data-web-origin={change.origin} density="compact" semantic="neutral" variant="soft">
					<Chip.Label>{t(ORIGIN_LABELS[change.origin])}</Chip.Label>
				</Chip.Root>
				<Chip.Root
					data-web-status-chip=""
					density="compact"
					semantic={STATUS_SEMANTICS[change.status]}
					variant="outline"
				>
					<Chip.Label>{t(STATUS_LABELS[change.status])}</Chip.Label>
				</Chip.Root>
				<Text data-web-when="">{whenText(change.at)}</Text>
			</Stack>
			<Text data-web-what="">{t("profilePart", part, change.profile)}</Text>
			{view.skill === null ? null : <Text data-web-skill-name={view.skill}>{view.skill}</Text>}
			{change.folder === null ? null : (
				<RowNote data={{ "data-web-folder": change.folder }}>{change.folder}</RowNote>
			)}
			{view.target === null ? null : (
				<RowNote data={{ "data-web-target": view.target }}>
					{view.target === "memory" ? t("targetMemory") : t("targetUser")}
				</RowNote>
			)}
			{view.archived === null ? null : <RowNote data={{ "data-web-archive": "" }}>{t("archiveSkill")}</RowNote>}
			{view.provider === null ? null : (
				<Stack gap="xxSmall">
					<Text data-web-provider-name="">{view.provider.name}</Text>
					<Text>{t("providerArgs")}</Text>
					<CodeSnippet data-web-args="">{view.provider.args}</CodeSnippet>
				</Stack>
			)}
			{view.items.map((item, index) => (
				<Stack gap="xxSmall" key={`${item.file ?? ""}:${index}`}>
					{item.file === null ? null : <RowNote>{t("fileLabel", item.file)}</RowNote>}
					{item.blocks.map((block) => (
						<Stack data-web-block={block.kind} gap="xxSmall" key={block.kind}>
							<Text>{block.kind === "old" ? t("textOld") : t("textNew")}</Text>
							<CodeSnippet data-web-text={block.kind}>{block.text}</CodeSnippet>
						</Stack>
					))}
				</Stack>
			))}
			{view.scripts.length === 0 ? null : (
				<RowNote data={{ "data-web-script": view.scripts.join(",") }}>
					{t("scriptChanged", view.scripts.join(", "))}
				</RowNote>
			)}
			{change.reason === null ? null : (
				<RowNote data={{ "data-web-reason": change.reason }}>{t("changeReason", change.reason)}</RowNote>
			)}
			{message === undefined ? null : <ErrorLine text={message} />}
			{change.by === null ? null : <RowNote data={{ "data-web-by": change.by }}>{t("changeBy", change.by)}</RowNote>}
			{approve || reject || undo ? (
				<Stack direction="row" gap="small" wrap="wrap">
					{approve ? (
						<Button
							aria-label={t("approveNamed", what)}
							data-web-approve={change.id}
							disabled={pending}
							onClick={() => onApprove?.(change.id)}
							type="button"
						>
							{t("approve")}
						</Button>
					) : null}
					{reject ? (
						<Button
							aria-label={t("rejectNamed", what)}
							data-web-reject={change.id}
							disabled={pending}
							hierarchy="tertiary"
							onClick={() => onReject?.(change.id)}
							type="button"
						>
							{t("reject")}
						</Button>
					) : null}
					{undo ? (
						<Button
							aria-label={t("undoNamed", what)}
							data-web-undo={change.id}
							disabled={pending}
							hierarchy="tertiary"
							onClick={() => onUndo?.(change.id)}
							type="button"
						>
							{t("undo")}
						</Button>
					) : null}
				</Stack>
			) : null}
		</Stack>
	);
}
