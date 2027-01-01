// Which skills a place sees (docs/design.md §2 "Which skills an agent sees"): pure rules over the settings, the created
// names and each profile's list. No backend calls here.

import type { CreatedEntry, Settings } from "../contract.ts";
import type { Skill } from "../interface.ts";

export type ChosenEntry = { readonly profile: string; readonly name: string; readonly source: "listed" | "created" };
export type SkillAvailability = "available" | "missing" | "archived" | "disabled";
export type ResolvedSkill = {
	readonly profile: string;
	readonly name: string;
	readonly availability: SkillAvailability;
	readonly skill?: Skill;
};

/** A problem with a settings value the schemas don't catch: two chosen skills with one name, or an empty profile. */
export function settingsProblem(settings: Settings): string | null {
	const names = new Set<string>();
	for (const entry of settings.skills.listed) {
		if (entry.profile === "") return `The listed skill "${entry.name}" needs a profile.`;
		if (entry.name.trim() === "") return "A listed skill needs a name.";
		if (names.has(entry.name)) {
			return `Two chosen skills share the name "${entry.name}"; skills are used by plain name, so list one.`;
		}
		names.add(entry.name);
	}
	return null;
}

/** Whether skill `name` of `profile` is marked read-only here (in every mode and under either choice). */
export function isReadOnly(settings: Settings, profile: string, name: string): boolean {
	return settings.skills.listed.some((e) => e.readOnly === true && e.profile === profile && e.name === name);
}

/**
 * The chosen names by entry. Under `listed`: the listed ones, then the created ones (deduplicated when a person listed
 * a created name too). Under `all`: the listed skills of other profiles than the main one (the main profile's enabled
 * skills are chosen by the choice itself; `chosenSkills` adds them from its list).
 */
export function chosenEntries(
	settings: Pick<Settings, "profile" | "skills">,
	created: readonly CreatedEntry[],
): ChosenEntry[] {
	if (settings.skills.choose === "all") {
		return settings.skills.listed
			.filter((entry) => entry.profile !== settings.profile)
			.map((entry) => ({ profile: entry.profile, name: entry.name, source: "listed" }));
	}
	const entries: ChosenEntry[] = [];
	const seen = new Set<string>();
	for (const [source, list] of [
		["listed", settings.skills.listed],
		["created", created],
	] as const) {
		for (const entry of list) {
			const key = `${entry.profile}\0${entry.name}`;
			if (seen.has(key)) continue;
			seen.add(key);
			entries.push({ profile: entry.profile, name: entry.name, source });
		}
	}
	return entries;
}

/** A problem with the chosen names as a whole (listed plus created): two entries with one name, or `null`. */
export function chosenProblem(settings: Settings, created: readonly CreatedEntry[]): string | null {
	const own = settingsProblem(settings);
	if (own !== null) return own;
	const names = new Map<string, string>();
	for (const entry of chosenEntries(settings, created)) {
		const earlier = names.get(entry.name);
		if (earlier !== undefined && earlier !== entry.profile) {
			return `Two chosen skills share the name "${entry.name}" (profiles "${earlier}" and "${entry.profile}"); skills are used by plain name, so choose one.`;
		}
		names.set(entry.name, entry.profile);
	}
	return null;
}

/** `disabled` also covers any state outside the known values (Hermes may add one). */
export function classifySkill(skill: Pick<Skill, "state">): "available" | "archived" | "disabled" {
	const state: string = skill.state;
	if (state === "active" || state === "stale") return "available";
	return state === "archived" ? "archived" : "disabled";
}

/** The profiles a place needs a skill list from: the entries' ones, and under `all` the main one too. */
export function chosenProfiles(settings: Settings, created: readonly CreatedEntry[]): string[] {
	const entries = chosenEntries(settings, created).map((e) => e.profile);
	const profiles = settings.skills.choose === "all" ? [settings.profile, ...entries] : entries;
	return [...new Set(profiles)].filter((profile) => profile !== "");
}

/**
 * Resolves the chosen skills against each profile's list (`skillsByProfile`), sorted by name then profile. Under
 * `all` the main profile's enabled skills are chosen, and the listed skills of other profiles; a name both have is
 * left out altogether (skills are used by plain name, so neither is used). Every entry is looked up in its own
 * profile and marked `missing`, `archived` or `disabled` when it can't be used.
 */
export function chosenSkills(
	settings: Settings,
	created: readonly CreatedEntry[],
	skillsByProfile: ReadonlyMap<string, readonly Skill[]>,
): { entries: ResolvedSkill[]; problem: string | null } {
	const problem = chosenProblem(settings, created);
	if (problem !== null) return { entries: [], problem };
	const resolved: ResolvedSkill[] = [];
	const entries = chosenEntries(settings, created);
	const clashing = new Set<string>();
	if (settings.skills.choose === "all") {
		const extra = new Set(entries.map((entry) => entry.name));
		for (const skill of skillsByProfile.get(settings.profile) ?? []) {
			if (classifySkill(skill) !== "available") continue;
			if (extra.has(skill.name)) clashing.add(skill.name);
			else resolved.push({ profile: settings.profile, name: skill.name, availability: "available", skill });
		}
	}
	for (const entry of entries) {
		if (clashing.has(entry.name)) continue;
		const skill = (skillsByProfile.get(entry.profile) ?? []).find((item) => item.name === entry.name);
		const availability = skill === undefined ? "missing" : classifySkill(skill);
		resolved.push({ profile: entry.profile, name: entry.name, availability, ...(skill ? { skill } : {}) });
	}
	resolved.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.profile < b.profile ? -1 : 1));
	return { entries: resolved, problem: null };
}

/** The chosen skills a prompt or a call may use: `availability === "available"`. */
export function usableSkills(entries: readonly ResolvedSkill[]): ResolvedSkill[] {
	return entries.filter((entry) => entry.availability === "available");
}
