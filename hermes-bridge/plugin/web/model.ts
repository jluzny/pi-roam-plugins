// Pure helpers behind the settings page: the text a change shows, the skill choice and the
// provider tools a tap changes. Nothing of Pi Roam here: the page and its tests call these directly.

import type { Static } from "@earendil-works/pi-roam/v1";
import type {
	Change,
	Connections,
	CreatedEntry,
	ListedSkill,
	Mode,
	ProfileList,
	ProfileSkills,
	ProviderToolEntry,
	Settings,
} from "../contract.ts";
import { chosenEntries, classifySkill } from "../core/skills.ts";
import { allowedProviderTools } from "../core/tools.ts";
import type { Json, MemoryChange, Skill, SkillChange, Target } from "../interface.ts";

/** The settings page's profile list, as `profileList()` answers it. */
export type ProfileListData = Static<typeof ProfileList>;
/** A profile's skills, as `skillsOf()` answers them. */
export type ProfileSkillsData = Static<typeof ProfileSkills>;
/** The page's connection view, as `connection()` answers it. */
export type ConnectionsData = Static<typeof Connections>;
/** One provider tool the profile's provider offers. */
export type ProviderTool = Static<typeof ProviderToolEntry>;

/** A block of text a change shows: the old text or the new one. */
export type TextBlock = { readonly kind: "old" | "new"; readonly text: string };

/** One change inside a change row: a memory entry, a skill's file or a provider call. */
export type ChangeItem = {
	/** The skill's name (skills only). */
	readonly skill: string | null;
	/** The skill's file (`SKILL.md` or a supporting file), `null` for memory and provider changes. */
	readonly file: string | null;
	readonly blocks: readonly TextBlock[];
};

/** What a change shows, read from its `forward` and `reverse`. */
export type ChangeView = {
	/** The memory file (`memory` or `user`), `null` for other parts. */
	readonly target: Target | null;
	readonly items: readonly ChangeItem[];
	/** The changed files under `scripts/`, in order. */
	readonly scripts: readonly string[];
	/** The provider tool and its arguments (JSON, indented), for a provider change. */
	readonly provider: { readonly name: string; readonly args: string } | null;
	/** The skill an Undo of a create archives (`{ mark: "archive", name }`), else `null`. */
	readonly archived: string | null;
	/** The skill's name the change is about, when it has one. */
	readonly skill: string | null;
};

/** The old text of skill files the `reverse` restores, by skill and file. */
function oldFiles(reverse: Json | null): Map<string, string> {
	const out = new Map<string, string>();
	const changes = (reverse as unknown as { readonly changes?: readonly SkillChange[] } | null)?.changes;
	if (!Array.isArray(changes)) return out;
	for (const item of changes) {
		if (item.do === "write-file") out.set(`${item.name}\0${item.file}`, item.content);
	}
	return out;
}

/** One memory change's blocks. */
function memoryItem(item: MemoryChange): ChangeItem {
	if (item.do === "add") return { skill: null, file: null, blocks: [{ kind: "new", text: item.text }] };
	if (item.do === "patch") {
		return {
			skill: null,
			file: null,
			blocks: [
				{ kind: "old", text: item.old },
				{ kind: "new", text: item.text },
			],
		};
	}
	return { skill: null, file: null, blocks: [{ kind: "old", text: item.old }] };
}

/** What `change` shows: its part's entries, with old and new text where it has them. */
export function changeView(change: Change): ChangeView {
	const empty: ChangeView = { target: null, items: [], scripts: [], provider: null, archived: null, skill: null };
	if (change.part === "memory") {
		const forward = change.forward as unknown as {
			readonly target: Target;
			readonly changes: readonly MemoryChange[];
		};
		return { ...empty, target: forward.target, items: forward.changes.map(memoryItem) };
	}
	if (change.part === "skills") {
		const forward = change.forward as unknown as {
			readonly changes?: readonly SkillChange[];
			readonly mark?: string;
			readonly name?: string;
		};
		// An Undo of a created skill: its forward is `{ mark: "archive", name }`.
		if (!Array.isArray(forward.changes)) {
			const name = typeof forward.name === "string" ? forward.name : null;
			return { ...empty, skill: name, archived: forward.mark === "archive" ? name : null };
		}
		const before = oldFiles(change.reverse);
		const scripts: string[] = [];
		const items: ChangeItem[] = [];
		for (const item of forward.changes) {
			if (item.do === "create") {
				items.push({ skill: item.name, file: "SKILL.md", blocks: [{ kind: "new", text: item.content }] });
				continue;
			}
			const file = item.do === "patch" ? (item.file ?? "SKILL.md") : item.file;
			if (file.startsWith("scripts/")) scripts.push(file);
			const old = before.get(`${item.name}\0${file}`);
			if (item.do === "patch") {
				items.push({
					skill: item.name,
					file,
					blocks: [
						{ kind: "old", text: item.old },
						{ kind: "new", text: item.text },
					],
				});
				continue;
			}
			if (item.do === "write-file") {
				items.push({
					skill: item.name,
					file,
					blocks: [
						...(old === undefined ? [] : [{ kind: "old" as const, text: old }]),
						{ kind: "new", text: item.content },
					],
				});
				continue;
			}
			items.push({ skill: item.name, file, blocks: old === undefined ? [] : [{ kind: "old", text: old }] });
		}
		return { ...empty, items, scripts: [...new Set(scripts)], skill: items[0]?.skill ?? null };
	}
	const forward = change.forward as unknown as { readonly name: string; readonly args: Json };
	return { ...empty, provider: { name: forward.name, args: JSON.stringify(forward.args, null, 2) ?? "" } };
}

