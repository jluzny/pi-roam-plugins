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

## Third-party plugins
Decide before adding one (owner, 2026-12-29). The Pi's `pi.json` `plugins.sources` is the one list of what it loads, each
entry pinned to a full commit. A git source loads every plugin its repository lists.

| The plugin | Where it lives |
| --- | --- |
| Its own repository, unchanged by us | Not here: a `pi.json` line pinned to upstream |
| Its own repository, patched by us | A GitHub fork, pinned in `pi.json`; open the pull request, and once merged pin upstream again and drop the fork |
| One folder of a larger repository, or largely rewritten by us | Here, as a git subtree |
| Our own | Here |

- No git submodules: keep each source its own `pi.json` line.
- Upstream's code is reviewed before its first pin and before each pin move; try a new source on a throwaway Pi first.
- In a fork, keep general fixes in their own commits on a branch; keep the licence.

### Subtrees here
Ordinary folders, linked to their upstream's history. Keep their `LICENSE` (the root one covers `compaction`; Alerts has a
copy of it in its folder for its own repository).

| Folder | Upstream repository and folder |
| --- | --- |
| `alerts/` | <https://github.com/jan-bures/pi-roam-plugins> `alerts/` |
| `tasks/plugin/` | <https://github.com/shariqriazz/pi-roam-power-pack> `plugins/tasks/` (name stays `powerpack.tasks`) |
| `web-tools/plugin/` | <https://github.com/irfansofyana/my-pi-roam> `plugins/web-tools/` (name stays `web-tools`) |
| `compaction/` | <https://github.com/jan-bures/pi-roam-plugins> `compaction/` |
| `plan-openspec/plugin/` | <https://github.com/T3-Venture-Labs-Limited/pi-roam-plugins> `openspec-view/` (plugin name is `local.plan-openspec`) |
| `free-answer/plugin/` | <https://github.com/mirkobozzetto/pi-roam-setup> `free-answer/` |

- From upstream: `scripts/upstream.sh alerts|compaction|free-answer|openspec|tasks|web-tools`, on a clean tree; then resolve, check and test.
- Never squash or rebase away the link and upstream merge commits: they are the next update's base.
- Commit general fixes apart from our own (IBKR or owner-specific) changes, so they can go upstream.
- To upstream: `git format-patch --relative=<folder>`, then `git am --directory=<upstream folder>` in a GitHub fork of
  the upstream repository (made at the first pull request). Nothing is sent without the owner's yes.
- openspec's server tests need a real `openspec` on `PATH`: mise's shim has no version in temporary folders.
  `PATH=$(dirname "$(cd <project> && mise which openspec)"):$PATH`.

## Auto-resume's own repository
`auto-resume/plugin/` is also the root of <https://github.com/jluzny/pi-roam-auto-resume>, installed from GitHub. Its
README is the new repository's front page: links in it and in `docs/` stay inside the plugin folder, and its pictures
live in `auto-resume/plugin/docs/`. Its tests and development stay here and need Alerts.

- The plugin folder stands alone: nothing in it imports outside it, and it keeps its own copy of Alerts' notice contract
  (`alerts-notice.ts`, which binds by name, version and fingerprint: never edit `Notice` v1; add a version with
  `evolve`). `auto-resume/test/package.test.ts` guards both, and that `package.json`, `plugin.json` and
  `CHANGELOG.md` agree.
- Never install both it and the collection on one Pi: Pi refuses the second one (the whole collection if that is the
  second).
- A release, by hand, from a clean, pushed `main` here:
  1. Set the version in `auto-resume/plugin/package.json` and `plugin.json`, add the `CHANGELOG.md` entry, run the tests,
     commit, push.
  2. `S=$(git subtree split --prefix=auto-resume/plugin)`
  3. `git push https://github.com/jluzny/pi-roam-auto-resume.git $S:refs/heads/main $S:refs/tags/v0.2.0` (the tag is
     `v` and the version just set)
  4. Install it from GitHub on a throwaway Pi.
- The split takes a second, and a later split fast-forwards an earlier one, so never force-push. Push only releases
  there: an install without `@v<version>` follows `main`.
- `package.json` keeps `private: true` until npm day: then remove it and run `npm publish` in the plugin folder.

## Alerts' own repository
`alerts/plugin/` is also the root of <https://github.com/jluzny/pi-roam-alerts>, installed from GitHub. It is Jan Bureš's
plugin (MIT, keep his `LICENSE`), with the changes made here listed in its README. Its tests and development stay here.

- Its plugin name is `jluzny.alerts` (the collection's copy too): its service worker lives under
  `/x/jluzny.alerts/push/`, its settings thing and store are named after it, and Auto-resume's `alerts-notice.ts` binds
  to that name. Renaming it again starts its devices and settings afresh.
- The folder stands alone: nothing in it imports outside it, and `alerts/test/package.test.ts` guards that, the links,
  the manifests and the licence. Its README is the new repository's front page.
- Don't install it beside the collection or beside Jan Bureš's original: the collection's copy is refused (the whole
  collection when the collection is the second), but his original has another name, so it and this one would both run.
