// A test Pi for the browser test of who works on what: an invented project with a PLAN and three changes, a worktree
// for one of them, and four sessions of the test model. Every name and text here is invented.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	type Context,
	idOf,
	RequestInbox,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project as CodingProject } from "@earendil-works/pi-roam/v1/coding";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	within,
} from "@earendil-works/pi-roam/v1/testing";

/** The plugins a browser test of this seed loads: the OpenSpec plugin, the test model and the test gate. */
export const PLUGINS = [
	fileURLToPath(new URL("../plugin/", import.meta.url)),
	TEST_MODEL_PROVIDER,
	fileURLToPath(new URL("./gate/", import.meta.url)),
];

const QUESTION = "Approve the dock gate review?";
const SIGN_QUESTION = "Approve the sign design?";
const GATE_NOTE = "Unlock the dock lamp.";

const GATE = "dock-2-gate";
const SIGN = "dock-3-sign";
const LAMP = "dock-4-lamp";

const PLAN = `# PLAN — Quay

## Milestones
- **P1 — Dock work.** Fit the gate and its neighbours ([dock-2-gate](openspec/changes/dock-2-gate/)).

**P1 tasks**
- **dock-2-gate** Hang the dock gate [dock-2-gate](openspec/changes/dock-2-gate/)
- **dock-3-sign** Put up the sign [dock-3-sign](openspec/changes/dock-3-sign/)
- **dock-4-lamp** Set the dock lamp [dock-4-lamp](openspec/changes/dock-4-lamp/)

## Status
| Milestone | State |
|---|---|
| P1 | Open |
`;

const FIXTURE: Readonly<Record<string, string>> = {
	"AGENTS.md": "# Quay\n\nRead plan.md before changing anything.\n",
	"PLAN.md": PLAN,
	".pi/prompts/opsx-apply.md": "# Apply\n\nAn installed command, though the new session's request is written out.\n",
	"openspec/config.yaml": "schema: spec-driven\n",
	[`openspec/changes/${GATE}/.openspec.yaml`]: "schema: spec-driven\n",
	[`openspec/changes/${GATE}/proposal.md`]: "# Dock gate\n\nHang the gate.\n",
	[`openspec/changes/${GATE}/tasks.md`]: "## 1. Fit\n- [x] a\n- [ ] b\n",
	[`openspec/changes/${SIGN}/proposal.md`]: "# Sign\n\nPut up the sign.\n",
	[`openspec/changes/${SIGN}/tasks.md`]: "- [ ] a\n",
	[`openspec/changes/${LAMP}/proposal.md`]: "# Lamp\n\nSet the dock lamp.\n",
	[`openspec/changes/${LAMP}/tasks.md`]: "- [ ] a\n",
};

/** What the browser test needs: session paths, agent keys (`<session>/<conversation>`), change names and the folders. */
export type WorkingSeed = {
	readonly paths: {
		/** A session on the main folder whose subagent sleeps in the worktree. */
		readonly building: string;
		/** A session on the main folder whose subagent in the worktree asks a question. */
		readonly asking: string;
		/** A session on the main folder whose main agent asks, with a subagent that does not. */
		readonly mainAsk: string;
		/** A session on the main folder whose main agent's call waits for a person's yes. */
		readonly held: string;
	};
	readonly keys: {
		readonly builderMain: string;
		readonly developer: string;
		readonly reviewer: string;
		readonly reviewerSession: string;
		readonly mainAsker: string;
		readonly checker: string;
		readonly heldMain: string;
	};
	readonly changes: { readonly gate: string; readonly sign: string; readonly lamp: string };
	readonly questions: { readonly review: string; readonly sign: string; readonly gateNote: string };
	/** The project's folder, its worktree, and the temporary folder holding both (to remove after the test). */
	readonly folder: string;
	readonly worktree: string;
	readonly parent: string;
};

const run = (cwd: string, command: string, ...args: string[]) =>
	execFileSync(command, args, { cwd, stdio: "pipe", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } });

