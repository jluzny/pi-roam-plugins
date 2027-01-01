# Changelog

## [0.2.0]

First release as its own plugin, `jluzny.auto-resume`.

- Resumes a session's main agent by itself after a usage limit, an overload, a server error or a dropped connection.
- A reserve for operational work: mark a project and other sessions wait at the end of the 5-hour limit while marked
  ones keep working.
- One alert per failure when Alerts is installed.
- Coming from `local.auto-resume` (or a collection before 0.2.0): the name changed, so Pi starts Auto-resume fresh.
  **Resume automatically** is on again, even where it was off; the reserve is off and no project is marked; sessions
  paused at that moment are forgotten and stay stopped until you write to them. The old data stays stored and comes
  back if you go back to the older version.
