// The invented data the settings page's tests, its full-page test and the demo use: skills
// and changes in the shapes the contract declares, and a filled seed of a settings thing for the stand-in server
// (test/web-standin).

import type { Change } from "../plugin/contract.ts";
import type { Skill } from "../plugin/interface.ts";
import type { StandinSeed } from "./web-standin/seed.ts";

/** A skill as Hermes lists one, active. */
export const ACTIVE = (name: string, description: string): Skill => ({
	name,
	description,
	state: "active",
	pinned: false,
	locked: false,
	managed: true,
	uses: 0,
});

/** A skill as Hermes lists one, archived. */
export const ARCHIVED = (name: string, description: string): Skill => ({
	...ACTIVE(name, description),
	state: "archived",
});

/** A change with the fields a test doesn't name at their quiet defaults. */
export function changeOf(partial: Partial<Change> & Pick<Change, "id" | "part" | "forward">): Change {
	return {
		key: `session-1/conversation-1/${partial.id}`,
		thing: "thing",
		conversation: "conversation-1",
		session: "session-1",
		at: "2026-12-28T10:00:00.000Z",
		origin: "agent",
		profile: "alpha",
		folder: null,
		reverse: null,
		result: null,
		after: null,
		status: "saved",
		reason: null,
		by: null,
		...partial,
	};
}

/**
 * What the full-page test and the demo seed: two profiles with the suggestion of the first, its skills (one archived),
 * the provider's tools, the backend off with profile `alpha` stored (Connect turns it on) and a change log with two
 * waiting changes, two saved ones (one of them a script change) and one the provider refused.
 */
export function filledSeed(): StandinSeed {
	return {
		fixture: {
			profiles: ["alpha", "beta"],
			suggested: ["alpha"],
			canConnect: true,
			skills: {
				alpha: [ACTIVE("deploy", "Deploy the app"), ACTIVE("review", "Review code"), ARCHIVED("old", "Old skill")],
				beta: [ACTIVE("other", "Another profile's skill")],
			},
			providerTools: [
				{ name: "memory_remember", description: "Remember a fact", parameters: {} },
				{ name: "memory_recall", description: "Recall facts", parameters: {} },
				{ name: "memory_update", description: "Update a fact", parameters: {} },
				{ name: "memory_forget", description: "Forget a fact", parameters: {} },
				{ name: "memory_shared_remember", description: "Remember for the whole team", parameters: {} },
			],
		},
		settings: {
			backend: "off",
			profile: "alpha",
			mode: "ask-first",
			skills: { choose: "listed", listed: [] },
			providerTools: null,
			reviewModel: null,
		},
		changes: [
			changeOf({
				id: "c-file",
				part: "skills",
				profile: "alpha",
				folder: "/skills/deploy",
				status: "saved",
				forward: {
					changes: [{ do: "write-file", name: "deploy", file: "references/guide.md", content: "new guide" }],
				},
				reverse: {
					changes: [{ do: "write-file", name: "deploy", file: "references/guide.md", content: "old guide" }],
				},
				result: { ok: true },
			}),
			changeOf({
				id: "c-undo",
				part: "memory",
				status: "saved",
				forward: { target: "memory", changes: [{ do: "add", text: "a saved fact" }] },
				reverse: { target: "memory", changes: [{ do: "remove", old: "a saved fact" }] },
				result: { ok: true },
			}),
			changeOf({
				id: "c-failed",
				part: "provider",
				status: "failed",
				reason: "refused",
				result: { ok: false, reason: "refused", message: "The provider refused it." },
				forward: { name: "memory_update", args: { id: "1" } },
				reverse: null,
			}),
			changeOf({
				id: "c-reject",
				part: "skills",
				origin: "review",
				profile: "alpha",
				folder: "/skills/deploy",
				status: "waiting",
				forward: {
					changes: [{ do: "patch", name: "deploy", file: "scripts/run.py", old: "print(1)", text: "print(2)" }],
				},
				reverse: {
					changes: [{ do: "patch", name: "deploy", file: "scripts/run.py", old: "print(2)", text: "print(1)" }],
				},
			}),
			changeOf({
				id: "c-approve",
				part: "memory",
				status: "waiting",
				forward: { target: "memory", changes: [{ do: "patch", old: "old fact", text: "new fact" }] },
				reverse: { target: "memory", changes: [{ do: "patch", old: "new fact", text: "old fact" }] },
			}),
		],
	};
}
