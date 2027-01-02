# How it works

The settings, the tools for agents, approval, what is protected and what is not, and the limits of the Hermes bridge.

The plugin is named `hermes-bridge` and shown as **Hermes**. It connects one place (a project, or Pi) to one Hermes
profile through the companion plugin `pi-roam-bridge` (`hermes-bridge/companion/pi-roam-bridge` in the repository),
which runs inside Hermes. The plugin starts `hermes -p <profile> pi-roam-bridge` itself and stops it when idle.

## Where text goes

- Memory: the profile's memory (`memory` and `user` entries, the text Hermes's own prompt carries), through Hermes's
  memory interface; and a provider's memory tools when the profile has one (by default the `<provider>_remember`,
  `_recall`, `_update` and `_forget` tools that exist).
- Skills: the profile's `skills/` folder: a skill's `SKILL.md` and the files of its `references/`, `templates/` and
  `scripts/` folders. A chosen skill is read and patched in place.
- Per place, in Pi Roam's own store: the settings, the change log, review notes, the waiting notice and the skills
  `/learn` created.
- A skill's scripts belong to the profile; this plugin runs none of them.
- Recall: each message a person sends goes to the profile's memory provider, if it has one, in every mode. A provider
  may be a cloud service.
- Session search is on for every connected place, in every mode; no setting turns it off.

## Settings

