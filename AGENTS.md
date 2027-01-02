# Working on these plugins

Each plugin has a folder: `<name>/plugin/` is what Pi runs, `<name>/test/` its tests. The live Pi loads these very
folders, and any apply delivers every pending edit in all of them, so finish and test a change before it is applied.

## Owner's rules
- **This repository is public**: whatever is committed is release quality. No personal paths, host names or private
  repositories; say plainly what a plugin needs and doesn't do; keep the licence notice of code taken from others.
- **Subagents never touch the live Pi**: no `pi__control__plugins__*` install, apply, restart or switch, no `pi-roam`
  apply/restart/stop/plugin install, no change to `~/.config/pi`, `~/.local/share/pi`, systemd, Tailscale or DNS. The main
  agent reviews and applies. `pi-roam plugin check <name>/plugin` is fine (it only reads files).
- Other apps, browsers and agents run on this machine: never kill by name (`pkill`, `killall`), only PIDs you
  started. Subagents make no commits or pushes. Send nothing to outside services or people.
- Never read, print or copy the contents of credential files (`~/.claude/.credentials.json`, `~/.codex/auth.json`,
  `~/.pi/agent/auth.json`, Pi's vault). Test with fakes.
- Memory is short: run anything heavy (test servers, Chromium, models) as `./heavy.sh <command>`, which queues it
  (`HEAVY_TIMEOUT` seconds, 420 by default). Plain `tsc` and `biome` need no lock.
- `heavy.sh` caps each run in its own systemd user scope (`HEAVY_MEMORY`, default `4G`, no swap, OOM score
  1000 so it is killed first if the machine runs out); without a systemd user manager it prints a note and runs uncapped.

## Where a plugin lives
The owner's rule (2027-01-02): **a small modification of someone else's plugin stays in this collection; a plugin that is
ours or highly extended gets its own repository.** Decide before adding one, and again when one has grown.

The Pi's `pi.json` `plugins.sources` is the one list of what it loads, each entry pinned to a full commit. A git source
loads every plugin its repository lists.

| The plugin | Where it lives |
| --- | --- |
| Its own repository, unchanged by us | Not here: a `pi.json` line pinned to upstream |
| Its own repository, patched by us | A GitHub fork, pinned in `pi.json`; open the pull request, and once merged pin upstream again and drop the fork |
| One folder of a larger repository, unchanged or with small changes by us | Here, as a git subtree |
| Highly extended by us | Its own repository, with the upstream history, licence and credit |
| Our own, or our port of something else | Its own repository |

- Small or highly extended: compare the code lines without tests. Mostly upstream's is small (Alerts 95%); about half or
  less is highly extended (Plan & OpenSpec 48%). In between, ask the owner.
- Moving a plugin keeps its internal name, or its stored settings start afresh. Never let two sources offer the same
  name: Pi refuses them.
- The root `README.md` is the overview of all our plugins. One with its own repository keeps its place there: picture (a
  small copy in `docs/images/`), short description, link and install command. All plugins stand in one table, each with a
  flag: "In this collection" or "Own repository". Update the page when a plugin moves or is added.
- No git submodules: keep each source its own `pi.json` line.
- Upstream's code is reviewed before its first pin and before each pin move; try a new source on a throwaway Pi first.
- In a fork, keep general fixes in their own commits on a branch; keep the licence.

### Subtrees here
Ordinary folders, linked to their upstream's history. Keep their `LICENSE` (the root one covers `compaction`;
Alerts keeps Jan Bureš's in `alerts/plugin/LICENSE`).

| Folder | Upstream repository and folder |
| --- | --- |
| `alerts/` | <https://github.com/jan-bures/pi-roam-plugins> `alerts/` |
| `web-tools/plugin/` | <https://github.com/irfansofyana/my-pi-roam> `plugins/web-tools/` (name stays `web-tools`) |
| `compaction/` | <https://github.com/jan-bures/pi-roam-plugins> `compaction/` |
| `plan-openspec/plugin/` | <https://github.com/T3-Venture-Labs-Limited/pi-roam-plugins> `openspec-view/` (plugin name is `local.plan-openspec`) |
| `free-answer/plugin/` | <https://github.com/mirkobozzetto/pi-roam-setup> `free-answer/` |

- From upstream: `scripts/upstream.sh alerts|compaction|free-answer|openspec|web-tools`, on a clean tree; then resolve, check and test.
- Never squash or rebase away the link and upstream merge commits: they are the next update's base.
- Commit general fixes apart from our own (IBKR or owner-specific) changes, so they can go upstream.
- To upstream: `git format-patch --relative=<folder>`, then `git am --directory=<upstream folder>` in a GitHub fork of
  the upstream repository (made at the first pull request). Nothing is sent without the owner's yes.
- openspec's server tests need a real `openspec` on `PATH`: mise's shim has no version in temporary folders.
  `PATH=$(dirname "$(cd <project> && mise which openspec)"):$PATH`.

## Moved out
These plugins were in this collection and now have their own repository, installed from GitHub, with its tests,
development and release steps there. Alerts had its own repository for a short while and is back here.

| Plugin | Own repository | Name | Last commit here |
| --- | --- | --- | --- |
| Auto-resume | <https://github.com/jluzny/pi-roam-auto-resume> | `jluzny.auto-resume` (keeps its own copy of Alerts' notice contract, `alerts-notice.ts`) | `1fc486c` |
| Agent switcher | <https://github.com/jluzny/pi-roam-agent-switcher> | `local.switcher` (builds on Dan Bachelder's threads) | `4197690` |
| Task list | <https://github.com/jluzny/pi-roam-tasks> | `jluzny.tasks` (was `powerpack.tasks`; Shariq Riaz's MIT plugin; lists stored under the old name stay and are hidden) | `4197690` |
| Maki memory | <https://github.com/jluzny/pi-roam-maki-memory> | `maki.memory` (port of Tony Solomonik's maki memory plugin, MIT) | `4197690` |
| Hermes | <https://github.com/jluzny/pi-roam-hermes-bridge> | `hermes-bridge` (never in `chord.plugins`; install it from GitHub) | `4197690` |

- Their stored settings belong to those names (renaming starts them afresh). The plugins still here keep their names:
  the subtrees keep upstream's, Alerts keeps `jluzny.alerts`, and the rest are `local.<name>`.
- `1fc486c` is the last commit with `auto-resume/` here and `4197690` the last with `switcher/`, `maki-memory/`,
  `hermes-bridge/` and `tasks/`: compare against them to see what the move changed. Their small pictures stay in
  `docs/images/`.

## Alerts
Alerts is Jan Bureš's plugin (MIT, keep his `LICENSE`), with small changes here: its name is `jluzny.alerts` and it
works with Auto-resume. It lived for a short while in <https://github.com/jluzny/pi-roam-alerts>, whose history and
commits are here under `alerts/plugin/` and `alerts/test/`; that repository now only says where it lives.

- Its plugin name is `jluzny.alerts`: its service worker lives under `/x/jluzny.alerts/push/`, its settings thing and
  store are named after it, and Auto-resume's `alerts-notice.ts` binds to that name. Renaming it again starts its
  devices and settings afresh.
- The folder stands alone: nothing in `alerts/plugin/` imports outside it, and `alerts/test/package.test.ts` guards
  that, the links, the manifests, the licence and that its `package.json` carries no dependencies or npm settings.
- Don't install it beside Jan Bureš's original: his has another name, so both would run and send every alert twice. A
  collection older than Alerts 0.2.0 has it as `local.alerts`, which would run beside it: update that one first.
- `alerts/` is the git subtree of <https://github.com/jan-bures/pi-roam-plugins>: change as little as possible there
  so `scripts/upstream.sh alerts` merges cleanly, and resolve its `plugin.json`, `README.md` and `package.json` with
  ours.
- Peer range `^1.12.0`: Alerts was built and tried on Pi Roam 1.12; older releases were not tried. Auto-resume's stays
  `^1.11.0`, which it was tried on.

## Documentation
- `README.md` files are for people deciding whether to use a plugin and how: what it does for them, one picture, install,
  use, good to know. About one screen, everyday words, no code names.
- Everything deeper goes to `<name>/plugin/docs/<topic>.md`: how it works, exact rules, formats, limits, tests. Pi's agents
  read these by topic (`pi__docs__tools__read`, id `<plugin name>:<topic>`), so start each with a `# Title` and one short
  paragraph, and use headings that say what follows.
- Each plugin has one large picture on its page (`<name>/plugin/docs/screenshot.png`, 1600 px wide) and a small one on the
  root README (`docs/images/<name>.png`, 640x480); the small ones of the moved-out plugins stay here. They show
  invented data, in the light theme, and have alt text.
- In subtrees keep upstream's README, but for the picture, unless ours differs a lot: each change makes merges harder.
- `mnemosyne/` is retired: kept for its history and tests, not in `chord.plugins`, so no Pi installs it.
- After a Pi Roam update look first at the plugins that read marks in Pi's own page: `alerts/` (settings and
  preferences), `free-answer/` (the question form), and the moved-out plugins in their own repositories (Agent
  switcher's `focus.ts`).

## Setup
- Node 26.15.1 or newer, on `PATH`; no global npx. Pi Roam's install carries its node under
  `${PI_ROAM_INSTALL:-$HOME/.local/share/pi/install/current}/node/bin`.
- `./setup.sh` fills `node_modules` with tsc, biome, the test tools and a copy of the installed Pi Roam
  (`PI_ROAM_INSTALL` defaults to `$HOME/.local/share/pi/install/current`). Don't run npm in the root yourself.
- Pi Roam's docs and source: `node_modules/@earendil-works/pi-roam/` (`docs/`, `plugins/*` as source with a README
  each, `src/api`). `src/things` is not shipped: read `dist/src/things/*.d.ts` and `.js`.
