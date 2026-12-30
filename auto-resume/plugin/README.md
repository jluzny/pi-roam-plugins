# Auto-resume

When a usage limit, an overload, a server error or a dropped connection stops a session's main agent, it waits and
continues the work: a limit once that limit's window is open again, an overload or trouble after a growing wait. One
switch in Pi's Settings, **Resume automatically**, covers the whole Pi; it is on once installed and has no other
settings.

## For people

- While a conversation is paused, a chip under the message box says **Paused until 02:00** (with the date when it is
  not today), **Trying again at 23:10** when no reset time is known, or **Stopped after 8 tries**. When a worker can't
  be reached for about a day, the chip says **Couldn't resume**. **Resume now** skips the wait; **Cancel** drops the
  pause.
- When it continues, the transcript shows a muted line, **Resumed after a limit, paused 22:52–02:00** (or **Resumed
  after a connection problem** / **Resumed after a server error**), and the agent is told truthfully what happened and
  to check anything it read before pausing again. After a server error or dropped connection it is also told that a
  tool call under way may or may not have run, to check before repeating it.
- Pi's Settings → **Auto-resume** has the one switch. Turning it off drops every waiting pause. Under it, a person who
  may edit the setting sees one line per connected provider the plugin reads, e.g. **Claude: 5-hour limit 43% used,
  resets 02:00; weekly 61% used, resets 4 Jan; Opus weekly 40% used, resets 4 Jan**, or **Claude: can't be read
  (refused, 429)**, with when it was checked. A per-model window is named by its model, or **one model's weekly**
  when the provider names none.
  Other providers get one line saying they give no reset time, so interval retries apply. Opening the page checks once;
  **Check again** checks again. Neither polls. A refused answer shows its HTTP status only, never a body, token or
  account id. The reasons are: **refused** (with its HTTP status), **timed out**, **not signed in**, **custom address**,
  **Pi refused the sign-in** (with Pi's own error code, e.g. `pi.providers.needs-model`), **answer isn't JSON**,
  **answer too large**, **no known limits in the answer** (with up to 12 names of the answer's top-level fields,
  letters, digits and underscore only, never values) and **couldn't open the provider**. A provider that has any
  configuration in Pi (a `models.json` entry, even one holding only its `apiKey`, or a header, override or address made
  in Settings) answers Pi's `authorize` only for a model's definition revision, which Pi's public API does not give
  another plugin; it reports **Pi refused the sign-in (pi.providers.needs-model)**, and resumes keep their interval
  retries. A provider without a configuration reads normally. In Pi a `models.json` entry makes a provider of its own
  beside a provider made under **Model providers** (a person's own login in Pi is unchanged); signing in again to the
  kept provider stores its credential but leaves its file configuration, so it still reports
  `pi.providers.needs-model`. To have **OpenCode Go** read, remove its `apiKey` entry from `models.json`, sign in to
  OpenCode Go under **Model providers** (Settings, + New → Model provider, OpenCode Go with its API key), and switch
  each paused session to a model of the new provider: a failure carries the session model's provider, so a session
  still on the kept provider reads that one and keeps interval retries. The provider made there stores only the
  sign-in credential, with no configuration, so `authorize({})` answers. Adding any configuration in Settings to it
  (a header, override or address) later makes it report `pi.providers.needs-model`.

## What it does

The plugin's worker reports a run that ended in a usage limit, an overload, or trouble (a server error or a dropped
connection; 5xx responses, `api_error`, stream drops and network failures, after Pi's own retries). The server keeps one
row per paused conversation and wakes at the row's next look or send time. Limits and overloads wait 5, 15, 30, then
60 minutes; trouble waits 1, 5, 15, 30, then 60 minutes. All stop after 8 automatic tries. A trouble row needs no usage
read. For limits and overloads the plugin reads the provider's usage when it can, so a window that opens early is
noticed at the next hourly look. It sends one resume per provider and model every minute, oldest failure first, which
keeps a machine without network calm when every session fails together; with many sessions in one lane the tries take
longer to use up, but each session still gets only its 8. Each resume is a `continue` after a note, never a new
person's message, so the failed run's first entry stays the same.

It knows these sign-in providers' usage endpoints:

- **Claude** (Anthropic sign-in): 5-hour, weekly and per-model windows
- **OpenCode Go**: rolling, weekly and monthly windows
- **Codex** (OpenAI Codex sign-in): its two windows

The Settings check goes through the same reader and the same per-provider 60 s cache as a real resume, so it proves
that path; a failed check leaves waiting rows as they are and later reads go on.

The readers are tolerant of an answer that changed shape: an unknown Claude kind below 100% is ignored, and a window
without a usable percent (null, missing or not a number) does not fail the whole answer. A window without a usable
percent never makes the answer open: while nothing is spent it makes the answer unknown, so a resume keeps its
interval retries (5, 15, 30, then 60 minutes). An unknown Claude kind at 100% or more counts as a limit, like any
spent window; a window marked blocked without a usable percent counts as spent and never as open. An answer where no
window has a usable percent is **no known limits in the answer** in Settings and unknown for resumes, never open.

When **Alerts** is installed and on, a usage limit alerts once instead of once per retry; overloads, server errors and
dropped connections alert as today. **Paused until 02:00** is added only for a limit, when the error text states a
reset time. An automatic retry that fails again without doing any work is silent only when it fails the same kind as
the failure just announced (limit after limit, overload after overload, trouble after trouble); a retry that hits
another kind alerts. A resumed run that worked, a person's Resume now (also when an earlier automatic note was left),
and a retry whose reset is more than an hour later than the announced one all alert. A second non-person run hitting the
same limit of the same provider and model with the same stated reset while the row waits does not alert again; another
model's limit, another kind of failure, or a limit with no stated reset does. When auto-resume gives up (after 8 tries
or a worker out of reach) one alert says **Stopped: couldn't resume; needs you**. A finished run after a resume gets the
normal **Finished** alert, and any failure for another reason alerts as it does without auto-resume, except that an
overload or trouble give-up sends only the Stopped alert. With Alerts absent or off, or with auto-resume switched off,
alerts are unchanged. Auto-resume imports Alerts' contract file by relative path (bundled as its own copy; the
contract binds by name and version), so it needs no npm dependency and Alerts stays optional at runtime.

