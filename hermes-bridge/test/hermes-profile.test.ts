// Profile discovery: `listProfiles()` from `hermes profile list`, `suggestProfile(folder)` from Hermes projects
// (same folder, folder inside a project, two profiles, none, unreadable output, one bad profile skipped, overall
// time budget, a command whose child holds stdout), and B10: `hermes plugins validate` passes and names exactly the
// two internal imports.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { listProfiles, suggestProfile } from "../plugin/backends/index.ts";
import {
	COMPANION_DIR,
	hermesPython,
	makeHome,
	removeHome,
	runHermes,
	SKIP_OUTSIDE_SANDBOX,
	sandboxEnv,
	sleep,
	type TestHome,
	uniqueTag,
	writeScript,
} from "./hermes-util.ts";

const scratch = mkdtempSync(join(tmpdir(), "hermes-profile-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function readPid(file: string): number | null {
	try {
		const value = Number(readFileSync(file, "utf8").trim());
		return Number.isInteger(value) && value > 0 ? value : null;
	} catch {
		return null;
	}
}

async function waitPidGone(pid: number, timeoutMs = 3000): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (!existsSync(`/proc/${pid}`)) return true;
		await sleep(20);
	}
	return !existsSync(`/proc/${pid}`);
}

function killLeftover(file: string): void {
	const pid = readPid(file);
	if (pid !== null && existsSync(`/proc/${pid}`)) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			/* already gone */
		}
	}
}

