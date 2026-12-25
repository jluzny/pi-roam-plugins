# Roadmap and OpenSpec

A read-only view of one project's plan and specs, modelled on an OpenSpec pane made for the herdr desktop app.

It reads two things from the project folder, on the machine the Pi's server runs on:

- `PLAN.md`: its sections, milestones and tasks.
- `openspec/`: open changes, archived changes and specs.

Either may be missing. The plugin writes nothing.

## Set up

There is no form for the folder yet. Before installing, set `DEFAULT_ROOT` in `contract.ts` to your project's absolute
path, then:

```sh
pi-roam plugin install "$PWD/roadmap/plugin"
```

Then add a **Project** (**New thing…** in the coding app) and open it.

## Limits

Every project added this way reads the same folder.
