# Design

Why the bridge is built as it is: the parts, the interface to Hermes, the rules for skills, approval and agents, and
what stays open. Code comments refer to the section numbers here. For using the plugin, read the README.

## 1. Goal and decisions

Pi Roam agents get what Hermes Agent's learning loop gives: memory, a user profile, skills the agent writes and improves, a
review after conversations, usage counts, ageing of unused skills, session search. This plugin is the Hermes connection for
Pi Roam: it shares data live with a running Hermes. There is no local backend that works without Hermes. Not in scope:
bots, schedulers, kanban.

| # | Decision |
| --- | --- |
| 1 | The plugin core plus the **Hermes backend**: the Hermes connection for Pi Roam. No local backend. |
| 2 | One plugin, one backend behind the interface. The interface is kept as designed, so a later backend would need no redesign. |
| 3 | The interface covers what a local backend would need (section 4), though none is built. |
| 4 | Hermes is reached through a small **companion Hermes plugin**, installed and enabled in each shared profile by the user. |
| 5 | Public Hermes interfaces only, except a few internal imports: for memory, for Hermes's review prompts and guidance, and for skill locks (the companion's head lists them). |
| 6 | Memory goes through Hermes's own memory interface, whichever provider the profile uses. No provider adapter. Lost, and accepted: ranking by project, protection from the provider's cleanup, "change only our own facts". |
| 7 | Backend is chosen per place: Off or Hermes. **Never a fallback** from one to the other. |
| 8 | Default mode is "Ask first". "Like Hermes" does what Hermes does with the profile, updates and deletions included, without asking (how it works has the table). "Manual" waits as "Ask first" does, tells the agent to change things only on request and runs no automatic review. |
| 9 | Each place chooses its skills in the settings. Nothing is chosen at first, and no skill or profile name is ever in the code. |
| 10 | A place has one main profile, for memory and new skills. Chosen skills may also come from other profiles, and changes to them go back to their own profile. |
| 11 | Left out: curation screens, skill merging, timeline, import/export, a second package. |

## 2. Architecture

```text
Pi Roam session worker                Pi Roam server                      Hermes profile
  tools, prompt section    ──────►      settings, approvals, change log
  review task                           backend interface (section 3)
                                          └─ hermes ── stdin/stdout ──►   `hermes -p <profile> pi-roam-bridge`
                                                                           (companion plugin)
```

**Core** (backend-independent): agent tools, prompt section, review triggers and loop, approval, Undo, check for secrets and planted instructions,
settings per place, log of changes.

