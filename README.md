# Pi Roam plugins

The plugins I use in [Pi Roam](https://pi.dev).

| Folder | What it does | Source |
| --- | --- | --- |
| [`alerts`](alerts/plugin/README.md) | Push alerts on phone and desktop when an agent needs you, fails or finishes | [jan-bures](https://github.com/jan-bures/pi-roam-plugins) |
| [`auto-resume`](auto-resume/plugin/README.md) | Resumes a session's main agent after a usage limit, overload, server error or dropped connection | this repository |
| [`compaction`](compaction/plugin/README.md) | Long conversations summarized earlier, from a size you choose | [jan-bures](https://github.com/jan-bures/pi-roam-plugins), with changes |
| [`maki-memory`](maki-memory/plugin/README.md) | maki's project memory notes, shared with maki | this repository |
| [`mnemosyne`](mnemosyne/plugin/README.md) — retired, not in `chord.plugins` | Agents search and, if you allow it, save a Hermes profile's long-term memory | this repository |
| [`openspec`](openspec/plugin/README.md) | A project's OpenSpec changes and specs beside the chat | [Superdao](https://github.com/T3-Venture-Labs-Limited/pi-roam-plugins) (MIT), with changes |
| [`tasks`](tasks/plugin/README.md) | A session's checklist, shared by the agent and you | [Shariq Riaz](https://github.com/shariqriazz/pi-roam-power-pack) (MIT) |
| [`switcher`](switcher/plugin/README.md) | Ctrl+Tab through sessions and subagents | this repository |
| [`web-tools`](web-tools/plugin/README.md) | Web search and page reading for agents, with your Tavily or Exa key | [Irfan Sofyana Putra](https://github.com/irfansofyana/my-pi-roam) (MIT) |

Each folder has `plugin/`, which Pi runs, and its tests. The plugins work without each other. `mnemosyne` is kept for
its history and tests but is not listed in `chord.plugins`, so a Pi installing this repository does not get it.

## Install on a Pi

The repository as one plugin source, pinned to a commit (its `chord.plugins` lists the plugins):

```sh
pi-roam plugin install "git:github.com/jluzny/pi-roam-plugins@<commit>" --yes
```

Or list it in the Pi's `pi.json`: `"plugins": { "sources": ["git:github.com/jluzny/pi-roam-plugins@<commit>"] }`.

Or each plugin as a folder of its own:

```sh
git clone https://github.com/jluzny/pi-roam-plugins ~/Projects/pi-roam-plugins
cd ~/Projects/pi-roam-plugins
for plugin in */plugin; do pi-roam plugin install "$PWD/$plugin" --yes; done
```

Pi runs the plugins from these folders: keep them where they are. After an edit, **Apply** on the Plugins page (or
`pi-roam apply`) loads every changed plugin at once.

## Work on them

`./setup.sh` once, and after each Pi Roam update. Then `npm run check` and `npm test`, and `npm run test:browser`
for the tests in a real page. [`AGENTS.md`](AGENTS.md) has the rules and what cost time before.

After a Pi Roam update look first at `switcher`, which reads marks in Pi's own page.

`alerts`, `compaction`, `openspec`, `tasks` and `web-tools` are git subtrees of their sources: `scripts/upstream.sh <name>` merges what is new there.
A plugin with a repository of its own is not copied here: it is loaded from upstream, or from a fork while we carry a
patch ([`AGENTS.md`](AGENTS.md), "Third-party plugins").

## Credits

Much of the work here is other people's.

- **Jan Bureš**, [pi-roam-plugins](https://github.com/jan-bures/pi-roam-plugins): `alerts` and `compaction` are his plugins,
  and this repository began as a fork of his, with its tooling and ways of testing.
- **Superdao** and [T3 Labs](https://github.com/T3-Venture-Labs-Limited/pi-roam-plugins): `openspec` is their
  `openspec-view`.
- **Shariq Riaz**, [pi-roam-power-pack](https://github.com/shariqriazz/pi-roam-power-pack): `tasks` is his plugin.
- **Irfan Sofyana Putra**, [my-pi-roam](https://github.com/irfansofyana/my-pi-roam): `web-tools` is his plugin.
- **Tony Solomonik**: `maki-memory` is a port of the memory plugin of his maki.
- **Dan Bachelder**, [pi-roam-threads](https://github.com/dbachelder/pi-roam-threads): `switcher` adapts his work to
  tell what is waiting for you.

I follow the upstream of `alerts`, `compaction`, `openspec`, `tasks` and `web-tools`, and will offer any relevant
fix or improvement made here to its authors. If you are one of them and see something you want, or something I should
credit differently, a pull request is welcome.

## License

[MIT](LICENSE). `openspec`, `maki-memory`, `tasks` and `web-tools` keep their authors' notices
([openspec](openspec/plugin/LICENSE), [maki-memory](maki-memory/plugin/LICENSE), [tasks](tasks/plugin/LICENSE), [web-tools](web-tools/plugin/LICENSE)).
