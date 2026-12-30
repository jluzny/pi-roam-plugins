# Agent switcher

Ctrl+Tab for Pi Roam's sessions and subagents, modelled on a switcher made for the herdr desktop app.

![The switcher over a chat: one session failed, one needs you, two are working](docs/screenshot.png)

## Use

Hold Ctrl and tap Tab to move through the list. Let go of Ctrl to switch; the cursor lands in that conversation's
composer. A single tap takes you back to where you were before.

| Key | Does |
| --- | --- |
| Ctrl+Tab, Down | Next row |
| Ctrl+Shift+Tab, Up | Previous row |
| Enter, click | Switch |
| Escape | Close |

A normal browser tab keeps Ctrl+Tab for itself. There, use Ctrl+` (Ctrl+Shift+` backwards), or run Pi Roam as an
installed web app. Keys can be changed under Settings → Keyboard shortcuts. Without a keyboard, open **Agent switcher**
from the command menu and tap a row.

## Order

1. Where you are.
2. What you used before, the latest first.
3. Everything else: first those that need you or failed, then those working, then the rest. Each group is sorted by
   project and name.

## Install

Needs Pi Roam 1.11 or newer. From a clone of this repository:

```sh
pi-roam plugin install "$PWD/switcher/plugin"
```

## Limits

- Works while the coding app shows, not on Home.
- Lists the subagents of the 30 most recently active sessions, without archived ones.
- Recent use is remembered per device.
- The unread mark covers only the most recently active sessions.

## After a Pi Roam update

`focus.ts` finds the composer by attributes of the coding app's page, which are not a public API. If typing after a
switch goes nowhere, look there first.

## Credit

`waiting.ts` is adapted from [pi-roam-threads](https://github.com/dbachelder/pi-roam-threads) by Dan Bachelder (MIT,
notice in the file).
