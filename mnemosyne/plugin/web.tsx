// The plugin's page facet: the Hermes memory kind's Settings and make form (a configuration kind: people pick the
// profile there, or Disable here in a place's settings).

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { MemoryIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { HermesMemoryKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { HermesMemoryMake, HermesMemorySettings, SETTINGS_READ } from "./settings.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, HermesMemoryKind, {
		title: messages.message("kindTitle"),
		icon: MemoryIcon,
		views: [],
		configuration: true,
		make: { component: HermesMemoryMake },
		settings: { component: HermesMemorySettings, read: SETTINGS_READ },
		hiddenLine: messages.message("hiddenLine"),
	});
	self.contribute(Translations, messages.translations);
});
