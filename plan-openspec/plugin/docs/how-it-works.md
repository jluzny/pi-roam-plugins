# How Plan & OpenSpec works inside

Which projects, copies and agents the plugin shows, how it reads them, and what it keeps. For agents and for people who
want to know why the page shows what it shows.

## Which projects are listed

The page looks for projects in Pi Roam's own projects, the stores registered with OpenSpec (a store is a separate folder that holds a
project's changes), and a list of folders (`~/projects` to start with): each folder itself and the folders right inside it, never the
whole disk. An Admin changes that list with the gear button.

## Which copy and which state you see

- A change shows once, from the worktree copy with the most ticked tasks. A session working in a worktree sees that
  worktree's own copy of its own change (the worktree or branch is named like the change, or like its issue number).
- A change archived in any worktree counts as archived.
- File states are what `openspec status` says (written, not written, waiting for an earlier file, left out), except that a
  file with nothing in it shows as **empty**. Archived changes go by which files are there.
- Task counts follow OpenSpec's own rule for task lines.
- Names are made readable: `dev-42-search-filters` shows as DEV-42, “Search filters”.
- A project whose `openspec/config.yaml` names a store shows the store's changes.

## The Plan: what PLAN.md must look like

When the main checkout has a `PLAN.md`, the Plan lists its milestones, open work and dependencies, with links to the
changes and specs each task names. It expects `## Milestones` bullets (`- **P1 — Title.** purpose`), task blocks
(`**P1 tasks**`), a `## Status` table and an `## Open work` table. Anything else shows as the raw file. Lines that look
like plan content but can't be read, and bad dependencies, are listed at the top of the Plan with line and reason. The
full format, with an example, is in [PLAN-SPEC.md](../PLAN-SPEC.md); agents can follow the short
[plan-md skill](../skills/plan-md/SKILL.md). Each task also carries a computed state from its change folder and
worktrees: open, in development, done, archived with N boxes unticked, archived with no task list, or no folder.

## How agents are matched to changes and plan tasks

An agent is put on a change by where it works or by its name:

- A subagent's own name is looked at first, then the worktree or checkout its folder is in (a worktree is the change its
  branch or folder names), then its session's name.
- A main agent is put on the change its folder's worktree is for; otherwise its session's name decides.
- A name matches a change only in full, between dashes or the ends of the name, ignoring case and other separators, so
  `dock-2-gate` is matched by `dock_2_gate`, `DOCK-2 Gate: fix` and `harbor-1-dock-2-gate`, never by `dock-2` or
  `dock-2-gates`. A name needs a digit or a dash, so `docs-writer` matches nothing.
- A name may name more than one change: unrelated hits all show (a name mentioning `dock-4` and `dock-42` marks both).
  Only where one hit lies inside another on whole dash-separated words do they compete: the change the checkout is for
  wins, else the longer name.
- PLAN.md task ids count as things an agent can be on by the same rules, with a worktree's folder or branch as well as
  the names above, matched case-folded on whole dash-separated words. With no change folder yet, the task chip in the
  Agents strip shows the task id and opens its page in the Plan, the task row in its milestone carries the mark, and
  the task's page lists the agents. Once a change folder (or one the task id is a prefix of) exists, it is the same mark, never two. A name that is
  a task id's prefix (`harbor-9-brie` for `HARBOR-9-BRIEF`), or a bare milestone (`HARBOR-9`), does not match it.

The Agents strip on the Plan lists the sessions with something to report: each session's main agent (even while idle)
above its working, failed or asking subagents, with its task chips. The Agents list on a task's or change's page lists
everyone on it, idle included, again by session with the main agent above its subagents. A session's main agent shows
with its session even when it is idle or outside the project (on another machine, in no folder, or outside the
checkouts): its heading row then names no change and does not count toward the strip's totals or activate its session.
A row carries a dot or comet mark, the agent's name, and the state word after it: `needs you` and `failed` are shown; `working` and `idle` are read
only by screen readers. Subagent rows are indented and quieter, and the session's name is not repeated. Open goes to
the agent's chat or its subagent tab.

**Name sessions and subagents `<change>-<role>` or `<task>-<role>`** — for example `harbor-7-developer`,
`harbor-7-reviewer`, `harbor-9-brief-writer` — so a subagent lands on its change or task wherever it works. A session
named after it (`HARBOR-7 Developer`, `HARBOR-9 Brief`) marks it too.

## What each button writes

| Button (in the pane) | What lands in this chat's message box |
| --- | --- |
| Implement | `/opsx-apply <change>` when the folder has the OpenSpec commands, else the request written out in words |
| Update the plan, Finish the plan | `/opsx-update <change>` when there, else the request written out in words |
| Explore | `/opsx-explore <change>` when there, else the request written out in words |
| Archive | `/opsx-archive <change>` when there, else the request written out in words |
| New change | `/opsx-propose` when there, else the request written out in words |

On the Plan & OpenSpec page, a button starts a new session in the project instead; its **Implement** always writes the request
out in words (the command says nothing of `AGENTS.md`) and pins the change. **Implement in a new session** in the pane's
More steps menu does the same. Nothing is ever sent for you.

## Network drives

On Linux, a folder on a network or FUSE drive is read sparingly, because every look at a file there is slow. Nothing is
watched, `openspec` is not run (so there is no check), and worktrees are not read. The project is read when opened, when the
agent finishes a turn, and on **Refresh**. A network-drive project that uses a store cannot be shown: open a session in the
store's folder.

## How it reads a project

```mermaid
flowchart LR
  F["openspec/ folders in the project and its worktrees"] --> R["Read on the server with openspec and git"]
  R --> S["One shared copy, updated when files change"]
  S --> P["Pane, pinned changes, progress button, Plan & OpenSpec page"]
  P -->|"a button"| B["Request in the message box; you press Send"]
```

1. The server asks `openspec` which OpenSpec folder the session's folder belongs to, and `git` which worktrees exist.
2. It reads the changes from every worktree and picks one copy of each.
3. It watches the files and reads again shortly after a change, only the parts that changed. Everyone looking at the same
   project shares one read.
4. The page asks for a file's text only when you open it.

Agents get no tools: they use the `openspec` command and the project's files themselves.

## Data, limits and outside services

The plugin keeps two things in Pi Roam's database: which changes are pinned to which chat, and the list of folders to look
in. It calls no outside service. It runs `openspec` with telemetry off, and `git` with read commands only.

The one setting is the list of folders on the Plan & OpenSpec page (at most 50). There are no keys and no other environment variables. Each program it runs is stopped after 20 seconds, and only people who may write to a chat can pin in it.
Timing overrides in milliseconds (mainly for tests): `PI_OPENSPEC_QUIET_MS`, `PI_OPENSPEC_LATEST_MS`, `PI_OPENSPEC_RETRY_MS`, `PI_OPENSPEC_REWATCH_MS`.
