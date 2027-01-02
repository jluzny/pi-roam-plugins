// Hermes backend client: one companion process per Hermes profile (`hermes -p <profile> pi-roam-bridge`), JSON lines
// in and out, several connections (conversations) over the one process. The companion runs with only HOME, PATH
// and, if set, HERMES_HOME in its environment and starts in the profile's folder. A request that times out ends
// that companion process: `unavailable` for a read and `uncertain` for a change; the next request starts a fresh
// one. The process stops after ten minutes without use.

import { type ChildProcess, spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import type {
	Backend,
	Connection,
	Failure,
	Hit,
	Info,
	Json,
	Learning,
	MemoryChange,
	Origin,
	Result,
	Skill,
	SkillChange,
	Target,
} from "../interface.ts";
import { failure } from "../interface.ts";

/** Deadline for a read operation on a started companion: 5 s. */
export const READ_DEADLINE_MS = 5_000;
/** Deadline for a change operation: 30 s; a timeout is `uncertain`. */
export const CHANGE_DEADLINE_MS = 30_000;
/** Deadline for the first answer after starting a companion: 60 s. */
export const START_DEADLINE_MS = 60_000;
/** The companion lets the curator CLI run up to 90 s; its operations get 5 s more. */
export const CURATOR_DEADLINE_MS = 95_000;
/** Grace for the companion to shut down on close (stdin end or the `close` op) before it is killed. */
export const SHUTDOWN_DEADLINE_MS = 30_000;
/** How long a companion stays alive without use: 10 minutes. */
export const IDLE_MS = 10 * 60_000;

/** The three variables the companion process sees (`HERMES_HOME` only when set). */
export type HermesEnv = { HOME: string; PATH: string; HERMES_HOME?: string };

/** Per-test overrides of the deadlines; the defaults are the exported constants. */
export type HermesDeadlines = {
	readMs?: number;
	changeMs?: number;
	startMs?: number;
	curatorMs?: number;
	shutdownMs?: number;
};

export type HermesBackendOptions = {
	/** The Hermes profile name (`default` or a name under `profiles/`); required, never empty. */
	profile: string;
	/** The environment the server hands the client; defaults to the process's HOME, PATH and HERMES_HOME. */
	env?: HermesEnv;
	/** The `hermes` executable; defaults to `HERMES_BRIDGE_HERMES` or `hermes` on PATH. */
	hermes?: string;
	/** How long an unused companion stays up; defaults to `IDLE_MS`. */
	idleMs?: number;
	/** Overrides of the request deadlines; defaults to the exported constants. */
	deadlines?: HermesDeadlines;
};

const PROFILE_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

const CHANGE_OPS = new Set([
	"memory.change",
	"memory.call",
	"skills.change",
	"skills.mark",
	"skills.maintain",
	"sessions.record",
	"sessions.forget",
]);

const CURATOR_OPS = new Set(["skills.list", "skills.mark"]);

type Pending = {
	readonly run: Run;
	readonly op: string;
	readonly resolve: (result: Result<Json>) => void;
	started: boolean;
	timer: ReturnType<typeof setTimeout> | null;
};

type Run = {
	readonly proc: ChildProcess;
	readonly generation: number;
	buffer: string;
	startTimer: ReturnType<typeof setTimeout> | null;
	stderr: string;
	finished: boolean;
	gracefulStarted: boolean;
	killTimer: ReturnType<typeof setTimeout> | null;
	readonly exited: Promise<void>;
	readonly resolveExited: () => void;
};

/** Whether `profile` is a plain Hermes profile name (no path parts, never empty). */
export function isValidProfileName(profile: string): boolean {
	return PROFILE_NAME.test(profile);
}

function isFileExecutable(path: string): boolean {
	try {
		if (!statSync(path).isFile()) return false;
		accessSync(path, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

function isDirectory(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

/**
 * Strips the `>>>term<<<` highlight markers Hermes's session search puts around terms matched in a hit's snippet
 * (Hermes's `session_search` tool, `_derived_snippet`), so agents read plain snippets. Only query terms are
 * unwrapped, and exactly one marker layer is taken off: text that itself holds `>>>` or `<<<` (code, diffs, Python
 * prompts) stays as it is, also when a query term sits inside such markers (Hermes wrapped it once more).
 */
export function stripSearchMarkers(snippet: string, query: string): string {
	if (!snippet.includes(">>>")) return snippet;
	const terms: string[] = [];
	for (const match of query.matchAll(/"([^"]*)"/g)) {
		const term = match[1]!.trim();
		if (term !== "") terms.push(escapeRegExp(term));
	}
	const rest = query.replace(/"[^"]*"/g, " ").replace(/"/g, " ");
	for (const match of rest.matchAll(/([\p{L}\p{N}_]+(?:[._-][\p{L}\p{N}_]+)*)(\*?)/gu)) {
		const word = match[1]!;
		if (["AND", "OR", "NOT"].includes(word.toUpperCase())) continue;
		const escaped = escapeRegExp(word);
		terms.push(match[2] === "*" ? `${escaped}[\\p{L}\\p{N}_]*` : escaped);
	}
	if (terms.length === 0) return snippet;
	const unique = [...new Set(terms)].sort((a, b) => b.length - a.length);
	const pattern = new RegExp(`>>>(${unique.join("|")})<<<`, "giu");
	return snippet.replace(pattern, (_whole, inner: string) => inner);
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The environment the client uses: the one given, else the process's HOME, PATH and HERMES_HOME. */
export function resolveHermesEnv(env?: HermesEnv): HermesEnv {
	if (env !== undefined) {
		const hermesHome = env.HERMES_HOME?.trim();
		return hermesHome
			? { HOME: env.HOME, PATH: env.PATH, HERMES_HOME: hermesHome }
			: { HOME: env.HOME, PATH: env.PATH };
	}
	const home = process.env.HOME?.trim() || homedir();
	const path = process.env.PATH ?? "";
	const hermesHome = process.env.HERMES_HOME?.trim();
	return hermesHome ? { HOME: home, PATH: path, HERMES_HOME: hermesHome } : { HOME: home, PATH: path };
}

/** Finds the `hermes` command: the override, else `HERMES_BRIDGE_HERMES`, else `hermes` on the env's PATH. */
export function resolveHermesExecutable(env: HermesEnv, override?: string): string | undefined {
	const explicit = (override ?? process.env.HERMES_BRIDGE_HERMES ?? "").trim();
	if (explicit) {
		if (explicit.includes("/")) return isFileExecutable(explicit) ? explicit : undefined;
		return searchPath(explicit, env.PATH);
	}
	return searchPath("hermes", env.PATH);
}

function searchPath(name: string, pathEnv: string): string | undefined {
	for (const dir of pathEnv.split(":")) {
		if (!dir) continue;
		const candidate = join(dir, name);
		if (isFileExecutable(candidate)) return candidate;
	}
	return undefined;
}

function hermesRoot(env: HermesEnv): string {
	const raw = env.HERMES_HOME?.trim();
	if (!raw) return join(env.HOME, ".hermes");
	const resolved = isAbsolute(raw) ? resolve(raw) : raw;
	const parts = resolved.split(sep);
	if (parts.length >= 3 && parts[parts.length - 2] === "profiles" && parts[parts.length - 1] !== "") {
		return parts.slice(0, -2).join(sep) || sep;
	}
	return resolved;
}

/**
 * The folder the companion starts in: the profile's Hermes home (`<root>` or `<root>/profiles/<name>`). An empty
 * or path-like profile name is refused; it never falls back to the default profile.
 */
export function profileFolder(env: HermesEnv, profile: string): string {
	if (!isValidProfileName(profile)) {
		throw new RangeError(`invalid Hermes profile name: ${JSON.stringify(profile)}`);
	}
	const root = hermesRoot(env);
	return profile === "default" ? root : join(root, "profiles", profile);
}

function missingCompanionMessage(profile: string): string {
	return (
		`the companion is not installed for profile '${profile}': ` +
		"copy companion/pi-roam-bridge into the profile's plugins folder, then run: " +
		`hermes -p ${profile} plugins enable pi-roam-bridge`
	);
}

function stoppedResult(op: string, started: boolean, message: string): Failure {
	if (CHANGE_OPS.has(op)) {
		return started
			? failure("uncertain", `companion stopped during ${op}: ${message}`)
			: failure("unavailable", `companion stopped before starting ${op}: ${message}`);
	}
	return failure("unavailable", message);
}

/** Sends SIGKILL to a companion's own process group (or its process when there is no group). */
function killGroup(run: Run): void {
	const pid = run.proc.pid;
	if (pid === undefined) return;
	try {
		process.kill(-pid, "SIGKILL");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
			try {
				run.proc.kill("SIGKILL");
			} catch {
				/* already gone */
			}
		}
	}
}

/** One companion client for one Hermes profile. */
export class HermesBridge {
	private readonly env: HermesEnv;
	private readonly profile: string;
	private readonly hermes: string | undefined;
	private readonly idleMs: number;
	private readonly readMs: number;
	private readonly changeMs: number;
	private readonly startMs: number;
	private readonly curatorMs: number;
	private readonly shutdownMs: number;

	private run: Run | null = null;
	private readonly live = new Set<Run>();
	private readonly pending = new Map<number, Pending>();
	private nextId = 1;
	private currentGeneration = 0;
	private spawnCount = 0;
	private lastSpawnedPid: number | null = null;
	private idleTimer: ReturnType<typeof setTimeout> | null = null;
	/** Set by `close()`: no companion is started again, also for a connection still held. */
	private closed = false;

	constructor(options: HermesBackendOptions) {
		this.env = resolveHermesEnv(options.env);
		this.profile = options.profile;
		this.hermes = options.hermes;
		this.idleMs = options.idleMs ?? IDLE_MS;
		this.readMs = options.deadlines?.readMs ?? READ_DEADLINE_MS;
		this.changeMs = options.deadlines?.changeMs ?? CHANGE_DEADLINE_MS;
		this.startMs = options.deadlines?.startMs ?? START_DEADLINE_MS;
		this.curatorMs = options.deadlines?.curatorMs ?? CURATOR_DEADLINE_MS;
		this.shutdownMs = options.deadlines?.shutdownMs ?? SHUTDOWN_DEADLINE_MS;
	}

	/** Whether a usable companion process is running. */
	get running(): boolean {
		return this.run !== null;
	}

	/** How many companion processes have been started. */
	get spawns(): number {
		return this.spawnCount;
	}

	/** The process id of the newest companion process. */
	get lastPid(): number | null {
		return this.lastSpawnedPid;
	}

	/** The generation of the current companion process, for connections to detect a restart. */
	get generation(): number {
		return this.currentGeneration;
	}

	private start(): Failure | null {
		if (this.run) return null;
		if (this.closed) return failure("unavailable", "the companion client was closed");
		if (!isValidProfileName(this.profile)) {
			return failure(
				"unavailable",
				this.profile === "" ? "no Hermes profile is chosen" : "the Hermes profile name is not valid",
			);
		}
		const executable = resolveHermesExecutable(this.env, this.hermes);
		if (executable === undefined) {
			return failure(
				"unavailable",
				"the hermes command was not found (set HERMES_BRIDGE_HERMES or add hermes to PATH)",
			);
		}
		const folder = profileFolder(this.env, this.profile);
		if (!isDirectory(folder)) {
			if (this.profile !== "default") {
				return failure("unavailable", `profile '${this.profile}' does not exist`);
			}
			return failure("unavailable", "the Hermes profile folder was not found");
		}
		const env: Record<string, string> = { HOME: this.env.HOME, PATH: this.env.PATH };
		if (this.env.HERMES_HOME) env.HERMES_HOME = this.env.HERMES_HOME;
		this.spawnCount++;
		this.currentGeneration++;
		const generation = this.currentGeneration;
		const proc = spawn(executable, ["-p", this.profile, "pi-roam-bridge"], {
			cwd: folder,
			env,
			stdio: ["pipe", "pipe", "pipe"],
			detached: true,
		});
		let resolveExited!: () => void;
		const exited = new Promise<void>((resolvePromise) => {
			resolveExited = resolvePromise;
		});
		const run: Run = {
			proc,
			generation,
			buffer: "",
			startTimer: null,
			stderr: "",
			finished: false,
			gracefulStarted: false,
			killTimer: null,
			exited,
			resolveExited,
		};
		this.run = run;
		this.live.add(run);
		this.lastSpawnedPid = proc.pid ?? null;
		const finish = (code: number | null, signal: NodeJS.Signals | null, spawnError?: Error) => {
			if (run.finished) return;
			run.finished = true;
			if (run.startTimer !== null) clearTimeout(run.startTimer);
			run.startTimer = null;
			if (run.killTimer !== null) clearTimeout(run.killTimer);
			run.killTimer = null;
			if (this.run === run) {
				this.run = null;
				this.clearIdle();
			}
			this.live.delete(run);
			killGroup(run);
			const message = this.exitMessage(run, code, signal, spawnError);
			for (const [id, waiting] of [...this.pending]) {
				if (waiting.run !== run) continue;
				this.pending.delete(id);
				if (waiting.timer !== null) clearTimeout(waiting.timer);
				waiting.timer = null;
				waiting.resolve(stoppedResult(waiting.op, waiting.started, message));
			}
			run.resolveExited();
		};
		proc.stdout?.on("data", (chunk: Buffer | string) => {
			run.buffer += String(chunk);
			for (;;) {
				const index = run.buffer.indexOf("\n");
				if (index < 0) break;
				const line = run.buffer.slice(0, index);
				run.buffer = run.buffer.slice(index + 1);
				this.handleProtocolLine(run, line);
			}
		});
		proc.stderr?.on("data", (chunk: Buffer | string) => {
			if (run.stderr.length < 64_000) run.stderr += String(chunk).slice(0, 64_000 - run.stderr.length);
		});
		proc.on("error", (error) => {
			run.stderr += `spawn error: ${error.message}\n`;
			finish(null, null, error);
		});
		proc.on("exit", (code, signal) => {
			finish(code, signal);
		});
		return null;
	}

	private exitMessage(run: Run, code: number | null, signal: NodeJS.Signals | null, spawnError?: Error): string {
		if (spawnError !== undefined) return `could not start hermes: ${spawnError.message}`;
		const lines = run.stderr.split("\n");
		const missing = lines.find((line) => /is not a .*command|unknown command|invalid choice/i.test(line));
		if (missing !== undefined) return missingCompanionMessage(this.profile);
		const profileMissing = lines.find(
			(line) => /does not exist|No profile named/i.test(line) && /profile/i.test(line),
		);
		if (profileMissing !== undefined) return profileMissing.trim().slice(0, 300);
		if (signal) return `companion exited with signal ${signal}`;
		if (code !== null) return `companion exited with code ${code}`;
		return "companion exited";
	}

	private handleProtocolLine(run: Run, line: string): void {
		if (!line.trim()) return;
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			return;
		}
		if (typeof parsed !== "object" || parsed === null) return;
		const record = parsed as { id?: unknown; started?: unknown; result?: unknown };
		if (typeof record.id !== "number") return;
		const id = record.id;
		const waiting = this.pending.get(id);
		if (!waiting || waiting.run !== run) return;
		if (record.started === true) {
			if (waiting.started) return;
			waiting.started = true;
			this.armStartTimer(run);
			const deadline = this.deadlineFor(waiting.op);
			waiting.timer = setTimeout(() => {
				const current = this.pending.get(id);
				if (!current || current !== waiting) return;
				this.pending.delete(id);
				current.timer = null;
				if (CHANGE_OPS.has(current.op)) {
					current.resolve(failure("uncertain", `the companion timed out after ${deadline} ms on ${current.op}`));
				} else {
					current.resolve(failure("unavailable", `the companion timed out after ${deadline} ms on ${current.op}`));
				}
				this.stopRun(current.run);
			}, deadline);
			waiting.timer.unref?.();
			return;
		}
		if (!("result" in record)) return;
		if (waiting.timer !== null) clearTimeout(waiting.timer);
		waiting.timer = null;
		this.pending.delete(id);
		const result =
			typeof record.result === "object" && record.result !== null
				? (record.result as Result<Json>)
				: failure("refused", "the companion answered without a result");
		waiting.resolve(result);
		if (waiting.run === this.run) {
			this.armStartTimer(waiting.run);
			this.scheduleIdle();
		}
	}

	private deadlineFor(op: string): number {
		if (CURATOR_OPS.has(op)) return this.curatorMs;
		if (op === "close") return this.shutdownMs;
		if (CHANGE_OPS.has(op)) return this.changeMs;
		return this.readMs;
	}

	private hasPending(run: Run): boolean {
		for (const pending of this.pending.values()) {
			if (pending.run === run) return true;
		}
		return false;
	}

	private armStartTimer(run: Run): void {
		if (run.finished) return;
		let hasStarted = false;
		let hasUnstarted = false;
		for (const pending of this.pending.values()) {
			if (pending.run !== run) continue;
			if (pending.started) hasStarted = true;
			else hasUnstarted = true;
		}
		if (hasStarted || !hasUnstarted) {
			if (run.startTimer !== null) {
				clearTimeout(run.startTimer);
				run.startTimer = null;
			}
			return;
		}
		if (run.startTimer !== null) return;
		run.startTimer = setTimeout(() => {
			run.startTimer = null;
			if (run.finished) return;
			let startedNow = false;
			let unstarted = 0;
			for (const pending of this.pending.values()) {
				if (pending.run !== run) continue;
				if (pending.started) startedNow = true;
				else unstarted++;
			}
			if (startedNow || unstarted === 0) return;
			const message = `the companion did not start the request within ${this.startMs} ms`;
			for (const [id, pending] of [...this.pending]) {
				if (pending.run !== run || pending.started) continue;
				this.pending.delete(id);
				if (pending.timer !== null) clearTimeout(pending.timer);
				pending.timer = null;
				pending.resolve(failure("unavailable", message));
			}
			this.stopRun(run);
		}, this.startMs);
		run.startTimer.unref?.();
	}

	/** Sends one request line and starts its deadline only when the companion reports it started. */
	request(op: string, args: Json, connection?: string): Promise<Result<Json>> {
		const started = this.start();
		if (started !== null) return Promise.resolve(started);
		const run = this.run;
		if (!run) return Promise.resolve(failure("unavailable", "the companion is not running"));
		this.clearIdle();
		const id = this.nextId++;
		const message: Record<string, unknown> = { id, op, args };
		if (connection !== undefined) message.connection = connection;
		const line = `${JSON.stringify(message)}\n`;
		return new Promise<Result<Json>>((resolvePromise) => {
			const pending: Pending = { run, op, resolve: resolvePromise, started: false, timer: null };
			this.pending.set(id, pending);
			this.armStartTimer(run);
			const failWrite = (message: string) => {
				const waiting = this.pending.get(id);
				if (!waiting) return;
				this.pending.delete(id);
				if (waiting.timer !== null) clearTimeout(waiting.timer);
				waiting.timer = null;
				resolvePromise(stoppedResult(op, false, `could not write to the companion: ${message}`));
				this.stopRun(waiting.run);
			};
			try {
				run.proc.stdin?.write(line, (error?: Error | null) => {
					if (error) failWrite(error.message);
				});
			} catch (error) {
				failWrite(error instanceof Error ? error.message : String(error));
			}
		});
	}

	/** Opens one connection (one conversation) on the current companion; starts a fresh one if needed. */
	async openConnection(
		place: string,
		conversation: string,
	): Promise<Result<{ connection: string; info: Info; generation: number }>> {
		const result = await this.request("open", { place, conversation });
		if (result.ok !== true) return result;
		const value = result as unknown as { connection?: unknown; info?: unknown };
		if (typeof value.connection !== "string" || value.connection === "") {
			return failure("refused", "the companion's open answer named no connection");
		}
		const info = value.info;
		if (
			typeof info !== "object" ||
			info === null ||
			typeof (info as { abilities?: unknown }).abilities !== "object"
		) {
			return failure("refused", "the companion's open answer had no info");
		}
		return { ok: true, connection: value.connection, info: info as Info, generation: this.currentGeneration };
	}

	private clearIdle(): void {
		if (this.idleTimer !== null) {
			clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
	}

	private scheduleIdle(): void {
		this.clearIdle();
		const run = this.run;
		if (!run || this.hasPending(run)) return;
		this.idleTimer = setTimeout(() => {
			this.idleTimer = null;
			if (this.run === run) void this.closeRun(run);
		}, this.idleMs);
		this.idleTimer.unref?.();
	}

	private stopRun(run: Run): void {
		if (run.finished) return;
		if (run.startTimer !== null) {
			clearTimeout(run.startTimer);
			run.startTimer = null;
		}
		if (this.run === run) {
			this.run = null;
			this.clearIdle();
		}
		killGroup(run);
	}

	/** Ends stdin, waits up to `graceMs` for the companion to exit, then kills it. */
	private async closeRun(run: Run): Promise<void> {
		if (this.run === run) {
			this.run = null;
			this.clearIdle();
		}
		if (!run.finished && !run.gracefulStarted) {
			run.gracefulStarted = true;
			try {
				run.proc.stdin?.end();
			} catch {
				/* ignore */
			}
			run.killTimer = setTimeout(() => {
				if (run.finished) return;
				killGroup(run);
			}, this.shutdownMs);
			run.killTimer.unref?.();
		}
		await run.exited;
	}

	/** Kills the current companion (if any) with SIGKILL and waits until it is gone. */
	async kill(): Promise<void> {
		const run = this.run;
		if (!run) return;
		if (run.startTimer !== null) {
			clearTimeout(run.startTimer);
			run.startTimer = null;
		}
		this.run = null;
		this.clearIdle();
		killGroup(run);
		await run.exited;
	}

	/** Ends stdin on every live companion, waits up to the shutdown deadline for them to exit, then kills. */
	async close(): Promise<void> {
		this.closed = true;
		this.clearIdle();
		this.run = null;
		while (this.live.size > 0) {
			await Promise.all([...this.live].map((run) => this.closeRun(run)));
		}
	}
}

class HermesConnection implements Connection {
	private readonly bridge: HermesBridge;
	private readonly place: string;
	private readonly conversation: string;
	private name: string | null;
	private generation: number;
	private opening: Promise<Failure | { ok: true }> | null = null;
	private closed = false;

	constructor(bridge: HermesBridge, place: string, conversation: string, name: string, generation: number) {
		this.bridge = bridge;
		this.place = place;
		this.conversation = conversation;
		this.name = name;
		this.generation = generation;
	}

	private async ensureOpen(): Promise<Failure | { ok: true }> {
		if (this.closed) return failure("unavailable", "the connection is closed");
		if (this.name !== null && this.bridge.running && this.generation === this.bridge.generation) {
			return { ok: true };
		}
		if (this.opening) return this.opening;
		this.opening = (async (): Promise<Failure | { ok: true }> => {
			const opened = await this.bridge.openConnection(this.place, this.conversation);
			if (opened.ok !== true) return opened;
			this.name = opened.connection;
			this.generation = opened.generation;
			return { ok: true };
		})();
		try {
			return await this.opening;
		} finally {
			this.opening = null;
		}
	}

	private async callVoid(op: string, args: Json): Promise<Result> {
		const result = await this.call<Record<string, unknown>>(op, args);
		if (result.ok !== true) return result;
		return { ok: true };
	}

	private async call<T>(op: string, args: Json): Promise<Result<T>> {
		for (let attempt = 0; attempt < 2; attempt++) {
			const ready = await this.ensureOpen();
			if (ready.ok !== true) return ready;
			const result = await this.bridge.request(op, args, this.name ?? undefined);
			if (result.ok === false && result.reason === "not-found" && /^unknown connection/i.test(result.message)) {
				this.name = null;
				this.generation = -1;
				continue;
			}
			return result as Result<T>;
		}
		return failure("not-found", "the companion connection could not be opened");
	}

	async close(): Promise<void> {
		if (this.closed) return;
		this.closed = true;
		const name = this.name;
		if (name !== null && this.bridge.running && this.generation === this.bridge.generation) {
			await this.bridge.request("close", {}, name);
		}
		this.name = null;
	}

	/** What Hermes does with this profile's learning; `unsupported` from a companion older than this. */
	async learning(): Promise<Result<{ learning: Learning }>> {
		const answer = await this.call<Record<string, unknown>>("learning", {});
		if (answer.ok !== true) return answer;
		const raw = (answer as unknown as { learning?: Partial<Learning> }).learning;
		if (raw === undefined || typeof raw.skillEvery !== "number") {
			return failure("refused", "the companion's answer about learning could not be read");
		}
		return { ok: true, learning: raw as Learning };
	}

	readonly memory = {
		read: (): Promise<
			Result<{ targets: Array<{ target: Target; entries: string[]; used: number; limit: number }> }>
		> => this.call("memory.read", {}),
		change: (target: Target, changes: MemoryChange[], origin: Origin): Promise<Result<{ used: number }>> =>
			this.call<{ used: number }>("memory.change", { target, changes: changes as unknown as Json, origin } as Json),
		recall: (query: string) => this.call<{ text: string }>("memory.recall", { query }),
		tools: () =>
			this.call<{ tools: Array<{ name: string; description: string; parameters: Json }> }>("memory.tools", {}),
		call: (name: string, args: Json, origin: Origin) =>
			this.call<{ value: Json }>("memory.call", { name, args, origin }),
	};

	readonly skills = {
		list: (options: { archived: boolean }): Promise<Result<{ skills: Skill[] }>> =>
			this.call<{ skills: Skill[] }>("skills.list", { options } as unknown as Json),
		read: (name: string, file?: string) =>
			this.call<{ content: string; files: string[]; folder?: string }>(
				"skills.read",
				(file === undefined ? { name } : { name, file }) as unknown as Json,
			),
		change: (changes: SkillChange[], origin: Origin): Promise<Result> =>
			this.callVoid("skills.change", { changes: changes as unknown as Json, origin } as Json),
		mark: (name: string, mark: string): Promise<Result> =>
			this.callVoid("skills.mark", { name, mark } as unknown as Json),
		maintain: (now: string) =>
			this.call<{ stale: string[]; archived: string[]; reactivated: string[] }>("skills.maintain", { now }),
	};

	readonly sessions = {
		search: async (
			ask: { query: string } | { session: string; around: string },
		): Promise<Result<{ hits: Hit[] }>> => {
			const result = await this.call<{ hits: Hit[] }>("sessions.search", { ask } as unknown as Json);
			if (result.ok !== true || !("query" in ask)) return result;
			return {
				ok: true,
				hits: result.hits.map((hit) => ({ ...hit, snippet: stripSearchMarkers(hit.snippet, ask.query) })),
			};
		},
		record: (turn: Json) => this.call<{ recorded?: boolean }>("sessions.record", { turn }),
		forget: (conversation: string): Promise<Result> => this.callVoid("sessions.forget", { conversation }),
	};
}

/** A Hermes backend for one profile: `Backend` plus a `close()` that stops its companion processes. */
export type HermesBackend = Backend & { close(): Promise<void>; readonly bridge: HermesBridge };

/** Makes the Hermes backend of one profile. */
export function hermesBackend(options: HermesBackendOptions): HermesBackend {
	const bridge = new HermesBridge(options);
	const backend: HermesBackend = {
		name: "hermes",
		bridge,
		async open(at): Promise<Result<{ connection: Connection; info: Info }>> {
			const opened = await bridge.openConnection(at.place, at.conversation);
			if (opened.ok !== true) return opened;
			const connection = new HermesConnection(
				bridge,
				at.place,
				at.conversation,
				opened.connection,
				opened.generation,
			);
			return { ok: true, connection, info: opened.info };
		},
		async close(): Promise<void> {
			await bridge.close();
		},
	};
	return backend;
}
