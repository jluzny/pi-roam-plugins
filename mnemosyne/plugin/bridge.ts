// The Python bridge process on the server: one process for every profile of one Hermes home, started on first use,
// stopped when idle and started again after a crash or a timeout. JSON lines over stdin and stdout; no port, no token.
// Every request waits at most `DEADLINE_MS` (half a second) once the bridge is ready; a start waits up to `START_MS`
// once, since Python takes a moment to import Mnemosyne. A broken or slow bridge answers `unavailable`, never throws.

import { type ChildProcessByStdio, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { BRIDGE_PYTHON } from "./bridge-script.ts";
import { profileDbPath } from "./memory.ts";

/** How long a request waits for a ready bridge: half a second. */
export const DEADLINE_MS = 500;
/** How long a request that starts the bridge waits for Python to import Mnemosyne: a moment, once. */
export const START_MS = 5000;
/** How long an unused bridge stays up. */
export const DEFAULT_IDLE_MS = 5 * 60_000;

export type BridgeReason =
	| "no-python"
	| "timeout"
	| "broken"
	| "missing-profile"
	| "raw-hidden"
	| "bad-request"
	| "bridge-error";

/** Why the bridge gave no answer. */
export type BridgeFailure = { readonly kind: "unavailable"; readonly reason: BridgeReason; readonly message: string };

/** A bridge's answer: the result or why there is none. Never throws for a bridge's own trouble. */
export type BridgeOutcome<T> = { readonly kind: "ok"; readonly result: T } | BridgeFailure;

export type BridgeOptions = {
	/** This device's Hermes folder (`~/.hermes`), read when the bridge starts. */
	readonly hermesHome: () => string;
	readonly idleMs?: number;
	readonly deadlineMs?: number;
	readonly startMs?: number;
};

/** A request line the bridge understands. */
export type BridgeRequest = { readonly op: string } & Record<string, unknown>;

/** The Hermes folder on This device: the plugin's override, Hermes's own variable, else `<home>/.hermes`. */
export function resolveHermesHome(home: string): string {
	const override = process.env.PI_MNEMOSYNE_HERMES_HOME?.trim();
	if (override) return override;
	const hermes = process.env.HERMES_HOME?.trim();
	if (hermes) return hermes;
	return join(home, ".hermes");
}

/** Where Hermes's Mnemosyne plugin keeps the Python it uses: `mnemosyne-wrapper.json` in the Hermes folder. */
export function wrapperPath(hermesHome: string): string {
	return join(hermesHome, "plugins", "mnemosyne", "mnemosyne-wrapper.json");
}

/** The Python the bridge runs with: the plugin's override for tests, else the one Hermes's wrapper manifest names. */
export function resolvePython(hermesHome: string): { readonly python: string } | { readonly problem: string } {
	const override = process.env.PI_MNEMOSYNE_PYTHON?.trim();
	if (override) return { python: override };
	const path = wrapperPath(hermesHome);
	if (!existsSync(path)) {
		return { problem: `Hermes's Mnemosyne wrapper manifest was not found at ${path}` };
	}
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
		const python =
			typeof parsed === "object" && parsed !== null && "python" in parsed
				? (parsed as { python?: unknown }).python
				: undefined;
		if (typeof python !== "string" || python === "") {
			return { problem: `Hermes's Mnemosyne wrapper manifest at ${path} names no Python` };
		}
		return { python };
	} catch (error) {
		return {
			problem: `Hermes's Mnemosyne wrapper manifest at ${path} could not be read: ${(error as Error).message}`,
		};
	}
}

/** The Hermes profiles whose Mnemosyne database exists on This device: `default` (if present) and `profiles/*`. */
export function listProfiles(hermesHome: string): { readonly profiles: string[]; readonly problem: string | null } {
	if (!existsSync(hermesHome)) {
		return { profiles: [], problem: `Hermes's folder was not found at ${hermesHome}` };
	}
	const profiles: string[] = [];
	if (existsSync(join(hermesHome, "mnemosyne", "data", "mnemosyne.db"))) profiles.push("default");
	const dir = join(hermesHome, "profiles");
	if (existsSync(dir)) {
		let entries: string[] = [];
		try {
			entries = readdirSync(dir);
		} catch {
			entries = [];
		}
		for (const name of entries.sort()) {
			const db = profileDbPath(hermesHome, name);
			if (db === undefined) continue;
			try {
				if (statSync(db).isFile()) profiles.push(name);
			} catch {
				// no database in this folder: not a profile with memory
			}
		}
	}
	return { profiles, problem: null };
}