- The prompt section is read once per conversation and then stays fixed.
- Undo sends the reverse change; it needs no operation of its own. Before overwriting or removing a file the core reads it.
- "Like Hermes" copies Hermes with the profile's own settings, not a safer version of it: agents' and reviews' changes
  save at once, every provider tool is offered and runs, reviews use Hermes's prompts, counters and switch, and agents
  get Hermes's guidance. Updates and deletions save without asking, and a provider's update, forget, batch and import
  have no Undo. Three things stay softer or stricter on purpose: a deleted skill is archived, not removed; the check for
  secrets and planted instructions refuses some text Hermes would store; and what Hermes would stage is still held.
  The exact table is in [how it works](how-it-works.md#what-saves-and-what-waits). In "Ask first" everything waits.
- A review uses the conversation's model, or the one a person chose for reviews in the settings. A session's worker
  holds only the models the session's settings name (the providers plugin, `models-in-use.ts`), and no public call gets
  another: `TypedModels` gives image and classifier models only, and a request's auth is bound to a definition only the
  providers plugin reads. A chosen model the session doesn't use therefore falls back to the conversation's model, with
  a note saying so.
- A review must read a skill in the same review before it changes it.

**Hermes backend**: a client in the server facet and the companion plugin.

- One long-lived companion process per profile, started on first use, stopped when idle. One JSON object per line:
  `{id, op, args}` in, `{id, result}` out.
- At start the companion keeps the original stdout for the protocol and points stdout at stderr, because Hermes and
  providers print.
- It runs with a minimal environment: `HOME`, `HERMES_HOME`, `PATH`. No port, no token.
- Starting it takes a few seconds (1.5 s measured), and reading a skill list about a second more (it runs
  `hermes curator usage`). So a place's first attempt waits up to 8 s, for the offer (tools) and for the prompt section,
  which then are there on the first request. Once an attempt failed or timed out, requests wait 500 ms until a load
  succeeds. A section not ready in time says memory is loading; its load goes on, one per conversation, and a later
  request uses it. Recall waits 500 ms. The worker gives the offer and the prompt 9 s, under the harness's 10 s.

| Operation | Hermes interface | Public? |
| --- | --- | --- |
| `skills.*` read and write | `tools.registry.discover_builtin_tools()`, then `ctx.dispatch_tool("skills_list" / "skill_view" / "skill_manage")` | yes |
| `skills.list` details, `skills.mark` | `hermes curator usage --json`, `pin`, `unpin`, `lock`, `unlock`, `adopt`, `archive`, `restore` | yes |
| `sessions.search` | `ctx.dispatch_tool("session_search")` | yes |
| `memory.read`, `memory.change` | `ctx.dispatch_tool("memory", store=…)`; the store comes from `tools.memory_tool.load_on_disk_store` | **internal import 1** |
| `memory.recall`, `tools`, `call` | `agent.memory_manager.MemoryManager`; the provider comes from `plugins.memory.load_memory_provider` | **internal import 2** |

- A provider can offer dozens of tools. The core passes on only an allowed set, per place, and refuses any other
  name in `memory.call`. Default: exactly `<provider>_remember`, `_recall`, `_update` and `_forget`, where they exist. A person can
  change the set in the settings; a provider without these names gets no tools until someone picks them.
- Never call a provider's `sync_turn` or `on_session_end`: they store conversations or start consolidation.
- Skills the review creates are handed to Hermes's curator with `adopt`. Hermes alone ages skills.
- If an internal import fails, the memory abilities turn off with a message. Skills go on.

### Suggesting a profile

Hermes has projects too: named folders, each attached to one or more profiles. When a person opens the settings of a place
with no profile chosen, the plugin looks for a Hermes project with the same folder and suggests its profile.

- It runs `hermes profile list`, then per profile `hermes -p <profile> project list` and `project show <slug>`. A profile
  only lists projects it is attached to, so this also tells which profile belongs to a project.
- A project matches if one of its folders is the Pi Roam project's folder or contains it. The closest folder wins. Several
  matching profiles are all shown, with none preselected.
- It is only a suggestion: nothing is connected until a person confirms. No Hermes project, no match, a project on another
  machine or output it can't read (the commands have no JSON): no suggestion, and the profile is picked by hand.

Nothing else of Hermes's projects is used, because they don't divide what we share:

- **Memory:** by profile. Hermes's own memory has no notion of a project.
- **Session search:** by profile. It takes no project or folder.
- **Skills:** Hermes does load skills from a repository (`.hermes/skills`, `.agents/skills`), but by the working folder and only
  if the repository is trusted. This doesn't depend on its projects. The companion starts in the profile's folder, so these
  aren't offered. Pi Roam reads a project's `.agents/skills` itself.

### Who may connect a profile

A profile holds private memory, and the bridge runs a program on the Pi server's machine. So:

- Approving, rejecting and Undo need Edit on the settings, and only people have it, never agents. So does the
  Settings page's way of changing them; agents have their own, which can't loosen anything (below).
- Changing the main profile, or listing skills of a profile this place doesn't use yet, also needs the right to work on the Pi
  server's machine. Such a person can read those files anyway. This holds for new settings too. A listed profile that becomes
  the main one counts as a change, because that opens its memory.
- The log of changes holds memory and skill text, so only people with Edit see it, not viewers, session guests or agents.
- The `hermes` command isn't a setting. The server takes it from its `PATH`, or from `HERMES_BRIDGE_HERMES` in its environment.

### Agents setting up a place

A session's agents get two ticks of their own on the settings kind (people's `read` and `edit` are unchanged):
`inspect` (Viewer): the fields and `choices`; `setup` (Admin): `configure`. Agents may make a setting with Admin at the
place. The tools (`hermes_bridge__settings__make`, `__config`, `__configure`) are the kind's acting tools.

