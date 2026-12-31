# Changelog

## [Unreleased]

Made on 2026-12-22. The version number is still 0.1.0.

### Added

- Who is working on what: an "Agents" strip on top of the Plan (sessions needing you first, then working; each session's
  main agent above its subagents, with task chips and Open), a mark with the agent's name or count on the task rows and
  change cards they work on, and an Agents list on a task's and a change's page, idle agents included, each with Open to
  its chat or subagent tab. Lists group by session with the main agent first, subagent rows indented and quieter, and
  only `needs you` and `failed` written out; `working` and `idle` are read by screen readers. An agent is put
  on a change by its name (a subagent's own, then its session's, or a main agent's session name) or by its worktree; a
  name matches whole dash-separated words and needs a digit or a dash, so name sessions and subagents
  `<change>-<role>`. Unrelated changes a name mentions all show; where one hit lies inside another, the checkout's own
  change wins, else the longer.
- An agent can also be on a PLAN.md task whose change folder isn't written yet: task ids match by the same name
  rules (a subagent's name, its session's name, a worktree's folder or branch), case-folded on whole dash-separated
  words. The task chip in the Agents strip shows the task id and opens its page in the Plan, the task row carries the mark, the task's page
  lists its agents; once the change folder exists it is the same mark, never two.
- "Implement in a new session" in a change's More steps menu starts a session in the same project with the request in its
  message box, not sent, and the change pinned.
- Pin changes to a chat: they show above its message box with their progress and files, and follow the files. A chat started
  from the OpenSpec page has its change pinned already.
- A way back to the chats from the OpenSpec page.

### Changed

- Implement on the OpenSpec page starts a session in the project with the request written out in words, not the
  `/opsx-apply` command, and the change pinned.
- A new look: cards with a progress ring, readable names, one next step per change with the other steps in a menu, and tasks
  in groups that fold.
- A project is read once per change of its files, however many look, and only where it changed: about 2 ms instead of 230.
- The folders looked in at first are in `profile.ts`.
- A licence file (MIT).

### Fixed

- The views stay where they are: a task added, another worktree taking the lead, a change gone for a moment or another tab no
  longer move or empty them.
- Changes that were missed now show: a worktree switching branch, an edit to an archived change, and files in a folder or
  spec named `archive`.
- A file watcher that cannot start is retried after a while, not at every change.
- Tests and examples use invented names, places and numbers.

## [0.1.0] - 2026-12-22

### Added

- The OpenSpec pane beside a session: active and archived changes and main specs, a change's files and tasks, and OpenSpec's
  own check.
- A progress button in the session's top bar.
- The OpenSpec page with every project, those needing you first, and a list of folders to look in.
- Buttons for the next step (implement, update the plan, explore, archive, new change) that fill in the message box and send
  nothing.
- Worktrees, OpenSpec stores and network drives are handled, and the views update when files change.
