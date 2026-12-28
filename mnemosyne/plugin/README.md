# Hermes memory

`local.mnemosyne` lets Pi Roam's agents recall, read and save facts in the long-term memory of a
[Hermes Agent](https://github.com/NousResearch/hermes-agent) profile
([Mnemosyne](https://github.com/mnemosyne-oss/mnemosyne) plugin). Hermes needs no change.

## Use

You choose which profile a place uses, and whether agents there may save, with the **Hermes memory** setting:

| Where | Do | Effect |
| --- | --- | --- |
| Global Settings | pick a profile, turn **Allow saving** on | used everywhere unless a project says otherwise |
| A project's Settings | **Override here** | that project uses only its own profile and saving switch |
| A project's Settings | **Disable here** | no memory in that project |
| A project's override | **⋯** → **Delete** | back to the inherited mapping |

It is off until you pick a profile. To keep a project out of the global profile, override or disable it **before** you
pick the global one. Only people can change the setting; agents get Read only. **Allow saving** is off by default.

Agents get, while the mapping names a profile:

- `recall`: search; the project's facts first, with source, date and id.
- `read`: one fact in full (`recall` cuts at 500 characters).
- the project's pinned facts in the prompt (about 4,000 characters at most), marked as notes, not instructions.
- with **Allow saving** on: `remember` (one short fact, at most 400 characters, naming its project since Hermes
  shows only the text), `correct` and `forget` (only facts Pi Roam wrote; Hermes's facts are left to Hermes). The
  tool descriptions carry the saving rules: search first, save preferences, decisions and stable facts without
  asking, write a fact rather than an order, one short fact at a time, no progress reports, say where a fact came
  from (`stated`, `tool`, `inferred`), and correct or forget a fact when it proves wrong. Passwords, keys, tokens,
  account numbers and email addresses are refused. The secret filter is a best-effort check: it catches obvious
  keys, tokens, passwords, emails and card, IBAN, account or phone numbers, not everything.

**Search raw conversation messages** (off by default) also searches what Hermes stored from chats.

## Install

```sh
pi-roam plugin install "$PWD/mnemosyne/plugin" --yes
```

Needs Pi Roam 1.11 or newer, and Hermes with its Mnemosyne plugin on the same machine. No npm dependencies. Saving is
refused on a Mnemosyne version other than 4.2.5; reading continues.

## Limits

- **Writing needs a project and Allow saving.** A session below a project saves for that project; one at Pi directly
  is refused.
- **Facts Pi Roam saves stay as written.** They are pinned, so Mnemosyne's 72 h cleanup leaves them; nothing tidies
  them, and there is no page to search or delete them yet — use `recall`, `correct` and `forget` in a session.
- **Search matches words, not meaning.** Hermes also uses embeddings; this does not, so no model is loaded.
- **Each machine has its own memory.** Nothing is synced.
- **Not a security boundary.** Agents already have a shell as your user. Disable it in projects you share.
- Tested with Mnemosyne 4.2.5. It uses Mnemosyne internals, so after an upgrade, run the tests.

## How it works

- A named profile's database is `~/.hermes/profiles/<name>/mnemosyne/data/banks/<name>/mnemosyne.db` when Hermes
  has profile isolation on (the live file), else the older `~/.hermes/profiles/<name>/mnemosyne/data/mnemosyne.db`;
  `default` is `~/.hermes/mnemosyne/data/mnemosyne.db`. The server resolves it from the session; a request cannot name
  one.
- Two short Python processes per Pi (one for reads, one for writes), run with Hermes's own Python (from
  `mnemosyne-wrapper.json`), talk over stdin/stdout. No port, no token. They start on first use and stop when idle; a
  read timeout kills only the read process, never a write in flight.
- Reads open databases read-only; recall counting, provenance and schema setup are bypassed. Writing uses a separate
  connection and short transactions beside Hermes (WAL, a 5 s busy timeout), adding only Pi Roam's own rows
  (`author_id` and `session_id` `pi-roam`, scope `global`, `channel_id` `project:<name>`, pinned in the same
  insert). No schema changes, no sleep, repair, import or export; a missing database is never created.
- A slow or broken bridge costs reads half a second at most (5 s once for a cold start, never for the prompt). A
  write waits for the database lock up to 5 s and is given up on at 8 s; a write that times out says it may or may
  not have been saved, so check with `recall` before retrying (`forget` is safe to retry). A session continues either
  way.

Environment variables, mainly for tests: `PI_MNEMOSYNE_HERMES_HOME`, `PI_MNEMOSYNE_PYTHON`, `PI_MNEMOSYNE_IDLE_MS`,
`PI_MNEMOSYNE_WRITE_DEADLINE_MS`.
