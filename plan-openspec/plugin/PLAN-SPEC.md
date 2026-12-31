# The `PLAN.md` format the Plan view reads

`PLAN.md` is **not a standard**: OpenSpec defines no roadmap file, and neither do the other spec tools. This is the
convention this plugin reads, so a project can keep a roadmap the pane understands. It is `PLAN.md` in the folder that
holds `openspec/`, in the main checkout (usually the repository's top folder); a worktree's own `PLAN.md` is ignored.
Without it there is no Plan tab; everything else works.

## Example

```markdown
# Plan

## Milestones

- **P1 — Sign in.** A person can sign in.
- **P2 — Teams.** People work together.

**P1 tasks**

- **P1-A1** Store accounts. [accounts](openspec/specs/accounts/spec.md)
- **P1-A2** Sign-in page. Depends on: P1-A1. Checked on a phone
  and on a desktop.

**P2 tasks**

- **P2-A1** Invite a person; needs P1-A2.

## Status

| Milestone | State |
|---|---|
| P1 | Open: sign-in page left |
| P2 | Not started |

## Open work

| Next step by | Work |
|---|---|
| Developer | P1-A2 sign-in page |
| Open-work folders | P1-A2 [p1-a2](openspec/changes/p1-a2/) |
```

## Rules

A `##` heading that reads exactly `Milestones`, `Status` or `Open work` opens that section. All three are optional. If
no milestone bullet parses, the Plan tab shows the whole file as plain Markdown; once milestones parse, other sections
are not shown in the overview.

**Milestones** (in `## Milestones`)

- One bullet each, starting at the first column: `- **<ID> — <Title>.** <purpose>`. Use an em dash (`—`) with one
  space on each side, and put the period inside the bold.
- `<ID>` is capital letters and digits, starting with a letter: `P1`, `OSRS`.

**Tasks** (also in `## Milestones`)

- A line `**<milestone ID> tasks**` (or `slices`) starts a block. It must name a declared milestone, or the bullets
  below are skipped. The block runs to the next such line or `##` heading.
- One bullet each, starting at the first column: `- **<task ID>** <text>`. The ID starts with a letter or digit and
  holds only letters, digits, `.` and `-`.
- Indented lines continue the task above. A blank line, or an unindented line that is not a task, ends it.

**Status**

- A table with its `|---|` rule: milestone ID, then state. The header row's labels do not matter.
- A state starts with `Done`, `Open` or `Not started`, which shows as that word in the milestone's pill. A single short
  word (at most 12 letters, digits or dashes, such as `Blocked`) also shows as a pill. Any other text is not a pill:
  it stays on the milestone's page and warns that the state should start with `Done`, `Open` or `Not started`. Only
  `Done` gives a full bar; every other milestone's bar counts its change folders.

**Open work**

- A table with its `|---|` rule: who takes the next step, then what. Rows with an empty first cell are ignored.
- Recognized task IDs (see below) that name a task are shown as links under the row.
- The row named `Open-work folders` (any letter case) pairs tasks with change folders: in each `;`-separated part,
  the IDs and a link `[name](openspec/changes/<folder>/)`. For a milestone that is not `Done`, the bar counts its
  folders from this row; with none there, it counts every change folder its own links, its tasks' links and its task
  IDs name. The overall bar counts only this row's folders for milestones that are not `Done`.

## Names

- **Change folder:** the task ID in lower case (`P1-A2` → `openspec/changes/p1-a2/`), optionally with more after a
  dash (`p1-a2-sign-in`). An exact name wins, then the shortest; an open change wins over an archived one. A milestone
  ID without a dash matches only an exact name.
- **Worktree, branch, agent or session:** name it after the change or the task, such as `p1-a2` or `p1-a2-developer`,
  to show who is working on it. A task counts even before its change folder exists. See "How agents are matched to
  changes and plan tasks" in the [README](README.md).

## Task IDs in dependencies and Open work

Any task ID shape works the same in a task bullet, a dependency phrase and Open work: a word of letters, digits, `.`
and `-` starting with a letter or digit, such as `P4-QR20`, `P4-ZQ9`, `P6-C4d`, `OS-1`, `T-4b`, `RS-12`,
`P7-KX-1..5` or a bare milestone `P4`. In running text an ID starts with a capital letter or digit; a lower-case word is
prose, not an ID.

- **Dependencies** are read from these phrases in a task's text: `after <ID>`, `need <ID>`, `needs <ID>`,
  `replaced by <ID>`, `install with <ID>`, `installs with <ID>`, and from the explicit `Depends on:` field (see
  below). Both IDs must be tasks in the plan; a phrase naming an unknown ID or lower-case prose is ignored without a
  warning.
- An Open work row that mentions `blocked`, `need` or `wait` (or whose first cell starts with `Blocked`) also adds
  waits: `P1-A2 (P1-A1 …)` means `P1-A2` waits for `P1-A1`.
- **Ranges** in Open work, `P1-A1..A3`, `P4-QR5..QR8`, `KZ-5..KZ-8`, expand to each task: the right side names the
  same letters as the left side (`P1-A1..A3` gives `P1-A1`, `P1-A2`, `P1-A3`). A right side with digits only is part of
  a literal ID such as `P7-KX-1..5`.

## Lines for your AGENTS.md

Add these lines to a project's `AGENTS.md` so plan edits follow the skill and are checked:

```text
Before editing PLAN.md, read the plan-md skill (if it is not installed: https://github.com/jluzny/pi-roam-plugins/blob/main/plan-openspec/plugin/skills/plan-md/SKILL.md).
After editing PLAN.md, run `plan-check PLAN.md` and fix what it reports.
```

## Task state

Each task gets a computed state, shown on its row and its page:

- **open**: it has an active change folder and no worktree of its own, or it has no folder and an `## Open work` row
  names it.
- **in development**: a worktree is for its change folder, or is named for the task when it has no folder.
- **done**: its change folder is archived and every box in it is ticked.
- **archived, N boxes unticked**: its change folder is archived with boxes left unticked; it is not called done.
- **archived, no task list**: its change folder is archived but has no tasks (`tasks.md` missing or no boxes), so no
  ticked list confirms it; it is not called done.
- **no folder**: no change folder matches it, no Open work row names it and no worktree is for it. It is never shown as
  open or as blocking by itself.

The change folder is matched by the task ID (see **Names** below), with the longest matching task id winning when one
id is a prefix of another (`P1-A1-b` over `P1-A1`). The `Open-work folders` row adds only the folders named differently
(for example `runtime-platform` for `P4-R5`): ids before a change link in one `;` segment pair with that folder, and
an explicit open folder there wins over an archived folder the id matches. The hand-written `## Status` stays the milestone's own
state and drives its bar; `## Open work` keeps its badges, and the waits the dependency phrases and `Depends on:` state
stay as written. A task whose state is done or no folder does not become open because of its milestone's Status.

## Explicit dependencies

Write `Depends on:` in the task line before its spec link, or on an indented continuation line:

```markdown
- **P1-A2** Sign-in page. Depends on: P1-A1, P2-A1. [accounts](openspec/specs/accounts/spec.md)
  Depends on: P2-A2.
```

- The ids are separated by commas, semicolons or `and`; the period ends the field. The rest of the line stays the task's
  text. The field starts at a line start or after a sentence end; prose such as `Read the Depends on: lines` is not a
  field.
- Each id starts with a capital letter or digit and has a digit or dash (so `then test it` after a comma is prose, not
  an id). Ids may be bold (`**P1-A1**`), the label bold (`**Depends on:**`), and ids backticked. Ranges expand as in
  Open work (`P1-A1..A3`). A field may wrap after the colon or before or after a separator onto an indented
  continuation line, and a parenthetical note after an id stays in the field (`P1-A1 (data), P1-A2`).
- A field naming an id that is not a task in the plan is listed as a warning with its line. A task that names itself or
  a cycle (P1-A1 waits for P1-A2 and P1-A2 waits for P1-A1) is listed too; a `Depends on:` that names no readable id
  warns instead of disappearing.
- The old phrases above still work; a phrase naming an unknown id is ignored silently so ordinary prose never warns.
- Warnings show at the top of the Plan view and in `plan-check`.

## Warnings: lines that look like plan content but can't be read

The Plan view lists these at the top, each with its line number and reason, and `plan-check` prints the same list.
Normal prose never warns; only lines that look like plan content do:

- **Milestones:** a bullet with a hyphen instead of `—`, a missing space or period, a lower-case id, an indented bullet,
  or a missing bold.
- **Tasks:** a bullet with an invalid id, an indented bullet, a bullet outside a `**M tasks**` block or outside
  `## Milestones`, a block heading that names no milestone or reads `task` instead of `tasks`, and an indented line with
  no task above it.
- **Misplaced tasks:** a task whose id starts with another declared milestone's id (`P7-QW` in the `P8` block) is
  listed; the line is read, but in the wrong milestone.
- **Tables:** a row with too few cells, a Status row whose first cell isn't a milestone id, a Status state that doesn't
  start with `Done`, `Open` or `Not started` and isn't one short word, and a table with no `|---|` rule under its header.
- **Dependencies:** an unknown id, a field with no readable id, a `Depends on:` label outside a field position that
  still names an id, or a cycle in `Depends on:` (see above).
- **Duplicates:** a task id written twice (the second line's warning names the first line).

A UTF-8 BOM before the file and fenced code blocks do not hide the plan; code inside fences is not read as tasks.
Lines that start with `<` (HTML markup or a comment) are skipped too: they are not task text or a stray indented line, and an
HTML comment that is never closed warns. An open comment right after other HTML warns as well. Put a blank line or prose
between a bullet and a table in `## Status` or `## Open work`: pipe lines right below a bullet are still read as rows, but
may also warn that the table has no `|---|` rule.

## `plan-check` in a terminal

`plan-check PLAN.md` reads the plan with the same parser and warnings as the Plan view. It is read-only and calls no
network. It prints each problem as `PLAN.md:<line>: <reason>`, then one summary line:

```text
11 milestones, 256 tasks, 22 dependencies
```

It exits 0 when clean, 1 when the plan has problems, and 2 on a wrong command line or an unreadable file.
`plan-check --json PLAN.md` prints the same data as JSON (milestones, tasks, dependencies, warnings) for before and after
comparison.

It runs with plain Node 26.15.1 or newer from files side by side, with no installed packages and no build step:
`plan-check`, `plan-check.ts`, `marked.esm.js` and the `plan/` folder (`index.ts`, `types.ts`, `ids.ts`, `grammar.ts`,
`links.ts`, `dependencies.ts`, `open-work.ts`, `task-states.ts`, `parse.ts`) in this plugin's folder. Copy them into one
folder on `PATH` (for example `~/.local/bin`), keeping `plan/` beside `plan-check.ts`, with `plan-check` executable;
keep `marked.LICENSE` beside them (marked 18.3.0, MIT).
