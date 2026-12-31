// PLAN.md and OpenSpec reading rules: milestones and tasks, Status and Open work tables, explicit edges and citations,
// progress modes, link classification and spec parsing, and the example in PLAN-SPEC.md read as documented.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Marked } from "../marked.esm.js";
import { planTokens } from "../plan/grammar.ts";
import {
	archiveBase,
	changeIndex,
	citedBy,
	classifyLink,
	dropTrailingLinks,
	idsIn,
	linksIn,
	matchChangeIn,
	openWorkBadges,
	type Plan,
	parsePlan as parsePlanMarked,
	parseSpec,
	planCitations,
	planEdges,
	planErrorText,
	planProgress,
	planTaskStates,
	resolveLinkPath,
	warningParts,
} from "../plan/index.ts";
import { type planCheckJson, runCli, summaryLine, USAGE } from "../plan-check.ts";

/** The plan tests read with the vendored marked the plan-check command uses. */
const parsePlan = (text: string | null | undefined): Plan => parsePlanMarked(text, Marked);

/** The 1-based line of `needle` in `text`, an independent check of parsePlan's line numbers. */
function lineOf(text: string, needle: string): number {
	const at = text.split(/\r?\n/).findIndex((line) => line.includes(needle));
	assert.ok(at >= 0, `fixture has no line with ${needle}`);
	return at + 1;
}

const PLAN = `# PLAN — sample roadmap

## Milestones
- **P3 — Cockpit and reconcile.** Positions and orders ([ops](openspec/specs/ops/spec.md)).
- **P4 — Paper soak.** Two weeks of daily paper use ([soak](openspec/specs/soak/spec.md)).
- **OSRS — Layout reset.** Target layout ([layout](openspec/specs/layout/spec.md)).

**P3 tasks** — links point at the owning spec.
- **P3-A1** Broker readiness. [deploy](openspec/specs/deploy/spec.md)
- **P3-A2** Continuation starts here
  and ends on the next line. [paper-node](openspec/specs/paper-node/spec.md)
  Again [paper-node](openspec/specs/paper-node/spec.md) and [ops](openspec/specs/ops/spec.md)
- **P3-A3** Has a mid-sentence [ops](openspec/specs/ops/spec.md) link.

Notes between blocks end the task above.

  an indented line under prose starts nothing

**P4 tasks**
- **P4-D1** Data ingest. [p4-d1-data](openspec/changes/p4-d1-data/)
- **P4-D2** Remove old ingest, after P4-D1.
- **P4-BAD ID** not a task id.

**OSRS slices**
- **OS-0** Tooling and rules. [os-0](openspec/changes/archive/2026-11-28-os-0/)

## Status

| Milestone | State |
|---|---|
| P0 | Done 2026-11-20: the setup ran. |
| P3 | Done. |
| P4 | Open; soak started 2026-11-27. |
| P6 | Not started; no live run. |
| P7 | Waiting on vendor. |
| P-8 | ignored |

## Open work

| Next step by | Items |
|---|---|
| Open-work folders | P4-D1 [p4-d1-data](openspec/changes/p4-d1-data/); P5-L1..L3 [p5-l-live](openspec/changes/p5-l-live/); P4-R2 [unlinked](docs/plan-notes.md) |
| Owner, step | P3-A1 snapshot push; P3-A2 and P3-A3 demos |
| Time or evidence | P4-V2 (needs P3-A1 installed); P4-K2 host checks |
`;

