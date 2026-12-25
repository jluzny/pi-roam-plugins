# Roadmap and OpenSpec

A read-only view of one project's plan and specs, modelled on an OpenSpec pane made for the herdr desktop app.

It reads two things from the project folder, on the machine the Pi's server runs on:

- `PLAN.md`: its sections, milestones and tasks.
- `openspec/`: open changes, archived changes and specs.

Either may be missing. The plugin writes nothing.

## Install

From a clone of this repository:

```sh
pi-roam plugin install "$PWD/roadmap/plugin"
```

## Use

In the coding app, choose **New thing…**, then **Roadmap**, type the project folder's absolute path and make it. Each
roadmap keeps its own folder. To show another one, add another roadmap.

Left empty, the folder is `DEFAULT_ROOT` in `contract.ts`, a placeholder you can set to your own.
