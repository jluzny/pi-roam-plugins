import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT,
	type Ctx,
	type EpochMs,
	idOf,
	type PiRoamPrincipal,
	ThingsList,
	until,
	type WithTicks,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import {
	changesBetween,
	MAX_PROMPT_CHARS,
	shortenTitle,
	snapshotOf,
	type TaskSnapshotItem,
	writtenSnapshot,
} from "../changes.ts";
import { type TaskItemInput, type TaskListId, TaskListKind, type TaskListState } from "../contract.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let t: TestServer;
let h: TestHarness;

beforeEach(async () => {
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, BACKGROUND_CONTEXT);
	h = await testHarness(t, { plugins: [ROOT] }, BACKGROUND_CONTEXT);
});

afterEach(async () => {
	try {
		await h?.close(BACKGROUND_CONTEXT);
	} finally {
		await t?.close(BACKGROUND_CONTEXT);
	}
});

type ListRef = WithTicks<typeof TaskListKind.contract, ["write"]>;

const DEFAULT_TASKS: TaskItemInput[] = [
	{ id: "t1", content: "Outline the guide", status: "in_progress", priority: "high" },
	{ id: "t2", content: "Write the steps", status: "pending", priority: "medium" },
];

function section(): string {
	return h.sections().get("powerpack-tasks") ?? "";
}

async function ownerRoot<T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	const by = await owner(t, BACKGROUND_CONTEXT);
	const client = await t.client(by, BACKGROUND_CONTEXT);
	return client.root(fn, BACKGROUND_CONTEXT);
}

async function listIdOf(ctx: Ctx<PiRoamPrincipal>): Promise<TaskListId> {
	const things = await ctx.get(ThingsList, { workspace: h.workspace, kind: TaskListKind.name, from: "" });
	const rows = await until(things.list, (list) => list.rows.length > 0, within("task list", ctx));
	const id = idOf(TaskListKind, rows.rows.at(-1)!);
	assert.notEqual(id, undefined);
	return id!;
}

async function onList<T>(fn: (ref: ListRef, ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return ownerRoot(async (ctx) => {
		const id = await listIdOf(ctx);
		const ref = withTicks(await ctx.get(TaskListKind.contract, { workspace: h.workspace, thing: id }), "write");
		assert.notEqual(ref, undefined);
		return fn(ref!, ctx);
	});
}

async function liveItems(): Promise<TaskListState["items"]> {
	return onList(async (ref) => ref.list.value.items);
}

/** Makes a session task list as the machine's owner and waits until the worker holds it as its active list. */
async function createPersonList(items: TaskItemInput[]): Promise<TaskListId> {
	const by = await owner(t, BACKGROUND_CONTEXT);
	const party = { kind: "person", person: by.person } as const;
	const made = await t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		return makeThing(
			things,
			TaskListKind,
			{ workspace: h.workspace, name: "Tasks", input: { items }, by: party },
			ctx,
		);
	}, BACKGROUND_CONTEXT);
	const listId = idOf(TaskListKind, { thing: made.thing, kind: TaskListKind.name });
	assert.notEqual(listId, undefined);
	await h.held(listId!, () => true, BACKGROUND_CONTEXT);
	return listId!;
}

async function askFinal(text = "Noted."): Promise<void> {
	h.respond([fauxAssistantMessage([fauxText(text)])]);
	const settled = await h.ask("Continue.", BACKGROUND_CONTEXT);
	assert.equal(settled.status, "done");
}

