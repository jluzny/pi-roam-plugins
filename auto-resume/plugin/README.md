# Auto-resume

Your agent stopped at a usage limit in the middle of its work? Auto-resume waits and lets it go on, without you.

![A session paused by a usage limit: "Paused until 19:55", with Resume now and Cancel under the message box](docs/screenshot.png)

## What you get

- **After a usage limit:** the session goes on shortly after the limit resets, for a 5-hour or a weekly limit.
- **After a dropped connection, a server error or an overloaded model:** it tries again after a growing wait.
- **You stay in charge:** **Resume now** skips the wait, **Cancel** leaves the session stopped.
- **The agent knows what happened:** it is told when it stopped, and to check again what may have changed since.

## Install

It comes with [these plugins](https://github.com/jluzny/pi-roam-plugins#install) and is on at once, for every session.

## Use it

There is nothing to do. When a session stops, look under its message box:

| You see | What it means |
| --- | --- |
| **Paused until 02:00** | The limit's reset time is known. The session goes on then. |
| **Trying again at 23:10** | The reset time isn't known, or the connection failed. It tries again then. |
| **Stopped after 8 tries** | It gave up. Press **Resume now** when you want another try. |
| **Couldn't resume** | The session could not be started for about a day. |

Pi's Settings → **Auto-resume** has the switch. It also shows how much of your plan is used and when it resets.

## Which plans it can read

- **Claude, OpenAI Codex and OpenCode Go**, signed in under Pi's Settings: the exact reset time.
- **Others:** the time in the error message if there is one, else it tries after 5, 15 and 30 minutes, then every hour.

## Good to know

- **It lets agents work while you are away.** If that isn't right for some work, turn it off or press **Cancel**.
- It never resumes when credit has run out, a sign-in failed or the conversation is too long. Waiting doesn't help there.
- It leaves a session alone once you wrote to it, stopped it, archived it or changed its model.
- To read reset times it asks your provider, with your own sign-in, at an address the provider has not documented. That
  may stop working one day; it then tries at the intervals above.
- With [Alerts](../../alerts/plugin/README.md) you get one alert when a session stops and one if it gives up, not one
  for every try.

## More

- [How it works inside](docs/how-it-works.md): every rule, the errors it knows, what the Settings page can say

The readers for the usage pages come from another project; see [LICENSE-THIRD-PARTY](LICENSE-THIRD-PARTY).
