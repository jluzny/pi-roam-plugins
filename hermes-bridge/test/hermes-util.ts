// Helpers for the tests that run inside the sandbox beside its own gateway (`sandbox/run.sh`). All data is
// invented: throwaway Hermes homes under the test's temporary folder, the sandbox's fake model on loopback only.

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HermesEnv } from "../plugin/backends/hermes.ts";
import type { Connection, Result } from "../plugin/interface.ts";

export const PROOF = "/proof";
export const FAKE_MODEL_PATH = "/proof/fake-model.py";
export const MODEL_REQUESTS = "/proof/model-requests.jsonl";
export const MODEL_EVENTS = "/proof/model-events.log";
export const MNEMOSYNE_TEMPLATE = "/proof/mnemosyne-template";
export const FASTEMBED_MOUNT = "/prog/fastembed";

// These tests start `hermes` and talk to a gateway on Hermes's default port. Outside the sandbox they are skipped, so a
// plain test run on a machine with Hermes can never start or touch a real one.
export const SKIP_OUTSIDE_SANDBOX = existsSync("/proof/hermes-src") ? false : "not run: needs sandbox/run.sh";

export const COMPANION_DIR = fileURLToPath(new URL("../companion/pi-roam-bridge/", import.meta.url));

export function hermesSrc(): string {
	try {
		const text = readFileSync("/proof/hermes-src", "utf8").trim();
		if (text) return text;
	} catch {
		/* fall through */
	}
	return "/opt/hermes-agent";
}

export function hermesPython(): string {
	return join(hermesSrc(), "venv", "bin", "python");
}

export function hermesHomePath(): string {
	return join(hermesSrc(), "hermes");
}

export function providerTemplateAvailable(): boolean {
	return existsSync(join(MNEMOSYNE_TEMPLATE, "plugin.yaml"));
}

export function modelsMounted(): boolean {
	return existsSync(FASTEMBED_MOUNT);
}

export function sandboxEnv(root: string, overrides: Partial<HermesEnv> = {}): HermesEnv {
	return {
		HOME: "/proof",
		PATH: "/proof/bin:/usr/bin:/bin",
		HERMES_HOME: root,
		...overrides,
	};
}

export function uniqueTag(): string {
	return randomUUID().slice(0, 8);
}

export function expectOk<T>(result: Result<T>, what: string): T {
	if (!result.ok) throw new Error(`${what}: ${result.reason}: ${result.message}`);
	return result;
}

export function expectFail(result: Result<unknown>, reason: string, what: string): void {
	if (result.ok) throw new Error(`${what}: expected failure '${reason}', got ok`);
	if (result.reason !== reason)
		throw new Error(`${what}: expected '${reason}', got '${result.reason}': ${result.message}`);
}

export function skillContent(name: string, body: string): string {
	return `---\nname: ${name}\ndescription: Test skill for the Hermes backend checks.\n---\n# ${name}\n${body}\n`;
}

