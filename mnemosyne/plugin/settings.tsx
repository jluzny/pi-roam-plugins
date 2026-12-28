// The Hermes memory thing's make form and Settings part: pick a Hermes profile (the ones that exist on This device are
// listed by the server) and whether recall searches raw conversation messages. Only people see Edit or make one; the
// rows change one field at a time, so two people's changes don't undo each other.

import { Radio, SelectionControlAndLabel, Stack } from "@earendil-works/elanor-react";
import type { ThingId } from "@earendil-works/pi-roam/v1";
import {
	ErrorLine,
	type MakeProps,
	RowList,
	RowNote,
	SwitchRow,
	type ThingSettingsProps,
	useAction,
	useHeld,
	useMakeState,
	useMessages,
	useOverriddenStart,
	useWatch,
} from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { HermesMemoryKind, HermesProfiles, type ProfileName, type SomeHermesMemoryValue } from "./contract.ts";
import { EMPTY_MEMORY } from "./memory.ts";
import { messages } from "./messages.ts";

/** The fields the form edits. */
type Fields = { readonly profile: string; readonly includeRaw: boolean; readonly allowSaving: boolean };

/** What the Settings part reads of its thing. */
export const SETTINGS_READ = ["profile", "includeRaw", "allowSaving"] as const;

/** What the profile picker reads of the server's list. */
const PROFILES_READ = ["profiles", "problem"] as const;

/** What the make form hands over. */
type Props = MakeProps<SomeHermesMemoryValue>;

/** The make form: starting from the Hermes memory this place overrides (Override here), else no profile and no raw rows. */
export function HermesMemoryMake({ overrides, ...props }: Props) {
	return overrides === undefined ? (
		<MakeForm {...props} start={EMPTY_MEMORY} />
	) : (
		<FromThing {...props} thing={overrides} />
	);
}

/** The make form starting from the fields of the Hermes memory thing it overrides. */
function FromThing({ thing, ...props }: Props & { readonly thing: ThingId }) {
	const { start } = useOverriddenStart(
		HermesMemoryKind,
		props.workspace,
		thing,
		SETTINGS_READ,
		(data): Fields => ({ profile: data.profile, includeRaw: data.includeRaw, allowSaving: data.allowSaving }),
		EMPTY_MEMORY,
	);
	return start === undefined ? null : <MakeForm {...props} start={start} />;
}

/** The make form over `start`: a profile must be picked, the frame shows why the Make is held until then. */
function MakeForm({ blocked, onState, prefill, start }: Props & { readonly start: Fields }) {
	const { t } = useMessages(messages);
	const [fields, setFields] = useState<Fields>({ ...start, ...prefill });
	useMakeState(
		onState,
		() =>
			fields.profile === ""
				? { kind: "missing", line: t("missingProfile") }
				: {
						kind: "ready",
						input: {
							profile: fields.profile as ProfileName,
							includeRaw: fields.includeRaw,
							allowSaving: fields.allowSaving,
						},
					},
		[fields, t],
	);
	return (
		<Stack aria-busy={false} data-mnemosyne-make="" gap="xxSmall">
			<RowNote>{t("makeNote")}</RowNote>
			<ProfilePicker
				disabled={blocked}
				onProfile={(profile) => setFields({ ...fields, profile })}
				profile={fields.profile}
			/>
			<RawRows
				includeRaw={fields.includeRaw}
				onRaw={blocked ? undefined : (on) => setFields({ ...fields, includeRaw: on })}
			/>
			<SavingRows
				allowSaving={fields.allowSaving}
				onSaving={blocked ? undefined : (on) => setFields({ ...fields, allowSaving: on })}
			/>
		</Stack>
	);
}