- **Backend**: `hermes` connects the place to its profile; `off` disconnects it and starts nothing.
- **Mode**: `ask-first` waits for a person's approval. `like-hermes` does what Hermes does
  ([what saves and what waits](#what-saves-and-what-waits)). `manual` waits for approval as `ask-first` does,
  tells agents to change things only when a person asks (an instruction, not a lock) and turns the automatic review
  off.
- **Profile**: the Hermes profile the place shares (the default profile, or one of its named profiles).
- **Skills**: `all` shares the main profile's enabled skills plus the listed skills of other profiles; `listed` shares
  only the chosen ones. Two chosen skills can't share a name (under `all`, a name the main profile gets later is used
  by neither until the listed one is unticked).
- **Read-only** (per listed skill): agents and reviews can read it and can't change it, or add or remove its files.
- **Provider tools**: `null` allows every tool of the provider in `like-hermes`, and otherwise its four usual memory
  tools that exist; or an exact list, which holds in every mode.
- **Review model**: the model a review uses; `null` uses the conversation's model. Choose a model the session already
  uses (its own, or one a conversation or subagent of it has): Pi Roam gives a session's worker no other, and no plugin
  can ask for one. A review with any other model runs on the conversation's model, and its note says so.

Where "Inherit things" is off, **Enable here** on the inherited setting doesn't turn Hermes on, for people either:
make a setting at that place instead (enable the Pi server's machine there too).

## What saves and what waits

In `ask-first` and `manual` every write waits; only a recall runs. In `like-hermes`:

| Write | Agent (also `/learn`) | Review (automatic and `/refine`) |
| --- | --- | --- |
| Memory file `add` | saves (Undo) | saves (Undo) |
| Memory file `patch`, `remove` | saves (Undo) | waits, as Hermes stages them (a review has no such tool) |
| Skill create, patch, write a file, remove a file, emptying | saves (Undo where it can be reversed) | saves |
| Skill `delete` | saves: the skill is **archived** (Undo restores it) | no such tool |
| Every memory provider tool | runs (Undo only for a new remember) | no such tool |

**Updates and deletions run at once, with no question.** A provider's update, forget, batch and import have **no
Undo**. What only reads (`_get`, `_query`, `_read`, `_stats`, `_status`, `_list`, `_recall…`) leaves no row in the
change log, so that reads don't push Undo history out of it.

What still holds in `like-hermes`: a text with a secret or an instruction to override is refused; pinned, locked and
read-only skills refuse what they refused (the companion checks the lock before it archives, which Hermes's
`curator archive` does not); and where Hermes holds writes for approval (`write_approval`), a write is
held and a skill can't be deleted. Hermes deletes a skill for good; this plugin archives it instead (`hermes curator
restore` brings it back too, into the top folder of the skills). A skill can't be created under the name of an archived
one. A review's new skill is also handed to Hermes's curator (`adopt`), which may later age it.

## What a review does

| | `like-hermes` | `ask-first` |
| --- | --- | --- |
| Starts | the skill review after `skills.creation_nudge_interval` model responses since the last one or since the agent changed a skill; the memory review after `memory.nudge_interval` person messages, **only with memory files**; none where `auxiliary.background_review.enabled` is off | after 10 person messages or 10 tool results |
| Reads | the whole conversation (within 120,000 characters) | what came since the last review |
| Instructions | Hermes's own prompt for what came due, read from the installed Hermes, then only: which tool is which, that only a person's messages are wishes, and no Pi Roam tool names or home paths in skills | the plugin's own, stricter: saving nothing is usual |
| Tools | `skill_read`; `skill_change` for skills; `memory_add` (add only) for memory files | `skill_read`, `skill_change`, `memory_add`, which also adds to the provider after looking for what is there |

`/refine` works in every mode, as a combined review in `like-hermes`. Hermes's values are read from the profile, so
changing them in Hermes changes them here. A companion older than this can't tell them: then `like-hermes` uses the
plugin's own instructions and timing, says so on the Settings page and in the review note, and offers no skill delete.

## What an agent is told

In `like-hermes` the prompt also gets what Hermes gives its own agents: the memory provider's block (with which Pi Roam
tool calls its tools) where the agent can call them, and Hermes's line about recording a workflow as a skill where it
can change skills. With Code Mode, the provider's tools are described only when a script asks for them; with Code Mode
off, every tool's description and parameters are in every request.

## What a saved memory reaches

A provider such as Mnemosyne keeps a memory for one conversation unless its scope says otherwise. An agent's remember
is passed on as it is: without `scope: global` it stays with its conversation, as in Hermes. In `ask-first` and
`manual` a review's remember is stored with `scope: global` where the tool's parameters have a scope, and before it
adds, the review searches the provider: the same text is not added, and similar entries are shown to the model first.

## Recording typed messages

At the end of an answered run of the main conversation, in Like Hermes, a background task hands the server the words a
person typed in that run: the harness's input entries by a person, without the sender line, the chat digest and the
mentions' expansions. Drawn inputs (a widget's or a comments' send) are left out, as is a text that is one of the
project's or the user's prompt templates filled in; where the templates can't be read, that run's messages are not
sent. The server records only where the place's switch is on, skips a message with a secret, and notes each entry
before it sends it, so one is recorded once and what may be stored can be deleted. A try is repeated only when the
message certainly wasn't stored. The companion hands the message to Hermes's `MemoryManager` with an empty reply, in the
same provider session as the conversation's recall and tools. Deleting removes that session's `conversation` rows
that start with `[USER] ` and `identity` rows that start with `[IDENTITY] ` (how the turn sync writes them, so an
agent's own memories stay) and the summaries made from them, by `mnemosyne_forget`.

## Undo of a provider memory

Undo deletes by id, in the same profile, and only an entry this save made. A provider that has the same text already
answers the old id, so the plugin asks the provider about the entry before it offers Undo: it must have been created
after the call started and not be renewed since. To tell that apart, a remember waits for the next full second (at most
one). There is no Undo when the provider has no `<name>_get` and `<name>_forget` that take a `memory_id`, when the id
was answered before, or when anything can't be read. Undo deletes nothing when the entry's text has changed, and counts
an entry that is gone as undone. It works after a restart. It removes the entry, not what the provider derived from it
elsewhere (a summary it has made since, say).

## Agents setting it up

Besides people on the Settings page, a session's agents can set a place up, with tools in the settings kind's own
namespace. They are there in every session, also where the bridge is off, and work for another place too.

| Tool | Needs | What it does |
| --- | --- | --- |
| `hermes_bridge__settings__config({ thing?, workspace? })` | Read (see below) | the setting, whether it applies, the profiles with companion state and skill names, the provider tool names |
| `hermes_bridge__settings__make({ workspace?, backend?, mode?, profile?, skills?, providerTools?, reviewModel? })` | Admin at the place | a setting there, starting from the one in effect (one per place) |
| `hermes_bridge__settings__configure({ thing, ...the same fields })` | Admin where it lives | only the fields given; all or nothing |

The server holds them to the Settings page's rules (connecting a profile the place doesn't use needs the right to work
on the Pi server's machine; an unknown profile, a missing companion or an unknown skill is refused), and with these
tools an agent can't loosen anything:

- not to `like-hermes` (`ask-first` and `manual` both save nothing without a person, so it may switch between them);
- no setting made where Hermes was turned off (Disable here, or Inherit things off);
- no read-only flag cleared, and no entry that has one removed;
- no provider tool allowed that isn't allowed now (it may narrow the list);
- in `like-hermes`, nothing more saved without approval: no other profile, no switch to `all`, no added writable skill,
  no turning the connection on.

Deleting, moving, hiding or showing a setting needs Admin of an agent (Editor of people, as before). An agent that
has Admin can still do those, which can make a place follow a looser setting from above.

Where "Inherit things" is off, an agent gets nothing of a setting from above (no profile, no skill names) without
Admin at the place it asks from.

No agent has a tool or a method to approve, reject, undo or read the change log; those stay with people who have Edit.
`config` lists profile and skill names (no skill text, no memory) and starts a companion for each profile it lists.

## One learner per place

Keep one automatic learner per place: the automatic review in `like-hermes` and `ask-first`. `manual` is
connection-only (no automatic review) and may run beside another learning plugin; the place's agents then see two
sets of memory and skill tools. Never run two automatic learners in one place.

## Tools and commands

Agents get these tools where the place's offer allows them: `hermes_bridge__skill_read`,
`hermes_bridge__skill_change`, `hermes_bridge__memory_change`, `hermes_bridge__memory_call` and
`hermes_bridge__history_search`.

Two slash commands: `/learn <source>` creates a skill from a source the person names, and `/refine` reviews this
conversation now (in every mode).

## Waiting for approval

In `ask-first` a change waits for a person's approval. The people who may approve there (Editor at the place whose
settings thing it is) get one notice in their Pi Roam Inbox: one notice per place, however many changes wait. Its card
counts the place's waiting changes live and links to the change log, where approving and rejecting stay. The notice
names no memory or skill text and no skill name. It is Pi Roam's own Inbox request, so the plugin needs no alert
plugin.

The server keeps the notice right on its own (`hermes-bridge.notice` is its word on which notice to close): one open
notice while changes wait with the bridge on, none when nothing waits (approved, rejected, the bridge turned off, the
place removed). It reconciles at start, on every change, setting and decision, and every 5 s as a safety net, so a
notice is raised again when one closed or expired while a change still waits. The page closes only the notice the
server names, as the signed-in person; that answer grants nothing.

## What read-only does not cover

It is a rule of this plugin's tools at one place. It doesn't bind Hermes's own agents and curator, an agent's shell, or
another place that connects the same profile without the flag. A setting below is its own: making a setting above
stricter (read-only, mode, provider tools) does not reach a child setting that overrides it. An agent with Admin can
delete a place's setting, and its flags go with it.

## Text and history

Memory and skills are Hermes's own files, changed through its memory interface and its skills files. The change log
shows running, waiting and recent changes; a waiting change is approved or refused there, and a saved text change can
be undone. Review notes say what a review saved and what it cost.

## What is not protected

- Not a security boundary. An agent keeps its own tools (shell, files) and can read or change anything those allow
  in the profile's folder, Hermes's memory and skill files included. The text checks, approvals, history and
  read-only flags cover only changes made through this plugin's tools.
- A read-only flag belongs to one place's setting and covers only this bridge there: another place on the same profile
  without it can change the skill, and Hermes's own agents and curator are not bound by it.
- A setting below another is its own: making the one above stricter does not reach it.
- An agent with Admin at a place can delete or move its setting, or show a disabled one again, and so make the place
  follow a looser setting. Pi Roam has no way for a plugin to keep that to people.
- Skill files are checked as text only; nothing checks what a script does when it is run later.
- Recall returns whatever the profile's memory provider returns, and it enters the prompt as it is.

## Limits

- Hermes Agent only: there is no local backend and no fallback.
- One main profile per place; skills of other profiles are listed one by one.
- A chosen review model works only if the session already uses it (its own model, or a conversation's or subagent's):
  Pi Roam gives a session's worker no other. Otherwise the review runs on the conversation's model and its note says so.
- The prompt section is fixed for a conversation once built; recall runs once per person message and waits at most
  500 ms. The prompt section and the tools wait up to 8 s, so the first request has them also when Hermes has to start.
  When Hermes fails or does not answer in that time, only that first request waits: later ones wait 500 ms (also in new
  conversations of the place) until a load succeeds, and show a loading line.
- A skill change patches text in a skill that exists and was read in the same task; creating a skill is `/learn`'s
  job. Undo works on text changes; a removed or overwritten file that is not text cannot be undone.
- A review runs at most 16 steps and never starts another review; `manual` starts none, while `/refine` works in every
  mode. [What a review does](#what-a-review-does) has when it starts and what it saves.
- Not included: a local backend, curation screens, skill merging, a timeline, import/export, and two backends side
  by side.
