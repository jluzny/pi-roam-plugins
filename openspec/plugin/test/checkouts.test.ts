// The project's checkouts, read from a real repository with real `git` and `openspec`: each worktree's own folder
// and which open changes it is for, the main folder, detached ones, an OpenSpec root in a subfolder, what a Read viewer
// may see, and a worktree added later.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { Project, ProjectRead } from "../contract.ts";
import { followProject } from "../follow-project.ts";
import { changesOf } from "../pick.ts";
import { nothingKnown, readProject } from "../reader.ts";

const run = (cwd: string, command: string, ...args: string[]) =>
	execFileSync(command, args, { cwd, stdio: "pipe", env: { ...process.env, OPENSPEC_TELEMETRY: "0" } });

async function put(root: string, files: Readonly<Record<string, string>>): Promise<void> {
	for (const [name, text] of Object.entries(files)) {
		await mkdir(dirname(join(root, name)), { recursive: true });
		await writeFile(join(root, name), text);
	}
}

const ready = (read: ProjectRead): read is Project => read.kind === "ready";

const options = (allowed: (path: string) => boolean = () => true) => ({
	home: "/nobody",
	allowed,
	known: nothingKnown(),
});

let base: string;
let repo: string;
let mono: string;
let env: NodeExecutionEnv;
let far: string;

before(async () => {
	base = await realpath(await mkdtemp(join(tmpdir(), "openspec-checkouts-")));
	repo = join(base, "quay");
	await put(repo, {
		"openspec/config.yaml": "schema: spec-driven\n",
		"openspec/changes/dock-1-gate/proposal.md": "# Gate\n",
		"openspec/changes/dock-2-light/proposal.md": "# Light\n",
		"openspec/changes/dock-3-sign/proposal.md": "# Sign\n",
		"openspec/changes/dock-5-far/proposal.md": "# Far\n",
		"openspec/changes/dock-6-late/proposal.md": "# Late\n",
		".gitignore": ".worktrees/\n",
	});
	run(repo, "git", "init", "-q", "-b", "main");
	run(repo, "git", "add", "-A");
	run(repo, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "start");
	// Named as the change its folder is.
	run(repo, "git", "worktree", "add", "-q", join(repo, ".worktrees/dock-2-light"), "-b", "release-1");
	// Named as the change only its branch is.
	run(repo, "git", "worktree", "add", "-q", join(repo, ".worktrees/light-work"), "-b", "anna/dock-3-sign");
	// A detached one, and one outside the project's folder.
	run(repo, "git", "worktree", "add", "-q", "--detach", join(repo, ".worktrees/deploy"));
	far = join(base, "far-tree");
	run(repo, "git", "worktree", "add", "-q", far, "-b", "far-work/dock-5-far");

	// A repository whose OpenSpec root lies in a subfolder of the worktrees.
	mono = join(base, "mono");
	await put(mono, {
		"code/openspec/config.yaml": "schema: spec-driven\n",
		"code/openspec/changes/mono-1-code/proposal.md": "# Code\n",
		".gitignore": ".worktrees/\n",
	});
	run(mono, "git", "init", "-q", "-b", "main");
	run(mono, "git", "add", "-A");
	run(mono, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "start");
	run(mono, "git", "worktree", "add", "-q", join(mono, ".worktrees/mono-1-code"), "-b", "anna/mono-1-code");

	env = new NodeExecutionEnv({ cwd: base });
});

after(async () => {
	await rm(base, { recursive: true, force: true });
});

describe("which changes a worktree is for (changesOf)", () => {
	it("is none for the main folder, and exact where the folder or branch is a change's name", () => {
		const names = ["dock-42-a", "dock-42-b", "dock-3-sign"];
		assert.deepEqual(changesOf("", "main", names), []);
		assert.deepEqual(changesOf("dock-42-a", "release-1", names), ["dock-42-a"]);
		assert.deepEqual(changesOf("light-work", "anna/dock-3-sign", names), ["dock-3-sign"]);
		assert.deepEqual(changesOf("unrelated", "topic", names), []);
	});

	it("marks all the changes of one issue when no name is exactly the folder or branch", () => {
		const names = ["dock-42-a", "dock-42-b", "dock-3-sign"];
		assert.deepEqual(changesOf("dock-42", "dock-42", names), ["dock-42-a", "dock-42-b"]);
	});
});

