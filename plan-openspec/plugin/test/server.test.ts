// The plugin on a real server, over a repository made here with a worktree, read with the real `openspec` and `git`:
// what is shown and from which checkout, that it follows the files, who may read what, and that nothing is written.
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, rename, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { BACKGROUND_CONTEXT as context, sessionOf, until, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { type PagePerson, person, refused, type TestServer, within } from "@earendil-works/pi-roam/v1/testing";
import { AllProjects, Pins, type Project, type ProjectRead } from "../contract.ts";
import { nothingKnown, readProject } from "../reader.ts";
import { put, ready, run, startProjectServer } from "./setup.ts";

type Fixture = Awaited<ReturnType<typeof startProjectServer>>;

let t: TestServer;
let owner: PagePerson;
let base: string;
let repo: string;
let worktree: string;
let pi: WorkspaceId;
let home: WorkspaceId;
/** A session of the project, working in its folder. */
let session: WorkspaceId;
let machine: MachineId;
let as: Fixture["as"];
let planning: Fixture["planning"];
let close: Fixture["close"] | undefined;

before(async () => {
	({ t, owner, base, repo, worktree, pi, home, session, machine, as, planning, close } = await startProjectServer());
});

after(async () => {
	await close?.();
});

it("shows each change once, from the checkout that is furthest, with what is written", async () => {
	await as(owner, async (ctx) => {
		const read = (await until((await planning(ctx, repo)).read, ready, within("the project", ctx))) as Project;
		assert.equal(read.name, "shop");
		assert.equal(read.worktrees, 2);
		assert.equal(read.commands, false);
		const rows = read.changes.map(({ name, worktree, done, total }) => [name, worktree, done, total]);
		assert.deepEqual(rows.sort(), [
			["dev-1-login", "", 0, 0],
			["dev-2-pay", "dev-2-pay", 1, 2],
		]);
		const states = (name: string) =>
			read.changes.find((change) => change.name === name)!.artifacts.map(({ id, state }) => `${id}:${state}`);
		assert.deepEqual(states("dev-2-pay"), ["proposal:done", "specs:done", "design:done", "tasks:done"]);
		assert.deepEqual(states("dev-1-login"), ["proposal:empty", "specs:ready", "design:ready", "tasks:blocked"]);
		assert.deepEqual(
			read.archived.map(({ name, date, done, total }) => [name, date, done, total]),
			[["dev-3-gone", "2026-12-01", 1, 2]],
		);
		assert.deepEqual(
			read.specs.map(({ name }) => name),
			["cart"],
		);
	});
});

it("follows the files: a ticked task shows by itself, within 5 seconds", async () => {
	await as(owner, async (ctx) => {
		const ref = await planning(ctx, worktree);
		const done = (read: ProjectRead) => (ready(read) ? read.changes.find(({ own }) => own)?.done : undefined);
		await until(ref.read, (read) => done(read) === 1, within("the first read", ctx));
		const start = performance.now();
		await put(worktree, { "openspec/changes/dev-2-pay/tasks.md": "## 1. All\n- [x] a\n- [x] b\n" });
		await until(ref.read, (read) => done(read) === 2, within("the ticked task", ctx));
		const took = performance.now() - start;
		assert.ok(took < 5_000, `took ${took} ms`);
		await put(worktree, { "openspec/changes/dev-2-pay/tasks.md": "## 1. All\n- [x] a\n- [ ] b\n" });
		await until(ref.read, (read) => done(read) === 1, within("the task open again", ctx));
	});
});

it("leaves out a detached worktree's copy, unless asked from it", async () => {
	const deploy = join(repo, ".worktrees/deploy");
	run(repo, "git", "worktree", "add", "-q", "--detach", deploy);
	try {
		await put(deploy, { "openspec/changes/dev-9-stale/proposal.md": "# Stale\n" });
		await as(owner, async (ctx) => {
			const names = async (folder: string) => {
				const ref = await planning(ctx, folder);
				await ref.refresh(ctx);
				const read = (await until(ref.read, ready, within("the project", ctx))) as Project;
				return read.changes.map(({ name }) => name);
			};
			assert.ok(!(await names(repo)).includes("dev-9-stale"));
			assert.ok((await names(deploy)).includes("dev-9-stale"));
		});
	} finally {
		run(repo, "git", "worktree", "remove", "--force", deploy);
	}
});

it("lists and reads a change's files, checks it, and writes nothing", async () => {
	const before = await everything(repo);
	await as(owner, async (ctx) => {
		const ref = await planning(ctx, repo);
		const path = `${worktree}/openspec/changes/dev-2-pay`;
		const files = await ref.files({ path }, ctx);
		assert.deepEqual([...files].sort(), [
			"design.md",
			"notes/review.txt",
			"proposal.md",
			"specs/pay/spec.md",
			"tasks.md",
		]);
		assert.deepEqual(await ref.text({ path: `${path}/proposal.md` }, ctx), { kind: "text", text: "# Pay\n" });
		assert.equal((await ref.check({ path }, ctx)).valid, true);
		const bad = await ref.check({ path: `${repo}/openspec/changes/dev-1-login` }, ctx);
		assert.equal(bad.valid, false);
		assert.ok(bad.issues.length > 0);
		await ref.refresh(ctx);
	});
	assert.deepEqual(await everything(repo), before);
});

it("reads nothing outside an openspec folder, also through a way back out", async () => {
	await as(owner, async (ctx) => {
		const ref = await planning(ctx, repo);
		await refused(ref.text({ path: `${repo}/secret.txt` }, ctx), "forbidden");
		await refused(ref.text({ path: `${repo}/openspec/../secret.txt` }, ctx), "forbidden");
	});
});

it("says plainly that a folder has none, and why a store can't be read", async () => {
	await as(owner, async (ctx) => {
		const none = await planning(ctx, join(base, "empty"));
		await until(none.read, (read) => read.kind === "none", within("no OpenSpec", ctx));
		const lost = join(base, "lost");
		await put(lost, { "openspec/config.yaml": "store: no-such-store\n" });
		const problem = await until(
			(await planning(ctx, lost)).read,
			(read) => read.kind === "problem",
			within("the problem", ctx),
		);
		assert.match(problem.kind === "problem" ? problem.message : "", /no-such-store/);
	});
});

it("shows a session's Viewer its folders alone, and an outsider nothing", async () => {
	const viewer = await person(t, { name: "Vera", in: [home], role: "viewer" }, context);
	const outsider = await person(t, { name: "Otto" }, context);
	await as(viewer, async (ctx) => {
		const read = (await until(
			(
				await planning(ctx, repo, session)
			).read,
			ready,
			within("the project", ctx),
		)) as Project;
		assert.equal(read.changes.length, 2);
		const elsewhere = await planning(ctx, join(base, "lost"), session);
		await until(elsewhere.read, (now) => now.kind !== "ready", within("nothing outside", ctx));
		await refused(elsewhere.text({ path: join(base, "lost/openspec/config.yaml") }, ctx), "forbidden");
		await refused(ctx.get(AllProjects, { workspace: session, machine }), "forbidden");
	});
	await as(outsider, async (ctx) => {
		await refused(planning(ctx, repo), "forbidden");
		await refused(ctx.get(AllProjects, { workspace: pi, machine }), "forbidden");
	});
});

it("pins changes to a chat for everyone in it, by whoever may write there", async () => {
	const chat = sessionOf(session);
	const pin = { machine, main: repo, folder: worktree, name: "dev-2-pay" };
	const viewer = await person(t, { name: "Vito", in: [home], role: "viewer" }, context);
	const outsider = await person(t, { name: "Olga" }, context);
	await as(owner, async (ctx) => {
		const ref = await ctx.get(Pins, { session: chat });
		await until(ref.mayPin, (may) => may, within("the owner may pin", ctx));
		await ref.pin(pin, ctx);
		await ref.pin({ ...pin, name: "dev-1-login" }, ctx);
		// Again, from another folder: it stays the one it was.
		await ref.pin({ ...pin, folder: repo }, ctx);
		await until(ref.pins, (pins) => pins.length === 2, within("two pins", ctx));
		assert.deepEqual(ref.pins.value[0], pin);
	});
	await as(viewer, async (ctx) => {
		const ref = await ctx.get(Pins, { session: chat });
		await until(ref.pins, (pins) => pins.length === 2, within("the same pins", ctx));
		assert.equal(ref.mayPin.value, false);
		await refused(ref.pin({ ...pin, name: "x" }, ctx), "forbidden");
		await refused(ref.unpin({ machine, main: repo, name: "dev-2-pay" }, ctx), "forbidden");
	});
	await as(outsider, async (ctx) => {
		await refused(ctx.get(Pins, { session: chat }), "forbidden");
	});
	await as(owner, async (ctx) => {
		const ref = await ctx.get(Pins, { session: chat });
		await ref.unpin({ machine, main: repo, name: "dev-2-pay" }, ctx);
		await until(ref.pins, (pins) => pins.length === 1, within("one pin", ctx));
	});
});

it("reads a network drive by its files alone: nothing watched, no openspec run", async () => {
	const programs: string[] = [];
	const local = new NodeExecutionEnv({ cwd: base });
	const remote = new Proxy(local, {
		get: (env, name) => {
			if (name !== "exec") {
				const value = Reflect.get(env, name);
				return typeof value === "function" ? value.bind(env) : value;
			}
			return async (argv: string[], options: { onOutput?: (...args: unknown[]) => void }) => {
				programs.push(argv[0]!);
				options.onOutput?.("fuse\n", context, { stream: "stdout" });
				return { ok: true, value: { exitCode: 0 } };
			};
		},
	});
	const options = { home: "/nobody", allowed: () => true, known: nothingKnown() };
	const { read, watch } = await readProject(remote, join(worktree, "openspec/specs"), options, context);
	assert.deepEqual(watch, {});
	assert.deepEqual(programs, ["stat"]);
	assert.ok(ready(read));
	assert.equal(read.live, false);
	assert.equal(read.root, worktree);
	const states = read.changes.map(({ name, done, total, artifacts }) => [
		name,
		`${done}/${total}`,
		artifacts.map(({ state }) => state).join(),
	]);
	assert.deepEqual(states.sort(), [
		["dev-1-login", "0/0", "empty,ready,ready,ready"],
		["dev-2-pay", "1/2", "done,done,done,done"],
	]);
	assert.equal(read.archived.length, 1);
});

it("finds Pi Roam's own projects, each once", async () => {
	await as(owner, async (ctx) => {
		const ref = await ctx.get(AllProjects, { workspace: pi, machine });
		const found = await until(
			ref.found,
			({ projects, looking }) => !looking && projects.some(({ folder }) => folder === repo),
			within("the projects", ctx),
		);
		const mine = found.projects.filter(({ folder }) => folder.startsWith(base));
		assert.deepEqual(
			mine.map(({ name, read }) => [name, read.kind === "ready" ? read.changes.length : read.message]),
			[["shop", 2]],
		);
	});
});

it("shows the main checkout's PLAN.md, follows its edits, and serves it by text", async () => {
	const plan = join(repo, "PLAN.md");
	const linked = join(worktree, "PLAN.md");
	try {
		await as(owner, async (ctx) => {
			const ref = await planning(ctx, repo);
			const first = (await until(ref.read, ready, within("the project", ctx))) as Project;
			assert.equal(first.plan, undefined);
			const fromWorktree = await planning(ctx, worktree);
			const before = (await until(fromWorktree.read, ready, within("the worktree's project", ctx))) as Project;
			assert.equal(before.plan, undefined);
			await put(repo, { "PLAN.md": "# Plan\n\n- one\n" });
			const shown = (await until(
				ref.read,
				(now) => ready(now) && now.plan !== undefined,
				within("the plan", ctx),
			)) as Project;
			assert.equal(shown.plan?.path, plan);
			const stamp = shown.plan!.stamp;
			assert.deepEqual(await ref.text({ path: plan }, ctx), { kind: "text", text: "# Plan\n\n- one\n" });
			// A worktree's project shows the main checkout's plan, and reads it.
			const seen = (await until(
				fromWorktree.read,
				(now) => ready(now) && now.plan !== undefined,
				within("the plan from the worktree", ctx),
			)) as Project;
			assert.equal(seen.plan?.path, plan);
			assert.deepEqual(await fromWorktree.text({ path: plan }, ctx), { kind: "text", text: "# Plan\n\n- one\n" });
			// A PLAN.md in the worktree is not the plan, and isn't served.
			await put(worktree, { "PLAN.md": "# Worktree plan\n" });
			await refused(ref.text({ path: linked }, ctx), "forbidden");
			await rm(linked);
			// An edit shows by itself, within 5 seconds, with a new stamp.
			const start = performance.now();
			await put(repo, { "PLAN.md": "# Plan\n\n- one\n- two\n" });
			const edited = (await until(
				ref.read,
				(now) => ready(now) && now.plan !== undefined && now.plan.stamp !== stamp,
				within("the edited plan", ctx),
			)) as Project;
			assert.ok(performance.now() - start < 5_000);
			assert.notEqual(edited.plan?.stamp, stamp);
			assert.deepEqual(await ref.text({ path: plan }, ctx), { kind: "text", text: "# Plan\n\n- one\n- two\n" });
			// Gone, it is no longer shown.
			await rm(plan);
			const gone = (await until(
				ref.read,
				(now) => ready(now) && now.plan === undefined,
				within("the plan gone", ctx),
			)) as Project;
			assert.equal(gone.plan, undefined);
			// A PLAN.md that is a link serves the file it leads to.
			await put(repo, { "plan-source.md": "# Linked plan\n" });
			await symlink("plan-source.md", plan);
			const linkedShown = (await until(
				ref.read,
				(now) => ready(now) && now.plan !== undefined,
				within("the linked plan", ctx),
			)) as Project;
			assert.equal(linkedShown.plan?.path, plan);
			assert.deepEqual(await ref.text({ path: plan }, ctx), { kind: "text", text: "# Linked plan\n" });
		});
	} finally {
		await rm(plan, { force: true });
		await rm(linked, { force: true });
		await rm(join(repo, "plan-source.md"), { force: true });
	}
});

it("reads the plan's task ids, so an agent can be on a task without a change folder", async () => {
	const plan = join(repo, "PLAN.md");
	const text = `# PLAN — Demo

## Milestones
- **P1 — Brief.** Write the scaffold.

**P1 tasks**
- **H8-BRIEF-20** Write the brief.

## Status
| Milestone | State |
|---|---|
| P1 | Open |
`;
	await as(owner, async (ctx) => {
		const ref = await planning(ctx, repo);
		try {
			await put(repo, { "PLAN.md": text });
			const shown = (await until(
				ref.read,
				(now) => ready(now) && now.plan?.tasks?.[0] === "H8-BRIEF-20",
				within("the plan's tasks", ctx),
			)) as Project;
			assert.deepEqual(shown.plan?.tasks, ["H8-BRIEF-20"]);
		} finally {
			await rm(plan, { force: true });
			await until(ref.read, (now) => ready(now) && now.plan === undefined, within("the plan gone", ctx));
		}
	});
});

it("reports a plan too deeply nested for marked as a readable error", async () => {
	const plan = join(repo, "PLAN.md");
	const text = `## Milestones\n- **P1 — One.**\n\n${">".repeat(3000)}\n`;
	await as(owner, async (ctx) => {
		const ref = await planning(ctx, repo);
		try {
			await put(repo, { "PLAN.md": text });
			const shown = (await until(
				ref.read,
				(now) => ready(now) && now.plan?.error !== undefined,
				within("the plan error", ctx),
			)) as Project;
			assert.equal(shown.plan?.error, "PLAN.md is nested too deeply to read");
			assert.deepEqual(shown.plan?.tasks, []);
		} finally {
			await rm(plan, { force: true });
			await until(ref.read, (now) => ready(now) && now.plan === undefined, within("the plan gone", ctx));
		}
	});
});

it("serves only the project's own plan file, refusing every other file outside openspec folders", async () => {
	const plan = join(repo, "PLAN.md");
	const other = join(base, "other");
	const lone = join(base, "lone");
	const alias = join(repo, "plan-alias.md");
	const away = join(repo, "plan-elsewhere.md");
	const sneaky = join(repo, "openspec/changes/dev-1-login/sneaky.md");
	try {
		await put(repo, { "PLAN.md": "# Plan\n" });
		await put(other, { "openspec/config.yaml": "schema: spec-driven\n", "PLAN.md": "# Other plan\n" });
		await put(lone, { "PLAN.md": "# No OpenSpec here\n" });
		await symlink("PLAN.md", alias);
		await symlink(join(other, "PLAN.md"), away);
		await symlink(join(repo, "secret.txt"), sneaky);
		await as(owner, async (ctx) => {
			const ref = await planning(ctx, repo);
			const shown = (await until(
				ref.read,
				(now) => ready(now) && now.plan !== undefined,
				within("the plan", ctx),
			)) as Project;
			assert.equal(shown.plan?.path, plan);
			assert.deepEqual(await ref.text({ path: plan }, ctx), { kind: "text", text: "# Plan\n" });
			// Only the plan path itself is served: an alias that leads to it is another path.
			await refused(ref.text({ path: alias }, ctx), "forbidden");
			await refused(ref.text({ path: sneaky }, ctx), "forbidden");
			// Neither another folder's plan nor a file outside openspec folders.
			await refused(ref.text({ path: join(other, "PLAN.md") }, ctx), "forbidden");
			await refused(ref.text({ path: away }, ctx), "forbidden");
			await refused(ref.text({ path: `${repo}/secret.txt` }, ctx), "forbidden");
			// A folder without OpenSpec has no plan, even one with a PLAN.md in it.
			const none = await planning(ctx, lone);
			await until(none.read, (read) => read.kind === "none", within("no OpenSpec", ctx));
			await refused(none.text({ path: join(lone, "PLAN.md") }, ctx), "forbidden");
			await refused(ref.text({ path: join(lone, "PLAN.md") }, ctx), "forbidden");
		});
	} finally {
		await rm(alias, { force: true });
		await rm(away, { force: true });
		await rm(sneaky, { force: true });
		await rm(plan, { force: true });
		await rm(other, { recursive: true, force: true });
		await rm(lone, { recursive: true, force: true });
	}
});

it("serves the plan to a Read viewer inside their folders alone, links followed", async () => {
	const plan = join(repo, "PLAN.md");
	const other = join(base, "elsewhere");
	const outside = join(base, "outside");
	try {
		await put(repo, { "PLAN.md": "# Plan\n" });
		await put(other, { "openspec/config.yaml": "schema: spec-driven\n", "PLAN.md": "# Elsewhere\n" });
		await put(outside, { "plan.md": "# Outside\n" });
		const viewer = await person(t, { name: "Pia", in: [home], role: "viewer" }, context);
		await as(viewer, async (ctx) => {
			const ref = await planning(ctx, repo, session);
			const read = (await until(
				ref.read,
				(now) => ready(now) && now.plan !== undefined,
				within("the project", ctx),
			)) as Project;
			assert.equal(read.plan?.path, plan);
			assert.deepEqual(await ref.text({ path: plan }, ctx), { kind: "text", text: "# Plan\n" });
			// A project outside their folders has no plan for them, and its plan file is refused.
			const elsewhere = await planning(ctx, other, session);
			await until(elsewhere.read, (now) => now.kind !== "ready", within("nothing outside", ctx));
			await refused(elsewhere.text({ path: join(other, "PLAN.md") }, ctx), "forbidden");
			await refused(ref.text({ path: join(other, "PLAN.md") }, ctx), "forbidden");
			// A PLAN.md that links out of their folders is no plan of theirs.
			await rm(plan);
			await symlink(join(outside, "plan.md"), plan);
			await until(ref.read, (now) => ready(now) && now.plan === undefined, within("no plan through the link", ctx));
			await refused(ref.text({ path: plan }, ctx), "forbidden");
		});
	} finally {
		await rm(plan, { force: true });
		await rm(other, { recursive: true, force: true });
		await rm(outside, { recursive: true, force: true });
	}
});

it("keeps serving a Read viewer's plan through a transient problem", async () => {
	const lost = join(repo, "viewer-plan");
	const plan = join(lost, "PLAN.md");
	try {
		await put(lost, { "openspec/config.yaml": "schema: spec-driven\n", "PLAN.md": "# Viewer plan\n" });
		await mkdir(join(lost, "openspec/changes"), { recursive: true });
		const viewer = await person(t, { name: "Pia", in: [home], role: "viewer" }, context);
		await as(viewer, async (ctx) => {
			const ref = await planning(ctx, lost, session);
			const read = (await until(ref.read, ready, within("the project", ctx))) as Project;
			assert.equal(read.plan?.path, plan);
			assert.deepEqual(await ref.text({ path: plan }, ctx), { kind: "text", text: "# Viewer plan\n" });
			// Let the follower's watchers start before changing files under them.
			await new Promise((resolve) => setTimeout(resolve, 100));
			// Moving the changes away while the store is unknown makes the next read fail for a moment: the last
			// good read still says which path is the plan.
			await put(lost, { "openspec/config.yaml": "store: no-such-store\n" });
			await rename(join(lost, "openspec/changes"), join(lost, "openspec/changes-away"));
			await ref.refresh(ctx);
			await until(ref.read, (now) => now.kind === "problem", within("the problem", ctx));
			assert.deepEqual(await ref.text({ path: plan }, ctx), { kind: "text", text: "# Viewer plan\n" });
			await put(lost, { "openspec/config.yaml": "schema: spec-driven\n" });
			await rename(join(lost, "openspec/changes-away"), join(lost, "openspec/changes"));
			await ref.refresh(ctx);
			await until(ref.read, (now) => ready(now) && now.plan !== undefined, within("the plan again", ctx));
		});
	} finally {
		await rm(lost, { recursive: true, force: true });
	}
});

/** Every file below `folder` with its text, git's own bookkeeping left out. */
async function everything(folder: string): Promise<Record<string, string>> {
	const found: Record<string, string> = {};
	for (const entry of await readdir(folder, { recursive: true, withFileTypes: true })) {
		const path = join(entry.parentPath, entry.name);
		if (entry.isFile() && !path.includes("/.git/")) found[path] = await readFile(path, "utf8");
	}
	return found;
}
