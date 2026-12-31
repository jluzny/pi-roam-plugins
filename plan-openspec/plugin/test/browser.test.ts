// The OpenSpec pane in a real session page: the plan, a milestone, a task, a change with its Plan strip, a spec's
// requirements, a link inside a proposal, Back with its scroll and the pane's Ctrl+Alt+O command, at desktop and
// phone widths, light and dark. By default the project is an invented fixture; OPENSPEC_SHOT_PROJECT names an
// existing folder to read instead, never written into.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Project as CodingProject } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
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

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const GIVEN = process.env.OPENSPEC_SHOT_PROJECT?.trim();
const EXTERNAL = GIVEN !== undefined && GIVEN !== "";

const PLAN = `# PLAN — Demo

## Milestones
- **P1 — First phase.** Build the base ([base](openspec/specs/base/spec.md)).
- **P2 — Second phase.** Ship it ([ship](openspec/specs/ship/spec.md)).

**P1 tasks**
- **P1-A1** First task [base](openspec/specs/base/spec.md)
- **P1-A2** Second task after P1-A1 [base](openspec/specs/base/spec.md) [other](openspec/changes/other-change/)
- **P1-A3** Legacy task replaced by P1-A1 and installs with P1-A2 [old](openspec/changes/archive/2026-12-01-old-work/)

**P2 tasks**
- **P2-B1** Wait for first task. needs P1-A1 [ship](openspec/specs/ship/spec.md)
- **P1-BRIEF-WRITER-WITH-A-VERY-LONG-IDENTIFIER** A long id that must wrap, not widen the page. Depends on: P9-Z9.

## Status
| Milestone | State |
|---|---|
| P1 | Done 2026-01-01: wrapped up |
| P2 | Open |

## Open work
| Next step by | Work |
|---|---|
| Ada | P2-B1 needs P1-A1 [p2-b1-ship](openspec/changes/p2-b1-ship/) |
| Open-work folders | P2-B1 [p2-b1-ship](openspec/changes/p2-b1-ship/); P1-A2 [p1-a2-other](openspec/changes/p1-a2-other/) |
`;

const BASE_SPEC = `# base

## Purpose
Keeps things steady, see [ship](../ship/spec.md).
Owns: the base

## Requirements

### Requirement: Steady
The system SHALL stay steady.

#### Scenario: Still
- **WHEN** left alone
- **THEN** it stays

### Requirement: Linked
See [ship](../ship/spec.md).
`;

const SHIP_SPEC = `# ship

## Purpose
Carries the cargo out on schedule.

## Requirements

### Requirement: Ships
The system SHALL ship the cargo.

#### Scenario: On time
- **WHEN** the quay clears
- **THEN** the ship leaves

### Requirement: Stays afloat
The hull SHALL stay dry.
`;

// Long enough that the proposal scrolls well past a pane's height, with the link at its end.
const PROPOSAL = `# Proposal

## Why

The harbour pilot needs a slower launch window so the quay can clear before the cargo moves. Today the manifest is
checked on the ramp while the crew is already walking aboard, and two tugs wait for a signal nobody owns.

Every handoff is written twice: once on the quay's board and once on the bridge's slate. When the two disagree, the
watch keeps the boat at the mooring while somebody walks back to compare them. That delay is the whole reason this
change exists.

## What changes

The manifest check moves to the office before the crew musters. The clerk signs each crate off against the loading
plan, and the bridge sees one list instead of two boards. A missed crate shows before the tugs are called.

The pilot's window is printed on the manifest, so the tug master reads it from the same page thecrew reads from.
When the window opens, the quay clears the ramp; when it closes, the boat stays tied and both sides see the same
reason in the log.

## Rollout

First the office tries the new manifest on one berth for a week while the old boards stay up. Then the bridge gets
the printed window and the tugs keep a paper copy for a fortnight. The old slate is only taken down once two clean
weeks pass in a row.

Each berth's crew gets a short walkthrough and a card with the two places the manifest can be read. Questions go to
the quay office, which keeps a list of every disagreement between the printed window and the actual clearing.

## Risks

The main risk is a quiet week: crews that see nothing go wrong forget the new order and go back to the slate. The
office watches the rail and corrects the first missed check the same morning, before a second one can follow it.

The other risk is a busy week: too many boats wanting the same window. The office can hold a boat at the mooring
from the manifest screen, and the bridge sees the hold beside the crate list without asking on the radio.

## Notes

The loading plan stays where it is. Only the manifest's route and the pilot's window are new. Nothing here writes
to the boat's own papers or to the harbour's ledger; the office still files both by hand at the end of the watch.

Before the window is set, the clerk reads [the plan](../../../PLAN.md) and the [base spec](../../specs/base/spec.md).
`;

