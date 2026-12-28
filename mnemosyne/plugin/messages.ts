// The texts people read in the Hermes memory thing's Settings and make form, and the kind's labels.

import { mnemosynePlugin } from "./plugin.ts";

export const messages = mnemosynePlugin.messages({
	en: {
		kindTitle: "Hermes memory",
		kindDescription: "The Hermes Mnemosyne profile this place's agents read facts from.",
		tickRead: "Read",
		tickEdit: "Edit",
		hiddenLine: "Disabled here: agents here and below get no Hermes memory.",
		makeNote:
			"Pick the Hermes profile whose Mnemosyne memory the agents of this place and below recall. A project can pick another profile or disable this one here.",
		settingsNote:
			"The Hermes profile this place's agents recall from. A nearer place may pick another profile or disable Hermes memory here. Only people change this.",
		profileLabel: "Hermes profile",
		profileNone: "No profile chosen — memory is off here",
		profileGone: "Not on this machine",
		profilesProblem: "Hermes profiles could not be listed",
		profilesWorking: "Reading Hermes profiles…",
		includeRawLabel: "Search raw conversation messages",
		includeRawLine: "Off by default: raw rows are what Hermes stored from chats, not facts.",
		missingProfile: "Choose a Hermes profile, or switch Hermes memory off with Disable here.",
		editFailed: "The change was not saved.",
	},
});
