// Hermes profiles and the profile suggestion for a folder (docs/design.md, "Suggesting a profile"). The commands print
// text, not JSON, so parsing is strict; one unreadable profile is skipped and the whole scan has a time budget.

import { type ChildProcess, spawn } from "node:child_process";
import { isAbsolute, resolve, sep } from "node:path";
import { type HermesEnv, isValidProfileName, resolveHermesEnv, resolveHermesExecutable } from "./hermes.ts";

/** The profiles Hermes knows and why there are none (problem is null when the command was read). */
export type ProfilesResult = { profiles: string[]; problem: string | null };

export type ProfileQueryOptions = {
	env?: HermesEnv;
	hermes?: string;
	/** Timeout of each Hermes command; 15 s when left out. */
	timeoutMs?: number;
	/** Overall time budget of `suggestProfile`; 10 s when left out. */
	budgetMs?: number;
};

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_BUDGET_MS = 10_000;
const PROFILE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const PROJECT_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

type RunResult = { ok: boolean; stdout: string };

const EXIT_DRAIN_MS = 100;

function killChildGroup(child: ChildProcess): void {
	const pid = child.pid;
	if (pid === undefined) return;
	try {
		process.kill(-pid, "SIGKILL");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ESRCH") {
			try {
				child.kill("SIGKILL");
			} catch {
				/* already gone */
			}
		}
	}
}

function runHermes(executable: string, args: string[], env: HermesEnv, timeoutMs: number): Promise<RunResult> {
	const childEnv: Record<string, string> = { HOME: env.HOME, PATH: env.PATH };
	if (env.HERMES_HOME) childEnv.HERMES_HOME = env.HERMES_HOME;
	return new Promise<RunResult>((resolvePromise) => {
		let stdout = "";
		let timedOut = false;
		let settled = false;
		let timer: ReturnType<typeof setTimeout> | null = null;
		let drainTimer: ReturnType<typeof setTimeout> | null = null;
		const finish = (result: RunResult) => {
			if (settled) return;
			settled = true;
			if (timer !== null) clearTimeout(timer);
			if (drainTimer !== null) clearTimeout(drainTimer);
			resolvePromise(result);
		};
		let child: ChildProcess;
		try {
			child = spawn(executable, args, {
				cwd: env.HOME,
				env: childEnv,
				stdio: ["ignore", "pipe", "ignore"],
				detached: true,
			});
		} catch {
			finish({ ok: false, stdout });
			return;
		}
		timer = setTimeout(() => {
			timedOut = true;
			killChildGroup(child);
			finish({ ok: false, stdout });
		}, timeoutMs);
		timer.unref?.();
		child.stdout?.on("data", (chunk: Buffer | string) => {
			stdout += String(chunk);
		});
		child.on("error", () => {
			finish({ ok: false, stdout });
		});
		child.on("exit", (code) => {
			if (settled) return;
			killChildGroup(child);
			drainTimer = setTimeout(() => finish({ ok: code === 0 && !timedOut, stdout }), EXIT_DRAIN_MS);
			drainTimer.unref?.();
		});
		child.on("close", (code) => {
			finish({ ok: code === 0 && !timedOut, stdout });
		});
	});
}

/** Reads `hermes profile list`; null when the output is not the table it prints. */
function parseProfileList(output: string): string[] | null {
	const trimmed = output.trim();
	if (trimmed === "") return null;
	if (/^No profiles found\.?$/.test(trimmed)) return [];
	const lines = output.split(/\r?\n/);
	const headerIndex = lines.findIndex((line) => /\bProfile\b/.test(line) && /\bModel\b/.test(line));
	if (headerIndex < 0) return null;
	const gatewayColumn = lines[headerIndex].indexOf("Gateway");
	if (gatewayColumn < 0) return null;
	let index = headerIndex + 1;
	if (index >= lines.length || !/[─-]{3,}/.test(lines[index])) return null;
	const profiles: string[] = [];
	for (index++; index < lines.length; index++) {
		const line = lines[index];
		if (line.trim() === "") break;
		if (/delete incomplete/i.test(line)) continue;
		if (!line.startsWith(" ")) return null;
		const match = /\s(running|stopped)\s/.exec(line.slice(gatewayColumn - 1));
		if (!match) return null;
		const gatewayStart = gatewayColumn - 1 + match.index + 1;
		const label = line.slice(2, gatewayStart - 30).trim();
		if (label === "") return null;
		const display = /^(.*) \(([^()]+)\)$/.exec(label);
		const name = (display ? display[2] : label).trim();
		if (!PROFILE_ID.test(name)) return null;
		profiles.push(name);
	}
	return profiles;
}

/** Reads `hermes -p <profile> project list`; null when the output cannot be read. */
function parseProjectList(output: string): string[] | null {
	const trimmed = output.trim();
	if (trimmed === "") return null;
	if (trimmed.startsWith("No projects yet.")) return [];
	const slugs: string[] = [];
	for (const raw of output.split(/\r?\n/)) {
		if (raw.trim() === "") continue;
		const match = /^[* ] (\S+)/.exec(raw);
		if (!match || !PROJECT_SLUG.test(match[1])) return null;
		slugs.push(match[1]);
	}
	return slugs;
}

