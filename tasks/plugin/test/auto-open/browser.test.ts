// The Tasks pane's auto-open in the real app: a brand-new session made from the start composer opens Tasks beside the
// chat with the cursor in the message box (its empty first look, light and dark), closing it and reloading keeps it
// closed, an older session is left alone while a session made on the server and opened later opens it, and a phone
// never opens it while a pane the person already opened is kept.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	idOf,
	sessionOf,
	until as untilWatch,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { Project as CodingProject } from "@earendil-works/pi-roam/v1/coding";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	DESKTOP,
	ids,
	openPage,
	owner,
	PHONE,
	SHOTS,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	within,
} from "@earendil-works/pi-roam/v1/testing";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

type Page = Awaited<ReturnType<typeof openPage>>["browser"];

const frame = (b: Page) =>
	b.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");

/** Waits for `expression`, failing in a few seconds with it rather than hanging out the case's timeout. */
async function until(b: Page, expression: string, timeout = 20000): Promise<void> {
	const start = Date.now();
	while (!(await b.evaluate<boolean>(`Boolean(${expression})`))) {
		if (Date.now() - start > timeout) throw new Error(`timed out waiting for: ${expression}`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The auto-open slot's stored record holds a starting point (its `since` is a number). */
const SINCE_STORED = `Object.keys(localStorage).some((key) => key.includes(":powerpack.tasks.auto-open:") && JSON.parse(localStorage.getItem(key) ?? "{}").value?.since !== null)`;

const FIELD = "[data-coding-session] [data-composer-field]";

type World = {
	readonly pi: WorkspaceId;
	readonly project: WorkspaceId;
	readonly machine: MachineId;
	readonly model: ModelChoice;
};

/** A project with a faux model provider, on a temporary folder, for the page's sessions. */
async function setUp(
	t: Awaited<ReturnType<typeof openPage>>["server"],
	opened: Awaited<ReturnType<typeof openPage>>,
	folder: string,
): Promise<World> {
	return t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const provider = await testModelProvider(
			t,
			{ workspace: pi, by: opened.as, script: ["Done.", "Done.", "Done.", "Done."] },
			context,
		);
		const model: ModelChoice = { provider, model: ids.model("faux-1"), thinking: "off" };
		const by = { kind: "person", person: opened.as.person } as const;
		const made = await makeWorkspace(
			things,
			CodingProject,
			{ workspace: pi, name: "Harbour", input: { folder, model }, by },
			ctx,
		);
		const { thing: deviceThing } = await ctx.get(OneThing, { kind: ThisDevice.name });
		const device = await untilWatch(deviceThing, (id) => id !== "", within("this device", ctx));
		const machine = idOf(ThisDevice, { thing: ids.thing(device), kind: ThisDevice.name })!;
		return { pi, project: made.workspace, machine, model };
	}, context);
}

/** A session below the project made on the server (as an agent's make would be), with no message from the page. */
async function makeSession(
	t: Awaited<ReturnType<typeof openPage>>["server"],
	opened: Awaited<ReturnType<typeof openPage>>,
	world: World,
	folder: string,
	name: string,
) {
	return t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const by = { kind: "person", person: opened.as.person } as const;
		const work = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: world.project,
				name,
				input: { model: world.model, location: { kind: "folder", location: { machine: world.machine, folder } } },
				by,
			},
			ctx,
		);
		return sessionOf(work.workspace);
	}, context);
}

const projectPath = (world: World) => `/-/~new/${world.project}?app=pi.coding.app`;
const sessionPath = (world: World, session: string) => `/w/${world.pi}/${world.project}/${session}`;