const CHANGE_SPEC = `## ADDED Requirements

### Requirement: Pay
It SHALL take a payment.

#### Scenario: Paid
- **WHEN** paid
- **THEN** done
`;

const FIXTURE: Readonly<Record<string, string>> = {
	"openspec/config.yaml": "schema: spec-driven\n",
	"PLAN.md": PLAN,
	"openspec/specs/base/spec.md": BASE_SPEC,
	"openspec/specs/ship/spec.md": SHIP_SPEC,
	"openspec/changes/p2-b1-ship/.openspec.yaml": "schema: spec-driven\n",
	"openspec/changes/p2-b1-ship/proposal.md": PROPOSAL,
	"openspec/changes/p2-b1-ship/design.md": "# Design\n\nKeep the manifest in one place.\n",
	"openspec/changes/p2-b1-ship/specs/ship/spec.md": CHANGE_SPEC,
	"openspec/changes/p2-b1-ship/tasks.md": "## 1. All\n- [x] a\n- [ ] b\n- [ ] c\n",
	"openspec/changes/p1-a2-other/.openspec.yaml": "schema: spec-driven\n",
	"openspec/changes/p1-a2-other/proposal.md":
		"# Other work\n\nKeeps the base tidy; see [the base spec](../../specs/base/spec.md).\n",
	"openspec/changes/p1-a2-other/tasks.md": "- [x] x\n- [x] y\n",
	"openspec/changes/other-change/.openspec.yaml": "schema: spec-driven\n",
	"openspec/changes/other-change/proposal.md": "# Another change\n",
	"openspec/changes/other-change/tasks.md": "- [ ] a\n- [ ] b\n",
	"openspec/changes/archive/2026-12-01-old-work/proposal.md":
		"# Old work\n\nReferred to [the base spec](../../../specs/base/spec.md).\n",
	"openspec/changes/archive/2026-12-01-old-work/tasks.md": "- [x] a\n- [ ] b\n- [ ] c\n",
};

/** The invented project, in a temporary repository of its own. */
async function makeFixture(): Promise<{ readonly parent: string; readonly folder: string }> {
	const parent = await realpath(await mkdtemp(join(tmpdir(), "openspec-page-")));
	const folder = join(parent, "demo");
	for (const [name, text] of Object.entries(FIXTURE)) {
		await mkdir(dirname(join(folder, name)), { recursive: true });
		await writeFile(join(folder, name), text);
	}
	const git = (...args: string[]) =>
		execFileSync("git", ["-C", folder, ...args], {
			stdio: "pipe",
			env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
		});
	git("init", "-q", "-b", "main");
	git("add", "-A");
	git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "fixture");
	return { parent, folder };
}

