// The task list in a real session's side pane: its card, labels, switch, menu and confirmation, at desktop and phone
// widths, light and dark, and squeezed into a 300 px pane. The session holds an invented "Harbor user guide" list.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Project as CodingProject } from "@earendil-works/pi-roam/v1/coding";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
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
		{ id: "t3", content: "Write the booking walkthrough", status: "in_progress" as const, priority: "high" as const },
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
				const provider = await testModelProvider(t, { workspace: pi, by: opened.as }, context);
				const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
				const made = await makeWorkspace(
					things,
					CodingProject,
					{ workspace: pi, name: "Harbor", input: { folder: ids.folder(folder!), model }, by },
					ctx,
				);
				const work = await makeWorkspace(
					things,
					SessionWorkspace,
					{ workspace: made.workspace, name: "Write the user guide", input: {}, by },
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
				return { pi, home: made.workspace, session: work.workspace };
			}, context);

			await page.open(`/w/${pi}/${home}/${session}`);
			await until(b, `document.querySelector("[data-coding-session]") !== null`);
			await until(b, `document.querySelector("[data-coding-add]") !== null`);
			await b.click("[data-coding-add]");
			await until(b, `document.querySelector('[data-coding-add-item="powerpack.tasks.pane"]') !== null`);
			await b.click('[data-coding-add-item="powerpack.tasks.pane"]');
			await until(b, `document.querySelector("[data-tasks-pane] [data-task-list-view]") !== null`);
			await until(b, `document.querySelectorAll("[data-task-item]").length === 6`);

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

			const styles = await b.evaluate<{
				readonly cancelled: string;
				readonly pending: string;
				readonly weight: string;
				readonly blocked: string;
				readonly blockedBackground: string;
				readonly high: string;
			}>(`(() => {
				const style = (selector) => getComputedStyle(document.querySelector(selector));
				return {
					cancelled: style('[data-task-item="t6"] [data-task-text]').textDecorationLine,
					pending: style('[data-task-item="t5"] [data-task-text]').color,
					weight: style('[data-task-item="t3"] [data-task-text]').fontWeight,
					blocked: style("[data-task-blocked]").color,
					blockedBackground: style("[data-task-blocked]").backgroundColor,
					high: style("[data-task-high]").color,
				};
			})()`);
			assert.match(styles.cancelled, /line-through/);
			assert.notEqual(
				await b.evaluate<string | null>(
					`getComputedStyle(document.querySelector('[data-task-item="t6"] [data-task-text]')).color`,
				),
				styles.pending,
				"a cancelled task is muted",
			);
			assert.ok(Number(styles.weight) >= 600, `an in-progress task is stronger (was ${styles.weight})`);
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
				const more = '[data-task-item="t4"] [data-task-more]';
				await b.evaluate(`document.querySelector(${JSON.stringify(more)}).focus()`);
				await b.click(more);
				await until(b, `document.querySelector('[role="menu"]') !== null`);
				const items = await b.evaluate<(string | null)[]>(
					`[...document.querySelectorAll('[role="menuitem"]')].map((one) => one.textContent)`,
				);
				assert.ok(
					items.some((one) => one?.includes("Unblock")),
					"a blocked task offers Unblock",
				);
				assert.equal(
					await b.evaluate<number>(`document.querySelectorAll("[data-task-priority-option]").length`),
					3,
					"the menu lists the three priorities",
				);
				assert.equal(
					await b.evaluate<boolean>(`document.querySelector('[data-task-current=""]') !== null`),
					true,
					"the current priority is marked",
				);
				await b.settled('[role="menu"]');
				await frame(b);
				await b.screenshot(join(SHOTS, "tasks-desktop-light-menu.png"));
				await b.escape();
				await until(b, `document.querySelector('[role="menu"]') === null`);
				await until(b, `document.activeElement === document.querySelector(${JSON.stringify(more)})`);

				await b.evaluate(`document.querySelector(${JSON.stringify(more)}).focus()`);
				await b.click(more);
				await until(b, `document.querySelector('[data-task-action="unblock"]') !== null`);
				await b.click('[data-task-action="unblock"]');
				await until(
					b,
					`document.querySelector('[data-task-item="t4"]')?.getAttribute("data-task-status") === "pending"`,
				);
				await until(b, `document.activeElement === document.querySelector(${JSON.stringify(more)})`);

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