The server checks every agent's make and configure, in the thing's own lane so nothing is half saved:

- **Never looser** (`core/agent.ts`), measured against the setting in effect at the place (make) or the one changed:
  no `like-hermes` from `ask-first` or `manual`; no read-only flag cleared or its entry removed; no provider tool
  allowed that isn't allowed now; in `like-hermes`, no other profile, no switch to `all`, no added writable skill and
  no turning the connection on.
- **No make where Hermes was turned off:** an agent makes nothing at a place where no setting is in effect or one is
  hidden (Disable here, here or above; Inherit things off). A person does.
- **`manual` is not looser than `ask-first`:** both take the same branch of `core/decision.ts` (memory, skills and every
  provider tool but `_recall` wait, for agents and reviews). Manual only adds a line to the tool descriptions and turns
  the automatic review off. So an agent may switch between them.
- **The Settings page's rules:** the right to work on the server's machine, at the place the setting lives in, to
  connect a profile the place didn't use; a newly connected profile must answer (unknown profile, missing companion) and
  a newly listed skill must be one of its profile's.

**Deleting, moving, hiding and showing** are the things layer's own writes (`Workspace.removeThing`, `moveThing`,
`hideThing`, `setShowsThings`), not the plugin's. Pi Roam lets a kind ask a higher rung for them (`placeAtLeast`), not
refuse agents or veto them, so the kind asks Editor of people (what they needed before) and Admin of agents: a session's
own agents, Editor of their session, can no longer delete its setting. Pi Roam then shows such a kind's things where
"Inherit things" is off; the server leaves a setting from above out there itself (`server/rules.ts`), so the bridge
stays off as before, also where a person had shown that one setting again with Enable here. Pi Roam's own pages still
list it there. To use Hermes there, a person makes a setting at that place (with the server's machine enabled there).
An agent without Admin at the place it asks from also gets nothing of that setting to read: its state members stay at
their defaults and `choices` is refused (`server/quiet.ts`).

**What an agent with Admin at a place can still do**, and this plugin cannot stop: delete or move a setting (the one
above then applies, which may be looser, without the deleted one's read-only flags; its waiting changes and change log
are gone), show again a setting a person disabled, or switch Inherit things back on. A make after a delete is measured
against what is in effect then. Closing this needs a Pi Roam change: a way for a kind to keep these writes to people.

A child setting keeps what it was made with: tightening a setting above it (mode, read-only, provider tools) does not
reach it, as with any override.

### Which skills an agent sees

All of this is core. The backends know nothing of it.

**Setting, per place:** the main profile, and `skills: "all" | "listed"` with a list of `{ profile, name }`.

- `listed` is the default, with an empty list: no skill text in the prompt until a person chooses.
- `all` means every enabled skill of the main profile, plus the listed skills of other profiles. A listed main-profile
  entry then only carries its read-only flag. Entries of other profiles that are stored beside `all` without having
  been chosen with it (no right was checked for them) stay out, and the next save drops them (the `choice` table holds
  what was chosen).
- The settings screen offers the skills to pick from, and marks a listed skill that is missing, archived or disabled.
  Such a skill is left out of the prompt.
- Two entries with the same name are refused, so agents can use plain names. Under `all`, listing a name the main
  profile has is refused; if the main profile gets such a name later, neither skill is offered, read or changed until
  the listed one is unticked.

**Read-only:** a listed entry can carry `readOnly`. Agents and reviews can read the skill and can't change it, its
files, or create a skill under its name. The core also refuses a change that would reach it another way: a skill name or
category equal to its folder's name (Hermes resolves folder names first), or files that land in its folder (a shared
skills directory). If a read-only skill can't be checked, no skill is changed. A waiting change to it can't be
approved while it is marked, and an interrupted one isn't redone. It binds this bridge at this place only, not Hermes,
a shell or another place. A person's Undo of an earlier change still works. The flags are stored in a table of their
own, so the settings table needs no migration.