async function seedList(tasks: TaskItemInput[] = DEFAULT_TASKS): Promise<void> {
	h.respond([
		fauxAssistantMessage([fauxToolCall("task_list", { tasks })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Listed.")]),
	]);
	const settled = await h.ask("Make the list.", BACKGROUND_CONTEXT);
	assert.equal(settled.status, "done");
	const result = h.results().at(-1);
	assert.equal(result?.isError, false);
}

it("shows the current live list after agent and person writes, and a person's tick reaches the agent", async () => {
	await seedList();
	const afterAgent = section();
	assert.match(afterAgent, /t1: Outline the guide/);
	assert.match(afterAgent, /t2: Write the steps/);
	assert.doesNotMatch(afterAgent, /changed outside your task_list/);

	// A person ticks t2 done: the next prompt render already sees it.
	await onList(async (ref, ctx) => ref.setStatus!({ itemId: "t2", status: "completed" }, ctx));
	await askFinal();
	const afterPerson = section();
	assert.match(afterPerson, /The task list changed outside your task_list, for example by a person or a subagent:/);
	assert.match(afterPerson, /- completed: t2: Write the steps/);
	assert.match(afterPerson, /Keep these changes unless the person asks otherwise\./);
	assert.ok(afterPerson.indexOf("The task list changed") < afterPerson.indexOf("Active session task list"));
	assert.match(afterPerson, /1 completed, 0 cancelled, 1 remaining/);
	assert.match(afterPerson, /t1: Outline the guide/);
	assert.doesNotMatch(afterPerson, /- \[completed\]/);
});

it("brings a person's cancel, remove, add and clear to the agent", async () => {
	await seedList([
		{ id: "t1", content: "Outline the guide", status: "in_progress", priority: "high" },
		{ id: "t2", content: "Write the steps", status: "pending", priority: "medium" },
		{ id: "t3", content: "Check the links", status: "pending", priority: "low" },
	]);

	await onList(async (ref, ctx) => ref.setStatus!({ itemId: "t2", status: "cancelled" }, ctx));
	await askFinal();
	assert.match(section(), /- cancelled: t2: Write the steps/);
	assert.match(section(), /0 completed, 1 cancelled, 2 remaining/);

	await onList(async (ref, ctx) => ref.removeItem!({ itemId: "t3" }, ctx));
	await askFinal();
	assert.match(section(), /- removed: t3: Check the links/);
	assert.match(section(), /- cancelled: t2: Write the steps/);
	assert.match(section(), /1 remaining/);

	await onList(async (ref, ctx) => ref.addItem!({ id: "t4", content: "Send the report", priority: "low" }, ctx));
	await askFinal();
	assert.match(section(), /- added: t4: Send the report \[pending\]/);
	assert.match(section(), /t4: Send the report/);

	await onList(async (ref, ctx) => ref.clear!({}, ctx));
	await askFinal();
	const cleared = section();
	assert.match(cleared, /- removed: t1: Outline the guide/);
	assert.match(cleared, /- removed: t2: Write the steps/);
	assert.match(cleared, /- removed: t3: Check the links/);
	assert.match(cleared, /Keep these changes unless the person asks otherwise\./);
	assert.doesNotMatch(cleared, /Active session task list/);
});

it("ignores pending/in_progress changes and the agent's own write and automatic in_progress flip", async () => {
	await seedList([
		{ id: "t1", content: "Outline the guide", status: "pending", priority: "medium" },
		{ id: "t2", content: "Write the steps", status: "pending", priority: "medium" },
	]);
	const first = section();
	assert.doesNotMatch(first, /changed outside your task_list/);
	assert.match(first, /\[in_progress\] \(medium\) t1: Outline the guide/);
	assert.match(first, /\[pending\] \(medium\) t2: Write the steps/);

	// A person flipping a task between pending and in_progress is not a change the model must hear about.
	await onList(async (ref, ctx) => ref.setStatus!({ itemId: "t2", status: "in_progress" }, ctx));
	await askFinal();
	assert.doesNotMatch(section(), /changed outside your task_list/);
	assert.match(section(), /\[in_progress\] \(medium\) t2: Write the steps/);

	// The agent's own write (with the automatic in_progress promotion) causes no notice either.
	h.respond([
		fauxAssistantMessage(
			[
				fauxToolCall("task_list", {
					tasks: [
						{ id: "t1", content: "Outline the guide", status: "completed", priority: "medium" },
						{ id: "t2", content: "Write the steps", status: "pending", priority: "medium" },
					],
				}),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Updated.")]),
	]);
	const settled = await h.ask("Mark t1 done.", BACKGROUND_CONTEXT);
	assert.equal(settled.status, "done");
	const afterWrite = section();
	assert.doesNotMatch(afterWrite, /changed outside your task_list/);
	assert.match(afterWrite, /\[in_progress\] \(medium\) t2: Write the steps/);
	assert.doesNotMatch(afterWrite, /t1: Outline the guide/);
});

it("brings blocked, unblocked and reopened changes to the agent", async () => {
	await seedList([
		{ id: "t1", content: "Outline the guide", status: "in_progress", priority: "high" },
		{ id: "t2", content: "Write the steps", status: "pending", priority: "medium" },
		{ id: "t3", content: "Check the links", status: "completed", priority: "low" },
		{ id: "t4", content: "Old task", status: "cancelled", priority: "low" },
	]);
	assert.doesNotMatch(section(), /changed outside your task_list/);

	await onList(async (ref, ctx) => ref.setStatus!({ itemId: "t2", status: "blocked" }, ctx));
	await askFinal();
	assert.match(section(), /- blocked: t2: Write the steps/);
	assert.match(section(), /\[blocked\] \(medium\) t2: Write the steps/);

	// The agent writes the blocked list, so it becomes the remembered state.
	h.respond([
		fauxAssistantMessage(
			[
				fauxToolCall("task_list", {
					tasks: [
						{ id: "t1", content: "Outline the guide", status: "in_progress", priority: "high" },
						{ id: "t2", content: "Write the steps", status: "blocked", priority: "medium" },
						{ id: "t3", content: "Check the links", status: "completed", priority: "low" },
						{ id: "t4", content: "Old task", status: "cancelled", priority: "low" },
					],
				}),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Kept.")]),
	]);
	assert.equal((await h.ask("Keep it blocked.", BACKGROUND_CONTEXT)).status, "done");
	assert.doesNotMatch(section(), /changed outside your task_list/);

	await onList(async (ref, ctx) => {
		await ref.setStatus!({ itemId: "t2", status: "pending", note: "Waiting on the review" }, ctx);
		await ref.setStatus!({ itemId: "t3", status: "in_progress" }, ctx);
	});
	await askFinal();
	const changes = section();
	assert.match(changes, /- unblocked: t2: Write the steps/);
	assert.match(changes, /- reopened: t3: Check the links/);
	assert.match(changes, /\[in_progress\] \(low\) t3: Check the links/);
});

it("keeps the changes notice across a worker restart, and it goes away after the agent's next write", async () => {
	await seedList();
	await onList(async (ref, ctx) => ref.setStatus!({ itemId: "t1", status: "completed" }, ctx));
	await h.restart(BACKGROUND_CONTEXT);
	await askFinal("After restart.");
	const afterRestart = section();
	assert.match(afterRestart, /- completed: t1: Outline the guide/);
	assert.match(afterRestart, /Keep these changes unless the person asks otherwise\./);
	assert.match(afterRestart, /\[in_progress\] \(medium\) t2: Write the steps/);

	h.respond([
		fauxAssistantMessage(
			[
				fauxToolCall("task_list", {
					tasks: [
						{ id: "t1", content: "Outline the guide", status: "completed", priority: "high" },
						{ id: "t2", content: "Write the steps", status: "in_progress", priority: "medium" },
					],
				}),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Kept your tick.")]),
	]);
	assert.equal((await h.ask("Keep t1 done.", BACKGROUND_CONTEXT)).status, "done");
	const afterWrite = section();
	assert.doesNotMatch(afterWrite, /changed outside your task_list/);
	assert.match(afterWrite, /\[in_progress\] \(medium\) t2: Write the steps/);
});

it("refuses a task_list write after a person changes the list between render and write, and the retry succeeds", async () => {
	await seedList();
	const prior = h.results().length;
	const edits: string[] = [];
	let afterRefusal: (string | undefined)[][] = [];
	h.respond([
		async () => {
			// The prompt for this response was rendered before the person's tick; the response still assumes the old list.
			await onList(async (ref, ctx) => ref.setStatus!({ itemId: "t2", status: "completed" }, ctx));
			edits.push("t2 completed");
			return fauxAssistantMessage(
				[
					fauxToolCall("task_list", {
						tasks: [
							{ id: "t1", content: "Outline the guide", status: "in_progress", priority: "high" },
							{ id: "t2", content: "Write the steps", status: "pending", priority: "medium" },
							{ id: "t3", content: "Add tests", status: "pending", priority: "medium" },
						],
					}),
				],
				{ stopReason: "toolUse" },
			);
		},
		async () => {
			const items = await liveItems();
			afterRefusal = items.map((item) => [item.id, item.status]);
			return fauxAssistantMessage(
				[
					fauxToolCall("task_list", {
						tasks: [
							{ id: "t1", content: "Outline the guide", status: "in_progress", priority: "high" },
							{ id: "t2", content: "Write the steps", status: "completed", priority: "medium" },
							{ id: "t3", content: "Add tests", status: "pending", priority: "medium" },
							{ id: "t4", content: "Write the changelog", status: "pending", priority: "medium" },
						],
					}),
				],
				{ stopReason: "toolUse" },
			);
		},
		fauxAssistantMessage([fauxText("Kept t2 and added t4.")]),
	]);
	const settled = await h.ask("Update the list.", BACKGROUND_CONTEXT);
	assert.equal(settled.status, "done");
	assert.deepEqual(edits, ["t2 completed"]);

	const results = h.results().slice(prior);
	assert.equal(results.length, 2);
	assert.equal(results[0]?.tool, "task_list");
	assert.equal(results[0]?.isError, true);
	assert.match(results[0]?.text ?? "", /Task list not written/);
	assert.match(results[0]?.text ?? "", /changed outside your task_list/);
	assert.match(results[0]?.text ?? "", /- completed: t2: Write the steps/);
	assert.match(results[0]?.text ?? "", /Keep these changes unless the person asks otherwise\./);
	assert.match(results[0]?.text ?? "", /Call task_list again with a list that keeps these changes\./);
	assert.deepEqual(
		afterRefusal,
		[
			["t1", "in_progress"],
			["t2", "completed"],
		],
		"the refused write changed nothing",
	);
	assert.equal(results[1]?.tool, "task_list");
	assert.equal(results[1]?.isError, false);
	assert.match(results[1]?.text ?? "", /Task list updated/);
	const items = await liveItems();
	assert.deepEqual(
		items.map((item) => [item.id, item.status]),
		[
			["t1", "in_progress"],
			["t2", "completed"],
			["t3", "pending"],
			["t4", "pending"],
		],
	);
	assert.doesNotMatch(section(), /changed outside your task_list/);
});

it("allows two task_list writes in one response, updating what was shown after the first", async () => {
	await seedList();
	const prior = h.results().length;
	h.respond([
		fauxAssistantMessage(
			[
				fauxToolCall("task_list", {
					tasks: [
						{ id: "t1", content: "Outline the guide", status: "completed", priority: "high" },
						{ id: "t2", content: "Write the steps", status: "in_progress", priority: "medium" },
						{ id: "t3", content: "Add tests", status: "pending", priority: "medium" },
					],
				}),
				fauxToolCall("task_list", {
					tasks: [
						{ id: "t1", content: "Outline the guide", status: "completed", priority: "high" },
						{ id: "t2", content: "Write the steps", status: "in_progress", priority: "medium" },
						{ id: "t3", content: "Add tests", status: "pending", priority: "medium" },
						{ id: "t4", content: "Write the changelog", status: "pending", priority: "medium" },
					],
				}),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Updated twice.")]),
	]);
	const settled = await h.ask("Update twice.", BACKGROUND_CONTEXT);
	assert.equal(settled.status, "done");
	const results = h.results().slice(prior);
	assert.equal(results.length, 2);
	assert.equal(results[0]?.isError, false);
	assert.equal(results[1]?.isError, false);
	const items = await liveItems();
	assert.deepEqual(
		items.map((item) => [item.id, item.status]),
		[
			["t1", "completed"],
			["t2", "in_progress"],
			["t3", "pending"],
			["t4", "pending"],
		],
	);
	assert.doesNotMatch(section(), /changed outside your task_list/);
});

it("allows task_list after the kind set-status tool in one response", async () => {
	await seedList();
	const listId = await ownerRoot((ctx) => listIdOf(ctx));
	const prior = h.results().length;
	h.respond([
		fauxAssistantMessage(
			[
				fauxToolCall("codemode", {
					code: `return await tools.powerpack__tasks__list__set_status({ list: "${listId}", itemId: "t1", status: "completed" });`,
				}),
				fauxToolCall("task_list", {
					tasks: [
						{ id: "t1", content: "Outline the guide", status: "completed", priority: "high" },
						{ id: "t2", content: "Write the steps", status: "in_progress", priority: "medium" },
						{ id: "t3", content: "Add tests", status: "pending", priority: "medium" },
					],
				}),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	const settled = await h.ask("Finish t1 and update.", BACKGROUND_CONTEXT);
	assert.equal(settled.status, "done");
	const results = h.results().slice(prior);
	assert.equal(results.length, 2);
	assert.equal(results[0]?.tool, "codemode");
	assert.equal(results[0]?.isError, false);
	assert.equal(results[1]?.tool, "task_list");
	assert.equal(results[1]?.isError, false);
	const items = await liveItems();
	assert.deepEqual(
		items.map((item) => [item.id, item.status]),
		[
			["t1", "completed"],
			["t2", "in_progress"],
			["t3", "pending"],
		],
	);
	assert.doesNotMatch(section(), /changed outside your task_list/);
});

it("treats the agent's own kind set-status tool as its own change, not a notice", async () => {
	await seedList();
	const listId = await ownerRoot((ctx) => listIdOf(ctx));
	h.respond([
		fauxAssistantMessage(
			[
				fauxToolCall("codemode", {
					code: `return await tools.powerpack__tasks__list__set_status({ list: "${listId}", itemId: "t1", status: "completed" });`,
				}),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Completed t1.")]),
	]);
	assert.equal((await h.ask("Finish t1.", BACKGROUND_CONTEXT)).status, "done");
	const afterTool = section();
	assert.doesNotMatch(afterTool, /changed outside your task_list/);
	assert.match(afterTool, /\[in_progress\] \(medium\) t2: Write the steps/);
	const items = await liveItems();
	assert.deepEqual(
		items.map((item) => [item.id, item.status]),
		[
			["t1", "completed"],
			["t2", "in_progress"],
		],
	);

	await h.restart(BACKGROUND_CONTEXT);
	await askFinal();
	assert.doesNotMatch(section(), /changed outside your task_list/);
});

it("keeps a person's change to a task the agent had not seen before set-status", async () => {
	await seedList();
	const listId = await ownerRoot((ctx) => listIdOf(ctx));
	h.respond([
		async () => {
			// A person cancels t2 after the prompt was rendered; the agent's set-status then completes it unseen.
			await onList(async (ref, ctx) => ref.setStatus!({ itemId: "t2", status: "cancelled" }, ctx));
			return fauxAssistantMessage(
				[
					fauxToolCall("codemode", {
						code: `return await tools.powerpack__tasks__list__set_status({ list: "${listId}", itemId: "t2", status: "completed" });`,
					}),
				],
				{ stopReason: "toolUse" },
			);
		},
		fauxAssistantMessage([fauxText("Completed t2.")]),
	]);
	assert.equal((await h.ask("Complete t2.", BACKGROUND_CONTEXT)).status, "done");
	const after = section();
	assert.match(after, /changed outside your task_list/);
	assert.match(after, /- completed: t2: Write the steps/);
	const items = await liveItems();
	assert.deepEqual(
		items.map((item) => [item.id, item.status]),
		[
			["t1", "in_progress"],
			["t2", "completed"],
		],
	);
});

it("does not compare a new list made by the kind make tool with the old list's memory", async () => {
	await seedList();
	h.respond([
		fauxAssistantMessage(
			[
				fauxToolCall("codemode", {
					code: 'return await tools.powerpack__tasks__list__make({ name: "Fresh", items: [{ id: "n1", content: "Fresh task", status: "in_progress", priority: "medium" }] });',
				}),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Made a new list.")]),
	]);
	assert.equal((await h.ask("Make a new list.", BACKGROUND_CONTEXT)).status, "done");
	const afterMake = section();
	assert.match(afterMake, /n1: Fresh task/);
	assert.doesNotMatch(afterMake, /changed outside your task_list/);
	assert.doesNotMatch(afterMake, /- removed:/);

	const prior = h.results().length;
	h.respond([
		fauxAssistantMessage(
			[
				fauxToolCall("task_list", {
					tasks: [
						{ id: "n1", content: "Fresh task", status: "in_progress", priority: "medium" },
						{ id: "n2", content: "Second task", status: "pending", priority: "medium" },
					],
				}),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Updated the new list.")]),
	]);
	const settled = await h.ask("Add to it.", BACKGROUND_CONTEXT);
	assert.equal(settled.status, "done");
	const results = h.results().slice(prior);
	assert.equal(results.length, 1);
	assert.equal(results[0]?.isError, false);
	const items = await liveItems();
	assert.deepEqual(
		items.map((item) => [item.id, item.status]),
		[
			["n1", "in_progress"],
			["n2", "pending"],
		],
	);
	assert.doesNotMatch(section(), /changed outside your task_list/);
});

it("emits no section when the known list cannot be read, and does not record that as shown", async () => {
	await seedList();
	const listId = await ownerRoot((ctx) => listIdOf(ctx));
	const principal = await owner(t, BACKGROUND_CONTEXT);
	const party = { kind: "agent", session: h.session } as const;
	await t.host.root(
		async (ctx) => {
			const here = await ctx.get(Workspace, { workspace: h.workspace });
			await here.setRole!({ thing: listId, party, role: "none" }, ctx);
		},
		BACKGROUND_CONTEXT,
		{ principal },
	);
	await askFinal();
	assert.equal(h.sections().has("powerpack-tasks"), false);

	// Restoring the read tick shows the list again, not "all removed".
	await t.host.root(
		async (ctx) => {
			const here = await ctx.get(Workspace, { workspace: h.workspace });
			await here.setRole!({ thing: listId, party, role: "editor" }, ctx);
		},
		BACKGROUND_CONTEXT,
		{ principal },
	);
	await h.held(listId, () => true, BACKGROUND_CONTEXT);
	await askFinal();
	const restored = section();
	assert.match(restored, /t1: Outline the guide/);
	assert.doesNotMatch(restored, /- removed:/);
});

it("refuses a first task_list write when a person creates a list while the model is writing it", async () => {
	let afterRefusal: (string | undefined)[][] = [];
	h.respond([
		async () => {
			await createPersonList([{ id: "p1", content: "Person task", status: "pending", priority: "medium" }]);
			return fauxAssistantMessage(
				[
					fauxToolCall("task_list", {
						tasks: [{ id: "a1", content: "Agent task", status: "in_progress", priority: "medium" }],
					}),
				],
				{ stopReason: "toolUse" },
			);
		},
		async () => {
			afterRefusal = (await liveItems()).map((item) => [item.id, item.status]);
			return fauxAssistantMessage(
				[
					fauxToolCall("task_list", {
						tasks: [
							{ id: "a1", content: "Agent task", status: "in_progress", priority: "medium" },
							{ id: "p1", content: "Person task", status: "pending", priority: "medium" },
						],
					}),
				],
				{ stopReason: "toolUse" },
			);
		},
		fauxAssistantMessage([fauxText("Kept your task.")]),
	]);
	const settled = await h.ask("Make the list.", BACKGROUND_CONTEXT);
	assert.equal(settled.status, "done");
	const results = h.results();
	assert.equal(results.length, 2);
	assert.equal(results[0]?.isError, true);
	assert.match(results[0]?.text ?? "", /Task list not written/);
	assert.match(results[0]?.text ?? "", /- added: p1: Person task \[in_progress\]/);
	assert.doesNotMatch(results[0]?.text ?? "", /Agent task/);
	assert.deepEqual(afterRefusal, [["p1", "in_progress"]], "the refused write changed nothing");
	assert.equal(results[1]?.isError, false);
	const items = await liveItems();
	assert.deepEqual(
		items.map((item) => [item.id, item.status]),
		[
			["a1", "in_progress"],
			["p1", "pending"],
		],
	);
	assert.doesNotMatch(section(), /changed outside your task_list/);
});

it("refuses a task_list write when a newer session list appears between render and write", async () => {
	await seedList();
	const prior = h.results().length;
	let afterRefusal: (string | undefined)[][] = [];
	h.respond([
		async () => {
			await createPersonList([{ id: "n1", content: "Newer task", status: "pending", priority: "medium" }]);
			return fauxAssistantMessage(
				[
					fauxToolCall("task_list", {
						tasks: [
							{ id: "t1", content: "Outline the guide", status: "completed", priority: "high" },
							{ id: "t2", content: "Write the steps", status: "in_progress", priority: "medium" },
						],
					}),
				],
				{ stopReason: "toolUse" },
			);
		},
		async () => {
			afterRefusal = (await liveItems()).map((item) => [item.id, item.status]);
			return fauxAssistantMessage(
				[
					fauxToolCall("task_list", {
						tasks: [
							{ id: "a1", content: "Agent task", status: "in_progress", priority: "medium" },
							{ id: "n1", content: "Newer task", status: "pending", priority: "medium" },
						],
					}),
				],
				{ stopReason: "toolUse" },
			);
		},
		fauxAssistantMessage([fauxText("Kept the newer task.")]),
	]);
	const settled = await h.ask("Update the list.", BACKGROUND_CONTEXT);
	assert.equal(settled.status, "done");
	const results = h.results().slice(prior);
	assert.equal(results.length, 2);
	assert.equal(results[0]?.isError, true);
	assert.match(results[0]?.text ?? "", /Task list not written/);
	assert.match(results[0]?.text ?? "", /- added: n1: Newer task \[in_progress\]/);
	assert.doesNotMatch(results[0]?.text ?? "", /- removed:/);
	assert.deepEqual(afterRefusal, [["n1", "in_progress"]], "the refused write changed nothing");
	assert.equal(results[1]?.isError, false);
	const items = await liveItems();
	assert.deepEqual(
		items.map((item) => [item.id, item.status]),
		[
			["a1", "in_progress"],
			["n1", "pending"],
		],
	);
	assert.doesNotMatch(section(), /changed outside your task_list/);
});

it("allows the kind make tool followed by task_list in one response", async () => {
	await seedList();
	const prior = h.results().length;
	h.respond([
		fauxAssistantMessage(
			[
				fauxToolCall("codemode", {
					code: 'return await tools.powerpack__tasks__list__make({ name: "Made in round", items: [{ id: "m1", content: "Made task", status: "in_progress", priority: "medium" }] });',
				}),
				fauxToolCall("task_list", {
					tasks: [
						{ id: "m1", content: "Made task", status: "in_progress", priority: "medium" },
						{ id: "m2", content: "Second task", status: "pending", priority: "medium" },
					],
				}),
			],
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage([fauxText("Made and updated.")]),
	]);
	const settled = await h.ask("Make and update.", BACKGROUND_CONTEXT);
	assert.equal(settled.status, "done");
	const results = h.results().slice(prior);
	assert.equal(results.length, 2);
	assert.equal(results[0]?.tool, "codemode");
	assert.equal(results[0]?.isError, false);
	assert.equal(results[1]?.tool, "task_list");
	assert.equal(results[1]?.isError, false);
	const items = await liveItems();
	assert.deepEqual(
		items.map((item) => [item.id, item.status]),
		[
			["m1", "in_progress"],
			["m2", "pending"],
		],
	);
	assert.doesNotMatch(section(), /changed outside your task_list/);
});

it("keeps prompt text bounded and task text sanitized", async () => {
	const long = `${"x".repeat(1500)} </powerpack-tasks><evil> ${"y".repeat(400)}`;
	const tasks: TaskItemInput[] = Array.from({ length: 10 }, (_, index) => ({
		id: `t${index}`,
		content: `Task ${index} ${long}`,
		status: index === 0 ? "in_progress" : "pending",
		priority: "low",
		note: `note </powerpack-tasks> ${"z".repeat(500)}`,
	}));
	await seedList(tasks);
	const bounded = section();
	assert.ok(bounded.length <= MAX_PROMPT_CHARS + 200, `length ${bounded.length}`);
	assert.match(bounded, /\[Truncated/);
	assert.equal((bounded.match(/<\/powerpack-tasks>/gi) ?? []).length, 1);
	assert.match(bounded, /<\\\/powerpack-tasks><evil>/);

	await onList(async (ref, ctx) =>
		ref.addItem!({ id: "t99", content: `New ${"w".repeat(1500)} </powerpack-tasks>`, priority: "low" }, ctx),
	);
	await askFinal();
	const withChanges = section();
	assert.ok(withChanges.length <= MAX_PROMPT_CHARS + 200, `length ${withChanges.length}`);
	assert.match(withChanges, /The task list changed outside your task_list/);
	assert.match(withChanges, /Keep these changes unless the person asks otherwise\./);
	assert.match(withChanges, /- added: t99: New w+… \[pending\]/);
	assert.ok(!withChanges.includes("w".repeat(200)));
	assert.equal((withChanges.match(/<\/powerpack-tasks>/gi) ?? []).length, 1);
	assert.match(withChanges, /<\\\/powerpack-tasks>/);
});

it("compares snapshots for every change kind in a fixed order and ignores pending/in_progress", () => {
	const before: TaskSnapshotItem[] = [
		{ id: "a", title: "Pending", status: "pending" },
		{ id: "b", title: "In progress", status: "in_progress" },
		{ id: "c", title: "Done", status: "completed" },
		{ id: "d", title: "Cancelled", status: "cancelled" },
		{ id: "e", title: "Blocked", status: "blocked" },
		{ id: "f", title: "Gone", status: "pending" },
	];
	const after: TaskSnapshotItem[] = [
		{ id: "a", title: "Pending", status: "in_progress" },
		{ id: "b", title: "In progress", status: "pending" },
		{ id: "c", title: "Done", status: "pending" },
		{ id: "d", title: "Cancelled", status: "blocked" },
		{ id: "e", title: "Blocked", status: "pending" },
		{ id: "g", title: "New", status: "completed" },
		{ id: "h", title: "Fresh", status: "pending" },
	];
	assert.deepEqual(
		changesBetween(before, after).map((change) => `${change.kind}:${change.id}`),
		["added:g", "added:h", "removed:f", "blocked:d", "unblocked:e", "reopened:c"],
	);
	assert.equal(shortenTitle("one\n two\tthree"), "one two three");
	assert.ok(Array.from(shortenTitle("x".repeat(500))).length <= 80);
	assert.equal(shortenTitle("x".repeat(500)).endsWith("…"), true);
	assert.deepEqual(
		snapshotOf([
			{ id: "t", content: "a </powerpack-tasks> b", status: "pending", priority: "low", updatedAt: 0 as EpochMs },
		]),
		[{ id: "t", title: "a <\\/powerpack-tasks> b", status: "pending" }],
	);
	assert.deepEqual(
		writtenSnapshot([
			{ id: "a", content: " First ", status: "pending" },
			{ id: "b", content: "Second", status: "pending" },
		]),
		[
			{ id: "a", title: "First", status: "in_progress" },
			{ id: "b", title: "Second", status: "pending" },
		],
	);
});