/** The invented project in a temporary folder of its own, with its worktree for `dock-2-gate`. */
async function makeProject(): Promise<{ readonly parent: string; readonly folder: string; readonly worktree: string }> {
	const parent = await realpath(await mkdtemp(join(tmpdir(), "quay-working-")));
	const folder = join(parent, "quay");
	for (const [name, text] of Object.entries(FIXTURE)) {
		await mkdir(dirname(join(folder, name)), { recursive: true });
		await writeFile(join(folder, name), text);
	}
	run(folder, "git", "init", "-q", "-b", "main");
	run(folder, "git", "add", "-A");
	run(folder, "git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "quay");
	const worktree = join(parent, GATE);
	run(folder, "git", "worktree", "add", "-q", worktree, "-b", `anna/${GATE}`);
	return { parent, folder, worktree };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The first answer `check` gives that is not `undefined`. */
async function waitUntil<T>(what: string, check: () => Promise<T | undefined>): Promise<T> {
	const start = Date.now();
	for (;;) {
		const answer = await check();
		if (answer !== undefined) return answer;
		if (Date.now() - start > 120_000) throw new Error(`working-seed: timed out waiting for ${what}`);
		await pause(250);
	}
}

type Seen = {
	readonly main: string;
	readonly rows: readonly {
		readonly conversation: string;
		readonly name: string;
		readonly run: string;
		readonly folder: string;
	}[];
};

/** One session's agent thing as its conversations stand: the main conversation and each conversation's run. */
async function seenOf(t: TestServer, who: PagePerson, session: WorkspaceId, context: Context): Promise<Seen> {
	const client = await t.client(who, context);
	return client.root(async (ctx) => {
		const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
		const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent", ctx))).rows;
		const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
		const list = await until(agent.conversations, (now) => now.rows.length > 0, within("the conversations", ctx));
		const main = (await until(agent.main, (key) => key !== null, within("the main conversation", ctx)))!;
		return {
			main,
			rows: list.rows.map(({ conversation, name, run, location }) => ({
				conversation,
				name,
				run: run.kind,
				folder: location?.folder ?? "",
			})),
		};
	}, context);
}

/** The seed (see the file's head). */
export async function seedWorking(t: TestServer, person: PagePerson, context: Context): Promise<WorkingSeed> {
	const by = { kind: "person", person: person.person } as const;
	const { parent, folder, worktree } = await makeProject();
	const { pi, home, machine } = await t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const { thing } = await ctx.get(OneThing, { kind: ThisDevice.name });
		const device = await until(thing, (id) => id !== "", within("this device", ctx));
		const machine = idOf(ThisDevice, { thing: ids.thing(device), kind: ThisDevice.name })!;
		const made = await makeWorkspace(
			things,
			CodingProject,
			{ workspace: pi, name: "Quay", input: { folder: ids.folder(folder) }, by },
			ctx,
		);
		return { pi, home: made.workspace, machine };
	}, context);

	const paths = new Map<string, string>();
	const makeSession = async (name: string, script: readonly string[]): Promise<{ readonly session: WorkspaceId }> => {
		const provider = await testModelProvider(t, { workspace: home, by: person, script: [...script] }, context);
		const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
		const input = {
			model,
			location: { kind: "folder" as const, location: { machine: machine as MachineId, folder } },
		};
		const workspace = await t.host.root(
			async (ctx) =>
				(
					await makeWorkspace(
						await ctx.get(Things, {}),
						SessionWorkspace,
						{ workspace: home, name, input, by },
						ctx,
					)
				).workspace,
			context,
		);
		const session = sessionOf(workspace);
		paths.set(name, `/w/${pi}/${home}/${workspace}`);
		// The first message starts the main conversation: the scripted answers come from then on.
		const client = await t.client(person, context);
		await client.root(async (ctx) => {
			const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
			const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent", ctx))).rows;
			const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
			const main = (await until(agent.main, (key) => key !== null, within("the conversation", ctx)))!;
			const feed = await ctx.get(AgentConversation, { session, conversation: main });
			await withTicks(feed, "send")!.submit({ parts: ["Go."], whenBusy: "steer", requestId: uuidv7() }, ctx);
		}, context);
		return { session };
	};

	// A script entry for the main agent (which has the spawn tool) and for its subagent (which has not), the same entry
	// in their shared script.
	const spawnOr = (child: string, task: string, location: string | undefined, otherwise: string) => {
		const place = location === undefined ? "" : `, location: { folder: ${JSON.stringify(location)} }`;
		return `if ("pi__subagents__tools__spawn" in tools) return await tools.pi__subagents__tools__spawn({ name: ${JSON.stringify(child)}, task: ${JSON.stringify(task)}${place}, wait: true });\n${otherwise}`;
	};

	// One on the main folder: its subagent works in the worktree and sleeps long.
	const building = await makeSession("Dock gate build", [
		callAnswer("codemode", {
			code: spawnOr(
				`${GATE}-developer`,
				"Build the dock gate.",
				worktree,
				'return await tools.bash({ command: "sleep 600" });',
			),
		}),
	]);
	// One on the main folder: its subagent in the worktree asks the reader a question and ends its turn.
	const asking = await makeSession("Gate review", [
		callAnswer("codemode", {
			code: spawnOr(
				`${GATE}-reviewer`,
				"Review the dock gate.",
				worktree,
				`return await tools.pi__things__workspace__ask({ question: ${JSON.stringify(QUESTION)}, why: "The review is done." });`,
			),
		}),
		"Waiting for an answer.",
	]);
	// One on the main folder: its main agent asks once its subagent is done; the subagent does not ask.
	const mainAsk = await makeSession("DOCK-3 Sign", [
		callAnswer("codemode", {
			code: spawnOr(`${SIGN}-checker`, "Check the sign.", undefined, 'return "Checked.";'),
		}),
		callAnswer("codemode", {
			code: `if ("pi__subagents__tools__spawn" in tools) return await tools.pi__things__workspace__ask({ question: ${JSON.stringify(SIGN_QUESTION)}, why: "The sign is ready for a look." });\nreturn "Checked.";`,
		}),
		"Waiting for an answer.",
	]);
	// One on the main folder: its main agent's call waits for a person's yes.
	const held = await makeSession("DOCK-4 Lamp", [
		callAnswer("codemode", {
			code: `return await tools.fixture__gate__call__hold({ note: ${JSON.stringify(GATE_NOTE)} });`,
		}),
	]);

	const seen = (session: WorkspaceId) => seenOf(t, person, session, context);

	const builder = await waitUntil("the developer sleeping in its worktree", async () => {
		const now = await seen(building.session);
		const main = now.rows.find((row) => row.conversation === now.main);
		const developer = now.rows.find((row) => row.name === `${GATE}-developer`);
		if (main?.run !== "busy" || main.folder !== folder) return undefined;
		if (developer === undefined || developer.folder !== worktree || developer.run !== "busy") return undefined;
		return { main: now.main, developer: developer.conversation };
	});
	const reviewer = await waitUntil("the reviewer asking from its worktree", async () => {
		const now = await seen(asking.session);
		const main = now.rows.find((row) => row.conversation === now.main);
		const sub = now.rows.find((row) => row.name === `${GATE}-reviewer`);
		if (main?.run !== "idle" || sub === undefined || sub.folder !== worktree || sub.run !== "idle") return undefined;
		return { main: now.main, sub: sub.conversation };
	});
	const asker = await waitUntil("the main agent asking", async () => {
		const now = await seen(mainAsk.session);
		const main = now.rows.find((row) => row.conversation === now.main);
		const sub = now.rows.find((row) => row.name === `${SIGN}-checker`);
		if (main?.run !== "idle" || main.folder !== folder) return undefined;
		if (sub === undefined || sub.run !== "idle") return undefined;
		return { main: now.main, sub: sub.conversation };
	});
	const gated = await waitUntil("the held call", async () => {
		const now = await seen(held.session);
		const main = now.rows.find((row) => row.conversation === now.main);
		if (main?.run !== "busy" || main.folder !== folder) return undefined;
		return { main: now.main };
	});

	const wanted = new Set([
		`${asking.session}/${reviewer.sub}`,
		`${mainAsk.session}/${asker.main}`,
		`${held.session}/${gated.main}`,
	]);
	await waitUntil("the questions in the reader's inbox", async () => {
		const client = await t.client(person, context);
		const keys = await client.root(async (ctx) => {
			const inbox = await ctx.get(RequestInbox, {});
			const page = await inbox.actionablePage({ limit: 100 }, ctx);
			return new Set(
				page.rows.flatMap((row) =>
					row.conversation === undefined ? [] : [`${row.conversation.session}/${row.conversation.key}`],
				),
			);
		}, context);
		return [...wanted].every((key) => keys.has(key)) ? true : undefined;
	});

	return {
		paths: {
			building: paths.get("Dock gate build")!,
			asking: paths.get("Gate review")!,
			mainAsk: paths.get("DOCK-3 Sign")!,
			held: paths.get("DOCK-4 Lamp")!,
		},
		keys: {
			builderMain: `${building.session}/${builder.main}`,
			developer: `${building.session}/${builder.developer}`,
			reviewer: `${asking.session}/${reviewer.sub}`,
			reviewerSession: `${asking.session}/${reviewer.main}`,
			mainAsker: `${mainAsk.session}/${asker.main}`,
			checker: `${mainAsk.session}/${asker.sub}`,
			heldMain: `${held.session}/${gated.main}`,
		},
		changes: { gate: GATE, sign: SIGN, lamp: LAMP },
		questions: { review: QUESTION, sign: SIGN_QUESTION, gateNote: GATE_NOTE },
		folder,
		worktree,
		parent,
	};
}