/** A stored failure's message (`{ ok: false, reason, message }`), else `undefined`. */
export function failureMessage(result: Json | null): string | undefined {
	if (result === null || typeof result !== "object" || Array.isArray(result)) return undefined;
	const record = result as { readonly ok?: Json; readonly message?: Json };
	return record.ok === false && typeof record.message === "string" ? record.message : undefined;
}

/** The profiles a place uses: its main profile and those of its chosen entries (under `all`, listed other profiles). */
export function usedProfiles(
	settings: Pick<Settings, "profile" | "skills">,
	created: readonly CreatedEntry[],
): string[] {
	const chosen = chosenEntries(settings, created);
	return [...new Set([settings.profile, ...chosen.map((entry) => entry.profile)])].filter((profile) => profile !== "");
}

/** `listed` with the skill `name` of `profile` added (`on`) or removed. */
export function listedWith(listed: readonly ListedSkill[], profile: string, name: string, on: boolean): ListedSkill[] {
	const same = (entry: ListedSkill) => entry.profile === profile && entry.name === name;
	if (!on) return listed.filter((entry) => !same(entry));
	return listed.some(same) ? [...listed] : [...listed, { profile, name }];
}

/**
 * `listed` with skill `name` of `profile` marked read-only (`on`) or not. Marking adds the entry when there is none;
 * unmarking keeps it and says `false`, so the server clears the flag (an entry without the key keeps what it had).
 */
export function listedReadOnly(
	listed: readonly ListedSkill[],
	profile: string,
	name: string,
	on: boolean,
): ListedSkill[] {
	const same = (entry: ListedSkill) => entry.profile === profile && entry.name === name;
	if (listed.some(same)) return listed.map((entry) => (same(entry) ? { profile, name, readOnly: on } : entry));
	return on ? [...listed, { profile, name, readOnly: true }] : [...listed];
}

/** Whether two skill lists are the same entries in the same order, with the same read-only flags. */
export function sameListed(a: readonly ListedSkill[], b: readonly ListedSkill[]): boolean {
	return (
		a.length === b.length &&
		a.every(
			(entry, at) =>
				entry.profile === b[at]!.profile &&
				entry.name === b[at]!.name &&
				(entry.readOnly === true) === (b[at]!.readOnly === true),
		)
	);
}

/** A skill's mark in the picker: `archived`, `disabled`, or `null` for one that can be used. */
export function skillMark(skill: Pick<Skill, "state">): "archived" | "disabled" | null {
	const kind = classifySkill(skill);
	return kind === "available" ? null : kind;
}

/** Whether `skill` matches the search text `query` (name or description, case-insensitive; empty matches all). */
export function matchesSkill(skill: { readonly name: string; readonly description?: string }, query: string): boolean {
	const wanted = query.trim().toLowerCase();
	if (wanted === "") return true;
	return skill.name.toLowerCase().includes(wanted) || (skill.description ?? "").toLowerCase().includes(wanted);
}

/** The names of the provider tools this place allows, from its setting (`null`: what its mode gives). */
export function allowedToolNames(
	tools: readonly { readonly name: string }[],
	setting: readonly string[] | null,
	mode: Mode,
): Set<string> {
	return new Set(allowedProviderTools(tools, setting, mode).map((tool) => tool.name));
}

/** The provider-tools setting after `name` is allowed (`on`) or not: the allowed names the provider has, in its order. */
export function toggledTools(
	tools: readonly { readonly name: string }[],
	setting: readonly string[] | null,
	mode: Mode,
	name: string,
	on: boolean,
): string[] {
	const allowed = allowedToolNames(tools, setting, mode);
	if (on) allowed.add(name);
	else allowed.delete(name);
	return tools.map((tool) => tool.name).filter((each) => allowed.has(each));
}
