// The follower on its own, without going through a server's Planning: what it reads and tells, that it ends up
// with what a fresh read finds, and how it treats a watcher that fails to start.
import assert from "node:assert/strict";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { ProjectRead } from "../contract.ts";
import { followProject } from "../follow-project.ts";
import { nothingKnown, readProject } from "../reader.ts";
import { put, ready, run, startProjectServer } from "./setup.ts";

let base: string;
let repo: string;
let close: (() => Promise<void>) | undefined;

before(async () => {
	({ base, repo, close } = await startProjectServer());
});

after(async () => {
	await close?.();
});

it("reads only what changed, tells only what differs, and keeps up with a steady stream of changes", async () => {
	const programs: string[] = [];
	const real = new NodeExecutionEnv({ cwd: base });
	const env = new Proxy(real, {
		get: (on, name) => {
			const value = Reflect.get(on, name);
			if (typeof value !== "function") return value;
			return (...args: unknown[]) => {
				if (name === "exec") programs.push((args[0] as string[]).slice(0, 2).join(" "));
				return value.apply(on, args);
			};
		},
	});
	const told: ProjectRead[] = [];
	const following = await followProject(
		{
			reach: async () => ({ env, home: "/nobody" }),
			folder: repo,
			allowed: () => true,
			tell: (read) => told.push(read),
		},
		context,
	);
	const settled = () => new Promise((resolve) => setTimeout(resolve, 150));
	try {
		await settled();
		assert.equal(told.length, 1, "the read after the watchers started found the same");
		programs.length = 0;
		// The main folder's copy is behind the worktree's: nobody is shown it.
		const behind = "openspec/changes/dev-2-pay/tasks.md";
		await put(repo, { [behind]: "## 1. All\n- [ ] a\n- [ ] b2\n" });
		await settled();
		assert.equal(told.length, 1);
		assert.deepEqual(programs, [], "no openspec, no git for a file's change");
		// Saved every 10 ms until a read gets through while they still change (capped so a stuck follower fails).
		for (let saved = 0; saved < 100 && told.length === 1; saved++) {
			await put(repo, { "openspec/changes/dev-1-login/notes.md": `${saved}` });
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
		assert.ok(told.length > 1, "told while the files still change");
	} finally {
		await following.stop();
		await rm(join(repo, "openspec/changes/dev-1-login/notes.md"));
		run(repo, "git", "checkout", "-q", "--", "openspec");
	}
});

it("ends up with what a fresh read finds, whatever changed", async () => {
	// Below a folder named as OpenSpec's own, which is no reason to miss anything.
	const at = join(base, "openspec/yard");
	const tree = join(at, ".worktrees/dev-7-fence");
	const change = (name: string) => `openspec/changes/${name}`;
	await put(at, { "README.md": "# Yard\n", ".gitignore": ".worktrees/\n" });
	run(at, "git", "init", "-q", "-b", "main");
	run(at, "git", "add", "-A");
	run(at, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "start");
	const real = new NodeExecutionEnv({ cwd: base });
	const options = () => ({ home: "/nobody", allowed: () => true, known: nothingKnown() });
	const follow = async (folder: string) => {
		const heard: { last?: ProjectRead } = {};
		const following = await followProject(
			{
				reach: async () => ({ env: real, home: "/nobody" }),
				folder,
				allowed: () => true,
				tell: (read) => {
					heard.last = read;
				},
			},
			context,
		);
		return { heard, following };
	};
	const main = await follow(at);
	let linked: Awaited<ReturnType<typeof follow>> | undefined;
	const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
	/** Does `what`, then waits for the followers to say what a read from nothing says. */
	const same = async (name: string, what: () => Promise<unknown> | unknown) => {
		await what();
		// The two folders' fresh reads run side by side; each still retries until its follower has caught up.
		const targets = [[at, main] as const, ...(linked === undefined ? [] : [[tree, linked] as const])];
		await Promise.all(
			targets.map(async ([folder, one]) => {
				let fresh: ProjectRead | undefined;
				for (let tries = 0; tries < 25; tries++) {
					await pause(40);
					fresh = (await readProject(real, folder, options(), context)).read;
					if (JSON.stringify(one.heard.last) === JSON.stringify(fresh)) break;
				}
				assert.deepEqual(one.heard.last, fresh, `${name} (${folder === at ? "main folder" : "worktree"})`);
			}),
		);
	};
	try {
		await same("only the folder", () => mkdir(join(at, "openspec")));
		await pause(60);
		await same("a first change, no config", () => put(at, { [`${change("a")}/proposal.md`]: "# A\n" }));
		assert.ok(main.heard.last !== undefined && ready(main.heard.last) && main.heard.last.changes.length === 1);
		await same("a config", () => put(at, { "openspec/config.yaml": "schema: spec-driven\n" }));
		await same("a spec named archive", () => put(at, { "openspec/specs/archive/spec.md": "# one\n" }));
		await same("it edited", () => put(at, { "openspec/specs/archive/spec.md": "# one, longer\n" }));
		await same("a folder named archive in a change", () => put(at, { [`${change("a")}/archive/old.md`]: "old\n" }));
		await same("a file in it edited", () => put(at, { [`${change("a")}/archive/old.md`]: "older\n" }));
		await same("an archive folder", () => mkdir(join(at, change("archive/2026-01-01-b")), { recursive: true }));
		await pause(60);
		await same("its tasks later", () =>
			put(at, { [`${change("archive/2026-01-01-b")}/tasks.md`]: "- [x] a\n- [ ] b\n" }),
		);
		await same("them edited", () =>
			put(at, { [`${change("archive/2026-01-01-b")}/tasks.md`]: "- [x] a\n- [x] b\n" }),
		);
		await same("a change renamed", () => rename(join(at, change("a")), join(at, change("dev-7-fence"))));
		await same("a worktree added", () => {
			run(at, "git", "add", "-A");
			run(at, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "more");
			run(at, "git", "worktree", "add", "-q", tree, "-b", "other");
		});
		assert.ok(main.heard.last !== undefined && ready(main.heard.last) && main.heard.last.worktrees === 2);
		const other = join(at, ".worktrees/spare");
		run(at, "git", "worktree", "move", tree, other);
		run(at, "git", "worktree", "move", other, tree);
		linked = await follow(tree);
		await same("another branch there", () => run(tree, "git", "switch", "-q", "-c", "anna/dev-7-fence"));
		await same("a tick there", () => put(tree, { [`${change("dev-7-fence")}/tasks.md`]: "- [x] a\n" }));
		await same("archived there", () =>
			rename(join(tree, change("dev-7-fence")), join(tree, change("archive/2026-01-02-dev-7-fence"))),
		);
		await same("all of it put back", () => {
			run(tree, "git", "clean", "-qfd");
			run(tree, "git", "checkout", "-q", "--", ".");
		});
		await linked.following.stop();
		linked = undefined;
		await same("the worktree gone", () => run(at, "git", "worktree", "remove", "--force", tree));
	} finally {
		await linked?.following.stop();
		await main.following.stop();
	}
});

it("leaves a watcher that can't start alone for a while, whatever else changes", async () => {
	const starts: string[] = [];
	const real = new NodeExecutionEnv({ cwd: base });
	const env = new Proxy(real, {
		get: (on, name) => {
			const value = Reflect.get(on, name);
			if (typeof value !== "function") return value;
			if (name !== "watch") return value.bind(on);
			return async (targets: { path: string }[], ...rest: unknown[]) => {
				const archive = targets[0]!.path.endsWith("/archive");
				starts.push(archive ? "archive" : "other");
				if (archive) return { ok: false, error: new Error("no") };
				return value.call(on, targets, ...rest);
			};
		},
	});
	let told = 0;
	const following = await followProject(
		{ reach: async () => ({ env, home: "/nobody" }), folder: repo, allowed: () => true, tell: () => told++ },
		context,
	);
	try {
		// The whole loop stays well under PI_OPENSPEC_REWATCH_MS, so the failed watcher is not started again.
		for (let saved = 0; saved < 4; saved++) {
			await new Promise((resolve) => setTimeout(resolve, 50));
			await put(repo, { "openspec/changes/dev-1-login/notes.md": `${saved}` });
		}
		for (let waited = 0; waited < 180 && told <= 2; waited += 30) {
			await new Promise((resolve) => setTimeout(resolve, 30));
		}
		assert.ok(told > 2, "the others still follow");
		assert.deepEqual(starts.sort(), ["archive", "other", "other"]);
	} finally {
		await following.stop();
		await rm(join(repo, "openspec/changes/dev-1-login/notes.md"));
	}
});
