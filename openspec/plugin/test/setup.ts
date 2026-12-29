// What the follower and server test files share: a throwaway repository with a worktree and a real server over it,
// with the follower's timings scaled down and restored when the file ends. Each file runs it in its own process.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	idOf,
	type PiRoamPrincipal,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project as CodingProject } from "@earendil-works/pi-roam/v1/coding";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, owner as machineOwner, type TestServer, testServer, within } from "@earendil-works/pi-roam/v1/testing";
import { Planning, type Project, type ProjectRead } from "../contract.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** Shorter follower timings for the file, scaled by the follower tests; restored when the file ends. */
const TIMINGS = {
	PI_OPENSPEC_QUIET_MS: "15",
	PI_OPENSPEC_LATEST_MS: "50",
	PI_OPENSPEC_RETRY_MS: "50",
	PI_OPENSPEC_REWATCH_MS: "1000",
} as const;

export const run = (cwd: string, command: string, ...args: string[]) =>
	execFileSync(command, args, { cwd, stdio: "pipe", env: { ...process.env, OPENSPEC_TELEMETRY: "0" } });

export async function put(root: string, files: Readonly<Record<string, string>>): Promise<void> {
	for (const [name, text] of Object.entries(files)) {
		await mkdir(dirname(join(root, name)), { recursive: true });
		await writeFile(join(root, name), text);
	}
}

export const ready = (read: ProjectRead): read is Project => read.kind === "ready";

export async function startProjectServer() {
	const savedEnv = new Map<string, string | undefined>();
	const setEnv = (name: string, value: string): void => {
		if (!savedEnv.has(name)) savedEnv.set(name, process.env[name]);
		process.env[name] = value;
	};
	for (const [name, value] of Object.entries(TIMINGS)) setEnv(name, value);
	// Not below a home folder: `openspec` looks for a root in every folder above.
	const base = await realpath(await mkdtemp("/tmp/openspec-test-"));
	let t: TestServer | undefined;
	const stop = async () => {
		try {
			await t?.close(context);
			await rm(base, { recursive: true, force: true });
		} finally {
			for (const [name, value] of savedEnv) {
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			}
		}
	};
	try {
		// Node's shared bytecode cache in tmp saves compiling `openspec`'s modules anew in every child process.
		setEnv("NODE_COMPILE_CACHE", join(tmpdir(), "node-compile-cache"));
		const repo = join(base, "shop");
		const worktree = join(repo, ".worktrees/dev-2-pay");
		const spec =
			"## ADDED Requirements\n\n### Requirement: Pay\nIt SHALL take a payment.\n\n#### Scenario: Paid\n- **WHEN** paid\n- **THEN** done\n";
		await put(repo, {
			"openspec/config.yaml": "schema: spec-driven\n",
			"openspec/specs/cart/spec.md": "# cart\n",
			"openspec/changes/dev-1-login/.openspec.yaml": "schema: spec-driven\n",
			"openspec/changes/dev-1-login/proposal.md": "",
			"openspec/changes/dev-2-pay/.openspec.yaml": "schema: spec-driven\n",
			"openspec/changes/dev-2-pay/proposal.md": "# Pay\n",
			"openspec/changes/dev-2-pay/design.md": "# Design\n",
			"openspec/changes/dev-2-pay/specs/pay/spec.md": spec,
			"openspec/changes/dev-2-pay/tasks.md": "## 1. All\n- [ ] a\n- [ ] b\n",
			"openspec/changes/dev-2-pay/notes/review.txt": "fine\n",
			"openspec/changes/dev-3-gone/proposal.md": "# Gone\n",
			".gitignore": ".worktrees/\n",
			"secret.txt": "not OpenSpec's\n",
		});
		run(repo, "git", "init", "-q", "-b", "main");
		run(repo, "git", "add", "-A");
		run(repo, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "start");
		run(repo, "git", "worktree", "add", "-q", worktree, "-b", "anna/dev-2-pay");
		await put(worktree, {
			"openspec/changes/dev-2-pay/tasks.md": "## 1. All\n- [x] a\n- [ ] b\n",
			"openspec/changes/archive/2026-12-01-dev-3-gone/tasks.md": "- [x] a\n- [ ] b\n",
		});
		await rm(join(worktree, "openspec/changes/dev-3-gone"), { recursive: true });
		await mkdir(join(base, "empty"));

		t = await testServer({ plugins: [ROOT] }, context);
		const server = t;
		const owner = await machineOwner(server, context);
		const by = { kind: "person", person: owner.person } as const;
		const { pi, home, session, machine } = await server.host.root(async (ctx) => {
			const things = await ctx.get(Things, {});
			const pi = await things.pi({}, ctx);
			const { thing } = await ctx.get(OneThing, { kind: ThisDevice.name });
			const device = await until(thing, (id) => id !== "", within("this device", ctx));
			const machine: MachineId = idOf(ThisDevice, { thing: ids.thing(device), kind: ThisDevice.name })!;
			const input = { folder: ids.folder(repo) };
			const home = (await makeWorkspace(things, CodingProject, { workspace: pi, name: "Shop", input, by }, ctx))
				.workspace;
			const made = { workspace: home, name: "Work", input: { model: null }, by };
			const session = (await makeWorkspace(things, SessionWorkspace, made, ctx)).workspace;
			return { pi, home, session, machine };
		}, context);

		const as = async <T>(who: PiRoamPrincipal, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> =>
			(await server.client(who, context)).root(fn, context);
		const planning = (ctx: Ctx<PiRoamPrincipal>, folder: string, workspace: WorkspaceId = home) =>
			ctx.get(Planning, { workspace, machine, folder });

		return { t: server, owner, base, repo, worktree, pi, home, session, machine, as, planning, close: stop };
	} catch (error) {
		await stop();
		throw error;
	}
}