describe("a project's checkouts", () => {
	it("gives each worktree's own folder and the changes it is for, the main folder none", async () => {
		const read = (await readProject(env, repo, options(), context)).read;
		assert.ok(ready(read));
		const by = new Map(read.checkouts?.map((checkout) => [checkout.folder, checkout.changes]));
		assert.deepEqual(by.get(repo), []);
		assert.deepEqual(by.get(join(repo, ".worktrees/dock-2-light")), ["dock-2-light"]);
		assert.deepEqual(by.get(join(repo, ".worktrees/light-work")), ["dock-3-sign"]);
		assert.deepEqual(by.get(far), ["dock-5-far"]);
		// A linked worktree also carries its folder's name and branch; the main folder is nobody's worktree.
		const named = new Map(read.checkouts?.map((checkout) => [checkout.folder, [checkout.worktree, checkout.branch]]));
		assert.deepEqual(named.get(repo), [undefined, undefined]);
		assert.deepEqual(named.get(join(repo, ".worktrees/dock-2-light")), ["dock-2-light", "release-1"]);
		assert.deepEqual(named.get(join(repo, ".worktrees/light-work")), ["light-work", "anna/dock-3-sign"]);
	});

	it("leaves out a detached worktree", async () => {
		const read = (await readProject(env, repo, options(), context)).read;
		assert.ok(ready(read));
		const folders = read.checkouts?.map((checkout) => checkout.folder) ?? [];
		assert.ok(!folders.includes(join(repo, ".worktrees/deploy")));
	});

	it("gives a worktree's top when the OpenSpec root is in a subfolder", async () => {
		const read = (await readProject(env, join(mono, "code"), options(), context)).read;
		assert.ok(ready(read));
		const by = new Map(read.checkouts?.map((checkout) => [checkout.folder, checkout.changes]));
		assert.deepEqual(by.get(mono), []);
		assert.deepEqual(by.get(join(mono, ".worktrees/mono-1-code")), ["mono-1-code"]);
		// Not the OpenSpec root inside the subfolder.
		assert.ok(!by.has(join(mono, "code")));
	});

	it("shows a Read viewer only the checkouts in their folders", async () => {
		const inside = (path: string) => path === repo || path.startsWith(`${repo}/`);
		const read = (await readProject(env, repo, options(inside), context)).read;
		assert.ok(ready(read));
		const folders = read.checkouts?.map((checkout) => checkout.folder) ?? [];
		assert.ok(folders.includes(repo));
		assert.ok(folders.includes(join(repo, ".worktrees/light-work")));
		assert.ok(!folders.includes(far));
	});

	it("shows a worktree added later by itself", async () => {
		const heard: { last?: ProjectRead } = {};
		const following = await followProject(
			{
				reach: async () => ({ env, home: "/nobody" }),
				folder: repo,
				allowed: () => true,
				tell: (read) => {
					heard.last = read;
				},
			},
			context,
		);
		const checkoutsOf = (read: ProjectRead | undefined) =>
			read !== undefined && ready(read) ? (read.checkouts ?? []) : [];
		const added = join(repo, ".worktrees/dock-6-late");
		const waitFor = async (what: string, check: () => boolean) => {
			for (let tries = 0; tries < 100; tries++) {
				if (check()) return;
				await new Promise((resolve) => setTimeout(resolve, 200));
			}
			assert.fail(`timed out waiting for ${what}`);
		};
		try {
			await waitFor("the first read", () => checkoutsOf(heard.last).some((one) => one.folder === repo));
			run(repo, "git", "worktree", "add", "-q", added, "-b", "anna/dock-6-late");
			await waitFor("the new worktree", () =>
				checkoutsOf(heard.last).some((one) => one.folder === added && one.changes.includes("dock-6-late")),
			);
		} finally {
			await following.stop();
		}
	});
});
