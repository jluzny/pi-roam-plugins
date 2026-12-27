// The plugin's texts people read: its tools kind's title in Settings, its switches' labels, and its API keys row and
// sheet in This Pi.

import { webToolsPlugin } from "./plugin.ts";

/** The web tools plugin's texts, by key. */
export const messages = webToolsPlugin.messages({
	en: {
		kindTitle: "Web tools",
		// Its tools kind's Settings (`switchesPage`): the note, what hiding it means, a row per switch.
		toolsNote: "Agents can search the public web and fetch pages through Tavily and Exa.",
		toolsHidden: "Disabled here: agents here and below get no web tools.",
		toolSearch: "Search the web",
		toolFetch: "Fetch pages",
		// This Pi → Web tools API keys: the row and its sheet.
		keys: "Web tools API keys",
		keysRowValue: (set: number) => (set === 0 ? "Not set" : `${set} of 2 set`),
		keysNote:
			"Tavily and Exa keys are encrypted in Pi's vault on the server and used only for web_search and web_fetch. A key saved here comes before a variable of your shell's environment (TAVILY_API_KEY, EXA_API_KEY).",
		keyTavily: "Tavily API key",
		keyExa: "Exa API key",
		keyFromVault: "Saved in Pi's vault",
		keyFromShell: (variable: string) => `Using $${variable} from your shell`,
		keyNotSet: "Not set",
		keyPlaceholderTavily: "tvly-…",
		keyPlaceholderExa: "exa-…",
		saveKey: "Save key",
		clearKey: "Clear saved key",
		loading: "Loading…",
	},
});
