# Changelog

## [0.2.1]

Alerts now lives only in this repository: its tests, development and releases moved here from
[github.com/jluzny/pi-roam-plugins](https://github.com/jluzny/pi-roam-plugins).

- **Updating the collection removes Alerts from your Pi.** Install it from this repository right after; its plugin name
  is still `jluzny.alerts`, so its settings and devices come back. On a collection older than Alerts 0.2.0, update it
  first: its copy is still `local.alerts`, so it would run beside this one.
- The plugin's code is unchanged from the collection's commit `1fc486c`, which carries Jan Bureš's Alerts plugin (MIT)
  and the changes made in the collection since.

## [0.2.0]

First release on its own, as `jluzny.alerts`.

- Its plugin name is `jluzny.alerts` (it was `local.alerts` in the collection), so Pi starts it fresh: every device
  turns alerts on again in Pi's settings, the three alert switches and Pi's **Alert messages** are on again, and
  **Hide details** is off again (lock screens show the text). Devices and choices of the old copy stay stored and come
  back by going back to the older version.
- An optional link to Auto-resume: one alert per failure instead of one for every retry, and **Paused until** in the
  alert.
- **Paused until** shows the time in the phone's own time zone.
