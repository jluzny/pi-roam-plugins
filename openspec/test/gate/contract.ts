// The test gate: a kind with one agent tool whose call is parked until a person says yes, so a test has a call held by
// an approval gate.

import { agentTool, bool, obj, participant, str } from "@earendil-works/pi-roam/v1";
import { gatePlugin } from "./plugin.ts";

/** The kind the tool hangs on: nothing of it is ever made. */
export const GateCall = gatePlugin.thing("call", { version: 1, ticks: {} });

/** The held tool's installed name (`fixture__gate__call__hold`). */
export const HOLD_TOOL = agentTool(GateCall.name, "hold");

/** A person's yes or no to a held call. */
export const GateAsk = gatePlugin.request("ask", {
	version: 1,
	input: obj({ note: str({ max: 400 }) }),
	answer: obj({ allow: bool() }),
	answeredBy: { atLeast: participant },
	raisedBy: "agents",
	workerRaise: true,
	notice: false,
	title: "A call waits for you",
	describe: ({ note }) => `Let the call run: ${note}`,
	waiting: "Waiting for a person's yes",
});
