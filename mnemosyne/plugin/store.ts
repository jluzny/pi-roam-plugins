// The Hermes memory store (`local.mnemosyne.memory-store`): each Hermes memory thing's fields, one document per
// field group keyed by the thing's id, gone with the thing. Never listed, sorted or searched, so documents, not tables.
// The profile and raw switch stay in `memory-values` as version 1 wrote them; the saving switch lives in its own
// `memory-saving` document, so an updated Pi reads an old mapping with saving off and no stored migration is needed.

import { type FacetHost, keyed, method, obj, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { HermesMemoryId, SavingValue, SomeHermesMemoryValue, StoredHermesMemoryValue } from "./contract.ts";
import { mnemosynePlugin } from "./plugin.ts";

/** Every Hermes memory thing's profile and raw switch, by the thing's id; absent until first written. */
const Values = mnemosynePlugin.document("memory-values", {
	schema: StoredHermesMemoryValue,
	version: 1,
	keyed: true,
	persist: true,
	initial: () => ({ profile: "", includeRaw: false }),
	// Two fields: each write stores the whole value as a new base, so only the latest is kept and a load replays nothing.
	checkpointWhen: () => true,
});

/** Every Hermes memory thing's saving switch, by the thing's id; absent until first written (`false`). */
const Saving = mnemosynePlugin.document("memory-saving", {
	schema: SavingValue,
	version: 1,
	keyed: true,
	persist: true,
	initial: () => ({ allowSaving: false }),
	checkpointWhen: () => true,
});

/** The Hermes memory things' fields and their writes. */
export const HermesMemoryStore = mnemosynePlugin.local("memory-store", {
	version: 2,
	params: {},
	members: {
		/** Hermes memory thing `key`'s stored profile and raw switch: `get` `undefined` until first written. */
		values: keyed(StoredHermesMemoryValue),
		/** Hermes memory thing `key`'s saving switch: `get` `undefined` until first written, `at` false. */
		saving: keyed(SavingValue),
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
		const saving = self.document(Saving);
		return {
			values,
			saving,
			set: ({ thing, values: given }, ctx) =>
				self.tx(async (tx) => {
					if (given.profile !== undefined || given.includeRaw !== undefined) {
						const draft = await tx.draft(values, thing);
						if (given.profile !== undefined) draft.profile = given.profile;
						if (given.includeRaw !== undefined) draft.includeRaw = given.includeRaw;
					}
					if (given.allowSaving !== undefined) {
						const draft = await tx.draft(saving, thing);
						draft.allowSaving = given.allowSaving;
					}
					return null;
				}, ctx),
			clear: async ({ thing }, ctx) => {
				await values.retire(thing, ctx);
				await saving.retire(thing, ctx);
				return null;
			},
		};
	});
}
