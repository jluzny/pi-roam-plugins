# Alerts

Leave your agents working and put Pi away. Your phone or computer tells you when one needs you, fails or finishes.

![The Alerts settings: three devices, and a switch each for "needs you", "fails" and "finishes"](docs/screenshot.png)

## What you get

- **An alert on every device you choose**, also when Pi isn't open there. A tap opens the session.
- **Only what matters:** none for a session you are looking at, or for work shorter than 30 seconds.
- **Your choice:** a switch each for "needs you", "fails" and "finishes".
- **Alerts on request:** tell an agent "alert me when the build is green".

## Install

It comes with [these plugins](https://github.com/jluzny/pi-roam-plugins#install). It needs Pi over **https**, or a browser
on Pi's own computer.

## Use it

1. On the device that should get alerts, open Pi → your settings → **Alerts**.
2. Press **Turn on** and allow notifications when the browser asks.
3. Press **Send a test**.

Repeat this on each device. On an iPhone or iPad, first add Pi to the Home Screen and open it from there.

## Good to know

- **A lock screen shows the text**, such as the first line of an answer. **Hide details** leaves it out.
- Alerts travel through your browser maker's push service (Google, Microsoft, Mozilla or Apple). It can see when an alert
  is sent, not what it says.
- An agent may send you at most ten alerts in ten minutes. Pi's Settings → **Alert messages** turns these off.
- Signing a browser out of Pi stops its alerts.

## More

- [How it works inside](docs/how-it-works.md): when there is an alert, delivery, security

Made by [Jan Bureš](https://github.com/jan-bures/pi-roam-plugins), with changes made here.
