// The settings page's Skills section: all skills of the main profile or only the chosen ones,
// the profiles' skills searched and ticked, grouped by profile, with marks for missing, archived and created names.
// Under "all" the main profile's skills need no tick; other profiles' ticked skills are added. Every chosen skill can
// be marked read-only.

import { Button, Stack } from "@earendil-works/elanor-react";
import {
	CheckRow,
	ErrorLine,
	PickRow,
	RowHeading,
	RowList,
	RowNote,
	SearchField,
	TextRow,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { Fragment } from "react";
import type { CreatedEntry, ListedSkill, Settings } from "../contract.ts";
import type { Skill } from "../interface.ts";
import { messages } from "../messages.ts";
import { matchesSkill, skillMark } from "./model.ts";

/** What is known of one profile's skills for the picker. */
export type SkillGroupState =
	| { readonly kind: "loading" }
	| { readonly kind: "failed"; readonly error: string }
	| { readonly kind: "ready"; readonly skills: readonly Skill[] };

/** What the Skills section shows and does. */
export type SkillsProps = {
	readonly choose: Settings["skills"]["choose"];
	/** The chosen skills to show: the newest list sent, else the stored one. */
	readonly listed: readonly ListedSkill[];
	readonly created: readonly CreatedEntry[];
	/** The main profile. */
	readonly main: string;
	/** Whether the backend is on with a main profile (only then are the skills listed). */
	readonly connected: boolean;
	/** The profiles on the server's machine. */
	readonly profiles: readonly string[];
	readonly canConnect: boolean;
	readonly groups: ReadonlyMap<string, SkillGroupState>;
	/** Profiles a person asked to see besides the used ones. */
	readonly extra: readonly string[];
	readonly search: string;
	readonly pending: boolean;
	readonly error: string | undefined;
	/** Each control is given only to an editor (none: a viewer or a read-only face sees the values). */
	readonly onChoose?: (choose: Settings["skills"]["choose"]) => void;
	readonly onToggle?: (profile: string, name: string, on: boolean) => void;
	readonly onReadOnly?: (profile: string, name: string, on: boolean) => void;
	readonly onRemoveCreated?: (entry: CreatedEntry) => void;
	readonly onBrowse?: (profile: string) => void;
	readonly onSearch: (text: string) => void;
};

/** What a profile's group shows for the search text. */
type GroupRows = {
	readonly skills: readonly Skill[];
	readonly missing: readonly ListedSkill[];
	readonly created: readonly { readonly entry: CreatedEntry; readonly skill: Skill | undefined }[];
	readonly count: number;
};

/** The group's rows for `search`: its skills (not the created ones, which have rows of their own), its missing listed names and its created names. */
function groupRows(
	group: SkillGroupState | undefined,
	listed: readonly ListedSkill[],
	created: readonly CreatedEntry[],
	search: string,
): GroupRows | undefined {
	if (group?.kind !== "ready") return undefined;
	const names = new Set(group.skills.map((skill) => skill.name));
	const createdNames = new Set(created.map((entry) => entry.name));
	const skills = group.skills
		.filter((skill) => !createdNames.has(skill.name))
		.filter((skill) => matchesSkill(skill, search));
	const missing = listed.filter(
		(entry) => !names.has(entry.name) && !createdNames.has(entry.name) && matchesSkill({ name: entry.name }, search),
	);
	const byName = new Map(group.skills.map((skill) => [skill.name, skill]));
	const createdRows = created
		.filter((entry) => matchesSkill({ name: entry.name }, search))
		.map((entry) => ({ entry, skill: byName.get(entry.name) }));
	return { skills, missing, created: createdRows, count: skills.length + missing.length + createdRows.length };
}

/** The profile names to show: the main one first, the rest by name. */
function orderedProfiles(profiles: readonly string[], main: string): string[] {
	const unique = [...new Set(profiles.filter((profile) => profile !== ""))];
	return unique.sort((a, b) => (a === main ? -1 : b === main ? 1 : a.localeCompare(b)));
}

/** The Skills section. */
export function SkillsSection({
	choose,
	listed,
	created,
	main,
	connected,
	profiles,
	canConnect,
	groups,
	extra,
	search,
	pending,
	error,
	onChoose,
	onToggle,
	onReadOnly,
	onRemoveCreated,
	onBrowse,
	onSearch,
}: SkillsProps) {
	const { t } = useMessages(messages);
	const editing = onChoose !== undefined;
	const shown = connected
		? orderedProfiles(
				[main, ...listed.map((entry) => entry.profile), ...created.map((entry) => entry.profile), ...extra],
				main,
			)
		: [];
	const browse = canConnect && onBrowse !== undefined ? profiles.filter((name) => !shown.includes(name)) : [];
	// The main profile's enabled skills: under "all" they are offered, so a listed one of another profile clashes.
	const mainGroup = groups.get(main);
	const mainNames = new Set(
		choose === "all" && mainGroup?.kind === "ready"
			? mainGroup.skills.filter((skill) => skillMark(skill) === null).map((skill) => skill.name)
			: [],
	);
	const rows = shown.map((profile) => ({
		profile,
		listed: listed.filter((entry) => entry.profile === profile),
		created: created.filter((entry) => entry.profile === profile),
		group: groups.get(profile) ?? { kind: "loading" as const },
	}));
	const matches = rows.some(({ listed: own, created: made, group }) => {
		const counted = groupRows(group, own, made, search);
		return counted !== undefined && counted.count > 0;
	});
	return (
		<Stack align="stretch" data-web-skills="" gap="xxSmall">
			<RowList>
				<PickRow
					data={{ "data-web-skills-choose": "" }}
					label={t("skillsChooseLabel")}
					onPick={onChoose}
					options={[
						{ value: "listed", label: t("skillsListed") },
						{ value: "all", label: t("skillsAll") },
					]}
					pending={pending}
					presentation="dropdown"
					value={choose}
				/>
			</RowList>
			{choose === "all" ? <RowNote data={{ "data-web-skills-all": "" }}>{t("skillsAllNote")}</RowNote> : null}
			{!connected ? (
				<>
					<RowNote data={{ "data-web-skills-need": "" }}>{t("skillsNeedConnection")}</RowNote>
					<ChosenRows choose={choose} created={created} listed={listed} />
				</>
			) : !editing ? (
				<>
					{choose === "all" ? null : <RowNote>{t("skillsListedNote")}</RowNote>}
					<ChosenRows choose={choose} created={created} listed={listed} />
				</>
			) : (
				<>
					{choose === "all" ? null : <RowNote>{t("skillsListedNote")}</RowNote>}
					<RowNote>{t("skillsReadOnlyNote")}</RowNote>
					<SearchField
						clearLabel={t("skillsClearSearch")}
						data={{ "data-web-skills-search": "" }}
						onChange={onSearch}
						placeholder={t("skillsSearch")}
						value={search}
					/>
					{rows.map(({ profile, listed: own, created: made, group }) => (
						<SkillGroup
							clashing={profile === main ? undefined : mainNames}
							created={made}
							group={group}
							key={profile}
							listed={own}
							onReadOnly={onReadOnly}
							onRemoveCreated={onRemoveCreated}
							onToggle={onToggle}
							whole={choose === "all" && profile === main}
							profile={profile}
							search={search}
						/>
					))}
					{browse.length === 0 ? null : (
						<RowList>
							<PickRow
								data={{ "data-web-skills-browse": "" }}
								label={t("skillsOtherProfile")}
								onPick={onBrowse}
								options={browse.map((name) => ({ value: name, label: name }))}
								placeholder={t("skillsOtherProfile")}
								presentation="dropdown"
								value=""
							/>
						</RowList>
					)}
					{search.trim() !== "" && !matches ? (
						<RowNote data={{ "data-web-skills-nomatch": "" }}>{t("skillsNoMatch")}</RowNote>
					) : null}
				</>
			)}
			<ErrorLine text={error} />
		</Stack>
	);
}

/** The read-only tick under a chosen skill. */
function readOnlyRow(
	label: string,
	profile: string,
	name: string,
	listed: readonly ListedSkill[],
	onReadOnly: ((profile: string, name: string, on: boolean) => void) | undefined,
	description?: string,
) {
	return (
		<CheckRow
			checked={listed.some((entry) => entry.name === name && entry.readOnly === true)}
			data={{ "data-web-readonly": name, "data-profile": profile }}
			description={description}
			key={`r:${name}`}
			label={label}
			onChange={onReadOnly === undefined ? undefined : (on) => onReadOnly(profile, name, on)}
		/>
	);
}

/** One profile's skills, missing listed names and created names. */
function SkillGroup({
	profile,
	group,
	listed,
	created,
	search,
	whole,
	clashing,
	onToggle,
	onReadOnly,
	onRemoveCreated,
}: {
	/** The main profile under "all": every enabled skill is offered, so there is only the read-only tick. */
	readonly whole: boolean;
	/** The main profile's skill names a skill of this (other) profile can't share. */
	readonly clashing: ReadonlySet<string> | undefined;
	readonly onReadOnly: ((profile: string, name: string, on: boolean) => void) | undefined;
	readonly profile: string;
	readonly group: SkillGroupState;
	readonly listed: readonly ListedSkill[];
	readonly created: readonly CreatedEntry[];
	readonly search: string;
	readonly onToggle: ((profile: string, name: string, on: boolean) => void) | undefined;
	readonly onRemoveCreated: ((entry: CreatedEntry) => void) | undefined;
}) {
	const { t } = useMessages(messages);
	const rows = groupRows(group, listed, created, search);
	const empty = group.kind === "ready" && group.skills.length === 0 && listed.length === 0 && created.length === 0;
	return (
		<Stack align="stretch" data-web-skill-group={profile} gap="xxSmall">
			<RowHeading>{profile}</RowHeading>
			{group.kind === "loading" ? <RowNote>{t("skillsLoading")}</RowNote> : null}
			{group.kind === "failed" ? <ErrorLine text={group.error} /> : null}
			{group.kind !== "ready" ? null : empty ? (
				<RowNote>{t("skillsNone")}</RowNote>
			) : rows === undefined || rows.count === 0 ? null : (
				<RowList>
					{rows.skills.map((skill) => {
						const mark = skillMark(skill);
						const marked =
							mark === "archived" ? t("skillsArchived") : mark === "disabled" ? t("skillsDisabled") : "";
						const description = [skill.description, marked, clashing?.has(skill.name) ? t("skillsClash") : ""]
							.filter((part) => part !== "")
							.join(" · ");
						const readOnly = (label: string, text?: string) =>
							readOnlyRow(label, profile, skill.name, listed, onReadOnly, text);
						if (whole) return readOnly(t("skillsReadOnlyNamed", skill.name), description);
						const ticked = listed.some((entry) => entry.name === skill.name);
						return (
							<Fragment key={`s:${skill.name}`}>
								<CheckRow
									checked={ticked}
									data={{ "data-web-skill": skill.name, "data-profile": profile }}
									description={description}
									label={skill.name}
									onChange={onToggle === undefined ? undefined : (on) => onToggle(profile, skill.name, on)}
								/>
								{ticked ? readOnly(t("skillsReadOnlyNamed", skill.name)) : null}
							</Fragment>
						);
					})}
					{rows.missing.map((entry) => (
						<Fragment key={`m:${entry.name}`}>
							<CheckRow
								checked={true}
								data={{ "data-web-missing": entry.name, "data-profile": profile }}
								description={t("skillsMissing")}
								label={entry.name}
								onChange={onToggle === undefined ? undefined : (on) => onToggle(profile, entry.name, on)}
							/>
							{readOnlyRow(t("skillsReadOnlyNamed", entry.name), profile, entry.name, listed, onReadOnly)}
						</Fragment>
					))}
					{rows.created.map(({ entry, skill }) => (
						<Fragment key={`c:${entry.name}`}>
							<ValueRow
								control={
									onRemoveCreated === undefined ? undefined : (
										<Button
											aria-label={t("skillsRemoveNamed", entry.name)}
											data-web-remove-created={entry.name}
											density="compact"
											hierarchy="tertiary"
											onClick={() => onRemoveCreated(entry)}
											type="button"
										>
											{t("skillsRemove")}
										</Button>
									)
								}
								data={{ "data-web-created": entry.name, "data-profile": profile }}
								description={[skill?.description ?? "", t("skillsCreated")]
									.filter((part) => part !== "")
									.join(" · ")}
								label={entry.name}
							/>
							{readOnlyRow(t("skillsReadOnlyNamed", entry.name), profile, entry.name, listed, onReadOnly)}
						</Fragment>
					))}
				</RowList>
			)}
		</Stack>
	);
}

/** The chosen skills as plain lines (a viewer, or before a profile is connected). */
function ChosenRows({
	choose,
	listed,
	created: made,
}: {
	readonly choose: Settings["skills"]["choose"];
	readonly listed: readonly ListedSkill[];
	readonly created: readonly CreatedEntry[];
}) {
	const { t } = useMessages(messages);
	// Under "all" a created skill is one of the main profile's.
	const created = choose === "all" ? [] : made;
	if (listed.length === 0 && created.length === 0) {
		if (choose === "all") return null;
		return <RowNote data={{ "data-web-skills-chosen-none": "" }}>{t("skillsChosenNone")}</RowNote>;
	}
	return (
		<RowList>
			{listed.map((entry) => (
				<TextRow
					data={{ "data-web-chosen": entry.name, "data-profile": entry.profile }}
					empty=""
					key={`l:${entry.profile}/${entry.name}`}
					text={[entry.name, entry.profile, ...(entry.readOnly ? [t("skillsReadOnly")] : [])].join(" · ")}
				/>
			))}
			{created.map((entry) => (
				<TextRow
					data={{ "data-web-chosen-created": entry.name, "data-profile": entry.profile }}
					empty=""
					key={`c:${entry.profile}/${entry.name}`}
					text={`${entry.name} · ${entry.profile} · ${t("skillsCreated")}`}
				/>
			))}
		</RowList>
	);
}