- Start with `docs/writing-plugins.md`, then the recipe you need in `docs/recipes.md` (find by heading), and
  `docs/ui-extension-points.md`. `docs/target-api.md` is huge: read by section only.
- `alerts/` is a finished example with server, worker, page, unit and real-browser tests.

## Things that cost time before
- The plugin folder may not hold a copy of pi-roam in `node_modules`, and no stray compiled `.js` beside `.ts` facets
  (always `tsc --noEmit`; the root tsconfig already emits nothing).
- Prefer no dependencies: Node has crypto, fetch, WebSocket and SQLite built in. If you truly need a package, put it in
  `<name>/plugin/package.json` and install it there with `--ignore-scripts`, and say so in your report.
- `plugin.json` needs `version`; names are `local.<name>`, kebab case; `pi.` is refused. The subtrees keep their
  upstream's name; Alerts keeps `jluzny.alerts`, and the moved-out plugins keep theirs (see "Moved out").
- `RequestId` and other ids may be type-only: `str<RequestId>()`. `invalid()` takes a fixed set of reasons (`"args"`).
- A registry is read from an object's `self` (`contribute(host, id, (self) => …)`), never from the facet's setup.
- Agent tools that only switch on and off: `toolSwitches`, `serveToolSwitches`, `switchedTools`, `switchesTools`,
  `switchesPage` (`docs/harness.md` "Agent tools"). Tool names: `agentTool(Kind.name, "verb")`.