export function sleep(ms: number): Promise<void> {
	return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

export type HomeOptions = {
	profiles?: string[];
	plugin?: boolean;
	memory?: "mnemosyne" | "none";
	embeddingsOff?: boolean;
	mnemosyneConfig?: string;
	models?: boolean;
	extraConfig?: string | ((profile: string) => string);
};

export type TestHome = { root: string; profiles: Record<string, string> };

function profileConfig(provider: string, extra: string): string {
	const lines = [
		"plugins:",
		"  enabled: [pi-roam-bridge]",
		"model:",
		"  provider: custom",
		"  base_url: http://127.0.0.1:18081/v1",
		"  api_key: throwaway",
		"  default: fake-model",
		"  context_length: 128000",
		"curator:",
		"  enabled: false",
		"auxiliary:",
		"  background_review:",
		"    enabled: false",
		"  title_generation:",
		"    enabled: false",
		"",
	];
	if (provider === "mnemosyne") lines.push("memory:", "  provider: mnemosyne", "");
	if (extra) lines.push(...extra.split("\n"));
	return `${lines.join("\n").trimEnd()}\n`;
}

function copyDirFiles(source: string, target: string): void {
	mkdirSync(target, { recursive: true, mode: 0o700 });
	for (const name of ["plugin.yaml", "__init__.py"]) {
		copyFileSync(join(source, name), join(target, name));
	}
}

/** Makes a fresh Hermes home with the companion installed (invented data, fresh folders under `scratch`). */
export function makeHome(scratch: string, name: string, options: HomeOptions = {}): TestHome {
	const root = join(scratch, name);
	const profiles: Record<string, string> = { default: root };
	mkdirSync(root, { recursive: true, mode: 0o700 });
	for (const named of options.profiles ?? []) {
		const directory = join(root, "profiles", named);
		profiles[named] = directory;
		mkdirSync(directory, { recursive: true, mode: 0o700 });
	}
	const provider = options.memory === "mnemosyne" ? "mnemosyne" : "none";
	for (const [profile, directory] of Object.entries(profiles)) {
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		const extra =
			typeof options.extraConfig === "function" ? options.extraConfig(profile) : (options.extraConfig ?? "");
		writeFileSync(join(directory, "config.yaml"), profileConfig(provider, extra));
		if (options.plugin !== false) {
			copyDirFiles(COMPANION_DIR, join(directory, "plugins", "pi-roam-bridge"));
		}
		if (provider === "mnemosyne") {
			const target = join(directory, "plugins", "mnemosyne");
			mkdirSync(target, { recursive: true, mode: 0o700 });
			for (const file of [
				"__init__.py",
				"_mnemosyne_bootstrap.py",
				"cli.py",
				"plugin.yaml",
				"mnemosyne-wrapper.json",
			]) {
				copyFileSync(join(MNEMOSYNE_TEMPLATE, file), join(target, file));
			}
			mkdirSync(join(directory, "mnemosyne"), { recursive: true, mode: 0o700 });
			if (options.mnemosyneConfig !== undefined) {
				writeFileSync(join(directory, "mnemosyne", "config.yaml"), options.mnemosyneConfig);
			} else if (options.embeddingsOff !== false) {
				writeFileSync(join(directory, "mnemosyne", "config.yaml"), "embeddings_off: true\n");
			}
			if (options.models === true) {
				mkdirSync(join(directory, "cache"), { recursive: true, mode: 0o700 });
				symlinkSync(FASTEMBED_MOUNT, join(directory, "cache", "fastembed"));
			}
		}
	}
	return { root, profiles };
}

export function removeHome(home: TestHome | undefined): void {
	if (home !== undefined) rmSync(home.root, { recursive: true, force: true });
}

export type RunResult = { status: number | null; stdout: string; stderr: string; output: string };

export function runHermes(args: string[], env: HermesEnv, timeoutMs = 120_000): RunResult {
	const fullEnv: Record<string, string> = {
		HOME: env.HOME,
		PATH: env.PATH,
		PYTHONDONTWRITEBYTECODE: "1",
		LANG: "C.UTF-8",
	};
	if (env.HERMES_HOME) fullEnv.HERMES_HOME = env.HERMES_HOME;
	const proc = spawnSync(hermesPython(), [hermesHomePath(), ...args], {
		env: fullEnv,
		encoding: "utf8",
		timeout: timeoutMs,
		cwd: env.HOME,
	});
	const stdout = proc.stdout ?? "";
	const stderr = proc.stderr ?? "";
	return { status: proc.status, stdout, stderr, output: `${stdout}\n${stderr}` };
}

export function writeScript(path: string, content: string): string {
	writeFileSync(path, content);
	chmodSync(path, 0o755);
	return path;
}

// ---- gateway helpers (the sandbox gateway on loopback) ---------------------------------

function apiKey(): string {
	return readFileSync(join(PROOF, "api_key"), "utf8").trim();
}

export type GwReply = {
	status: number;
	text: string;
	json: unknown;
	sessionId: string | null;
	started: number;
	ended: number;
};

export async function gwChat(content: string, timeoutMs = 120_000): Promise<GwReply> {
	const started = Date.now();
	const res = await fetch("http://127.0.0.1:8642/v1/chat/completions", {
		method: "POST",
		headers: { Authorization: `Bearer ${apiKey()}`, "Content-Type": "application/json" },
		body: JSON.stringify({ model: "hermes-agent", messages: [{ role: "user", content }] }),
		signal: AbortSignal.timeout(timeoutMs),
	});
	const text = await res.text();
	let json: unknown = null;
	try {
		json = JSON.parse(text);
	} catch {
		/* keep text */
	}
	return {
		status: res.status,
		text,
		json,
		sessionId: res.headers.get("x-hermes-session-id"),
		started,
		ended: Date.now(),
	};
}

export function scriptMessage(calls: Array<{ name: string; arguments: unknown }>): string {
	return `GW_SCRIPT ${JSON.stringify({ calls })}`;
}

function readJsonLines(file: string): Array<Record<string, unknown>> {
	try {
		return readFileSync(file, "utf8")
			.split("\n")
			.filter((line) => line.trim() !== "")
			.map((line) => {
				try {
					return JSON.parse(line) as Record<string, unknown>;
				} catch {
					return {};
				}
			});
	} catch {
		return [];
	}
}

export function contentOf(message: unknown): string {
	const record = message as { content?: unknown } | null;
	const content = record?.content;
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content
			.map((part) => (typeof (part as { text?: unknown })?.text === "string" ? (part as { text: string }).text : ""))
			.join("\n");
	}
	return "";
}

