# Changelog

## [Unreleased]

The Hermes companion changed too (0.3.0): copy it into each shared profile again.

### Changed

- **Like Hermes now does what Hermes does.** Agents' and reviews' changes save at once, **updates and deletions too**,
  without asking; a provider's update, forget, batch and import have **no Undo**. Only a review's patch or removal of a
  memory file waits. Without a choice of provider tools, agents get all of them.
- Like Hermes reviews use Hermes's prompts, its counters (`skills.creation_nudge_interval`, `memory.nudge_interval`,
  `auxiliary.background_review.enabled`) and the whole conversation, and no memory provider tool: without memory files
  they change skills only.
- Like Hermes agents get the memory provider's prompt block and Hermes's line about recording skills.
- Ask first and Manual: a review's provider memory is stored for the whole profile (`scope: global`), the review looks
  at what memory already has before it adds, and its instructions are stricter.
- A provider tool counts as recall or remember only by its whole name, `<provider>_recall` or `<provider>_remember`.

### Added

- **Like Hermes records what you type**, into the profile's memory provider, as Hermes does: the main conversation's
  typed messages only, none with a key or a sign-in link. A switch per place, **on by default** (a place already in
  Like Hermes starts recording), and deletion of what was recorded. Nothing from before is recorded.
- Like Hermes: an agent can delete a skill. It is archived, and Undo restores it.
- Undo for a saved provider memory, offered only when the entry is proved to be new.

### Fixed

- Hermes 1.1's message for a memory entry over the limit is reported as over the limit.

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
