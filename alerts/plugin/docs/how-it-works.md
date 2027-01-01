# How Alerts works inside

What makes an alert, how it reaches a device, how it works with Auto-resume, and what is kept safe.

## From an event to an alert

- `worker.ts`, in each session's worker, sees a run end (Durable's `onRunEnd`, called once, never again after a
  restart) and a request's card placed, and reports it to the server.
- `sender.ts` remembers each event before sending it, then checks per person: their switches, that they may read the
  session (write in it, for a request), that they aren't looking at it, that the device is still signed in.
- With **Auto-resume** installed and on, alerts change for limits, overloads, server errors and dropped connections: a
  usage limit alerts once (with **Paused until …** when a reset time is known; only limits get **Paused until**),
  automatic retries that fail the same kind again (limit after limit, overload after overload, trouble after trouble)
  are silent, and when auto-resume gives up one alert says **Stopped: couldn't resume; needs you**. A retry hitting
  another kind of failure, Resume now, a later reset and a finished run after a resume alert as usual, as do other
  failures and alerts without auto-resume or with it off. `contract.server.ts` exports the `Notice` server contract
  (`send` or keep an event key silent) that auto-resume's server calls; `send` can record another event key with the
  alert before pushing. Alerts does not require auto-resume.
- `push/` is Web Push on Node's crypto alone: RFC 8291 (encryption), RFC 8292 (VAPID), RFC 8030 (delivery).
- `service-worker.ts` is a worker of its own under `/x/jluzny.alerts/push/`. Pi's `/sw.js` is untouched.

Environment variables, mainly for tests: `PI_ALERTS_FINISHED_AFTER_MS`, `PI_ALERTS_SETTLE_MS`.

## Security

- The server's private key is made once and kept in Pi's vault, bound to the plugin's "Alerts" thing. It reaches no
  page, log or tool. If the vault loses it (a restore without its key), a new one is made and every device has to be
  turned on again.
- The server calls an address a browser gave it, so that has to be https, on the default port, with a public name; at
  every connection each address the name resolves to must be public. Redirects are not followed.
- A push service sees when an alert is sent, its size and this Pi's address (the contact RFC 8292 asks for), never its
  text. A lock screen does show the text: an answer's first line is whatever the agent wrote.
- A browser signed out of Pi gets no more alerts.

## Its name and its own repository

Its plugin name is `jluzny.alerts`, and this folder is also the root of <https://github.com/jluzny/pi-roam-alerts>. It was
`local.alerts` before 0.2.0: a rename starts it fresh, because its settings thing, its store, the vault key it makes and
its service worker's scope (`/x/jluzny.alerts/push/`) all carry the name. A browser's old sign-up under
`/x/local.alerts/push/` stays in the browser, gets no push (nothing sends to it) and does no harm; the new plugin has a
new key and no devices until each device is turned on again. Going back to 0.2.0's predecessor finds the old devices,
key and service worker as they were.

## Times in an alert

When auto-resume's alert says **Paused until**, the phone's push service worker formats that time in the phone's own time zone and locale from the timestamp; if it cannot (no `Intl` there), the server's formatted time, in the server's time zone, stays.

## When there is no alert

You get none for a session that is open and visible on any of your devices, for a subagent's own finish or failure (a
request a subagent raises does alert: it waits for you), when someone stops a run, or for work shorter than 30 seconds
(`FINISHED_AFTER_MS` in `contract.ts`). When an agent asks you something and ends its turn, only the question alerts. A
session's newer alert replaces its older one.
