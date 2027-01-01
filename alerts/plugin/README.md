# Alerts

Leave your agents working and put Pi away. Your phone or computer tells you when one needs you, fails or finishes. A
plugin for [Pi Roam](https://pi.dev/roam).

![The Alerts settings: three devices, and a switch each for "needs you", "fails" and "finishes"](docs/screenshot.png)

Made by [Jan Bureš](https://github.com/jan-bures/pi-roam-plugins). This version also works together with
[Auto-resume](https://github.com/jluzny/pi-roam-auto-resume): a usage limit alerts you once, with the time the session
goes on, and not again for every try.

## What you get

- **An alert on every device you choose**, also when Pi isn't open there. A tap opens the session.
- **Only what matters:** none for a session you are looking at, or for work shorter than 30 seconds.
- **Your choice:** a switch each for "needs you", "fails" and "finishes".
- **Alerts on request:** tell an agent "alert me when the build is green".

## Install

On Pi's **Plugins** page, press **Add plugin** and paste `https://github.com/jluzny/pi-roam-alerts`. Or, in a terminal
on Pi's computer:

```sh
pi-roam plugin install https://github.com/jluzny/pi-roam-alerts
```

It needs Pi Roam 1.12 or newer and `git`, and Pi over **https** or a browser on Pi's own computer.

Use either this version or Jan's original. With both, every alert comes twice.

> [!IMPORTANT]
> Plugins run with the same rights as Pi itself. Look through the code before you install it.

## Use it

Do this on each device that should get alerts:

1. Open Pi's Settings (the gear), choose **Profile** or **Preferences**, and open **Alerts** under **Your
   preferences**.
2. Press **Turn on** and allow notifications when the browser asks.
3. Press **Send a test**.

On an iPhone or iPad, first add Pi to the Home Screen (tap Share, then **Add to Home Screen**) and open it from there.

## Good to know

- **A lock screen shows the text**, such as the first line of an answer. **Hide details** leaves it out.
- Alerts travel through your browser maker's push service (Google, Microsoft, Mozilla or Apple). It can see when an
  alert is sent, not what it says.
- An agent may send you at most ten alerts in ten minutes. Pi's Settings → **Alert messages** turns these off.
- Signing a browser out of Pi stops its alerts.
- Tested on Linux with Pi Roam 1.12.

## Help

Something broken or missing? [Open an issue](https://github.com/jluzny/pi-roam-alerts/issues) here, not with Jan. This
is a spare-time project, so there is no promised reply time. Agents help with the answers; I approve each one.

[How it works inside](docs/how-it-works.md) · [Changelog](CHANGELOG.md) · [MIT licence](LICENSE), © 2026 Jan Bureš