- Pi's data and state folders are hidden from agents' tools. Files agents must read go elsewhere in the home
  (`ServerRuntime.home`, which is a temporary folder in tests).
- Every write to a server object is checked there, as the caller (`ctx.principal`): never trust the page.
- Quick tests: `npm run test:unit` runs the pure tests (~1 s, no lock); `./scripts/test.sh <file>...` runs a file or
  a few (`browser.test.ts` sets the browser env itself; `--name <pattern>` for one case). `npm test` stays the full gate.
- Browser tests: `npm run test:browser` (or `./scripts/test.sh <name>/test/browser.test.ts`), which sets
  `PI_ROAM_BROWSER_TESTS=1` and `PI_ROAM_SHOTS=$PWD/<name>/shots/` for the run. Each browser file runs in a scope
  of its own, one after another: one browser file peaks near 2 GB of heavy.sh's 4 GB, so they are not in `npm test`.
- Parallel files share the scope's 4 GB: a server test file peaks near 0.8 GB, so the npm scripts and
  `scripts/test.sh` keep `--test-concurrency=3` (three files at most at once; more dies in its own scope).
- Tests: `./heavy.sh node --disable-warning=ExperimentalWarning --import @earendil-works/pi-roam/v1/testing/register
  --test --test-timeout=120000 "<name>/test/*.test.ts"`. Session address: `/w/<pi>/<project>/<session>`.
- Look at your own screenshots (desktop and phone, light and dark) with the read tool before you call the page done.

## Quality
- Texts in `messages.ts`, plain and short. Look and behave like the built-in plugins: Elanor components, their
  tokens, no colours of your own. Works on a phone. Keyboard and screen reader usable.
- Comments say why, not what. Small files. No speculative options.
- Done means: `tsc --noEmit -p .` has no errors in your folder, `biome check --write <name>` is clean,
  `pi-roam plugin check` has no errors, and tests cover the main path end to end plus the refusals that matter.

## Report (your final answer)
What a person can now do; how to try it in two minutes; what you tested and the result; what doesn't work or was left
out; anything risky, any dependency, any setup the owner must do; the screenshot paths. Be exact about what you did not
verify. If the platform's API can't do something properly, say so instead of working around a safeguard.

## Questions
Never ask the owner directly (no question, secret or sign-in cards). Send it to the main agent (`main`) with your
recommendation, and carry on with what doesn't depend on it. The main agent settles it or asks him.
