// The plugin's worker facet: the always-installed `memory` tool and the
// system-prompt sections, scoped to the calling conversation's folder on
// This device.

import { type Context, contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { chord, defineExtension, type PromptSection } from "@earendil-works/pi-roam/v1/worker";
import { defineTool, HarnessPlugins, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { MemoryHost } from "./contract.ts";
import {
	executeMemory,
	MAX_TAGS,
	MEMORY_TOOL_DESCRIPTION,
	MEMORY_TOOL_SCHEMA,
	MEMORY_USAGE_HINT,
	MemoryStore,
	makiStateDir,
	NodeFs,
	resolveMemoryForLocation,
} from "./memory.ts";
import { makiMemoryPlugin } from "./plugin.ts";

export default defineFacet((host) => {
	contribute(host, makiMemoryPlugin.id("agent"), (part) => {
		const harness = part.registry(SessionHarness);
		const store = new MemoryStore(new NodeFs());
		let cachedDevice: string | undefined;

		const thisDevice = async (context: Context): Promise<string | null> => {
			if (cachedDevice !== undefined) return cachedDevice;
			try {
				const ref = await chord(async (ctx) => ctx.get(MemoryHost, {}), context);
				const device = ref.device.value;
				if (typeof device === "string" && device !== "") cachedDevice = device;
				return cachedDevice ?? null;
			} catch {
				return null;
			}
		};

		const resolveDir = async (
			conversationId: Parameters<typeof conversationKey>[0],
			context: Context,
		): Promise<{ dir: string | null; err: string | null }> => {
			const stateDir = makiStateDir();
			const location = await harness.value?.location(conversationKey(conversationId), context);
			if (stateDir === null) return { dir: null, err: "cannot resolve state dir" };
			if (location === undefined) return { dir: null, err: "cannot resolve project dir" };
			const device = await thisDevice(context);
			return resolveMemoryForLocation(location, device, stateDir, store.fs);
		};

		const memoryTool = defineTool({
			name: "memory",
			direct: true,
			description: MEMORY_TOOL_DESCRIPTION,
			parameters: MEMORY_TOOL_SCHEMA as never,
			execute: async (args, api, context) => {
				const { dir, err } = await resolveDir(api.conversationId, context);
				const result = executeMemory(args as Record<string, unknown>, dir, err, store, null);
				return {
					output: [{ type: "text" as const, text: result.llm_output }],
					...(result.is_error === true ? { isError: true } : {}),
				};
			},
		});

		const tagsSection: PromptSection = {
			key: "memory_tags",
			tag: false,
			render: async (input, context) => {
				const stateDir = makiStateDir();
				if (stateDir === null) return undefined;
				const location = await harness.value?.location(conversationKey(input.conversationId), context);
				if (location === undefined) return undefined;
				const device = await thisDevice(context);
				if (device === null || location.machine !== device) return undefined;
				const scope = resolveMemoryForLocation(location, device, stateDir, store.fs);
				if (scope.dir === null) return undefined;
				const dir = scope.dir;
				const line = store.formatTagLine(dir, MAX_TAGS);
				if (line === null) return undefined;
				return `Memory tags (memory \`read\` by \`tags\`): ${line}`;
			},
		};

		const usageSection: PromptSection = {
			key: "memory_usage",
			tag: false,
			render: () => MEMORY_USAGE_HINT,
		};

		part.contribute(HarnessPlugins, [
			defineExtension({
				name: makiMemoryPlugin.id("memory"),
				tools: [memoryTool],
				sections: [tagsSection, usageSection],
			}),
		]);
	});
});
