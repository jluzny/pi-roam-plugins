# Hermes memory

`local.mnemosyne` lets Pi Roam's agents search the long-term memory of a
[Hermes Agent](https://github.com/NousResearch/hermes-agent) profile
([Mnemosyne](https://github.com/mnemosyne-oss/mnemosyne) plugin). Read-only; Hermes needs no change.

## Use

You choose which profile a place reads, with the **Hermes memory** setting:

| Where | Do | Effect |
| --- | --- | --- |
| Global Settings | pick a profile | used everywhere unless a project says otherwise |
| A project's Settings | **Override here** | that project reads only its own profile |
| A project's Settings | **Disable here** | no memory in that project |
| A project's override | **⋯** → **Delete** | back to the inherited profile |

It is off until you pick a profile. To keep a project out of the global profile, override or disable it **before** you
pick the global one. Only people can change the setting.

In new sessions, agents get:

- `recall`: search; the project's facts first, with source and date.
- `read`: one fact in full (`recall` cuts at 500 characters).
- the project's pinned facts in the prompt (about 4,000 characters at most), marked as notes, not instructions.

**Search raw conversation messages** (off by default) also searches what Hermes stored from chats.

## Install

```sh
pi-roam plugin install "$PWD/mnemosyne/plugin" --yes
```

Needs Pi Roam 1.11 or newer, and Hermes with its Mnemosyne plugin on the same machine. No npm dependencies.

## Limits

- **No saving, correcting or deleting yet.**
- **Search matches words, not meaning.** Hermes also uses embeddings; this does not, so no model is loaded.
- **Each machine has its own memory.** Nothing is synced.
- **Not a security boundary.** Agents already have a shell as your user. Disable it in projects you share.
- Tested with Mnemosyne 4.2.5. It uses Mnemosyne internals, so after an upgrade, run the tests.

## How it works

- A profile name maps to `~/.hermes/profiles/<name>/mnemosyne/data/mnemosyne.db` (`default`:
  `~/.hermes/mnemosyne/data/mnemosyne.db`). The server resolves it from the session; a request cannot name one.
- One Python process per Pi, run with Hermes's own Python (from `mnemosyne-wrapper.json`), talks over stdin/stdout. No
  port, no token. It starts on first use and stops when idle.
- Databases are opened read-only; recall counting, provenance and schema setup are bypassed. A missing database is
  never created.
- A slow or broken bridge costs half a second at most (5 s once for a cold start, never for the prompt) and leaves the
  session working.

Environment variables, mainly for tests: `PI_MNEMOSYNE_HERMES_HOME`, `PI_MNEMOSYNE_PYTHON`, `PI_MNEMOSYNE_IDLE_MS`.
