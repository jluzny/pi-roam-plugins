// Which Hermes memory mapping applies to a session, read on the server as the server (the agent never names a
// profile): the nearest Hermes memory thing coming down to the session that is not hidden there (an `override` kind:
// Disable here hides every one from above), its fields, and the session's project name for `project:<name>`.
// Server only.

import {
	type Ctx,
	idOf,
	isChordError,
	Pi,
	type PiRoamPrincipal,
	type SessionId,
	ThingsList,
	until,
	Workspace,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type HermesMemoryId, HermesMemoryKind } from "./contract.ts";
import { EMPTY_MEMORY } from "./memory.ts";
import { HermesMemoryStore } from "./store.ts";

/** The mapping in effect at a session. */
export type Mapping =
	| { readonly kind: "none" }
	| { readonly kind: "no-profile"; readonly thing: HermesMemoryId }
	| {
			readonly kind: "profile";
			readonly thing: HermesMemoryId;
			readonly profile: string;
			readonly includeRaw: boolean;
			/** Whether agents may remember, correct and forget facts in this profile (off until a person turns it on). */
			readonly allowSaving: boolean;
			/** The project the session belongs to (its name, the same on both machines); `undefined` below Pi directly. */
			readonly project: string | undefined;
	  };

/**
 * The mapping in effect at `session`, read in `root` (the server's context): `none` when nothing applies there
 * (disabled, or no thing comes down), `no-profile` when the nearest thing names none, `profile` with its fields.
 */
export async function resolveMapping(root: Ctx<PiRoamPrincipal>, session: SessionId): Promise<Mapping> {
	const workspace = session as unknown as WorkspaceId;
	const listed = await root.get(ThingsList, { workspace, kind: HermesMemoryKind.name, from: "" });
	let rows: Awaited<ReturnType<typeof listed.list.watch>>["value"]["rows"];
	try {
		const watch = await listed.list.watch(root);
		rows = watch.value.rows;
		await watch.stop();
	} finally {
		listed.release();
	}
	// The nearest not hidden there is the one in effect: a place hiding one of an override kind hides its kind above.
	const nearest = rows.findLast((row) => !row.hidden);
	const thing = nearest === undefined ? undefined : idOf(HermesMemoryKind, nearest);
	if (thing === undefined) return { kind: "none" };
	const store = await root.get(HermesMemoryStore, {});
	const value = await store.values.get(thing, root);
	const profile = value?.profile ?? EMPTY_MEMORY.profile;
	const includeRaw = value?.includeRaw ?? EMPTY_MEMORY.includeRaw;
	if (profile === "") return { kind: "no-profile", thing };
	const saving = await store.saving.get(thing, root);
	return {
		kind: "profile",
		thing,
		profile,
		includeRaw,
		allowSaving: saving?.allowSaving ?? EMPTY_MEMORY.allowSaving,
		project: await projectOf(root, workspace),
	};
}

/** The name of the workspace the session belongs to (its parent), `undefined` at Pi directly or when gone. */
async function projectOf(root: Ctx<PiRoamPrincipal>, session: WorkspaceId): Promise<string | undefined> {
	let place: Awaited<ReturnType<typeof root.get<typeof Workspace>>>;
	try {
		place = await root.get(Workspace, { workspace: session });
	} catch (error) {
		if (isChordError(error, "forbidden")) return undefined;
		throw error;
	}
	try {
		const info = await until(place.info, (value) => value !== undefined, root);
		if (info.parent === null) return undefined;
		const parent = await root.get(Workspace, { workspace: info.parent });
		try {
			const above = await until(parent.info, (value) => value !== undefined, root);
			return above.kind === Pi.name ? undefined : above.name;
		} finally {
			parent.release();
		}
	} catch (error) {
		if (isChordError(error, "forbidden")) return undefined;
		throw error;
	} finally {
		place.release();
	}
}
