---
name: plan-md
description: Read or edit a project's PLAN.md plan safely - its format, Depends on fields, task ids, plan-check, and computed task states.
---

# Editing a PLAN.md plan

Use this skill when you read or edit a project's `PLAN.md`, or add or update its milestones, tasks, dependencies or Open work.
The full format is at https://github.com/jluzny/pi-roam-plugins/blob/main/plan-openspec/plugin/PLAN-SPEC.md. This is the short working guide.

## Format in brief

- Top-level sections that count: `## Milestones`, `## Status` and `## Open work`. All three are optional. Anything else is prose.
- A milestone is a first-column bullet with an em dash (—) and the period inside the bold:

```markdown
- **P1 — Example phase.** One line of purpose.
```

- Tasks live under a block heading naming a declared milestone (`**P1 tasks**` or `**P1 slices**`), one first-column bullet each:

```markdown
**P1 tasks**
- **P1-A1** One-line task text. [example](openspec/specs/example/spec.md)
- **P1-A2** Follow-up task. Depends on: P1-A1.
```

- A task ID starts with a letter or digit and uses only letters, digits, `.` and `-`. Indented lines continue the task above; a blank line ends it.
- `## Status` is a pipe table with a `|---|---|` rule: milestone ID, then a milestone state starting with `Done`, `Open` or `Not started` (a single short word such as `Blocked` also works as a pill).
- `## Open work` is a pipe table with a rule: who moves next, then what. The `Open-work folders` row maps task IDs before a change link to a differently named folder, for example `P1-A2 [example-name](openspec/changes/example-name/)`.
- Do not add a status field, status column or progress note to a task; the pane computes task states (below).

## Dependencies and IDs

- `Depends on: P1-A1, P1-A2.` goes in the task line before its spec link, or on an indented continuation line. IDs are separated by commas, semicolons or `and`; the period ends the field. Ranges such as `P1-A1..A3` expand.
- The older phrases still work: `after P1-A1`, `needs P1-A1`, `replaced by P1-A2`, `installs with P1-A2`. A phrase naming an unknown ID is ignored.
- **Never rename or reuse a task ID.** A follow-up or split gets a new ID; other plans, branches, folders and notes refer to the existing one.

## After every edit: plan-check

Run `plan-check PLAN.md` after every edit. It reads like the plan pane, is read-only and calls no network.

- It prints each problem as `PLAN.md:<line>: <reason>` and a summary line; exit 0 means clean, 1 means problems, 2 means wrong usage or an unreadable file.
- Fix every reported line: correct the malformed milestone/task/table row, move a misplaced task into its own milestone block, correct an unknown dependency ID, break a dependency cycle, or remove a duplicate task ID.
- Never silence a warning by renaming or deleting an existing task ID. Re-run `plan-check PLAN.md` until it exits 0.
- `plan-check --json PLAN.md` prints the same data as JSON for before/after comparison. If the command is not installed, ask for it rather than skipping the check.

## Task states are computed, not written

The pane computes each task's state from its change folder and worktrees: **open**, **in development** (a worktree is for it), **done** (archived with every box ticked), **archived, N boxes unticked**, **archived, no task list**, or **no folder** (not open or blocking by itself unless an Open work row names it). Folders match by task ID, with the Open-work folders row only for differently named folders. Keep `## Status` milestone-level only; do not hand-maintain a second task status.