export function modelRequests(): Array<Record<string, unknown>> {
	return readJsonLines(MODEL_REQUESTS);
}

export function requestsWithMarker(marker: string): Array<Record<string, unknown>> {
	return modelRequests().filter((request) => {
		const messages = request.messages;
		if (!Array.isArray(messages)) return false;
		return messages.some(
			(message: unknown) => (message as { role?: unknown })?.role === "user" && contentOf(message).includes(marker),
		);
	});
}

export function toolResultsForMarker(marker: string): string[] {
	const out = new Set<string>();
	for (const request of requestsWithMarker(marker)) {
		const messages = request.messages;
		if (!Array.isArray(messages)) continue;
		for (const message of messages) {
			if ((message as { role?: unknown })?.role === "tool") out.add(contentOf(message));
		}
	}
	return [...out];
}

export function toolResultOk(text: string): boolean | null {
	try {
		const parsed = JSON.parse(text) as Record<string, unknown>;
		if (parsed && typeof parsed === "object") {
			if (parsed.success === true) return true;
			if (parsed.success === false) return false;
			if (typeof parsed.error === "string" && !parsed.operations_applied) return false;
		}
	} catch {
		/* not JSON */
	}
	if (/"success"\s*:\s*true/.test(text)) return true;
	return text.trim() ? false : null;
}

export function eventCount(): number {
	return readJsonLines(MODEL_EVENTS).length;
}

export async function waitForScriptEvent(before: number, timeoutMs = 15_000): Promise<Record<string, unknown>> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const lines = readJsonLines(MODEL_EVENTS);
		if (lines.length > before) {
			const ev = lines[lines.length - 1];
			if (ev && ev.kind === "scripted") return ev;
		}
		await sleep(4);
	}
	throw new Error("the fake model did not receive the scripted gateway request");
}

export async function clearMemory(conn: Connection): Promise<void> {
	for (let round = 0; round < 30; round++) {
		const read = expectOk(await conn.memory.read(), "memory.read");
		const target = read.targets.find((entry) => entry.target === "memory");
		if (target === undefined || target.entries.length === 0) return;
		for (const entry of target.entries) {
			const result = await conn.memory.change("memory", [{ do: "remove", old: entry }], "agent");
			if (!result.ok) throw new Error(`clear memory remove failed: ${result.reason}: ${result.message}`);
		}
	}
	throw new Error("could not clear memory");
}
