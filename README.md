# Pi Roam plugins

The plugins I use in [Pi Roam](https://pi.dev).

| Folder | What it does | Source |
| --- | --- | --- |
| [`compaction`](compaction/plugin/README.md) | Long conversations summarized earlier, from a size you choose | [jan-bures](https://github.com/jan-bures/pi-roam-plugins), with changes |
| [`maki-memory`](maki-memory/plugin/README.md) | maki's project memory notes, shared with maki | this repository |
| [`openspec`](openspec/plugin/README.md) | A project's OpenSpec changes and specs beside the chat | [Superdao](https://github.com/T3-Venture-Labs-Limited/pi-roam-plugins) (MIT), with changes |
| [`switcher`](switcher/plugin/README.md) | Ctrl+Tab through sessions and subagents | this repository |

Each folder has `plugin/`, which Pi runs, and its tests. The plugins work without each other.

## Install on a Pi

```sh
git clone https://github.com/jluzny/pi-roam-plugins ~/Projects/pi-roam-plugins
cd ~/Projects/pi-roam-plugins
for plugin in */plugin; do pi-roam plugin install "$PWD/$plugin" --yes; done
```

Pi runs the plugins from these folders: keep them where they are. After an edit, **Apply** on the Plugins page (or
`pi-roam apply`) loads every changed plugin at once.

## Work on them

`./setup.sh` once, and after each Pi Roam update. Then `npm run check` and `npm test`; tests in a real page need
`PI_ROAM_BROWSER_TESTS=1`. [`AGENTS.md`](AGENTS.md) has the rules and what cost time before.

After a Pi Roam update look first at `switcher`, which reads marks in Pi's own page.

`compaction` and `openspec` are git subtrees of their sources: `scripts/upstream.sh <name>` merges what is new there.

## License

[MIT](LICENSE). `openspec` keeps [its own](openspec/plugin/LICENSE).
