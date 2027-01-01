// The review text: entries labelled by `inputAuthor` (only a person is `PERSON`), tool results and scripts cut to
// 2,000 characters keeping start and end, at most 120,000 in all with the oldest left out and said so. The state
// block is capped first, then whole newest entry blocks are picked in one budget loop.

import { inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness";
import type { EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import { OMITTED_OLDEST_NOTE, REVIEW_TEXT_LIMIT, TOOL_TEXT_LIMIT } from "./prompt.ts";

const STATE_TEXT_LIMIT = 60_000;

export function cutMiddle(text: string, limit = TOOL_TEXT_LIMIT): string {
	if (text.length <= limit) return text;
	if (limit <= 1) return text.slice(0, Math.max(0, limit));
	const keep = limit - 1;
	const start = Math.ceil(keep / 2);
	const end = keep - start;
	return `${text.slice(0, start)}…${end === 0 ? "" : text.slice(text.length - end)}`;
}

function contentText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const texts: string[] = [];
	for (const part of content as ReadonlyArray<{ readonly type?: unknown; readonly text?: unknown }>) {
		if (part === null || typeof part !== "object") continue;
		if (part.type === "text") texts.push(typeof part.text === "string" ? part.text : "");
		else texts.push(`[${String(part.type ?? "part")}]`);
	}
	return texts.join("\n");
}

export function saidTextOf(entry: EntryRecord): string {
	const message = entry.model?.find((item) => item.role === "user");
	if (message === undefined) return "";
	if (typeof message.content === "string") return message.content;
	return saidParts(message.content, entry)
		.map((part) => {
			const value = part as { readonly type?: unknown; readonly text?: unknown };
			return value.type === "text" && typeof value.text === "string" ? value.text : "";
		})
		.filter((text) => text !== "")
		.join("\n");
}

function authorLabel(entry: EntryRecord): string | undefined {
	const author = inputAuthor(entry);
	if (author === undefined) return undefined;
	if (author.kind === "person") return "PERSON";
	const name = author.name.trim();
	return name === "" ? author.kind.toUpperCase() : `${author.kind.toUpperCase()} (${name})`;
}

function assistantLine(message: { readonly content?: unknown }): string {
	if (!Array.isArray(message.content)) return "";
	const blocks: string[] = [];
	for (const raw of message.content as ReadonlyArray<{
		readonly type?: unknown;
		readonly text?: unknown;
		readonly name?: unknown;
		readonly arguments?: unknown;
	}>) {
		if (raw === null || typeof raw !== "object") continue;
		if (raw.type === "text" && typeof raw.text === "string" && raw.text.trim() !== "") blocks.push(raw.text);
		else if (raw.type === "toolCall")
			blocks.push(`[tool ${String(raw.name ?? "?")} ${cutMiddle(JSON.stringify(raw.arguments ?? {}))}]`);
	}
	return blocks.join(" ");
}

export function entryBlock(entry: EntryRecord): string {
	const label = authorLabel(entry);
	if (label !== undefined) {
		const text = saidTextOf(entry);
		return text.trim() === "" ? `${label}:` : `${label}: ${text}`;
	}
	const lines: string[] = [];
	for (const message of entry.model ?? []) {
		if (message.role === "assistant") {
			const line = assistantLine(message);
			if (line !== "") lines.push(`ASSISTANT: ${line}`);
		} else if (message.role === "toolResult") {
			const name =
				typeof (message as { readonly toolName?: unknown }).toolName === "string"
					? ((message as { readonly toolName?: unknown }).toolName as string)
					: "?";
			lines.push(`TOOL ${name}: ${cutMiddle(contentText(message.content))}`);
		} else if (message.role === "user") {
			lines.push(`USER (unattributed): ${contentText(message.content)}`);
		}
	}
	return lines.join("\n");
}

export function buildReviewMessage(input: {
	readonly entries: readonly EntryRecord[];
	readonly focus: string | null;
	readonly stateText: string;
}): string {
	const blocks = input.entries.map(entryBlock).filter((block) => block !== "");
	const focusText = cutMiddle((input.focus ?? "").trim(), 2_000);
	const focusPart = focusText === "" ? "" : `The person asked for this review, with this focus: ${focusText}`;
	const trimmedState = input.stateText.trim();
	let statePart =
		trimmedState === ""
			? ""
			: `Current state of the profile (chosen skills, memory entries, and changes from this conversation):\n${trimmedState}`;
	if (statePart.length > STATE_TEXT_LIMIT) statePart = cutMiddle(statePart, STATE_TEXT_LIMIT);
	const head = "Conversation entries to review (oldest first):";
	const base =
		head.length + (focusPart === "" ? 0 : focusPart.length + 2) + (statePart === "" ? 0 : statePart.length + 2);
	const allBlocks = blocks.reduce((sum, block) => sum + block.length, 0) + Math.max(0, blocks.length - 1) * 2 + 1;
	const reserve = base + allBlocks > REVIEW_TEXT_LIMIT ? OMITTED_OLDEST_NOTE.length + 2 : 0;
	let available = REVIEW_TEXT_LIMIT - base - reserve - 1;
	const selected: string[] = [];
	for (let index = blocks.length - 1; index >= 0; index--) {
		const block = blocks[index]!;
		const cost = block.length + (selected.length === 0 ? 0 : 2);
		if (cost > available) break;
		selected.push(block);
		available -= cost;
	}
	selected.reverse();
	const parts: string[] = [];
	if (selected.length < blocks.length) parts.push(OMITTED_OLDEST_NOTE);
	if (focusPart !== "") parts.push(focusPart);
	parts.push(selected.length === 0 ? head : `${head}\n${selected.join("\n\n")}`);
	if (statePart !== "") parts.push(statePart);
	return parts.join("\n\n");
}
