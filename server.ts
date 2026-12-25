// The web tools plugin on the server: the web tools kind's switches (`serveToolSwitches`), the keys object
// (`WebKeys`) that keeps the providers' API keys (saved encrypted in Pi's vault, else the login shell's variables),
// the web object the agents' tools call (`WebTools`), held by a session's worker only, and the owner-only key settings
// object (`WebKeyAdmin`). Keys stay on the server: never logged, sent to a worker or a page, or put in an answer.

import {
	allow,
	arr,
	type Ctx,
	constant,
	contribute,
	defineFacet,
	deny,
	invalid,
	map,
	method,
	obj,
	type PiRoamPrincipal,
	type Static,
	str,
	type ThingId,
	until,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { admitOwner, OneThing } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { ShellVariableFollowers } from "@earendil-works/pi-roam/v1/server/shell-env";
import { WEB_SWITCHES, WebToolsKind } from "./contract.ts";
import {
	KEY_VARIABLES,
	KeysStatus,
	MAX_KEY_CHARS,
	PROVIDER_NAMES,
	ProviderName,
	WebKeyAdmin,
	WebTools,
} from "./own.ts";
import { webToolsPlugin } from "./plugin.ts";
import { fetchPages, type Keys, search } from "./providers.ts";

/** The web tools' switches, a value per thing (`switchesValue`). */
const WebSwitches = webToolsPlugin.thingValue(WebToolsKind, "switches", switchesValue(WEB_SWITCHES));

/** The shell variables the providers' keys fall back to. */
const TAVILY_KEY = KEY_VARIABLES.tavily;
const EXA_KEY = KEY_VARIABLES.exa;
const KEY_VARIABLES_LIST = [TAVILY_KEY, EXA_KEY] as const;

/** How long a read waits for the shell environment to tell a key before treating it as unset. */
const KEY_WAIT_MS = 5_000;

/** The stored keys: each provider's Secrets token (`""`: none saved); the key values stay in Pi's vault. */
const StoredKeys = webToolsPlugin.document("keys", {
	schema: obj({ tavily: str(), exa: str() }),
	version: 1,
	persist: true,
	// One small value: a checkpoint each time keeps it a single row.
	checkpointWhen: () => true,
	initial: () => ({ tavily: "", exa: "" }),
});

/** What `WebKeys.read` answers: the values of the names present, the names missing and the names stopped. */
const KeyRead = obj({ values: map(str()), missing: arr(str()), stopped: arr(str()) });

/** A key read (see `KeyRead`). */
type KeyRead = Static<typeof KeyRead>;

/**
 * The providers' keys on the server, one object for the server: follows the login shell's variables through the shell
 * environment plugin, keeps the keys saved in Settings in Pi's vault, and answers `read` with each key's value now
 * (the vault's key first, else the shell's) and `status`, `save` and `clear` for Settings (owners only, through
 * `WebKeyAdmin`).
 */
export const WebKeys = webToolsPlugin.local("keys", {
	version: 1,
	params: {},
	members: {
		read: method(obj({ names: arr(str()) }), KeyRead),
		status: method(obj({}), KeysStatus),
		save: method(obj({ provider: ProviderName, value: str({ min: 1, max: MAX_KEY_CHARS }) }), KeysStatus),
		clear: method(obj({ provider: ProviderName }), KeysStatus),
	},
});

/** A followed variable's state: pending until the shell environment tells it. */
type VariableState =
	| { readonly kind: "pending" }
	| { readonly kind: "present"; readonly value: string }
	| { readonly kind: "missing" }
	| { readonly kind: "stopped" };

export default defineFacet((host) => {
	serveToolSwitches(host, WebToolsKind, WEB_SWITCHES, WebSwitches);
	host.serve(
		WebKeys,
		(_params, self) => {
			const names = self.writable<readonly string[]>(KEY_VARIABLES_LIST);
			const states = new Map<string, VariableState>();
			for (const name of KEY_VARIABLES_LIST) states.set(name, { kind: "pending" });
			const waiters = new Set<() => void>();
			const changedStates = () => {
				for (const wake of [...waiters]) wake();
			};
			self.contribute(ShellVariableFollowers, [
				{
					follower: webToolsPlugin.id("variables"),
					names,
					changed: async (name, value) => {
						states.set(
							name,
							value === undefined || value === "" ? { kind: "missing" } : { kind: "present", value },
						);
						changedStates();
					},
					notFollowed: async (variables) => {
						for (const name of variables) states.set(name, { kind: "stopped" });
						changedStates();
					},
				},
			]);
			const stored = self.document(StoredKeys);
			const secrets = self.get(Secrets, {});
			const toolsThing = self.get(OneThing, { kind: WebToolsKind.name });

			/** The login shell's values of `wanted` now, waiting a little while a name is still pending. */
			const shellRead = async (wanted: readonly string[], ctx: Ctx<PiRoamPrincipal>): Promise<KeyRead> => {
				const answer = (): KeyRead | undefined => {
					const found: KeyRead = { values: {}, missing: [], stopped: [] };
					let waiting = false;
					for (const name of wanted) {
						const state = states.get(name);
						if (state === undefined || state.kind === "pending") waiting = true;
						else if (state.kind === "present") found.values[name] = state.value;
						else if (state.kind === "missing") found.missing.push(name);
						else found.stopped.push(name);
					}
					return waiting ? undefined : found;
				};
				const now = answer();
				if (now !== undefined) return now;
				const signal = ctx.abortSignal;
				return new Promise<KeyRead>((resolve, reject) => {
					let timer: ReturnType<typeof setTimeout> | undefined;
					const done = () => {
						waiters.delete(wake);
						if (timer !== undefined) clearTimeout(timer);
						signal?.removeEventListener("abort", aborted);
					};
					const wake = () => {
						const found = answer();
						if (found === undefined) return;
						done();
						resolve(found);
					};
					const aborted = () => {
						done();
						reject(signal?.reason);
					};
					waiters.add(wake);
					timer = setTimeout(() => {
						done();
						resolve(answer() ?? { values: {}, missing: [...wanted], stopped: [] });
					}, KEY_WAIT_MS);
					signal?.addEventListener("abort", aborted, { once: true });
					if (signal?.aborted === true) aborted();
				});
			};

			/** The Web tools thing at Pi's id: `""` while it is not made, waiting for it. */
			const keyThing = async (ctx: Ctx<PiRoamPrincipal>): Promise<ThingId> =>
				await until(toolsThing.thing, (id) => id !== "", ctx);

			const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

			const statusNow = async (ctx: Ctx<PiRoamPrincipal>): Promise<KeysStatus> => {
				const shell = await shellRead(KEY_VARIABLES_LIST, ctx);
				const saved = stored.value;
				return {
					keys: PROVIDER_NAMES.map((provider) => {
						const variable = KEY_VARIABLES[provider];
						const source =
							saved[provider] !== "" ? "vault" : shell.values[variable] !== undefined ? "shell" : "none";
						return { provider, variable, source } as const;
					}),
				};
			};

			return {
				read: async ({ names: wanted }, ctx) => {
					const saved = stored.value;
					const values: Record<string, string> = {};
					const missing: string[] = [];
					const stopped: string[] = [];
					const fromShell: string[] = [];
					for (const name of wanted) {
						const provider = providerOfVariable(name);
						const token = provider === undefined ? "" : saved[provider];
						if (token !== "") {
							try {
								const thing = await keyThing(ctx);
								const value = await withSecret(secrets, { thing, token }, decode, ctx);
								if (value !== "") {
									values[name] = value;
									continue;
								}
							} catch (error) {
								throw new Error(
									`web-tools: the saved ${provider} key could not be read from Pi's vault (${errorText(error)}); save it again in Settings → This Pi → Web tools API keys.`,
								);
							}
						}
						fromShell.push(name);
					}
					if (fromShell.length > 0) {
						const shell = await shellRead(fromShell, ctx);
						Object.assign(values, shell.values);
						missing.push(...shell.missing);
						stopped.push(...shell.stopped);
					}
					return { values, missing, stopped };
				},
				status: async (_args, ctx) => statusNow(ctx),
				save: async ({ provider, value }, ctx) => {
					const key = value.trim();
					if (key === "" || /\s/.test(key))
						throw invalid("args", "web-tools: an API key is one line with no spaces.");
					const thing = await keyThing(ctx);
					const previous = stored.value[provider];
					const bytes = new TextEncoder().encode(key);
					let token: string;
					try {
						token = await secrets.put({ thing, value: bytes }, ctx);
					} finally {
						bytes.fill(0);
					}
					await stored.change((draft) => {
						draft[provider] = token;
					}, ctx);
					// The key before leaves the vault once the new one is kept: a failed put keeps it.
					if (previous !== "" && previous !== token) {
						await secrets.remove({ thing, token: previous }, ctx).catch(() => undefined);
					}
					return await statusNow(ctx);
				},
				clear: async ({ provider }, ctx) => {
					const previous = stored.value[provider];
					if (previous !== "") {
						await stored.change((draft) => {
							draft[provider] = "";
						}, ctx);
						const thing = await keyThing(ctx);
						await secrets.remove({ thing, token: previous }, ctx).catch(() => undefined);
					}
					return await statusNow(ctx);
				},
			};
		},
		{ untraced: true },
	);
	host.serve(
		WebKeyAdmin,
		(_params, _principal, _admitted, self) => {
			const keysObject = self.get(WebKeys, {});
			return {
				status: (_args, ctx) => keysObject.status({}, ctx),
				save: (args, ctx) => keysObject.save(args, ctx),
				clear: (args, ctx) => keysObject.clear(args, ctx),
			};
		},
		{ admit: admitOwner },
	);
	host.serve(
		WebTools,
		(_params, _principal, _admitted, self) => {
			const keysObject = self.get(WebKeys, {});
			const keys = async (ctx: Ctx<PiRoamPrincipal>): Promise<Keys> => {
				const { values } = await keysObject.read({ names: [...KEY_VARIABLES_LIST] }, ctx);
				return {
					...(values[TAVILY_KEY] === undefined ? {} : { tavily: values[TAVILY_KEY] }),
					...(values[EXA_KEY] === undefined ? {} : { exa: values[EXA_KEY] }),
				};
			};
			return {
				search: async (args, ctx) => search(args, await keys(ctx), fetch, ctx.abortSignal),
				fetch: async (args, ctx) => fetchPages(args, await keys(ctx), fetch, ctx.abortSignal),
			};
		},
		{ admit: workerOnly },
	);
	// Followed for the server's life, not only while a request reads the keys.
	contribute(host, webToolsPlugin.id("keys-held"), (self) => void self.get(WebKeys, {}));
});

/** Admits a session's worker with its session; anyone else is denied: the web tools are the agents'. */
function workerOnly(_params: object, principal: PiRoamPrincipal) {
	return constant(
		principal.kind === "worker" ? allow({ session: principal.session }) : deny("web-tools: a session's agents only"),
	);
}

/** The provider whose key variable is `name`, if any. */
function providerOfVariable(name: string): ProviderName | undefined {
	return name === TAVILY_KEY ? "tavily" : name === EXA_KEY ? "exa" : undefined;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