type Pending = {
	readonly proc: Proc;
	readonly resolve: (outcome: BridgeOutcome<unknown>) => void;
	readonly timer: ReturnType<typeof setTimeout>;
};

type Proc = {
	readonly child: ChildProcessByStdio<Writable, Readable, Readable>;
	ready: boolean;
	error: string | undefined;
	version: string | undefined;
	stderr: string;
	exited: boolean;
	readonly waiters: { resolve: (outcome: true | BridgeFailure) => void; timer: ReturnType<typeof setTimeout> }[];
};

/** One Python bridge process, started lazily. */
export class BridgeManager {
	readonly #options: BridgeOptions;
	#proc: Proc | undefined;
	#pending = new Map<number, Pending>();
	#nextId = 1;
	#idle: ReturnType<typeof setTimeout> | undefined;

	constructor(options: BridgeOptions) {
		this.#options = options;
	}

	/** The Mnemosyne version the running bridge reported, when one ran. */
	get version(): string | undefined {
		return this.#proc?.version;
	}

	/** Sends one request. Never throws: a missing Python, a crash or the deadline answer `unavailable`. */
	async request<T>(payload: BridgeRequest): Promise<BridgeOutcome<T>> {
		this.#clearIdle();
		const started = this.#start();
		if ("problem" in started) return unavailable("no-python", started.problem);
		const proc = started.proc;
		if (!proc.ready) {
			const ready = await this.#waitReady(proc, this.#options.startMs ?? START_MS);
			if (ready !== true) return ready;
		}
		if (proc.error !== undefined) return unavailable("broken", proc.error);
		const outcome = await this.#send(proc, payload);
		if (outcome.kind === "unavailable" && outcome.reason === "timeout") this.#kill(proc);
		return outcome as BridgeOutcome<T>;
	}

	/** Stops the bridge now (a reload, the server stopping, a test's cleanup). Safe to call twice. */
	stop(): void {
		this.#clearIdle();
		const proc = this.#proc;
		if (proc === undefined) return;
		this.#proc = undefined;
		this.#settlePending(proc, unavailable("broken", "the memory bridge was stopped"));
		this.#failWaiters(proc, unavailable("broken", "the memory bridge was stopped"));
		this.#close(proc);
	}