- `alerts/` stays the git subtree of <https://github.com/jan-bures/pi-roam-plugins>: change as little as possible there
  so `scripts/upstream.sh alerts` merges cleanly, and resolve its `plugin.json`, `README.md` and `package.json` with
  ours.
- A release, by hand, from a clean, pushed `main` here — not `git subtree split`: `alerts/` is a subtree of another
  repository, and the split of it would carry the whole collection's trees. Make one commit of the folder's tree alone,
  with the previous release as its parent so the push fast-forwards:
  1. Set the version in `alerts/plugin/package.json` and `plugin.json`, add the `CHANGELOG.md` entry, run the tests,
     commit, push.
  2. `P=$(git ls-remote https://github.com/jluzny/pi-roam-alerts.git refs/heads/main | cut -f1)` (empty for the first
     release), then `R=$(git commit-tree HEAD:alerts/plugin ${P:+-p $P} -m "vX.Y.Z")` (`X.Y.Z` the version just set).
  3. `git push https://github.com/jluzny/pi-roam-alerts.git $R:refs/heads/main $R:refs/tags/vX.Y.Z`
  4. Install it from GitHub on a throwaway Pi.
- Never force-push there: with the previous release as parent each push is a fast-forward. Push only releases: an
  install without `@v<version>` follows `main`. `package.json` keeps `private: true` until npm day.
- Peer range `^1.12.0`: Alerts was built and tried on Pi Roam 1.12; older releases were not tried. Auto-resume's stays
  `^1.11.0`, which it was tried on.

## Documentation
- `README.md` files are for people deciding whether to use a plugin and how: what it does for them, one picture, install,
  use, good to know. About one screen, everyday words, no code names.
- Everything deeper goes to `<name>/plugin/docs/<topic>.md`: how it works, exact rules, formats, limits, tests. Pi's agents
  read these by topic (`pi__docs__tools__read`, id `<plugin name>:<topic>`), so start each with a `# Title` and one short
  paragraph, and use headings that say what follows.
- Each plugin has one large picture on its page (`<name>/plugin/docs/screenshot.png`, 1600 px wide) and a small one on the
  root README (`docs/images/<name>.png`, 640x480). They show invented data, in the light theme, and have alt text.
- In subtrees keep upstream's README, but for the picture, unless ours differs a lot: each change makes merges harder.
- `mnemosyne/` is retired: kept for its history and tests, not in `chord.plugins`, so no Pi installs it.
- `hermes-bridge/` is on purpose not in `chord.plugins`: a listed plugin loads on every machine that takes the next pin,
  with or without Hermes, and on a machine that already has a local copy of the same name it clashes (Pi refuses both).
  Install it from a folder, `hermes-bridge/plugin`. Its name stays `hermes-bridge` (no `local.`): stored settings
  belong to that name.
- `hermes-bridge` tests: its `test/*.test.ts` run with the others; those that need Hermes skip there and run only in
  `hermes-bridge/sandbox/run.sh` (needs bubblewrap and Hermes's source, `HERMES_SRC`). Its guard also needs a running
  Pi Roam server and a running Hermes process on the machine, and fails without them: it checks the run didn't disturb
  them. Its component tests run from its folder: `./test.sh test/component/*.test.tsx`.
- After a Pi Roam update look first at `switcher`, which reads marks in Pi's own page.

## Setup
- Node: `export PATH=$HOME/.local/share/pi/install/current/node/bin:$HOME/.local/bin:$PATH` (26.15.1). No global npx.
- `./setup.sh` fills `node_modules` with tsc, biome, the test tools and a copy of the installed Pi Roam. Don't run npm
  in the root yourself.
- Pi Roam's docs and source: `node_modules/@earendil-works/pi-roam/` (`docs/`, `plugins/*` as source with a README
  each, `src/api`). `src/things` is not shipped: read `dist/src/things/*.d.ts` and `.js`.
- Start with `docs/writing-plugins.md`, then the recipe you need in `docs/recipes.md` (find by heading), and
  `docs/ui-extension-points.md`. `docs/target-api.md` is huge: read by section only.
- A small finished example with server, worker, page, unit, server and real-browser tests: `switcher/`.

## Things that cost time before
- The plugin folder may not hold a copy of pi-roam in `node_modules`, and no stray compiled `.js` beside `.ts` facets
  (always `tsc --noEmit`; the root tsconfig already emits nothing).
- Prefer no dependencies: Node has crypto, fetch, WebSocket and SQLite built in. If you truly need a package, put it in
  `<name>/plugin/package.json` and install it there with `--ignore-scripts`, and say so in your report.
- `plugin.json` needs `version`; names are `local.<name>`, kebab case; `pi.` is refused. Two exceptions, because they are
  also published on their own repositories and their stored settings belong to those names: Auto-resume is
  `jluzny.auto-resume` and Alerts is `jluzny.alerts`.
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
  of its own, one after another: one browser file peaks near 2 GB of heavy.sh's 3 GB, so they are not in `npm test`.
- Parallel files share the scope's 3 GB: a server test file peaks near 0.8 GB, so the npm scripts and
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
