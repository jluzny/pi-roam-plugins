// The in-memory backend for tests: all 15 operations of `interface.ts` over per-profile
// state held in this process. It implements `maintain`, `record` and `forget` too (which the Hermes backend answers
// `unsupported`). Nothing here does I/O; every profile is independent, so a test can put a skill of one name into
// two profiles and see them apart. `open` reads the profile name from `config.profile` ("" -> "default").
//
// State outlives connections: two `open` calls for the same profile share its memory, skills, provider facts and
// sessions, which is what the core's repeat-key and undo tests need after a simulated restart.

import type {
	Backend,
	Connection,
	Hit,
	Info,
	Json,
	MemoryChange,
	Origin,
	Result,
	Skill,
	SkillChange,
	Target,
} from "../plugin/interface.ts";
import { failure } from "../plugin/interface.ts";

const DELIM = "\n§\n";
const ALLOWED_SUBDIRS = new Set(["references", "templates", "scripts", "assets"]);
const NAME_RE = /^[a-z0-9][a-z0-9._-]*$/;
const DEFAULT_PROVIDER = "memory";

/** Hermes's default limits (docs/design.md §3, "Defaults, from Hermes"). */
export const DEFAULT_LIMITS = { memory: 2200, user: 1375 } as const;
/** Ageing thresholds of `skills.maintain`, in days (Hermes's defaults). */
export const STALE_AFTER_DAYS = 14;
export const ARCHIVE_AFTER_DAYS = 30;
export const MAINTAIN_EVERY_DAYS = 7;

/** The in-memory state of one skill; `state` also holds `"disabled"` for tests (see `disableSkill`). */
export type SkillRecord = {
	name: string;
	category?: string;
	content: string;
	files: Map<string, string>;
	state: "active" | "stale" | "archived" | "disabled";
	pinned: boolean;
	locked: boolean;
	managed: boolean;
	uses: number;
	lastUsed?: string;
	createdAt: string;
	folder: string;
};

/** A recorded session turn (`sessions.record`). */
export type Turn = {
	id: string;
	conversation: string;
	at: string;
	messages: Array<{ id: string; role: "user" | "assistant"; text: string }>;
};

/** One profile's state; `log` names every operation that touched it, for "no call was made" checks. */
export type MemoryProfile = {
	memory: { memory: string[]; user: string[] };
	skills: Map<string, SkillRecord>;
	facts: string[];
	sharedFacts: string[];
	turns: Map<string, Turn>;
	log: string[];
};

/** The in-memory backend, with test access to each profile's state. */
export type MemoryBackend = Backend & {
	/** Profile `name`'s state, made fresh when absent. */
	profile(name: string): MemoryProfile;
};

type ProviderTool = { name: string; description: string; parameters: Json };

const MEMORY_PROPERTY: Json = {
	type: "object",
	properties: { text: { type: "string" } },
	required: ["text"],
};

/** The provider tools the in-memory backend offers (`<provider>` = `memory`), including one default-excluded distractor. */
const PROVIDER_TOOLS: ProviderTool[] = [
	{
		name: "memory_remember",
		description: "Save one fact in this profile's memory provider.",
		parameters: MEMORY_PROPERTY,
	},
	{
		name: "memory_recall",
		description: "Search this profile's memory provider facts.",
		parameters: {
			type: "object",
			properties: { query: { type: "string" } },
			required: ["query"],
		},
	},
	{
		name: "memory_update",
		description: "Replace the one stored fact containing the old text.",
		parameters: {
			type: "object",
			properties: { old: { type: "string" }, text: { type: "string" } },
			required: ["old", "text"],
		},
	},
	{
		name: "memory_forget",
		description: "Remove the one stored fact containing the old text.",
		parameters: {
			type: "object",
			properties: { old: { type: "string" } },
			required: ["old"],
		},
	},
	{
		name: "memory_shared_remember",
		description: "Save a fact in the provider's shared area (not one of the four defaults).",
		parameters: MEMORY_PROPERTY,
	},
];

function cpLen(s: string): number {
	return [...s].length;
}

function nowIso(): string {
	return new Date().toISOString();
}

function normalizeProfile(value: string | undefined): string {
	return value === undefined || value === "" ? "default" : value;
}

