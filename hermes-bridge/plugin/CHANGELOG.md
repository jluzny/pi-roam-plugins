# Changelog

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