	#start(): { readonly proc: Proc } | { readonly problem: string } {
		if (this.#proc !== undefined && !this.#proc.exited) return { proc: this.#proc };
		const hermesHome = this.#options.hermesHome();
		const python = resolvePython(hermesHome);
		if ("problem" in python) return { problem: python.problem };
		const env: NodeJS.ProcessEnv = { ...process.env };
		// The bridge opens databases by explicit path; these keep Mnemosyne's own defaults inside this Hermes home and
		// turn embeddings off (no model load, download or cache write; lexical recall only), and keep Python from
		// writing __pycache__ beside anything.
		delete env.MNEMOSYNE_DATA_DIR;
		// Alternate recall paths inherited from the environment would change what recall returns (and its ids): off.
		delete env.MNEMOSYNE_POLYPHONIC_RECALL;
		delete env.MNEMOSYNE_FACT_RECALL_ENABLED;
		env.HERMES_HOME = hermesHome;
		env.MNEMOSYNE_EMBEDDINGS_OFF = "1";
		env.PYTHONDONTWRITEBYTECODE = "1";
		env.PYTHONUNBUFFERED = "1";
		env.ORT_DISABLE_TELEMETRY = "1";
		let child: ChildProcessByStdio<Writable, Readable, Readable>;
		try {
			child = spawn(python.python, ["-u", "-c", BRIDGE_PYTHON], {
				stdio: ["pipe", "pipe", "pipe"],
				env,
				windowsHide: true,
			});
		} catch (error) {
			return { problem: `the memory bridge could not start: ${(error as Error).message}` };
		}
		const proc: Proc = {
			child,
			ready: false,
			error: undefined,
			version: undefined,
			stderr: "",
			exited: false,
			waiters: [],
		};
		this.#proc = proc;
		let buffer = "";
		child.stdout.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			buffer += chunk;
			for (;;) {
				const at = buffer.indexOf("\n");
				if (at < 0) break;
				const line = buffer.slice(0, at).replace(/\r$/, "");
				buffer = buffer.slice(at + 1);
				this.#onLine(proc, line);
			}
		});
		child.stderr.setEncoding("utf8");
		child.stderr.on("data", (chunk: string) => {
			proc.stderr = (proc.stderr + chunk).slice(-1024);
		});
		child.on("error", (error) => {
			proc.exited = true;
			if (this.#proc === proc) this.#proc = undefined;
			const failure = unavailable("no-python", `the memory bridge could not start: ${error.message}`);
			this.#settlePending(proc, failure);
			this.#failWaiters(proc, failure);
		});
		child.on("exit", (code, signal) => {
			proc.exited = true;
			if (this.#proc === proc) this.#proc = undefined;
			const detail = lastLine(proc.stderr) ?? `code ${code ?? "none"}, signal ${signal ?? "none"}`;
			const failure = unavailable("broken", `the memory bridge stopped (${detail})`);
			this.#settlePending(proc, failure);
			this.#failWaiters(proc, failure);
		});
		// Do not keep the Node process alive for the bridge: it exits on stdin EOF, and the idle timer stops it anyway.
		child.unref();
		child.stdin.on("error", () => {});
		return { proc };
	}

	#onLine(proc: Proc, line: string): void {
		if (line === "") return;
		let message: unknown;
		try {
			message = JSON.parse(line);
		} catch {
			return;
		}
		if (typeof message !== "object" || message === null) return;
		const msg = message as Record<string, unknown>;
		if (msg.event === "ready") {
			proc.ready = true;
			proc.version = typeof msg.version === "string" ? msg.version : undefined;
			if (typeof msg.error === "string") proc.error = `Mnemosyne could not be loaded: ${msg.error}`;
			const waiters = proc.waiters.splice(0);
			for (const waiter of waiters) {
				clearTimeout(waiter.timer);
				waiter.resolve(true);
			}
			this.#scheduleIdle();
			return;
		}
		const id = msg.req;
		if (typeof id !== "number") return;
		const entry = this.#pending.get(id);
		if (entry === undefined) return;
		this.#pending.delete(id);
		clearTimeout(entry.timer);
		if (msg.ok === true) {
			entry.resolve({ kind: "ok", result: msg.result });
		} else {
			entry.resolve(unavailable(reasonOf(msg.kind), String(msg.error ?? "the memory bridge refused the request")));
		}
		if (this.#pending.size === 0) this.#scheduleIdle();
	}

	#waitReady(proc: Proc, ms: number): Promise<true | BridgeFailure> {
		if (proc.ready) return Promise.resolve(true);
		if (proc.exited) return Promise.resolve(unavailable("broken", "the memory bridge stopped while starting"));
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				const index = proc.waiters.findIndex((waiter) => waiter.resolve === resolve);
				if (index >= 0) proc.waiters.splice(index, 1);
				this.#kill(proc);
				resolve(unavailable("timeout", `the memory bridge did not start within ${ms / 1000} s`));
			}, ms);
			timer.unref?.();
			proc.waiters.push({ resolve, timer });
		});
	}

	#send(proc: Proc, payload: BridgeRequest): Promise<BridgeOutcome<unknown>> {
		const id = this.#nextId++;
		const deadline = this.#options.deadlineMs ?? DEADLINE_MS;
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				if (!this.#pending.delete(id)) return;
				resolve(unavailable("timeout", `the memory bridge did not answer within ${deadline / 1000} s`));
			}, deadline);
			timer.unref?.();
			this.#pending.set(id, { proc, resolve, timer });
			try {
				proc.child.stdin.write(`${JSON.stringify({ ...payload, req: id })}\n`);
			} catch (error) {
				this.#pending.delete(id);
				clearTimeout(timer);
				resolve(unavailable("broken", `the memory bridge could not be written to: ${(error as Error).message}`));
			}
		});
	}

	#scheduleIdle(): void {
		this.#clearIdle();
		const proc = this.#proc;
		if (proc === undefined || this.#pending.size > 0) return;
		const idle = this.#options.idleMs ?? DEFAULT_IDLE_MS;
		this.#idle = setTimeout(() => {
			this.#idle = undefined;
			if (this.#proc === proc && this.#pending.size === 0) this.#stopChild(proc);
		}, idle);
		this.#idle.unref?.();
	}

	#clearIdle(): void {
		if (this.#idle !== undefined) {
			clearTimeout(this.#idle);
			this.#idle = undefined;
		}
	}

	/** Stops an idle bridge: closing its stdin lets the loop end and the process exit; a stuck one is killed. */
	#stopChild(proc: Proc): void {
		if (this.#proc === proc) this.#proc = undefined;
		this.#failWaiters(proc, unavailable("broken", "the memory bridge was stopped"));
		this.#close(proc);
	}

	#kill(proc: Proc): void {
		if (this.#proc === proc) this.#proc = undefined;
		this.#settlePending(proc, unavailable("broken", "the memory bridge was stopped after a timeout"));
		this.#failWaiters(proc, unavailable("broken", "the memory bridge was stopped after a timeout"));
		this.#close(proc, true);
	}

	#close(proc: Proc, force = false): void {
		try {
			proc.child.stdin.end();
		} catch {
			// already closed
		}
		if (proc.exited) return;
		if (force) {
			proc.child.kill("SIGKILL");
			return;
		}
		const fallback = setTimeout(() => {
			if (!proc.exited) proc.child.kill("SIGKILL");
		}, 2000);
		fallback.unref?.();
	}

	/** Answers every request still waiting on `proc` (never one sent to a later process). */
	#settlePending(proc: Proc, failure: BridgeFailure): void {
		for (const [id, entry] of this.#pending) {
			if (entry.proc !== proc) continue;
			this.#pending.delete(id);
			clearTimeout(entry.timer);
			entry.resolve(failure);
		}
	}

	#failWaiters(proc: Proc, failure: BridgeFailure): void {
		const waiters = proc.waiters.splice(0);
		for (const waiter of waiters) {
			clearTimeout(waiter.timer);
			waiter.resolve(failure);
		}
	}
}

