# Auto-resume

Your agent stopped at a usage limit in the middle of its work? Auto-resume waits and lets it go on, without you.

![A session paused by a usage limit: two failed-answer lines, then "Paused until 18:52" with Resume now and Cancel under the message box](docs/screenshot.png)

## What it does

- **After a usage limit:** the session goes on shortly after the limit resets, for a 5-hour or a weekly limit.
- **After a dropped connection, a server error or an overloaded model:** it tries again after a growing wait.
- **You stay in charge:** **Resume now** skips the wait, **Cancel** leaves the session stopped.
- **A reserve for operational work:** mark a project, and other sessions wait at the end of the 5-hour limit while
  marked ones keep working.
- **The agent knows what happened:** it is told when it stopped, and to check again what may have changed since.
- **With [Alerts](https://github.com/jluzny/pi-roam-alerts):** one alert when a session is paused by a limit, with
  when it goes on, and one if it gives up; no alert for every retry.

## Install

On Pi's **Plugins** page, press **Add plugin** and paste `https://github.com/jluzny/pi-roam-auto-resume`. Or, in a
terminal on Pi's computer:

```sh
pi-roam plugin install https://github.com/jluzny/pi-roam-auto-resume
```

You need Pi Roam 1.11 or newer and `git`; it was tried on Linux with Pi Roam 1.12, and its page was not tried on
1.11. It is on at once, for every session.

> [!IMPORTANT]
> Plugins run with the same rights as Pi itself. This one also lets agents work while you are away: if that isn't
> right for some work, turn it off or press **Cancel**. Look through the code before you install it, here and
> anywhere else.

**Already use the collection?** [github.com/jluzny/pi-roam-plugins](https://github.com/jluzny/pi-roam-plugins) has
Auto-resume too. Don't add this one on the same Pi: Pi refuses the second of the two, and if the whole collection is
the second, it refuses every plugin in it. If your collection is older than 0.2.0, update it first: the older copy has
another name (`local.auto-resume`), so both would run.

**Coming from `local.auto-resume`?** The name changed to `jluzny.auto-resume` in 0.2.0, so Pi starts Auto-resume fresh:
**Resume automatically** is on again (even where it was off), the reserve is off and no project is marked, and sessions
paused at that moment are forgotten: they stay stopped until you write to them. Your old settings stay stored and come
back if you go back to the older version. The collection's update to 0.2.0 also renames Alerts; turn alerts on again on
each device, as [Alerts](https://github.com/jluzny/pi-roam-alerts) says.

## Use it

There is nothing to do. When a session stops, look under its message box:

| You see | What it means |
| --- | --- |
| **Paused until 02:00** | The limit's reset time is known. The session goes on then. |
| **Trying again at 23:10** | The reset time isn't known, or the connection failed. It tries again then. |
| **Stopped after 8 tries** | It gave up. Press **Resume now** when you want another try. |
| **Couldn't resume** | The session could not be started for about a day. |
| **On hold until 02:00** | The reserve is on and this session is waiting for the 5-hour limit to reset. |

![An animation: while the session shows "Paused until 18:52" the composer waits, and once it resumes there is a muted note "Resumed after a limit, paused 18:37–18:38" and the agent's answer goes on](docs/resumed.gif)

Pi's Settings → **Auto-resume** has the switch, the reserve and the projects marked for operational work. It also
shows how much of your plan is used and when it resets.

## Keep a reserve for operational work

![A held session: "On hold until 20:38. The last 20% of the 5-hour limit is kept for operational work." with Resume now](docs/reserve.png)

Under **Settings → Auto-resume**, set **Keep for operational work** to 5–50% and mark your operational project. Once
the provider's 5-hour limit reaches 100% minus that percentage, sessions outside the marked projects wait before their
next request and go on by themselves when the window resets; marked projects are never held.

- A held session shows **On hold until 02:00** under its message box. **Resume now** frees that session until the
  window resets; your messages to a held session wait like the rest.
- **Stop** ends a held run at once. Changing the model doesn't free it: stop and send again.
- Nothing is held until you mark a project, and the reserve is off as shipped.
- It works with Claude, OpenAI Codex and OpenCode Go, the plans whose usage it reads. Other providers are never held.

What a reserve doesn't cover: requests already under way finish; compaction, cache warming and small helper calls
aren't held; use between two reads is missed; other tools and other Pi instances on the same plan aren't held; a
marked session that waits on a held one (another agent, an automation elsewhere) waits while it is held; a held
session keeps its worker process (about 110 MB measured).

## What it reads, and what it sends where

- **Usage pages.** It reads how much of your plan is used, and when it resets, only for the three plans below, and
  only with the sign-in you already made in Pi:
  - **Claude**, signed in to Anthropic: `https://api.anthropic.com/api/oauth/usage`, with your sign-in's token as a
    Bearer header.
  - **OpenAI Codex**, signed in to OpenAI Codex: `https://chatgpt.com/backend-api/wham/usage`, with that sign-in's
    token, and the account id from the token as `chatgpt-account-id`.
  - **OpenCode Go**: `https://opencode.ai/zen/go/v1/usage`, with that provider's API key as Pi keeps it.
- **How.** A plain GET each time, with `user-agent: pi-roam-auto-resume/0.2`, a 15-second timeout, no redirect,
  and at most 64 KB of answer. It asks when a session hit a limit or an overload, while a reserve is on and sessions
  are working, and when you open Settings → Auto-resume or press **Check again**; normally at most once a minute per
  plan. To get the token it asks Pi to authorize the read, and Pi may refresh an expired sign-in then. It reads only
  the usage and reset times out of the answer.
- **Never.** Your token goes only to the address above for its own plan; a provider with a custom address is not
  contacted at all. There is no telemetry and no other network request.
- **Resumed runs.** A resume is an ordinary "continue" sent by Pi to the session's own model provider, with the
  session's own sign-in, as if you wrote it.

## Which plans it can read

- **Claude:** 5-hour, weekly and per-model weekly windows, with exact reset times.
- **OpenAI Codex:** its two windows.
- **OpenCode Go:** rolling, weekly and monthly windows.
- **Others:** no reset time is read. The time in the error message is used if there is one; else it tries after 5, 15
  and 30 minutes, then every hour.

## Good to know

- It never resumes when credit has run out, a sign-in failed or the conversation is too long. Waiting doesn't help
  there.
- It leaves a session alone once you wrote to it, stopped it, archived it or changed its model.
- The usage addresses are not published by the providers. One may stop answering one day; the plugin then falls back
  to the waits above or to the reset time in the error message.
- The one-alert-per-failure link needs [our Alerts](https://github.com/jluzny/pi-roam-alerts) (`jluzny.alerts`). With
  Jan Bureš's original Alerts (still named `local.alerts`) you get an alert for every retry.

## Turn it off

- **For a while:** Settings → **Auto-resume** → **Resume automatically** off. Every waiting pause is dropped and
  every hold freed: a held session goes on at once, a paused one stays stopped until you write to it. Your settings
  stay.
- **For good:** on the **Plugins** page turn Auto-resume off or remove it, or run
  `pi-roam plugin remove https://github.com/jluzny/pi-roam-auto-resume` on Pi's computer.

## How it was tested

Pauses, retries, holds and alerts were tested with a fake model and fake usage readings, not against a real limit.
Claude's 5-hour and weekly usage readings were confirmed live once, on 30 December. The Codex and OpenCode Go readers
were tried only with made-up answers. It was tried on Linux with Pi Roam 1.12; its page was not tried on 1.11.

## Support

Something broken or missing? [Open an issue](https://github.com/jluzny/pi-roam-auto-resume/issues). This is a
spare-time project, so there is no promised reply time. Agents look into reports and draft answers; the maintainer of
this repository (@jluzny) approves every reply.

## More

- [How it works inside](docs/how-it-works.md): every rule, the errors it knows, what the Settings page can say
- [The usage reserve for agents](docs/reserve.md): when a session is held, which windows are read, what is stored,
  every limit

Development, tests and the other plugins live in
[github.com/jluzny/pi-roam-plugins](https://github.com/jluzny/pi-roam-plugins); pull requests go there. The usage
readers come from another project, see [LICENSE-THIRD-PARTY](LICENSE-THIRD-PARTY). This plugin is [MIT](LICENSE).
