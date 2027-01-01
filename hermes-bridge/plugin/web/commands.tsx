// The composer's `/` completions for `/learn` and `/refine`: `composerPart`, slot `suggestions`,
// the same trigger as the prompt templates (`{ character: "/", position: "start" }`), so the two lists merge into one.
// A pick inserts `/learn ` or `/refine ` as plain text; the worker's instruction sections say what the agent does with
// it. A person's own template with one of these names still wins: the prompt plugin fills its file in at the send.

import type { FacetSelf } from "@earendil-works/pi-roam/v1";
import { rankLabel } from "@earendil-works/pi-roam/v1/mentions";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { composerPart, type TextItem, type TextSourceProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect } from "react";
import { messages } from "../messages.ts";
import { hermesBridgePlugin } from "../plugin.ts";

/** The slash commands of the Hermes bridge, with the message key of each one's hint. */
export const COMMANDS: readonly { readonly name: string; readonly hint: "commandLearnHint" | "commandRefineHint" }[] = [
	{ name: "learn", hint: "commandLearnHint" },
	{ name: "refine", hint: "commandRefineHint" },
];

/** Contributes `/learn` and `/refine` to the composer's `/` list (in the group `commandsTitle`). */
export function commandsCompletion(self: FacetSelf): void {
	composerPart(self, {
		slot: "suggestions",
		part: hermesBridgePlugin.id("commands"),
		trigger: { character: "/", position: "start" },
		completes: { kind: "text", title: messages.message("commandsTitle"), source: CommandsSource },
	});
}

/** The commands matching the text typed after `/`: both for `/`, the matching ones for further letters. */
function CommandsSource({ query, report }: TextSourceProps) {
	const { t } = useMessages(messages);
	useEffect(() => {
		const items: TextItem[] = [];
		for (const command of COMMANDS) {
			const score = rankLabel(query, command.name);
			if (score === 0) continue;
			items.push({
				key: command.name,
				label: command.name,
				hint: t(command.hint),
				score,
				insert: `/${command.name} `,
			});
		}
		items.sort((a, b) => b.score - a.score);
		report({ query, items, done: true });
	}, [query, report, t]);
	return null;
}
