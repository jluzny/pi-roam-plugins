// The test gate on a session's worker: the held tool and the hook that parks each call until a person answers.

import { bool, defineFacet, type JsonValue, obj, type RequestId, str } from "@earendil-works/pi-roam/v1";
import {
	hook,
	RequestSettled,
	type RequestSettledValue,
	raiseAsAgents,
	ToolTask,
	withRequestInvocation,
} from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, thingTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { GateAsk, GateCall, HOLD_TOOL } from "./contract.ts";
import { gatePlugin } from "./plugin.ts";

/** What the gate asked about in a call's task: the request, and the note a person reads in it. */
type Asked = { readonly request: RequestId; readonly note: string };

/** The memo of a call's task holding its `Asked`. */
const ASKED = gatePlugin.id("asked");

export default defineFacet((_host, self) => {
	thingTools(self, GateCall, {
		description: "Test gate: a call that waits for a person's yes.",
		tools: () => [hold()],
		hooks: GATE,
	});
});

/** `hold`: a test call a person must allow before it runs. */
function hold() {
	return defineTool({
		name: "hold",
		description: "A call that waits for a person's yes. Answers `{ held: true }` once allowed.",
		parameters: obj({ note: str({ min: 1, max: 400 }) }),
		structuredOutputSchema: obj({ held: bool() }),
		execute: async () => answered({ held: true }),
	});
}

/** The gate: a `hold` call raises a yes-or-no request and parks until it settles. */
const GATE = [
	hook(ToolTask, {
		beforeTool: async (call, api, context) => {
			if (call.name !== HOLD_TOOL) return undefined;
			const note = typeof call.arguments.note === "string" ? call.arguments.note : "held call";
			const asked = await api.memo<Asked>(ASKED, context);
			if (asked !== undefined && asked.note !== note)
				return { block: "The call changed after a person was asked about it." };
			const settled = asked === undefined ? undefined : await api.readSignal(RequestSettled, asked.request, context);
			if (settled?.kind === "value")
				return allowed(settled.value) ? undefined : { block: "A person did not allow the call." };
			const gated = { conversationId: api.conversationId, callId: call.id, taskId: api.taskId };
			let receipt: Awaited<ReturnType<typeof raiseAsAgents>>;
			try {
				receipt = await raiseAsAgents(
					GateAsk,
					{ input: { note }, why: "The agent wants to run a held call." },
					withRequestInvocation(gated, context),
				);
			} catch (error) {
				if (asked === undefined) throw error;
				return { sleep: { signals: [RequestSettled.key(asked.request)] } };
			}
			if (asked === undefined) await api.memo<Asked>(ASKED, { request: receipt.request, note }, context);
			if (receipt.status !== "open" && receipt.status !== "resolved")
				return { block: "The request closed before a person answered." };
			return { sleep: { signals: [RequestSettled.key(receipt.request)] } };
		},
	}),
];

/** Whether a settlement says yes: resolved, with `allow` true. */
function allowed({ status, result }: RequestSettledValue): boolean {
	return status === "resolved" && isAllow(result);
}

/** Whether a resolved result is a yes (`{ allow: true }`): stored JSON. */
function isAllow(result: JsonValue | undefined): boolean {
	return typeof result === "object" && result !== null && "allow" in result && result.allow === true;
}
