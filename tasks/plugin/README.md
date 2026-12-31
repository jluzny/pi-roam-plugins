# Task list

Live collaborative task checklists stored as Chord things, with a session side pane, header progress badge, race-free partial edits, and compaction-resilient context injection.

![A checklist for a user guide beside its chat, two of five tasks done](docs/screenshot.png)

## What it adds

- **Task list** (`powerpack.tasks.list`): persistent checklist holding up to 64 items (`pending`, `in_progress`, `completed`, `blocked`, `cancelled`) with priorities and notes.
- **Tasks side pane & header pill**: view and edit tasks beside any conversation, with a progress bar that counts finished tasks (cancelled ones left out) and a header badge with the same numbers. Tick a task done from its checkbox, open a row's ⋯ menu to cancel, restore, unblock or remove it, add a task with Enter, switch to "Only open tasks", or clear the whole list after a confirmation. The agent can still set a task's priority or block it; High and Blocked labels show on the row when it does. The in-progress mark spins while the session's agent is working and is a quiet round dot when it is idle (a standalone list page has no session, so it always shows the dot). Changes appear in real time alongside the agent.
- **Direct model tool (`task_list`)**: model-only tool (`callers: ["model"]`) for reading or syncing the session checklist, plus kind tools for targeting a specific list.
- **Compaction resilience and outside changes**: the context carries the unfinished tasks, with changes made outside `task_list` (for example by a person or a subagent) listed first: added, completed, cancelled, removed, blocked, unblocked and reopened tasks. Pending/in-progress flips are ignored. The agent's last written list is remembered across worker restarts, and a `task_list` write based on a stale view — including a list created between prompt and write — is refused with the changes listed so the model can retry after seeing them. The section is omitted when there are no unfinished tasks and no changes, or when the known list cannot be read (see [docs/prompt.md](docs/prompt.md)).
