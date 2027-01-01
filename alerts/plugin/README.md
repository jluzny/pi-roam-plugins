# Alerts

Leave your agents working and put Pi away. Your phone or computer tells you when one needs you, fails or finishes.

![The Alerts settings: three devices, and a switch each for "needs you", "fails" and "finishes"](docs/screenshot.png)

Made by [Jan Bureš](https://github.com/jan-bures/pi-roam-plugins): his Alerts plugin, under the MIT licence (see
[LICENSE](LICENSE)). This repository carries the changes made for it in
[these plugins](https://github.com/jluzny/pi-roam-plugins): a link to Auto-resume so a usage limit alerts once instead
of on every retry, **Paused until** in that alert, shown in the phone's own time zone, and another name
(`jluzny.alerts`) so it can be installed on its own.

## What you get

- **An alert on every device you choose**, also when Pi isn't open there. A tap opens the session.
- **Only what matters:** none for a session you are looking at, or for work shorter than 30 seconds.
- **Your choice:** a switch each for "needs you", "fails" and "finishes".
- **Alerts on request:** tell an agent "alert me when the build is green".
- **With [Auto-resume](https://github.com/jluzny/pi-roam-auto-resume):** one alert when a usage limit pauses a session,
  with when it goes on, and one when it gives up; no alert for each retry.

## Install

On Pi's **Plugins** page, press **Add plugin** and paste `https://github.com/jluzny/pi-roam-alerts`. Or, in a terminal
on Pi's computer:

```sh
pi-roam plugin install https://github.com/jluzny/pi-roam-alerts
```

You need Pi Roam 1.12 or newer (it is what this was built and tried with) and `git`; it was tried on Linux only. Alerts
need Pi over **https**, or a browser on Pi's own computer.

> [!IMPORTANT]
> Plugins run with the same rights as Pi itself. Look through the code before you install it, here and anywhere else.

**Already use the collection?** Update it first
([github.com/jluzny/pi-roam-plugins](https://github.com/jluzny/pi-roam-plugins)): the update removes Alerts from the
collection, so this one takes its place. A collection older than Alerts 0.2.0 has its copy as `local.alerts`, which
would run beside this one and send every alert twice. [Jan Bureš's original](https://github.com/jan-bures/pi-roam-plugins)
has another name too, so keep one copy of Alerts.

**Coming from the collection?** Update the collection first: it removes its Alerts copy. The plugin's name is the same
(`jluzny.alerts`), so your devices and choices come back as they were.

**Coming from an old copy?** An older copy's plugin name was `local.alerts`, so Pi starts this one fresh:
- **Your devices are not carried over.** On every device, open Pi's settings and turn alerts on again, as below.
- **Your choices start again at their defaults:** "An agent needs you", "An agent fails" and "An agent finishes" are
  all on again, **Hide details** is off (so lock screens show the text again), and Pi's Settings → **Alert messages**
  is on again. Set them as you had them.
- Your old copy's devices and choices stay stored in Pi, unused, and the sign-up already in each browser is left behind
  and does no harm: there is nothing to clear. Going back to the older version finds them as they were.

## Use it

1. On the device that should get alerts, open Pi → your settings (the gear) → **Alerts**.
2. Press **Turn on** and allow notifications when the browser asks.
3. Press **Send a test** beside the device.

Repeat this on each device. On an iPhone or iPad, first add Pi to the Home Screen (tap Share, then **Add to Home
Screen**), open Pi from its icon, then turn alerts on there.

## Good to know

- **A lock screen shows the text**, such as the first line of an answer. **Hide details** leaves it out.
- Alerts travel through your browser maker's push service (Google, Microsoft, Mozilla or Apple). It can see when an alert
  is sent, not what it says.
- An agent may send you at most ten alerts in ten minutes. Pi's Settings → **Alert messages** turns these off.
- Signing a browser out of Pi stops its alerts.
- Your own settings only: everyone turns alerts on for their own devices, in their own settings.

## Support

Something broken or missing? [Open an issue](https://github.com/jluzny/pi-roam-alerts/issues). This is a spare-time
project, so there is no promised reply time. Agents look into reports and draft answers; the maintainer of this
repository (@jluzny) approves every reply. Please report problems of this version here, not to Jan Bureš: the changes
from his original are not his.

## More

- [How Alerts works inside](docs/how-it-works.md): when there is an alert, delivery, security, how it works with
  Auto-resume

Its tests and development live here; the other plugins live in
[github.com/jluzny/pi-roam-plugins](https://github.com/jluzny/pi-roam-plugins). Pull requests go here. This plugin is
[MIT](LICENSE), Copyright (c) 2026 Jan Bureš.
