# Changelog

## [Unreleased]

- Command or Control with Enter sends from anywhere in the form: the field, a focused choice, and Pi's own form for a
  question without choices. It does nothing while an input method is composing or a key repeats, and a focused Decline
  is left alone.
- Pi's `validateAnswer` wrap returns what the built-in one answers, so a later asynchronous check is not dropped.

## [0.1.0]

- First public version.
