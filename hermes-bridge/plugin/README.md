# Hermes

A [Hermes Agent](https://github.com/NousResearch/hermes-agent) profile's memory and skills for Pi Roam's agents. What
they learn goes back into Hermes, and with "Ask first" you approve it before it is saved.

![The Hermes setting of a place: connected to a profile, changes ask first, only chosen skills](docs/screenshot.png)

## What you get

- Each place (a project, or all of Pi) is connected to one Hermes profile, or to none. Nothing is connected until you
  choose.
- Agents see the profile's memory and the skills you tick, can read and change those skills, change memory, use the
  memory provider's tools and search the profile's past sessions.
- After a while a review looks at the conversation and proposes what to remember or how to improve a skill. `/refine`
  asks for a review now; `/learn <source>` makes a skill from files, a link or what you just did.
- Changes are listed with who made them, and saved text changes can be undone.

## What you need

- Pi Roam 1.12 or newer, with Node.js 26.15.1 or newer.
- Hermes Agent on the same machine as Pi, with `hermes` on the `PATH` of the process that runs Pi (or
  `HERMES_BRIDGE_HERMES` set to the program).
- A clone of this repository, for the plugin and its Hermes companion.

## Install

1. Give each Hermes profile you want to share the companion, a small Hermes plugin. For the default profile, from the
   clone:

   ```sh
   mkdir -p ~/.hermes/plugins
   cp -r hermes-bridge/companion/pi-roam-bridge ~/.hermes/plugins/
   hermes plugins enable pi-roam-bridge
   ```

   For a profile of your own named `<name>`, copy to `~/.hermes/profiles/<name>/plugins/` and run
   `hermes -p <name> plugins enable pi-roam-bridge`. A running Hermes gateway needs no restart.

2. Install the plugin:

   ```sh
   pi-roam plugin install "$PWD/hermes-bridge/plugin"
   ```

3. Open the **Hermes** setting in Pi's settings (or add one to a project), pick a profile and press **Connect**.
   Connecting a profile needs the right to work on Pi's machine, as anyone who may do that can read its files anyway.

To update, pull the clone, copy the companion again and apply the change in Pi. A companion older than the plugin
still works: **Like Hermes** then reviews with the plugin's own instructions and timing and can't delete skills, or
records no messages, and the Settings page says so.

## Settings

| Setting | Choices |
| --- | --- |
| Profile | the default profile or a named one; disconnect to turn Hermes off here |
| Mode | **Ask first** (default), **Like Hermes** or **Manual**, explained below |
| Skills | only the ticked ones (default: none), or all of the profile's; other profiles' skills can be ticked too; each can be read-only |
| Memory provider tools | by default all of the provider's in **Like Hermes**, else its remember, recall, update and forget; or your own choice |
| Review model | the conversation's model, or another one the session already uses |
| Record my messages | on by default, used only in **Like Hermes**; see "Your messages" below |

The modes:

- **Ask first:** changes to memory and skills wait for your approval. Recall runs without asking.
- **Like Hermes:** does what Hermes does. Agents and reviews save at once, **updates and deletions too**: memory is
  patched and removed, skill files and skill text are removed, an agent deletes a whole skill, and an agent may call
  every tool of the memory provider, forget, batch and import included. **Nothing asks you first.** Skill changes,
  memory file changes, deleted skills and many new provider memories have Undo; **a provider update, forget, batch or
  import has none**, so back up the profile's memory before you switch. Reviews follow Hermes's own instructions and
  timing. Only a review's patch or removal of a memory file waits, as Hermes stages it.
- **Manual:** changes wait for approval as in **Ask first**, and there is no automatic review. Agents are also told to
  change things only when you ask; that is an instruction to them, not a lock.

Agents get tools to read and change skills and memory, and, with Admin on a place, to set Hermes up there. They can
never approve a change, and those setup tools can't loosen a setting. An agent with Admin can still delete or move a
setting, or show a disabled one again, which can leave a looser one in effect. The exact rules are in
[how it works](docs/how-it-works.md).

## Your messages

In **Like Hermes**, unless you switch **Record my messages** off for the place, what you type goes into the profile's
memory provider after the agent has answered, as Hermes records its own conversations. This covers **every person** who
types in a session there, not only you. The switch is on by default, so
**a place already in Like Hermes starts recording with this version.** Agents can switch it off, never on.

**What is stored** (with the Mnemosyne provider):

- The **first 500 characters** of each message you typed in the session's main conversation, as `[USER] …`, in the
  memory of that conversation. Agents' replies are not stored. Other conversations don't recall it.
- **One exception, across all conversations:** a message with certain English phrases about yourself (such as "I'm
  proud", "feeling like", "I don't know how to", "imposter") is stored a second time, its first 400 characters, for the
  **whole profile**. Every session that uses the profile can recall that copy, and it then goes to that session's model.
- Later the provider sums up older messages (after about three and a half days); the originals stay, and it may drop
  ones it hasn't summed up after a week. An agent with the provider's export tool can read all of the profile's memory.

**What is not recorded:** messages of agents, subagents, plugins and schedules; what a widget, comments or a board
sent for you; attached files and other @mentions' contents; answers on an agent's question cards; chat between people; `/commands`, also the text a prompt
template puts in their place; messages of five characters or fewer; a run that failed or was stopped; anything from
before recording was on. Text you paste into a message counts as typed.

**Secrets:** a message with what looks like a key, a token, a stated password or a sign-in link is left out whole,
checked by the plugin and by Hermes's own scrub. The check reads patterns and can miss a secret written another way:
don't type secrets, or switch recording off. Nothing is recorded while Hermes's `memory.write_approval` is on, and
Hermes's own `sync_roles` setting applies.

**Deleting:** the Settings page lists the conversations recorded at this place (count and last date, no text) and
deletes one or all, summaries included; what agents saved themselves stays. Copies in backups stay. Deleting works only with Mnemosyne. Removing the place's
Hermes setting removes the list, not the memories.

## Good to know

- **What lasts in memory.** As in Hermes, a provider memory saved without a scope stays with its conversation. In
  **Like Hermes** a review has no provider tool, as Hermes's review has none: without memory files it learns into
  skills only, and lasting provider memories come from agents, besides the messages that are recorded.
- **It is not a security boundary.** An agent with a shell or file tools can read and change the profile's files
  directly. Approval, checks, history and read-only cover only changes made through this plugin.
- **The review model limit:** a session can only use a model it already uses (its own, or one of a conversation or
  subagent of it). With any other choice the review runs on the conversation's model, and its note says so.
- The profile's memory and recalled notes go into the prompt of the model in use, and a review sends it the
  conversation. A review costs tokens.
- **Each message you send goes to the profile's memory provider** for recall, if the profile has one. A provider may be
  a cloud service.
- **Search of the profile's past sessions is on** for every connected place, in every mode; no setting turns it off.
  What it finds goes to the model in use.
- A skill change changes the profile's skill everywhere it is used, Hermes included. Scripts run only when an agent
  runs them, from the profile's folder, on Pi's machine.
- Hermes must be on Pi's machine. There is no local backend and no fallback when Hermes is not there.
- Keep one automatic learner per place: don't run another memory-learning plugin beside **Ask first** or **Like Hermes**.

Tested on Linux with Pi Roam 1.12.0, Node.js 26.15.1, Hermes Agent 1.1.2 and the Mnemosyne memory provider 0.7.7.

## Credit

The review prompt and the `/learn` guide are adapted from [Hermes Agent](https://github.com/NousResearch/hermes-agent)
by Nous Research (MIT, notice in [NOTICE.md](NOTICE.md)).
