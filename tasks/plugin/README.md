# Task list

Live collaborative task checklists stored as Chord things, with a session side pane, header progress badge, race-free partial edits, and compaction-resilient context injection.

![A checklist for a user guide beside its chat, two of five tasks done](docs/screenshot.png)

## What it adds

- **Task list** (`powerpack.tasks.list`): persistent checklist holding up to 64 items (`pending`, `in_progress`, `completed`, `blocked`, `cancelled`) with priorities and notes.
- **Tasks side pane & header pill**: view and edit tasks beside any conversation; advance status, block, cancel, cycle priority, add items, or clear the list in real time alongside the agent.
- **Direct model tool (`task_list`)**: model-only tool (`callers: ["model"]`) for reading or syncing the session checklist, plus kind tools for targeting a specific list.
- **Compaction resilience**: when unfinished tasks exist, a compact summary is automatically included in context and omitted when no unfinished work remains.
