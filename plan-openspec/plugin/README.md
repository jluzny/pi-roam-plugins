# Plan & OpenSpec

See a project's plan and its progress beside the chat, and ask the agent for the next step with one press.

![The change "P2 b1 ship" beside its chat: 1 of 3 tasks done](docs/screenshot.png)

[OpenSpec](https://github.com/Fission-AI/OpenSpec) plans work in files inside your project. Each change has a proposal,
specs, a design and a task list, and moves to an archive when it is done. This plugin shows those files; the agent does
the writing.

## What you get

- **Beside the chat:** the project's open and archived changes and its specs, up to date as files change.
- **Pinned progress:** a change above the message box, with its tasks done and left.
- **The plan:** a project's `PLAN.md` beside its changes, with milestones, open work and dependencies, in the format of
  [PLAN-SPEC.md](PLAN-SPEC.md). Each task shows its own state: open, in development, done, archived with boxes
  unticked, no task list, or no folder. Lines that look like plan content but can't be read, unknown dependency ids and
  cycles show at the top of the Plan with their line and reason. [PLAN-SPEC.md](PLAN-SPEC.md) ends with lines to paste
  into your `AGENTS.md`, pointing agents to the [plan-md skill](skills/plan-md/SKILL.md) and `plan-check`.
- **The next step in one press:** Implement, Update the plan, Explore or Archive puts the request in the message box.
  You press Send.
- **Who is working on what:** the agents on each change or plan task by session, each session's main agent above its
  subagents, those that need you first.
- **All projects on one page:** those that need something from you come first.

## Install

It comes with [these plugins](https://github.com/jluzny/pi-roam-plugins#install). It also needs the `openspec` command
on the machine where the project is:

```sh
npm install -g @fission-ai/openspec
```

## Use it

1. In a session, press **+** and choose **Plan & OpenSpec**, or press Ctrl+Alt+O.
2. Open a change to read it and see its tasks.
3. Press its main button. That is **Finish the plan** while files are missing, **Implement** while tasks are open, and
   **Archive** once every task is ticked.
4. Read the request in the message box and send it.

**Plan & OpenSpec** in the sidebar shows every project.

To see an agent on its change or task, name its session or subagent after it: `harbor-7-developer`, `harbor-7-reviewer`.

## Good to know

- It never changes your files and never sends a message for you.
- You can't tick tasks here.
- It shows only what you may read on that machine, and calls no outside service.
- A `PLAN.md` can be checked from a terminal too: `plan-check PLAN.md`, or `plan-check --json PLAN.md` to compare before
  and after. It reads the same way as the Plan view and changes nothing.
- To use the `plan-md` skill, copy `skills/plan-md/` into `~/.config/pi/skills/` or a project's `.pi/skills/` folder.

## More

- [How it works inside](docs/how-it-works.md): which projects, copies and agents are shown, and the format of the Plan
- [Working on the code](docs/development.md)
- [Changelog](CHANGELOG.md)

Made by [Superdao and T3 Labs](https://github.com/T3-Venture-Labs-Limited/pi-roam-plugins) as `openspec-view`. This copy
adds the Plan, the view of who is working on what, links between files and copy buttons. [MIT](LICENSE).