**Effect:** the prompt gets one short line per chosen skill, and no skills section when there is none. `read` and `change`,
also a review's, refuse any other name: "not chosen for this place". This keeps the context small. It is not a security
boundary, because an agent with a shell can still open the files.

**New skills:** one that an agent or a review creates here goes to the main profile and joins the choice, in "Ask first" once
it is approved. The core keeps these names beside the setting, because agents may not change settings. A person sees them
there and can remove them; Undo removes them too. If the name exists but isn't chosen, creating it fails and says so. Skills
created in Hermes don't join by themselves.

**Other profiles:** the core opens one connection per profile named in the list and joins the results. The companion has to
be enabled in each. Only listing, reading and changing skills are allowed there: no new skill, mark, memory or search. Reading
counts as a use in that profile, so its curator doesn't archive a skill that only Pi Roam uses.

**Changing a skill:** a patch or an added, replaced or removed support file goes to the profile the skill was listed from,
through that profile's companion, with Hermes's locks and checks. The same rules hold for a review.

- One change covers one skill, and so one profile and one folder. A call that names several skills is refused.
- Approval, the notice of a saved change and the log name the profile and the skill's folder. The folder can lie outside the
  profile, for example in a repository that several profiles use.
- Only the listed copy changes. A skill of the same name in another profile stays as it is.
- Undo goes to the same profile. A binary file can't be replaced or removed, because its old content can't be read back.
- Only a person who may change the place's settings can approve. The change also reaches every other place and Hermes session
  that uses the skill.
- Hermes doesn't know that a change comes from our review, so it skips the safety scan it runs on its own review's changes.
  In its place the core checks the text of every change, scripts included, and refuses what the check finds.
- In "Like Hermes", changes to files under `scripts/`, removals too, save without approval, like any other skill
  change. The notice names each changed script and offers Undo, and the log keeps the old and new text. "Ask first" is
  unchanged: they wait.
- In "Ask first" the review is told to keep project facts, names and data out of skills: they would end up in other
  projects. In "Like Hermes" it has Hermes's instructions.

**Scripts:** `skills.read` gives the skill's folder, and the agent runs scripts from there with its own shell.

- The folder is on the machine of the Pi server. The core passes it on only while the conversation works on that machine,
  checked at every read.
- On another machine the agent gets the text and the file names, and the note that scripts can't be run from here. It can
  still read a text file with `read`. Copying the folder to the other machine is not built.
- The plugin installs nothing: programs, packages and keys a skill needs are the user's to provide, for example by a line in
  their own agent instructions. Keys kept in Hermes are never passed on.
- A skill that Pi Roam already offers from its own skill folders shouldn't be chosen here too: it would be in the prompt
  twice.

**Hermes's tool names:** most skills name Hermes's tools. When at least one skill is listed, the section ends with this note,
naming only tools the agent has:

> These skills were written for Hermes. Use your own tools instead: `terminal` → `bash`; `read_file` → `read`; `write_file`
> → `write`; `patch` → `edit`; `search_files` → `rg` in `bash`; `skill_view`, `skill_manage`, `memory`, `session_search` →
> this plugin's tools; `delegate_task` → a subagent; `clarify` → ask the person. For a path under a Hermes `skills` folder use the
> folder that reading the skill gave you. If you have nothing that matches a tool, say so.

### The waiting notice

In "Ask first" a change waits for a person's approval, and the person should not have to watch the change log:

- **One Pi Roam Inbox request per place** (`hermes-bridge.waiting`), raised by the server as the plugin
  (`raiseAsServer`) in the workspace the settings thing lives in: Pi's own recipients rule gives it to the people
  whose role there reaches Editor — those who may approve, and nobody else — and `place-gone` closes it with the
  place. Its lifetime is the longest a request allows (90 days), so a long-waiting change is not quietly left
  unannounced; if one ever expires with a change still waiting, the reconcile raises it again.
