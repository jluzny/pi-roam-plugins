# Pi Roam plugins

Ten plugins for [Pi Roam](https://pi.dev/roam). The collection holds small changes to other people's plugins; the rest
have their own repositories. Get told when an agent needs you, let work go on after a usage limit, and see your
project's plan beside the chat.

## The plugins

<table>
<tr>
<td width="300"><a href="alerts/plugin/README.md"><img src="docs/images/alerts.png" width="280" alt="Alerts settings with three devices"></a></td>
<td>

**[Alerts](alerts/plugin/README.md)** — *In this collection*

Your phone or computer tells you when an agent needs you, fails or finishes, also when Pi isn't open. Needs Pi over
https.

</td>
</tr>
<tr>
<td width="300"><a href="compaction/plugin/README.md"><img src="docs/images/compaction.png" width="280" alt="Summarize after 400,000 tokens"></a></td>
<td>

**[Early compaction](compaction/plugin/README.md)** — *In this collection*

Long conversations are summarized sooner, at a size you choose.

</td>
</tr>
<tr>
<td width="300"><a href="free-answer/plugin/README.md"><img src="docs/images/free-answer.png" width="280" alt="A question with two choices, and a field for another answer"></a></td>
<td>

**[Free answer](free-answer/plugin/README.md)** — *In this collection*

Write your own answer under the choices of an agent's question: in the card, its sheet and the Inbox.

</td>
</tr>
<tr>
<td width="300"><a href="web-tools/plugin/README.md"><img src="docs/images/web-tools.png" width="280" alt="An answer with linked sources"></a></td>
<td>

**[Web tools](web-tools/plugin/README.md)** — *In this collection*

Agents can search the web and read pages. Needs a Tavily or Exa key.

</td>
</tr>
<tr>
<td width="300"><a href="https://github.com/jluzny/pi-roam-auto-resume"><img src="docs/images/auto-resume.png" width="280" alt="Paused until 19:55, with Resume now and Cancel"></a></td>
<td>

**[Auto-resume](https://github.com/jluzny/pi-roam-auto-resume)** — *Own repository*

A session stopped by a usage limit or a dropped connection goes on by itself.

Install: `pi-roam plugin install https://github.com/jluzny/pi-roam-auto-resume`

</td>
</tr>
<tr>
<td width="300"><a href="https://github.com/jluzny/pi-roam-agent-switcher"><img src="docs/images/switcher.png" width="280" alt="A list of sessions, one needs you"></a></td>
<td>

**[Agent switcher](https://github.com/jluzny/pi-roam-agent-switcher)** — *Own repository*

Ctrl+Tab between sessions and subagents. Those that need you stand out.

Install: `pi-roam plugin install https://github.com/jluzny/pi-roam-agent-switcher`

</td>
</tr>
<tr>
<td width="300"><a href="https://github.com/jluzny/pi-roam-tasks"><img src="docs/images/tasks.png" width="280" alt="A checklist with two of five tasks done"></a></td>
<td>

**[Task list](https://github.com/jluzny/pi-roam-tasks)** — *Own repository*

A checklist for each session that you and the agent share. Needs Pi Roam 1.12 or newer.

Install: `pi-roam plugin install https://github.com/jluzny/pi-roam-tasks`

</td>
</tr>
<tr>
<td width="300"><a href="https://github.com/jluzny/pi-roam-maki-memory"><img src="docs/images/maki-memory.png" width="280" alt="A list of project notes"></a></td>
<td>

**[Maki memory](https://github.com/jluzny/pi-roam-maki-memory)** — *Own repository*

Project notes that agents keep between sessions, shared with [maki](https://github.com/tontinton/maki).

Install: `pi-roam plugin install https://github.com/jluzny/pi-roam-maki-memory`

</td>
</tr>
<tr>
<td width="300"><a href="https://github.com/jluzny/pi-roam-hermes-bridge"><img src="docs/images/hermes-bridge.png" width="280" alt="Connected to a Hermes profile, changes ask first"></a></td>
<td>

**[Hermes](https://github.com/jluzny/pi-roam-hermes-bridge)** — *Own repository*

Agents use a Hermes Agent profile's memory and skills, and what they learn goes back, with your approval. Needs Hermes
Agent on Pi's machine.

Install: `pi-roam plugin install https://github.com/jluzny/pi-roam-hermes-bridge`

</td>
</tr>
<tr>
<td width="300"><a href="https://github.com/jluzny/pi-roam-plan-openspec"><img src="docs/images/plan-openspec.png" width="280" alt="A change with 1 of 3 tasks done"></a></td>
<td>

**[Plan & OpenSpec](https://github.com/jluzny/pi-roam-plan-openspec)** — *Own repository*

A project's plan beside the chat: what is done, what is next and who is working on it. Needs the `openspec` command.

Install: `pi-roam plugin install https://github.com/jluzny/pi-roam-plan-openspec`

</td>
</tr>
</table>

**What is where:** this collection is mostly other people's work, with small changes made for Pi Roam. Plugins that are
ours, or that we extended a lot, have their own repositories. You find all of them on this page. Credits and licences
are below and in each plugin's folder.

Press a picture for more. The plugins don't depend on each other: use all of them or only a few. The pictures show an
invented project.

## Install

You need a running Pi Roam. These are used with version 1.12.

On Pi's **Plugins** page, press **Add plugin** and paste `https://github.com/jluzny/pi-roam-plugins`. Or, in a terminal on
Pi's computer:

```sh
pi-roam plugin install https://github.com/jluzny/pi-roam-plugins
```

It installs the plugins marked *In this collection* above; turn off the ones you don't want on the **Plugins** page.
Each plugin marked *Own repository* has its own install command in the table.

Installed **Alerts** from its own repository before? Remove that source first with
`pi-roam plugin remove git:github.com/jluzny/pi-roam-alerts`: the collection offers Alerts too, so Pi refuses its
install while both are listed. Your devices and choices stay.

> [!IMPORTANT]
> Plugins run with the same rights as Pi itself. Look through the code before you install it, here and anywhere else.

To stay on a version you have checked, add its commit: `git:github.com/jluzny/pi-roam-plugins@<commit>`.

## Updating from an older collection

**Update the collection first**: it removes these plugins. Then install each one you use from its own repository; its
settings and stored data stay in Pi. Installing one before the update is refused, because the old collection still
offers the same plugin.

- **Agent switcher** — `pi-roam plugin install https://github.com/jluzny/pi-roam-agent-switcher`
- **Maki memory** — `pi-roam plugin install https://github.com/jluzny/pi-roam-maki-memory`
- **Plan & OpenSpec** — `pi-roam plugin install https://github.com/jluzny/pi-roam-plan-openspec`
- **Task list** — `pi-roam plugin install https://github.com/jluzny/pi-roam-tasks`. Its plugin name is now
  `jluzny.tasks` (it was `powerpack.tasks`), and it needs Pi Roam 1.12 or newer: lists made under the old name stay
  stored and are hidden after the switch.

**Hermes** was never installed by the collection, but pulling the collection deletes the `hermes-bridge/` folder that
older clones had. If you ran Hermes from that folder, switch to
[its repository](https://github.com/jluzny/pi-roam-hermes-bridge) before you pull:
[switching sources](https://github.com/jluzny/pi-roam-hermes-bridge/blob/main/docs/switching.md) has the steps. If
you never used it, nothing changes for you.

**Alerts** is back in the collection: the update installs it. It lived in its own repository for a short while; its
plugin name is still `jluzny.alerts`, so devices and choices from that repository stay. If you added that repository as
a source, remove it first with `pi-roam plugin remove git:github.com/jluzny/pi-roam-alerts`, or the whole update is
refused. A collection older than Alerts 0.2.0 has Alerts as `local.alerts`, whose devices and choices start fresh
under the new name: turn each device on again in Pi's Alerts settings.

## Help and changes

Something broken or missing? [Open an issue](https://github.com/jluzny/pi-roam-plugins/issues). To change a plugin, start
with [AGENTS.md](AGENTS.md): setup, tests and the rules, for people and agents. Each plugin's page links to its details.
For what an update removes, see the [changelog](CHANGELOG.md).

## Credits

Most of the collection is other people's work, with changes made for Pi Roam; a plugin with its own repository keeps
its credit and licence there. Thank you to:

- **Alerts** and **Early compaction** by [Jan Bureš](https://github.com/jan-bures/pi-roam-plugins). This repository began
  as a fork of his.
- **Free answer** by [Mirko Bozzetto](https://github.com/mirkobozzetto/pi-roam-setup).
- **Web tools** by [Irfan Sofyana Putra](https://github.com/irfansofyana/my-pi-roam).
- **Plan & OpenSpec** (from OpenSpec) by [Superdao and T3 Labs](https://github.com/T3-Venture-Labs-Limited/pi-roam-plugins).
- **Task list** by [Shariq Riaz](https://github.com/shariqriazz/pi-roam-power-pack).
- **Maki memory** is a port of the memory plugin in Tony Solomonik's [maki](https://github.com/tontinton/maki).
- **Hermes** adapts its review prompt and `/learn` guide from
  [Hermes Agent](https://github.com/NousResearch/hermes-agent) by Nous Research (MIT).
- **Agent switcher** builds on [Dan Bachelder's threads](https://github.com/dbachelder/pi-roam-threads).

If you made one of these and want something credited differently, open a pull request.

[MIT](LICENSE). Plugins with a `LICENSE` file of their own keep their author's notice.