function profileFromConfig(config: Json): string {
	if (config !== null && typeof config === "object" && !Array.isArray(config)) {
		const profile = (config as { [key: string]: Json }).profile;
		if (typeof profile === "string") return normalizeProfile(profile);
	}
	return "default";
}

function emptyProfile(): MemoryProfile {
	return {
		memory: { memory: [], user: [] },
		skills: new Map(),
		facts: [],
		sharedFacts: [],
		turns: new Map(),
		log: [],
	};
}

function validPart(s: unknown): s is string {
	return typeof s === "string" && s.length > 0 && s.length <= 64 && NAME_RE.test(s);
}

function splitSkillName(name: unknown): string[] | null {
	if (typeof name !== "string" || !name) return null;
	const parts = name.split("/");
	if (parts.length > 2) return null;
	for (const part of parts) if (!validPart(part)) return null;
	return parts;
}

/** Validates a supporting-file path (`references/a.md`); `allowSkillMd` lets `patch`/`read` name `SKILL.md`. */
function skillFilePath(file: unknown, allowSkillMd: boolean): string[] | null {
	if (typeof file !== "string" || !file || file.includes("\\") || file.includes("\0")) return null;
	if (file.startsWith("/")) return null;
	const parts = file.split("/");
	for (const part of parts) if (!part || part === "." || part === "..") return null;
	if (parts.length === 1) return allowSkillMd && parts[0] === "SKILL.md" ? parts : null;
	if (!ALLOWED_SUBDIRS.has(parts[0])) return null;
	return parts;
}

