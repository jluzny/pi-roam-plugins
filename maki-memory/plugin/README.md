# Maki memory

Maki's project-scoped memory tool and `/memory` picker for Pi Roam, on the same files maki uses.

## What it does

- Gives every session's agent (subagents included) the `memory` tool with maki's `list`, `read` (by path or tags), `write`, `append` and `delete` commands, texts, caps and frontmatter format.
- Adds the same `Memory tags (...)` system-prompt line and the "Proactively save ..." usage hint.
- Shares `<maki state dir>/projects/<basename>-<FNV-1a 64>/memories` with maki, resolving symlinks and refusing any path that leaves that folder.
- Lets the owner browse, open, edit and delete notes in a Memory app page with remembered flat and grouped views.

## Differences from maki

- Only sessions working on This device get memory; on another machine the tool says it is not available there.
- Tool and page paths resolve symlinks and refuse any path that leaves the project's memory folder.
- The picker is a Pi Roam app page (its remembered view is a stored page slot); it lists memory project folders so a person can choose one, and the project counts are a snapshot taken when the server loads the plugin.
- The page edits raw note text in place (including frontmatter) instead of opening an external editor.
- The tool schema omits maki's UI `hint` field, and results are plain text (no maki tool-view card).

## Install and remove

While the Pi is running:

```sh
pi-roam plugin install /path/to/maki-memory
# remove the source and its plugins:
pi-roam plugin remove /path/to/maki-memory
```

Alternatively put the folder under a Pi plugin root (`~/.config/pi/plugins/` or the Pi's `plugins/`) and run `pi-roam apply`. Maki's memory files stay untouched in either case.

## Checks

With Node 26.15.1 (dev dependencies in `package.json`: Pi Roam, Testing Library DOM/user-event and jsdom):

```sh
npm run check        # pi-roam plugin check .
npm test             # memory + real worker tests
npm run test:page    # jsdom page tests (.test.tsx)
```

## Limits found in review

- A session's memory follows its working folder. An agent that moves its session, or starts a subagent in another
  project's folder, gets that project's notes. maki's subagents stay in the session's folder.
- The tool is in every session, with no switch to turn it off.
- Anyone who may prompt a session in a folder can have the agent read that folder's notes.
- Saving from the page has no 20 KiB cap, as maki's editor has none.

## Credit

A port of the memory plugin of [maki](https://github.com/tontinton/maki) by Tony Solomonik, MIT (see `LICENSE`).