function unavailable(reason: BridgeReason, message: string): BridgeFailure {
	return { kind: "unavailable", reason, message };
}

/** The Python bridge's error kinds, narrowed to ours. */
function reasonOf(kind: unknown): BridgeReason {
	if (
		kind === "missing-profile" ||
		kind === "raw-hidden" ||
		kind === "bad-request" ||
		kind === "bridge-error" ||
		kind === "no-python" ||
		kind === "timeout" ||
		kind === "broken"
	) {
		return kind;
	}
	return "bridge-error";
}

function lastLine(text: string): string | undefined {
	const line = text.trim().split("\n").at(-1)?.trim();
	return line === undefined || line === "" ? undefined : line.slice(0, 200);
}

// One bridge per server process (or test process): a reload or a new server replaces the one before, stopping it.
const ACTIVE = Symbol.for("pi-roam-plugins.local.mnemosyne.bridge");

/** Makes `manager` the active bridge, stopping the one before it. */
export function installBridge(manager: BridgeManager): void {
	const store = globalThis as unknown as Record<symbol, BridgeManager | undefined>;
	store[ACTIVE]?.stop();
	store[ACTIVE] = manager;
}

/** The active bridge of this process, when one was installed. */
export function activeBridge(): BridgeManager | undefined {
	return (globalThis as unknown as Record<symbol, BridgeManager | undefined>)[ACTIVE];
}

/** Stops the active bridge's process now, keeping it installed (its next request starts a new one). */
export function stopActiveBridge(): void {
	(globalThis as unknown as Record<symbol, BridgeManager | undefined>)[ACTIVE]?.stop();
}
