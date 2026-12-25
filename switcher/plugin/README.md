# Agent switcher

An agent switcher for Pi Roam's coding app, modelled on one made for the herdr desktop app. Needs Pi Roam 1.11 or newer.

Hold Ctrl and press Tab: a list of every session and subagent. Let go of Ctrl to go to the selected one, so one tap goes
back to where you were before.

| Key | Does |
| --- | --- |
| Ctrl+Tab, Down | next row |
| Ctrl+Shift+Tab, Up | previous row |
| Enter, click | go there, with the cursor in its composer |
| Escape | close |

Order: where you are, then what you used before, then those that need you or failed, then the working ones, then the
rest, each of the last three by project and name. The row shows status, name and project; subagents are smaller and
indented.

A normal browser tab keeps Ctrl+Tab for itself. There, use Ctrl+` (Ctrl+Shift+` backwards), or run Pi Roam as an
installed web app. The keys are under Settings → Keyboard shortcuts.

## After a Pi Roam update

Putting the cursor in the chosen composer reads marks in the coding app's page (`focus.ts`). If typing after a switch
goes nowhere, look there first.

## Credit

The reading of what waits for you (`waiting.ts`) is adapted from
[pi-roam-threads](https://github.com/dbachelder/pi-roam-threads) by Dan Bachelder (MIT).

## Limits

- Only while the coding app shows.
- Subagents of the 30 sessions touched last; archived ones are left out.
- What you used before is remembered per device.
- Without a keyboard, open it from the command menu ("Agent switcher") and tap a row.
- "Unread" is known for the sessions on the first page of the recent list.
