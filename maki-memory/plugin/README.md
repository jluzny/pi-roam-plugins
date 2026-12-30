# Maki memory

[maki](https://github.com/tontinton/maki)'s project memory for Pi Roam. Agents in Pi Roam and in maki read and write
the same notes.

![A project's memory notes with their tags](docs/screenshot.png)

## What you get

- A `memory` tool for every session's agent and subagents, with maki's commands (`list`, `read`, `write`, `append`,
  `delete`), size caps and file format.
- The project's memory tags in the system prompt, as maki shows them.
- A **Memory** app page to browse, edit and delete notes.

Notes live in `~/.local/state/maki/projects/<project>/memories` (under `$XDG_STATE_HOME` if set), one folder per
working folder.

## Install

Needs Pi Roam 1.11 or newer. From a clone of this repository:

```sh
pi-roam plugin install "$PWD/maki-memory/plugin"
```

Removing the plugin leaves the notes where they are.

## Before you install

- The tool is in every session and has no off switch. Anyone who may prompt a session in a folder can have the agent
  read that folder's notes.
- Notes follow the working folder: an agent that moves to another project, or a subagent started there, sees that
  project's notes. maki's subagents stay with the session's folder.
- Only sessions working on This device have memory.
- The page edits the raw file, frontmatter included, and does not apply the tool's size cap.

## Credit

A port of maki's memory plugin by Tony Solomonik, MIT (see `LICENSE`).
