# The Tasks pane in new sessions

The task list plugin opens its side pane once in each new session opened in the coding app, so a person can see the
session's list (or start one) without opening the pane by hand. The cursor stays in the message box.

## What happens

When a session's composer mounts (the coding app's session frame, for a reader who may send), a component that draws
nothing decides what to do for that session. On the first run on a device it stores a starting point, the current time.
A session made after that point is opened once: the pane opens beside the chat without taking the focus or the address,
and the session is marked as handled. If the person closes the pane, the mark keeps it closed on reloads and later
visits.

If the session's area already has another view besides the chat (for example a pane opened on that device before, or
in another tab), nothing is opened and the session is marked as handled, so the person's layout is left as it is. On a
narrow viewport (a phone) nothing is opened and the session is marked as handled too, so rotating the phone or widening
the window never pops it. The switch in the person's Preferences → Task list turns auto-open off for this person and
device; while it is off nothing opens and no session is marked. Turning it back on sets the starting point to now, so
sessions made while it was off stay as they are (other tabs see the change at their next load).

A reader without Send has no composer, so nothing runs for them. A session view without an area has no side to open into, and another app
placing a session frame keeps its own look; the hook does nothing in either. A start screen's composer has no session; it
only records the starting point.

## What counts as new

A session's id is a UUIDv7 made by the things layer when the session is made, so the first 48 bits of its id are the
milliseconds of its creation. A session is new when that time is after this person and device's stored starting point
(set the first time the feature mounted on that device, and again whenever the switch is turned back on) and within the
last 24 hours (`AUTO_OPEN_FRESH_MS`). Sessions made before the point or more than a day before they are first opened,
and ids of another form (old UUIDv4 sessions, test ids), are treated as old and left alone.

## Gaps

- The comparison uses the browser's clock against the server's clock in the session id. A device whose clock is ahead
  by more than a few moments delays auto-open until the server's time passes the stored point. A browser clock behind
  the server can treat sessions made just before the first run as new (and open them, if they are within the 24-hour
  limit).
- The starting point is per person and device (a stored page slot in browser storage) and the handled mark is per
  session there too. A second device has its own starting point, so a session made before that device first ran the
  feature is treated as existing there; a session made afterwards opens once there if it is still within the 24-hour
  limit. Page slots do not follow other tabs: two tabs opened at the same time may both open the pane, a close in one
  shows in another at its next load, and a switch change reaches other tabs at their next load.
- The very first page load after the feature exists records the starting point and opens nothing for the session
  already on screen, even if that session was made a moment earlier (unless the browser clock is behind the server's,
  above).
- A session already handled (including one left alone because another pane was open) never opens again on that
  person and device, even if the pane is closed later.

## Where it lives

`auto-open.tsx` holds the page slots (`powerpack.tasks.auto-open` for the switch and starting point,
`powerpack.tasks.auto-opened` per session), the UUIDv7 reader, the decision function and the two components (`web.tsx`
registers the composer part and the Preferences section). Nothing is stored on the server and the contract is
unchanged.
