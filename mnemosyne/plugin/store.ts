// The Hermes memory store (`local.mnemosyne.memory-store`): each Hermes memory thing's fields, one document keyed by the
// thing's id, gone with the thing. Never listed, sorted or searched, so a document, not a table. It checks no caller
// (the things layer admits); the fields are a profile name and a boolean.

import { type FacetHost, keyed, method, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { HermesMemoryId, HermesMemoryValue, SomeHermesMemoryValue } from "./contract.ts";
import { EMPTY_MEMORY } from "./memory.ts";
import { mnemosynePlugin } from "./plugin.ts";

/** Every Hermes memory thing's fields, by the thing's id; absent until first written (`at`: `EMPTY_MEMORY`). */
const Values = mnemosynePlugin.document("memory-values", {
	schema: HermesMemoryValue,
	version: 1,
	keyed: true,
	persist: true,
	initial: () => EMPTY_MEMORY,
	// Two fields: each write stores the whole value as a new base, so only the latest is kept and a load replays nothing.
	checkpointWhen: () => true,
});

/** The Hermes memory things' fields and their writes. */
export const HermesMemoryStore = mnemosynePlugin.local("memory-store", {
	version: 1,
	params: {},
	members: {
		/** Hermes memory thing `key`'s fields: `get` answers `undefined` until first written, `at` `EMPTY_MEMORY`. */
		values: keyed(HermesMemoryValue),
		/** Sets the fields given of thing `thing`; the others stay. */
		set: method(obj({ thing: HermesMemoryId, values: SomeHermesMemoryValue })),
		/** Removes thing `thing`'s fields. Safe to repeat. */
		clear: method(obj({ thing: HermesMemoryId })),
	},
});

/** Serves `HermesMemoryStore` on `host`. */
export function serveMemoryStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(HermesMemoryStore, (_params, self) => {
		const values = self.document(Values);
		return {
			values,
			set: ({ thing, values: given }, ctx) =>
				self.tx(async (tx) => {
					const draft = await tx.draft(values, thing);
					if (given.profile !== undefined) draft.profile = given.profile;
					if (given.includeRaw !== undefined) draft.includeRaw = given.includeRaw;
					return null;
				}, ctx),
			clear: async ({ thing }, ctx) => {
				await values.retire(thing, ctx);
				return null;
			},
		};
	});
}