describe("parsePlan", () => {
	const plan = parsePlan(PLAN);

	it("reads milestones, their links and purpose", () => {
		assert.deepEqual(plan.sections, ["Milestones", "Status", "Open work"]);
		assert.deepEqual(
			plan.milestones.map((m) => m.id),
			["P3", "P4", "OSRS"],
		);
		assert.equal(plan.milestones[0]!.title, "Cockpit and reconcile");
		assert.equal(plan.milestones[0]!.purpose, "Positions and orders ([ops](openspec/specs/ops/spec.md)).");
		assert.deepEqual(plan.milestones[0]!.links, [{ text: "ops", href: "openspec/specs/ops/spec.md" }]);
		assert.equal(plan.milestones[2]!.title, "Layout reset");
	});

	it("reads task blocks, continuation lines and 1-based line numbers", () => {
		const p3 = plan.milestones[0]!;
		assert.deepEqual(
			p3.tasks.map((t) => t.id),
			["P3-A1", "P3-A2", "P3-A3"],
		);
		assert.equal(p3.tasks[0]!.text, "Broker readiness. [deploy](openspec/specs/deploy/spec.md)");
		assert.deepEqual(p3.tasks[0]!.links, [{ text: "deploy", href: "openspec/specs/deploy/spec.md" }]);
		assert.equal(p3.tasks[0]!.line, lineOf(PLAN, "- **P3-A1**"));
		assert.equal(p3.tasks[0]!.line, 9);

		// Continuation lines extend the text; a repeated link is kept once, a new one appended.
		assert.equal(
			p3.tasks[1]!.text,
			"Continuation starts here and ends on the next line. [paper-node](openspec/specs/paper-node/spec.md) " +
				"Again [paper-node](openspec/specs/paper-node/spec.md) and [ops](openspec/specs/ops/spec.md)",
		);
		assert.deepEqual(p3.tasks[1]!.links, [
			{ text: "paper-node", href: "openspec/specs/paper-node/spec.md" },
			{ text: "ops", href: "openspec/specs/ops/spec.md" },
		]);
		assert.equal(p3.tasks[1]!.line, lineOf(PLAN, "- **P3-A2**"));

		// A mid-sentence link stays in the text, not in the parsed link list of the citation.
		assert.equal(p3.tasks[2]!.text, "Has a mid-sentence [ops](openspec/specs/ops/spec.md) link.");
		assert.deepEqual(p3.tasks[2]!.links, [{ text: "ops", href: "openspec/specs/ops/spec.md" }]);

		// A bullet whose bold text is not a task id is no task; a milestone id without a block owns nothing.
		const p4 = plan.milestones[1]!;
		assert.deepEqual(
			p4.tasks.map((t) => t.id),
			["P4-D1", "P4-D2"],
		);
		assert.equal(p4.tasks[1]!.line, lineOf(PLAN, "- **P4-D2**"));

		const osrs = plan.milestones[2]!;
		assert.deepEqual(
			osrs.tasks.map((t) => t.id),
			["OS-0"],
		);
		assert.equal(osrs.tasks[0]!.line, lineOf(PLAN, "- **OS-0**"));
	});

	it("keeps a task open through one-space-indented lines that look like other Markdown", () => {
		for (const odd of [" - sub", " # x", " > x", " ***", " 2) x"]) {
			const text = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** First.
${odd}
  Depends on: P1-A2.
- **P1-A2** Second.
`;
			const plan = parsePlan(text);
			const tasks = plan.milestones[0]?.tasks ?? [];
			assert.deepEqual(
				tasks.map((task) => task.id),
				["P1-A1", "P1-A2"],
				odd,
			);
			assert.deepEqual(tasks[0]?.dependsOn, [{ id: "P1-A2", line: lineOf(text, "  Depends on: P1-A2.") }], odd);
			assert.deepEqual(plan.warnings, [], odd);
		}
	});

	it("gives a pipe table only its consecutive rows so it cannot swallow a task block or a warning", () => {
		const text = `## Milestones
- **P1 — One.**
- **P2 — Two.**

| a |
|---|
| 1 |
**P1 tasks**
- **P1-A1** One.
| b |
|---|
| 2 |
**P2 tasks**
- **P2-A1** Two.

| c |
|---|
| 3 |
**P1 task**
- **P1-A2** Three.
`;
		const plan = parsePlan(text);
		assert.deepEqual(
			plan.milestones.map((milestone) => [milestone.id, milestone.tasks.map((task) => task.id)]),
			[
				["P1", ["P1-A1"]],
				["P2", ["P2-A1"]],
			],
		);
		assert.deepEqual(plan.warnings, [
			{
				line: lineOf(text, "**P1 task**"),
				reason: "task block heading reads **ID tasks** or **ID slices**",
			},
		]);
	});

	it("reads the Status table into a normalized state and the raw status text", () => {
		assert.deepEqual(plan.states, {
			P0: "Done",
			P3: "Done",
			P4: "Open",
			P6: "Not started",
		});
		assert.deepEqual(plan.statusText, {
			P0: "Done 2026-11-20: the setup ran.",
			P3: "Done.",
			P4: "Open; soak started 2026-11-27.",
			P6: "Not started; no live run.",
			P7: "Waiting on vendor.",
		});
	});

	it("shows a short custom state as a pill but not a long Status paragraph, and warns on that line", () => {
		const text = `## Milestones
- **P1 — Long status.**
- **P2 — Short status.**
- **P3 — Standard state.**

## Status

| Milestone | State |
|---|---|
| P1 | Closed for docks (archived; old ships) and lamps (waiting) |
| P2 | Blocked. |
| P3 | Done: wrapped up. |
`;
		const parsed = parsePlan(text);
		assert.deepEqual(parsed.states, { P2: "Blocked", P3: "Done" });
		assert.deepEqual(parsed.statusText, {
			P1: "Closed for docks (archived; old ships) and lamps (waiting)",
			P2: "Blocked.",
			P3: "Done: wrapped up.",
		});
		assert.deepEqual(parsed.warnings, [
			{ line: lineOf(text, "| P1 |"), reason: "Status state should start with Done, Open or Not started" },
		]);
	});

	it("reads Open work rows with ids, ranges and folder pairings", () => {
		assert.equal(plan.openWork.length, 3);
		const [folders, owner, evidence] = plan.openWork;
		assert.equal(folders!.who, "Open-work folders");
		// Ids keep their first-seen order in the text; a range expands where it appears.
		assert.deepEqual(folders!.ids, ["P4-D1", "P5-L1", "P5-L2", "P5-L3", "P4-R2"]);
		assert.deepEqual(
			folders!.links.map((l) => l.href),
			["openspec/changes/p4-d1-data/", "openspec/changes/p5-l-live/", "docs/plan-notes.md"],
		);
		// Only a segment with both ids and a change link is a folder item.
		assert.deepEqual(folders!.folders, [
			{ ids: ["P4-D1"], name: "p4-d1-data" },
			{ ids: ["P5-L1", "P5-L2", "P5-L3"], name: "p5-l-live" },
		]);

		assert.equal(owner!.who, "Owner, step");
		assert.equal(owner!.text, "P3-A1 snapshot push; P3-A2 and P3-A3 demos");
		assert.deepEqual(owner!.ids, ["P3-A1", "P3-A2", "P3-A3"]);
		assert.deepEqual(owner!.links, []);
		assert.deepEqual(owner!.folders, []);

		assert.equal(evidence!.who, "Time or evidence");
		assert.deepEqual(evidence!.ids, ["P4-V2", "P3-A1", "P4-K2"]);
	});

	it("reports a missing section instead of an empty list", () => {
		const onlyPlan = parsePlan("# PLAN\n\n## Milestones\n- **P0 — Clear the ground.** Retire pins.\n");
		assert.deepEqual(onlyPlan.sections, ["Milestones"]);
		assert.deepEqual(onlyPlan.states, {});
		assert.deepEqual(onlyPlan.statusText, {});
		assert.deepEqual(onlyPlan.openWork, []);

		const onlyStatus = parsePlan("## Status\n\n| P0 | Done. |\n");
		assert.deepEqual(onlyStatus.milestones, []);
		assert.deepEqual(onlyStatus.sections, ["Status"]);
		assert.deepEqual(onlyStatus.states, { P0: "Done" });

		assert.deepEqual(parsePlan(""), {
			milestones: [],
			states: {},
			statusText: {},
			openWork: [],
			sections: [],
			warnings: [],
		});
	});

	it("reads task blocks for any milestone id", () => {
		const parsed = parsePlan(`## Milestones
- **M1 — Mixed work.**
- **OS — Other work.**

**M1 slices**
- **M1-A1** First.

**OS tasks**
- **OS-1** Second.
`);
		assert.deepEqual(
			parsed.milestones.map((milestone) => [milestone.id, milestone.tasks.map((task) => task.id)]),
			[
				["M1", ["M1-A1"]],
				["OS", ["OS-1"]],
			],
		);
	});

	it("skips an Open work header row whatever its labels", () => {
		const parsed = parsePlan(`## Open work

| Owner | Items |
|---|---|
| Ada | P4-D1 data |

| Next step by | Items |
|---|---|
| Bo | P4-D2 data |
`);
		assert.deepEqual(
			parsed.openWork.map((row) => [row.who, row.text]),
			[
				["Ada", "P4-D1 data"],
				["Bo", "P4-D2 data"],
			],
		);
	});

	it("reads CRLF line endings the same as LF", () => {
		const crlf = parsePlan(PLAN.replaceAll("\n", "\r\n"));
		assert.deepEqual(crlf, plan);
	});

	it("keeps no continuation when a blank line or prose breaks the task", () => {
		const text = `## Milestones
- **P3 — One.**

**P3 tasks**
- **P3-A1** First line.

  indented after a blank line

- **P3-A2** Second line
  folded once
  folded twice
`;
		const parsed = parsePlan(text);
		const tasks = parsed.milestones[0]!.tasks;
		assert.deepEqual(
			tasks.map((t) => [t.id, t.text]),
			[
				["P3-A1", "First line."],
				["P3-A2", "Second line folded once folded twice"],
			],
		);
		assert.equal(tasks[1]!.line, lineOf(text, "- **P3-A2**"));
	});
	it("ends a task at a blank line or an unindented line, as PLAN.md has always read it", () => {
		const text = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** First line.
  Indented continuation.
Unindented prose ends the task.

  indented after a blank line
- **P1-A2** Next task.
`;
		const plan = parsePlan(text);
		assert.deepEqual(
			plan.milestones[0]?.tasks.map((task) => task.text),
			["First line. Indented continuation.", "Next task."],
		);
	});
});

describe("plan grammar", () => {
	it("returns tokens whose raw joins back to the source on random plans, without crashing", () => {
		const pieces = [
			"",
			"prose line",
			" one space",
			" - sub",
			" # x",
			" > x",
			" ***",
			" 2) x",
			"  more text",
			"  Depends on: P1-A1.",
			"- **P1-A1** Task",
			"- **P1-A2** Task Depends on: P1-A1.",
			"- **P1 — One.**",
			"- **P2 - Bad.** x",
			"  - **P1-A3** nested",
			"**P1 tasks**",
			"**P1 task**",
			"**P2 slices**",
			"| Milestone | State |",
			"|---|---|",
			"| P1 | Open |",
			"| P1 |",
			"| a \\| b | c |",
			"| a |\n|---|\n| 1 |\n**P1 tasks**",
			"| a |\n|---|\n| 1 |\n**P2 tasks**",
			"| a |\n|---|\n| 1 |\n**P1 task**",
			"- <!--",
			"```",
			"  ```js",
			"~~~",
			"<div>",
			"<!-- note -->",
			"<!--",
			"-->",
			"## Status",
			"### Sub",
			"    four",
			"\ttab",
		];
		let seed = 20261231;
		const random = (): number => {
			seed = (seed * 1103515245 + 12345) & 0x7fffffff;
			return seed / 0x7fffffff;
		};
		const pick = (): string => pieces[Math.floor(random() * pieces.length)] ?? "";
		for (let doc = 0; doc < 150; doc++) {
			const lines = ["# Plan", "## Milestones"];
			const count = Math.floor(random() * 28);
			for (let at = 0; at < count; at++) lines.push(pick());
			const source = lines.join("\n");
			const tokens = planTokens(source, Marked);
			assert.equal(tokens.map((token) => token.raw).join(""), source);
			parsePlan(source);
		}
	});

	it("reads hostile inputs within the time limits", () => {
		const head = "## Milestones\n- **P1 — One.**\n\n**P1 tasks**\n- **P1-A1** a\n";
		const inputs: [string, string][] = [
			["nested list", head + Array.from({ length: 3000 }, (_, at) => `${" ".repeat(at)}- x`).join("\n")],
			["continuations", `${head}${"  more text\n".repeat(20000)}`],
			["prose", `${head}${"prose\n".repeat(20000)}`],
			["quotes", `${head}${">".repeat(60000)}`],
			["spaces after bullet", `${head}- ${" ".repeat(100000)}`],
			["tabs after bullet", `${head}- ${" \t".repeat(50000)}`],
			["list-marked open comments", `${head}${"- <!--\n".repeat(20000)}`],
			[
				"large plan",
				`## Milestones\n${Array.from(
					{ length: 1500 },
					(_, at) =>
						`- **P${at + 1} — Milestone ${at + 1}.** Purpose.\n\n**P${at + 1} tasks**\n- **P${at + 1}-A1** Task text with some detail and words.`,
				).join("\n\n")}\n`,
			],
		];
		for (const [name, source] of inputs) {
			const started = performance.now();
			const plan = parsePlan(source);
			const elapsed = performance.now() - started;
			assert.ok(plan.milestones.length > 0, name);
			assert.ok(elapsed < 2000, `${name} took ${elapsed.toFixed(0)} ms`);
		}
	});
});

describe("plan warnings: lines that look like plan content but cannot be read", () => {
	it("ignores fenced code and bold prose words", () => {
		const text = `# Plan

## Milestones
- **P1 — One.** Fine.

- **Dependencies** are words, not a task.

\`\`\`markdown
## Milestones
- **P9 — Example.** In a fence.
- **P9-A1** Also in a fence.
\`\`\`

**P1 tasks**
- **P1-A1** Fine.
`;
		const plan = parsePlan(text);
		assert.deepEqual(plan.warnings, []);
		assert.deepEqual(
			plan.milestones.map((milestone) => [milestone.id, milestone.tasks.map((task) => task.id)]),
			[["P1", ["P1-A1"]]],
		);
	});

	it("follows CommonMark fence nesting and warns when a fence is never closed", () => {
		const text = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** Before the fences.

~~~~
\`\`\`
- **P1-A2** In a code block inside a longer tilde fence.
\`\`\`
- **P1-A3** Still inside the tilde fence.
~~~~
- **P1-A4** After the tilde fence.

\`\`\`\`md
- **P1-A5** In a four-backtick fence.
\`\`\`
- **P1-A6** A shorter backtick fence does not close it.
\`\`\`\`
- **P1-A7** After the four-backtick fence.

\`\`\`inline\`\`\` is inline code, not a fence.
- **P1-A8** After the inline backticks.
`;
		const plan = parsePlan(text);
		assert.deepEqual(
			plan.milestones[0]?.tasks.map((task) => task.id),
			["P1-A1", "P1-A4", "P1-A7", "P1-A8"],
		);
		assert.deepEqual(plan.warnings, []);

		const unclosed = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** Visible.

\`\`\`md
- **P1-A2** Hidden after an unclosed fence.
`;
		const openPlan = parsePlan(unclosed);
		assert.deepEqual(
			openPlan.milestones[0]?.tasks.map((task) => task.id),
			["P1-A1"],
		);
		assert.deepEqual(openPlan.warnings, [
			{
				line: lineOf(unclosed, "```md"),
				reason: "code fence is never closed; lines inside it are ignored",
			},
		]);
	});
	it("masks a fenced code block nested in a task list item", () => {
		const text = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** First task.
  \`\`\`
  - **P1-A9** Fake task in the fence.
  \`\`\`
  \`\`\`md
  **P2 tasks**
  \`\`\`
- **P1-A2** Second task.
`;
		const plan = parsePlan(text);
		assert.deepEqual(
			plan.milestones.map((milestone) => [milestone.id, milestone.tasks.map((task) => task.id)]),
			[["P1", ["P1-A1", "P1-A2"]]],
		);
		assert.deepEqual(plan.warnings, []);
	});
	it("hides milestones and tasks inside HTML comments", () => {
		const text = `## Milestones
<!--
- **P9 — Hidden milestone.**

**P9 tasks**
- **P9-A1** Hidden task.
-->
- **P1 — One.**

<!-- - **P1-A2** One-line hidden task. -->
**P1 tasks**
- **P1-A1** Visible task.

<!--
- **P1-A3** Another hidden task.
-->
`;
		const plan = parsePlan(text);
		assert.deepEqual(
			plan.milestones.map((milestone) => [milestone.id, milestone.tasks.map((task) => task.id)]),
			[["P1", ["P1-A1"]]],
		);
		assert.deepEqual(plan.sections, ["Milestones"]);
		assert.deepEqual(plan.warnings, []);
	});

	it("ends a table at a line without a leading pipe", () => {
		const text = `## Milestones
- **P1 — One.**

## Status
| Milestone | State |
|---|---|
| P1 | Open |
See the note below.

## Open work
| Next step by | Items |
|---|---|
| Ada | P1-A1 work |
Another note below.
`;
		const plan = parsePlan(text);
		assert.deepEqual(plan.states, { P1: "Open" });
		assert.deepEqual(
			plan.openWork.map((row) => [row.who, row.text]),
			[["Ada", "P1-A1 work"]],
		);
		assert.deepEqual(plan.warnings, []);
	});
	it("keeps an escaped pipe in one table cell", () => {
		const text = `## Milestones
- **P1 — One.**

## Status
| Milestone | State |
|---|---|
| P1 | Open: a \\| b |

## Open work
| Next step by | Work |
|---|---|
| Ada | P1-A1 works on a \\| b |
`;
		const plan = parsePlan(text);
		assert.deepEqual(plan.statusText, { P1: "Open: a | b" });
		assert.equal(plan.states.P1, "Open");
		assert.equal(plan.openWork[0]?.who, "Ada");
		assert.equal(plan.openWork[0]?.text, "P1-A1 works on a | b");
		assert.deepEqual(plan.openWork[0]?.ids, ["P1-A1"]);
		assert.deepEqual(plan.warnings, []);
	});
	it("reads tasks and sections after a non-comment HTML block", () => {
		const text = `## Milestones
- **P1 — One.**

<br>
**P1 tasks**
- **P1-A1** Visible task.

## Status
| Milestone | State |
|---|---|
| P1 | Open |
`;
		const plan = parsePlan(text);
		assert.deepEqual(
			plan.milestones.map((milestone) => [milestone.id, milestone.tasks.map((task) => task.id)]),
			[["P1", ["P1-A1"]]],
		);
		assert.deepEqual(plan.sections, ["Milestones", "Status"]);
		assert.deepEqual(plan.states, { P1: "Open" });
		assert.deepEqual(plan.warnings, []);
	});

	it("keeps a task open through an indented HTML comment or <br> before Depends on", () => {
		for (const html of ["<!-- note -->", "<br>"]) {
			const text = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** First task.
  ${html}
  Depends on: P1-A2.
- **P1-A2** Second task.
`;
			const plan = parsePlan(text);
			const tasks = plan.milestones[0]?.tasks ?? [];
			assert.deepEqual(
				tasks.map((task) => task.id),
				["P1-A1", "P1-A2"],
			);
			assert.deepEqual(tasks[0]?.dependsOn, [{ id: "P1-A2", line: lineOf(text, "  Depends on: P1-A2.") }]);
			assert.equal(tasks[0]?.text, "First task.");
			assert.deepEqual(plan.warnings, []);
		}
	});
	it("warns when a fence inside a list item is never closed, and reads later items", () => {
		const text = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** First task.
  \`\`\`
  - **P1-A9** fake
- **P1-A2** Second task.
`;
		const plan = parsePlan(text);
		assert.deepEqual(
			plan.milestones[0]?.tasks.map((task) => task.id),
			["P1-A1", "P1-A2"],
		);
		assert.deepEqual(plan.warnings, [
			{
				line: lineOf(text, "  ```"),
				reason: "code fence is never closed; lines inside it are ignored",
			},
		]);
	});
	it("warns on an unclosed HTML comment and still reads what follows it", () => {
		const text = `## Milestones
- **P1 — One.**

<!-- todo
**P1 tasks**
- **P1-A1** Visible task.

## Status
| Milestone | State |
|---|---|
| P1 | Open |
`;
		const plan = parsePlan(text);
		assert.deepEqual(
			plan.milestones.map((milestone) => [milestone.id, milestone.tasks.map((task) => task.id)]),
			[["P1", ["P1-A1"]]],
		);
		assert.deepEqual(plan.sections, ["Milestones", "Status"]);
		assert.deepEqual(plan.states, { P1: "Open" });
		assert.deepEqual(plan.warnings, [
			{
				line: lineOf(text, "<!-- todo"),
				reason: "HTML comment is never closed; lines below it are read",
			},
		]);
	});

	it("warns on a list-marked open comment when a later --> is outside its list item", () => {
		const text = "- <!--\n## Milestones\n-->\n";
		const plan = parsePlan(text);
		assert.deepEqual(plan.warnings, [{ line: 1, reason: "HTML comment is never closed; lines below it are read" }]);
		assert.deepEqual(plan.sections, ["Milestones"]);
	});

	it("warns on every list-marked open comment and keeps it out of task text", () => {
		const text = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** Task.
  - <!-- a
  <!-- b
- <!-- c
- <!-- d
`;
		const plan = parsePlan(text);
		assert.deepEqual(
			plan.milestones[0]?.tasks.map((task) => [task.id, task.text]),
			[["P1-A1", "Task."]],
		);
		assert.deepEqual(
			plan.warnings.map((warning) => [warning.line, warning.reason]),
			["  - <!-- a", "  <!-- b", "- <!-- c", "- <!-- d"].map((needle) => [
				lineOf(text, needle),
				"HTML comment is never closed; lines below it are read",
			]),
		);
	});

	it("skips an indented HTML line that follows no task without a stray-line warning", () => {
		const text = `## Milestones
- **P1 — One.**

**P1 tasks**
  <br>
  more
`;
		const plan = parsePlan(text);
		assert.deepEqual(plan.warnings, [
			{
				line: lineOf(text, "  more"),
				reason: "indented line follows no task (a blank line or prose ends a task)",
			},
		]);
	});

	it("warns on an unclosed comment right after other HTML", () => {
		const text = `## Milestones
- **P1 — One.**

<div>
text
<!-- todo
`;
		const plan = parsePlan(text);
		assert.deepEqual(plan.warnings, [
			{
				line: lineOf(text, "<!-- todo"),
				reason: "HTML comment is never closed; lines below it are read",
			},
		]);
	});

	it("warns on a four-space-indented task bullet after a blank line", () => {
		const text = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** First.

    - **P1-A2** Indented four spaces.
`;
		const plan = parsePlan(text);
		assert.deepEqual(
			plan.milestones[0]?.tasks.map((task) => task.id),
			["P1-A1"],
		);
		assert.deepEqual(plan.warnings, [
			{
				line: lineOf(text, "    - **P1-A2**"),
				reason: "task bullet P1-A2 is indented; task bullets start at the first column",
			},
		]);
	});
	it("keeps normal prose and a clean plan silent", () => {
		const clean = `# Plan

## Goal
A paragraph with an ID like P4-D1 and a phrase after the merge; not a task.

- A bullet with **bold words** stays prose.

## Milestones
- **P1 — One.** Purpose.

Intro prose before the tasks. It mentions P2-A1 and [a link](docs/notes.md).

**P1 tasks**
- **P1-A1** First task.
  A continuation line with words.
  Another continuation with [a spec](openspec/specs/a/spec.md).

Notes between blocks end the task above.

- **P2-A1** Second task.

## Status

| Milestone | State |
|---|---|
| P1 | Open. |

## Open work

Prose before the table.

| Next step by | Items |
|---|---|
| Ada | P1-A1 work |
`;
		const plan = parsePlan(clean);
		assert.deepEqual(plan.warnings, []);
		assert.equal(plan.milestones[0]?.tasks.length, 2);
	});

	it("reports milestones and task bullets it cannot read, with lines", () => {
		const text = `## Milestones
- **P1 — One.** Fine.
- **P2 — Two.** Fine.
- **P3 - Three.** A hyphen is not an em dash.
- **P4 — Four** The period is missing.
- **p5 — Five.** The id is lower case.
  - **P6 — Six.** Indented milestone.

**P1 tasks**
- **P1-A1** Fine.
- **P1-A2** Fine.
  - **P1-A3** Indented task.
- **P1-BAD ID** Bold words are not an id.
- **P2-A1** Belongs to P2.

  indented after a blank line

**P9 tasks**
- **P9-A1** Under an unknown block.

**P1 task**
- **P7-A1** Under a heading with the wrong word.
`;
		const plan = parsePlan(text);
		assert.deepEqual(
			plan.warnings.map((warning) => [warning.line, warning.reason]),
			[
				[
					lineOf(text, "- **P3 - Three.**"),
					"milestone line needs an em dash (—) with one space on each side: - **ID — Title.**",
				],
				[lineOf(text, "- **P4 — Four**"), "milestone line's period goes inside the bold: - **ID — Title.**"],
				[lineOf(text, "- **p5 — Five.**"), "milestone id must be capital letters and digits: - **ID — Title.**"],
				[lineOf(text, "  - **P6 — Six.**"), "milestone bullet is indented; milestones start at the first column"],
				[lineOf(text, "  - **P1-A3**"), "task bullet P1-A3 is indented; task bullets start at the first column"],
				[
					lineOf(text, "- **P1-BAD ID**"),
					"task bullet has an invalid id (letters, digits, . and - only): P1-BAD ID",
				],
				[lineOf(text, "- **P2-A1**"), "task P2-A1 is in the P1 block, but its id starts with P2"],
				[
					lineOf(text, "  indented after a blank line"),
					"indented line follows no task (a blank line or prose ends a task)",
				],
				[lineOf(text, "**P9 tasks**"), "task block **P9 tasks** names no milestone; its bullets are skipped"],
				[lineOf(text, "**P1 task**"), "task block heading reads **ID tasks** or **ID slices**"],
			],
		);
		// The bullets under the unknown block and the bad heading are not read, and the heading warning stands for them.
		assert.deepEqual(
			plan.milestones.flatMap((milestone) => milestone.tasks.map((task) => task.id)),
			["P1-A1", "P1-A2", "P2-A1"],
		);
	});

	it("reports a task bullet outside Milestones and task bullets before any block", () => {
		const text = `## Milestones
- **P1 — One.**

- **P1-A1** Before any block.

**P1 tasks**
- **P1-A2** Fine.

## Notes

- **P1-A3** In another section.
`;
		const plan = parsePlan(text);
		assert.deepEqual(
			plan.warnings.map((warning) => [warning.line, warning.reason]),
			[
				[lineOf(text, "- **P1-A1**"), "task bullet P1-A1 is outside a **M tasks** block"],
				[lineOf(text, "- **P1-A3**"), "task bullet P1-A3 is outside ## Milestones"],
			],
		);
	});

	it("reports table rows and missing rules it cannot read", () => {
		const text = `## Milestones
- **P1 — One.**

## Status

| Milestone | State |
|---|---|
| P1 | Open. |
| P-9 | Not a milestone. |
| only one cell |

| P2 | Done. |

## Open work

| Next step by | Items |
|---|---|
| Ada | P1-A1 work |
| lonely |
`;
		const plan = parsePlan(text);
		assert.deepEqual(
			plan.warnings.map((warning) => [warning.line, warning.reason]),
			[
				[lineOf(text, "| P-9 |"), "Status row's first cell isn't a milestone id: P-9"],
				[lineOf(text, "| only one cell |"), "Status row needs a milestone id and a state"],
				[lineOf(text, "| P2 | Done. |"), "Status table has no |---| rule under its header"],
				[lineOf(text, "| lonely |"), "Open work row needs a next-step cell and an items cell"],
			],
		);
		assert.deepEqual(plan.states, { P1: "Open", P2: "Done" });
	});

	it("does not warn for date or encoding bold bullets under Decisions", () => {
		const text = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** Task.

## Decisions

- **2026-01-05** picked sqlite.
- **UTF-8** everywhere.
`;
		assert.deepEqual(parsePlan(text).warnings, []);
	});

	it("warns on a duplicate task id", () => {
		const text = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** First.
- **P1-A1** Second.
`;
		const plan = parsePlan(text);
		assert.deepEqual(plan.warnings, [
			{
				line: lineOf(text, "- **P1-A1** Second"),
				reason: `duplicate task id P1-A1 (first on line ${lineOf(text, "- **P1-A1** First")})`,
			},
		]);
	});

	it("reads a UTF-8 BOM before ## Milestones", () => {
		const text = `﻿# Plan

## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** Task.
`;
		const plan = parsePlan(text);
		assert.deepEqual(
			plan.milestones.map((milestone) => milestone.id),
			["P1"],
		);
		assert.deepEqual(
			plan.milestones[0]?.tasks.map((task) => task.id),
			["P1-A1"],
		);
		assert.deepEqual(plan.warnings, []);
	});

	it("reports a table without its rule", () => {
		const text = `## Status

| Milestone | State |
| P1 | Open. |
`;
		const plan = parsePlan(text);
		assert.deepEqual(
			plan.warnings.map((warning) => warning.reason),
			["Status table has no |---| rule under its header", "Status row's first cell isn't a milestone id: Milestone"],
		);
		assert.deepEqual(plan.states, { P1: "Open" });
	});
});

describe("linksIn, idsIn and dropTrailingLinks", () => {
	it("lists links in order, first href wins", () => {
		assert.deepEqual(linksIn("See [one](docs/one.md) and [two](docs/two.md)."), [
			{ text: "one", href: "docs/one.md" },
			{ text: "two", href: "docs/two.md" },
		]);
		assert.deepEqual(linksIn("[a](x) [b](x) [c](y)"), [
			{ text: "a", href: "x" },
			{ text: "c", href: "y" },
		]);
		assert.deepEqual(linksIn("[anchor](docs/a.md#part)"), [{ text: "anchor", href: "docs/a.md#part" }]);
		// An href with spaces or parentheses is not a markdown link this reader follows.
		assert.deepEqual(linksIn("[a](path with space.md) [](x)"), []);
		assert.deepEqual(linksIn(""), []);
	});

	it("reads task ids, bare milestones and ranges", () => {
		assert.deepEqual(idsIn("P5-L1..L3"), ["P5-L1", "P5-L2", "P5-L3"]);
		assert.deepEqual(idsIn("P4-D1, P4-D1; OS-0 RS-12 T-4b P3-A14c P4"), [
			"P4-D1",
			"OS-0",
			"RS-12",
			"T-4b",
			"P3-A14c",
			"P4",
		]);
		assert.deepEqual(idsIn("P5-L3..L1"), ["P5-L3"]);
		assert.deepEqual(idsIn("p4-d1 and p5 are not ids"), []);
		assert.deepEqual(idsIn(""), []);
	});

	it("accepts every task id shape, in Open work and in ranges", () => {
		// The shapes that were missing before: multi-letter and letter-only slices, deeper dashes, suffix letters.
		assert.deepEqual(idsIn("P4-QR20, P4-ZQ9, P6-C4d, P4-ZJ, P4-QPC, P3-V19F, KITE-M, P7-KX-1..5"), [
			"P4-QR20",
			"P4-ZQ9",
			"P6-C4d",
			"P4-ZJ",
			"P4-QPC",
			"P3-V19F",
			"KITE-M",
			"P7-KX-1..5",
		]);
		// A range keeps the letters on its left side; the right side must name the same letters.
		assert.deepEqual(idsIn("P4-QR5..QR8 and KZ-5..KZ-8"), [
			"P4-QR5",
			"P4-QR6",
			"P4-QR7",
			"P4-QR8",
			"KZ-5",
			"KZ-6",
			"KZ-7",
			"KZ-8",
		]);
		// A literal id whose dashes and dots look like a range stays one id.
		assert.deepEqual(idsIn("P7-KX-1..5"), ["P7-KX-1..5"]);
		// Sentence punctuation and paths do not join an id.
		assert.deepEqual(idsIn("after P4-QR20; see P4-ZQ9): and P4-QP/P4-ZHT2/P4-QPC."), [
			"P4-QR20",
			"P4-ZQ9",
			"P4-QP",
			"P4-ZHT2",
			"P4-QPC",
		]);
	});

	it("splits a warning reason at IDs, keeping prose and code punctuation as text", () => {
		assert.deepEqual(warningParts("task P1-A1 is in the P2 block, but its id starts with P1"), [
			{ text: "task " },
			{ text: "P1-A1", id: "P1-A1" },
			{ text: " is in the " },
			{ text: "P2", id: "P2" },
			{ text: " block, but its id starts with " },
			{ text: "P1", id: "P1" },
		]);
		assert.deepEqual(warningParts("dependency cycle: P1-A1 → P1-A2 → P1-A1"), [
			{ text: "dependency cycle: " },
			{ text: "P1-A1", id: "P1-A1" },
			{ text: " → " },
			{ text: "P1-A2", id: "P1-A2" },
			{ text: " → " },
			{ text: "P1-A1", id: "P1-A1" },
		]);
		assert.deepEqual(warningParts("duplicate task id P9-Z9 (first on line 12)."), [
			{ text: "duplicate task id " },
			{ text: "P9-Z9", id: "P9-Z9" },
			{ text: " (first on line " },
			{ text: "12", id: "12" },
			{ text: ")." },
		]);
		assert.deepEqual(warningParts("no ids here"), [{ text: "no ids here" }]);
		assert.deepEqual(warningParts(""), []);
	});

	it("caps huge ranges and reads long bracket and digit text quickly", () => {
		const started = Date.now();
		assert.deepEqual(idsIn("P1-A1..A99999999"), ["P1-A1..A99999999"]);
		const brackets = "[".repeat(200_000);
		assert.deepEqual(linksIn(brackets), []);
		assert.equal(dropTrailingLinks(brackets), brackets);
		const digits = "9".repeat(100_000);
		assert.deepEqual(idsIn(digits), [digits]);
		parsePlan(`## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** ${brackets}
`);
		assert.ok(Date.now() - started < 3000, `took ${Date.now() - started}ms`);
	});

	it("drops only links trailing a line", () => {
		assert.equal(
			dropTrailingLinks("Ready: verify the setting. [deploy](openspec/specs/deploy/spec.md)"),
			"Ready: verify the setting.",
		);
		assert.equal(dropTrailingLinks("Do it. [a](openspec/changes/a/) [b](openspec/changes/b/)"), "Do it.");
		assert.equal(dropTrailingLinks("Text.[a](b)"), "Text.");
		assert.equal(
			dropTrailingLinks("Uses [ops](openspec/specs/ops/spec.md) for state."),
			"Uses [ops](openspec/specs/ops/spec.md) for state.",
		);
		assert.equal(dropTrailingLinks("[only](openspec/changes/only/)"), "");
		assert.equal(dropTrailingLinks("Ends with a period after. [a](b)."), "Ends with a period after. [a](b).");
	});
});

describe("citedBy and openWorkBadges", () => {
	const plan = parsePlan(`## Milestones
- **P4 — Paper.** ([soak](openspec/specs/soak/spec.md)).

**P4 tasks**
- **P4-D1** Data. [engine](openspec/specs/engine/spec.md) [engine](openspec/specs/engine/spec.md)
- **P4-D2** Docs. [safety](openspec/specs/safety/spec.md) [chg](openspec/changes/some-change/)
- **P4-R2** More engine work. [engine](openspec/specs/engine/spec.md) [engine](openspec/specs/engine/)
- **P4-D9** Not in Open work, see P4-D1.

## Open work

| Next step by | Items |
|---|---|
| Owner, step | P4-D1 snapshot push |
| Someone else | P4-D1 again; OS-0 tooling |
`);

	it("maps each capability to the task ids that link its spec", () => {
		assert.deepEqual(citedBy(plan), { engine: ["P4-D1", "P4-R2"], safety: ["P4-D2"] });
		assert.deepEqual(citedBy(parsePlan("")), {});
	});

	it("takes badges only from Open work rows, first label wins", () => {
		assert.deepEqual(openWorkBadges(plan), { "P4-D1": "Owner, step", "OS-0": "Someone else" });
		assert.equal(openWorkBadges(plan)["P4-D9"], undefined);
		assert.deepEqual(openWorkBadges(parsePlan("")), {});
	});

	it("skips the folder row and parenthesized dependency ids for badges", () => {
		const shown = parsePlan(`## Milestones
- **P4 — Data.**
- **P5 — Live.**

**P4 tasks**
- **P4-D1** Data.
- **P4-D2** Remove.
- **P4-D9** More.

**P5 tasks**
- **P5-L1** Live.

## Open work

| Next step by | Items |
|---|---|
| Open-work folders | P4-D9 [p4-d9](openspec/changes/p4-d9/) |
| Time or evidence | P4-D2 (needs P4-D1 installed); P5-L1 checks |
`);
		assert.deepEqual(openWorkBadges(shown), {
			"P4-D2": "Time or evidence",
			"P5-L1": "Time or evidence",
		});
		assert.equal(openWorkBadges(shown)["P4-D9"], undefined);
		assert.equal(openWorkBadges(shown)["P4-D1"], undefined);
	});

	it("keeps badges for ids in parentheses that do not follow a task id", () => {
		const shown = parsePlan(`## Milestones
- **P1 — One.**
- **P6 — Live.**

**P1 tasks**
- **P1-A1** One.
- **P1-A2** Two.

**P6 tasks**
- **P6-X3** Three.
- **P6-Y1** Four.

## Open work

| Next step by | Items |
|---|---|
| Reviewer | review slices (P1-A1, P1-A2) |
| Blocked | P6 (P6-X3 and P6-Y1 need checks) |
| Queue | P1-A1 (P1-A2 data) |
`);
		assert.deepEqual(openWorkBadges(shown), {
			"P1-A1": "Reviewer",
			"P1-A2": "Reviewer",
			P6: "Blocked",
			"P6-X3": "Blocked",
			"P6-Y1": "Blocked",
		});
	});
});

describe("planEdges", () => {
	const EDGES_PLAN = `## Milestones
- **P3 — Broker.**
- **P4 — Data.**
- **P5 — Live.**

**P3 tasks**
- **P3-A19** Wire reader.

**P4 tasks**
- **P4-R2** Release candidate.
- **P4-R3** Base build, after P4-R2.
- **P4-R4** Native build, after P4-R3.
- **P4-D1** Old data feed.
- **P4-D2** Remove old feed, after P4-D1.
- **P4-A5** Old review, replaced by P4-E1.
- **P4-E1** New feed.
- **P4-W4** Deploy window, after the merge and after GO.
- **P4-V2** Follow-up, needs P3-A19 installed and after decision 44.
- **P4-X1** Self reference, after P4-X1 and after P9-Z9.
- **P4-Y1** Repeat after P4-D1, after P4-D1.

**P5 tasks**
- **P5-L1** Live feed, after P4-W4.
- **P5-L2** Ports, installs with P5-L1.
- **P5-L3** More ports, install with P5-L1 and installs with P5-L2.
- **P5-V2** Verify, after P4-R2.

## Open work

| Next step by | Items |
|---|---|
| Time or evidence | P4-V2 (needs P3-A19 installed); P4-K2 host checks |
| Blocked | P4-D2 (P4-D1 data); P6 (P5 close, owner authorization) |
| Blocked | P5-L3 (P4-R2 and P5-L1) |
| Owner, step | P4-Y1 (P4-D1 data) |
`;
	const plan = parsePlan(EDGES_PLAN);
	const edges = planEdges(plan);
	const pair = (e: { from: string; to: string }) => `${e.from}>${e.to}`;

	it("reads only the explicit waits-for, replaced-by and installs-with phrases", () => {
		assert.deepEqual(edges.waits.map(pair), [
			"P4-D2>P4-D1",
			"P4-R3>P4-R2",
			"P4-R4>P4-R3",
			"P4-V2>P3-A19",
			"P4-Y1>P4-D1",
			"P5-L1>P4-W4",
			"P5-L3>P4-R2",
			"P5-L3>P5-L1",
			"P5-V2>P4-R2",
		]);
		assert.deepEqual(edges.replaces.map(pair), ["P4-A5>P4-E1"]);
		assert.deepEqual(edges.shipsWith.map(pair), ["P5-L2>P5-L1", "P5-L3>P5-L1", "P5-L3>P5-L2"]);
	});

	it("keeps the first evidence, with its line for a task and null for an Open work row", () => {
		const remove = edges.waits.find((e) => e.from === "P4-D2")!;
		assert.equal(remove.evidence, "after P4-D1");
		assert.equal(remove.line, lineOf(EDGES_PLAN, "- **P4-D2**"));
		const needs = edges.waits.find((e) => e.from === "P4-V2")!;
		assert.equal(needs.evidence, "needs P3-A19");
		assert.equal(needs.line, lineOf(EDGES_PLAN, "- **P4-V2**"));
		const blocked = edges.waits.find((e) => e.from === "P5-L3" && e.to === "P4-R2")!;
		assert.equal(blocked.evidence, "P5-L3 (P4-R2 and P5-L1)");
		assert.equal(blocked.line, null);
		const replace = edges.replaces[0]!;
		assert.equal(replace.evidence, "replaced by P4-E1");
		assert.equal(replace.line, lineOf(EDGES_PLAN, "- **P4-A5**"));
	});

	it("ignores generic phrases, unknown ids, self references and rows with no blocking wording", () => {
		assert.ok(!edges.waits.some((e) => e.from === "P4-W4"));
		assert.ok(!edges.waits.some((e) => e.from === "P4-X1"));
		assert.ok(!edges.waits.some((e) => e.from === "P6"));
		// The Owner, step row's parenthetical never becomes an edge.
		assert.ok(!edges.waits.some((e) => e.from === "P4-Y1" && e.evidence.includes("data")));
	});

	it("accepts every task id shape in dependency phrases", () => {
		const mixed = parsePlan(`## Milestones
- **P9 — Mixed.**

**P9 tasks**
- **P4-QR20** Slice.
- **P4-ZQ9** Deep slice, after P4-QR20.
- **P6-C4d** Suffix slice, needs P4-ZQ9.
- **P3-V19F** Letter slice, replaced by P6-C4d.
- **KITE-M** Bare dash slice, installs with P3-V19F.
- **P7-KX-1..5** Dotted slice, after KITE-M.
- **P9-A1** Plain slice, needs P4-QPC and after P9-Z9.
`);
		const mixedEdges = planEdges(mixed);
		assert.deepEqual(
			mixedEdges.waits.map(pair).sort(),
			["P4-ZQ9>P4-QR20", "P6-C4d>P4-ZQ9", "P7-KX-1..5>KITE-M"].sort(),
		);
		assert.deepEqual(mixedEdges.replaces.map(pair), ["P3-V19F>P6-C4d"]);
		assert.deepEqual(mixedEdges.shipsWith.map(pair), ["KITE-M>P3-V19F"]);
		// A phrase naming an unknown id adds nothing and is not a problem.
		assert.ok(!mixedEdges.waits.some((e) => e.from === "P9-A1"));
	});

	it("accepts OS, RS and T task ids in dependency phrases", () => {
		const mixed = parsePlan(`## Milestones
- **P9 — Mixed.**

**P9 tasks**
- **OS-1** Tooling.
- **T-1** Follow-up, after OS-1.
- **T-2** Replacement, replaced by T-1.
- **T-4b** Ships, installs with T-1 and needs OS-1.
- **RS-12** Release, after T-4b.
- **P9-A1** Slice, needs RS-12.
`);
		const mixedEdges = planEdges(mixed);
		assert.deepEqual(
			mixedEdges.waits.map(pair).sort(),
			["P9-A1>RS-12", "RS-12>T-4b", "T-1>OS-1", "T-4b>OS-1"].sort(),
		);
		assert.deepEqual(mixedEdges.replaces.map(pair), ["T-2>T-1"]);
		assert.deepEqual(mixedEdges.shipsWith.map(pair), ["T-4b>T-1"]);
	});

	it("reads an explicit Depends on field on the task line or a continuation line", () => {
		const text = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** First. [one](openspec/specs/one/spec.md)
- **P1-A2** Second. Depends on: P1-A1. [one](openspec/specs/one/spec.md)
- **P1-A3** Third, after P1-A1. Depends on: P1-A1, P1-A2 and P4-QR20.
  Depends on: P4-ZQ9; P6-C4d.
  More words after. [two](openspec/specs/two/spec.md)
- **P4-QR20** Slice.
- **P4-ZQ9** Deep.
- **P6-C4d** Suffix.
`;
		const plan = parsePlan(text);
		const tasks = plan.milestones[0]!.tasks;
		assert.deepEqual(
			tasks.map((task) => [task.id, task.text, task.dependsOn.map((dep) => dep.id)]),
			[
				["P1-A1", "First. [one](openspec/specs/one/spec.md)", []],
				["P1-A2", "Second. [one](openspec/specs/one/spec.md)", ["P1-A1"]],
				[
					"P1-A3",
					"Third, after P1-A1. More words after. [two](openspec/specs/two/spec.md)",
					["P1-A1", "P1-A2", "P4-QR20", "P4-ZQ9", "P6-C4d"],
				],
				["P4-QR20", "Slice.", []],
				["P4-ZQ9", "Deep.", []],
				["P6-C4d", "Suffix.", []],
			],
		);
		// Each entry remembers the line it was written on: the bullet line or the continuation line.
		assert.equal(tasks[1]!.dependsOn[0]!.line, lineOf(text, "- **P1-A2**"));
		assert.equal(tasks[2]!.dependsOn[0]!.line, lineOf(text, "- **P1-A3**"));
		assert.equal(tasks[2]!.dependsOn[3]!.line, lineOf(text, "  Depends on: P4-ZQ9"));
		const edges = planEdges(plan);
		assert.deepEqual(
			edges.waits.map((edge) => [edge.from, edge.to, edge.evidence]),
			[
				["P1-A2", "P1-A1", "Depends on: P1-A1"],
				["P1-A3", "P1-A1", "Depends on: P1-A1"],
				["P1-A3", "P1-A2", "Depends on: P1-A2"],
				["P1-A3", "P4-QR20", "Depends on: P4-QR20"],
				["P1-A3", "P4-ZQ9", "Depends on: P4-ZQ9"],
				["P1-A3", "P6-C4d", "Depends on: P6-C4d"],
			],
		);
		assert.deepEqual(plan.warnings, []);
	});

	it("warns for an unknown id in Depends on and for a cycle, with lines", () => {
		const text = `## Milestones
- **P1 — One.**
- **P2 — Two.**

**P1 tasks**
- **P1-A1** First. Depends on: P1-A2.
- **P1-A2** Second. Depends on: P1-A1 and P9-Z9.
- **P1-A3** Self. Depends on: P1-A3.
- **P1-A4** Needs an unknown id, after P9-Y1 and needs P9-X9.

**P2 tasks**
- **P2-A1** Third. Depends on: P2-A2.
- **P2-A2** Fourth. Depends on: P2-A3.
- **P2-A3** Fifth. Depends on: P2-A1.
`;
		const plan = parsePlan(text);
		assert.deepEqual(plan.warnings, [
			{
				line: lineOf(text, "- **P1-A1**"),
				reason: "dependency cycle: P1-A1 → P1-A2 → P1-A1",
			},
			{ line: lineOf(text, "- **P1-A2**"), reason: "task P1-A2: Depends on names unknown task P9-Z9" },
			{ line: lineOf(text, "- **P1-A3**"), reason: "task P1-A3: Depends on itself" },
			{
				line: lineOf(text, "- **P2-A1**"),
				reason: "dependency cycle: P2-A1 → P2-A2 → P2-A3 → P2-A1",
			},
		]);
		// Phrase-derived unknown ids stay silent: P1-A4 names only unknown ids by phrase, so it has no warning.
		assert.ok(!plan.warnings.some((warning) => warning.reason.includes("P1-A4")));
	});

	it("finds a cycle in a 6000-long chain without overflowing the stack", () => {
		const count = 6000;
		const lines = ["## Milestones", "- **P1 — One.**", "", "**P1 tasks**"];
		for (let i = 0; i < count; i++) {
			const next = i === count - 1 ? 0 : i + 1;
			lines.push(`- **P1-A${i}** Task. Depends on: P1-A${next}.`);
		}
		const plan = parsePlan(lines.join("\n"));
		const cycle = plan.warnings.find((warning) => warning.reason.startsWith("dependency cycle:"));
		assert.ok(cycle !== undefined);
		assert.match(cycle.reason, /^dependency cycle: P1-A0 → P1-A1 → /);
		assert.match(cycle.reason, /P1-A5999 → P1-A0$/);
	});

	it("does not read prose after a separator as an id, and ignores mid-sentence labels", () => {
		const text = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** First.
- **P1-A3** Third. Depends on: P1-A1, then test it.
- **P1-A4** Fourth. Depends on: P1-A1; checked on a phone.
- **P1-A5** Fifth. Read the Depends on: lines of a file.
`;
		const plan = parsePlan(text);
		const tasks = plan.milestones[0]!.tasks;
		assert.deepEqual(
			tasks.find((task) => task.id === "P1-A3")?.dependsOn.map((dep) => dep.id),
			["P1-A1"],
		);
		assert.match(tasks.find((task) => task.id === "P1-A3")?.text ?? "", /then test it\./);
		assert.deepEqual(
			tasks.find((task) => task.id === "P1-A4")?.dependsOn.map((dep) => dep.id),
			["P1-A1"],
		);
		assert.match(tasks.find((task) => task.id === "P1-A4")?.text ?? "", /checked on a phone\./);
		assert.deepEqual(tasks.find((task) => task.id === "P1-A5")?.dependsOn, []);
		assert.equal(tasks.find((task) => task.id === "P1-A5")?.text, "Fifth. Read the Depends on: lines of a file.");
		assert.deepEqual(plan.warnings, []);
	});

	it("warns when a skipped Depends on label is followed by a task id", () => {
		const text = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** First.
- **P1-A2** After link. [a](openspec/specs/a/spec.md) Depends on: P1-A1.
- **P1-A3** After note. Call (phone) Depends on: P1-A1.
- **P1-A4** After comma. Text, Depends on: P1-A1.
- **P1-A5** After dash. Text — Depends on: P1-A1.
`;
		const plan = parsePlan(text);
		const reason = "Depends on: must start the line or follow a sentence end";
		assert.deepEqual(plan.warnings, [
			{ line: lineOf(text, "- **P1-A2**"), reason },
			{ line: lineOf(text, "- **P1-A3**"), reason },
			{ line: lineOf(text, "- **P1-A4**"), reason },
			{ line: lineOf(text, "- **P1-A5**"), reason },
		]);
		assert.ok(plan.milestones[0]!.tasks.every((task) => task.dependsOn.length === 0));
	});

	it("reads a Depends on field wrapped before and, a comma, or a parenthetical note", () => {
		const text = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** First.
- **P1-A2** Second.
- **P1-A3** Third.
- **P1-A4** Fourth. Depends on: P1-A1
  and P1-A2.
- **P1-A5** Fifth. Depends on: P1-A1
  , P1-A2.
- **P1-A6** Sixth. Depends on: P1-A1 (data), P1-A3.
`;
		const plan = parsePlan(text);
		const tasks = plan.milestones[0]!.tasks;
		const second = tasks.find((task) => task.id === "P1-A4")!;
		assert.deepEqual(
			second.dependsOn.map((dep) => dep.id),
			["P1-A1", "P1-A2"],
		);
		assert.equal(second.text, "Fourth.");
		const fifth = tasks.find((task) => task.id === "P1-A5")!;
		assert.deepEqual(
			fifth.dependsOn.map((dep) => dep.id),
			["P1-A1", "P1-A2"],
		);
		assert.equal(fifth.text, "Fifth.");
		const sixth = tasks.find((task) => task.id === "P1-A6")!;
		assert.deepEqual(
			sixth.dependsOn.map((dep) => dep.id),
			["P1-A1", "P1-A3"],
		);
		assert.equal(sixth.text, "Sixth.");
		assert.deepEqual(plan.warnings, []);
	});

	it("reads a Depends on field wrapped onto continuation lines", () => {
		const text = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** First.
- **P1-A3** Third.
- **P1-A2** Second. Depends on: P1-A1,
  P1-A3.
- **P1-A4** Fourth. Depends on:
  P1-A2.
`;
		const plan = parsePlan(text);
		const tasks = plan.milestones[0]!.tasks;
		const second = tasks.find((task) => task.id === "P1-A2")!;
		assert.equal(second.text, "Second.");
		assert.deepEqual(
			second.dependsOn.map((dep) => dep.id),
			["P1-A1", "P1-A3"],
		);
		assert.equal(second.dependsOn[0]?.line, lineOf(text, "- **P1-A2**"));
		assert.equal(second.dependsOn[1]?.line, lineOf(text, "  P1-A3."));
		const fourth = tasks.find((task) => task.id === "P1-A4")!;
		assert.equal(fourth.text, "Fourth.");
		assert.deepEqual(
			fourth.dependsOn.map((dep) => dep.id),
			["P1-A2"],
		);
		assert.equal(fourth.dependsOn[0]?.line, lineOf(text, "  P1-A2."));
		assert.deepEqual(plan.warnings, []);
	});

	it("reads bold, labeled and backticked Depends on ids, and warns on a broken one", () => {
		const text = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** First.
- **P1-A2** A. Depends on: **P1-A1**.
- **P1-A3** B. **Depends on:** P1-A1
- **P1-A4** C. Depends on: \`P1-A1\`.
- **P1-A5** D. Depends on: **P1-A1
`;
		const plan = parsePlan(text);
		const tasks = plan.milestones[0]!.tasks;
		assert.deepEqual(
			tasks.map((task) => [task.id, task.dependsOn.map((dep) => dep.id), task.text]),
			[
				["P1-A1", [], "First."],
				["P1-A2", ["P1-A1"], "A."],
				["P1-A3", ["P1-A1"], "B."],
				["P1-A4", ["P1-A1"], "C."],
				["P1-A5", [], "D. Depends on: **P1-A1"],
			],
		);
		assert.deepEqual(plan.warnings, [{ line: lineOf(text, "- **P1-A5**"), reason: "Depends on: names no task id" }]);
	});

	it("expands ranges in Depends on as in Open work", () => {
		const text = `## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** A.
- **P1-A2** B.
- **P1-A3** C.
- **P1-A4** D. Depends on: P1-A1..A3.
`;
		const plan = parsePlan(text);
		const fourth = plan.milestones[0]!.tasks.find((task) => task.id === "P1-A4")!;
		assert.deepEqual(
			fourth.dependsOn.map((dep) => dep.id),
			["P1-A1", "P1-A2", "P1-A3"],
		);
		assert.deepEqual(
			planEdges(plan).waits.map((edge) => [edge.from, edge.to]),
			[
				["P1-A4", "P1-A1"],
				["P1-A4", "P1-A2"],
				["P1-A4", "P1-A3"],
			],
		);
		assert.deepEqual(plan.warnings, []);
	});

	it("is empty for an empty plan", () => {
		assert.deepEqual(planEdges(parsePlan("")), { waits: [], replaces: [], shipsWith: [] });
	});
});

describe("planCitations", () => {
	const plan = parsePlan(`## Milestones
- **P4 — Data.**
- **P5 — Live.**

**P4 tasks**
- **P4-D1** Ingest. [p4-d1-data](openspec/changes/p4-d1-data/) [ops](openspec/specs/ops/spec.md)
- **P4-N5** Related. [p4-d1-data](openspec/changes/p4-d1-data/) [ops](openspec/specs/ops/spec.md) [ops](openspec/specs/ops/spec.md)
- **P4-D9** Old data. [old](openspec/changes/archive/2026-01-01-p4-d9-old/)
- **P4-M1** Links only. [live](openspec/changes/p5-l-live/) [notes](docs/notes.md) [deploy](openspec/specs/deploy/spec.md)

**P5 tasks**
- **P5-L1** Live. [p5-l-live](openspec/changes/p5-l-live/) [deploy](openspec/specs/deploy/spec.md)
`);
	const index = changeIndex(["p4-d1-data", "p5-l-live", "unrelated"], ["2026-01-01-p4-d9-old", "2026-02-02-p5-old"]);

	it("maps explicit links both ways and keeps ownership apart", () => {
		const cit = planCitations(plan, (id) => matchChangeIn(id, index));
		assert.deepEqual(cit.specs, { ops: ["P4-D1", "P4-N5"], deploy: ["P4-M1", "P5-L1"] });
		// A task's link to its own folder is ownership; other tasks linking that folder stay citations.
		assert.deepEqual(cit.changes, { "p4-d1-data": ["P4-N5"], "p5-l-live": ["P4-M1", "P5-L1"] });
		assert.deepEqual(cit.ownedByTask, {
			"P4-D1": { name: "p4-d1-data", archived: false },
			"P4-D9": { name: "2026-01-01-p4-d9-old", archived: true },
		});
		assert.deepEqual(cit.ownersByChange, {
			"p4-d1-data": ["P4-D1"],
			"2026-01-01-p4-d9-old": ["P4-D9"],
		});
	});

	it("without a resolver every change link is a citation and nothing is owned", () => {
		const cit = planCitations(plan);
		assert.deepEqual(cit.ownedByTask, {});
		assert.deepEqual(cit.ownersByChange, {});
		assert.deepEqual(cit.changes, {
			"p4-d1-data": ["P4-D1", "P4-N5"],
			"2026-01-01-p4-d9-old": ["P4-D9"],
			"p5-l-live": ["P4-M1", "P5-L1"],
		});
	});
});

describe("planProgress", () => {
	const PROGRESS_PLAN = `## Milestones
- **P0 — Ground.** Retire pins ([p0-history](openspec/changes/p0-history/)).
- **P3 — Cockpit.** Positions ([ops](openspec/specs/ops/spec.md)).
- **P4 — Data.** Soak ([p4-soak](openspec/changes/p4-soak/)).
- **P5 — Live.** Feed ([live](openspec/specs/live/spec.md)).
- **P7 — Review.** Pane ([fe](openspec/changes/fe-quality/)).
- **P8 — Later.** Nothing started.

**P3 tasks**
- **P3-A1** A. [ops](openspec/specs/ops/spec.md)
- **P3-A2** B. [chg](openspec/changes/p3-a2-work/)
- **P3-A3** C. [again](openspec/changes/p3-a2-work/)

**P4 tasks**
- **P4-D1** Data. [p4-d1](openspec/changes/p4-d1-data/)
- **P4-R5** Runtime. [rt](openspec/changes/runtime-platform/)

**P5 tasks**
- **P5-L1** Live. [live](openspec/changes/p5-l-live/)

**P7 tasks**
- **P7-A1** Pane. [fe](openspec/changes/fe-quality/)

**P8 tasks**
- **P8-A1** Later. [later](openspec/changes/p8-later/) [empty](openspec/changes/p8-empty/)

## Status

| Milestone | State |
|---|---|
| P0 | Done 2026-11-20: finished. |
| P3 | Done. |
| P4 | Open. |
| P5 | Open. |
| P7 | Open. |
| P8 | Not started. |

## Open work

| Next step by | Items |
|---|---|
| Open-work folders | P4-D1 [p4-d1-data](openspec/changes/p4-d1-data/); P5-L1..L3 [p5-l-live](openspec/changes/p5-l-live/); P4-R5 [runtime-platform](openspec/changes/runtime-platform/); P4-D1 [p4-d1-data](openspec/changes/p4-d1-data/) |
`;
	const counts = {
		"p0-history": { done: 1, total: 10 },
		"p3-a2-work": { done: 2, total: 2 },
		"p4-soak": { done: 1, total: 2 },
		"p4-d1-data": { done: 3, total: 5 },
		"runtime-platform": { done: 8, total: 10 },
		"p5-l-live": { done: 1, total: 5 },
		"fe-quality": { done: 1, total: 2 },
		"p7-extra": { done: 2, total: 3 },
		"p8-later": { done: 0, total: 0 },
		"p8-empty": null,
	};
	const resolve = (id: string) => (id === "P7-A1" ? { name: "p7-extra", archived: false } : null);
	const progress = planProgress(parsePlan(PROGRESS_PLAN), counts, resolve);

	it("gives a Done milestone a full bar and no tasks counted", () => {
		assert.deepEqual(progress.milestones.P0, {
			done: 0,
			total: 0,
			pct: 100,
			changes: [],
			mode: "done",
			state: "Done",
		});
		assert.deepEqual(progress.milestones.P3, {
			done: 0,
			total: 0,
			pct: 100,
			changes: [],
			mode: "done",
			state: "Done",
		});
	});

	it("counts an Open milestone's open-work folders only, once each", () => {
		assert.deepEqual(progress.milestones.P4, {
			done: 11,
			total: 15,
			pct: 73,
			changes: ["p4-d1-data", "runtime-platform"],
			mode: "open-work",
			state: "Open",
		});
		assert.deepEqual(progress.milestones.P5, {
			done: 1,
			total: 5,
			pct: 20,
			changes: ["p5-l-live"],
			mode: "open-work",
			state: "Open",
		});
	});

	it("falls back to every linked folder when a milestone has no open-work folder", () => {
		assert.deepEqual(progress.milestones.P7, {
			done: 3,
			total: 5,
			pct: 60,
			changes: ["fe-quality", "p7-extra"],
			mode: "all",
			state: "Open",
		});
		// Folders with no countable tasks.md are named but add nothing.
		assert.deepEqual(progress.milestones.P8, {
			done: 0,
			total: 0,
			pct: null,
			changes: ["p8-later", "p8-empty"],
			mode: "all",
			state: "Not started",
		});
	});

	it("builds the overall bar from the union of non-Done open-work folders", () => {
		assert.deepEqual(progress.overall, {
			done: 12,
			total: 20,
			pct: 60,
			changes: ["p4-d1-data", "runtime-platform", "p5-l-live"],
			mode: "open-work",
		});
	});

	it("rounds percentages as Math.round and skips zero-total folders", () => {
		const plan = parsePlan(`## Milestones
- **P1 — One.**
- **P2 — Two.**

## Open work

| Next step by | Items |
|---|---|
| Open-work folders | P1-A1 [one](openspec/changes/p1-one/); P2-A1 [two](openspec/changes/p2-two/) |
`);
		const rounded = planProgress(
			plan,
			{ "p1-one": { done: 1, total: 8 }, "p2-two": { done: 3, total: 8 } },
			() => null,
		);
		assert.equal(rounded.milestones.P1!.pct, 13);
		assert.equal(rounded.milestones.P2!.pct, 38);
		assert.equal(rounded.overall.pct, 25);
	});

	it("handles an empty plan and absent counts", () => {
		assert.deepEqual(
			planProgress(parsePlan(""), {}, () => null),
			{
				overall: { done: 0, total: 0, pct: null, changes: [], mode: "open-work" },
				milestones: {},
			},
		);
		const plan = parsePlan(`## Milestones
- **P9 — Empty.** Nothing to count yet.
`);
		assert.deepEqual(
			planProgress(plan, undefined, () => null),
			{
				overall: { done: 0, total: 0, pct: null, changes: [], mode: "open-work" },
				milestones: { P9: { done: 0, total: 0, pct: null, changes: [], mode: "all", state: null } },
			},
		);
	});
});

describe("planTaskStates", () => {
	const text = `## Milestones
- **P1 — One.**
- **P2 — Two.**

**P1 tasks**
- **P1-A1** Active folder.
- **P1-A2** In development.
- **P1-A3** Archived with every box ticked.
- **P1-A4** Archived with boxes unticked.
- **P1-A5** Open work with no folder.
- **P1-A6** No folder.
- **P1-R5** Exception folder.
- **P1-R6** Exception folder archived.
- **P1-W1** Worktree with no folder.
- **P1-A7** Archived with no task list.
- **P1-M1** Exception to an open folder.

**P2 tasks**
- **P2-A1** In a Done milestone but still open.

## Status

| Milestone | State |
|---|---|
| P1 | Open. |
| P2 | Done. |

## Open work

| Next step by | Items |
|---|---|
| Ada | P1-A5 work |
| Open-work folders | P1-R5 [runtime-platform](openspec/changes/runtime-platform/); P1-R6 [shared-old](openspec/changes/archive/2026-01-01-shared-old/); P1-M1 [other-folder](openspec/changes/other-folder/) |
`;
	const folders = [
		{ name: "p1-a1", archived: false, done: 0, total: 2 },
		{ name: "p1-a2-build", archived: false, done: 1, total: 3 },
		{ name: "runtime-platform", archived: false, done: 2, total: 5 },
		{ name: "p1-m1", archived: false, done: 0, total: 1 },
		{ name: "other-folder", archived: false, done: 0, total: 1 },
		{ name: "2026-01-04-p1-a7", archived: true, done: 0, total: 0 },
		{ name: "p2-a1", archived: false, done: 0, total: 1 },
		{ name: "2026-01-01-p1-a3", archived: true, done: 2, total: 2 },
		{ name: "2026-01-02-p1-a4", archived: true, done: 1, total: 4 },
		{ name: "2026-01-01-shared-old", archived: true, done: 0, total: 2 },
	];
	const worktrees = [
		{ worktree: "repo-p1-a2-build", branch: "p1-a2-build", changes: ["p1-a2-build"] },
		{ worktree: "repo-p1-w1", branch: "p1-w1", changes: [] },
	];
	const states = planTaskStates(parsePlan(text), folders, worktrees);

	it("computes open, development, done, archived unticked and no folder", () => {
		assert.deepEqual(states, {
			"P1-A1": { kind: "open", folder: "p1-a1" },
			"P1-A2": { kind: "development", folder: "p1-a2-build" },
			"P1-A3": { kind: "done", folder: "2026-01-01-p1-a3" },
			"P1-A4": { kind: "archived-unticked", folder: "2026-01-02-p1-a4", unticked: 3 },
			"P1-A5": { kind: "open", folder: null },
			"P1-A6": { kind: "no-folder" },
			"P1-R5": { kind: "open", folder: "runtime-platform" },
			"P1-R6": { kind: "archived-unticked", folder: "2026-01-01-shared-old", unticked: 2 },
			"P1-W1": { kind: "development", folder: null },
			"P1-A7": { kind: "archived-no-tasks", folder: "2026-01-04-p1-a7" },
			"P1-M1": { kind: "open", folder: "other-folder" },
			"P2-A1": { kind: "open", folder: "p2-a1" },
		});
	});

	it("keeps the hand-written Status out of a task state and lets an explicit open exception win", () => {
		// P2 is Done in Status but its task has an active folder, so the task is open.
		assert.equal(states["P2-A1"]?.kind, "open");
		// P1-M1's id names p1-m1 too, but the Open-work folders row names the open other-folder, which wins.
		assert.deepEqual(states["P1-M1"], { kind: "open", folder: "other-folder" });
		// Without worktrees the development task is open.
		const noWorktrees = planTaskStates(parsePlan(text), folders, []);
		assert.deepEqual(noWorktrees["P1-A2"], { kind: "open", folder: "p1-a2-build" });
		assert.deepEqual(noWorktrees["P1-W1"], { kind: "no-folder" });
	});

	it("does not call an archived folder with no task list done", () => {
		const plan = parsePlan(`## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** Task.
`);
		assert.deepEqual(planTaskStates(plan, [{ name: "2026-01-01-p1-a1", archived: true, done: 0, total: 0 }]), {
			"P1-A1": { kind: "archived-no-tasks", folder: "2026-01-01-p1-a1" },
		});
	});

	it("lets an explicit open-folder exception win over an archived folder the id matches", () => {
		const plan = parsePlan(`## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A2** Task.

## Open work

| Next step by | Items |
|---|---|
| Open-work folders | P1-A2 [newname](openspec/changes/newname/) |
`);
		const folded = planTaskStates(plan, [
			{ name: "newname", archived: false, done: 0, total: 3 },
			{ name: "2026-01-01-p1-a2-old", archived: true, done: 2, total: 2 },
		]);
		assert.deepEqual(folded["P1-A2"], { kind: "open", folder: "newname" });
	});

	it("maps only the ids before a folder link, not ids mentioned after it", () => {
		const plan = parsePlan(`## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A2** Task.
- **P1-A3** Other.

## Open work

| Next step by | Items |
|---|---|
| Open-work folders | P1-A2 [newname](openspec/changes/newname/) after P1-A3 |
`);
		const row = plan.openWork[0]!;
		assert.deepEqual(row.folders, [{ ids: ["P1-A2"], name: "newname" }]);
		const states = planTaskStates(plan, [{ name: "newname", archived: false, done: 0, total: 3 }]);
		assert.deepEqual(states["P1-A2"], { kind: "open", folder: "newname" });
		assert.deepEqual(states["P1-A3"], { kind: "no-folder" });
	});

	it("gives a folder to the longest matching task id, including in worktree names", () => {
		const plan = parsePlan(`## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** Short.
- **P1-A1-b** Long.
`);
		const folders = [{ name: "p1-a1-b", archived: false, done: 0, total: 2 }];
		const states = planTaskStates(plan, folders, [{ worktree: "repo-p1-a1-b", branch: "p1-a1-b", changes: [] }]);
		assert.deepEqual(states["P1-A1"], { kind: "no-folder" });
		assert.deepEqual(states["P1-A1-b"], { kind: "development", folder: "p1-a1-b" });
		// In the other order in the plan too: the longer id still wins.
		const reversed = parsePlan(`## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1-b** Long.
- **P1-A1** Short.
`);
		assert.deepEqual(planTaskStates(reversed, folders, [])["P1-A1"], { kind: "no-folder" });
		assert.deepEqual(planTaskStates(reversed, folders, [])["P1-A1-b"], { kind: "open", folder: "p1-a1-b" });
	});

	it("keeps a task in development when its folder is split into part folders", () => {
		const plan = parsePlan(`## Milestones
- **P1 — One.**

**P1 tasks**
- **P1-A1** Split task.
`);
		const folders = [
			{ name: "p1-a1-part1", archived: false, done: 0, total: 2 },
			{ name: "p1-a1-part2", archived: false, done: 0, total: 2 },
		];
		const states = planTaskStates(plan, folders, [
			{ worktree: "repo-p1-a1-part2", branch: "p1-a1-part2", changes: ["p1-a1-part2"] },
		]);
		assert.equal(states["P1-A1"]?.kind, "development");
	});
});

describe("archiveBase, changeIndex and matchChangeIn", () => {
	it("strips only the leading date prefix", () => {
		assert.equal(archiveBase("2026-11-28-os-0"), "os-0");
		assert.equal(archiveBase("osrs-m"), "osrs-m");
		assert.equal(archiveBase("2026-12-01-2026-report"), "2026-report");
		assert.equal(archiveBase(""), "");
	});

	it("matches exact names, slice prefixes, archive bases and active first", () => {
		const index = changeIndex(
			["p4-d1-databento", "p5-l-live", "osrs-m", "shared", "p4-d1-a", "p4-d1-long", "p4-d1-b"],
			["2026-11-28-os-0", "2026-11-29-os-1", "2026-10-01-shared", "2026-01-01-p5-l2-live"],
		);
		assert.deepEqual(matchChangeIn("p4-d1-databento", index), { name: "p4-d1-databento", archived: false });
		assert.deepEqual(matchChangeIn("P4-D1", index), { name: "p4-d1-a", archived: false });
		assert.deepEqual(matchChangeIn("P5-L2", index), { name: "2026-01-01-p5-l2-live", archived: true });
		assert.equal(matchChangeIn("P5-L1", index), null);
		assert.deepEqual(matchChangeIn("OS-0", index), { name: "2026-11-28-os-0", archived: true });
		assert.deepEqual(matchChangeIn("osrs-m", index), { name: "osrs-m", archived: false });
		assert.deepEqual(matchChangeIn("shared", index), { name: "shared", archived: false });
		assert.equal(matchChangeIn("P4", index), null);
		assert.equal(matchChangeIn("OS-9", index), null);
		assert.equal(matchChangeIn("", index), null);
	});

	it("resolves a prefix tie by the shortest folder, then by name", () => {
		assert.deepEqual(matchChangeIn("P4-D1", changeIndex(["p4-d1-long", "p4-d1-a", "p4-d1-b"], [])), {
			name: "p4-d1-a",
			archived: false,
		});
		assert.deepEqual(matchChangeIn("P4-D1", changeIndex(["p4-d1-b", "p4-d1-a"], [])), {
			name: "p4-d1-a",
			archived: false,
		});
	});

	it("matches a bare milestone id only as an exact folder", () => {
		const index = changeIndex(["P4", "p4-d1-x"], []);
		assert.deepEqual(matchChangeIn("P4", index), { name: "P4", archived: false });
		assert.deepEqual(matchChangeIn("P5", index), null);
	});

	it("handles empty or absent folder lists", () => {
		assert.deepEqual(changeIndex(), { active: [], archived: [] });
		assert.deepEqual(changeIndex(null, null), { active: [], archived: [] });
		assert.equal(matchChangeIn("x", changeIndex()), null);
		assert.equal(matchChangeIn(undefined, undefined), null);
	});
});

describe("classifyLink and resolveLinkPath", () => {
	it("resolves root-relative and document-relative hrefs", () => {
		assert.equal(resolveLinkPath(""), "");
		assert.equal(resolveLinkPath("docs/guide.md"), "docs/guide.md");
		assert.equal(resolveLinkPath("openspec/specs/engine/spec.md"), "openspec/specs/engine/spec.md");
		assert.equal(resolveLinkPath("PLAN.md"), "PLAN.md");
		assert.equal(resolveLinkPath("README.md", "docs/guide.md"), "docs/README.md");
		assert.equal(resolveLinkPath("AGENTS.md", "docs/guide.md"), "docs/AGENTS.md");
		assert.equal(resolveLinkPath("docs/a.md", "docs/guide.md"), "docs/docs/a.md");
		assert.equal(resolveLinkPath("openspec/specs/engine/spec.md", "docs/guide.md"), "openspec/specs/engine/spec.md");
		assert.equal(resolveLinkPath("PLAN.md", "docs/guide.md"), "PLAN.md");
		assert.equal(resolveLinkPath("docs/guide.md", "PLAN.md"), "docs/guide.md");
		assert.equal(resolveLinkPath("README.md", "PLAN.md"), "README.md");
		assert.equal(resolveLinkPath("tools/x.py", "PLAN.md"), "tools/x.py");
		assert.equal(resolveLinkPath("openspec/specs/my%20cap/spec.md"), "openspec/specs/my cap/spec.md");
		assert.equal(resolveLinkPath("docs/a%2Eb.md"), "docs/a.b.md");
		assert.equal(resolveLinkPath("docs/a%ZZb.md"), "docs/a%ZZb.md");
		assert.equal(resolveLinkPath("/openspec/specs/a/spec.md"), "openspec/specs/a/spec.md");
		assert.equal(resolveLinkPath("./docs/a.md"), "docs/a.md");
		assert.equal(resolveLinkPath("./a.md", "docs/guide.md"), "docs/a.md");
		assert.equal(
			resolveLinkPath("../openspec/specs/engine/spec.md", "docs/architecture.md"),
			"openspec/specs/engine/spec.md",
		);
		assert.equal(resolveLinkPath("../../a.md", "docs/x/y.md"), "a.md");
		assert.equal(resolveLinkPath("other.md", "docs/guide.md"), "docs/other.md");
		assert.equal(resolveLinkPath("/a//b/./c"), "a/b/c");
		assert.equal(resolveLinkPath("  docs/a.md  "), "docs/a.md");
		assert.equal(resolveLinkPath("skills/x/SKILL.md"), "skills/x/SKILL.md");
	});

	it("classifies spec, active change, archived change, doc, raw, anchor and url links", () => {
		assert.deepEqual(classifyLink("openspec/specs/engine/spec.md"), { kind: "spec", cap: "engine" });
		assert.deepEqual(classifyLink("openspec/specs/engine"), { kind: "spec", cap: "engine" });
		assert.deepEqual(classifyLink("openspec/specs/a/b/spec.md"), { kind: "spec", cap: "a/b" });
		assert.deepEqual(classifyLink("openspec/specs/my%20cap/spec.md"), { kind: "spec", cap: "my cap" });
		assert.deepEqual(classifyLink("./openspec/changes/u1-cards/"), {
			kind: "change",
			id: "u1-cards",
			archived: false,
		});
		assert.deepEqual(classifyLink("openspec/changes/archive/2026-11-28-os-0"), {
			kind: "change",
			id: "2026-11-28-os-0",
			archived: true,
		});
		assert.deepEqual(classifyLink("docs/runbook.md#status"), {
			kind: "doc",
			path: "docs/runbook.md",
			anchor: "status",
		});
		assert.deepEqual(classifyLink("docs/runbook.md#"), { kind: "doc", path: "docs/runbook.md", anchor: null });
		assert.deepEqual(classifyLink("#open-work"), { kind: "anchor", name: "open-work" });
		assert.deepEqual(classifyLink("https://example.com/x"), { kind: "url" });
		assert.deepEqual(classifyLink("http://example.com/x"), { kind: "url" });
		assert.deepEqual(classifyLink("mailto:someone@example.com"), { kind: "other" });
		assert.deepEqual(classifyLink("PLAN.md"), { kind: "raw", anchor: null });
		assert.deepEqual(classifyLink("plan.md#milestones"), { kind: "raw", anchor: "milestones" });
		assert.deepEqual(classifyLink(""), { kind: "other" });
	});

	it("names a change's artifact tab and leaves any other file a document", () => {
		assert.deepEqual(classifyLink("openspec/changes/u1-cards/proposal.md"), {
			kind: "change",
			id: "u1-cards",
			archived: false,
			tab: "proposal",
		});
		assert.deepEqual(classifyLink("openspec/changes/u1-cards/design.md"), {
			kind: "change",
			id: "u1-cards",
			archived: false,
			tab: "design",
		});
		assert.deepEqual(classifyLink("openspec/changes/u1-cards/TASKS.MD"), {
			kind: "change",
			id: "u1-cards",
			archived: false,
			tab: "tasks",
		});
		assert.deepEqual(classifyLink("openspec/changes/archive/2026-11-28-os-0/specs/api/spec.md"), {
			kind: "change",
			id: "2026-11-28-os-0",
			archived: true,
			tab: "specs",
		});
		assert.deepEqual(classifyLink("openspec/changes/u1-cards/specs/auth/spec.md"), {
			kind: "change",
			id: "u1-cards",
			archived: false,
			tab: "specs",
		});
		assert.deepEqual(classifyLink("openspec/changes/u1-cards/specs/a/b/spec.md"), {
			kind: "change",
			id: "u1-cards",
			archived: false,
			tab: "specs",
		});
		assert.deepEqual(classifyLink("openspec/changes/u1-cards/notes.md"), {
			kind: "doc",
			path: "openspec/changes/u1-cards/notes.md",
			anchor: null,
		});
		assert.deepEqual(classifyLink("openspec/changes/archive/2026-11-28-os-0/notes.md"), {
			kind: "doc",
			path: "openspec/changes/archive/2026-11-28-os-0/notes.md",
			anchor: null,
		});
	});

	it("resolves links against the document they were rendered from", () => {
		assert.deepEqual(classifyLink("../openspec/specs/engine/spec.md", "docs/architecture.md"), {
			kind: "spec",
			cap: "engine",
		});
		assert.deepEqual(classifyLink("../../specs/billing/spec.md", "openspec/changes/u1-cards/proposal.md"), {
			kind: "spec",
			cap: "billing",
		});
		assert.deepEqual(classifyLink("../../specs/a/b/spec.md", "openspec/changes/u1-cards/proposal.md"), {
			kind: "spec",
			cap: "a/b",
		});
		assert.deepEqual(classifyLink("tasks.md", "openspec/changes/u1-cards/proposal.md"), {
			kind: "change",
			id: "u1-cards",
			archived: false,
			tab: "tasks",
		});
		assert.deepEqual(classifyLink("notes.md", "openspec/changes/u1-cards/proposal.md"), {
			kind: "doc",
			path: "openspec/changes/u1-cards/notes.md",
			anchor: null,
		});
		assert.deepEqual(classifyLink("other.md#part", "docs/guide.md"), {
			kind: "doc",
			path: "docs/other.md",
			anchor: "part",
		});
		assert.deepEqual(classifyLink("#part", "openspec/specs/engine/spec.md"), { kind: "anchor", name: "part" });
	});
});

describe("parseSpec", () => {
	it("splits purpose, owns and requirements", () => {
		const spec = parseSpec(`# engine Specification

## Purpose

The engine capability runs a strategy spec as data.
Owns: \`engine/\`, \`tools/runner.py\`

## Requirements

### Requirement: One JSON request in, one JSON result out

The launcher passes one request.
**Code:** \`engine/run.py\`

#### Details stay in the requirement

The body keeps nested headings.

### Requirement: Every lane declares its provider

A lane names its provider in its pins file.

## Notes

Not a requirement.
`);
		assert.equal(spec.purpose, "The engine capability runs a strategy spec as data.");
		assert.equal(spec.owns, "`engine/`, `tools/runner.py`");
		assert.deepEqual(
			spec.requirements.map((r) => r.title),
			["One JSON request in, one JSON result out", "Every lane declares its provider"],
		);
		assert.equal(
			spec.requirements[0]!.body,
			"The launcher passes one request.\n**Code:** `engine/run.py`\n\n" +
				"#### Details stay in the requirement\n\nThe body keeps nested headings.",
		);
		assert.equal(spec.requirements[1]!.body, "A lane names its provider in its pins file.");
	});

	it("stops an Owns paragraph at its end", () => {
		const spec = parseSpec(`# Spec

## Purpose

The capability runs one thing.
Owns: \`engine/\`

A later paragraph stays in the purpose.

## Requirements

### Requirement: One

Works.
`);
		assert.equal(spec.owns, "`engine/`");
		assert.equal(spec.purpose, "The capability runs one thing.\n\nA later paragraph stays in the purpose.");
	});

	it("finds Owns outside Purpose when the section has none", () => {
		const spec = parseSpec(`# tool Specification

Owns: \`tool/\`

## Purpose

A tool with its ownership line elsewhere.

## Requirements

### Requirement: Works

It works.
`);
		assert.equal(spec.purpose, "A tool with its ownership line elsewhere.");
		assert.equal(spec.owns, "`tool/`");
		assert.deepEqual(spec.requirements, [{ title: "Works", body: "It works." }]);
	});

	it("handles an empty document", () => {
		assert.deepEqual(parseSpec(""), { purpose: "", owns: "", requirements: [] });
		assert.deepEqual(parseSpec("## Purpose\n\nOnly purpose.\n"), {
			purpose: "Only purpose.",
			owns: "",
			requirements: [],
		});
	});
});

describe("plan-check", () => {
	const CLEAN = `## Milestones
- **P1 — One.** First.\n
**P1 tasks**
- **P1-A1** Task one.
- **P1-A2** Task two. Depends on: P1-A1.
- **P1-A3** Task three.
`;
	const BAD = `## Milestones
- **P1 — One.**
- **P2 - Two.**

**P1 tasks**
- **P1-A1** Task one. Depends on: P1-A2.
- **P1-A2** Task two. Depends on: P1-A1 and P9-Z9.
`;

	function tempPlan(content: string): { dir: string; path: string } {
		const dir = mkdtempSync(join(tmpdir(), "plan-check-test-"));
		const path = join(dir, "PLAN.md");
		writeFileSync(path, content);
		return { dir, path };
	}

	function cli(argv: readonly string[]): { code: number; out: string; err: string } {
		let out = "";
		let err = "";
		const code = runCli(argv, {
			out: (text) => {
				out += text;
			},
			err: (text) => {
				err += text;
			},
		});
		return { code, out, err };
	}

	it("exits 0 on a clean plan and prints milestones, tasks and dependencies", () => {
		const { dir, path } = tempPlan(CLEAN);
		try {
			const result = cli([path]);
			assert.equal(result.code, 0);
			assert.equal(result.err, "");
			assert.equal(result.out, "1 milestone, 3 tasks, 1 dependency\n");
			assert.equal(summaryLine(parsePlan(CLEAN)), "1 milestone, 3 tasks, 1 dependency");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("exits 1 on problems and prints each line and reason", () => {
		const { dir, path } = tempPlan(BAD);
		try {
			const result = cli([path]);
			assert.equal(result.code, 1);
			assert.equal(result.err, "");
			const lines = result.out.trimEnd().split("\n");
			assert.match(
				lines[0] ?? "",
				new RegExp(`^${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:3: milestone line needs an em dash`),
			);
			assert.match(lines[1] ?? "", /:6: dependency cycle: P1-A1 → P1-A2 → P1-A1$/);
			assert.match(lines[2] ?? "", /:7: task P1-A2: Depends on names unknown task P9-Z9$/);
			assert.equal(lines[3], "1 milestone, 2 tasks, 2 dependencies");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("exits 1 and warns on a Status state that is a long paragraph", () => {
		const text = `## Milestones
- **P1 — One.**

## Status

| Milestone | State |
|---|---|
| P1 | Closed for docks (archived; old ships) and lamps (waiting) |
`;
		const { dir, path } = tempPlan(text);
		try {
			const result = cli([path]);
			assert.equal(result.code, 1);
			assert.equal(result.err, "");
			assert.equal(
				result.out,
				`${path}:${lineOf(text, "| P1 |")}: Status state should start with Done, Open or Not started
1 milestone, 0 tasks, 0 dependencies
`,
			);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("exits 2 for usage and unreadable files", () => {
		const missing = cli([]);
		assert.equal(missing.code, 2);
		assert.ok(missing.err.includes(USAGE));
		const two = cli(["one.md", "two.md"]);
		assert.equal(two.code, 2);
		assert.ok(two.err.includes(USAGE));
		const option = cli(["--nope", "PLAN.md"]);
		assert.equal(option.code, 2);
		assert.match(option.err, /unknown option --nope/);
		const cannot = cli([join(tmpdir(), "plan-check-no-such-file-912345.md")]);
		assert.equal(cannot.code, 2);
		assert.match(cannot.err, /plan-check: cannot read/);
		const help = cli(["--help"]);
		assert.equal(help.code, 0);
		assert.ok(help.out.includes(USAGE));
	});

	it("reads a deeply nested plan instead of failing", () => {
		const { dir, path } = tempPlan(`## Milestones\n- **P1 — One.**\n\n${">".repeat(3000)}\n`);
		try {
			const result = cli([path]);
			assert.equal(result.code, 0);
			assert.equal(result.err, "");
			assert.equal(result.out, "1 milestone, 0 tasks, 0 dependencies\n");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("turns a lexer stack error into a readable error", () => {
		assert.equal(
			planErrorText(new RangeError("Maximum call stack size exceeded")),
			"PLAN.md is nested too deeply to read",
		);
		assert.equal(planErrorText(new Error("boom")), "PLAN.md could not be read: boom");
	});
	it("prints the same data as JSON for before and after comparison", () => {
		const { dir, path } = tempPlan(BAD);
		try {
			const result = cli(["--json", path]);
			assert.equal(result.code, 1);
			const json = JSON.parse(result.out) as ReturnType<typeof planCheckJson>;
			assert.deepEqual(
				json.milestones.map((milestone) => [milestone.id, milestone.title, milestone.tasks]),
				[["P1", "One", ["P1-A1", "P1-A2"]]],
			);
			assert.deepEqual(
				json.tasks.map((task) => [task.id, task.milestone, task.dependsOn]),
				[
					["P1-A1", "P1", ["P1-A2"]],
					["P1-A2", "P1", ["P1-A1", "P9-Z9"]],
				],
			);
			assert.deepEqual(
				json.dependencies.waits.map((edge) => [edge.from, edge.to, edge.evidence]),
				[
					["P1-A1", "P1-A2", "Depends on: P1-A2"],
					["P1-A2", "P1-A1", "Depends on: P1-A1"],
				],
			);
			assert.equal(json.warnings.length, 3);
			assert.ok(json.tasks.every((task) => typeof task.line === "number"));
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("runs with plain Node from copied files alone", () => {
		const dir = mkdtempSync(join(tmpdir(), "plan-check-copy-"));
		const plan = join(dir, "PLAN.md");
		writeFileSync(plan, CLEAN);
		const plugin = fileURLToPath(new URL("../", import.meta.url));
		try {
			mkdirSync(join(dir, "plan"));
			for (const name of [
				"index.ts",
				"types.ts",
				"ids.ts",
				"grammar.ts",
				"links.ts",
				"dependencies.ts",
				"open-work.ts",
				"task-states.ts",
				"parse.ts",
			]) {
				copyFileSync(join(plugin, "plan", name), join(dir, "plan", name));
			}
			for (const name of ["plan-check.ts", "plan-check", "marked.esm.js"]) {
				copyFileSync(join(plugin, name), join(dir, name));
			}
			const result = spawnSync(process.execPath, [join(dir, "plan-check"), plan], {
				cwd: dir,
				encoding: "utf8",
			});
			assert.equal(result.status, 0, result.stderr);
			assert.equal(result.stdout, "1 milestone, 3 tasks, 1 dependency\n");
			const json = spawnSync(process.execPath, [join(dir, "plan-check"), "--json", plan], {
				cwd: dir,
				encoding: "utf8",
			});
			assert.equal(json.status, 0, json.stderr);
			assert.equal((JSON.parse(json.stdout) as ReturnType<typeof planCheckJson>).tasks.length, 3);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

it("vendors the same marked version Pi Roam ships, with its MIT license", () => {
	const vendor = readFileSync(new URL("../marked.esm.js", import.meta.url), "utf8");
	const license = readFileSync(new URL("../marked.LICENSE", import.meta.url), "utf8");
	const pi = JSON.parse(
		readFileSync(new URL("../../../node_modules/@earendil-works/pi-roam/package.json", import.meta.url), "utf8"),
	) as {
		readonly dependencies?: Readonly<Record<string, string>>;
	};
	const version = /^\/\*\*\n \* marked v([^ ]+) - a markdown parser/.exec(vendor)?.[1];
	assert.equal(version, pi.dependencies?.marked);
	assert.match(license, /MIT license/i);
});

// A smoke check that the exported Plan type is usable from a typed caller.
it("types a parsed plan as Plan", () => {
	const plan: Plan = parsePlan(PLAN);
	assert.equal(plan.milestones.length, 3);
});

it("ships a self-contained plan-md skill with the public spec URL", () => {
	const skill = readFileSync(new URL("../skills/plan-md/SKILL.md", import.meta.url), "utf8");
	assert.match(skill, /^---\nname: plan-md\ndescription: .+\n---\n/);
	assert.match(
		skill,
		/https:\/\/github\.com\/jluzny\/pi-roam-plugins\/blob\/main\/plan-openspec\/plugin\/PLAN-SPEC\.md/,
	);
	assert.match(skill, /plan-check PLAN\.md/);
	assert.match(skill, /Never rename or reuse a task ID/);
	assert.match(skill, /Do not add a status field/);
});

it("reads the example in PLAN-SPEC.md as the doc says", () => {
	const doc = readFileSync(new URL("../PLAN-SPEC.md", import.meta.url), "utf8");
	const block = /```markdown\n([\s\S]*?)```/.exec(doc)?.[1];
	assert.ok(block !== undefined, "PLAN-SPEC.md has a markdown example");
	const plan = parsePlan(block);
	// Milestones and their tasks, the continuation kept.
	assert.deepEqual(
		plan.milestones.map((milestone) => ({
			id: milestone.id,
			title: milestone.title,
			purpose: milestone.purpose,
			tasks: milestone.tasks.map((task) => [task.id, task.text]),
		})),
		[
			{
				id: "P1",
				title: "Sign in",
				purpose: "A person can sign in.",
				tasks: [
					["P1-A1", "Store accounts. [accounts](openspec/specs/accounts/spec.md)"],
					["P1-A2", "Sign-in page. Checked on a phone and on a desktop."],
				],
			},
			{
				id: "P2",
				title: "Teams",
				purpose: "People work together.",
				tasks: [["P2-A1", "Invite a person; needs P1-A2."]],
			},
		],
	);
	assert.deepEqual(
		plan.milestones[0]?.tasks[0]?.links.map((link) => [link.text, link.href]),
		[["accounts", "openspec/specs/accounts/spec.md"]],
	);
	// States: the pill's word and the milestone's own text.
	assert.deepEqual(plan.states, { P1: "Open", P2: "Not started" });
	assert.deepEqual(plan.statusText, { P1: "Open: sign-in page left", P2: "Not started" });
	// The waits the task text states, and nothing else.
	const edges = planEdges(plan);
	assert.deepEqual(
		edges.waits.map((edge) => [edge.from, edge.to, edge.evidence]),
		[
			["P1-A2", "P1-A1", "Depends on: P1-A1"],
			["P2-A1", "P1-A2", "needs P1-A2"],
		],
	);
	assert.deepEqual(edges.replaces, []);
	assert.deepEqual(edges.shipsWith, []);
	assert.deepEqual(plan.warnings, []);
	// Open work rows, and the Open-work folders row's pair.
	assert.deepEqual(
		plan.openWork.map((row) => ({
			who: row.who,
			text: row.text,
			ids: row.ids,
			folders: row.folders.map((folder) => ({ ids: folder.ids, name: folder.name })),
		})),
		[
			{ who: "Developer", text: "P1-A2 sign-in page", ids: ["P1-A2"], folders: [] },
			{
				who: "Open-work folders",
				text: "P1-A2 [p1-a2](openspec/changes/p1-a2/)",
				ids: ["P1-A2"],
				folders: [{ ids: ["P1-A2"], name: "p1-a2" }],
			},
		],
	);
	// No loss: all three tasks, both rows, every section.
	assert.equal(plan.milestones.flatMap((milestone) => milestone.tasks).length, 3);
	// The doc carries lines for AGENTS.md pointing to the skill and plan-check.
	assert.match(doc, /Before editing PLAN\.md, read the plan-md skill/);
	assert.match(doc, /After editing PLAN\.md, run `plan-check PLAN\.md`/);
	assert.equal(plan.openWork.length, 2);
	assert.deepEqual(plan.sections, ["Milestones", "Status", "Open work"]);
	// That folder is what the open milestone's bar counts.
	const progress = planProgress(plan, { "p1-a2": { done: 0, total: 2 } }, () => null);
	const p1 = progress.milestones.P1;
	assert.deepEqual(
		p1 === undefined ? undefined : { mode: p1.mode, done: p1.done, total: p1.total, changes: p1.changes },
		{ mode: "open-work", done: 0, total: 2, changes: ["p1-a2"] },
	);
});
