# OpenSpec

Your project's plan and its progress, right beside the chat. Read OpenSpec changes, see how far the tasks are, and ask the agent for the next step without opening a terminal.

<p align="center">
  <img alt="Pi Roam 1.10 or newer" src="https://img.shields.io/badge/Pi%20Roam-1.10%2B-2447D6?style=flat-square">
  <img alt="Node 26.15.1 or newer" src="https://img.shields.io/badge/Node-26.15.1%2B-339933?style=flat-square">
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-5EEAD4?style=flat-square">
  <img alt="Needs the openspec command" src="https://img.shields.io/badge/needs-openspec%201.x-FFB547?style=flat-square">
  <img alt="Read only" src="https://img.shields.io/badge/project%20files-read%20only-8A8F98?style=flat-square">
</p>

<p align="center">
  <a href="#highlights">Highlights</a> ·
  <a href="#install">Install</a> ·
  <a href="#use-it">Use it</a> ·
  <a href="#limits-and-safety">Limits</a> ·
  <a href="../README.md">All plugins</a>
</p>

<p align="center">
  <a href="../docs/media/openspec-view.mp4"><img src="../docs/media/openspec-view.gif" alt="OpenSpec: a change with its tasks and progress beside a chat, pinned above the message box" width="100%"></a>
</p>

<p align="center"><sub>Recorded on a clean demo profile with fictional data and a scripted demo model. <a href="../docs/media/openspec-view.mp4">Watch the short clip</a>.</sub></p>

## Added in this copy

- **Plan**: when the main checkout has a `PLAN.md`, a list of its milestones, open work and dependencies, with links to
  the changes and specs each task names. It expects `## Milestones` bullets (`- **P1 — Title.** purpose`), task blocks
  (`**P1 tasks**`), a `## Status` table and an `## Open work` table; anything else shows as the raw file. The full format, with an
  example, is in [PLAN-FORMAT.md](PLAN-FORMAT.md).
- **Now**: who is working on what. A strip above the Plan lists the agents of the person's sessions needing you first
  (● needs you, ◌ working, each with its task chips and **Open**; idle agents show only in the lists on a task's or change's page). Changes and
  tasks they work on carry a small mark and agent count or name; a task's and a change's page list everyone on it, with
  **Open** to their chat or subagent tab, where the question card waits to be answered. A PLAN.md task whose change
  folder isn't written yet counts as what an agent is on too: the strip's chip shows the task id and opens the task's
  page, the task row carries the mark, and once the change folder exists it is the same mark.
- **Implement in a new session** in a change's More steps menu starts a session in the same project with the written-out
  request in its message box (never sent) and the change pinned. **Implement** on the OpenSpec page does the same.
- Links between files open in the pane, Back returns to where you were, files have a copy button, Ctrl+Alt+O opens the
  pane.
- Detached worktrees (deploys, pinned builds) are left out.
- Implement and Archive requests ask the agent to follow the project's `AGENTS.md`.

## Highlights

<table>
<tr>
<td width="33%" valign="top">
<h3>Beside the chat</h3>
Active and archived changes and the main specs of the folder you are working in, updating as files change.
</td>
<td width="33%" valign="top">
<h3>Pinned progress</h3>
Pin a change above the message box with a task bar and done/total, the same on every device.
</td>
<td width="33%" valign="top">
<h3>Next step in one press</h3>
Implement, Update the plan, Explore, Archive: the request lands in the message box and you press Send.
</td>
</tr>
<tr>
<td width="33%" valign="top">
<h3>Every project at once</h3>
The OpenSpec page lists all projects, the ones needing you first.
</td>
<td width="33%" valign="top">
<h3>Worktrees understood</h3>
Each change shows once, from the copy with the most ticked tasks.
</td>
<td width="33%" valign="top">
<h3>Never writes</h3>
It only reads the project. The agent does all the writing.
</td>
</tr>
</table>

