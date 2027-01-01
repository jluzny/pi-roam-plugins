# Changelog

## [Unreleased]

- Opens the Tasks pane once beside each new session (made after this device first ran the feature and within the last 24 hours), keeping the cursor in the message box; closed stays closed, never on a phone (where the session is marked handled so widening never pops it), never replacing an existing pane, with a switch under Preferences → Task list to turn it off on this device (turning it back on starts from now).
- Redesigned the task list page and side pane: a progress bar and counts, one card of task rows with a checkbox and a short ⋯ menu (Cancel and Remove; Unblock on blocked tasks; Restore on cancelled tasks), an "Only open tasks" switch, and a confirmation before Clear all. Cancelled tasks no longer count toward progress or the header badge (drawn only where another app places the session frame; the coding app's own session screen has no header).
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
