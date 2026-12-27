// What the web tools plugin's own facets share: the web object on the server that the agents' tools call (`WebTools`),
// the owner-only key settings object (`WebKeyAdmin`), and the shapes of their arguments and answers. Not in a
// contract: only the plugin's own facets hold them.

import {
	arr,
	bool,
	int,
	method,
	num,
	obj,
	oneOf,
	opt,
	Server,
	SessionId,
	type Static,
	str,
} from "@earendil-works/pi-roam/v1";
import { webToolsPlugin } from "./plugin.ts";

/** The providers a call may name: `auto` picks Tavily (Exa for semantic or code intent), with Exa as fallback. */
export const PROVIDERS = ["auto", "tavily", "exa"] as const;

/** A provider choice (see `PROVIDERS`). */
export const ProviderChoice = oneOf(...PROVIDERS);

/** A provider choice (see `PROVIDERS`). */
export type ProviderChoice = (typeof PROVIDERS)[number];

/** A provider that answers a call. */
export const ProviderName = oneOf("tavily", "exa");

/** A provider that answers a call. */
export type ProviderName = Static<typeof ProviderName>;

/** The providers that answer a call, in Settings' order. */
export const PROVIDER_NAMES = ["tavily", "exa"] as const;

/** The search speed/depth profiles. */
export const PROFILES = ["fast", "balanced", "thorough"] as const;

/** A search speed/depth profile. */
export const Profile = oneOf(...PROFILES);

/** A search speed/depth profile. */
export type Profile = (typeof PROFILES)[number];

/** What a search is for: semantic and code route `auto` to Exa. */
export const INTENTS = ["general", "semantic", "code"] as const;

/** A search's intent. */
export const Intent = oneOf(...INTENTS);

/** A search's intent. */
export type Intent = (typeof INTENTS)[number];

/** The longest query, in characters. */
export const MAX_QUERY = 2_000;

/** The longest URL, in characters. */
export const MAX_URL = 4_096;

/** The most URLs one fetch takes. */
export const MAX_URLS = 10;

/** The most results one search returns. */
export const MAX_RESULTS = 20;

/** The most domains a search includes or excludes. */
export const MAX_DOMAINS = 20;

/** The most characters one fetched page keeps by default. */
export const DEFAULT_MAX_CHARACTERS = 12_000;

/** The most characters one fetched page keeps. */
export const MAX_CHARACTERS = 50_000;

/** The longest API key Settings accepts, in characters. */
export const MAX_KEY_CHARS = 4_096;

/** The shell variable each provider's key falls back to when none is saved in Pi's vault. */
export const KEY_VARIABLES = { tavily: "TAVILY_API_KEY", exa: "EXA_API_KEY" } as const;

/** One search result: a source candidate, its snippet for discovery only. */
export const SearchResult = obj({
	title: str(),
	url: str(),
	snippet: str(),
	provider: ProviderName,
	publishedAt: opt(str()),
	author: opt(str()),
	score: opt(num()),
});

/** One search result (see `SearchResult`). */
export type SearchResult = Static<typeof SearchResult>;

/** A search's answer. */
export const SearchAnswer = obj({
	provider: ProviderName,
	query: str(),
	results: arr(SearchResult),
	truncated: bool(),
});

/** A search's answer (see `SearchAnswer`). */
export type SearchAnswer = Static<typeof SearchAnswer>;

/** One fetched page's readable content. */
export const FetchDocument = obj({
	url: str(),
	title: str(),
	provider: ProviderName,
	content: str(),
	truncated: bool(),
	publishedAt: opt(str()),
	author: opt(str()),
});

/** One fetched page (see `FetchDocument`). */
export type FetchDocument = Static<typeof FetchDocument>;

/** A URL the provider could not fetch. */
export const FetchFailure = obj({ url: str(), error: str() });

/** A URL the provider could not fetch (see `FetchFailure`). */
export type FetchFailure = Static<typeof FetchFailure>;

/** A fetch's answer: the pages it got and the URLs it could not. */
export const FetchAnswer = obj({
	provider: ProviderName,
	documents: arr(FetchDocument),
	failures: arr(FetchFailure),
});

/** A fetch's answer (see `FetchAnswer`). */
export type FetchAnswer = Static<typeof FetchAnswer>;

/** Search arguments as the worker sends them to the server: every field filled. */
export const SearchArgs = obj({
	query: str({ min: 1, max: MAX_QUERY }),
	provider: ProviderChoice,
	intent: Intent,
	profile: Profile,
	maxResults: int({ min: 1, max: MAX_RESULTS }),
	includeDomains: arr(str({ min: 1, max: 253 }), { max: MAX_DOMAINS }),
	excludeDomains: arr(str({ min: 1, max: 253 }), { max: MAX_DOMAINS }),
	publishedAfter: opt(str({ min: 1, max: 64 })),
	publishedBefore: opt(str({ min: 1, max: 64 })),
});

/** Search arguments (see `SearchArgs`). */
export type SearchArgs = Static<typeof SearchArgs>;

/** Fetch arguments as the worker sends them to the server: every field filled. */
export const FetchArgs = obj({
	urls: arr(str({ min: 1, max: MAX_URL }), { min: 1, max: MAX_URLS }),
	provider: ProviderChoice,
	focus: opt(str({ min: 1, max: 1_000 })),
	maxCharacters: int({ min: 1_000, max: MAX_CHARACTERS }),
});

/** Fetch arguments (see `FetchArgs`). */
export type FetchArgs = Static<typeof FetchArgs>;

/** Where a provider's key comes from now: the vault (saved in Settings), the login shell's variable, or nowhere. */
export const KeySource = oneOf("vault", "shell", "none");

/** Where a provider's key comes from now (see `KeySource`). */
export type KeySource = Static<typeof KeySource>;

/** One provider's key as Settings shows it: never the key itself. */
export const KeyStatus = obj({ provider: ProviderName, variable: str(), source: KeySource });

/** One provider's key as Settings shows it (see `KeyStatus`). */
export type KeyStatus = Static<typeof KeyStatus>;

/** Both providers' keys as Settings shows them. */
export const KeysStatus = obj({ keys: arr(KeyStatus) });

/** Both providers' keys as Settings shows them (see `KeysStatus`). */
export type KeysStatus = Static<typeof KeysStatus>;

/**
 * The web object on the server: search and fetch for a session's agents, held by its worker only. The server reads
 * each provider's key from Pi's vault (saved in Settings) or the login shell's environment (`TAVILY_API_KEY`,
 * `EXA_API_KEY`), and never sends a key to the worker.
 */
export const WebTools = webToolsPlugin.remote("web", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	state: {},
	methods: {
		search: method(SearchArgs, SearchAnswer),
		fetch: method(FetchArgs, FetchAnswer),
	},
});

/**
 * The key settings object on the server, owners only (`admitOwner`): where each provider's key comes from now (the
 * vault, the login shell's variable or nowhere); saving a key, encrypted into Pi's vault and bound to the Web tools
 * thing at Pi; and clearing a saved one. It answers where each key comes from, never a key.
 */
export const WebKeyAdmin = webToolsPlugin.remote("keys-admin", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		status: method(obj({}), KeysStatus),
		save: method(obj({ provider: ProviderName, value: str({ min: 1, max: MAX_KEY_CHARS }) }), KeysStatus),
		clear: method(obj({ provider: ProviderName }), KeysStatus),
	},
});
