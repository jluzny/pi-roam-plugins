// The page side of the reserve: the hold chip under a session's composer, and the reserve rows in Settings (the
// percentage kept and the projects marked for operational work).

import { Button } from "@earendil-works/elanor-react";
import { compareNames, PI_WORKSPACE, Pi, type SessionId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	PickRow,
	RowHeading,
	RowList,
	RowNote,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useErrorText,
	useHeld,
	useMessages,
	useNames,
	useRolePlaces,
	useWorkspace,
} from "@earendil-works/pi-roam/v1/web";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import styles from "./auto-resume.module.css";
import { type AutoResumeSettings, Held } from "./contract.ts";
import { messages } from "./messages.ts";
import { RESERVE_CHOICES } from "./rules.ts";

const ACTIVITY = ["activity"] as const;
const HELD = ["held"] as const;

/** What the reserved projects are read with: the places holding workspaces (Pi's own row is left out). */
const CONTAINERS = { containers: true } as const;

/** What the Settings part reads of the setting: the same set its component names in `web.tsx`. */
type SettingsRead = readonly ["on", "reserve", "operational"];

/** The setting's Edit snapshot, as the Settings part hands it down. */
type Edit = NonNullable<ThingSettingsProps<typeof AutoResumeSettings, SettingsRead>["held"]["can"]["edit"]>;

/** The hold chip under a session's composer: only while the session is working and held. */
export function HeldPart({ where }: ComposerButtonProps) {
	if (where.session === undefined) return null;
	return <HeldChip session={where.session} />;
}

function HeldChip({ session }: { readonly session: SessionId }) {
	const { t } = useMessages(messages);
	const hold = useHeld(Held, { session }, HELD);
	const action = useAction();
	if (hold.kind !== "ready") return null;
	const { held } = hold.held.data;
	if (held === null) return null;
	const send = hold.held.can.send;
	return (
		<HeldWorking
			error={action.error}
			label={t("heldUntil", held.until, held.percent)}
			onResumeNow={send === undefined ? undefined : () => void action.run((ctx) => send.resumeNow(ctx))}
			pending={action.pending}
			session={session}
		/>
	);
}

/** The chip itself, drawn only while its session is working: a failed session shows the pause chip instead. */
function HeldWorking({
	session,
	label,
	pending,
	error,
	onResumeNow,
}: {
	readonly session: SessionId;
	readonly label: string;
	readonly pending: boolean;
	readonly error: string | undefined;
	readonly onResumeNow: (() => void) | undefined;
}) {
	const { t } = useMessages(messages);
	const workspace = useWorkspace(session, ACTIVITY);
	if (workspace.kind !== "ready" || workspace.held.data.activity.attention !== "working") return null;
	return (
		<div className={styles.chip} data-auto-resume-chip="" data-auto-resume-held="">
			<span>{label}</span>
			{onResumeNow === undefined ? null : (
				<Button
					density="compact"
					disabled={pending}
					hierarchy="secondary"
					data-auto-resume-now=""
					onClick={onResumeNow}
				>
					{t("resumeNow")}
				</Button>
			)}
			{error === undefined ? null : <ErrorLine text={error} />}
		</div>
	);
}

/** The reserve rows in Settings, under the switch: the percentage kept, and when not Off the projects to mark. */
export function ReserveSettings({
	edit,
	percent,
	operational,
}: {
	readonly edit: Edit | undefined;
	readonly percent: number;
	readonly operational: readonly WorkspaceId[];
}) {
	const { t } = useMessages(messages);
	const action = useAction(edit);
	// A stored value outside the offered choices (another client) stays among them, so the row shows it, not a blank.
	const choices = (RESERVE_CHOICES as readonly number[]).includes(percent)
		? RESERVE_CHOICES
		: [...RESERVE_CHOICES, percent].sort((a, b) => a - b);
	const options = choices.map((value) => ({
		value: String(value),
		label: value === 0 ? t("reserveOff") : t("reservePercent", value),
	}));
	return (
		<>
			<RowList data={{ "data-auto-resume-reserve-row": "" }}>
				<PickRow
					presentation="dropdown"
					pending={action.pending}
					data={{ "data-auto-resume-reserve": String(percent) }}
					description={percent > 0 ? t("reserveNote", percent) : undefined}
					label={t("reserveLabel")}
					onPick={
						edit === undefined
							? undefined
							: (picked) => void action.overlap((ctx) => edit.setReserve({ percent: Number(picked) }, ctx))
					}
					options={options}
					value={String(percent)}
				/>
			</RowList>
			<ErrorLine text={action.error} />
			{percent === 0 ? null : <ReserveProjects edit={edit} operational={operational} />}
		</>
	);
}

/** One switch per project (any place holding workspaces, Pi itself left out), marked for operational work. */
function ReserveProjects({
	edit,
	operational,
}: {
	readonly edit: Edit | undefined;
	readonly operational: readonly WorkspaceId[];
}) {
	const { t } = useMessages(messages);
	const names = useNames();
	const places = useRolePlaces(PI_WORKSPACE, CONTAINERS);
	const errorText = useErrorText();
	const action = useAction(edit);
	// A place a person has a role in, of a kind that holds workspaces: Pi's own row is the root, not a project.
	const rows =
		places.kind === "ready" ? places.rows.filter((row) => row.kind !== Pi.name).sort(compareNames) : undefined;
	const readError = places.kind === "failed" ? errorText(places.error) : undefined;
	return (
		<>
			<RowHeading>{t("reserveProjects")}</RowHeading>
			{operational.length === 0 ? (
				<RowNote data={{ "data-auto-resume-no-places": "" }}>{t("reserveNoPlaces")}</RowNote>
			) : null}
			{rows === undefined || rows.length === 0 ? null : (
				<RowList data={{ "data-auto-resume-projects": "" }}>
					{rows.map((row) => {
						// A nested container reads as its path above it; a topmost project has none.
						const above = row.path
							.slice(1, -1)
							.map((step) => step.name)
							.join(" › ");
						return (
							<SwitchRow
								key={row.workspace}
								checked={operational.includes(row.workspace)}
								data={{ "data-auto-resume-project": row.workspace }}
								description={above === "" ? undefined : above}
								label={names.place(row.kind, row.name)}
								onChange={
									edit === undefined
										? undefined
										: (on) =>
												void action.overlap((ctx) =>
													edit.setOperational({ workspace: row.workspace, on }, ctx),
												)
								}
							/>
						);
					})}
				</RowList>
			)}
			<ErrorLine text={readError ?? action.error} />
		</>
	);
}