describe("Hermes profiles, the profile suggestion and the companion validation", { skip: SKIP_OUTSIDE_SANDBOX }, () => {
	it("lists the default and the named profiles from hermes profile list", async () => {
		let home: TestHome | undefined;
		try {
			home = makeHome(scratch, "list-home", { profiles: ["second", "other", "long-profile-name-abc"] });
			const result = await listProfiles({ env: sandboxEnv(home.root) });
			assert.equal(result.problem, null, `problem: ${result.problem}`);
			assert.deepEqual([...result.profiles].sort(), ["default", "long-profile-name-abc", "other", "second"]);
		} finally {
			removeHome(home);
		}
	});

	it("reports a missing hermes command and suggests nothing", async () => {
		const emptyBin = join(scratch, `empty-${uniqueTag()}`);
		mkdirSync(emptyBin, { recursive: true });
		const env = { HOME: "/proof", PATH: emptyBin };
		const listed = await listProfiles({ env });
		assert.deepEqual(listed.profiles, []);
		assert.ok(listed.problem !== null, "a missing hermes command should report a problem");
		assert.deepEqual(await suggestProfile(join(scratch, "nowhere"), { env }), []);
	});

	it("suggests the profile by project folder, inside a project, two profiles, none and unreadable output", async () => {
		let home: TestHome | undefined;
		try {
			home = makeHome(scratch, "suggest-home", { profiles: ["other"] });
			const env = sandboxEnv(home.root);
			const projectDir = join(scratch, `project-${uniqueTag()}`);
			const insideDir = join(projectDir, "sub", "deep");
			mkdirSync(insideDir, { recursive: true });

			const createdDefault = runHermes(["project", "create", "Project A", projectDir, "--slug", "proj-a"], env);
			assert.equal(createdDefault.status, 0, `project create failed: ${createdDefault.output.slice(0, 300)}`);
			assert.deepEqual(await suggestProfile(projectDir, { env }), ["default"]);
			assert.deepEqual(await suggestProfile(insideDir, { env }), ["default"]);

			const createdOther = runHermes(
				["-p", "other", "project", "create", "Other A", projectDir, "--slug", "other-a"],
				env,
			);
			assert.equal(createdOther.status, 0, `named project create failed: ${createdOther.output.slice(0, 300)}`);
			assert.deepEqual(await suggestProfile(projectDir, { env }), ["default", "other"]);

			const unmatched = join(scratch, `unmatched-${uniqueTag()}`);
			mkdirSync(unmatched, { recursive: true });
			assert.deepEqual(await suggestProfile(unmatched, { env }), []);

			const fake = writeScript(
				join(scratch, `fake-hermes-${uniqueTag()}`),
				"#!/bin/sh\nprintf 'this is not a profile table\\nsecond line\\n'\n",
			);
			assert.deepEqual(await suggestProfile(projectDir, { env, hermes: fake }), []);
			const unreadable = await listProfiles({ env, hermes: fake });
			assert.deepEqual(unreadable.profiles, []);
			assert.ok(unreadable.problem !== null, "unreadable output should report a problem");
		} finally {
			removeHome(home);
		}
	});

	it("skips a failing profile and keeps the matches of the readable ones", async () => {
		const projectDir = join(scratch, `bad-profile-project-${uniqueTag()}`);
		mkdirSync(projectDir, { recursive: true });
		const table = [
			" Profile          Model                        Gateway      Alias        Distribution",
			" ───────────────    ───────────────────────────    ───────────    ───────────    ────────────────────",
			"  badlist         fake-model                   stopped      —            —",
			"  good            fake-model                   stopped      —            —",
			"  badshow         fake-model                   stopped      —            —",
			"  nomatch         fake-model                   stopped      —            —",
			"",
		].join("\n");
		const show = `proj-a  [p_123]\n  name: Project A\n  primary: ${projectDir}\n  folders:\n    * ${projectDir}\n`;
		const script = [
			`#!${hermesPython()}`,
			"import sys",
			"args = ' '.join(sys.argv[1:])",
			"if args == 'profile list':",
			`    sys.stdout.write(${JSON.stringify(table)})`,
			"elif args == '-p badlist project list':",
			"    sys.stdout.write('this is not a project list\\n')",
			"elif args == '-p good project list':",
			"    sys.stdout.write('* proj-a                 Project A  [1 folder(s)]\\n')",
			"elif args == '-p good project show proj-a':",
			`    sys.stdout.write(${JSON.stringify(show)})`,
			"elif args == '-p badshow project list':",
			"    sys.stdout.write('* proj-b                 Project B  [1 folder(s)]\\n')",
			"elif args == '-p badshow project show proj-b':",
			"    sys.stdout.write('not a project show\\n')",
			"elif args == '-p nomatch project list':",
			"    sys.stdout.write('No projects yet. Create one with `hermes project create <name>`.\\n')",
			"else:",
			"    sys.exit(4)",
		].join("\n");
		const fake = writeScript(join(scratch, `fake-bad-profile-${uniqueTag()}`), `${script}\n`);
		const env = { HOME: "/proof", PATH: "/usr/bin:/bin" };
		assert.deepEqual(await suggestProfile(projectDir, { env, hermes: fake }), ["good"]);
	});

	it("returns the matches found within the overall time budget", async () => {
		const projectDir = join(scratch, `budget-project-${uniqueTag()}`);
		mkdirSync(projectDir, { recursive: true });
		const table = [
			" Profile          Model                        Gateway      Alias        Distribution",
			" ───────────────    ───────────────────────────    ───────────    ───────────    ────────────────────",
			"  good            fake-model                   stopped      —            —",
			"  slow            fake-model                   stopped      —            —",
			"",
		].join("\n");
		const show = `proj-a  [p_123]\n  name: Project A\n  primary: ${projectDir}\n  folders:\n    * ${projectDir}\n`;
		const script = [
			`#!${hermesPython()}`,
			"import sys, time",
			"args = ' '.join(sys.argv[1:])",
			"if args == 'profile list':",
			`    sys.stdout.write(${JSON.stringify(table)})`,
			"elif args == '-p good project list':",
			"    sys.stdout.write('* proj-a                 Project A  [1 folder(s)]\\n')",
			"elif args == '-p good project show proj-a':",
			`    sys.stdout.write(${JSON.stringify(show)})`,
			"elif args == '-p slow project list':",
			"    time.sleep(5)",
			"else:",
			"    sys.exit(4)",
		].join("\n");
		const fake = writeScript(join(scratch, `fake-budget-${uniqueTag()}`), `${script}\n`);
		const env = { HOME: "/proof", PATH: "/usr/bin:/bin" };
		const started = Date.now();
		const result = await suggestProfile(projectDir, { env, hermes: fake, budgetMs: 600, timeoutMs: 5000 });
		const elapsed = Date.now() - started;
		assert.deepEqual(result, ["good"]);
		assert.ok(elapsed < 2000, `suggestProfile ignored the budget and took ${elapsed} ms`);
	});

	it("kills a command's group and returns when a child holds stdout after the command exits", async () => {
		const pidFile = join(scratch, `hold-stdout-exit-${uniqueTag()}.pid`);
		const table = [
			" Profile          Model                        Gateway      Alias        Distribution",
			" ───────────────    ───────────────────────────    ───────────    ───────────    ────────────────────",
			"  default         fake-model                   stopped      —            —",
			"",
		].join("\n");
		const script = [
			`#!${hermesPython()}`,
			"import subprocess, sys",
			'child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(4)"])',
			`with open(${JSON.stringify(pidFile)}, "w", encoding="utf-8") as f:`,
			"    f.write(str(child.pid))",
			`sys.stdout.write(${JSON.stringify(table)})`,
			"sys.stdout.flush()",
		].join("\n");
		const fake = writeScript(join(scratch, `fake-hold-exit-${uniqueTag()}`), `${script}\n`);
		const env = { HOME: "/proof", PATH: "/usr/bin:/bin" };
		try {
			const started = Date.now();
			const result = await listProfiles({ env, hermes: fake, timeoutMs: 5000 });
			const elapsed = Date.now() - started;
			assert.equal(result.problem, null, `problem: ${result.problem}`);
			assert.deepEqual(result.profiles, ["default"]);
			assert.ok(elapsed < 2000, `listProfiles waited ${elapsed} ms for a child holding stdout`);
			const pid = readPid(pidFile);
			assert.ok(pid !== null, "fake command did not write its child pid");
			assert.ok(await waitPidGone(pid), "the child holding stdout was left running");
		} finally {
			killLeftover(pidFile);
		}
	});

	it("kills a command's group and settles on the timer when a child holds stdout", async () => {
		const pidFile = join(scratch, `hold-stdout-timeout-${uniqueTag()}.pid`);
		const script = [
			`#!${hermesPython()}`,
			"import subprocess, sys, time",
			'child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(4)"])',
			`with open(${JSON.stringify(pidFile)}, "w", encoding="utf-8") as f:`,
			"    f.write(str(child.pid))",
			"time.sleep(20)",
		].join("\n");
		const fake = writeScript(join(scratch, `fake-hold-timeout-${uniqueTag()}`), `${script}\n`);
		const env = { HOME: "/proof", PATH: "/usr/bin:/bin" };
		try {
			const started = Date.now();
			const result = await suggestProfile(join(scratch, "anywhere"), {
				env,
				hermes: fake,
				budgetMs: 600,
				timeoutMs: 600,
			});
			const elapsed = Date.now() - started;
			assert.deepEqual(result, []);
			assert.ok(elapsed < 2000, `suggestProfile hung ${elapsed} ms past its budget for a child holding stdout`);
			const pid = readPid(pidFile);
			assert.ok(pid !== null, "fake command did not write its child pid");
			assert.ok(await waitPidGone(pid), "the child holding stdout was left running");
		} finally {
			killLeftover(pidFile);
		}
	});

	it("B10: hermes plugins validate passes and names exactly the internal imports", () => {
		const env = sandboxEnv("/proof/.hermes");
		const directory = COMPANION_DIR.replace(/\/+$/, "");
		const result = runHermes(["plugins", "validate", directory], env);
		assert.equal(result.status, 0, `validate exit ${result.status}: ${result.output.slice(0, 500)}`);
		assert.ok(result.output.includes("Validation passed"), "validate did not print Validation passed");
		const targets = [...result.output.matchAll(/\S+\.py:\d+ ([A-Za-z0-9_.]+)/g)]
			.map((match) => match[1].replace(/[.,;:]+$/, ""))
			.sort();
		const unique = [...new Set(targets)].sort();
		assert.deepEqual(unique, [
			"agent.background_review",
			"agent.prompt_builder.SKILLS_GUIDANCE",
			"plugins.memory.load_memory_provider",
			"tools.memory_tool.load_on_disk_store",
			"tools.skill_usage",
		]);
	});
});
