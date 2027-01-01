// The provider tools a place allows (docs/design.md §2, §4): only names the provider offers and the place allows are
// listed, and any other name is refused before a backend call. `null` in the settings means the four default names
// `<provider>_remember`, `<provider>_recall`, `<provider>_update`, `<provider>_forget` (where they exist), with
// `<provider>` the prefix the provider's tools share.

import type { Json } from "../interface.ts";

export type ProviderTool = { name: string; description: string; parameters: Json };

/** The four suffixes of the default names. */
export const DEFAULT_TOOL_SUFFIXES = ["remember", "recall", "update", "forget"] as const;

/** The provider prefix shared by `tools` (`"memory_"` for `memory_remember`, `memory_recall`, ...). */
export function providerPrefix(tools: readonly { name: string }[]): string {
	if (tools.length === 0) return "";
	let common = tools[0]!.name;
	for (const tool of tools) {
		while (common !== "" && !tool.name.startsWith(common)) common = common.slice(0, -1);
	}
	return common.slice(0, common.lastIndexOf("_") + 1);
}

/**
 * The provider tools this place allows, in the provider's order: `null` allows the four defaults the provider has;
 * an array allows exactly the names it lists that the provider has.
 */
export function allowedProviderTools<T extends { name: string }>(
	tools: readonly T[],
	setting: readonly string[] | null,
): T[] {
	if (setting === null) {
		const prefix = providerPrefix(tools);
		const defaults = new Set(DEFAULT_TOOL_SUFFIXES.map((suffix) => `${prefix}${suffix}`));
		return tools.filter((tool) => defaults.has(tool.name));
	}
	const allowed = new Set(setting);
	return tools.filter((tool) => allowed.has(tool.name));
}

/** A provider tool that only reads: a name ending in `_recall` runs unlogged, in every mode. */
export function isRecallTool(name: string): boolean {
	return name.endsWith("_recall");
}
