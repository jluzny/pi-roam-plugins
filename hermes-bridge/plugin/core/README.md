# Core

Backend-independent rules from `../docs/design.md` §2 and §4, and one `Core` class over the backend interface
(`plugin/interface.ts`) and a small store interface. No Pi Roam runtime imports: types come from `interface.ts` and
(type-only) `contract.ts`; the backend and the store are given in by the server.

## Files

- `text.ts` — `TEXT_PATTERNS` (15 patterns, a reason each), `checkText`, `checkJsonText` (all strings in a JSON value).
- `tools.ts` — `providerPrefix`, `allowedProviderTools(tools, setting, mode)` (`null` = every tool in Like Hermes, else
  the four defaults `<provider>_remember`, `_recall`, `_update`, `_forget`), which tool recalls and which remembers
  (the whole name `<provider>_recall`/`_remember`), which only read (no change row in Like Hermes), the argument a
  remember takes the text in, and the scope a review's remember gets.
- `decision.ts` — `decideChange`: the "what saves and what waits" table (`../docs/how-it-works.md`), by mode, part and
  `agent` or `review`; `modeInstruction(mode)` (manual note).
- `remember.ts` — whether a saved remember's entry is proved new, and so can have an Undo.
- `skills.ts` — `settingsProblem`, `chosenEntries`, `chosenProblem`, `chosenSkills` (`all` = main profile's enabled
  skills; `listed` resolves per profile and marks `missing`/`archived`/`disabled`; duplicate names are refused),
  `usableSkills`, `classifySkill` (`disabled` is a state of `Skill`; any unknown state is treated as `disabled`),
  `chosenProfiles`.
