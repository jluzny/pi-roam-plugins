// The fake model provider on a session's worker: answers from the request's script; a "!error " answer fails and a
// "!call <tool> <json>" answer calls a tool.
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { FAKE_PROVIDER, FakeModelProvider, SCRIPT_ENV } from "./contract.ts";

const ERROR_PREFIX = "!error ";
const CALL_PREFIX = "!call ";

export default defineFacet((_host, self) => {
	thingHarness(self, FakeModelProvider);
	self.contribute(ModelProviderCode, [
		{
			kind: FakeModelProvider.name,
			load: async () => {
				const faux = fauxProvider({ provider: FAKE_PROVIDER });
				return {
					...faux.provider,
					streamSimple: (model, context, options) => {
						const script = JSON.parse(options?.env?.[SCRIPT_ENV] ?? '["ok"]') as string[];
						// A run that ended in an error leaves no answer in the context; a tool call adds no user message before
						// its result; the note before a continue is a user message.
						const turn = Math.max(
							0,
							context.messages.filter(({ role }) => role === "user").length +
								context.messages.filter(
									(message) =>
										message.role === "assistant" &&
										"stopReason" in message &&
										message.stopReason === "toolUse",
								).length -
								1,
						);
						const answer = script[Math.min(turn, script.length - 1)] ?? "ok";
						if (answer.startsWith(CALL_PREFIX)) {
							const rest = answer.slice(CALL_PREFIX.length);
							const space = rest.indexOf(" ");
							const tool = space < 0 ? rest : rest.slice(0, space);
							const args = space < 0 ? {} : JSON.parse(rest.slice(space + 1));
							faux.setResponses([fauxAssistantMessage([fauxToolCall(tool, args)], { stopReason: "toolUse" })]);
						} else {
							faux.setResponses([
								answer.startsWith(ERROR_PREFIX)
									? fauxAssistantMessage([], {
											stopReason: "error",
											errorMessage: answer.slice(ERROR_PREFIX.length),
										})
									: fauxAssistantMessage(answer),
							]);
						}
						return faux.provider.streamSimple(model, context, options);
					},
				};
			},
		},
	]);
});
