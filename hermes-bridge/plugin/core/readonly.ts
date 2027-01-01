// Read-only skills: whether a skill change would reach one, by its name, by the folder name Hermes resolves a change
// with, or by where its files land. The core asks before it writes a change, approves one or redoes one. It holds for
// this bridge's changes only: Hermes's own agents, and an agent's shell, reach the files as before.

import { readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { SkillChange } from "../interface.ts";

/** A skill marked read-only as its profile reports it: `folder` is absent when it could not be told. */
export type ProtectedSkill = { readonly profile: string; readonly name: string; readonly folder?: string };

/** The refusal's words. */
export const readOnlyText = (name: string): string =>
	`skill "${name}" is read-only here: agents and reviews can't change it, or add or remove its files ` +
	"(a person can clear the flag on the place's Settings page, under Hermes).";

/**
 * Where `path` leads, also when it isn't there yet: its nearest existing parent resolved, the rest after it, and a link
 * whose target is missing followed (a new file through it would land there).
 */
const real = (path: string, links = 0): string => {
	try {
		return realpathSync(path);
	} catch {
		const clean = path.replace(/(?<=.)\/+$/, "");
		const parent = dirname(clean);
		if (parent === clean) return clean;
		const at = join(real(parent, links), basename(clean));
		if (links >= 40) return at;
		try {
			return real(resolve(dirname(at), readlinkSync(at)), links + 1);
		} catch {
			return at;
		}
	}
};
const baseName = (path: string): string => path.replace(/\/+$/, "").split("/").at(-1) ?? "";
const within = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}/`);

/**
 * The name of the read-only skill that `changes` (all for one skill of `profile`) would reach by name, or `null`.
 * Hermes takes a name as a folder name first, and a new skill's category is a folder it is put into, so both count
 * against the folder names of the same profile's read-only skills.
 */
export function protectedByName(
	protectedSkills: readonly ProtectedSkill[],
	profile: string,
	changes: readonly SkillChange[],
): string | null {
	const name = changes[0]?.name ?? "";
	const names = new Set([name, name.split("/").at(-1) ?? name]);
	for (const skill of protectedSkills) {
		if (skill.profile !== profile) continue;
		const folder = skill.folder === undefined ? undefined : baseName(skill.folder);
		if (names.has(skill.name) || (folder !== undefined && names.has(folder))) return skill.name;
		for (const change of changes) {
			if (change.do !== "create" || change.category === undefined) continue;
			if (change.category === skill.name || change.category === folder) return skill.name;
		}
	}
	return null;
}

/** The name of the read-only skill whose folder the changed skill's files are in (any profile), or `null`. */
export function protectedByFolder(
	protectedSkills: readonly ProtectedSkill[],
	folder: string,
	changes: readonly SkillChange[],
): string | null {
	const own = real(folder);
	const touched = [own];
	for (const change of changes) {
		if ("file" in change && typeof change.file === "string") touched.push(real(`${own}/${change.file}`));
	}
	// A delete takes the whole folder, and with it a read-only skill that lies inside.
	const deletes = changes.some((change) => change.do === "delete");
	for (const skill of protectedSkills) {
		if (skill.folder === undefined) continue;
		const guarded = real(skill.folder);
		if (touched.some((path) => within(path, guarded))) return skill.name;
		if (deletes && within(guarded, own)) return skill.name;
	}
	return null;
}