- **One reconcile, in the server** (`server/store.ts`): from its own rows (the waiting changes, the settings, the
  `notices` table) it keeps the invariant *something waits with the bridge on → exactly one open notice; nothing
  waits → none*. It runs in the thing's own lane as `set` and `removeThing` do, so it never races them, and it is
  triggered at start, after a waiting change, after `set` (bridge on or off), after approve, reject and undo, and by
  a sweep every 5 s as a safety net (a raise that failed once, a notice closed or expired while a change still
  waits, changes queued before this update). Every trigger is detached: a notice never delays a change or fails it
  (one log line on failure, without content). A second waiting change raises no second notice, a review's several
  changes give one, and a restart finds the notice already open.
- **Pi Roam's request API closes nothing for a plugin**: only a person who asked, or the session that did, may
  withdraw a request. So the server raises and names, and the person's page answers: `NoticeState`
  (`hermes-bridge.notice`, `{ thing } → { closing }`, persons only, no content) is the server's word — the open
  notice request to close because nothing waits at the place any more (the bridge is off, or the settings thing is
  gone), else `""`. The change log page (`NoticeCloser`) and the notice's own card answer only the request the
  server names, as the signed-in person, with the empty answer (it grants nothing; approving and rejecting stay the
  kind's own rights-checked methods). A page whose own view lags therefore closes nothing the server did not name,
  and a failed or missing read closes nothing; a close that raced with a new waiting change is reconciled — the
  server raises a new notice.
- **Nothing to leak**: the notice names the settings thing alone (`{ thing }`), has the empty answer and the fixed
  title "Changes wait for your approval". Its card (`web/notice.tsx`) counts the place's waiting changes live from
  the change log and links to the settings thing's Settings face.
- **A removed settings thing**: its open notice stays in the Inbox and its row stays too, so the server names it for
  the card to close; nothing is raised for a thing that is gone, and the row goes once the notice is closed.
- **No alert plugin needed**: the notice is Pi Roam's own Inbox request (the Inbox's count badge). `jluzny.alerts`
  fires only for a request card a session's worker places in a conversation; a server-raised, place-wide notice is not
  one, and coupling the plugin to that plugin would make it a dependency.

## 3. Backend interface

15 operations. Arguments and results are plain JSON: no callbacks, no shared objects. Every operation answers within its
own deadline.

