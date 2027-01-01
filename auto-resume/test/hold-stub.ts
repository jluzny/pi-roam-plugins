// hold.test.ts's control of its scripted gate: a server-wide local object the test sets `active` and `pass` on, and
// the stub server derives the gate's state from, in place of the reserve store's.
import { bool, EpochMs, method, nul, obj, opt, plugin } from "@earendil-works/pi-roam/v1";

const holdStubPlugin = plugin("jluzny.auto-resume");

/** What the scripted gate reads: whether a hold is possible at all, and the session's Resume-now pass (0: none). */
export const HoldStub = holdStubPlugin.local("hold-stub", {
	version: 1,
	params: {},
	members: {
		active: bool(),
		pass: EpochMs,
		set: method(obj({ active: opt(bool()), pass: opt(EpochMs) }), nul()),
	},
});
