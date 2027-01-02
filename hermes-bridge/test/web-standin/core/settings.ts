// A change applied to a place's settings, the one way for the store, the machine right and the agent rules. Pure.

import type { Settings, SomeSettings, StoredSkillsChoice } from "../contract.ts";

/**
 * The skill choice after `next` replaces `current`: an entry that leaves `readOnly` out keeps what it had, so a
 * change that doesn't know the flag doesn't drop it; `false` clears it. The stored form has `readOnly` only when set.
 */
export function mergeSkills(current: Settings["skills"], next: Settings["skills"]): Settings["skills"] {
	return {
		choose: next.choose,
		listed: next.listed.map(({ profile, name, readOnly }) => {
			const kept =
				readOnly ??
				current.listed.some((entry) => entry.profile === profile && entry.name === name && entry.readOnly === true);
			return kept ? { profile, name, readOnly: true } : { profile, name };
		}),
	};
}

/**
 * The skill choice of a stored settings row, given what this version of the plugin last wrote for it (`saved`). An
 * older version ignored the other profiles' entries it kept beside `all`, and nobody's right was checked for them: in a
 * choice this version did not write they stay out (the next save drops them).
 */
export function usableSkillChoice(
	stored: Settings["skills"],
	profile: string,
	saved: StoredSkillsChoice | undefined,
): Settings["skills"] {
	const asSaved =
		saved?.choose === stored.choose &&
		saved.listed.length === stored.listed.length &&
		saved.listed.every((e, i) => e.profile === stored.listed[i]!.profile && e.name === stored.listed[i]!.name);
	if (stored.choose !== "all" || asSaved) return stored;
	return { choose: "all", listed: stored.listed.filter((entry) => entry.profile === profile) };
}

/** `current` with the fields `patch` gives; each field left out stays as it was. */
export function mergeSettings(current: Settings, patch: SomeSettings): Settings {
	return {
		backend: patch.backend ?? current.backend,
		mode: patch.mode ?? current.mode,
		profile: patch.profile ?? current.profile,
		skills: patch.skills === undefined ? current.skills : mergeSkills(current.skills, patch.skills),
		providerTools: patch.providerTools === undefined ? current.providerTools : patch.providerTools,
		reviewModel: patch.reviewModel === undefined ? current.reviewModel : patch.reviewModel,
		record: patch.record ?? current.record,
	};
}
