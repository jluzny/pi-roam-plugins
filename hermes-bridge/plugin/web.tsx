// The plugin's page facet: the settings kind's Settings face, its words and icon. The face of
// a settings thing is what a place's Settings shows for it; people with Edit change it there, everyone else reads it.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { MenuBookIcon, requestForm, thingPage } from "@earendil-works/pi-roam/v1/web";
import { entryRenderer } from "@earendil-works/pi-roam/v1/web/transcript";
import { ReviewNote, SettingsKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { WaitingNotice } from "./notice.ts";
import { commandsCompletion } from "./web/commands.tsx";
import { WaitingNoticeForm, WaitingNoticeLine } from "./web/notice.tsx";
import { ReviewNoteBody } from "./web/review-note.tsx";
import { SETTINGS_READ, SettingsPart } from "./web/settings.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, SettingsKind, {
		title: messages.message("settingsTitle"),
		icon: MenuBookIcon,
		views: [],
		configuration: true,
		settings: { component: SettingsPart, read: SETTINGS_READ },
		hiddenLine: messages.message("settingsHiddenLine"),
	});
	// The waiting notice in the Inbox: its card counts the place's waiting changes and leads to the change log.
	requestForm(self, WaitingNotice, WaitingNoticeForm, {
		title: messages.message("noticeTitle"),
		icon: MenuBookIcon,
		description: WaitingNoticeLine,
	});
	entryRenderer(self, ReviewNote, ReviewNoteBody);
	commandsCompletion(self);
	self.contribute(Translations, messages.translations);
});