/** The Settings part: the note, the profile picker and the raw-message switch; read only from above. */
export function HermesMemorySettings({
	held,
	readOnly,
}: ThingSettingsProps<typeof HermesMemoryKind, typeof SETTINGS_READ>) {
	const { t } = useMessages(messages);
	const profile = useWatch(held.can.read?.profile);
	const includeRaw = useWatch(held.can.read?.includeRaw);
	const allowSaving = useWatch(held.can.read?.allowSaving);
	const edit = readOnly ? undefined : held.can.edit;
	const pickProfile = useAction(held);
	const pickRaw = useAction(held);
	const pickSaving = useAction(held);
	if (profile === undefined || includeRaw === undefined || allowSaving === undefined) return null;
	const pending = pickProfile.pending || pickRaw.pending || pickSaving.pending;
	return (
		<Stack aria-busy={pending} data-mnemosyne-settings="" gap="xxSmall">
			<RowNote>{t("settingsNote")}</RowNote>
			{profile === "" ? <RowNote data={{ "data-mnemosyne-no-profile": "" }}>{t("profileNone")}</RowNote> : null}
			<ProfilePicker
				disabled={edit === undefined || pending}
				onProfile={
					edit === undefined
						? undefined
						: (next) => pickProfile.run((ctx) => edit.set({ profile: next as ProfileName }, ctx))
				}
				profile={profile}
			/>
			<ErrorLine text={pickProfile.error} />
			<RawRows
				includeRaw={includeRaw}
				onRaw={edit === undefined ? undefined : (on) => pickRaw.run((ctx) => edit.set({ includeRaw: on }, ctx))}
			/>
			<ErrorLine text={pickRaw.error} />
			<SavingRows
				allowSaving={allowSaving}
				onSaving={
					edit === undefined ? undefined : (on) => pickSaving.run((ctx) => edit.set({ allowSaving: on }, ctx))
				}
			/>
			<ErrorLine text={pickSaving.error} />
		</Stack>
	);
}

/** The profiles that exist on This device, from the server; one row each, the chosen one checked. */
function ProfilePicker({
	disabled,
	onProfile,
	profile,
}: {
	readonly disabled: boolean;
	readonly onProfile: ((name: string) => void) | undefined;
	readonly profile: string;
}) {
	const { t } = useMessages(messages);
	const hold = useHeld(HermesProfiles, {}, PROFILES_READ);
	if (hold.kind === "loading") return <RowNote>{t("profilesWorking")}</RowNote>;
	if (hold.kind === "unavailable") return <RowNote>{t("profilesProblem")}</RowNote>;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	const { profiles, problem } = hold.held.data;
	if (problem !== null) return <ErrorLine text={problem} />;
	const choices = profiles.includes(profile) || profile === "" ? profiles : [...profiles, profile];
	const missing = profile !== "" && !profiles.includes(profile);
	if (choices.length === 0) return <RowNote>{t("profilesProblem")}</RowNote>;
	return (
		<RowList data={{ "data-mnemosyne-profiles": "" }}>
			<Radio.Group
				aria-label={t("profileLabel")}
				disabled={disabled || onProfile === undefined}
				onValueChange={(value) => {
					if (typeof value === "string" && value !== profile) onProfile?.(value);
				}}
				value={profile}
			>
				<Stack gap="xxSmall">
					{choices.map((name) => (
						<SelectionControlAndLabel
							control={
								<Radio.Root data-mnemosyne-profile={name} value={name}>
									<Radio.Indicator />
								</Radio.Root>
							}
							key={name}
						>
							{missing && name === profile ? `${name} · ${t("profileGone")}` : name}
						</SelectionControlAndLabel>
					))}
				</Stack>
			</Radio.Group>
		</RowList>
	);
}

/** The raw-conversation-rows switch, as a row of its own. */
function RawRows({
	includeRaw,
	onRaw,
}: {
	readonly includeRaw: boolean;
	readonly onRaw: ((on: boolean) => void) | undefined;
}) {
	const { t } = useMessages(messages);
	return (
		<RowList>
			<SwitchRow
				checked={includeRaw}
				data={{ "data-mnemosyne-raw": "" }}
				description={t("includeRawLine")}
				label={t("includeRawLabel")}
				onChange={onRaw}
			/>
		</RowList>
	);
}

/** The saving switch, as a row of its own. */
function SavingRows({
	allowSaving,
	onSaving,
}: {
	readonly allowSaving: boolean;
	readonly onSaving: ((on: boolean) => void) | undefined;
}) {
	const { t } = useMessages(messages);
	return (
		<RowList>
			<SwitchRow
				checked={allowSaving}
				data={{ "data-mnemosyne-saving": "" }}
				description={t("savingLine")}
				label={t("savingLabel")}
				onChange={onSaving}
			/>
		</RowList>
	);
}
