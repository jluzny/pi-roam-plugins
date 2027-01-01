// A memory provider shaped like Mnemosyne's tools, put in front of the in-memory backend: entries with ids, a `scope`
// field, `get`, and the exact-text deduplication that answers an id that already exists.

import type { Connection, Failure, Json, Learning } from "../plugin/interface.ts";
import { failure } from "../plugin/interface.ts";
import { type MemoryBackend, memoryBackend } from "./memory-backend.ts";

/** What a current companion answers about Hermes's learning, with invented prompts. */
export const LEARNING: Learning = {
	prompts: { memory: "PROMPT for memory.", skill: "PROMPT for skills.", combined: "PROMPT for both." },
	memoryEvery: 10,
	skillEvery: 15,
	reviews: true,
	skillApproval: false,
	memoryGuidance: "# Memo Memory\nUse memo_recall before asking again.",
	skillGuidance: "Record a workflow with skill_manage.",
};

export type Entry = { content: string; scope: string; created_at: string; timestamp: string };

export type ProviderStandIn = MemoryBackend & {
	readonly inner: MemoryBackend;
	readonly entries: Map<string, Entry>;
	/** Every provider tool call, in order. */
	readonly calls: Array<{ name: string; args: { [key: string]: Json } }>;
	/** An entry that is there already, made by someone else, `agoMs` before now. */
	seed(content: string, agoMs?: number, scope?: string): string;
	/** The names of the calls that change something. */
	writes(): string[];
};

const object = (properties: string[], required: string[]): Json => ({
	type: "object",
	properties: Object.fromEntries(properties.map((name) => [name, { type: "string" }])),
	required,
});

const sqlTime = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
const naiveTime = (ms: number) => new Date(ms).toISOString().replace("Z", "");

export function providerStandIn(
	options: {
		/** `remember` declares a `scope` field (default true). */
		readonly scope?: boolean;
		/** The provider has `get` (default true): without it an entry can't be proved new. */
		readonly get?: boolean;
		/** The profile has no memory file, so a review saves to the provider (default false). */
		readonly noFiles?: boolean;
		/** Further tool names the provider offers. */
		readonly more?: readonly string[];
		/** What the companion answers about learning; without it the companion is one that can't. */
		readonly learning?: Partial<Learning>;
		/** The companion is current, but asking it about learning fails like this. */
		readonly learningFails?: Failure;
	} = {},
): ProviderStandIn {
	const inner = memoryBackend();
	const entries = new Map<string, Entry>();
	const calls: ProviderStandIn["calls"] = [];
	let next = 0;
	const add = (content: string, scope: string, ms: number): string => {
		next++;
		const id = `id${String(next).padStart(4, "0")}`;
		entries.set(id, { content, scope, created_at: sqlTime(ms), timestamp: naiveTime(ms) });
		return id;
	};
	const tools = [
		{
			name: "memo_remember",
			description: "Store a memory.",
			parameters: object(
				[
					"content",
					"importance",
					"source",
					"valid_until",
					"metadata",
					...(options.scope === false ? [] : ["scope"]),
				],
				["content"],
			),
		},
		{ name: "memo_recall", description: "Search memory.", parameters: object(["query", "limit"], ["query"]) },
		{ name: "memo_update", description: "Change one.", parameters: object(["memory_id", "content"], ["memory_id"]) },
		{ name: "memo_forget", description: "Delete one.", parameters: object(["memory_id"], ["memory_id"]) },
		...(options.get === false
			? []
			: [{ name: "memo_get", description: "Read one.", parameters: object(["memory_id"], ["memory_id"]) }]),
		...[
			"memo_batch",
			"memo_shared_remember",
			"memo_shared_recall",
			"memo_stats",
			"memo_triple_query",
			"memo_recall_canonical",
			"memo_import",
			...(options.more ?? []),
		].map((name) => ({ name, description: "Other.", parameters: object(["content", "query"], []) })),
	];
	const call = (name: string, args: { [key: string]: Json }): Json => {
		if (name === "memo_remember") {
			const content = String(args.content);
			const scope = typeof args.scope === "string" ? args.scope : "session";
			const found = [...entries].find(([, entry]) => entry.content === content);
			if (found !== undefined) {
				// As Mnemosyne: the entry stays and is refreshed, and its id is answered as "stored".
				found[1].timestamp = naiveTime(Date.now());
				found[1].scope = scope;
				return { status: "stored", memory_id: found[0] };
			}
			return { status: "stored", memory_id: add(content, scope, Date.now()) };
		}
		const id = String(args.memory_id ?? "");
		if (name === "memo_get") {
			const entry = entries.get(id);
			return entry === undefined
				? { status: "not_found", memory_id: id }
				: { status: "ok", memory: { id, ...entry } };
		}
		if (name === "memo_forget") return { status: entries.delete(id) ? "deleted" : "not_found", memory_id: id };
		if (name === "memo_recall") {
			const words = String(args.query).toLowerCase().split(/\W+/).filter(Boolean);
			const results = [...entries]
				.filter(([, entry]) => words.some((word) => entry.content.toLowerCase().split(/\W+/).includes(word)))
				.map(([found, entry]) => ({ id: found, content: entry.content }));
			return { query: String(args.query), count: results.length, results };
		}
		return { status: "ok" };
	};
	return {
		name: "memory",
		profile: (name) => inner.profile(name),
		inner,
		entries,
		calls,
		seed: (content, agoMs = 60_000, scope = "global") => add(content, scope, Date.now() - agoMs),
		writes: () =>
			calls.map((each) => each.name).filter((name) => !/_(get|stats|query|recall|recall_canonical)$/.test(name)),
		async open(at) {
			const opened = await inner.open(at);
			if (!opened.ok) return opened;
			const connection: Connection = {
				close: () => opened.connection.close(),
				skills: opened.connection.skills,
				sessions: opened.connection.sessions,
				...(options.learning === undefined
					? {}
					: { learning: async () => ({ ok: true, learning: { ...LEARNING, ...options.learning } }) }),
				...(options.learningFails === undefined ? {} : { learning: async () => options.learningFails! }),
				memory: {
					read: () => opened.connection.memory.read(),
					change: (target, changes, origin) => opened.connection.memory.change(target, changes, origin),
					recall: (query) => opened.connection.memory.recall(query),
					tools: async () => ({ ok: true, tools: tools.map((tool) => ({ ...tool })) }),
					call: async (name, args) => {
						if (!tools.some((tool) => tool.name === name)) return failure("not-found", "no such tool");
						const record = args as { [key: string]: Json };
						calls.push({ name, args: record });
						return { ok: true, value: call(name, record) };
					},
				},
			};
			const info = options.noFiles
				? { ...opened.info, abilities: { ...opened.info.abilities, files: [] } }
				: opened.info;
			return { ok: true, connection, info };
		},
	};
}