function frontmatterFields(content: string): { name?: string; description?: string } {
	const lines = content.split(/\r?\n/);
	if (lines[0]?.trim() !== "---") return {};
	const fields: { name?: string; description?: string } = {};
	for (let i = 1; i < lines.length; i++) {
		const line = lines[i].trim();
		if (line === "---") break;
		const colon = line.indexOf(":");
		if (colon <= 0) continue;
		const key = line.slice(0, colon).trim();
		const value = line
			.slice(colon + 1)
			.trim()
			.replace(/^["']|["']$/g, "");
		if (!value) continue;
		if (key === "name" && fields.name === undefined) fields.name = value;
		if (key === "description" && fields.description === undefined) fields.description = value;
	}
	return fields;
}

/** Where an entry containing `old` sits; mirrors the shared scenarios' rules (exact entry beats substring). */
function locate(entries: string[], old: string): { index: number } | { reason: "outdated" | "ambiguous" } {
	const exact: number[] = [];
	for (let i = 0; i < entries.length; i++) if (entries[i] === old) exact.push(i);
	const matches = exact.length > 0 ? exact : entries.map((e, i) => (e.includes(old) ? i : -1)).filter((i) => i >= 0);
	if (matches.length === 0) return { reason: "outdated" };
	const distinct = new Set(matches.map((i) => entries[i]));
	if (distinct.size > 1) return { reason: "ambiguous" };
	return { index: matches[0]! };
}

function skillView(record: SkillRecord): Skill {
	const fields = frontmatterFields(record.content);
	const view: Skill = {
		name: record.name,
		description: fields.description ?? "",
		state: record.state,
		pinned: record.pinned,
		locked: record.locked,
		managed: record.managed,
		uses: record.uses,
	};
	if (record.category !== undefined) view.category = record.category;
	if (record.lastUsed !== undefined) view.lastUsed = record.lastUsed;
	return view;
}

function folderOf(profile: string, category: string | undefined, name: string): string {
	return `/memory/${profile}/skills/${category !== undefined ? `${category}/` : ""}${name}`;
}

function truncate(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function stringArg(args: Json, key: string): string | undefined {
	if (args === null || typeof args !== "object" || Array.isArray(args)) return undefined;
	const value = (args as { [key: string]: Json })[key];
	return typeof value === "string" ? value : undefined;
}

function tokensOf(query: string): string[] {
	const all = query
		.toLowerCase()
		.split(/[^\p{L}\p{N}_-]+/u)
		.filter((token) => token.length >= 2);
	return all.length > 0 ? all : [query.trim().toLowerCase()].filter((token) => token.length > 0);
}

class MemoryConnection implements Connection {
	readonly name = "memory";
	private readonly profileName: string;
	private readonly profile: MemoryProfile;
	private readonly limits: { memory: number; user: number };
	private closed = false;

	constructor(profileName: string, profile: MemoryProfile, limits: { memory: number; user: number }) {
		this.profileName = profileName;
		this.profile = profile;
		this.limits = limits;
		this.profile.log.push("open");
	}

	private closedFailure(): Result<never> | undefined {
		return this.closed ? failure("refused", "connection is closed") : undefined;
	}

	private findSkill(name: string): { record?: SkillRecord; failure?: Result<never> } {
		const parts = splitSkillName(name);
		if (!parts) return { failure: failure("invalid", `invalid skill name: ${name}`) };
		if (parts.length === 1) {
			const record = this.profile.skills.get(parts[0]!);
			return record === undefined ? { failure: failure("not-found", `skill '${name}' not found`) } : { record };
		}
		for (const record of this.profile.skills.values()) {
			if (record.name === parts[1] && record.category === parts[0]) return { record };
		}
		return { failure: failure("not-found", `skill '${name}' not found`) };
	}

	private findUsable(name: string): { record: SkillRecord } | { failure: Result<never> } {
		const found = this.findSkill(name);
		if (found.failure) return { failure: found.failure };
		const record = found.record!;
		if (record.state === "archived") return { failure: failure("not-found", `skill '${name}' not found`) };
		if (record.state === "disabled") return { failure: failure("refused", `skill '${name}' is disabled`) };
		return { record };
	}

	// ---- memory -----------------------------------------------------------------------

	private async memoryRead(): Promise<
		Result<{ targets: Array<{ target: Target; entries: string[]; used: number; limit: number }> }>
	> {
		this.profile.log.push("memory.read");
		const closed = this.closedFailure();
		if (closed) return closed;
		const targets = (["memory", "user"] as Target[]).map((target) => {
			const entries = this.profile.memory[target];
			return {
				target,
				entries: [...entries],
				used: cpLen(entries.join(DELIM)),
				limit: this.limits[target],
			};
		});
		return { ok: true, targets };
	}

	private async memoryChange(
		target: Target,
		changes: MemoryChange[],
		_origin: Origin,
	): Promise<Result<{ used: number }>> {
		this.profile.log.push("memory.change");
		const closed = this.closedFailure();
		if (closed) return closed;
		if (target !== "memory" && target !== "user") return failure("invalid", "target must be memory or user");
		if (!Array.isArray(changes) || changes.length === 0)
			return failure("invalid", "changes must be a non-empty array");
		const entries = this.profile.memory[target];
		const working = [...entries];
		for (let i = 0; i < changes.length; i++) {
			const change = changes[i] as Partial<MemoryChange> | undefined;
			if (!change || typeof change !== "object") return failure("invalid", `change ${i + 1} is not an object`);
			if (change.do === "add") {
				if (typeof change.text !== "string") return failure("invalid", `change ${i + 1}: add needs text`);
				const text = change.text.trim();
				if (!text) return failure("invalid", `change ${i + 1}: text cannot be empty`);
				if (!working.includes(text)) working.push(text);
			} else if (change.do === "patch") {
				if (typeof change.old !== "string" || typeof change.text !== "string" || !change.old.trim()) {
					return failure("invalid", `change ${i + 1}: patch needs non-empty old and text`);
				}
				if (!change.text.trim()) return failure("invalid", `change ${i + 1}: patch text cannot be empty`);
				const found = locate(working, change.old);
				if ("reason" in found) {
					return failure(
						found.reason,
						found.reason === "ambiguous"
							? `old text matches more than one entry: '${change.old}'`
							: `old text not found: '${change.old}'`,
					);
				}
				const entry = working[found.index]!;
				let count = 0;
				for (let pos = 0; pos <= entry.length - change.old.length; pos++) {
					if (entry.startsWith(change.old, pos)) count++;
				}
				if (count > 1) return failure("ambiguous", `old text occurs ${count} times in the matched entry`);
				const at = entry.indexOf(change.old);
				const patched = entry.slice(0, at) + change.text + entry.slice(at + change.old.length);
				if (patched === entry) return failure("invalid", "patch changes nothing");
				working[found.index] = patched;
			} else if (change.do === "remove") {
				if (typeof change.old !== "string" || !change.old.trim()) {
					return failure("invalid", `change ${i + 1}: remove needs non-empty old`);
				}
				const found = locate(working, change.old.trim());
				if ("reason" in found) {
					return failure(
						found.reason,
						found.reason === "ambiguous"
							? `old text matches more than one entry: '${change.old}'`
							: `old text not found: '${change.old}'`,
					);
				}
				working.splice(found.index, 1);
			} else {
				return failure("invalid", `change ${i + 1}: unknown change '${String((change as { do?: unknown }).do)}'`);
			}
		}
		const used = cpLen(working.join(DELIM));
		const limit = this.limits[target];
		if (used > limit) return failure("over-limit", `result is ${used} chars, limit ${limit}`);
		this.profile.memory[target] = working;
		return { ok: true, used };
	}

	private async memoryRecall(query: string): Promise<Result<{ text: string }>> {
		this.profile.log.push("memory.recall");
		const closed = this.closedFailure();
		if (closed) return closed;
		if (typeof query !== "string") return failure("invalid", "query must be a string");
		const tokens = tokensOf(query);
		const matches = (text: string): boolean => {
			const low = text.toLowerCase();
			return tokens.some((token) => low.includes(token));
		};
		const found: string[] = [];
		for (const text of [...this.profile.memory.memory, ...this.profile.memory.user, ...this.profile.facts]) {
			if (matches(text) && !found.includes(text)) found.push(text);
		}
		return { ok: true, text: found.join("\n") };
	}

	private async memoryTools(): Promise<
		Result<{ tools: Array<{ name: string; description: string; parameters: Json }> }>
	> {
		this.profile.log.push("memory.tools");
		const closed = this.closedFailure();
		if (closed) return closed;
		return { ok: true, tools: PROVIDER_TOOLS.map((tool) => ({ ...tool })) };
	}

	private async memoryCall(name: string, args: Json, _origin: Origin): Promise<Result<{ value: Json }>> {
		this.profile.log.push(`memory.call:${name}`);
		const closed = this.closedFailure();
		if (closed) return closed;
		if (typeof name !== "string") return failure("invalid", "name must be a string");
		const tool = PROVIDER_TOOLS.find((entry) => entry.name === name);
		if (!tool) return failure("not-found", `provider tool '${name}' not found`);
		if (
			!name.endsWith("_remember") &&
			!name.endsWith("_recall") &&
			!name.endsWith("_update") &&
			!name.endsWith("_forget")
		) {
			return failure("refused", `provider tool '${name}' has no in-memory behaviour`);
		}
		const text = stringArg(args, "text");
		const old = stringArg(args, "old");
		const query = stringArg(args, "query");
		const facts = name === "memory_shared_remember" ? this.profile.sharedFacts : this.profile.facts;
		if (name.endsWith("_remember")) {
			if (typeof text !== "string" || !text.trim()) return failure("invalid", `${name} needs text`);
			const cleaned = text.trim();
			if (!facts.includes(cleaned)) facts.push(cleaned);
			return { ok: true, value: name === "memory_shared_remember" ? { shared: cleaned } : { remembered: cleaned } };
		}
		if (name.endsWith("_recall")) {
			if (typeof query !== "string") return failure("invalid", `${name} needs query`);
			const tokens = tokensOf(query);
			const hits = facts.filter((fact) => tokens.some((token) => fact.toLowerCase().includes(token)));
			return { ok: true, value: { facts: hits } };
		}
		if (name.endsWith("_update")) {
			if (typeof old !== "string" || typeof text !== "string" || !old.trim() || !text.trim()) {
				return failure("invalid", `${name} needs old and text`);
			}
			const found = locate(facts, old);
			if ("reason" in found) return failure(found.reason, `old fact not found: '${old}'`);
			facts[found.index] = text.trim();
			return { ok: true, value: { updated: text.trim() } };
		}
		if (typeof old !== "string" || !old.trim()) return failure("invalid", `${name} needs old`);
		const found = locate(facts, old);
		if ("reason" in found) return failure(found.reason, `old fact not found: '${old}'`);
		facts.splice(found.index, 1);
		return { ok: true, value: { forgotten: old } };
	}

	// ---- skills -----------------------------------------------------------------------

	private async skillsList(options: { archived: boolean }): Promise<Result<{ skills: Skill[] }>> {
		this.profile.log.push("skills.list");
		const closed = this.closedFailure();
		if (closed) return closed;
		const wantArchived = options?.archived === true;
		const skills: Skill[] = [];
		for (const record of this.profile.skills.values()) {
			if (wantArchived) {
				if (record.state === "archived") skills.push(skillView(record));
			} else if (record.state !== "archived") {
				skills.push(skillView(record));
			}
		}
		skills.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		return { ok: true, skills };
	}

	private touch(record: SkillRecord, now = nowIso()): void {
		record.uses += 1;
		record.lastUsed = now;
	}

	private async skillsRead(
		name: string,
		file?: string,
	): Promise<Result<{ content: string; files: string[]; folder?: string }>> {
		this.profile.log.push("skills.read");
		const closed = this.closedFailure();
		if (closed) return closed;
		const found = this.findUsable(name);
		if ("failure" in found) return found.failure;
		const record = found.record;
		const files = ["SKILL.md", ...record.files.keys()].sort();
		this.touch(record);
		if (file !== undefined && file !== null) {
			const parts = skillFilePath(file, true);
			if (!parts) return failure("invalid", `invalid file path: ${String(file)}`);
			if (parts.length === 1) return { ok: true, content: record.content, files, folder: record.folder };
			const content = record.files.get(parts.join("/"));
			if (content === undefined) return failure("not-found", `file '${file}' not found`);
			return { ok: true, content, files, folder: record.folder };
		}
		return { ok: true, content: record.content, files, folder: record.folder };
	}

	private async skillsChange(changes: SkillChange[], origin: Origin): Promise<Result> {
		this.profile.log.push("skills.change");
		const closed = this.closedFailure();
		if (closed) return closed;
		if (!Array.isArray(changes) || changes.length === 0) {
			return failure("invalid", "changes must be a non-empty array");
		}
		const working = new Map<string, SkillRecord>();
		const load = (record: SkillRecord): SkillRecord => {
			let copy = working.get(record.name);
			if (!copy) {
				copy = { ...record, files: new Map(record.files) };
				working.set(record.name, copy);
			}
			return copy;
		};
		const createdNames = new Set<string>();
		const touched = new Set<string>();
		const now = nowIso();

		const resolveForWrite = (name: unknown): { record: SkillRecord } | { failure: Result<never> } => {
			if (typeof name !== "string") return { failure: failure("invalid", `invalid skill name: ${String(name)}`) };
			if (createdNames.has(name)) {
				const record = working.get(name)!;
				return { record };
			}
			const found = this.findSkill(name);
			if (found.failure) return { failure: found.failure as Result<never> };
			const record = found.record!;
			if (record.state === "archived") return { failure: failure("not-found", `skill '${name}' not found`) };
			if (record.state === "disabled") return { failure: failure("refused", `skill '${name}' is disabled`) };
			const copy = load(record);
			if (copy.locked) return { failure: failure("locked", `skill '${name}' is locked`) };
			touched.add(copy.name);
			return { record: copy };
		};

		for (let i = 0; i < changes.length; i++) {
			const change = changes[i] as Partial<SkillChange> | undefined;
			if (!change || typeof change !== "object") return failure("invalid", `change ${i + 1} is not an object`);
			if (change.do === "create") {
				const parts = splitSkillName(change.name);
				if (!parts || parts.length !== 1) {
					return failure("invalid", `invalid skill name: ${String(change.name)}`);
				}
				const name = parts[0]!;
				let category: string | undefined;
				if (change.category !== undefined && change.category !== null && change.category !== "") {
					if (!validPart(change.category)) {
						return failure("invalid", `invalid category: ${String(change.category)}`);
					}
					category = change.category;
				}
				if (typeof change.content !== "string" || !change.content.trim()) {
					return failure("invalid", `change ${i + 1}: create needs non-empty content`);
				}
				if (createdNames.has(name) || this.profile.skills.has(name)) {
					return failure("exists", `skill '${name}' already exists`);
				}
				createdNames.add(name);
				const record: SkillRecord = {
					name,
					content: change.content,
					files: new Map(),
					state: "active",
					pinned: false,
					locked: false,
					managed: true,
					uses: 0,
					createdAt: now,
					folder: folderOf(this.profileName, category, name),
				};
				if (category !== undefined) record.category = category;
				working.set(name, record);
			} else if (change.do === "patch") {
				const resolved = resolveForWrite(change.name);
				if ("failure" in resolved) return resolved.failure;
				const record = resolved.record;
				const parts =
					change.file === undefined || change.file === null ? ["SKILL.md"] : skillFilePath(change.file, true);
				if (!parts) return failure("invalid", `invalid file path: ${String(change.file)}`);
				if (typeof change.old !== "string" || !change.old.trim() || typeof change.text !== "string") {
					return failure("invalid", `change ${i + 1}: patch needs non-empty old and text`);
				}
				if (change.old === change.text) return failure("invalid", `change ${i + 1}: patch changes nothing`);
				const isSkillMd = parts.length === 1;
				const key = parts.join("/");
				const content = isSkillMd ? record.content : record.files.get(key);
				if (content === undefined) {
					return failure("not-found", `file not found for patch: ${String(change.file ?? "SKILL.md")}`);
				}
				const pieces = content.split(change.old);
				const count = pieces.length - 1;
				if (count === 0) return failure("outdated", `old text not found: '${change.old}'`);
				if (count > 1) return failure("ambiguous", `old text matches ${count} times`);
				const patched = pieces[0]! + change.text + pieces[1]!;
				if (patched === content) return failure("invalid", "patch changes nothing");
				if (isSkillMd) record.content = patched;
				else record.files.set(key, patched);
			} else if (change.do === "write-file") {
				const resolved = resolveForWrite(change.name);
				if ("failure" in resolved) return resolved.failure;
				const parts = skillFilePath(change.file, false);
				if (!parts) return failure("invalid", `invalid file path: ${String(change.file)}`);
				if (typeof change.content !== "string") {
					return failure("invalid", `change ${i + 1}: write-file needs content`);
				}
				resolved.record.files.set(parts.join("/"), change.content);
			} else if (change.do === "remove-file") {
				const resolved = resolveForWrite(change.name);
				if ("failure" in resolved) return resolved.failure;
				const parts = skillFilePath(change.file, false);
				if (!parts) return failure("invalid", `invalid file path: ${String(change.file)}`);
				const key = parts.join("/");
				if (!resolved.record.files.has(key)) {
					return failure("not-found", `file not found: ${String(change.file)}`);
				}
				resolved.record.files.delete(key);
			} else {
				return failure("invalid", `change ${i + 1}: unknown change '${String((change as { do?: unknown }).do)}'`);
			}
		}
		void origin;
		for (const [name, record] of working) {
			if (!createdNames.has(name)) {
				if (touched.has(name)) this.touch(record, now);
				this.profile.skills.set(name, record);
			} else {
				this.profile.skills.set(name, record);
			}
		}
		return { ok: true };
	}

	private async skillsMark(name: string, mark: string): Promise<Result> {
		this.profile.log.push(`skills.mark:${mark}`);
		const closed = this.closedFailure();
		if (closed) return closed;
		const found = this.findSkill(name);
		if (found.failure) return found.failure;
		const record = found.record!;
		switch (mark) {
			case "pin":
				record.pinned = true;
				break;
			case "unpin":
				record.pinned = false;
				break;
			case "lock":
				record.locked = true;
				break;
			case "unlock":
				record.locked = false;
				break;
			case "adopt":
				record.managed = true;
				break;
			case "archive":
				record.state = "archived";
				break;
			case "restore":
				record.state = "active";
				break;
			default:
				return failure("invalid", `unknown mark: ${String(mark)}`);
		}
		return { ok: true };
	}

	private async skillsMaintain(
		now: string,
	): Promise<Result<{ stale: string[]; archived: string[]; reactivated: string[] }>> {
		this.profile.log.push("skills.maintain");
		const closed = this.closedFailure();
		if (closed) return closed;
		const at = Date.parse(now);
		if (!Number.isFinite(at)) return failure("invalid", `now is not a date: ${String(now)}`);
		const stale: string[] = [];
		const archived: string[] = [];
		const reactivated: string[] = [];
		const day = 24 * 60 * 60 * 1000;
		for (const record of this.profile.skills.values()) {
			if (!record.managed || record.pinned || record.locked || record.state === "disabled") continue;
			const base = Date.parse(record.lastUsed ?? record.createdAt);
			const age = Number.isFinite(base) ? (at - base) / day : 0;
			if (record.state === "active") {
				if (age >= ARCHIVE_AFTER_DAYS) {
					record.state = "archived";
					archived.push(record.name);
				} else if (age >= STALE_AFTER_DAYS) {
					record.state = "stale";
					stale.push(record.name);
				}
			} else if (record.state === "stale") {
				if (age < STALE_AFTER_DAYS) {
					record.state = "active";
					reactivated.push(record.name);
				} else if (age >= ARCHIVE_AFTER_DAYS) {
					record.state = "archived";
					archived.push(record.name);
				}
			} else if (record.state === "archived" && age < STALE_AFTER_DAYS) {
				record.state = "active";
				reactivated.push(record.name);
			}
		}
		stale.sort();
		archived.sort();
		reactivated.sort();
		return { ok: true, stale, archived, reactivated };
	}

	// ---- sessions ---------------------------------------------------------------------

	private async sessionsSearch(
		ask: { query: string } | { session: string; around: string },
	): Promise<Result<{ hits: Hit[] }>> {
		this.profile.log.push("sessions.search");
		const closed = this.closedFailure();
		if (closed) return closed;
		const turns = [...this.profile.turns.values()];
		const hitOf = (turn: Turn, snippet: string): Hit => ({
			session: turn.conversation,
			at: turn.at,
			snippet,
			messages: turn.messages.map((message) => ({ ...message })),
		});
		if ("query" in ask) {
			if (typeof ask.query !== "string") return failure("invalid", "query must be a string");
			const tokens = tokensOf(ask.query);
			const hits: Hit[] = [];
			for (const turn of turns) {
				const matched = turn.messages.find((message) =>
					tokens.some((token) => message.text.toLowerCase().includes(token)),
				);
				if (matched) hits.push(hitOf(turn, truncate(matched.text, 200)));
			}
			hits.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
			return { ok: true, hits };
		}
		if (typeof ask.session !== "string" || typeof ask.around !== "string") {
			return failure("invalid", "search needs query, or session and around");
		}
		const hits: Hit[] = [];
		for (const turn of turns) {
			if (turn.conversation !== ask.session && turn.id !== ask.session) continue;
			const at = turn.messages.findIndex((message) => message.id === ask.around);
			if (at < 0) continue;
			hits.push(hitOf(turn, truncate(turn.messages[at]!.text, 200)));
		}
		return { ok: true, hits };
	}

	private async sessionsRecord(turn: {
		conversation: string;
		id: string;
		at: string;
		messages: Array<{ role: "user" | "assistant"; text: string }>;
	}): Promise<Result> {
		this.profile.log.push("sessions.record");
		const closed = this.closedFailure();
		if (closed) return closed;
		if (
			!turn ||
			typeof turn.id !== "string" ||
			!turn.id ||
			typeof turn.conversation !== "string" ||
			typeof turn.at !== "string" ||
			!Array.isArray(turn.messages)
		) {
			return failure("invalid", "record needs conversation, id, at and messages");
		}
		// Entry ids are a conversation's own.
		const key = `${turn.conversation}\n${turn.id}`;
		if (this.profile.turns.has(key)) return { ok: true };
		const messages = turn.messages.map((message, i) => {
			const role: "user" | "assistant" = message?.role === "assistant" ? "assistant" : "user";
			return { id: `${turn.id}:${i + 1}`, role, text: typeof message?.text === "string" ? message.text : "" };
		});
		this.profile.turns.set(key, {
			id: turn.id,
			conversation: turn.conversation,
			at: turn.at,
			messages,
		});
		return { ok: true };
	}

	private async sessionsForget(conversation: string): Promise<Result> {
		this.profile.log.push("sessions.forget");
		const closed = this.closedFailure();
		if (closed) return closed;
		if (typeof conversation !== "string" || !conversation) {
			return failure("invalid", "forget needs a conversation");
		}
		for (const [id, turn] of this.profile.turns) {
			if (turn.conversation === conversation) this.profile.turns.delete(id);
		}
		return { ok: true };
	}

	close(): Promise<void> {
		this.closed = true;
		const done = Promise.resolve();
		return done;
	}

	memory = {
		read: () => this.memoryRead(),
		change: (target: Target, changes: MemoryChange[], origin: Origin) => this.memoryChange(target, changes, origin),
		recall: (query: string) => this.memoryRecall(query),
		tools: () => this.memoryTools(),
		call: (name: string, args: Json, origin: Origin) => this.memoryCall(name, args, origin),
	};

	skills = {
		list: (options: { archived: boolean }) => this.skillsList(options),
		read: (name: string, file?: string) => this.skillsRead(name, file),
		change: (changes: SkillChange[], origin: Origin) => this.skillsChange(changes, origin),
		mark: (name: string, mark: "pin" | "unpin" | "lock" | "unlock" | "adopt" | "archive" | "restore") =>
			this.skillsMark(name, mark),
		maintain: (now: string) => this.skillsMaintain(now),
	};

	sessions = {
		search: (ask: { query: string } | { session: string; around: string }) => this.sessionsSearch(ask),
		record: (turn: {
			conversation: string;
			id: string;
			at: string;
			messages: Array<{ role: "user" | "assistant"; text: string }>;
		}) => this.sessionsRecord(turn),
		forget: (conversation: string) => this.sessionsForget(conversation),
	};
}

/** Makes an in-memory backend: one world of independent profiles, shared by every connection it opens. */
export function memoryBackend(options?: { limits?: { memory: number; user: number } }): MemoryBackend {
	const limits = { ...DEFAULT_LIMITS, ...(options?.limits ?? {}) };
	const profiles = new Map<string, MemoryProfile>();
	const profileOf = (name: string): MemoryProfile => {
		const key = normalizeProfile(name);
		let state = profiles.get(key);
		if (!state) {
			state = emptyProfile();
			profiles.set(key, state);
		}
		return state;
	};
	const info = (): Info => ({
		version: "1.0.0",
		abilities: {
			files: ["memory", "user"],
			recall: true,
			providerTools: true,
			skills: true,
			ageing: "backend",
			search: true,
			record: true,
		},
		limits: { ...limits },
	});
	const backend: MemoryBackend = {
		name: "memory",
		async open(at): Promise<Result<{ connection: Connection; info: Info }>> {
			const profileName = profileFromConfig(at.config);
			const connection = new MemoryConnection(profileName, profileOf(profileName), limits);
			return { ok: true, connection, info: info() };
		},
		profile(name: string): MemoryProfile {
			return profileOf(name);
		},
	};
	return backend;
}

/** The provider name the in-memory backend's tools start with (`<provider>_remember`, ...). */
export const PROVIDER_NAME = DEFAULT_PROVIDER;

/**
 * Marks the skill `name` in `profile` as disabled (tests only): Hermes reports a disabled skill's state as
 * `"disabled"`; the core leaves such a skill out and marks it.
 */
export function disableSkill(backend: MemoryBackend, profileName: string, name: string): void {
	const record = backend.profile(profileName).skills.get(name);
	if (!record) throw new Error(`disableSkill: no skill '${name}' in profile '${profileName}'`);
	record.state = "disabled";
}

/** Adds a skill record directly (tests only), for states a change cannot make (e.g. `managed: false`). */
export function seedSkill(
	backend: MemoryBackend,
	profileName: string,
	skill: {
		name: string;
		content: string;
		category?: string;
		state?: SkillRecord["state"];
		pinned?: boolean;
		locked?: boolean;
		managed?: boolean;
		uses?: number;
		lastUsed?: string;
		createdAt?: string;
	},
): SkillRecord {
	const profile = backend.profile(profileName);
	if (profile.skills.has(skill.name)) throw new Error(`seedSkill: skill '${skill.name}' exists`);
	const record: SkillRecord = {
		name: skill.name,
		content: skill.content,
		files: new Map(),
		state: skill.state ?? "active",
		pinned: skill.pinned ?? false,
		locked: skill.locked ?? false,
		managed: skill.managed ?? true,
		uses: skill.uses ?? 0,
		createdAt: skill.createdAt ?? nowIso(),
		folder: folderOf(profileName, skill.category, skill.name),
	};
	if (skill.category !== undefined) record.category = skill.category;
	if (skill.lastUsed !== undefined) record.lastUsed = skill.lastUsed;
	profile.skills.set(skill.name, record);
	return record;
}
