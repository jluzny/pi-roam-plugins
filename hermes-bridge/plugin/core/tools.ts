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

// What a provider tool does is told by its whole name, `<provider>_recall` or `<provider>_remember` with a provider
// name without `_`. Anything else, `<provider>_shared_remember` too, is unclassified and waits (`decision.ts`).
const RECALL = /^[A-Za-z0-9-]+_recall$/;
const REMEMBER = /^[A-Za-z0-9-]+_remember$/;

/** A provider tool that only reads: it runs unlogged, in every mode. */
export const isRecallTool = (name: string): boolean => RECALL.test(name);

/** The provider tool that adds a memory: the only one that can save without a person. */
export const isRememberTool = (name: string): boolean => REMEMBER.test(name);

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

/** The arguments of a remember that only add to, or describe, the new entry. */
const ADDING = new Set([
	"importance",
	"source",
	"scope",
	"extract",
	"extract_entities",
	"metadata",
	"veracity",
	"tags",
]);

/**
 * Whether a remember with `args` only adds: its text, arguments the schema declares and that are known to add, no
 * expiry, and, where the provider has a scope, the whole profile (`global`). Mnemosyne answers an entry that has the
 * same text already and updates it with what was sent: an expiry would hide it, another scope would narrow it.
 */
export function onlyAdds(args: Json, parameters: Json): boolean {
	const sent = recordOf(args);
	const field = textArgument(parameters);
	const text = sent[field];
	if (typeof text !== "string" || text.trim() === "") return false;
	if (declares(parameters, "scope") && sent.scope !== "global") return false;
	return Object.entries(sent).every(([name, value]) => {
		if (name === field) return true;
		if (name === "valid_until") return value === "" || value === null;
		return ADDING.has(name) && declares(parameters, name);
	});
}

/** A review's remember with the scope of the whole profile, where the provider's schema has one that takes it. */
export function forWholeProfile(args: Json, parameters: Json): Json {
	const scope = recordOf(propertiesOf(parameters).scope);
	const takes = declares(parameters, "scope") && (!Array.isArray(scope.enum) || scope.enum.includes("global"));
	return takes ? ({ ...recordOf(args), scope: "global" } as Json) : args;
}

/** Whether an agent's remember leaves out the scope the provider's schema asks about. */
export function lacksScope(args: Json, parameters: Json): boolean {
	const scope = recordOf(args).scope;
	return declares(parameters, "scope") && (typeof scope !== "string" || scope === "");
}
