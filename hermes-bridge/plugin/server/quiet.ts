// Who may read a settings thing where "Inherit things" is off above it. Pi Roam shows a kind that asks a rung at a
// place (`placeAtLeast`) there all the same, so a session's agents without Admin there would read the setting from
// above, which they were not given before: the server gives them nothing of it (`server.ts`). Here: whether a thing
// held at a place comes to it through such a place, once for a method's check and followed for the state members.

import * as pi from "@earendil-works/pi-roam/v1";
import { quietBetween } from "./rules.ts";

type X = pi.Ctx<pi.PiRoamPrincipal>;
type Host = { root<T>(run: (root: X) => Promise<T>, context: pi.Context): Promise<T> };

/** The words of the refusal. */
export const QUIET_TEXT =
	'"Inherit things" is off here, so this setting from above is not given to you here; it takes Admin at this place.';

/**
 * One walk from `w` up to where `thing` lives. `follow` reads each value on the way. What it holds goes into `held`,
 * for the caller to release: at once after a check, after a change when followed.
 */
async function walk(
	root: X,
	thing: string,
	w: pi.WorkspaceId,
	follow: <T>(member: pi.Watchable<T>) => Promise<T>,
	held: { release(): void }[],
): Promise<boolean> {
	const at = await root.get(pi.ThingPlace, { thing: thing as pi.ThingId });
	held.push(at);
	const home = await follow(at.workspace);
	return await quietBetween(w, home as pi.WorkspaceId, async (place) => {
		const ref = await root.get(pi.Workspace, { workspace: place });
		held.push(ref);
		return await follow(ref.info);
	});
}

function release(held: { release(): void }[]): void {
	for (const ref of held.splice(0)) ref.release();
}

/** Whether `thing`, held at `w`, comes there through a place with "Inherit things" off, now. */
export async function isQuiet(root: X, thing: string, w: pi.WorkspaceId): Promise<boolean> {
	const held: { release(): void }[] = [];
	try {
		return await walk(
			root,
			thing,
			w,
			async (member) => (await pi.until(member, (v) => v !== undefined, root))!,
			held,
		);
	} finally {
		release(held);
	}
}

/** The same, followed: for `self.follow`. It walks again whenever a value on the way changes. */
export function followQuiet(host: () => Host, thing: string, w: pi.WorkspaceId): pi.FollowAttach<boolean> {
	return async (observer, context) => {
		const stop = pi.withCancel(pi.BACKGROUND_CONTEXT);
		const first = Promise.withResolvers<boolean>();
		let attached = false;
		const run = host().root(async (root) => {
			while (stop.context.abortSignal?.aborted !== true) {
				const spell = pi.withCancel(stop.context);
				const changed = Promise.withResolvers<void>();
				stop.context.abortSignal?.addEventListener("abort", () => changed.resolve(), { once: true });
				const held: { release(): void }[] = [];
				try {
					const quiet = await walk(
						root,
						thing,
						w,
						async (member) => {
							const value = (await pi.until(member, (v) => v !== undefined, spell.context))!;
							const watch = await member.watch(spell.context);
							const seen = JSON.stringify(value);
							if (JSON.stringify(watch.value) !== seen) changed.resolve();
							watch.start(async (call) => {
								if (call.kind !== "value" || JSON.stringify(call.value) !== seen) changed.resolve();
							});
							return value;
						},
						held,
					);
					if (!attached) {
						attached = true;
						first.resolve(quiet);
					} else {
						observer.advance({ kind: "value", value: quiet, ops: [["r", quiet]], retired: false }, context);
					}
					await changed.promise;
				} finally {
					spell.cancel(new Error("hermes-bridge: walked again"));
					release(held);
				}
			}
		}, stop.context);
		run.catch((error: unknown) => {
			if (!attached) first.reject(error);
			else if (stop.context.abortSignal?.aborted !== true) observer.end({ kind: "failed", error });
		});
		// Later: it is asked for inside a batch, and an aborted root releases what it holds at once.
		const detach = () => queueMicrotask(() => stop.cancel(new Error("hermes-bridge: no longer followed")));
		context.abortSignal?.addEventListener("abort", detach, { once: true });
		return { value: await first.promise, detach };
	};
}
