# Changelog

## [0.2.0]

First release on its own, as `jluzny.alerts`.

- Its plugin name is `jluzny.alerts` (it was `local.alerts` in the collection), so Pi starts it fresh: every device
  turns alerts on again in Pi's settings, the three alert switches and Pi's **Alert messages** are on again, and
  **Hide details** is off again (lock screens show the text). Devices and choices of the old copy stay stored and come
  back by going back to the older version.
- An optional link to Auto-resume: one alert per failure instead of one for every retry, and **Paused until** in the
  alert.
- **Paused until** shows the time in the phone's own time zone.
