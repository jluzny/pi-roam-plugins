// Who works on what in a real page: the Agents strip at the top of the Plan, the mark on a task row and a change card,
// the agent lists, Open to a subagent's question, answering and withdrawing it, a second reader, and Implement in a
// new session. Invented names and data only (the seed is in working-seed.ts). Every assertion takes booleans and strings
// (never a DOM node) and every page wait has a deadline of its own.
//
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import {
	type Context,
	BACKGROUND_CONTEXT as context,
	idOf,
	type SessionId,
	SIGN_IN_STORAGE,
	sessionOf,
	ThingsList,
	until,
	uuidv7,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type MachineId, ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	callAnswer,
	DESKTOP,
	ids,
	openPage,
	owner,
	type PagePerson,
	PHONE,
	person,
	SHOTS,
	type TestServer,
	testModelProvider,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { PLUGINS, seedWorking, type WorkingSeed } from "./working-seed.ts";

type Page = Awaited<ReturnType<typeof openPage>>["browser"];
type Line = { readonly key: string; readonly state: string; readonly text: string };

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const q = (selector: string): string => JSON.stringify(selector);
const stripText = '(document.querySelector("[data-openspec-now]")?.innerText ?? "")';

/** Waits for `expression` in the page, failing after `ms` with what was waited for (the page's b.wait has no deadline). */
async function eventually(b: Page, what: string, expression: string, ms = 10_000): Promise<void> {
	const waiting = b.wait(expression);
	// The wait keeps polling when the deadline wins; its late answer is no error of the test.
	waiting.catch(() => {});
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			waiting,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms waiting for ${what}`)), ms);
			}),
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

async function shows(b: Page, selector: string, ms = 10_000): Promise<void> {
	await eventually(b, `an element matching ${selector}`, `document.querySelector(${q(selector)}) !== null`, ms);
}

async function click(b: Page, selector: string): Promise<void> {
	await shows(b, selector);
	await b.click(selector);
}

const frame = (b: Page) =>
	b.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");

/** A screenshot, refusing a page that scrolls sideways (the narrow pane with a long agent name). */
async function shot(b: Page, look: string, step: string): Promise<void> {
	await frame(b);
	const overflow = await b.evaluate<number>(`(() => {
		const pane = document.querySelector("[data-openspec-pane]");
		const over = pane === null ? 0 : pane.scrollWidth - pane.clientWidth;
		return Math.max(over, document.documentElement.scrollWidth - innerWidth);
	})()`);
	assert.ok(overflow <= 1, `${step} scrolls sideways by ${overflow}px`);
	await b.screenshot(join(SHOTS, `working-${look}-${step}.png`));
}

/** The pane's Open command (Ctrl+Alt+O), as a person presses it. */
async function pressCtrlAltO(b: Page): Promise<void> {
	const key = { key: "o", code: "KeyO", windowsVirtualKeyCode: 79, modifiers: 3 };
	await b.call("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
	await b.call("Input.dispatchKeyEvent", { type: "keyUp", ...key });
}

/** Shows the OpenSpec pane beside the chat: its command (works from whichever view the session shows), else the "+" menu. */
async function showPane(b: Page): Promise<void> {
	if (await b.evaluate<boolean>(`document.querySelector(${q("[data-openspec-pane]")}) !== null`)) return;
	await pressCtrlAltO(b);
	try {
		await shows(b, "[data-openspec-pane]", 5000);
	} catch {
		await click(b, "[data-coding-add]");
		await click(b, '[data-coding-add-item="local.plan-openspec.pane"]');
	}
	await shows(
		b,
		"[data-openspec-pane] [data-openspec-list], [data-openspec-pane] [data-openspec-back], [data-openspec-pane] [data-openspec-state], [data-openspec-pane] [data-openspec-open]",
	);
}

/** Back to the project's list of `list`, from whichever page shows. */
async function toList(b: Page, list: string): Promise<void> {
	for (let step = 0; step < 8; step++) {
		const there = await b.evaluate<boolean>(`document.querySelector(${q("[data-openspec-list]")}) !== null`);
		if (there) break;
		await click(b, "[data-openspec-back]");
		await frame(b);
	}
	await click(b, `[data-openspec-list="${list}"]`);
	await frame(b);
}

/** A change's displayed part is there once its text (or missing/empty notice) is. */
const CHANGE_LOADED = `(() => {
	const page = document.querySelector("[data-openspec-open]");
	if (page === null || page.innerText.includes("Loading…")) return false;
	return page.querySelector("[data-openspec-file], [data-openspec-missing], [data-openspec-others], [data-openspec-folded], [data-openspec-open] .quiet") !== null;
})()`;

/** Watches `selector`'s data-state in the DOM: `"absent"` when there is none. */
const stateOf = (selector: string): string =>
	`(document.querySelector(${q(selector)})?.getAttribute("data-state") ?? "absent")`;

const stripLines = (b: Page): Promise<Line[]> =>
	b.evaluate<Line[]>(
		`[...document.querySelectorAll("[data-openspec-now] [data-openspec-worker]")].map((line) => ({ key: line.getAttribute("data-openspec-worker") ?? "", state: line.getAttribute("data-state") ?? "", text: line.textContent ?? "" }))`,
	);

type RowInfo = {
	readonly key: string;
	readonly state: string;
	readonly text: string;
	readonly sub: boolean;
	readonly pad: string;
	readonly color: string;
	readonly dot: number;
	readonly markTitle: string;
	readonly word: string;
	readonly wordClip: string;
	readonly wordWidth: number;
	readonly wordColor: string;
};

/** What a set of agent rows shows and computes: text, state word hiding and colour, mark tooltip and indentation. */
const rowInfos = (b: Page, scope: string): Promise<RowInfo[]> =>
	b.evaluate<RowInfo[]>(
		`[...document.querySelectorAll(${q(`${scope} [data-openspec-worker]`)})].map((row) => {
			const mark = row.querySelector("[data-openspec-worker-mark]");
			const word = row.querySelector("[data-openspec-worker-state]");
			const dot = row.querySelector("[data-openspec-worker-dot]");
			const style = getComputedStyle(row);
			const wordStyle = word === null ? null : getComputedStyle(word);
			const dotBox = dot === null ? null : dot.getBoundingClientRect();
			const wordBox = word === null ? null : word.getBoundingClientRect();
			return {
				key: row.getAttribute("data-openspec-worker") ?? "",
				state: row.getAttribute("data-state") ?? "",
				text: row.textContent ?? "",
				sub: row.querySelector("[data-openspec-worker-subagent]") !== null,
				pad: style.paddingInlineStart,
				color: style.color,
				dot: dotBox === null ? 0 : Math.round(dotBox.width * 10) / 10,
				markTitle: mark === null ? "" : mark.getAttribute("title") ?? "",
				word: word?.textContent ?? "",
				wordClip: wordStyle === null ? "" : wordStyle.clipPath,
				wordWidth: wordBox === null ? 0 : Math.round(wordBox.width * 10) / 10,
				wordColor: wordStyle === null ? "" : wordStyle.color,
			};
		})`,
	);

const stripWorker = (key: string): string =>
	`document.querySelector(${q(`[data-openspec-now] [data-openspec-worker="${key}"]`)})`;

const changeWorker = (change: string, key: string): string =>
	`document.querySelector(${q(`[data-openspec-agents="${change}"] [data-openspec-worker="${key}"]`)})`;

/** The answer field of a question's card in a subagent's tab. */
const ANSWER_FIELD = '[data-subagents-pane] textarea[aria-label="Your answer"]';

/** Waits for the question's card in a subagent's tab, with its answer form. */
async function questionCard(b: Page, question: string): Promise<void> {
	await shows(b, "[data-subagents-pane]");
	await eventually(
		b,
		"the question's card with its form",
		`(document.querySelector("[data-subagents-pane]")?.innerText ?? "").includes(${JSON.stringify(question)}) && document.querySelector(${q(ANSWER_FIELD)}) !== null`,
	);
}

const spawnOr = (child: string, task: string, location: string | undefined, otherwise: string): string => {
	const place = location === undefined ? "" : `, location: { folder: ${JSON.stringify(location)} }`;
	return `if ("pi__subagents__tools__spawn" in tools) return await tools.pi__subagents__tools__spawn({ name: ${JSON.stringify(child)}, task: ${JSON.stringify(task)}${place}, wait: true });\n${otherwise}`;
};

/** This machine's id. */
async function thisMachine(t: TestServer, ctx: Context): Promise<MachineId> {
	return t.host.root(async (root) => {
		const { thing } = await root.get(OneThing, { kind: ThisDevice.name });
		const device = await until(thing, (id) => id !== "", within("this device", root));
		return idOf(ThisDevice, { thing: ids.thing(device), kind: ThisDevice.name })!;
	}, ctx);
}

/** A new session in the project `home`, its main conversation started with "Go." so its script runs. */
async function addSession(
	t: TestServer,
	who: PagePerson,
	home: WorkspaceId,
	machine: MachineId,
	folder: string,
	name: string,
	prefix: string,
	script: readonly string[],
	ctx: Context,
): Promise<{ readonly session: SessionId; readonly path: string }> {
	const by = { kind: "person", person: who.person } as const;
	const provider = await testModelProvider(t, { workspace: home, by: who, script: [...script] }, ctx);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	const input = { model, location: { kind: "folder" as const, location: { machine, folder } } };
	const workspace = await t.host.root(
		async (root) =>
			(await makeWorkspace(await root.get(Things, {}), SessionWorkspace, { workspace: home, name, input, by }, root))
				.workspace,
		ctx,
	);
	const session = sessionOf(workspace);
	const client = await t.client(who, ctx);
	await client.root(async (root) => {
		const things = await root.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
		const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent", root))).rows;
		const agent = await root.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
		const main = (await until(agent.main, (key) => key !== null, within("the conversation", root)))!;
		const feed = await root.get(AgentConversation, { session, conversation: main });
		await withTicks(feed, "send")!.submit({ parts: ["Go."], whenBusy: "steer", requestId: uuidv7() }, root);
	}, ctx);
	return { session, path: `${prefix}${workspace}` };
}

/** A sign-in token of `who` on the test server, as openPage makes one. */
async function issueToken(t: TestServer, who: PagePerson, ctx: Context): Promise<string> {
	return t.host.root(async (root) => {
		const signIns = await root.get(SignIns, {});
		const issued = await signIns.issue(
			{
				person: who.person,
				name: who.name,
				provider: "test",
				subject: who.person,
				label: "browser test",
				kind: "browser",
			},
			root,
		);
		return issued.token;
	}, ctx);
}

for (const [look, viewport, colorScheme] of [
	["desktop-light", DESKTOP, "light"],
	["desktop-dark", DESKTOP, "dark"],
	["phone-light", PHONE, "light"],
	["phone-dark", PHONE, "dark"],
] as const) {
	it(`shows who works on what (${look})`, { skip: BROWSER_SKIP }, async () => {
		let page: Awaited<ReturnType<typeof openPage>> | undefined;
		let seed: WorkingSeed | undefined;
		try {
			page = await openPage(
				{ plugins: PLUGINS, as: owner, viewport, colorScheme, allowWarnings: "the test model" },
				context,
			);
			const { browser: b, server: t } = page;
			const who = page.as;
			seed = await seedWorking(t, who, context);
			const parts = seed.paths.building.split("/");
			const pi = parts[2] as WorkspaceId;
			const home = parts[3] as WorkspaceId;
			const prefix = `/w/${parts[2]}/${parts[3]}/`;
			const machine = await thisMachine(t, context);

			// Two more scripted sessions: one whose very long-named subagent asks the owner only and later withdraws,
			// one that steps several times while the Plan is watched.
			const longName = "dock-2-gate-reviewer-with-an-extraordinarily-long-name-that-keeps-going-0123456789";
			const longQuestion = "Approve the long-name review?";
			await addSession(
				t,
				who,
				home,
				machine,
				seed.folder,
				"Withdraw review",
				prefix,
				[
					callAnswer("codemode", {
						code: spawnOr(
							longName,
							"Review the long name.",
							seed.worktree,
							`return await tools.pi__things__workspace__ask({ question: ${JSON.stringify(longQuestion)}, why: "Ready for a look.", to: [${JSON.stringify(who.person)}] });`,
						),
					}),
					"Waiting for an answer.",
					callAnswer("codemode", {
						code: 'const page = await tools.pi__things__workspace__requests({}); const open = page.rows.find((row) => row.status === "open"); if (open !== undefined) await tools.pi__things__workspace__withdraw({ request: open.request }); return open === undefined ? "None." : "Withdrawn.";',
					}),
					"Withdrawn.",
				],
				context,
			);
			const step = callAnswer("codemode", { code: 'return await tools.bash({ command: "sleep 0.8" });' });
			await addSession(
				t,
				who,
				home,
				machine,
				seed.folder,
				"Stepper",
				prefix,
				[...Array.from({ length: 24 }, () => step), "Done."],
				context,
			);

			const review = seed.keys.reviewer;
			const reviewerSession = seed.keys.reviewerSession;
			const builderMain = seed.keys.builderMain;
			const developer = seed.keys.developer;
			const mainAsker = seed.keys.mainAsker;
			const checker = seed.keys.checker;
			const held = seed.keys.heldMain;
			const askingPath = seed.paths.asking;

			// The pane beside the asking session's chat: the Plan with the Agents strip.
			await page.open(askingPath);
			await shows(b, "[data-coding-session]");
			await shows(b, "[data-composer-field]");
			await showPane(b);
			await shows(b, '[data-openspec-pane] [data-openspec-state="ready"]');
			await toList(b, "plan");
			await shows(b, "[data-openspec-plan]");
			await shows(b, "[data-openspec-now]");
			await eventually(
				b,
				"the strip is titled Agents",
				`document.querySelector("[data-openspec-now] h3")?.textContent === "Agents"`,
			);
			await eventually(
				b,
				"four agents needing a person in the strip",
				`${stripText}.includes("Needs you 4 · Working")`,
			);

			// 1 and 5: the strip, sessions by their most pressing agent, needs-you before working, and the gated call
			// shows needs you, not working.
			const lines = await stripLines(b);
			const infos = await rowInfos(b, "[data-openspec-now]");
			const at = (key: string) => infos.find((info) => info.key === key);
			const reviewMain = at(reviewerSession);
			const reviewInfo = at(review);
			const reviewMainAt = lines.findIndex((line) => line.key === reviewerSession);
			const reviewAt = lines.findIndex((line) => line.key === review);
			assert.equal(
				reviewMainAt !== -1 && reviewMainAt < reviewAt,
				true,
				"the session's main agent sits above its asking subagent",
			);
			assert.equal(lines[reviewMainAt]?.state, "idle", "the idle main of an active session stays in the strip");
			const needsYou = lines.filter((line) => line.state === "needs-you").map((line) => line.key);
			const working = lines.filter((line) => line.state === "working").map((line) => line.key);
			assert.equal(needsYou.length, 4, "four agents need a person");
			assert.equal(needsYou.includes(review), true, "the asking subagent is needs-you");
			assert.equal(needsYou.includes(mainAsker), true, "the asking main agent is needs-you");
			assert.equal(needsYou.includes(held), true, "the gated call's agent is needs-you");
			assert.equal(working.includes(developer), true, "the developer in the worktree is working");
			assert.equal(
				needsYou.every(
					(key) =>
						lines.findIndex((line) => line.key === key) < lines.findIndex((line) => line.state === "working"),
				),
				true,
				"needs-you sessions come before working ones",
			);
			// A subagent is indented and quieter under its session's main agent, with no repeated session name.
			assert.equal(reviewMain?.sub, false);
			assert.equal(reviewMain?.pad, "10px");
			assert.equal(reviewMain?.dot, 7);
			assert.equal(reviewMain?.word, "idle");
			assert.equal(reviewMain?.markTitle, "idle");
			assert.equal(reviewMain?.wordClip !== "none", true, "an idle state word is visually hidden");
			assert.equal(reviewMain?.wordWidth !== undefined && reviewMain.wordWidth <= 1, true);
			assert.equal(reviewInfo?.sub, true);
			assert.equal(reviewInfo?.pad, "20px");
			assert.equal(reviewInfo?.dot, 6);
			assert.equal(reviewInfo?.color === reviewMain?.color, false, "a subagent's row is quieter");
			assert.equal(reviewInfo?.color === reviewMain?.wordColor, true, "a subagent's row uses the secondary colour");
			assert.equal(reviewInfo?.word, "needs you");
			assert.equal(reviewInfo?.markTitle, "needs you");
			assert.equal(reviewInfo?.wordClip, "none", "a needs-you state word is shown");
			assert.equal(reviewInfo?.wordWidth !== undefined && reviewInfo.wordWidth > 1, true);
			assert.equal(
				reviewInfo?.text.includes("Gate review") ?? true,
				false,
				"no repeated session name on a subagent's row",
			);
			assert.equal(reviewMain?.text.includes("Gate review") ?? false, true);
			// The building session's main agent sits above its working subagent, whose working word is hidden.
			const builderMainInfo = at(builderMain);
			const developerInfo = at(developer);
			const builderAt = lines.findIndex((line) => line.key === builderMain);
			const developerAt = lines.findIndex((line) => line.key === developer);
			assert.equal(builderAt !== -1 && builderAt < developerAt, true, "the builder's main agent sits above it");
			assert.equal(builderMainInfo?.sub, false);
			assert.equal(builderMainInfo?.markTitle, "working");
			assert.equal(builderMainInfo?.word, "working");
			assert.equal(builderMainInfo?.wordClip !== "none", true, "a working state word is visually hidden");
			assert.equal(builderMainInfo?.wordWidth !== undefined && builderMainInfo.wordWidth <= 1, true);
			assert.equal(developerInfo?.sub, true);
			assert.equal(developerInfo?.dot, 0, "a working subagent shows the comet, not a dot");
			assert.equal(
				developerInfo?.text.includes("Dock gate build") ?? true,
				false,
				"no repeated session name on the developer's row",
			);
			assert.equal(builderMainInfo?.dot, 0, "working uses the comet, not a dot");
			assert.equal(
				await b.evaluate<string>(stateOf(`[data-openspec-now] [data-openspec-worker="${held}"]`)),
				"needs-you",
				"a held call shows needs you, not working",
			);
			const heldLine = lines.find((line) => line.key === held);
			assert.equal(heldLine?.text.includes("needs you") ?? false, true, "the held call's line says needs you");
			assert.equal(
				await b.evaluate<boolean>(`${stripWorker(checker)} === null`),
				true,
				"the idle subagent is not in the strip",
			);

			// 10: the long agent's name does not make the narrow pane scroll sideways.
			const longLine = lines.find((line) => line.text.includes(longName));
			assert.ok(longLine !== undefined, "the long-named agent is in the strip");
			const longKey = longLine?.key ?? "";
			assert.ok(longKey !== "", "the long-named agent has a key");
			const sideways = await b.evaluate<number>(`(() => {
				const pane = document.querySelector("[data-openspec-pane]");
				const over = pane === null ? 0 : pane.scrollWidth - pane.clientWidth;
				return Math.max(over, document.documentElement.scrollWidth - innerWidth);
			})()`);
			assert.ok(sideways <= 1, `the pane scrolls sideways by ${sideways}px with a long agent name`);
			await shot(b, look, "plan");

			// 8: an agent's steps draw nothing beside the strip.
			const stepper = lines.find((line) => line.text.includes("Stepper"));
			assert.ok(stepper !== undefined, "the stepping agent is in the strip");
			await b.evaluate(`(() => {
				const plan = document.querySelector("[data-openspec-plan]");
				const now = document.querySelector("[data-openspec-now]");
				if (plan === null || now === null) return false;
				window.__mutations = 0;
				window.__observer = new MutationObserver((records) => {
					for (const record of records) {
						if (now.contains(record.target)) continue;
						window.__mutations += 1;
					}
				});
				window.__observer.observe(plan, { subtree: true, childList: true, attributes: true, characterData: true });
				return true;
			})()`);
			await sleep(2500);
			const mutations = await b.evaluate<number>("window.__mutations ?? -1");
			const stepping = await b.evaluate<boolean>(
				`[...document.querySelectorAll("[data-openspec-now] [data-openspec-worker]")].some((one) => (one.textContent ?? "").includes("Stepper") && one.getAttribute("data-state") === "working")`,
			);
			await b.evaluate("window.__observer?.disconnect(); true");
			assert.equal(mutations, 0, "an agent's steps drew nothing beside the strip");
			assert.equal(stepping, true, "the stepping agent was still working while the Plan was watched");

			// 1: a task row carries the mark of its change.
			await click(b, '[data-openspec-milestone="P1"]');
			await shows(b, '[data-openspec-milestone-page="P1"]');
			const badgeOf = (
				task: string,
			): Promise<{ readonly state: string | null; readonly text: string | null } | null> =>
				b.evaluate(`(() => {
					const row = document.querySelector(${q(`[data-openspec-task="${task}"]`)});
					const badge = row === null ? null : row.querySelector("[data-openspec-working]");
					return badge === null ? null : { state: badge.getAttribute("data-state"), text: badge.textContent };
				})()`);
			const gateBadge = await badgeOf("dock-2-gate");
			assert.equal(gateBadge?.state, "needs-you", "the task row carries the mark of its change");
			assert.equal(gateBadge?.text?.includes("3 agents") ?? false, true, "three agents on the change");
			const signBadge = await badgeOf("dock-3-sign");
			assert.equal(signBadge?.state, "needs-you", "the task row of the asking main agent is marked");
			assert.equal(signBadge?.text?.includes("DOCK-3 Sign") ?? false, true, "the mark names the session's agent");
			await shot(b, look, "milestone");

			// The task page's agent list, everyone on it; and 4: the main agent asks, its subagent does not.
			await click(b, '[data-openspec-task="dock-2-gate"]');
			await shows(b, '[data-openspec-task-page="dock-2-gate"]');
			await shows(b, '[data-openspec-agents="dock-2-gate"]');
			assert.equal(
				await b.evaluate<boolean>(
					`${changeWorker("dock-2-gate", review)}?.getAttribute("data-state") === "needs-you"`,
				),
				true,
				"the task page lists the asking subagent as needs you",
			);
			assert.equal(
				await b.evaluate<boolean>(
					`${changeWorker("dock-2-gate", developer)}?.getAttribute("data-state") === "working"`,
				),
				true,
				"the task page lists the developer as working",
			);
			const gateRows = await rowInfos(b, '[data-openspec-agents="dock-2-gate"]');
			const gateAt = (key: string) => gateRows.find((row) => row.key === key);
			assert.equal(gateAt(reviewerSession)?.sub, false);
			assert.equal(gateAt(review)?.sub, true);
			assert.equal(gateAt(review)?.pad, "20px");
			assert.equal(gateAt(reviewerSession)?.pad, "10px");
			assert.equal(
				gateRows.findIndex((row) => row.key === reviewerSession) < gateRows.findIndex((row) => row.key === review),
				true,
				"the task page puts the main agent above its subagent",
			);
			assert.equal(
				gateRows.findIndex((row) => row.key === builderMain) < gateRows.findIndex((row) => row.key === developer),
				true,
				"the task page puts the building session's main agent above its developer",
			);
			assert.equal(gateAt(review)?.markTitle, "needs you");
			assert.equal(gateAt(developer)?.markTitle, "working");
			assert.equal(gateAt(developer)?.wordClip !== "none", true, "the task page hides a working word");
			assert.equal(gateAt(reviewerSession)?.wordClip !== "none", true, "the task page hides an idle word");
			assert.equal(gateAt(review)?.wordClip, "none", "the task page shows a needs-you word");
			assert.equal(
				gateAt(review)?.text.includes("Gate review") ?? true,
				false,
				"no repeated session name in the list",
			);
			// A session's main agent sits above its subagents even when not matched to the change itself; another of
			// the session's subagents may sit between them.
			for (const row of gateRows.filter((one) => one.sub)) {
				const session = row.key.split("/")[0] ?? "";
				const position = gateRows.findIndex((one) => one.key === row.key);
				const above = gateRows
					.slice(0, position)
					.reverse()
					.find((one) => !one.sub && (one.key.split("/")[0] ?? "") === session);
				assert.equal(above !== undefined, true, "each subagent has its session's main agent above it");
			}
			await shot(b, look, "task");
			await click(b, "[data-openspec-back]");
			await shows(b, '[data-openspec-milestone-page="P1"]');
			await click(b, '[data-openspec-task="dock-3-sign"]');
			await shows(b, '[data-openspec-task-page="dock-3-sign"]');
			await shows(b, '[data-openspec-agents="dock-3-sign"]');
			assert.equal(
				await b.evaluate<boolean>(
					`${changeWorker("dock-3-sign", mainAsker)}?.getAttribute("data-state") === "needs-you"`,
				),
				true,
				"the main agent that asked is needs-you",
			);
			assert.equal(
				await b.evaluate<boolean>(`${changeWorker("dock-3-sign", checker)}?.getAttribute("data-state") === "idle"`),
				true,
				"the main agent's subagent, which did not ask, is idle",
			);
			assert.equal(
				await b.evaluate<boolean>(`(${changeWorker("dock-3-sign", checker)}?.textContent ?? "").includes("idle")`),
				true,
				"the subagent's line says idle",
			);
			const signRows = await rowInfos(b, '[data-openspec-agents="dock-3-sign"]');
			const signAt = (key: string) => signRows.find((row) => row.key === key);
			assert.equal(signRows[0]?.key, mainAsker, "the asking main agent sits above its subagent");
			assert.equal(signAt(mainAsker)?.sub, false);
			assert.equal(signAt(checker)?.sub, true);
			assert.equal(signAt(checker)?.dot, 6, "an idle subagent has a smaller dot");
			assert.equal(signAt(mainAsker)?.dot, 7, "its main agent has the full dot");
			assert.equal(
				signAt(checker)?.text.includes("DOCK-3 Sign") ?? true,
				false,
				"no repeated session name on the subagent's row",
			);
			assert.equal(signAt(mainAsker)?.text.includes("DOCK-3 Sign") ?? false, true);
			assert.equal(signAt(checker)?.word, "idle");
			assert.equal(signAt(checker)?.markTitle, "idle");
			assert.equal(signAt(checker)?.wordClip !== "none", true, "the idle word is hidden visually");
			assert.equal(signAt(checker)?.wordWidth !== undefined && signAt(checker)!.wordWidth <= 1, true);
			assert.equal(signAt(mainAsker)?.word, "needs you");
			assert.equal(signAt(mainAsker)?.wordClip, "none", "the needs-you word is shown");

			// 1: a change card carries the mark, and the change's page lists everyone on it.
			await toList(b, "active");
			await shows(b, '[data-openspec-change="dock-2-gate"]');
			const cardBadge = await b.evaluate<{
				readonly state: string | null;
				readonly text: string | null;
			} | null>(`(() => {
				const card = document.querySelector(${q('[data-openspec-change="dock-2-gate"]')});
				const badge = card === null ? null : card.querySelector("[data-openspec-working]");
				return badge === null ? null : { state: badge.getAttribute("data-state"), text: badge.textContent };
			})()`);
			assert.equal(cardBadge?.state, "needs-you", "the change card carries the mark");
			assert.equal(cardBadge?.text?.includes("3 agents") ?? false, true, "three agents on the change card");
			await click(b, '[data-openspec-change="dock-2-gate"]');
			await shows(b, '[data-openspec-open="dock-2-gate"]');
			await eventually(b, "the change's files to load", CHANGE_LOADED);
			await shows(b, '[data-openspec-agents="dock-2-gate"]');
			assert.equal(
				await b.evaluate<boolean>(
					`${changeWorker("dock-2-gate", review)}?.getAttribute("data-state") === "needs-you"`,
				),
				true,
				"the change page lists the asking subagent as needs you",
			);
			const changeRows = await rowInfos(b, '[data-openspec-agents="dock-2-gate"]');
			assert.equal(
				changeRows.findIndex((row) => row.key === reviewerSession) <
					changeRows.findIndex((row) => row.key === review),
				true,
				"the change page list puts the main agent above its subagent",
			);
			await shot(b, look, "change");

			// 2: Open from the pane lands on that subagent's tab, with the question's card in view.
			await b.evaluate('window.__stamp = "pane"');
			await click(b, `[data-openspec-agents="dock-2-gate"] [data-openspec-open-worker="${review}"]`);
			await eventually(
				b,
				"the reviewer's subagent tab beside the session",
				`location.pathname.includes("~side/pi.subagents.pane/") && location.pathname.startsWith(${JSON.stringify(`${askingPath}/-`)})`,
			);
			assert.equal(
				await b.evaluate<string>("String(window.__stamp)"),
				"pane",
				"opening the agent did not reload the page",
			);
			await questionCard(b, "Approve the dock gate review?");

			// 2: and from the OpenSpec page too.
			await page.open("/?app=local.plan-openspec.app");
			await shows(b, "[data-openspec-app] h1", 20_000);
			assert.equal(await b.text("[data-openspec-app] h1"), "Plan & OpenSpec", "the app page names the plugin");
			await shows(b, '[data-openspec-listed="quay"]', 20_000);
			await click(b, '[data-openspec-listed="quay"] [data-openspec-change="dock-2-gate"]');
			await shows(b, '[data-openspec-open="dock-2-gate"]');
			await shows(b, '[data-openspec-agents="dock-2-gate"]');
			await click(b, `[data-openspec-agents="dock-2-gate"] [data-openspec-open-worker="${review}"]`);
			await eventually(
				b,
				"the reviewer's subagent tab from the OpenSpec page",
				`location.pathname.includes("~side/pi.subagents.pane/") && location.pathname.startsWith(${JSON.stringify(`${askingPath}/-`)})`,
			);
			await questionCard(b, "Approve the dock gate review?");

			// 3: answering clears the mark without a reload.
			await b.evaluate('window.__stamp = "answer"');
			await click(b, ANSWER_FIELD);
			await b.type(ANSWER_FIELD, "Looks fine.");
			const sent = await b.evaluate<boolean>(`(() => {
				const pane = document.querySelector("[data-subagents-pane]");
				if (pane === null) return false;
				const buttons = [...pane.querySelectorAll('button[type="submit"]')].filter((one) => one.checkVisibility());
				const button = buttons.find((one) => (one.textContent ?? "").includes("Submit")) ?? buttons[0];
				if (button === undefined) return false;
				button.click();
				return true;
			})()`);
			assert.equal(sent, true, "the question's form has a submit button");
			await eventually(b, "the question answered", `document.querySelector(${q(ANSWER_FIELD)}) === null`);
			await showPane(b);
			assert.equal(
				await b.evaluate<string>("String(window.__stamp)"),
				"answer",
				"answering did not reload the page",
			);
			await toList(b, "plan");
			await shows(b, "[data-openspec-plan]");
			await eventually(b, "the answered agent's mark gone", `${stripWorker(review)} === null`);
			assert.equal(
				await b.evaluate<boolean>(
					`document.querySelector(${q(`[data-openspec-worker="${review}"][data-state="needs-you"]`)}) === null`,
				),
				true,
				"no needs-you mark remains for the answered agent",
			);
			await eventually(b, "three agents needing a person", `${stripText}.includes("Needs you 3")`);

			// 3: withdrawing clears the mark without a reload.
			const cut = longKey.indexOf("/");
			const longSession = longKey.slice(0, cut);
			const longConversation = longKey.slice(cut + 1);
			const client = await t.client(who, context);
			await client.root(async (root) => {
				const feed = await root.get(AgentConversation, {
					session: longSession as SessionId,
					conversation: longConversation as ConversationKey,
				});
				await withTicks(feed, "send")!.submit(
					{ parts: ["Withdraw the request."], whenBusy: "steer", requestId: uuidv7() },
					root,
				);
			}, context);
			await eventually(
				b,
				"the withdrawn question's mark gone",
				`${stateOf(`[data-openspec-now] [data-openspec-worker="${longKey}"]`)} !== "needs-you"`,
			);
			await eventually(b, "two agents needing a person", `${stripText}.includes("Needs you 2")`);
			assert.equal(
				await b.evaluate<string>("String(window.__stamp)"),
				"answer",
				"withdrawing did not reload the page",
			);

			// 6: a second person who sees the session but was not asked sees no needs-you.
			const ownerToken = await b.evaluate<string | null>(`localStorage.getItem(${JSON.stringify(SIGN_IN_STORAGE)})`);
			assert.notEqual(ownerToken, null, "the owner has a token");
			const sessions = [...new Set(Object.values(seed.paths).map((path) => path.split("/").at(-1) ?? ""))].filter(
				(id) => id !== "",
			) as WorkspaceId[];
			const bo = await person(t, { name: "Bo", in: [pi, home, ...sessions], role: "editor" }, context);
			const boToken = await issueToken(t, bo, context);
			await b.evaluate(`localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)}, ${JSON.stringify(boToken)})`);
			await page.open(askingPath);
			await shows(b, "[data-coding-session]");
			await showPane(b);
			await shows(b, '[data-openspec-pane] [data-openspec-state="ready"]');
			await toList(b, "plan");
			await shows(b, "[data-openspec-plan]");
			await shows(b, "[data-openspec-now]");
			await eventually(b, "Bo sees the agents working", `${stripText}.includes("Working")`);
			assert.equal(
				await b.evaluate<boolean>(
					'document.querySelectorAll("[data-openspec-worker][data-state=\\"needs-you\\"]").length === 0',
				),
				true,
				"a second person who was not asked sees no needs-you",
			);

			// 6: someone without a role at the private session sees nothing of it.
			const cy = await person(t, { name: "Cy" }, context);
			const cyToken = await issueToken(t, cy, context);
			await b.evaluate(`localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)}, ${JSON.stringify(cyToken)})`);
			await page.open(askingPath);
			await shows(b, "[data-things-not-available]");
			assert.equal(
				await b.evaluate<boolean>(
					'(document.querySelector("[data-things-not-available]")?.textContent ?? "").includes("Not available")',
				),
				true,
				"a person without a role at the session is told it is not available",
			);
			await sleep(600);
			assert.equal(
				await b.evaluate<boolean>(
					'document.querySelector("[data-openspec-worker]") !== null || document.querySelector("[data-openspec-now]") !== null',
				),
				false,
				"a person without a role at the session sees no agent of it",
			);
			assert.equal(
				await b.evaluate<boolean>('document.querySelector("[data-transcript-user]") !== null'),
				false,
				"a person without a role reads none of the session's messages",
			);

			// 9: Implement in a new session starts one in the chat's project, with the request in its message box, not
			// sent, and the change pinned.
			await b.evaluate(`localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)}, ${JSON.stringify(ownerToken)})`);
			await page.open(askingPath);
			await shows(b, "[data-coding-session]");
			await shows(b, "[data-composer-field]");
			await showPane(b);
			await shows(b, '[data-openspec-pane] [data-openspec-state="ready"]');

			// 2: Open on a main agent opens its session's chat; for the chat it is in, the chat shows even on a phone,
			// where the pane is a tab in front.
			const mainAskPath = seed.paths.mainAsk;
			await toList(b, "plan");
			await shows(b, "[data-openspec-now]");
			await eventually(b, "two agents needing a person in the strip", `${stripText}.includes("Needs you 2")`);
			await click(b, `[data-openspec-now] [data-openspec-open-worker="${mainAsker}"]`);
			await eventually(
				b,
				"the main agent's session open",
				`location.pathname === ${JSON.stringify(mainAskPath)} || location.pathname.startsWith(${JSON.stringify(`${mainAskPath}/`)})`,
			);
			await shows(b, "[data-coding-session]");
			await shows(b, "[data-composer-field]");
			await showPane(b);
			await shows(b, '[data-openspec-pane] [data-openspec-state="ready"]');
			await toList(b, "plan");
			await shows(b, "[data-openspec-now]");
			await click(b, `[data-openspec-now] [data-openspec-open-worker="${mainAsker}"]`);
			await eventually(
				b,
				"the chat shown when Open names the chat already in",
				`document.querySelector("[data-composer-field]")?.checkVisibility() === true`,
			);
			await showPane(b);
			await shows(b, '[data-openspec-pane] [data-openspec-state="ready"]');
			await toList(b, "active");
			await click(b, '[data-openspec-change="dock-2-gate"]');
			await shows(b, '[data-openspec-open="dock-2-gate"]');
			await click(b, "[data-openspec-more]");
			await click(b, '[data-openspec-action="implement-new"]');
			await eventually(
				b,
				"the new session opened",
				`location.pathname !== ${JSON.stringify(askingPath)} && location.pathname.startsWith(${JSON.stringify(prefix)}) && location.pathname.split("/").length === 5`,
			);
			const newPath = await b.evaluate<string>("location.pathname");
			assert.equal(newPath.startsWith(prefix), true, "the new session is in the chat's project");
			assert.notEqual(newPath.split("/").at(-1), askingPath.split("/").at(-1), "the new session is not this chat");
			await shows(b, "[data-coding-session]");
			await shows(b, "[data-composer-field]");
			await eventually(
				b,
				"the written request in the message box",
				`(document.querySelector("[data-composer-field]")?.textContent ?? "").includes("Implement the OpenSpec change") && (document.querySelector("[data-composer-field]")?.textContent ?? "").includes("AGENTS.md")`,
			);
			await shows(b, '[data-openspec-pinned-change="dock-2-gate"]');
			await sleep(700);
			assert.equal(
				await b.evaluate<boolean>(
					'((document.querySelector("[data-composer-field]")?.textContent ?? "").includes("AGENTS.md"))',
				),
				true,
				"the request stays in the message box, not sent",
			);
			assert.equal(
				await b.evaluate<boolean>('document.querySelector("[data-transcript-user]") === null'),
				true,
				"nothing was sent",
			);

			await b.leave();
			assert.deepEqual(b.errors, [], "the page reported no error");
			assert.deepEqual(t.errors, [], "the server reported no error");
		} finally {
			await page?.close(context);
			if (seed !== undefined) await rm(seed.parent, { recursive: true, force: true });
		}
	});
}
