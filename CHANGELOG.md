# Changelog

## 2027-01-02

The collection holds **Alerts**, **Early compaction**, **Free answer**, **Web tools** and **Plan & OpenSpec**; the other
plugins live in their own repositories. See the [README](README.md) for all of them and their install commands.

### Added

- **Alerts** is back in the collection, with its history and tests. Its plugin name is still `jluzny.alerts`, so its
  devices and choices stay.

### Removed from the collection

Updating the collection removes these plugins from Pi. Install each from its own repository to keep using it; its
settings and stored data stay in Pi.

- **Agent switcher** — `pi-roam plugin install https://github.com/jluzny/pi-roam-agent-switcher`
- **Maki memory** — `pi-roam plugin install https://github.com/jluzny/pi-roam-maki-memory`
- **Task list** — `pi-roam plugin install https://github.com/jluzny/pi-roam-tasks`. It has a new plugin name,
  `jluzny.tasks` 0.3.0 (it was `powerpack.tasks`), and needs Pi Roam 1.12 or newer: lists made under the old name stay
  stored and are hidden after the switch.

**Hermes** was never installed by the collection, so an update changes nothing for it; install it from
[its repository](https://github.com/jluzny/pi-roam-hermes-bridge) if you use it.