- `prompt.ts` — the prompt section (memory and user entries, one skill line each with the description cut at 60
  characters, tool-name note limited to the agent's `tools`), `buildReviewText` (chosen skills with locked flag,
  memory entries, this conversation's saved/waiting/running/uncertain changes), `loadingLine`, `recallSection`
  (notes, not instructions; at most 1,500 code points).
- `changes.ts` — `changeKey(session, conversation, toolCall)`, `keepChanges` (running/waiting always, newest 500
  finished), `sameJson`, `skillFilePath`, `isArchiveReverse`, `shapeOf` (casts a stored forward/reverse written by
  the core), `CHANGES_KEPT`.
- `state.ts` — snapshots stored in `Change.after` and pure simulations. `MemoryState` is
  `{ target, entries: [{ before, after }] }`: one pair per touched entry, whole entry text (null when absent), never
  the whole file. `SkillState` is `{ name, files: { path: content | null } }` for the touched files; a create adds
  `existence: "present"` and the files it wrote. `memorySideMatches`/`memoryApprovalMatches`/`memorySwapped` apply the
  touched-entry rules; `planMemory`/`planSkillFiles` simulate the forward changes and keep a `reverse` only when it
  applies unambiguously (otherwise `null`). `applySkillFiles`, `reversedState(after, reverse)`, `forwardMatches` and
  `readSnapshot` serve skill snapshots.
- `core.ts` — `Core`, `CORE_DEFAULTS`, `CoreStore`, call/answer types.

## How the server uses `Core`

```ts
const core = new Core({ store, backend }); // optional: sectionWaitMs (500), firstWaitMs (8000), detach, log
```

**Keep exactly one `Core` per server.** Approval, rejection, Undo and change serialization are in-process (a queue
per `thing`); a second `Core` over the same store would not serialize with the first. At start, for each thing with
settings, call `await core.settleRunning(thing)` to settle `running` rows (including Undo rows) by the look-first
rule below.

Calls carry the resolved context: `PlaceCall = { thing, settings }`, `WorkerCall` adds `{ session, conversation,
onServerMachine? }` (`false`: `skillRead` has no `folder` and adds the note), `ChangeCall` adds `toolCall` (the
harness task id, `api.taskId`). `thing` is the settings thing id, also the backend's `place`.

**Backend convention:** `Core` opens `backend.open({ place: thing, conversation, config: { profile } })` per profile
(a wrapper selects the profile's Hermes backend by `config.profile`; the in-memory backend reads it itself). Worker
and change connections pass a session-scoped conversation id, `${encodeURIComponent(session)}/${encodeURIComponent(
conversation)}`, so the provider's session scope cannot cross sessions; temporary page/probe connections pass `""`.
Connections are cached per `(thing, session, conversation, profile)`; open failures are not cached.
`closeConversation(thing, session, conversation)` closes only that session's conversation connections and caches;
`close()` closes all. Conversation ids repeat across sessions, so prompt/recall caches, connections and review's
change filter all include the session; change keys stay `<session>/<conversation>/<toolCall>`.

**Store (`CoreStore`, sync or async):** `getSettings` (`undefined` -> `CORE_DEFAULTS`), `saveSettings`, `listCreated`,
`addCreated`, `removeCreated`, `changeByKey`, `changeById`,
`putChange(change): boolean` (upsert by key; `false` = not written, e.g. the settings thing was removed; the core
then never calls the backend), `claimChange(change, from: ChangeStatus): boolean` (one store transaction: writes the
row only if the stored row still has status `from`, else `false`; used for waiting -> running (approve), waiting -> rejected (reject), waiting -> failed/saved, and
every later status transition so two callers cannot both act), `listChanges`.

**Execution-time settings:** worker changes re-read the place's settings inside the per-thing queue, so a change
queued behind a slow one sees the current settings: backend off -> `unavailable`, main/chosen profile no longer
allowed -> `refused` (no backend call), and a tightened mode makes it wait. `approve`, `undo` and `settle` (repeat,
approve on running, `settleRunning`) re-read the settings for the stored row's profile even on a cached connection and
refuse the same way without changing the row. `skillsOf` works for a listed/used profile even when the main profile
is `""`.

### Worker-facing methods

- `offer(call)` — `{ ok: true, state: "off" | "loading" | "ready", mode, files, skills, search, providerTools }` or
  Failure; `providerTools` are the allowed ones. `off`: backend off, no profile, or open failure; `loading`: not
  ready within `firstWaitMs` (`sectionWaitMs` while the place is down, see `prompt`).
- `prompt(call, tools)` — built once per `(thing, session, conversation)` and kept byte for byte; `""` when backend
  off or no profile (not cached, so turning it on works); the loading line while not ready (not cached). The load is
  one per conversation, goes on after the wait and is used by a later call, unless its settings, connections or
  created names changed meanwhile (`setSettings`, `closeConversation`, `closeThing`, a created skill joining or
  leaving). `prompt` waits up to `firstWaitMs` (8 s) from the load's start, `offer` up to `firstWaitMs`. Once an
  offer or a load of a place failed or did not come in time, the place waits `sectionWaitMs` until a load succeeds or
  its settings change. A server passes `detach` (a context for work that
  outlives its call) and `log` (why a section is not ready; no content).
- `recall(call, message)` — the recall section, or `""` when empty, unchanged since the last recall in this session's
  conversation, or not ready within `sectionWaitMs`.
- `review(call)` — read fresh: `{ ok: true, automatic, model, text, files, remember }`. `automatic` is false in
  Manual; `model` is `settings.reviewModel`; `text` is `buildReviewText` (chosen skills, memory entries, changes of
  this session's conversation only); `files` is `info.abilities.files`; `remember` is the allowed `_remember` tool name only
  when the profile has no memory file, else `null`.
- `memoryChange`, `skillChange`, `providerCall` — `origin` is `WorkerOrigin` (`agent` or `review`). Key is
  `<session>/<conversation>/<toolCall>`. An existing row is answered only when its part and stored `forward` match
  this call's method and payload, else `invalid` (never another call's answer). The order of a new change: check the
  choice/profile/text, write the row `running` (or `waiting` with its `after` and `reverse`), call the backend, store
  the result. `skillChange` takes one skill per call. A review's created skill joins the created names when saved and
  is handed to the curator with `mark(adopt)` after a direct save and after an approval; a failing `adopt` leaves it
  saved and sets `Change.reason` to the failure's reason. Every finished row (`saved`, `rejected`, `failed`,
  `undone`, and the Undo row's `saved`) persists its `result`, and repeated/finished answers come from `result`.
- **`after` snapshots:** memory changes store only the touched entries (`before`/`after` pairs); skill changes store
  the touched files' whole contents (a create also stores `existence: "present"`). A provider call stores `after: null`,
  but for a remember with Undo: `{ get, memory_id, content }`, with the forget call as its `reverse`.
  A reverse that cannot apply exactly once is stored as `reverse: null` (no Undo). A skill delete is stored as the
  `archive` mark with `restore` as its reverse.
- **Repeated key, `running`/`uncertain`:** look first. Memory compares only the touched entries: the `after` side
  holds -> `saved` with its result; the `before` side holds (e.g. other entries changed meanwhile) -> run the forward
  once; touched entries match neither -> `uncertain`. Skill patch and whole-file changes compare the stored whole-file
  snapshot: current equals `after` -> `saved`; equals `reversedState(after, reverse)` -> run once; anything else
  (including other lines changed) -> `uncertain`, never guessed or re-applied. A provider `_remember` row has no
  snapshot, so `running`/`uncertain` stays `uncertain` without calling `recall` or `_remember` again.
- `skillRead(call, name, file?)` — chosen skill only (`refused`, "not chosen for this place"); `folder` only on the
  server's machine, else the note.
- `search(call, ask)` — session search hits.

### People-facing methods (settings kind)

- `getSettings(thing)`, `setSettings(thing, patch)` (merges `reviewModel` too; refuses duplicate chosen names; a
  change to the profile, skill choice or backend — including turning it off — drops the thing's prompt/recall caches
  and closes its cached connections, in every mode), `closeThing(thing)` (for a removed settings thing: drops its
  caches and closes its cached connections), `removeCreated`, `recentChanges`.
- `approve(place, id, by?)` — a waiting change is checked against its old text only: a memory add is never
  `outdated` by other entries; a memory patch/remove needs its exact old entry (whole text) still present; a skill
  patch needs each `old` to occur exactly once in the current file (unrelated lines may have changed); write-file,
  remove-file and create compare the whole touched file/existence (`reversedState`). A mismatch answers `outdated`
  and marks it `failed`; read failures leave it waiting. Memory is then re-planned against the freshly read entries
  and the running row stores that fresh `reverse`/`after` (a no-op plan, e.g. an add whose text already appeared, is
  saved without a backend call and with no Undo). `running`/`uncertain` (and Undo rows) settle by the shared
  look-first rule. Returns the stored result or Failure.
- `reject(place, id, by?)` — `waiting` -> `rejected` (result stored), idempotent for `rejected`, refused otherwise.
- Undo of a remember reads the entry by id first: its text unchanged -> forget; gone -> `undone` without a call;
  changed -> `outdated`.
- `undo(place, id, by?)` — creates the Undo row (`undo/<id>`, `origin: "person"`, `after` = the swapped touched
  entries for memory, the pre-state snapshot for skill files, `{ name, existence: "archived" }` for a created skill).
  Fresh Undo checks the new text only: a memory add/patch requires its exact new entry present, a memory remove
  requires the removed entry absent; a skill patch's reverse must apply exactly once in the current file (unrelated
  lines may have changed); write-file/remove-file/create require whole-file equality (an edited created skill fails
  `outdated`). Anything else answers `outdated` and changes nothing. A repeated Undo looks first: Undo row's state ->
  finish; original's state or (skill patch) the reverse still applies once -> send it; forwarded once already ->
  finish; else `outdated`. Transient read/backend failures (including `uncertain`) store their failure and stay
  retryable; only a real content mismatch (`outdated`) is permanent. `reverse: null` answers `unsupported`. The
  original becomes `undone` only on success (a created name is removed).
- `skillsOf(place, profile)` — active/stale/disabled and archived skills, sorted by name (answers the `ProfileSkills`
  schema; validated in tests). `connectionInfo(place)` — each used profile's `{ state, message }` (temporary
  connections within `sectionWaitMs`; `off` carries the backend's message) and all main-profile provider tools with
  `allowed`. Kept in `Core`: the server checks the machine right and then calls them; moving them out would make the
  server open/close the backend, merge active and archived lists and compute the allowed tools itself.

### Notes for the server, worker and page

- `profiles()` (profile list, suggestion, `canConnect`) stays in the server facet: it needs `plugin/backends` and
  the machine right. `skillsOf` and `connectionInfo` are the core's part of the page data.
- Agent texts (prompt, review, loading, recall, refusals) live in the core; people's texts belong in `messages.ts`.
- `Core` returns `Failure`s; the server turns them into kind-method errors or page notices.
