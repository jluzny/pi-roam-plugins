# Working on the Plan & OpenSpec plugin

The files, how to test, and what to know before changing the code.

## Main files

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
| `working.ts`, `working-here.tsx`, `working-view.tsx` | Which change each agent is on, the page's reading of it, and the Agents strip, marks and lists. |
| `web.tsx`, `session.tsx`, `app.tsx` | The page parts: pane, message box area, Plan & OpenSpec page. |
| `project-view.tsx`, `change-view.tsx`, `parts.tsx` | The lists and a change's page. |
| `plan/`, `plan-check.ts`, `plan-check` | PLAN.md parsing with marked's block tokens, states and warnings, split by responsibility (`ids`, `grammar`, `links`, `dependencies`, `open-work`, `task-states`, `parse`); the `plan-check` command and its launcher. |
| `marked.esm.js`, `marked.LICENSE`, `marked.esm.d.ts` | marked 18.3.0 (MIT), copied for plain-Node `plan-check`; the page and server get marked from Pi Roam. |
| `PLAN-SPEC.md`, `skills/plan-md/SKILL.md` | The full PLAN.md format and the short skill agents follow for it. |

## Tests

From the repository's root: `./scripts/test.sh plan-openspec/plugin/test/<file>`, and `npm run test:browser` for the page.

The tests run the real `openspec` and `git` on a repository they make, so both must be installed. Page tests run
with `node --import @earendil-works/pi-roam/v1/testing/page --test`; the browser test in `plan-openspec/test/` needs
`PI_ROAM_BROWSER_TESTS=1` and a Chromium, and runs through the repository's `heavy.sh`.

For whoever changes the code:

- Pi Roam has no slot above the message box, so `AboveBox` in `session.tsx` puts its own element before the box. Look there
  first if pins ever show below it.
- What is remembered between reads is dropped by `forget` in `reader.ts`. Whatever you add to it, add to the test “ends up
  with what a fresh read finds”.
- The page keeps the text it shows until the next one is there (`load.ts`, `Part`) and draws each task on its own
  (`blocksOf`), so nothing moves while you read.
- Agent lists go through `sortedWorkers` and `bySessions` (`working-context.ts`): a session sits where its most
  pressing agent sorts it, its main agent first (even while idle, or as an outside-project heading row marked `inProject: false`), then its
  subagents in state and name order. The strip leaves idle subagents out and does not count or
  activate a session from an outside heading; a task's or change's page orders sessions by their agents on that change
  and lists everyone on it, plus each session's main agent above its subagents. `needs you` and `failed` words are
  shown, `working` and `idle` are screen-reader-only, as in the Tasks pane.
