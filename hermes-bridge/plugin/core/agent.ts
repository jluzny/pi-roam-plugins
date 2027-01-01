// What a session's agents may change in a place's settings: nothing that lets an agent or a review do more without a
// person than it could before. The server applies these to every make and configure by an agent, measured against the
// setting in effect (make) or the one changed (configure). A person's changes on the Settings page are not checked
// here. Pure. The texts go to agents, so plain English.

import type { Settings } from "../contract.ts";
import { sameJson } from "./changes.ts";
import { isReadOnly } from "./skills.ts";
import { allowedProviderTools } from "./tools.ts";

const PERSON = "a person does that on the place's Settings page, under Hermes";

/**
 * Why an agent may not change `base` into `next`, or `null`. (`manual` and `ask-first` save the same, nothing,
 * without a person: `decision.ts`; so an agent may switch between them.) The provider tools are `toolWidening`'s.
 */
export function agentLoosening(base: Settings, next: Settings): string | null {
	if (next.mode === "like-hermes" && base.mode !== "like-hermes") {
		return `an agent may not switch to Like Hermes, which saves changes without approval; ${PERSON}.`;
	}
	if (next.record && !base.record) return `an agent may not turn recording of messages on; ${PERSON}.`;
	for (const entry of base.skills.listed) {
		if (entry.readOnly === true && !isReadOnly(next, entry.profile, entry.name)) {
			return (
				`an agent may not clear the read-only flag of skill "${entry.name}" (profile "${entry.profile}") or ` +
				`remove its entry; keep it in skills.listed with readOnly, or ${PERSON}.`
			);
		}
	}
	if (next.mode !== "like-hermes") return null;
	// Like Hermes already: what is saved without approval must not reach further either.
	const no = (what: string) =>
		`in Like Hermes changes are saved without approval, so an agent may not ${what}; ${PERSON}.`;
	if (next.backend === "hermes" && base.backend !== "hermes") return no("turn the connection on");
	if (next.profile !== "" && next.profile !== base.profile) return no("connect another profile");
	if (next.skills.choose === "all" && base.skills.choose !== "all") return no("offer all skills");
	for (const { profile, name, readOnly } of next.skills.listed) {
		if (readOnly === true) continue;
		const writable =
			(base.skills.choose === "all" && profile === base.profile) ||
			base.skills.listed.some((e) => e.profile === profile && e.name === name && e.readOnly !== true);
		if (!writable) return no(`add the writable skill "${name}" (add it with readOnly instead)`);
	}
	return null;
}

/**
 * Why an agent may not change the allowed provider tools from `base` to `next`, or `null`: it may keep or narrow them.
 * `null` as a setting means what the mode gives: every tool in Like Hermes, else the four default ones. `tools` are the
 * provider's tools of the profile that results (`null`: they could not be read): without them only a shorter list of
 * the same names is known to be narrower.
 */
export function toolWidening(
	base: Pick<Settings, "providerTools" | "mode">,
	next: Pick<Settings, "providerTools" | "mode">,
	tools: readonly { readonly name: string }[] | null,
): string | null {
	if (sameJson(base.providerTools, next.providerTools)) return null;
	if (next.providerTools?.every((name) => base.providerTools?.includes(name) === true)) return null;
	const refusal = `an agent may only narrow the provider tools, never allow one that isn't allowed now; ${PERSON}.`;
	if (tools === null || tools.length === 0) return `${refusal} (The provider's tools could not be read.)`;
	const allowed = (of: typeof base) => allowedProviderTools(tools, of.providerTools, of.mode).map((tool) => tool.name);
	const granted = new Set([...(base.providerTools ?? []), ...allowed(base)]);
	const wanted = next.providerTools ?? allowed(next);
	return wanted.every((name) => granted.has(name)) ? null : refusal;
}
