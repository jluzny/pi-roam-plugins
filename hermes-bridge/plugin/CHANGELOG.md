# Changelog

## [Unreleased]

### Changed

- **Like Hermes saves only what takes nothing away**, for agents and reviews alike. Now waiting for a person: memory
  patches and removals (also an agent's), removing or emptying a skill file, skill edits that can't be undone, and
  every memory provider tool but recall and a plain remember (update, forget, batch, shared remember, unknown tools).
- A provider tool counts as recall or remember only by its whole name, `<provider>_recall` or `<provider>_remember`.
- A review's provider memory is stored for the whole profile (`scope: global`) where the provider has a scope, so other
  sessions recall it. Before, it stayed with the reviewed conversation.
- An agent's remember has to name its scope.
- A review looks at what memory already has before it adds, and skips what is known.
- Stricter review instructions: no passing states, no records of one-off work, nothing the person rejected, no home
  paths or Pi Roam tool tips in skills.

### Added

- Undo for a saved provider memory, offered only when the entry is proved to be new.

## [0.1.0]

First release: the Hermes connection for Pi Roam.

### Added

- Connects a place to a Hermes profile's memory and skills through the companion plugin (`pi-roam-bridge`).
- Agents see the profile's memory and chosen skills in their prompt, and get tools to read a skill, change a skill's
  text or a file, change memory, call the profile's memory provider tools and search the profile's session history.
- Three modes: `ask-first` waits for a person's approval, `like-hermes` saves an agent's change at once (provider
  tools have no Undo), `manual` waits like `ask-first`, tells agents to change only when a person asks and turns the
  automatic review off (connection-only).
- Shared skills: all enabled skills of the profile, or a chosen list, with skills of other profiles listed by name.
  A listed skill can be marked read-only.
- Change log with running, waiting and recent changes; approve or refuse a waiting one; undo a saved text change.
- A notice in the Inbox of the people who may approve, while a change waits.
- Reviews after 10 person messages or 10 tool results, a review note with what was saved and what it cost, and
  `/refine` to review a conversation now.
- `/learn <source>` creates a skill from a source the person names.
- Agent tools to read and set up a place's Hermes setting, which can't loosen it
  (an agent with Admin can still delete or move a setting).
- Settings page: backend, mode, profile, skills, provider tools, review model and connection state.