it(
	"opens Tasks beside a brand-new session from the start composer with the cursor in the message box (desktop light and dark), and stays closed after closing and reloading",
	{ skip: BROWSER_SKIP },
	async () => {
		let folder: string | undefined;
		let page: Awaited<ReturnType<typeof openPage>> | undefined;
		try {
			folder = await mkdtemp(join(tmpdir(), "tasks-auto-"));
			const opened = await openPage(
				{
					plugins: [ROOT, TEST_MODEL_PROVIDER],
					as: owner,
					viewport: DESKTOP,
					colorScheme: "light",
					allowWarnings: "the test model",
				},
				context,
			);
			page = opened;
			const { browser: b, server: t } = opened;
			const world = await setUp(t, opened, folder);
			await page.open(projectPath(world));
			const startField = "[data-coding-start-composer] [data-message]";
			await until(b, `document.querySelector(${JSON.stringify(startField)}) !== null`);
			// The first mount of the start screen records this device's starting point.
			await until(b, SINCE_STORED);
			await b.type(startField, "Plan the harbour guide");
			await b.click("[data-coding-start-composer] [data-composer-send]");
			await until(b, `document.querySelector(${JSON.stringify(FIELD)}) !== null`);
			await until(b, `document.querySelector("[data-tasks-pane]") !== null`);
			assert.equal(
				await b.evaluate<boolean>('document.querySelector("[data-pane-layout]") !== null'),
				true,
				"the desktop pane grid draws the pane",
			);
			const paneText = await b.text("[data-tasks-pane]");
			assert.match(paneText, /No task list in this session yet\./);
			assert.equal(
				await b.evaluate<boolean>(
					`[...document.querySelectorAll("[data-tasks-pane] button")].some((button) => button.textContent?.includes("Create task list"))`,
				),
				true,
				"a person may create the list",
			);
			await until(b, 'document.querySelector("[data-tasks-pane] [data-task-agents] [data-task-agent]") !== null');
			assert.match(await b.text("[data-tasks-pane] [data-task-agents]"), /Agents/);
			assert.equal(
				await b.evaluate<boolean>(
					`document.activeElement !== null && document.activeElement.closest(${JSON.stringify(FIELD)}) !== null`,
				),
				true,
				"the cursor stays in the message box",
			);
			const boxes = await b.evaluate<{ readonly paneLeft: number; readonly fieldRight: number }>(`(() => {
			const pane = document.querySelector("[data-tasks-pane]").getBoundingClientRect();
			const field = document.querySelector(${JSON.stringify(FIELD)}).getBoundingClientRect();
			return { paneLeft: pane.left, fieldRight: field.right };
		})()`);
			assert.ok(
				boxes.paneLeft > boxes.fieldRight - 1,
				`the Tasks pane is to the right of the chat (${boxes.paneLeft} vs ${boxes.fieldRight})`,
			);
			await frame(b);
			await b.screenshot(join(SHOTS, "tasks-new-session-desktop-light.png"));
			await b.colorScheme("dark");
			await frame(b);
			await wait(400);
			await b.screenshot(join(SHOTS, "tasks-new-session-desktop-dark.png"));
			await b.colorScheme("light");
			await frame(b);
			await wait(400);

			await b.click('[data-pane-close="side:powerpack.tasks.pane"]');
			await until(b, 'document.querySelector("[data-tasks-pane]") === null');
			await b.reload();
			await until(b, `document.querySelector(${JSON.stringify(FIELD)}) !== null`);
			await wait(500);
			assert.equal(
				await b.evaluate<boolean>('document.querySelector("[data-tasks-pane]") === null'),
				true,
				"closed by the person, it stays closed after a reload",
			);
			assert.deepEqual(b.errors, []);
			assert.deepEqual(t.errors, []);
		} finally {
			await page?.close(context);
			if (folder !== undefined) await rm(folder, { recursive: true, force: true });
		}
	},
);

it(
	"leaves an existing session alone and opens Tasks in a session made on the server and opened later",
	{ skip: BROWSER_SKIP },
	async () => {
		let folder: string | undefined;
		let page: Awaited<ReturnType<typeof openPage>> | undefined;
		try {
			folder = await mkdtemp(join(tmpdir(), "tasks-auto-"));
			const opened = await openPage(
				{
					plugins: [ROOT, TEST_MODEL_PROVIDER],
					as: owner,
					viewport: DESKTOP,
					colorScheme: "light",
					allowWarnings: "the test model",
				},
				context,
			);
			page = opened;
			const { browser: b, server: t } = opened;
			const world = await setUp(t, opened, folder);
			const old = await makeSession(t, opened, world, folder, "Existing session");
			await page.open(sessionPath(world, old));
			await until(b, `document.querySelector(${JSON.stringify(FIELD)}) !== null`);
			await until(b, SINCE_STORED);
			await wait(500);
			assert.equal(
				await b.evaluate<boolean>('document.querySelector("[data-tasks-pane]") === null'),
				true,
				"an existing session is left as it was",
			);
			assert.equal(
				await b.evaluate<boolean>(
					'document.querySelector("[data-coding-chip=\\"side:powerpack.tasks.pane\\"]") === null',
				),
				true,
			);

			const later = await makeSession(t, opened, world, folder, "Made before opened");
			await page.open(sessionPath(world, later));
			await until(b, `document.querySelector("[data-tasks-pane]") !== null`);
			await until(b, `document.querySelector(${JSON.stringify(FIELD)}) !== null`);
			assert.deepEqual(b.errors, []);
			assert.deepEqual(t.errors, []);
		} finally {
			await page?.close(context);
			if (folder !== undefined) await rm(folder, { recursive: true, force: true });
		}
	},
);

