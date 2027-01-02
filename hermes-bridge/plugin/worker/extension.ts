// The Hermes bridge's always-installed extension (`HarnessPlugins`): the two prompt sections for every conversation,
// and behind code mode the namespace `hermes_bridge` with the tools the place's `offer` allows. Rebuilt when the offer
// changes: with nothing offered there is no namespace and no tool, so the `codemode` section does not list it.

import { defineExtension, type Extension } from "@earendil-works/pi-roam/v1/worker";
import { hermesBridgePlugin } from "../plugin.ts";
import { learnExtensionParts } from "./learn.ts";
import type { Offer } from "./offer.ts";
import type { Recording } from "./record.ts";
import { type ReviewDeps, reviewExtensionParts } from "./review/extension.ts";
import type { createSections } from "./sections.ts";
import { NAMESPACE, NAMESPACE_DESCRIPTION, toolsFor } from "./tools.ts";

/** The two sections, made once per worker object (the recall memo lives with them). */
export type Sections = ReturnType<typeof createSections>;

/** The extension for `offer`: the sections always, the namespace and its tools only when something is offered. */
export function extensionFor(offer: Offer, sections: Sections, review: ReviewDeps, recording: Recording): Extension {
	const tools = toolsFor(offer);
	const parts = reviewExtensionParts(offer, review);
	const learn = learnExtensionParts(offer, review);
	return defineExtension({
		name: hermesBridgePlugin.id("agent"),
		...(tools.length > 0 ? { namespace: { name: NAMESPACE, description: NAMESPACE_DESCRIPTION } } : {}),
		tools: [...tools, ...(parts.tools ?? []), ...(learn.tools ?? [])],
		sections: [sections.prompt, sections.recall, ...(parts.sections ?? []), ...(learn.sections ?? [])],
		hooks: [...(parts.hooks ?? []), ...recording.hooks],
		tasks: [...(parts.tasks ?? []), ...recording.tasks],
	});
}
