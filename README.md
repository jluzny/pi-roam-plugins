# Pi Roam plugins

Ten plugins for [Pi Roam](https://pi.dev/roam): eight in this collection and two in their own repositories. Get told
when an agent needs you, let work go on after a usage limit, and see your project's plan beside the chat.

## The plugins

<table>
<tr>
<td width="300"><a href="https://github.com/jluzny/pi-roam-alerts"><img src="docs/images/alerts.png" width="280" alt="Alerts settings with three devices"></a></td>
<td>

**[Alerts](https://github.com/jluzny/pi-roam-alerts)**

Your phone or computer tells you when an agent needs you, fails or finishes, also when Pi isn't open.

*Own repository: [jluzny/pi-roam-alerts](https://github.com/jluzny/pi-roam-alerts). Install with
`pi-roam plugin install https://github.com/jluzny/pi-roam-alerts`. Needs Pi over https.*

</td>
</tr>
<tr>
<td width="300"><a href="https://github.com/jluzny/pi-roam-auto-resume"><img src="docs/images/auto-resume.png" width="280" alt="Paused until 19:55, with Resume now and Cancel"></a></td>
<td>

**[Auto-resume](https://github.com/jluzny/pi-roam-auto-resume)**

A session stopped by a usage limit or a dropped connection goes on by itself.

*Own repository: [jluzny/pi-roam-auto-resume](https://github.com/jluzny/pi-roam-auto-resume). Install with
`pi-roam plugin install https://github.com/jluzny/pi-roam-auto-resume`.*

</td>
</tr>
<tr>
<td width="300"><a href="plan-openspec/plugin/README.md"><img src="docs/images/plan-openspec.png" width="280" alt="A change with 1 of 3 tasks done"></a></td>
<td>

**[Plan & OpenSpec](plan-openspec/plugin/README.md)**

A project's plan beside the chat: what is done, what is next and who is working on it.

*Needs the `openspec` command.*

</td>
</tr>
<tr>
<td width="300"><a href="switcher/plugin/README.md"><img src="docs/images/switcher.png" width="280" alt="A list of sessions, one needs you"></a></td>
<td>

**[Agent switcher](switcher/plugin/README.md)**

Ctrl+Tab between sessions and subagents. Those that need you stand out.

</td>
</tr>
<tr>
<td width="300"><a href="tasks/plugin/README.md"><img src="docs/images/tasks.png" width="280" alt="A checklist with two of five tasks done"></a></td>
<td>

**[Task list](tasks/plugin/README.md)**

A checklist for each session that you and the agent share.

</td>
</tr>
<tr>
<td width="300"><a href="compaction/plugin/README.md"><img src="docs/images/compaction.png" width="280" alt="Summarize after 400,000 tokens"></a></td>
<td>

**[Early compaction](compaction/plugin/README.md)**

Long conversations are summarized sooner, at a size you choose.

</td>
</tr>
<tr>
<td width="300"><a href="web-tools/plugin/README.md"><img src="docs/images/web-tools.png" width="280" alt="An answer with linked sources"></a></td>
<td>

**[Web tools](web-tools/plugin/README.md)**

Agents can search the web and read pages.

*Needs a Tavily or Exa key.*

</td>
</tr>
<tr>
<td width="300"><a href="maki-memory/plugin/README.md"><img src="docs/images/maki-memory.png" width="280" alt="A list of project notes"></a></td>
<td>

**[Maki memory](maki-memory/plugin/README.md)**

Project notes that agents keep between sessions, shared with [maki](https://github.com/tontinton/maki).

</td>
</tr>
<tr>
<td width="300"><a href="free-answer/plugin/README.md"><img src="docs/images/free-answer.png" width="280" alt="A question with two choices, and a field for another answer"></a></td>
<td>

**[Free answer](free-answer/plugin/README.md)**

Write your own answer under the choices of an agent's question: in the card, its sheet and the Inbox.

</td>
</tr>
<tr>
<td width="300"><a href="hermes-bridge/plugin/README.md"><img src="docs/images/hermes-bridge.png" width="280" alt="Connected to a Hermes profile, changes ask first"></a></td>
<td>

**[Hermes](hermes-bridge/plugin/README.md)**

Agents use a Hermes Agent profile's memory and skills, and what they learn goes back, with your approval.

*Needs Hermes Agent on Pi's machine. Installed separately.*

</td>
</tr>
</table>

**What is where:** this collection holds other people's plugins with small changes. Plugins that are ours, or that we
extended a lot, have their own repositories. You find all of them on this page.

Press a picture for more. The plugins don't depend on each other: use all of them or only a few. The pictures show an
invented project.

## Install

You need a running Pi Roam. These are used with version 1.12.

On Pi's **Plugins** page, press **Add plugin** and paste `https://github.com/jluzny/pi-roam-plugins`. Or, in a terminal on
Pi's computer:

```sh
pi-roam plugin install https://github.com/jluzny/pi-roam-plugins
```

This adds seven of them: all but **Hermes**, which you install from a clone, as [its page](hermes-bridge/plugin/README.md)
says, and **Alerts** and **Auto-resume**, which have their own repositories. Turn off the ones you don't want on the
**Plugins** page.

> [!IMPORTANT]
> Plugins run with the same rights as Pi itself. Look through the code before you install it, here and anywhere else.

To stay on a version you have checked, add its commit: `git:github.com/jluzny/pi-roam-plugins@<commit>`.

## Help and changes

Something broken or missing? [Open an issue](https://github.com/jluzny/pi-roam-plugins/issues). To change a plugin, start
with [AGENTS.md](AGENTS.md): setup, tests and the rules, for people and agents. Each plugin's page links to its details.

## Credits

Several of these are other people's work, some with changes made here:

- **Alerts** and **Early compaction** by [Jan Bureš](https://github.com/jan-bures/pi-roam-plugins). This repository began
  as a fork of his.
- **Plan & OpenSpec** (from OpenSpec) by [Superdao and T3 Labs](https://github.com/T3-Venture-Labs-Limited/pi-roam-plugins)
- **Task list** by [Shariq Riaz](https://github.com/shariqriazz/pi-roam-power-pack)
- **Web tools** by [Irfan Sofyana Putra](https://github.com/irfansofyana/my-pi-roam)
- **Maki memory** is a port of the memory plugin in Tony Solomonik's [maki](https://github.com/tontinton/maki).
- **Free answer** by [Mirko Bozzetto](https://github.com/mirkobozzetto/pi-roam-setup).
- **Hermes** adapts its review prompt and `/learn` guide from
  [Hermes Agent](https://github.com/NousResearch/hermes-agent) by Nous Research (MIT).
- **Agent switcher** builds on [Dan Bachelder's threads](https://github.com/dbachelder/pi-roam-threads).

If you made one of these and want something credited differently, open a pull request.

[MIT](LICENSE). Plugins with a `LICENSE` file of their own keep their author's notice.