it("does not open Tasks on a phone, and keeps a pane the person already opened", { skip: BROWSER_SKIP }, async () => {
	let folder: string | undefined;
	let page: Awaited<ReturnType<typeof openPage>> | undefined;
	try {
		folder = await mkdtemp(join(tmpdir(), "tasks-auto-"));
		const opened = await openPage(
			{
				plugins: [ROOT, TEST_MODEL_PROVIDER],
				as: owner,
				viewport: PHONE,
				colorScheme: "light",
				allowWarnings: "the test model",
			},
			context,
		);
		page = opened;
		const { browser: b, server: t } = opened;
		const world = await setUp(t, opened, folder);
		const old = await makeSession(t, opened, world, folder, "Existing session");
		await page.open(sessionPath(world, old));
		await until(b, `document.querySelector(${JSON.stringify(FIELD)}) !== null`);
		await until(b, SINCE_STORED);
		const fresh = await makeSession(t, opened, world, folder, "New on a phone");
		await page.open(sessionPath(world, fresh));
		await until(b, `document.querySelector(${JSON.stringify(FIELD)}) !== null`);
		await wait(500);
		assert.equal(
			await b.evaluate<boolean>('document.querySelector("[data-tasks-pane]") === null'),
			true,
			"no Tasks pane on a phone",
		);
		assert.equal(
			await b.evaluate<boolean>(
				'document.querySelector("[data-coding-chip=\\"side:powerpack.tasks.pane\\"]") === null',
			),
			true,
			"not even a chip on the phone's strip",
		);

		// Widening the same phone session does not pop it either: the phone marked it handled.
		await b.size(DESKTOP);
		await until(b, 'document.querySelector("[data-pane-layout]") !== null');
		await wait(500);
		assert.equal(
			await b.evaluate<boolean>('document.querySelector("[data-tasks-pane]") === null'),
			true,
			"widening after a phone visit does not open Tasks",
		);
		await b.size(PHONE);
		await until(b, 'document.querySelector("[data-coding-add]") !== null');

		await b.click("[data-coding-add]");
		await until(b, "document.querySelector('[data-coding-add-item=\"pi.files.pane\"]') !== null");
		await b.click('[data-coding-add-item="pi.files.pane"]');
		await until(b, "document.querySelector('[data-coding-chip=\"side:pi.files.pane\"]') !== null");

		await b.size(DESKTOP);
		await until(b, "document.querySelector('[data-pane-close=\"side:pi.files.pane\"]') !== null");
		await wait(500);
		assert.equal(
			await b.evaluate<boolean>('document.querySelector("[data-tasks-pane]") === null'),
			true,
			"another pane open is not replaced or added to",
		);
		assert.equal(
			await b.evaluate<boolean>("document.querySelector('[data-pane-close=\"side:pi.files.pane\"]') !== null"),
			true,
			"the Files pane stays",
		);
		await b.reload();
		await until(b, `document.querySelector(${JSON.stringify(FIELD)}) !== null`);
		await wait(500);
		assert.equal(
			await b.evaluate<boolean>('document.querySelector("[data-tasks-pane]") === null'),
			true,
			"still left alone after a reload",
		);
		assert.equal(
			await b.evaluate<boolean>("document.querySelector('[data-pane-close=\"side:pi.files.pane\"]') !== null"),
			true,
			"the Files pane is kept after a reload",
		);
		assert.deepEqual(b.errors, []);
		assert.deepEqual(t.errors, []);
	} finally {
		await page?.close(context);
		if (folder !== undefined) await rm(folder, { recursive: true, force: true });
	}
});
