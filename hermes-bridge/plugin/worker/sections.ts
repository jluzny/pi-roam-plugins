// The Hermes bridge's two prompt sections:
//
// - `hermes_bridge`: the section the core builds for the conversation (`prompt`: memory entries, one line per chosen
//   skill, the tool-name note naming only the tools the agent has in this request); `""` omits it (backend off, no
//   profile). A Failure or no answer leaves it out too: an earlier state's text is never kept.
// - `hermes_bridge_recall`: for each message of a person, the core's recall for that text, in a section of its own
//   marked as notes. `""` (unchanged or empty) leaves the section out once this worker answered a recall; on its
//   first answer after a restart it keeps the text shown (`shown`), which an unchanged recall refers to. A Failure
//   or no answer keeps the text too.
//
// Both calls have a local deadline: a server that does not answer delays a request by `DEADLINE_MS` at most for the
// recall (`bounded`); the prompt waits `FIRST_DEADLINE_MS` once, then `DEADLINE_MS` too (`patient`).
//
// Where the transcript shows no person's message, the recall section reports that once and recalls only for the
// conversation's first visible message.

import { type Context, type RegistryValue, reportWarning } from "@earendil-works/pi-roam/v1";
import { inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness";
import {
	type Agent,
	type EntryId,
	type EntryRecord,
	type PromptInput,
	type PromptSection,
	section,
} from "@earendil-works/pi-roam/v1/worker";
import { type OpenHarness, shownText } from "@earendil-works/pi-roam/v1/worker/harness";
import { type Bounded, bounded, patient, type RemoteCall } from "./remote.ts";

/** The prompt section's key (the tag `<hermes_bridge>…</hermes_bridge>`). */
export const PROMPT_SECTION = "hermes_bridge";
/** The recall section's key: a section of its own, marked as notes and not as instructions. */
export const RECALL_SECTION = "hermes_bridge_recall";

/** What the sections read: the open harness (whose Durable holds the transcript) and the worker remote's calls. */
export type SectionDeps = {
	readonly harness: RegistryValue<OpenHarness | undefined>;
	/** The worker remote's calls (a test stands its own in). */
	readonly call: RemoteCall;
	/** The limit of the calls that wait for the first section, shared with the offer's (`patient()`). */
	readonly wait?: Bounded;
};

/** One conversation's recall: the person input last answered for, the span shown for it, and the fallback's flags. */
type RecallState = {
	entryId: EntryId | undefined;
	text: string | undefined;
	/** Whether this worker answered a recall already (before: the text is what was shown before a restart). */
	answered: boolean;
	reported: boolean;
	firstDone: boolean;
};

/** The names of the tools the agent has in this request: what the harness offers and what its scripts may call. */
export function agentToolNames(agent: Agent): string[] {
	return [...new Set([...agent.tools, ...agent.callable].map((tool) => tool.name))];
}

/** Makes the two sections for one worker object (the recall memo lives as long as the object). */
export function createSections(deps: SectionDeps): { prompt: PromptSection; recall: PromptSection } {
	const recalls = new Map<string, RecallState>();
	const wait = deps.wait ?? patient();

	const prompt: PromptSection = section(PROMPT_SECTION, async (input: PromptInput, context) => {
		const conversation = String(input.conversationId);
		const answer = await wait(context, (ctx) =>
			deps.call("prompt", { conversation, tools: agentToolNames(input.agent) }, ctx),
		);
		if (answer === undefined || !answer.ok) return undefined;
		return answer.text === "" ? undefined : answer.text;
	});

	const recall: PromptSection = section(RECALL_SECTION, async (input: PromptInput, context) => {
		const conversation = String(input.conversationId);
		let state = recalls.get(conversation);
		if (state === undefined) {
			state = {
				entryId: undefined,
				text: shownText(input.shown, RECALL_SECTION),
				answered: false,
				reported: false,
				firstDone: false,
			};
			recalls.set(conversation, state);
		}
		const seen = await newestInput(deps.harness.value, input.conversationId, context);
		if (seen === undefined || !seen.person) {
			if (!state.reported) {
				state.reported = true;
				reportWarning(
					`hermes-bridge: the recall section can't see the person's message in conversation ${conversation}; ` +
						"recalling only for the first message",
					context,
				);
			}
			if (seen === undefined || state.firstDone) return state.text;
			state.firstDone = true;
		} else if (seen.id === state.entryId) {
			return state.text;
		}
		const answer = await bounded(context, (ctx) => deps.call("recall", { conversation, message: seen.text }, ctx));
		if (answer === undefined) return state.text;
		if (seen.person) state.entryId = seen.id;
		if (!answer.ok) return state.text;
		if (answer.text !== "") {
			state.text = answer.text;
		} else if (state.answered) {
			// "" from a recall answered before: unchanged or empty, so the section is left out.
			state.text = undefined;
		}
		// "" on this worker's first answer (the text is what was shown before a restart): kept, it is unchanged.
		state.answered = true;
		return state.text;
	});

	return { prompt, recall };
}

/** An input entry the section can see: whose it is (a person's message or another's) and what it said. */
type Seen = { readonly id: EntryId; readonly text: string; readonly person: boolean };

/** The newest person input in the conversation's active transcript, else its newest input of any author. */
async function newestInput(
	open: OpenHarness | undefined,
	conversationId: PromptInput["conversationId"],
	context: Context,
): Promise<Seen | undefined> {
	if (open === undefined) return undefined;
	let entries: readonly EntryRecord[];
	try {
		const conversation = await open.durable.conversation(conversationId, context);
		if (conversation === undefined) return undefined;
		entries = (await conversation.context(context)).entries;
	} catch {
		return undefined;
	}
	let other: Seen | undefined;
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index]!;
		const author = inputAuthor(entry);
		if (author === undefined) continue;
		const text = saidTextOf(entry);
		if (text === undefined) continue;
		if (author.kind === "person") return { id: entry.id, text, person: true };
		other ??= { id: entry.id, text, person: false };
	}
	return other;
}

/** What was said in input `entry`: its user message without the sender block, chat digest and mentions. */
function saidTextOf(entry: EntryRecord): string | undefined {
	const message = entry.model?.find((item) => item.role === "user");
	if (message === undefined) return undefined;
	if (typeof message.content === "string") return message.content;
	const texts: string[] = [];
	for (const part of saidParts(message.content, entry)) if (part.type === "text") texts.push(part.text);
	return texts.join("\n");
}
