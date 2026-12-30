# Auto-resume

When a usage limit stops a session's main agent, it waits until that limit's window is open again and continues the
work. One switch in Pi's Settings, **Resume after usage limits**, covers the whole Pi; it is on once installed.

## For people

- While a conversation is paused, a chip under the message box says **Paused until 02:00** (with the date when it is
  not today), **Trying again at 23:10** when no reset time is known, or **Stopped after 8 tries**. When a worker can't
  be reached for about a day, the chip says **Couldn't resume**. **Resume now** skips the wait; **Cancel** drops the
  pause.
- When it continues, the transcript shows a muted line, **Resumed after a limit, paused 22:52–02:00**, and the agent
  is told when work stopped and to check anything it read before pausing again.
- Pi's Settings → **Auto-resume** has the one switch. Turning it off drops every waiting pause.

## What it does

The plugin's worker reports a run that ended in a usage limit or an overload. The server keeps one row per paused
conversation and wakes at the row's next look or send time. It reads the provider's usage when it can, so a window that
opens early is noticed at the next hourly look, and it sends one resume per provider and model every minute, oldest
failure first. Each resume is a `continue` after a note, never a new person's message, so the failed run's first entry
stays the same.

It knows these sign-in providers' usage endpoints:

- **Claude** (Anthropic sign-in): 5-hour, weekly and per-model windows
- **OpenCode Go**: rolling, weekly and monthly windows
- **Codex** (OpenAI Codex sign-in): its two windows

For other providers, and when an endpoint does not answer, a stated reset in the error text is used if there is one
(OpenCode Go's "resets in 18d 12h", Codex's "Try again in ~N min", a `resets_at` or `resets_in_seconds` field, and
Radius's text). Otherwise it waits 5, 15, 30, then 60 minutes. While an endpoint reports a window still closed without its own reset, a
reset stated in the error text that is still ahead is kept, looked at hourly, and counts no attempt (a change from the
first design, which would have spent the attempts and blocked after about six hours). Billing, credit and
authentication errors are never resumed; nor is a provider with a custom base URL contacted for usage.

Each row keeps only identifiers, times and a count: no error text, prompt, key or token. It survives a server restart.
A session archived or removed drops its rows. After 8 automatic tries the row stops and says so. A worker that can't
be reached for about a day (150 consecutive unreachable or not-ready tries) also stops, and the chip says **Couldn't
resume** with **Resume now** available.

## What it does not do

- It resumes only a session's main conversation, not subagents directly; the note asks the agent to message its
  subagents that failed with a rate or usage limit.
- It does not switch models or providers, and has no agent tools.
- It does not resume billing, credit or spend-limit errors, or a Radius membership credit unless the text states a
  reset.
- A failure is missed if the worker or server stops between the run ending and its report.
- Another Pi on the same subscription is not coordinated with this one.

## Environment

Tests shorten the timings with `PI_AUTO_RESUME_MINUTE_MS` and `PI_AUTO_RESUME_SECOND_MS`, and the worker and usage
deadlines with `PI_AUTO_RESUME_GO_MS` and `PI_AUTO_RESUME_READ_MS` (positive numbers).
