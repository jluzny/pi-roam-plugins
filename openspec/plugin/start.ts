// Starting a session for a change: its name, where and what it starts with, and a session in the place given, opened
// with its request in the message box, not sent, the change pinned.

import type { Context, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { sessionOf } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { useAction, useLinks, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { requestFor } from "./actions.ts";
import type { Change, Project } from "./contract.ts";
import { type Left, leave } from "./pending.ts";
import { titleOf } from "./title.ts";

const NO_READ = [] as const;
const IN_CODING = { kind: "app", app: CodingApp } as const;

/** What a new session starts with: its folder, the text for its message box, a change to pin. */
export type StartWith = Left & { readonly folder: string };

/** The name of a session started for change `name`. */
export function sessionName(name: string): string {
	const { id, text } = titleOf(name);
	return id === "" ? text : `${id} ${text}`;
}

/**
 * Makes a session in `place` on `machine` and opens it, its request not sent; `undefined` while the reader may make
 * none there (or the place is not known yet).
 */
export function useStart(
	place: WorkspaceId | undefined,
	machine: MachineId,
): ((name: string, what: (ctx: Context) => Promise<StartWith>) => Promise<void>) | undefined {
	const hold = useWorkspace(place, NO_READ);
	const links = useLinks();
	const action = useAction();
	const make = hold.kind === "ready" ? hold.held.can.make : undefined;
	if (make === undefined) return undefined;
	return async (name: string, what: (ctx: Context) => Promise<StartWith>) => {
		const done = await action.run(async (ctx) => {
			const { folder, ...left } = await what(ctx);
			const { workspace } = await make.makeWorkspace(
				{
					kind: SessionWorkspace.name,
					name,
					input: { location: { kind: "folder", location: { machine, folder } } },
				},
				ctx,
			);
			leave(sessionOf(workspace), left);
			links.open({ kind: "workspace", workspace }, IN_CODING);
		});
		if (done?.kind === "failed") throw new Error(done.error);
	};
}

/** What a new session that implements `change` starts with. */
export function implementIn(project: Project, folder: string, machine: MachineId, change: Change): StartWith {
	// A store's changes are worked on from the code they are for; any other from the checkout holding it.
	const from = project.store === "" ? change.root : folder;
	const root = project.store === "" ? change.root : project.root;
	return {
		folder: from,
		// The written request, never the command: the command says nothing of AGENTS.md.
		text: requestFor("implement", change, { root, store: project.store, commands: false }),
		pin: { machine, main: project.main, folder: from, name: change.name },
	};
}
