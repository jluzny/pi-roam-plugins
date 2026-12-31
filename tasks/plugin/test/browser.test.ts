// The task list in a real session's side pane: its card, labels, switch, menu and confirmation, at desktop and phone
// widths, light and dark, and squeezed into a 300 px pane. The session holds an invented "Harbor user guide" list.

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
	ThingsList,
	until as untilWatch,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project as CodingProject } from "@earendil-works/pi-roam/v1/coding";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { makeThing, makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	callAnswer,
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
import { TaskListKind } from "../contract.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

type Page = Awaited<ReturnType<typeof openPage>>["browser"];

const HARBOR = {
	explanation: "Plan for the Harbor user guide",
	items: [
		{ id: "t1", content: "Outline the user guide", status: "completed" as const, priority: "high" as const },
		{
			id: "t2",
			content: "Write the signing-in and setup steps",
			status: "completed" as const,
			priority: "medium" as const,
			note: "Drafted in the shared folder.",
		},
		{
			id: "t3",
			content: "Write the booking walkthrough",
			status: "in_progress" as const,
			priority: "high" as const,
			note: "Cover the harbour office's quiet weeks.",
		},
		{
			id: "t4",
			content: "Explain deposits and payments",
			status: "blocked" as const,
			priority: "medium" as const,
			note: "Waiting on the accounts team.",
		},
		{
			id: "t5",
			content:
				"Add a troubleshooting section, covering the harbour office's opening hours, the booking calendar's quiet weeks, and what to do when the manifest check fails at the quay",
			status: "pending" as const,
			priority: "low" as const,
			note: "Ask the quay office for the current wording.",
		},
		{ id: "t6", content: "Draft a press release", status: "cancelled" as const, priority: "medium" as const },
	],
};

const SUBAGENT = "booking-calendar-developer";
const SPAWN_OR_SLEEP = `if ("pi__subagents__tools__spawn" in tools) return await tools.pi__subagents__tools__spawn({ name: "${SUBAGENT}", task: "Draft the booking walkthrough." });\nreturn await tools.bash({ command: "sleep 120" });`;
const STOP_SUBAGENT = `if ("pi__subagents__tools__stop" in tools) return await tools.pi__subagents__tools__stop({ name: "${SUBAGENT}" });\nreturn "Stopped.";`;

const LOOKS = [
	{ name: "desktop-light", viewport: DESKTOP, colorScheme: "light", narrow: false },
	{ name: "desktop-dark", viewport: DESKTOP, colorScheme: "dark", narrow: false },
	{ name: "narrow-light", viewport: DESKTOP, colorScheme: "light", narrow: true },
	{ name: "phone-light", viewport: PHONE, colorScheme: "light", narrow: false },
	{ name: "phone-dark", viewport: PHONE, colorScheme: "dark", narrow: false },
] as const;

const frame = (b: Page) =>
	b.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");

/** Waits for `expression`, failing in a few seconds with it rather than hanging out the case's timeout. */
async function until(b: Page, expression: string, timeout = 15000): Promise<void> {
	const start = Date.now();
	while (!(await b.evaluate<boolean>(`Boolean(${expression})`))) {
		if (Date.now() - start > timeout) throw new Error(`timed out waiting for: ${expression}`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

/** Squeezes the side pane to `width` px by dragging its divider, and answers its new width. */
async function dragPaneTo(b: Page, width: number): Promise<number> {
	const start = await b.evaluate<{ readonly x: number; readonly y: number; readonly pane: number } | null>(`(() => {
		const pane = document.querySelector("[data-tasks-pane]");
		if (pane === null) return null;
		const dividers = [...document.querySelectorAll("[data-pane-divider]")];
		const divider = dividers.find((one) => one.parentElement?.contains(pane));
		if (divider === undefined) return null;
		divider.setAttribute("data-tasks-test-divider", "");
		const box = divider.getBoundingClientRect();
		const paneBox = pane.getBoundingClientRect();
		return { x: box.left + box.width / 2, y: box.top + Math.min(200, box.height / 2), pane: paneBox.width };
	})()`);
	assert.notEqual(start, null, "the pane has a divider");
	const delta = start!.pane - width;
	await b.drag("[data-tasks-test-divider]", start!.x + delta, start!.y);
	await frame(b);
	const now = await b.evaluate<number>(`document.querySelector("[data-tasks-pane]").getBoundingClientRect().width`);
	await b.evaluate(`document.querySelector("[data-tasks-test-divider]")?.removeAttribute("data-tasks-test-divider")`);
	return now;
}

for (const look of LOOKS) {
	it(`shows the task list beside its chat (${look.name})`, { skip: BROWSER_SKIP }, async () => {
		let folder: string | undefined;
		let page: Awaited<ReturnType<typeof openPage>> | undefined;
		try {
			folder = await mkdtemp(join(tmpdir(), "tasks-page-"));
			const opened = await openPage(
				{
					plugins: [ROOT, TEST_MODEL_PROVIDER],
					as: owner,
					viewport: look.viewport,
					colorScheme: look.colorScheme,
					allowWarnings: "the test model",
				},
				context,
			);
			page = opened;
			const { browser: b, server: t } = opened;
			const by = { kind: "person", person: opened.as.person } as const;
			const { pi, home, session } = await t.host.root(async (ctx) => {
				const things = await ctx.get(Things, {});
				const pi = await things.pi({}, ctx);
				const provider = await testModelProvider(
					t,
					{
						workspace: pi,
						by: opened.as,
						script: [
							callAnswer("codemode", { code: SPAWN_OR_SLEEP }),
							"Done.",
							callAnswer("codemode", { code: STOP_SUBAGENT }),
							"Done.",
							callAnswer("codemode", { code: 'return await tools.bash({ command: "sleep 3" });' }),
							"Done.",
						],
					},
					context,
				);
				const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
				const made = await makeWorkspace(
					things,
					CodingProject,
					{ workspace: pi, name: "Harbor", input: { folder: ids.folder(folder!), model }, by },
					ctx,
				);
				const { thing: deviceThing } = await ctx.get(OneThing, { kind: ThisDevice.name });
				const device = await untilWatch(deviceThing, (id) => id !== "", within("this device", ctx));
				const machine = idOf(ThisDevice, { thing: ids.thing(device), kind: ThisDevice.name })!;
				const work = await makeWorkspace(
					things,
					SessionWorkspace,
					{
						workspace: made.workspace,
						name: "Write the user guide",
						input: { model, location: { kind: "folder", location: { machine, folder: folder! } } },
						by,
					},
					ctx,
				);
				await makeThing(
					things,
					TaskListKind,
					{
						workspace: work.workspace,
						name: "Tasks",
						input: HARBOR,
						by,
					},
					ctx,
				);
				return { pi, home: made.workspace, session: sessionOf(work.workspace) };
			}, context);

			const sessionPath = `/w/${pi}/${home}/${session}`;
			const openTasksPane = async () => {
				await until(b, `document.querySelector("[data-coding-session]") !== null`);
				await until(b, `document.querySelector("[data-coding-add]") !== null`);
				if (!(await b.evaluate<boolean>('document.querySelector("[data-tasks-pane]") !== null'))) {
					await b.click("[data-coding-add]");
					await until(b, `document.querySelector('[data-coding-add-item="powerpack.tasks.pane"]') !== null`);
					await b.click('[data-coding-add-item="powerpack.tasks.pane"]');
				}
				await until(b, `document.querySelector("[data-tasks-pane] [data-task-list-view]") !== null`);
				await until(b, `document.querySelectorAll("[data-task-item]").length === 6`);
			};
			const sendMain = async (text: string) => {
				const client = await t.client(opened.as, context);
				await client.root(async (root) => {
					const things = await root.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
					const [row] = (await untilWatch(things.list, (list) => list.rows.length > 0, within("the agent", root)))
						.rows;
					const agent = await root.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
					const main = (await untilWatch(agent.main, (key) => key !== null, within("the conversation", root)))!;
					const feed = await root.get(AgentConversation, { session, conversation: main });
					await withTicks(feed, "send")!.submit({ parts: [text], whenBusy: "steer", requestId: uuidv7() }, root);
				}, context);
			};
			await page.open(sessionPath);
			await openTasksPane();

			let paneWidth = 0;
			if (look.narrow) {
				paneWidth = await dragPaneTo(b, 300);
				assert.ok(paneWidth >= 285 && paneWidth <= 325, `the pane is about 300 px wide (was ${paneWidth})`);
			}

			const text = await b.text("[data-task-list-view]");
			assert.match(text, /Plan for the Harbor user guide/);
			assert.match(text, /2 of 5 tasks done/);
			assert.match(text, /40%/);
			assert.match(text, /Explain deposits and payments/);
			assert.match(text, /Add a troubleshooting section/);
			assert.equal(
				await b.evaluate<boolean>(
					`document.querySelector('[data-task-item="t4"] [data-task-blocked]')?.textContent === "Blocked"`,
				),
				true,
			);
			assert.equal(
				await b.evaluate<number>(`document.querySelectorAll("[data-task-high]").length`),
				2,
				"High shows on high tasks only",
			);
			assert.equal(
				await b.evaluate<string | null>(
					`document.querySelector('[data-task-item="t3"] [data-task-check]')?.getAttribute("aria-label") ?? null`,
				),
				"Write the booking walkthrough",
			);
			assert.equal(
				await b.evaluate<string | null>(
					`document.querySelector('[data-task-item="t4"] [data-task-more]')?.getAttribute("aria-label") ?? null`,
				),
				"Actions for “Explain deposits and payments”",
			);

			const mark = await b.evaluate<{
				readonly count: number;
				readonly beforeTitle: boolean;
				readonly lineCentre: number;
				readonly noteLeft: number;
				readonly firstLineLeft: number;
				readonly wrappedLefts: readonly number[];
				readonly labelAtEnd: boolean;
				readonly idle: boolean;
				readonly working: boolean;
			}>(`(() => {
				const row = document.querySelector('[data-task-item="t3"]');
				const slot = row.querySelector("[data-task-in-progress]");
				const text = row.querySelector("[data-task-text]");
				const note = row.querySelector("[data-task-note]");
				const label = row.querySelector("[data-task-high]");
				const range = document.createRange();
				range.selectNodeContents(text);
				const lines = [...range.getClientRects()];
				const box = (element) => element.getBoundingClientRect();
				return {
					count: document.querySelectorAll("[data-task-in-progress]").length,
					beforeTitle: slot.compareDocumentPosition(text) & 4,
					lineCentre: (box(slot).top + box(slot).bottom) / 2 - (lines[0].top + lines[0].bottom) / 2,
					noteLeft: box(note).left,
					firstLineLeft: lines[0].left,
					wrappedLefts: lines.slice(1).map((line) => line.left),
					labelAtEnd: label !== null && label.compareDocumentPosition(text) & 2,
					idle: slot.querySelector("[data-task-idle-dot]") !== null,
					working: slot.querySelector("[data-working]") !== null,
				};
			})()`);
			assert.equal(mark.count, 1, "only the in-progress row gets a mark");
			assert.equal(Boolean(mark.beforeTitle), true, "the mark comes before the title");
			assert.ok(Math.abs(mark.lineCentre) <= 1.5, `the mark centres on the title's first line (${mark.lineCentre})`);
			assert.ok(Math.abs(mark.noteLeft - mark.firstLineLeft) <= 1, "the note aligns with the title's start");
			for (const left of mark.wrappedLefts) {
				assert.ok(Math.abs(left - mark.firstLineLeft) <= 1, `wrapped lines align with the title's start (${left})`);
			}
			assert.equal(Boolean(mark.labelAtEnd), true, "labels stay after the title");
			assert.equal(mark.idle && !mark.working, true, "an idle agent's mark is a static dot");

			const styles = await b.evaluate<{
				readonly completed: string;
				readonly completedDecoration: string;
				readonly cancelled: string;
				readonly cancelledDecoration: string;
				readonly note: string;
				readonly secondary: string;
				readonly pending: string;
				readonly pendingWeight: string;
				readonly weight: string;
				readonly blocked: string;
				readonly blockedBackground: string;
				readonly high: string;
			}>(`(() => {
				const style = (selector) => getComputedStyle(document.querySelector(selector));
				const probe = document.createElement("span");
				probe.style.color = "var(--semantic-color-text-secondary)";
				document.body.append(probe);
				const secondary = getComputedStyle(probe).color;
				probe.remove();
				return {
					completed: style('[data-task-item="t1"] [data-task-text]').color,
					completedDecoration: style('[data-task-item="t1"] [data-task-text]').textDecorationLine,
					cancelled: style('[data-task-item="t6"] [data-task-text]').color,
					cancelledDecoration: style('[data-task-item="t6"] [data-task-text]').textDecorationLine,
					note: style('[data-task-item="t2"] [data-task-note]').color,
					secondary,
					pending: style('[data-task-item="t5"] [data-task-text]').color,
					pendingWeight: style('[data-task-item="t5"] [data-task-text]').fontWeight,
					weight: style('[data-task-item="t3"] [data-task-text]').fontWeight,
					blocked: style("[data-task-blocked]").color,
					blockedBackground: style("[data-task-blocked]").backgroundColor,
					high: style("[data-task-high]").color,
				};
			})()`);
			assert.equal(styles.completed, styles.secondary, "a done task uses the session list's quiet colour");
			assert.equal(styles.cancelled, styles.secondary, "a cancelled task uses the same quiet colour");
			assert.equal(styles.note, styles.secondary, "a done task's note keeps its quiet colour");
			assert.equal(styles.completedDecoration, "none", "a done task has no strike-through");
			assert.match(styles.cancelledDecoration, /line-through/);
			assert.notEqual(styles.pending, styles.secondary, "a plain task stays in the primary text colour");
			const boxes = await b.evaluate<{
				readonly doneChecked: string | null;
				readonly doneDisabled: boolean;
				readonly cancelledChecked: string | null;
				readonly cancelledDisabled: boolean;
			}>(`(() => {
				const box = (selector) => document.querySelector(selector);
				const checked = (el) => el.getAttribute("aria-checked") ?? (el.checked ? "true" : "false");
				const disabled = (el) => el.hasAttribute("disabled") || el.getAttribute("aria-disabled") === "true";
				const done = box('[data-task-item="t1"] [data-task-check]');
				const cancelled = box('[data-task-item="t6"] [data-task-check]');
				return {
					doneChecked: checked(done),
					doneDisabled: disabled(done),
					cancelledChecked: checked(cancelled),
					cancelledDisabled: disabled(cancelled),
				};
			})()`);
			assert.equal(boxes.doneChecked, "true", "a done task is ticked");
			assert.equal(boxes.doneDisabled, false, "a done task's tick is enabled");
			assert.equal(boxes.cancelledChecked, "false", "a cancelled task is not ticked");
			assert.equal(boxes.cancelledDisabled, true, "a cancelled task's tick is disabled");
			assert.equal(styles.weight, "500", "an in-progress task uses the medium weight");
			assert.equal(styles.pendingWeight, "400", "plain rows keep the normal weight");
			assert.ok(
				Number(styles.weight) > Number(styles.pendingWeight),
				"an in-progress task is stronger than plain rows",
			);
			const font = await b.evaluate<{
				readonly w400: number;
				readonly w500: number;
				readonly family: string;
			}>(`(() => {
				const cs = getComputedStyle(document.querySelector('[data-task-item="t5"] [data-task-text]'));
				const ctx = document.createElement("canvas").getContext("2d");
				const sample = "Write the booking walkthrough";
				ctx.font = \`400 \${cs.fontSize} \${cs.fontFamily}\`;
				const w400 = ctx.measureText(sample).width;
				ctx.font = \`500 \${cs.fontSize} \${cs.fontFamily}\`;
				const w500 = ctx.measureText(sample).width;
				return { w400, w500, family: cs.fontFamily };
			})()`);
			assert.ok(
				Math.abs(font.w500 - font.w400) > 0.01,
				`500 renders differently from 400 (${font.w400}px vs ${font.w500}px in ${font.family})`,
			);
			assert.notEqual(styles.blocked, styles.high, "blocked uses the warning colour, not the quiet tag's");
			assert.notEqual(styles.blockedBackground, "rgba(0, 0, 0, 0)");

			if (look.viewport.phone) {
				// On touch, the menu's 48 px target shares the first line's centre and one-line rows stay as tall as it is.
				const geometry = await b.evaluate<{
					readonly check: number;
					readonly text: number;
					readonly more: number;
					readonly rowHeight: number;
					readonly targetWidth: number;
					readonly targetHeight: number;
					readonly buttons: readonly { readonly top: number; readonly bottom: number }[];
				}>(`(() => {
					const row = document.querySelector('[data-task-item="t1"]');
					const centre = (element) => {
						const box = element.getBoundingClientRect();
						return (box.top + box.bottom) / 2;
					};
					const more = row.querySelector("[data-task-more]");
					const target = more.getBoundingClientRect();
					return {
						check: centre(row.querySelector("[data-task-check]")),
						text: centre(row.querySelector("[data-task-text]")),
						more: centre(more),
						rowHeight: row.getBoundingClientRect().height,
						targetWidth: target.width,
						targetHeight: target.height,
						buttons: [...document.querySelectorAll("[data-task-more]")].map((element) => {
							const box = element.getBoundingClientRect();
							return { top: box.top, bottom: box.bottom };
						}),
					};
				})()`);
				assert.ok(
					Math.abs(geometry.check - geometry.more) <= 1,
					`checkbox and menu share a centre line (${geometry.check} vs ${geometry.more})`,
				);
				assert.ok(
					Math.abs(geometry.text - geometry.more) <= 1,
					`text and menu share a centre line (${geometry.text} vs ${geometry.more})`,
				);
				assert.ok(
					geometry.rowHeight >= 44 && geometry.rowHeight <= 52,
					`a one-line row stays compact (was ${geometry.rowHeight})`,
				);
				assert.ok(
					geometry.targetWidth >= 47.5 && geometry.targetHeight >= 47.5,
					`the menu target keeps its touch size (${geometry.targetWidth}x${geometry.targetHeight})`,
				);
				for (let index = 1; index < geometry.buttons.length; index += 1) {
					assert.ok(
						geometry.buttons[index - 1]!.bottom <= geometry.buttons[index]!.top + 0.5,
						"neighbouring row targets do not overlap",
					);
				}
			}

			const overflow = await b.evaluate<number>(`(() => {
				const pane = document.querySelector("[data-tasks-pane]");
				if (pane === null) return 0;
				return Math.max(pane.scrollWidth - pane.clientWidth, document.documentElement.scrollWidth - innerWidth);
			})()`);
			assert.ok(overflow <= 1, `${look.name} scrolls sideways by ${overflow}px`);

			await frame(b);
			await b.screenshot(join(SHOTS, `tasks-${look.name}.png`));

			// A working subagent: the Agents section lists it beside the idle main agent, with Open and the spinning mark.
			await sendMain("Go.");
			await until(b, `document.querySelector("[data-task-agents]") !== null`);
			await until(
				b,
				`document.querySelector('[data-task-agent][data-state="working"]') !== null && document.querySelector('[data-task-agent][data-state="idle"]') !== null`,
			);
			const agents = await b.evaluate<{
				readonly heading: string;
				readonly primary: string;
				readonly secondary: string;
				readonly negative: string;
				readonly weight: string;
				readonly lines: readonly {
					readonly state: string | null;
					readonly text: string;
					readonly open: string | null;
					readonly working: boolean;
					readonly dot: boolean;
					readonly title: string | null;
					readonly stateWord: string | null;
					readonly stateHidden: boolean;
					readonly markWidth: number | null;
					readonly markLeft: number | null;
					readonly nameLeft: number | null;
					readonly openRight: number | null;
					readonly nameColor: string | null;
					readonly nameWeight: string | null;
					readonly borderTop: string;
				}[];
			}>(`(() => {
				const probe = (style) => {
					const span = document.createElement("span");
					Object.assign(span.style, style);
					document.body.append(span);
					const computed = getComputedStyle(span);
					const value = { color: computed.color, weight: computed.fontWeight };
					span.remove();
					return value;
				};
				const primary = probe({ color: "var(--semantic-color-text-primary)" }).color;
				const secondary = probe({ color: "var(--semantic-color-text-secondary)" }).color;
				const negative = probe({ color: "var(--semantic-color-text-negative)" }).color;
				const weight = probe({ font: "var(--semantic-typography-ui-secondary)" }).weight;
				const section = document.querySelector("[data-task-agents]");
				return {
					heading: section?.querySelector("h3")?.textContent ?? "",
					primary,
					secondary,
					negative,
					weight,
					lines: [...document.querySelectorAll("[data-task-agent]")].map((line) => {
						const mark = line.querySelector("[data-task-agent-mark]");
						const name = line.querySelector("[data-task-agent-name]");
						const stateWord = line.querySelector("[data-task-agent-state]");
						const openButton = line.querySelector("[data-task-open-agent]");
						return {
							state: line.getAttribute("data-state"),
							text: line.textContent ?? "",
							open: openButton?.getAttribute("aria-label") ?? null,
							working: line.querySelector("[data-working]") !== null,
							dot: line.querySelector("[data-task-agent-dot]") !== null,
							title: mark?.getAttribute("title") ?? null,
							stateWord: stateWord?.textContent ?? null,
							stateHidden: stateWord !== null && getComputedStyle(stateWord).position === "absolute",
							markWidth: mark === null ? null : mark.getBoundingClientRect().width,
							markLeft: mark === null ? null : mark.getBoundingClientRect().left,
							nameLeft: name === null ? null : name.getBoundingClientRect().left,
							openRight: openButton === null ? null : openButton.getBoundingClientRect().right,
							nameColor: name === null ? null : getComputedStyle(name).color,
							nameWeight: name === null ? null : getComputedStyle(name).fontWeight,
							borderTop: getComputedStyle(line).borderBlockStartWidth,
						};
					}),
				};
			})()`);
			assert.equal(agents.heading, "Agents");
			assert.equal(agents.lines.length, 2, "the main session and the working subagent are listed, no finished ones");
			const mainLine = agents.lines[0];
			const subLine = agents.lines[1];
			assert.equal(mainLine?.state, "idle", "the main session comes first");
			assert.equal(mainLine?.text.includes("idle"), true, "the idle word stays for screen readers");
			assert.equal(mainLine?.stateWord, "idle");
			assert.equal(mainLine?.stateHidden, true, "the idle word is visually hidden");
			assert.equal(mainLine?.title, "idle", "the dot carries the state as its tooltip");
			assert.equal(mainLine?.text.includes("Write the user guide"), true);
			assert.equal(mainLine?.text.includes("Subagent"), false);
			assert.equal(
				mainLine?.text.match(/Write the user guide/g)?.length,
				1,
				"the main agent names its session once",
			);
			assert.equal(mainLine?.working, false);
			assert.equal(mainLine?.dot, true, "an idle main agent shows the quiet dot");
			assert.equal(mainLine?.open, "Open Write the user guide");
			assert.equal(mainLine?.nameColor, agents.primary);
			assert.equal(mainLine?.nameWeight, agents.weight, "the main name is no heavier than the switcher's");
			assert.equal(mainLine?.borderTop, "0px", "no divider lines between agent rows");
			assert.equal(subLine?.state, "working");
			assert.equal(subLine?.text.includes("Subagent"), true, "screen readers hear that the row is a subagent");
			assert.equal(subLine?.text.includes("working"), true, "the working word stays for screen readers");
			assert.equal(subLine?.stateWord, "working");
			assert.equal(subLine?.stateHidden, true, "the working word is visually hidden");
			assert.equal(subLine?.title, "working", "the mark carries the state as its tooltip");
			assert.equal(subLine?.text.includes(SUBAGENT), true);
			assert.equal(subLine?.text.includes("Write the user guide"), false, "no repeated session name on subagents");
			assert.equal(subLine?.working, true, "a working subagent shows the spinning mark");
			assert.equal(subLine?.dot, false);
			assert.equal(subLine?.open, `Open ${SUBAGENT}`);
			assert.equal(subLine?.nameColor, agents.secondary, "a subagent is quieter than the main session");
			assert.equal(subLine?.nameWeight, agents.weight, "the subagent name is no heavier than the switcher's");
			assert.equal(subLine?.borderTop, "0px", "no divider lines between agent rows");
			assert.ok(
				typeof mainLine?.markWidth === "number" &&
					typeof subLine?.markWidth === "number" &&
					Math.abs(mainLine.markWidth - subLine.markWidth) <= 0.5,
				`the working mark and idle dot share one width box (${mainLine?.markWidth} vs ${subLine?.markWidth})`,
			);
			assert.ok(
				typeof mainLine?.markLeft === "number" &&
					typeof subLine?.markLeft === "number" &&
					subLine.markLeft - mainLine.markLeft >= 8,
				`subagents are indented at the start (${subLine?.markLeft} vs ${mainLine?.markLeft})`,
			);
			assert.ok(
				typeof mainLine?.nameLeft === "number" &&
					typeof subLine?.nameLeft === "number" &&
					subLine.nameLeft - mainLine.nameLeft >= 8,
				`subagent names sit further in than the session's (${subLine?.nameLeft} vs ${mainLine?.nameLeft})`,
			);
			assert.ok(
				typeof mainLine?.openRight === "number" &&
					typeof subLine?.openRight === "number" &&
					Math.abs(mainLine.openRight - subLine.openRight) <= 0.5,
				`Open buttons line up at the end (${mainLine?.openRight} vs ${subLine?.openRight})`,
			);
			const failedColor = await b.evaluate<{ readonly base: string; readonly failed: string }>(`(() => {
				const word = document.querySelector('[data-task-agent][data-state="idle"] [data-task-agent-state]');
				const base = getComputedStyle(word).color;
				word.setAttribute("data-state", "failed");
				const failed = getComputedStyle(word).color;
				word.setAttribute("data-state", "idle");
				return { base, failed };
			})()`);
			assert.notEqual(failedColor.failed, failedColor.base, "the failed word is coloured apart");
			assert.equal(failedColor.failed, agents.negative, "the failed word uses the negative colour");
			const failedDot = await b.evaluate<{ readonly idle: string; readonly failed: string }>(`(() => {
				const mark = document.querySelector('[data-task-agent][data-state="idle"] [data-task-agent-mark]');
				const dot = mark.querySelector("[data-task-agent-dot]");
				const idle = getComputedStyle(dot).backgroundColor;
				const previous = mark.getAttribute("data-state");
				mark.setAttribute("data-state", "failed");
				const failed = getComputedStyle(dot).backgroundColor;
				mark.setAttribute("data-state", previous);
				return { idle, failed };
			})()`);
			assert.notEqual(failedDot.failed, failedDot.idle, "the failed dot is distinct from the idle dot");
			assert.equal(failedDot.failed, agents.negative, "the failed dot uses the negative colour");

			await until(
				b,
				`document.querySelector('[data-task-item="t3"] [data-task-in-progress] [data-working]') !== null`,
			);
			assert.equal(
				await b.evaluate<boolean>(
					`document.querySelector('[data-task-item="t3"] [data-task-in-progress]')?.hasAttribute("data-task-working") && document.querySelector('[data-task-item="t3"] [data-task-idle-dot]') === null`,
				),
				true,
			);
			assert.notEqual(
				await b.evaluate<string>(
					`getComputedStyle(document.querySelector('[data-task-item="t3"] [data-working]')).animationName`,
				),
				"none",
				"the working mark spins",
			);
			assert.equal(
				await b.evaluate<boolean>(
					`Number(getComputedStyle(document.querySelector('[data-task-item="t3"] [data-task-text]')).fontWeight) === 500 && Number(getComputedStyle(document.querySelector('[data-task-item="t5"] [data-task-text]')).fontWeight) === 400`,
				),
				true,
				"an in-progress task keeps its medium weight while the agent works",
			);
			await frame(b);
			await b.screenshot(join(SHOTS, `tasks-${look.name}-working.png`));

			if (look.name === "desktop-light") {
				// Open on the subagent lands on its tab beside the session, without a reload.
				await b.evaluate('window.__tasksStamp = "agents"');
				await b.click('[data-task-agent][data-state="working"] [data-task-open-agent]');
				await until(
					b,
					`location.pathname.includes("~side/pi.subagents.pane/") && location.pathname.startsWith(${JSON.stringify(`${sessionPath}/-`)})`,
				);
				assert.equal(
					await b.evaluate<string>("String(window.__tasksStamp)"),
					"agents",
					"opening the subagent did not reload the page",
				);
				await b.back();
				await until(b, `document.querySelector("[data-tasks-pane] [data-task-list-view]") !== null`);
				await until(b, `document.querySelector('[data-task-agent][data-state="working"]') !== null`);
			}

			// Stop the subagent: it leaves the Agents section and the in-progress task's dot is back.
			await sendMain("Stop the helper.");
			await until(b, `document.querySelector("[data-tasks-pane] [data-working]") === null`);
			await until(b, `document.querySelectorAll("[data-task-agent]").length === 1`);
			const afterStop = await b.evaluate<{
				readonly state: string | null;
				readonly text: string;
				readonly open: string | null;
				readonly working: boolean;
				readonly dot: boolean;
			} | null>(`(() => {
				const line = document.querySelector("[data-task-agent]");
				if (line === null) return null;
				return {
					state: line.getAttribute("data-state"),
					text: line.textContent ?? "",
					open: line.querySelector("[data-task-open-agent]")?.getAttribute("aria-label") ?? null,
					working: line.querySelector("[data-working]") !== null,
					dot: line.querySelector("[data-task-agent-dot]") !== null,
				};
			})()`);
			assert.equal(afterStop?.state, "idle");
			assert.equal(afterStop?.text.includes("Write the user guide"), true);
			assert.equal(afterStop?.open, "Open Write the user guide");
			assert.equal(afterStop?.working, false);
			assert.equal(afterStop?.dot, true);
			assert.equal(
				await b.evaluate<boolean>(`document.querySelector('[data-task-item="t3"] [data-task-idle-dot]') !== null`),
				true,
				"the static dot is back when idle",
			);

			if (look.name === "desktop-light") {
				// Tick an in-progress task: the page and the server agree.
				await b.click('[data-task-item="t3"] [data-task-check]');
				await until(
					b,
					`document.querySelector('[data-task-item="t3"]')?.getAttribute("data-task-status") === "completed"`,
				);
				await until(
					b,
					`document.querySelector("[data-task-progress]")?.getAttribute("data-task-progress") === "3/5"`,
				);
				assert.match(await b.text("[data-task-list-view]"), /3 of 5 tasks done/);

				// Add a task on Enter.
				await b.type("[data-task-add-input]", "Book the ferry crossing");
				await b.enter();
				await until(b, `document.body.innerText.includes("Book the ferry crossing")`);

				// Only open tasks hides completed and cancelled ones; the numbers stay.
				await b.click("[data-task-open-only]");
				await until(b, `document.querySelector('[data-task-item="t1"]') === null`);
				assert.equal(await b.evaluate(`document.querySelector('[data-task-item="t6"]') === null`), true);
				assert.match(await b.text("[data-task-list-view]"), /3 of 6 tasks done/);
				await b.click("[data-task-open-only]");
				await until(b, `document.querySelector('[data-task-item="t1"]') !== null`);

				// A row's menu opens from the keyboard; Escape and an action both return the focus to its button.
				const blockedMore = '[data-task-item="t4"] [data-task-more]';
				await b.evaluate(`document.querySelector(${JSON.stringify(blockedMore)}).focus()`);
				await b.click(blockedMore);
				await until(b, `document.querySelector('[role="menu"]') !== null`);
				const blockedItems = await b.evaluate<(string | null)[]>(
					`[...document.querySelectorAll('[role="menuitem"]')].map((one) => one.textContent)`,
				);
				assert.deepEqual(blockedItems, ["Unblock", "Cancel", "Remove"]);
				assert.equal(
					await b.evaluate<number>(`document.querySelectorAll("[data-task-priority-option]").length`),
					0,
					"the menu lists no priorities",
				);
				await b.settled('[role="menu"]');
				await frame(b);
				await b.screenshot(join(SHOTS, "tasks-desktop-light-menu-blocked.png"));
				await b.escape();
				await until(b, `document.querySelector('[role="menu"]') === null`);
				await until(b, `document.activeElement === document.querySelector(${JSON.stringify(blockedMore)})`);

				const openMore = '[data-task-item="t5"] [data-task-more]';
				await b.evaluate(`document.querySelector(${JSON.stringify(openMore)}).focus()`);
				await b.click(openMore);
				await until(b, `document.querySelector('[role="menu"]') !== null`);
				const openItems = await b.evaluate<(string | null)[]>(
					`[...document.querySelectorAll('[role="menuitem"]')].map((one) => one.textContent)`,
				);
				assert.deepEqual(openItems, ["Cancel", "Remove"]);
				await b.settled('[role="menu"]');
				await frame(b);
				await b.screenshot(join(SHOTS, "tasks-desktop-light-menu-open.png"));
				await b.escape();
				await until(b, `document.querySelector('[role="menu"]') === null`);
				await until(b, `document.activeElement === document.querySelector(${JSON.stringify(openMore)})`);

				await b.evaluate(`document.querySelector(${JSON.stringify(blockedMore)}).focus()`);
				await b.click(blockedMore);
				await until(b, `document.querySelector('[data-task-action="unblock"]') !== null`);
				await b.click('[data-task-action="unblock"]');
				await until(
					b,
					`document.querySelector('[data-task-item="t4"]')?.getAttribute("data-task-status") === "pending"`,
				);
				await until(b, `document.activeElement === document.querySelector(${JSON.stringify(blockedMore)})`);

				// Clear all asks first; Cancel leaves the list.
				await b.click("[data-task-list-more]");
				await until(b, `document.querySelector("[data-task-clear]") !== null`);
				await b.click("[data-task-clear]");
				await until(b, `document.querySelector("[data-things-confirm-go]") !== null`);
				await frame(b);
				await b.screenshot(join(SHOTS, "tasks-desktop-light-confirm.png"));
				await b.click("[data-things-confirm-cancel]");
				await until(b, `document.querySelector("[data-things-confirm-go]") === null`);
				assert.equal(await b.evaluate(`document.querySelectorAll("[data-task-item]").length >= 5`), true);

				// Open on the idle main agent goes to the session's chat, not a subagent tab.
				await b.click('[data-task-agent][data-state="idle"] [data-task-open-agent]');
				await until(
					b,
					`location.pathname.startsWith(${JSON.stringify(sessionPath)}) && document.querySelector("[data-composer-field]")?.checkVisibility() === true`,
				);
				assert.equal(
					await b.evaluate<boolean>('location.pathname.includes("~side/")'),
					false,
					"main Open does not open a subagent tab",
				);
			}

			await b.leave();
			assert.deepEqual(b.errors, []);
			assert.deepEqual(t.errors, []);
		} finally {
			await page?.close(context);
			if (folder !== undefined) await rm(folder, { recursive: true, force: true });
		}
	});
}
