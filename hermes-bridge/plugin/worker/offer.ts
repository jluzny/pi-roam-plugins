// What the place offers this session's agent: the `offer` remote's successful answer (`Offer`), nothing offered, the
// comparison that decides whether the tools are rebuilt, and the bounded fetch a request and the worker wait on.

import type { Context, Static } from "@earendil-works/pi-roam/v1";
import type { OfferAnswer } from "../contract.ts";
import { type Bounded, bounded, type RemoteCall } from "./remote.ts";

/** What the place offers the agent: state, mode, memory files, skills, search and the allowed provider tools. */
export type Offer = Extract<Static<typeof OfferAnswer>, { readonly ok: true }>;

/** Nothing offered (before the first answer, when the backend is off or no profile is chosen). */
export const OFFER_NONE: Offer = {
	ok: true,
	state: "off",
	mode: "ask-first",
	files: [],
	skills: false,
	search: false,
	providerTools: [],
};

/** Whether two offers are alike in every field the tools depend on. */
export function sameOffer(a: Offer, b: Offer): boolean {
	return (
		a.state === b.state &&
		a.mode === b.mode &&
		a.skills === b.skills &&
		a.search === b.search &&
		JSON.stringify(a.learning) === JSON.stringify(b.learning) &&
		a.files.length === b.files.length &&
		a.files.every((file, index) => file === b.files[index]) &&
		JSON.stringify(a.providerTools) === JSON.stringify(b.providerTools)
	);
}

/**
 * The offer the server answers for `conversation`, within the local deadline (`wait`); `undefined` when it did not
 * answer (the caller keeps the offer it had).
 */
export async function fetchOffer(
	call: RemoteCall,
	conversation: string,
	context: Context,
	wait: Bounded = bounded,
): Promise<Offer | undefined> {
	const answer = await wait(context, (ctx) => call("offer", { conversation }, ctx));
	if (answer === undefined) return undefined;
	return answer.ok ? answer : OFFER_NONE;
}
