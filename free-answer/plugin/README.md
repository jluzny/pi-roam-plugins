# Free answer

A field for your own words under the choices of a question an agent asks, in the conversation's card, its sheet and the
Inbox. For Pi Roam 1.12.

![A question with two choices, and a field for another answer, light](docs/card-light.png)

![Dark, with an answer written](docs/card-dark.png)

- Writing marks the field; choosing an option marks the option and keeps what you wrote. What is marked is what Submit
  sends. Command or Control with Enter sends from anywhere in the form, also on a question without choices; not while
  an input method is composing, and a focused Decline is left alone.
- The agent gets the text as you wrote it, as the question's ordinary answer, and the card says who answered what.
- What you wrote is kept while the page stays open, also from the card to the Inbox.
- Questions without choices keep Pi's own form, with the shortcut added. Answered questions and Decline are Pi's own,
  and so is a question no conversation asked: a plugin's server code may count on getting one of its choices.

## How it works

Pi's server refuses an answer that is none of the choices, in one place: `validateAnswer` of `pi.things.question`.
`server.ts` wraps that function while the plugin is on, so a written answer is checked as one to a question without
choices. Its length (1 to 4,000 characters), who may answer, the deadline and the first answer winning are still
checked by Pi, which stores and delivers the answer itself. `web.tsx` wraps the form Pi registered for its questions;
a question without choices keeps Pi's own form, inside a thin wrapper that only adds the shortcut.

Pi has no setting for either, so both are found by name. Pi updates itself: when one is gone or has another shape, it is
left alone. The server tells the page whether it takes a written answer (`own.ts`), and without that the card is Pi's
own. A form that cannot draw gives way to Pi's own too.

## Limits

- The server cannot tell who raised a question, so while the plugin is on it takes a written answer to any question
  with choices; only the page keeps the field to those a conversation asked.
- The form with the field is this plugin's: a change Pi makes to its own choices form does not show there.

## Install

Needs Pi Roam 1.12 or newer. From a clone of this repository:

```sh
pi-roam plugin install "$PWD/free-answer/plugin"
```

It can be switched off alone on Pi's Plugins page.

## Test it

From the repository's root: `./scripts/test.sh free-answer/test/server.test.ts free-answer/test/browser.test.ts` runs the
server tests and the page in a headless Chromium.