[OpenSpec](https://github.com/Fission-AI/OpenSpec) is a way of planning work in files inside a project: each change has a proposal, specs, a design and a task list, and moves to an archive when done.

<p align="center"><img src="../docs/media/openspec-view.png" alt="A change and its tasks beside a chat" width="100%"></p>

## Install

```sh
npm install -g @fission-ai/openspec
git clone https://github.com/T3-Venture-Labs-Limited/pi-roam-plugins
pi-roam plugin install "$PWD/pi-roam-plugins/openspec-view"
```

Needs Pi Roam 1.10+, Node 26.15.1+, the `openspec` command (1.x) on the machine where the project is, and `git` if you want worktrees read. No keys.

## Use it

| Where | What you get |
| --- | --- |
| **Pane** (the session's **+** menu, or the progress button) | Active, Archived and Specs lists. Open a change for its files, grouped tasks and **Only open tasks**. **Check with OpenSpec** runs its validation. A change's or task's page lists the agents on it (**Agents**). |
| **Now** (top of the Plan) | The agents working on the project: **● needs you** first, then **◌ working** (and idle ones on a change in the Agents lists), each with its task chips and **Open**. **Open** goes to the agent's chat, or its subagent's tab with its question's card. |
| **Marks** | A task row and a change card carry a dot and the agent's name (or **3 agents**) while anyone works on them. |
| **Progress button** (top bar) | The tasks of the worktree's own change (for example `3/8`), or how many changes are open. |
| **Pins** (above the message box) | Name, task bar, `done/total` and file state. Press to open, **×** to unpin. At most 20. |
| **OpenSpec page** (sidebar, or Home) | Every project. Those with a missing planning file, or all tasks ticked but not archived, come first. The Plan there shows the same **Now** strip and marks. |

A change's page has one main button: **Finish the plan** while files are missing, **Archive** once every task is ticked, **Implement** otherwise. It never sends anything, and text you already typed is kept.

| Button (in the pane) | What lands in this chat's message box |
| --- | --- |
| Implement | `/opsx-apply <change>` when the folder has the OpenSpec commands, else the request written out in words |
| Update the plan, Finish the plan | `/opsx-update <change>` when there, else the request written out in words |
| Explore | `/opsx-explore <change>` when there, else the request written out in words |
| Archive | `/opsx-archive <change>` when there, else the request written out in words |
| New change | `/opsx-propose` when there, else the request written out in words |

On the OpenSpec page, a button starts a new session in the project instead; its **Implement** always writes the request
out in words (the command says nothing of `AGENTS.md`) and pins the change. **Implement in a new session** in the pane's
More steps menu does the same. Nothing is ever sent for you.

## Limits and safety

- It never changes a project's files and never sends a message for you.
- It only shows files inside an `openspec` folder, as text up to 1 MiB.
- What you see follows your rights on the machine: with Use, the whole project; with only Read, the session's folders. The OpenSpec page needs Use.
- Task boxes cannot be ticked here.

## Reference

<details>
<summary><b>Which projects are listed</b></summary>
<br>

The page looks for projects in Pi Roam's own projects, the stores registered with OpenSpec (a store is a separate folder that holds a
project's changes), and a list of folders (`~/projects` to start with): each folder itself and the folders right inside it, never the
whole disk. An Admin changes that list with the gear button.

</details>

<details>
<summary><b>Which copy and which state you see</b></summary>
<br>

- A change shows once, from the worktree copy with the most ticked tasks. A session working in a worktree sees that
  worktree's own copy of its own change (the worktree or branch is named like the change, or like its issue number).
- A change archived in any worktree counts as archived.
- File states are what `openspec status` says (written, not written, waiting for an earlier file, left out), except that a
  file with nothing in it shows as **empty**. Archived changes go by which files are there.
- Task counts follow OpenSpec's own rule for task lines.
- Names are made readable: `dev-42-search-filters` shows as DEV-42, “Search filters”.
- A project whose `openspec/config.yaml` names a store shows the store's changes.

</details>

<details>
<summary><b>How agents are matched to changes and plan tasks</b></summary>
<br>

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
  the names above, matched case-folded on whole dash-separated words. With no change folder yet, the Now chip shows the
  task id and opens its page in the Plan, the task row in its milestone carries the mark, and the task's page lists the
  agents. Once a change folder (or one the task id is a prefix of) exists, it is the same mark, never two. A name that is
  a task id's prefix (`harbor-9-brie` for `HARBOR-9-BRIEF`), or a bare milestone (`HARBOR-9`), does not match it.

**Name sessions and subagents `<change>-<role>` or `<task>-<role>`** — for example `harbor-7-developer`,
`harbor-7-reviewer`, `harbor-9-brief-writer` — so a subagent lands on its change or task wherever it works. A session
named after it (`HARBOR-7 Developer`, `HARBOR-9 Brief`) marks it too.

</details>

<details>
<summary><b>Network drives</b></summary>
<br>

On Linux, a folder on a network or FUSE drive is read sparingly, because every look at a file there is slow. Nothing is
watched, `openspec` is not run (so there is no check), and worktrees are not read. The project is read when opened, when the
agent finishes a turn, and on **Refresh**. A network-drive project that uses a store cannot be shown: open a session in the
store's folder.

</details>

<details>
<summary><b>How it works</b></summary>
<br>

```mermaid
flowchart LR
  F["openspec/ folders in the project and its worktrees"] --> R["Read on the server with openspec and git"]
  R --> S["One shared copy, updated when files change"]
  S --> P["Pane, pinned changes, progress button, OpenSpec page"]
  P -->|"a button"| B["Request in the message box; you press Send"]
```

1. The server asks `openspec` which OpenSpec folder the session's folder belongs to, and `git` which worktrees exist.
2. It reads the changes from every worktree and picks one copy of each.
3. It watches the files and reads again shortly after a change, only the parts that changed. Everyone looking at the same
   project shares one read.
4. The page asks for a file's text only when you open it.

Agents get no tools: they use the `openspec` command and the project's files themselves.

### Main files

| File | What it does |
| --- | --- |
| `server.ts` | Starts the server parts. |
| `contract.ts` | The names, data shapes and permissions both sides share. |
| `reader.ts`, `pick.ts`, `tasks.ts` | Read a project, choose the copy that counts, count and group tasks. |
| `follow-project.ts`, `feed.ts` | Watch the files and share one read between everyone looking. |
| `planning.ts`, `projects.ts` | Serve one folder's project, and the list of all projects. |
| `pins.ts`, `pinned.tsx` | Keep and draw pinned changes. |
| `run.ts` | Run `openspec`, `git` and `stat` with a time limit and no shell. |
| `actions.ts` | The text the buttons put in the message box. |
| `start.ts`, `waiting.ts` | Starting a session for a change, and the questions waiting for a person. |
| `working.ts`, `working-here.tsx`, `working-view.tsx` | Which change each agent is on, the page's reading of it, and the Now strip, marks and Agents lists. |
| `web.tsx`, `session.tsx`, `app.tsx` | The page parts: pane, message box area, OpenSpec page. |
| `project-view.tsx`, `change-view.tsx`, `parts.tsx` | The lists and a change's page. |

### Data and outside services

The plugin keeps two things in Pi Roam's database: which changes are pinned to which chat, and the list of folders to look
in. It calls no outside service. It runs `openspec` with telemetry off, and `git` with read commands only.

The one setting is the list of folders on the OpenSpec page (at most 50). There are no keys and no other environment variables. Each program it runs is stopped after 20 seconds, and only people who may write to a chat can pin in it.
Timing overrides in milliseconds (mainly for tests): `PI_OPENSPEC_QUIET_MS`, `PI_OPENSPEC_LATEST_MS`, `PI_OPENSPEC_RETRY_MS`, `PI_OPENSPEC_REWATCH_MS`.

</details>

<details>
<summary><b>Develop and test</b></summary>
<br>

Run `npm install` once at the repository root (shared tools and a copy of Pi Roam), then:

```sh
cd openspec-view
export PATH=$PWD/../node_modules/.bin:$PATH
npm run format
npm run check
npm test
```

The tests run the real `openspec` and `git` on a repository they make, so both must be installed. Page tests run
with `node --import @earendil-works/pi-roam/v1/testing/page --test`; the browser test in `openspec/test/` needs
`PI_ROAM_BROWSER_TESTS=1` and a Chromium, and runs through the repository's `heavy.sh`.

For whoever changes the code:

- Pi Roam has no slot above the message box, so `AboveBox` in `session.tsx` puts its own element before the box. Look there
  first if pins ever show below it.
- What is remembered between reads is dropped by `forget` in `reader.ts`. Whatever you add to it, add to the test “ends up
  with what a fresh read finds”.
- The page keeps the text it shows until the next one is there (`load.ts`, `Part`) and draws each task on its own
  (`blocksOf`), so nothing moves while you read.

</details>

---

[Changelog](CHANGELOG.md) · MIT
