// The setting, kept once for the Pi.

import { allow, constant, defineFacet, deny, method, obj, opt } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { After, CompactionLimit, CompactionSettings, DEFAULT_AFTER, PauseAt, WHEN_FULL } from "./contract.ts";
import { compactionPlugin } from "./plugin.ts";

const Kept = compactionPlugin.document("kept", {
	schema: obj({ after: After, pauseAt: opt(PauseAt) }),
	version: 1,
	initial: () => ({ after: DEFAULT_AFTER }),
	persist: true,
	// One small value: a checkpoint each time keeps it a single row.
	checkpointWhen: () => true,
});

const Store = compactionPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		after: After,
		pauseAt: PauseAt,
		setAfter: method(obj({ after: After })),
		setPauseAt: method(obj({ pauseAt: PauseAt })),
	},
});

export default defineFacet((host) => {
	host.serve(Store, (_params, self) => {
		const kept = self.document(Kept);
		return {
			after: self.derive([kept], ([{ after }]) => after),
			setAfter: async ({ after }, ctx) => {
				await kept.change((draft) => {
					draft.after = after;
				}, ctx);
				return null;
			},
			pauseAt: self.derive([kept], ([{ pauseAt }]) => pauseAt ?? WHEN_FULL),
			setPauseAt: async ({ pauseAt }, ctx) => {
				await kept.change((draft) => {
					draft.pauseAt = pauseAt;
				}, ctx);
				return null;
			},
		};
	});
	thingServer(host, CompactionSettings, {
		implement: ({ self }) => {
			const store = self.get(Store, {});
			return {
				after: () => store.after,
				pauseAt: () => store.pauseAt,
				setAfter: (args, ctx) => store.setAfter(args, ctx),
				setPauseAt: (args, ctx) => store.setPauseAt(args, ctx),
			};
		},
	});
	host.serve(
		CompactionLimit,
		(_params, _principal, _admitted, self) => {
			const store = self.get(Store, {});
			return { after: store.after, pauseAt: store.pauseAt };
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "worker" ? allow({}) : deny("compaction: for the sessions' workers")),
		},
	);
});
