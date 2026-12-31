# Changelog

## [Unreleased]

- Redesigned the task list page and side pane: a progress bar and counts, one card of task rows with a checkbox and a short ⋯ menu (Cancel and Remove; Unblock on blocked tasks; Restore on cancelled tasks), an "Only open tasks" switch, and a confirmation before Clear all. Cancelled tasks no longer count toward progress or the header badge.
- The in-progress mark sits before the task title, spins with Pi Roam's standard working indicator while any of the session's agents works, and is a quiet static dot when idle or on a standalone task page.
- The Tasks pane has an Agents section listing the session's main agent and its working or failed subagents, each with its state and Open (to the agent's chat or subagent tab). Finished and archived subagents stay out; the standalone list page has no Agents section.
- Completed tasks use the session list's quiet grey text without strike-through; cancelled tasks keep their grey strike-through and disabled checkbox.
- The prompt section lists changes made outside your `task_list`, for example by a person or a subagent (added, completed, cancelled, removed, blocked, unblocked, reopened), before the unfinished tasks, remembers the last written list id and tasks across worker restarts, and refuses a stale `task_list` write with the changes listed so the retry after the model sees them succeeds.

## [0.2.1]

- Version bump to match workspace release.

## [0.2.0]

- Version bump to match `pi-roam-power-pack` `0.2.0`.

## [0.1.1]

- Compatible with Pi Roam `^1.10.0`.

## [0.1.0]

Initial release of Task list for Pi Roam.