for (const [look, viewport, colorScheme] of [
	["desktop-light", DESKTOP, "light"],
	["desktop-dark", DESKTOP, "dark"],
	["phone-light", PHONE, "light"],
	["phone-dark", PHONE, "dark"],
] as const) {
	it(`shows the plan, a change, a spec and a link (${look})`, { skip: BROWSER_SKIP }, async () => {
		let parent: string | undefined;
		let folder: string;
		if (EXTERNAL) {
			folder = resolve(GIVEN!);
		} else {
			const made = await makeFixture();
			parent = made.parent;
			folder = made.folder;
		}
		let page: Awaited<ReturnType<typeof openPage>> | undefined;
		try {
			const opened = await openPage(
				{
					plugins: [ROOT, TEST_MODEL_PROVIDER],
					as: owner,
					viewport,
					colorScheme,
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
					{ workspace: pi, name: "Demo", input: { folder: ids.folder(folder), model }, by },
					ctx,
				);
				const work = await makeWorkspace(
					things,
					SessionWorkspace,
					{ workspace: made.workspace, name: "Plan work", input: {}, by },
					ctx,
				);
				return { pi, home: made.workspace, session: work.workspace };
			}, context);

			const has = (selector: string) =>
				b.evaluate<boolean>(`document.querySelector(${JSON.stringify(selector)}) !== null`);
			const frame = () =>
				b.evaluate(
					"new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
				);
			const shot = async (step: string) => {
				await frame();
				if (!EXTERNAL) {
					const overflow = await b.evaluate<number>(
						`(() => {
							const pane = document.querySelector("[data-openspec-pane]");
							if (pane === null) return 0;
							return Math.max(pane.scrollWidth - pane.clientWidth, document.documentElement.scrollWidth - innerWidth);
						})()`,
					);
					assert.ok(overflow <= 1, `${step} scrolls sideways by ${overflow}px`);
				}
				await b.screenshot(join(SHOTS, `openspec-${look}-${step}.png`));
			};
			const pressCtrlAltO = async () => {
				const key = { key: "o", code: "KeyO", windowsVirtualKeyCode: 79, modifiers: 3 };
				await b.call("Input.dispatchKeyEvent", { type: "rawKeyDown", ...key });
				await b.call("Input.dispatchKeyEvent", { type: "keyUp", ...key });
			};
			// Back to a list from whichever page shows; the list's segments are on its toolbar.
			const toList = async (list: string) => {
				for (let step = 0; step < 12; step++) {
					if (await has("[data-openspec-list]")) break;
					await b.click("[data-openspec-back]");
					await b.wait(
						`document.querySelector("[data-openspec-list]") !== null || document.querySelector("[data-openspec-back]") !== null`,
					);
				}
				await b.click(`[data-openspec-list="${list}"]`);
				await frame();
			};
			// A change's displayed part is there once its text (or missing/empty notice) is.
			const changeLoaded = `(() => {
				const page = document.querySelector("[data-openspec-open]");
				if (page === null || page.innerText.includes("Loading…")) return false;
				return page.querySelector("[data-openspec-file], [data-openspec-missing], [data-openspec-others], [data-openspec-folded], [data-openspec-open] .quiet") !== null;
			})()`;

			await page.open(`/w/${pi}/${home}/${session}`);
			await b.wait(`document.querySelector("[data-coding-session]") !== null`);
			await b.wait(`document.querySelector("[data-composer-field]") !== null`);
			await b.wait(`document.querySelector("[data-coding-add]") !== null`);
			assert.equal(await b.text("[data-openspec-rail]"), "Plan & OpenSpec", "the sidebar names the plugin");

			// Open the pane from the session area's "+" menu.
			await b.click("[data-coding-add]");
			await b.wait(`document.querySelector('[data-coding-add-item="local.plan-openspec.pane"]') !== null`);
			await b.click('[data-coding-add-item="local.plan-openspec.pane"]');
			await b.wait(`document.querySelector("[data-openspec-pane] [data-openspec-state]") !== null`);
			const ready = await has('[data-openspec-state="ready"]');
			if (!EXTERNAL) assert.equal(ready, true, "the fixture is a readable OpenSpec project");

			if (ready) {
				// The Plan index, a milestone and a task.
				if (await has('[data-openspec-list="plan"]')) {
					await b.click('[data-openspec-list="plan"]');
					await b.wait(`document.querySelector("[data-openspec-plan], [data-openspec-plan-raw]") !== null`);
					if (!EXTERNAL) {
						await b.wait(`document.querySelector('[data-openspec-plan-progress="1/3"]') !== null`);
						const planText = await b.text("[data-openspec-plan]");
						assert.match(planText, /Milestones/);
						assert.match(planText, /Open work/);
						assert.match(planText, /Waiting/);
						assert.match(planText, /Ada/);
						assert.match(planText, /P2/);
						await b.wait(`document.querySelector('[data-openspec-wait="P2-B1>P1-A1"]') !== null`);
						const warning = await b.text("[data-openspec-plan-warnings]");
						assert.match(warning, /task P1-BRIEF-WRITER-WITH-A-VERY-LONG-IDENTIFIER is in the P2 block/);
						assert.match(warning, /names unknown task P9-Z9/);
						assert.equal(await has('[data-openspec-warning-id="P9-Z9"]'), false);
					}
					await shot("plan");

					if (!EXTERNAL) {
						const pill = '[data-openspec-warning-id="P1-BRIEF-WRITER-WITH-A-VERY-LONG-IDENTIFIER"]';
						await b.wait(`document.querySelector(${JSON.stringify(pill)}) !== null`);
						const box = await b.evaluate<{ readonly height: number; readonly width: number }>(
							`(() => {
								const element = document.querySelector(${JSON.stringify(pill)});
								if (element === null) return { height: 0, width: 0 };
								const box = element.getBoundingClientRect();
								return { height: box.height, width: box.width };
							})()`,
						);
						assert.ok(
							box.height >= 28 && box.width > 0,
							`warning pill touch target is too small: ${JSON.stringify(box)}`,
						);
						await b.click(pill);
						await b.wait(
							`document.querySelector('[data-openspec-task-page="P1-BRIEF-WRITER-WITH-A-VERY-LONG-IDENTIFIER"]') !== null`,
						);
						assert.match(await b.text("[data-openspec-task-page]"), /A long id that must wrap/);
						await b.click("[data-openspec-back]");
						await b.wait(`document.querySelector("[data-openspec-plan]") !== null`);
					}

					const milestone = EXTERNAL ? "[data-openspec-milestone]" : '[data-openspec-milestone="P2"]';
					if (await has(milestone)) {
						await b.click(milestone);
						await b.wait(`document.querySelector("[data-openspec-milestone-page]") !== null`);
						if (!EXTERNAL) {
							await b.wait(`document.querySelector('[data-openspec-milestone-page="P2"]') !== null`);
							const milestoneText = await b.text('[data-openspec-milestone-page="P2"]');
							assert.match(milestoneText, /Second phase/);
							assert.match(milestoneText, /Ship it/);
							assert.match(milestoneText, /P2-B1/);
							assert.match(milestoneText, /waits P1-A1/);
							assert.match(milestoneText, /Ada/);
						}
						await shot("milestone");

						const task = EXTERNAL ? "[data-openspec-task]" : '[data-openspec-task="P2-B1"]';
						if (await has(task)) {
							await b.click(task);
							await b.wait(`document.querySelector("[data-openspec-task-page]") !== null`);
							if (!EXTERNAL) {
								await b.wait(`document.querySelector('[data-openspec-task-page="P2-B1"]') !== null`);
								const taskText = await b.text('[data-openspec-task-page="P2-B1"]');
								assert.match(taskText, /Wait for first task/);
								assert.match(taskText, /Waits for/);
								assert.match(taskText, /P1-A1/);
								assert.match(taskText, /Lands in/);
								assert.match(taskText, /p2-b1-ship/);
							}
							await shot("task");
						}
					}
				}

				// A change, with its Plan strip.
				await toList("active");
				let changeOpened = false;
				if (!EXTERNAL) {
					await b.wait(`document.querySelector('[data-openspec-change="p2-b1-ship"]') !== null`);
					await b.click('[data-openspec-change="p2-b1-ship"]');
					await b.wait(`document.querySelector('[data-openspec-open="p2-b1-ship"]') !== null`);
					changeOpened = true;
				} else if (await has("[data-openspec-change]")) {
					await b.click("[data-openspec-change]");
					await b.wait(`document.querySelector("[data-openspec-open]") !== null`);
					changeOpened = true;
				}
				if (changeOpened) {
					await b.wait(changeLoaded);
					if (!EXTERNAL) {
						await b.wait(`document.querySelector("[data-openspec-plan-strip]") !== null`);
						const strip = await b.text("[data-openspec-plan-strip]");
						assert.match(strip, /Plan item/);
						assert.match(strip, /P2-B1/);
						assert.equal(await has('[aria-label="Copy the change\'s name"]'), true);
						assert.equal(await has("[data-openspec-copy]"), true);
					}
					await shot("change");
					if (!EXTERNAL) {
						const copyName = `[aria-label="Copy the change's name"]`;
						await b.click(copyName);
						await b.wait(
							`document.querySelector(${JSON.stringify(copyName)})?.getAttribute("data-copy-state") === "copied"`,
						);
					}
				}

				// A spec's page, with its requirements.
				await toList("specs");
				const spec = EXTERNAL ? "[data-openspec-spec]" : '[data-openspec-spec="ship"]';
				if (await has(spec)) {
					await b.click(spec);
					await b.wait(`document.querySelector("[data-openspec-spec-page]") !== null`);
					await b.wait(`!document.querySelector("[data-openspec-pane]")?.innerText.includes("Loading…")`);
					if (!EXTERNAL) {
						await b.wait(`document.querySelector('[data-openspec-requirements="2"]') !== null`);
						assert.match(await b.text("[data-openspec-purpose]"), /Carries the cargo out on schedule/);
						assert.match(await b.text('[data-openspec-spec-cited="ship"]'), /P2-B1/);
						assert.equal(await has("[data-openspec-folded]"), true);
						assert.equal(
							await b.evaluate<boolean>(`document.body.innerText.includes("The system SHALL ship the cargo.")`),
							false,
							"a requirement starts folded",
						);
						await b.click("[data-openspec-folded]");
						await b.wait(`document.body.innerText.includes("The system SHALL ship the cargo.")`);
					} else if (await has("[data-openspec-folded]")) {
						await b.click("[data-openspec-folded]");
						await frame();
					}
					await shot("spec");
				}

				// A link inside a proposal, and Back with the scroll it was left at.
				await toList("active");
				let linkFound = false;
				let foundHref = "";
				if (!EXTERNAL) {
					await b.wait(`document.querySelector('[data-openspec-change="p2-b1-ship"]') !== null`);
					await b.click('[data-openspec-change="p2-b1-ship"]');
					await b.wait(`document.querySelector('[data-openspec-file$="/proposal.md"]') !== null`);
					linkFound = true;
				} else {
					const names = await b.evaluate<(string | null)[]>(
						`[...document.querySelectorAll("[data-openspec-change]")].map((one) => one.getAttribute("data-openspec-change"))`,
					);
					for (const name of names.slice(0, 8)) {
						if (name === null) continue;
						await b.click(`[data-openspec-change=${JSON.stringify(name)}]`);
						await b.wait(`document.querySelector("[data-openspec-open]") !== null`);
						await b.wait(changeLoaded);
						const shown =
							(await has('[data-openspec-file$="/proposal.md"]')) ||
							(await has('[data-openspec-missing="proposal"]'));
						const proposalState = await b.evaluate<string | null>(
							`document.querySelector('[data-openspec-part="proposal"]')?.getAttribute("data-state") ?? null`,
						);
						if (!shown && proposalState !== null && proposalState !== "empty") {
							await b.click('[data-openspec-part="proposal"]');
							if (proposalState === "done") {
								await b.wait(`document.querySelector('[data-openspec-file$="/proposal.md"]') !== null`);
							} else {
								await b.wait(`document.querySelector('[data-openspec-missing="proposal"]') !== null`);
							}
							await frame();
						}
						const links = await b.evaluate<(string | null)[]>(
							`[...document.querySelectorAll('[data-openspec-file$="/proposal.md"] [data-openspec-link]')].map((one) => one.getAttribute("data-openspec-link"))`,
						);
						const usable = links.find(
							(href): href is string => typeof href === "string" && !/^\.?\/?proposal\.md(?:#.*)?$/.test(href),
						);
						if (usable !== undefined) {
							linkFound = true;
							foundHref = usable;
							break;
						}
						await toList("active");
					}
				}
				if (linkFound) {
					const linkSelector = EXTERNAL
						? `[data-openspec-file$="/proposal.md"] [data-openspec-link=${JSON.stringify(foundHref)}]`
						: '[data-openspec-file$="/proposal.md"] [data-openspec-link="../../../PLAN.md"]';
					await b.wait(`document.querySelector(${JSON.stringify(linkSelector)}) !== null`);
					if (!EXTERNAL) {
						await b.click("[data-openspec-copy]");
						await b.wait(
							`document.querySelector("[data-openspec-copy]")?.getAttribute("data-copy-state") === "copied"`,
						);
					}
					// Scroll the proposal to its end, where the link is, so Back has a scroll to restore.
					await b.evaluate(
						`(() => { const s = document.querySelector("[data-openspec-pane]"); s.scrollTop = s.scrollHeight; })()`,
					);
					await frame();
					await b.evaluate(
						`document.querySelector(${JSON.stringify(linkSelector)}).scrollIntoView({ block: "nearest", inline: "nearest" })`,
					);
					await frame();
					const scrollBefore = await b.evaluate<number>(
						`document.querySelector("[data-openspec-pane]").scrollTop`,
					);
					if (!EXTERNAL) {
						assert.ok(scrollBefore > 50, `the proposal scrolls before the link (was ${scrollBefore})`);
					}
					const urlBefore = await b.evaluate<string>("location.pathname + location.search");
					await b.click(linkSelector);
					await b.wait(`location.pathname + location.search !== ${JSON.stringify(urlBefore)}`);
					if (!EXTERNAL) {
						await b.wait(`document.querySelector("[data-openspec-plan-raw]") !== null`);
						await b.wait(`document.querySelector("[data-openspec-pane]").scrollTop === 0`);
					}
					await frame();
					await shot("link");
					await b.click("[data-openspec-back]");
					await b.wait(`location.pathname + location.search === ${JSON.stringify(urlBefore)}`);
					await b.wait(`document.querySelector('[data-openspec-file$="/proposal.md"]') !== null`);
					const scrollable = await b.evaluate<boolean>(
						`(() => { const s = document.querySelector("[data-openspec-pane]"); return s !== null && s.scrollHeight > s.clientHeight; })()`,
					);
					if (!EXTERNAL || scrollable) {
						await b.wait(
							`(() => { const s = document.querySelector("[data-openspec-pane]"); return s !== null && Math.abs(s.scrollTop - ${scrollBefore}) <= 2; })()`,
						);
						const restored = await b.evaluate<number>(`document.querySelector("[data-openspec-pane]").scrollTop`);
						if (!EXTERNAL) {
							assert.ok(
								Math.abs(restored - scrollBefore) <= 2,
								`Back restores the scroll: was ${scrollBefore}, now ${restored}`,
							);
						}
					}
					await shot("back");
				}
			}

			// Ctrl+Alt+O opens the pane after it is closed.
			const close = viewport.phone ? "[data-coding-chip-close]" : "[data-pane-close]";
			if (await has("[data-openspec-pane]")) {
				await b.click(close);
				await b.wait(`document.querySelector("[data-openspec-pane]") === null`);
			}
			await pressCtrlAltO();
			await b.wait(`document.querySelector("[data-openspec-pane] [data-openspec-state]") !== null`);
			if (!EXTERNAL && ready) {
				await b.wait(`document.querySelector('[data-openspec-change="p2-b1-ship"]') !== null`);
			}
			await shot("command");

			await b.leave();
			assert.deepEqual(b.errors, []);
			assert.deepEqual(t.errors, []);
		} finally {
			await page?.close(context);
			if (parent !== undefined) await rm(parent, { recursive: true, force: true });
		}
	});
}
