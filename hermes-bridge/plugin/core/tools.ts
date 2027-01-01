// The provider tools a place allows (docs/design.md §2, §4): only names the provider offers and the place allows are
// listed, and any other name is refused before a backend call. `null` in the settings means, in Like Hermes, every tool
// the provider has, and otherwise the four default names `<provider>_remember`, `<provider>_recall`,
// `<provider>_update`, `<provider>_forget` (where they exist), with `<provider>` the prefix the provider's tools share.

import type { Mode } from "../contract.ts";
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
 * The provider tools this place allows, in the provider's order: an array allows exactly the names it lists that the
 * provider has; `null` allows all of them in Like Hermes, else the four defaults the provider has.
 */
export function allowedProviderTools<T extends { name: string }>(
	tools: readonly T[],
	setting: readonly string[] | null,
	mode: Mode,
): T[] {
	if (setting === null && mode === "like-hermes") return [...tools];
	if (setting === null) {
		const prefix = providerPrefix(tools);
		const defaults = new Set(DEFAULT_TOOL_SUFFIXES.map((suffix) => `${prefix}${suffix}`));
		return tools.filter((tool) => defaults.has(tool.name));
	}
	const allowed = new Set(setting);
	return tools.filter((tool) => allowed.has(tool.name));
}

// What a provider tool does is told by its whole name, `<provider>_recall` or `<provider>_remember` with a provider
// name without `_`. `<provider>_shared_remember` and the like are neither.
const RECALL = /^[A-Za-z0-9-]+_recall$/;
const REMEMBER = /^[A-Za-z0-9-]+_remember$/;
const READ = /_(get|query|read|stats|status|list)$|_recall(_[a-z]+)?$/;

/** A provider tool that only recalls: it runs unlogged, in every mode. */
export const isRecallTool = (name: string): boolean => RECALL.test(name);

/** The provider tool that adds a memory. */
export const isRememberTool = (name: string): boolean => REMEMBER.test(name);

/**
 * A tool whose name says it reads. In Like Hermes, where every call runs anyway, it says only that no row is kept, so
 * reads don't push Undo history out of the change log. It never decides whether a call runs.
 */
export const isReadTool = (name: string): boolean => READ.test(name);

/** The same provider's tool `<provider>_<verb>` beside its remember tool. */
export const besideRemember = (remember: string, verb: "forget" | "get"): string => remember.replace(/remember$/, verb);

const recordOf = (value: unknown): Record<string, unknown> =>
	value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const propertiesOf = (parameters: Json): Record<string, unknown> => recordOf(recordOf(parameters).properties);

/** Whether the tool's parameter schema has a field `name`. */
export const declares = (parameters: Json, name: string): boolean => Object.hasOwn(propertiesOf(parameters), name);

/** The argument a remember tool's parameter schema takes the text in. */
export function textArgument(parameters: Json): string {
	const schema = recordOf(parameters);
	const properties = propertiesOf(parameters);
	const keys = Object.keys(properties);
	const required = Array.isArray(schema.required)
		? schema.required.filter((key): key is string => typeof key === "string" && key in properties)
		: [];
	const order = [
		...new Set([
			...required,
			...("content" in properties ? ["content"] : []),
			...("text" in properties ? ["text"] : []),
			...keys,
		]),
	];
	const plain = (key: string): boolean => {
		const property = recordOf(properties[key]);
		return (property.type === undefined || property.type === "string") && property.enum === undefined;
	};
	return order.find(plain) ?? order.find((key) => recordOf(properties[key]).type === "string") ?? order[0] ?? "text";
}

/** A review's remember with the scope of the whole profile, where the provider's schema has one that takes it. */
export function forWholeProfile(args: Json, parameters: Json): Json {
	const scope = recordOf(propertiesOf(parameters).scope);
	const takes = declares(parameters, "scope") && (!Array.isArray(scope.enum) || scope.enum.includes("global"));
	return takes ? ({ ...recordOf(args), scope: "global" } as Json) : args;
}
