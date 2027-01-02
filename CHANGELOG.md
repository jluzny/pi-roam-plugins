# Changelog

## 2027-01-02

The collection holds **Alerts**, **Early compaction**, **Free answer** and **Web tools**; the other plugins live in their
own repositories. See the [README](README.md) for all of them and their install commands.

### Added

- **Alerts** is back in the collection, with its history and tests. Its plugin name is still `jluzny.alerts`, so its
  devices and choices stay. If you installed Alerts from its own repository (`git:github.com/jluzny/pi-roam-alerts`),
  remove that source first with `pi-roam plugin remove git:github.com/jluzny/pi-roam-alerts`, or the whole update is
  refused; installing the collection while both are listed is refused too. A collection older than Alerts 0.2.0 has
  it as `local.alerts`, whose devices and choices start fresh under the new name.

### Removed from the collection

Updating the collection removes these plugins from Pi. **Update the collection first, then install** each one you
use from its own repository; its settings and stored data stay in Pi. Installing one before the update is refused,
because the old collection still offers the same plugin.

- **Agent switcher** — `pi-roam plugin install https://github.com/jluzny/pi-roam-agent-switcher`
- **Maki memory** — `pi-roam plugin install https://github.com/jluzny/pi-roam-maki-memory`
- **Plan & OpenSpec** — `pi-roam plugin install https://github.com/jluzny/pi-roam-plan-openspec`
- **Task list** — `pi-roam plugin install https://github.com/jluzny/pi-roam-tasks`. It has a new plugin name,
  `jluzny.tasks` 0.3.0 (it was `powerpack.tasks`), and needs Pi Roam 1.12 or newer: lists made under the old name stay
  stored and are hidden after the switch.

**Hermes** was never installed by the collection, but pulling the collection deletes the `hermes-bridge/` folder that
older clones had. If you ran Hermes from that folder, switch to
[its repository](https://github.com/jluzny/pi-roam-hermes-bridge) before you pull
([switching sources](https://github.com/jluzny/pi-roam-hermes-bridge/blob/main/docs/switching.md)); if you never used
it, nothing changes for you.