```ts
type Origin = "agent" | "review" | "person";
type Target = "memory" | "user";

type Reason =
	| "unavailable" | "unsupported" | "not-found" | "exists"
	| "outdated"    // the old text is no longer there
	| "ambiguous"   // the old text matches more than once
	| "locked" | "pinned" | "over-limit" | "refused" | "invalid"
	| "held"        // the backend itself keeps it for approval
	| "uncertain";  // timed out: it may or may not have happened; read before trying again
type Failure = { ok: false; reason: Reason; message: string };
type Result<T = {}> = ({ ok: true } & T) | Failure;

type Backend = {
	name: string;
	open(at: { place: string; conversation: string; config: Json }): Promise<Result<{ connection: Connection; info: Info }>>;
};

type Info = {
	version: string;
	abilities: {
		files: Target[];        // which of the two memory files can be read and changed
		recall: boolean;        // automatic recall for a message
		providerTools: boolean; // extra memory tools
		skills: boolean;
		ageing: "backend" | "core-calls-maintain";
		search: boolean;
		record: boolean;        // wants conversations for its own index
	};
	limits: { memory: number; user: number }; // characters
};

type Connection = {
	close(): Promise<void>;

	memory: {
		read(): Promise<Result<{ targets: Array<{ target: Target; entries: string[]; used: number; limit: number }> }>>;
		// One target per batch; all or nothing; the limit counts for the end result.
		change(target: Target, changes: MemoryChange[], origin: Origin): Promise<Result<{ used: number }>>;
		recall(query: string): Promise<Result<{ text: string }>>;
		tools(): Promise<Result<{ tools: Array<{ name: string; description: string; parameters: Json }> }>>;
		call(name: string, args: Json, origin: Origin): Promise<Result<{ value: Json }>>;
	};

	skills: {
		list(options: { archived: boolean }): Promise<Result<{ skills: Skill[] }>>;
		read(name: string, file?: string): Promise<Result<{ content: string; files: string[]; folder?: string }>>; // counts as a use
		change(changes: SkillChange[], origin: Origin): Promise<Result>;                          // all or nothing
		mark(name: string, mark: "pin" | "unpin" | "lock" | "unlock" | "adopt" | "archive" | "restore"): Promise<Result>;
		maintain(now: string): Promise<Result<{ stale: string[]; archived: string[]; reactivated: string[] }>>;
	};

	sessions: {
		search(ask: { query: string } | { session: string; around: string }): Promise<Result<{ hits: Hit[] }>>;
		record(turn: { conversation: string; id: string; at: string; turn?: number; messages: Array<{ role: "user" | "assistant"; text: string }> }): Promise<Result<{ recorded?: boolean }>>; // false: left out for a secret
		forget(conversation: string): Promise<Result>;
	};
};

type MemoryChange =
	| { do: "add"; text: string }
	| { do: "patch"; old: string; text: string } // replaces `old`, which occurs once in one entry
	| { do: "remove"; old: string };             // removes the one entry containing `old`

type SkillChange =
	| { do: "create"; name: string; category?: string; content: string }
	| { do: "patch"; name: string; file?: string; old: string; text: string }
	| { do: "write-file"; name: string; file: string; content: string }
	| { do: "remove-file"; name: string; file: string };

type Skill = {
	name: string; description: string; category?: string;
	state: "active" | "stale" | "archived";
	pinned: boolean; locked: boolean;
	managed: boolean; // the ageing rules apply to it
	uses: number; lastUsed?: string;
};
type Hit = { session: string; title?: string; at: string; snippet: string; messages: Array<{ id: string; role: string; text: string }> };
```

`folder` is the skill's full path on the machine of the Pi server. It is optional. The Hermes backend takes it from
`skill_view`'s `skill_dir`.

Rules every backend keeps:

1. A successful change survives a crash of the caller right after the answer.
2. Two writers never lose each other's changes. A change based on old text fails with `outdated`.
3. A failed batch leaves nothing behind.
4. An operation the backend has no ability for answers `unsupported`. It never does something similar instead.
5. `record` with an `id` it already has changes nothing.

**On disk (Hermes):** `memories/MEMORY.md`, `memories/USER.md` with entries joined by
`"\n§\n"`; `skills/[category/]<name>/SKILL.md` with `references/`, `templates/`, `scripts/`; `skills/.usage.json`;
`skills/.archive/`.

**Defaults, from Hermes:** 2,200 and 1,375 characters; one review for memory and skills after 10 messages of people or
10 tool steps since the last one (Hermes counts the two apart); at most 16 review steps; stale after 14 days, archived after 30, checked every 7 days.

## 4. Parity check

What a backend without Hermes would need, and what covers it. A row without cover would be a gap in the interface.

| Local feature | Covered by |
| --- | --- |
| Memory and user profile, with limits | `memory.read`, `memory.change`, `info.limits` |
| Fixed memory in the prompt | core, from `memory.read` |
| Create and patch skills and their files | `skills.read`, `skills.change` |
| Skill list in the prompt, choice per place | core, from `skills.list` |
| Running a skill's scripts | `folder` of `skills.read`, and the agent's own shell |
| Review triggers, 16 steps, read before change | core |
| Only additions save without a person | core (`decision.ts`) |
| Approval, Undo, history | core |
| Usage counts | `skills.read`, `skills.change` count; `skills.list` shows |
| Ageing | `skills.maintain`, `adopt` |
| Pin, lock, archive, restore | `skills.mark` |
| Merging, timeline (not built) | existing operations and the core's log |
| Session search | `sessions.search`, `record`, `forget` |
| `/learn`, `/refine` | core |

Untested, because there is no such backend: index speed, access rights to other sessions, crash safety on every
platform. The interface is private to this plugin and may change.