Alerts records an event key before its lookups and the run key only just before pushing, and never retries a push
that failed; auto-resume follows that. If a lookup fails, the run key stays open and the worker's own alert arrives. If
a push fails after both keys were recorded, that alert is not sent again: a stop retry finds its key already recorded,
counts it as accepted and clears the debt. A failure before Alerts records the key leaves the worker's own alert open,
and the retry sends again.

For other providers, and when an endpoint does not answer, a stated reset in the error text is used if there is one
(OpenCode Go's "resets in 18d 12h", Codex's "Try again in ~N min", a `resets_at` or `resets_in_seconds` field, and
Radius's text). Otherwise it waits 5, 15, 30, then 60 minutes. While an endpoint reports a window still closed without its own reset, a
reset stated in the error text that is still ahead is kept, looked at hourly, and counts no attempt (a change from the
first design, which would have spent the attempts and blocked after about six hours). Billing, credit and
authentication errors are never resumed; nor is a provider with a custom base URL contacted for usage. Other 4xx
responses, context-length and content-policy errors, invalid requests, TLS certificate errors and runs cancelled or
aborted by a person are never resumed; an unclear text is never resumed. When a TLS certificate error reaches the
plugin only as `fetch failed` (Node's message without the cause), it cannot be told from a network failure and is
resumed as a dropped connection.

Each row keeps only identifiers, times and a count: no error text, prompt, key or token. Its failure's kind (limit,
overload, or which kind of trouble) is kept in a second table beside it, so the paused table's stored rows from the
previous version still load and rolling back leaves new rows readable (old rows without a kind count as a limit).
Before rolling back to a version without this, turn the switch off: it drops all pauses; the older version treats
connection pauses as limits. It survives a server restart. A session archived or removed drops its rows. After 8 automatic tries the row stops and says
so: a limit's or overload's 8 tries cover 5 h 50 min of waits, and trouble's cover 4 h 51 min. A worker that can't be
reached for about a day (150 consecutive unreachable or not-ready tries) also stops, and the chip says **Couldn't
resume** with **Resume now** available.

## What it does not do

- It resumes only a session's main conversation, not subagents directly; the note asks the agent to message its
  subagents that failed with a rate or usage limit.
- It does not switch models or providers, and has no agent tools.
- It cannot read the usage of a provider with a configuration in Pi (see above): Pi's `authorize` needs the model's
  definition revision for one, and Pi's public API does not expose it to other plugins. Such a provider (an OpenCode
  Go kept from `models.json`, Claude with a header or override) reports **Pi refused the sign-in
  (pi.providers.needs-model)**; its resumes fall back to interval retries and any reset time stated in the error
  text. Signing OpenCode Go in under Model providers (after removing its `models.json` entry and switching sessions
  to its model), with no configuration, reads normally.
- It does not resume billing, credit or spend-limit errors, or a Radius membership credit unless the text states a
  reset. It does not resume a run that ended for another reason than a model error (`interrupted`, `restart_limit`,
  `faulted`, `orphaned`, `aborted`, `reset`, `no_model`, `nothing_to_answer`, `turn_limit`): Pi retries a host stop
  itself a few times and then leaves the run failed, and a person's stop stays stopped.
- A failure is missed if the worker or server stops between the run ending and its report.
- Another Pi on the same subscription is not coordinated with this one.

## Environment

Tests shorten the timings with `PI_AUTO_RESUME_MINUTE_MS` and `PI_AUTO_RESUME_SECOND_MS`, and the worker and usage
deadlines with `PI_AUTO_RESUME_GO_MS` and `PI_AUTO_RESUME_READ_MS` (positive numbers).