/** Reads `hermes -p <profile> project show <slug>`; null when the output cannot be read. */
function parseProjectShow(output: string): string[] | null {
	const trimmed = output.trim();
	if (trimmed === "") return null;
	const lines = trimmed.split(/\r?\n/);
	const first = lines.findIndex((line) => line.trim() !== "");
	if (first < 0) return null;
	if (!/^\S+\s+\[[^\]]+\](?: \(archived\))?$/.test(lines[first].trim())) return null;
	const foldersIndex = lines.findIndex((line, index) => index > first && /^\s+folders:\s*$/.test(line));
	if (foldersIndex < 0) return [];
	const folders: string[] = [];
	for (let index = foldersIndex + 1; index < lines.length; index++) {
		const raw = lines[index];
		if (raw.trim() === "") continue;
		if (!/^\s+/.test(raw)) return null;
		let entry = raw.trim();
		if (entry.startsWith("* ")) entry = entry.slice(2).trim();
		const withLabel = /^(.*) \([^()]*\)$/.exec(entry);
		if (withLabel) entry = withLabel[1].trim();
		if (entry === "") return null;
		folders.push(entry);
	}
	return folders;
}

/** The profiles from `hermes profile list`, with the server's environment and hermes command. */
export async function listProfiles(options: ProfileQueryOptions = {}): Promise<ProfilesResult> {
	const env = resolveHermesEnv(options.env);
	const executable = resolveHermesExecutable(env, options.hermes);
	if (executable === undefined) return { profiles: [], problem: "the hermes command was not found" };
	const result = await runHermes(executable, ["profile", "list"], env, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
	if (!result.ok) return { profiles: [], problem: "hermes profile list failed" };
	const profiles = parseProfileList(result.stdout);
	if (profiles === null) return { profiles: [], problem: "the output of hermes profile list could not be read" };
	return { profiles, problem: null };
}

async function runProjectCmd(
	executable: string,
	profile: string,
	subcommand: string[],
	env: HermesEnv,
	timeoutMs: number,
): Promise<string | null> {
	if (!isValidProfileName(profile)) return null;
	const result = await runHermes(executable, ["-p", profile, "project", ...subcommand], env, timeoutMs);
	return result.ok ? result.stdout : null;
}

async function listProjects(
	executable: string,
	profile: string,
	env: HermesEnv,
	timeoutMs: number,
): Promise<string[] | null> {
	const output = await runProjectCmd(executable, profile, ["list"], env, timeoutMs);
	return output === null ? null : parseProjectList(output);
}

async function projectFolders(
	executable: string,
	profile: string,
	slug: string,
	env: HermesEnv,
	timeoutMs: number,
): Promise<string[] | null> {
	if (!PROJECT_SLUG.test(slug)) return null;
	const output = await runProjectCmd(executable, profile, ["show", slug], env, timeoutMs);
	return output === null ? null : parseProjectShow(output);
}

/**
 * The profiles whose Hermes project has a folder equal to `folder` or containing it; the closest folder wins and
 * several profiles sharing it are all returned. A profile whose commands fail or cannot be read is skipped; the
 * whole scan stops at the time budget. No profile, no match or unreadable output gives an empty list.
 */
export async function suggestProfile(folder: string, options: ProfileQueryOptions = {}): Promise<string[]> {
	const env = resolveHermesEnv(options.env);
	const executable = resolveHermesExecutable(env, options.hermes);
	if (executable === undefined) return [];
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	const deadline = Date.now() + (options.budgetMs ?? DEFAULT_BUDGET_MS);
	const remaining = () => deadline - Date.now();
	const firstMs = Math.min(timeoutMs, remaining());
	if (firstMs <= 0) return [];
	const listed = await runHermes(executable, ["profile", "list"], env, firstMs);
	if (!listed.ok) return [];
	const profiles = parseProfileList(listed.stdout);
	if (profiles === null || profiles.length === 0) return [];
	const target = resolve(folder);
	const best = new Map<string, number>();
	for (const profile of profiles) {
		const profileBudget = remaining();
		if (profileBudget <= 0) break;
		if (!isValidProfileName(profile)) continue;
		const slugs = await listProjects(executable, profile, env, Math.min(timeoutMs, profileBudget));
		if (slugs === null) continue;
		let profileBest = -1;
		let profileBad = false;
		for (const slug of slugs) {
			const slugBudget = remaining();
			if (slugBudget <= 0) {
				profileBad = true;
				break;
			}
			const folders = await projectFolders(executable, profile, slug, env, Math.min(timeoutMs, slugBudget));
			if (folders === null) {
				profileBad = true;
				break;
			}
			for (const raw of folders) {
				if (!isAbsolute(raw)) continue;
				const projectFolder = resolve(raw);
				const contains =
					target === projectFolder ||
					target.startsWith(projectFolder.endsWith(sep) ? projectFolder : projectFolder + sep);
				if (contains && projectFolder.length > profileBest) profileBest = projectFolder.length;
			}
		}
		if (!profileBad && profileBest >= 0) best.set(profile, profileBest);
	}
	if (best.size === 0) return [];
	let closest = -1;
	for (const length of best.values()) {
		if (length > closest) closest = length;
	}
	return [...best.entries()]
		.filter(([, length]) => length === closest)
		.map(([profile]) => profile)
		.sort();
}
