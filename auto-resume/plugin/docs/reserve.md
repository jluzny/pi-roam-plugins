# Usage reserve

Auto-resume can keep the last part of a provider's 5-hour usage window for the projects you mark as operational. Every
other session waits before its next model request and goes on by itself after the window resets. The reserve is off
as shipped (0%): no session is held and no reserve reading is stored until a person turns it on and marks a project.

## When a session is held

A session is held when all of these are true; anything unknown or failing means "go":

1. The plugin's switch is on, the reserve is above 0, and at least one marked project still exists. Without a mark
   there is nothing to keep the reserve for, so setting a percentage first never stops operational work.
2. Neither the session nor any place above it is marked.
3. No **Resume now** is in force for the session.
4. The provider's last good 5-hour reading is at or over `100 - N` (N is the reserve in percent), and its reset is
   ahead by at most 5 h 15 min. The 5 h 15 min keeps a misread weekly window from holding work for days.

The hold ends at that reset plus 30 s. A reading of 100% is held too, instead of failing and spending the plugin's
tries. Operational sessions never ask the server: rules 1 and 2 are one live boolean the worker already holds, and
when it is false the hook returns without a call. At the worker's start an unknown value is waited for up to 3 s; if
it is still unknown then, that worker never waits for it again and reads it on later requests (without asking while it
stays unknown). A gate that cannot be reached is retried with growing backoff in the background; requests never wait
on the retry.

## What a held session does

The worker's hook asks the server before each model request and waits while the answer is "hold". The run stays an
ordinary unfinished run: no failure, no `paused` row, no note, no attempt and no alert. It covers every request,
subagents included. Between asks the worker waits up to 60 s, less when the hold is over, the reserve is switched
off, Resume now is given, or the run is stopped.

- A person's **message** in a held session waits like the rest: it is sent, shown and kept, and answered after the
  reset or Resume now.
- **Stop** ends a held run at once; its waiting request throws. Changing the model does not free it (the waiting
  request keeps its old model): press Stop and send again.
- **Resume now** frees the whole session, subagents included, until that window's reset, and survives restarts.
- A held session keeps its worker process (about 110 MB measured). The session lists as working in the sidebar.

## Which providers it holds

Only the providers whose 5-hour window it can read:

- **Claude** (Anthropic sign-in): the `five_hour`/`session` window without a model scope.
- **Codex** (OpenAI Codex sign-in): the window whose `limit_window_seconds` is about 5 hours, else the primary
  window.
- **OpenCode Go**: its rolling window.

All other providers (Radius, OpenAI sign-in, a provider with a custom configuration, one Pi won't authorize) are
never held; their sessions work as without a reserve.

## Reading usage

`ask` answers from memory only and never waits for a provider; it starts a background read when one is due. One
reading is shared per provider (with resumes and the Settings check); while the reserve is above 0 every good read
updates the stored reading, and with the reserve at 0 nothing is written. A read whose 5-hour window has no usable
reset does not replace a stored reading whose reset is still ahead.

- A read is due only while unmarked sessions ask: 3 minutes after the last one below the line, 10 minutes at or over
  it, 10 minutes after a failure, at most 20 an hour per provider, and none while the reserve is 0.
- A failed read changes nothing: the last good reading stands until its reset. Below the line that lets work go on;
  over the line it keeps the hold, because use of a fixed window does not fall before its reset. With no reading at
  all, work goes.

## Marks and Resume now

- Marks are workspace ids kept in the plugin's own document. The server checks the session and every place above it,
  live, so new sessions, moved sessions, forks and subagents follow the project they are in; nothing is copied to a
  session. A mark whose place is archived or removed is ignored, so the hold rule and the page agree; a project made
  again after removal has a new id and must be marked again.
- Marks change through the setting's Edit tick, for people with Admin there. **Resume now** is on the session's page,
  for a person with Send on the session's place. An agent cannot change either. A known gap: an agent whose role
  lets it create or move sessions into a marked project gains the mark that way.
- Version 1's page marks projects only. The server accepts any workspace id, so marking sessions later is only page
  work. Resume now covers one session for one window.
- Removing a session drops its pass and mark.

## Waking at the reset

Held sessions leave through lanes of their own: one held session per provider and model every 60 s. If a resume
after a real limit just took the lane, held sessions wait for it, but resumes never wait for held releases. A
session's conversations leave together; other held sessions get a hold until the next slot. What a person does
(turning the plugin off, 0%, marking the place, Resume now) frees at once, past the lanes. Which sessions
are held is kept in memory only; the worker's `left` or the end of its gate object clears it.

## What the page shows

- **Chip** under a session's message box, only while the session is working and held: **On hold until 19:55. The
  last 20% of the 5-hour limit is kept for operational work.**, with **Resume now**. A real limit keeps **Paused
  until …** with **Cancel**, which shows only on a failed session, so the two never appear together.
- **Settings → Auto-resume**, under the switch: **Keep for operational work** (Off, 5 to 50%) and, when not Off, a
  switch per project (places holding workspaces, Pi itself left out). With no project marked it says **Nothing is
  held back until you mark a project.** People who may only read see the rows without controls.

## With a real limit, alerts and restarts

| Case | What happens |
| --- | --- |
| A real limit first, then its resume meets the line | The resume is `sent` and the continued run is held; the paused row keeps its one try |
| A real limit after release, or in an operational session | The existing auto-resume path, as today |
| Alerts | None while held. The usual Finished alert after a long run, waiting included |
| Server restart during a hold | Held again about 3 s after the restart, then one answer, one user entry, no row |
| Plugin apply that changes this plugin | One request per held conversation goes out; the next is held by the new code |
| Session archived while held | The worker stops and sends nothing; restored, it asks again once someone opens it |
| Rollback to the version before the reserve | Expected: a held run goes on, since that version has no hold. Tested in the migration tests: the previous version opens the store and edits the setting, and the reserve and marks are still there after upgrading again |

## What it stores

Two documents of the plugin's own; the `setting` document and the three paused tables are untouched:

- `reserve`: `{ keep: map(int), places: arr(WorkspaceId), passes: map(EpochMs) }`. `keep` is `{ fiveHour: N }`; a
  weekly reserve later is one more key, with no new version. `passes` holds each session's Resume-now pass until its
  window ends.
- `reserve-readings`: provider → `{ percent, resetAt, readAt }`, the last good reading, so a restart neither forgets
  a hold nor needs a read.

## Limits

- Requests already under way finish.
- Compaction, cache warming and small helper calls aren't held.
- Use between two reads is missed.
- A marked session that waits on a held session (for example an agent-to-agent call, or an automation waiting
  elsewhere) waits as long as that session is held: the hold stops model requests, not the work waiting on them.
- Other tools and other Pis on the same plan aren't held.
- A held session keeps its worker process; a hard kill of the worker leaves it held only when someone opens the
  session or Pi restarts (Pi's behaviour, not the hold's).

Tests shorten the timings with `PI_AUTO_RESUME_MINUTE_MS` and `PI_AUTO_RESUME_SECOND_MS`, as the rest of the plugin
does.
