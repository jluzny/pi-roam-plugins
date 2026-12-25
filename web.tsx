// The web tools plugin on the page: its tools kind's page (`switchesPage`: its switches in Settings), its owners'
// "This Pi → Web tools API keys" row (`PiSettings`), and its texts.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CheckRow, PiSettings, PublicIcon } from "@earendil-works/pi-roam/v1/web";
import { switchesPage } from "@earendil-works/pi-roam/v1/web/harness";
import { WEB_SWITCHES, WebToolsKind } from "./contract.ts";
import { WebKeysSettingRow } from "./keys-settings.tsx";
import { messages } from "./messages.ts";
import { webToolsPlugin } from "./plugin.ts";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	self.contribute(PiSettings, [
		{ slot: "this-pi", part: webToolsPlugin.id("keys"), order: 20, component: WebKeysSettingRow },
	]);
	switchesPage(self, WebToolsKind, {
		makeRow: CheckRow,
		title: messages.message("kindTitle"),
		icon: PublicIcon,
		switches: WEB_SWITCHES,
		note: messages.message("toolsNote"),
		hiddenLine: messages.message("toolsHidden"),
		labels: {
			search: { label: messages.message("toolSearch") },
			fetch: { label: messages.message("toolFetch") },
		},
	});
});
