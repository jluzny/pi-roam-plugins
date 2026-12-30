# Pi Roam plugins

Eight plugins for [Pi Roam](https://pi.dev/roam): get told when an agent needs you, let work go on after a usage limit,
and see your project's plan beside the chat.

![A project's plan open beside a chat](docs/images/openspec.png)

## The plugins

| Plugin | What it does for you | You need |
| --- | --- | --- |
| **[Alerts](alerts/plugin/README.md)** | Tells your phone and computer when an agent needs you, fails or finishes, also when Pi isn't open | Pi over https |
| **[Auto-resume](auto-resume/plugin/README.md)** | Continues a session by itself once your plan's usage limit resets | |
| **[OpenSpec](openspec/plugin/README.md)** | Shows a project's plan, its progress and who is working on it | the `openspec` command |
| **[Agent switcher](switcher/plugin/README.md)** | Ctrl+Tab between sessions and subagents | |
| **[Task list](tasks/plugin/README.md)** | Gives each session a checklist you and the agent share | |
| **[Early compaction](compaction/plugin/README.md)** | Summarizes long conversations sooner, at a size you choose | |
| **[Web tools](web-tools/plugin/README.md)** | Lets agents search the web and read pages | a Tavily or Exa key |
| **[Maki memory](maki-memory/plugin/README.md)** | Gives agents project notes they keep between sessions, shared with [maki](https://github.com/tontinton/maki) | |

They don't depend on each other. Use all of them or only a few.

## Install

You need a running Pi Roam. These are used with version 1.12.

On Pi's **Plugins** page, press **Add plugin** and paste `https://github.com/jluzny/pi-roam-plugins`. Or, in a terminal on
Pi's computer:

```sh
pi-roam plugin install https://github.com/jluzny/pi-roam-plugins
```

This adds all eight. Turn off the ones you don't want on the **Plugins** page.

> [!IMPORTANT]
> Plugins run with the same rights as Pi itself. Look through the code before you install it, here and anywhere else.

To stay on a version you have checked, add its commit: `git:github.com/jluzny/pi-roam-plugins@<commit>`.

## What it looks like

<table>
<tr>
<td width="62%" valign="top">

**Auto-resume** waits for the limit to reset, then continues.

<img src="docs/images/auto-resume.png" alt="Under the message box: Paused until 18:36, with Resume now and Cancel">

**Agent switcher** opens with Ctrl+Tab.

<img src="switcher/docs/switcher.png" alt="A list of sessions; one of them needs you">

</td>
<td width="38%" valign="top">

**Alerts** reach every device you choose.

<img src="docs/images/alerts.png" alt="The Alerts settings on a phone">

</td>
</tr>
</table>

## Help and changes

Something broken or missing? [Open an issue](https://github.com/jluzny/pi-roam-plugins/issues). To change a plugin, start
with [AGENTS.md](AGENTS.md): setup, tests and the rules, for people and agents. Each plugin's page links to its details.

## Credits

Several of these are other people's work, some with changes made here:

- **Alerts** and **Early compaction** by [Jan Bureš](https://github.com/jan-bures/pi-roam-plugins). This repository began
  as a fork of his.
- **OpenSpec** by [Superdao and T3 Labs](https://github.com/T3-Venture-Labs-Limited/pi-roam-plugins)
- **Task list** by [Shariq Riaz](https://github.com/shariqriazz/pi-roam-power-pack)
- **Web tools** by [Irfan Sofyana Putra](https://github.com/irfansofyana/my-pi-roam)
- **Maki memory** is a port of the memory plugin in Tony Solomonik's [maki](https://github.com/tontinton/maki).
- **Agent switcher** builds on [Dan Bachelder's threads](https://github.com/dbachelder/pi-roam-threads).

If you made one of these and want something credited differently, open a pull request.

[MIT](LICENSE). Plugins with a `LICENSE` file of their own keep their author's notice.
