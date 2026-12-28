// The texts people read in the Hermes memory thing's Settings and make form, and the kind's labels.

import { mnemosynePlugin } from "./plugin.ts";

export const messages = mnemosynePlugin.messages({
	en: {
		kindTitle: "Hermes memory",
		kindDescription:
			"The Hermes Mnemosyne profile this place's agents read facts from, and whether they may save facts there.",
		tickRead: "Read",
		tickEdit: "Edit",
		hiddenLine: "Disabled here: agents here and below get no Hermes memory.",
		makeNote:
			"Pick the Hermes profile whose Mnemosyne memory the agents of this place and below recall, and whether they may save facts there. A project can pick another profile or disable this one here.",
		settingsNote:
			"The Hermes profile this place's agents recall from, and whether they may save, correct and forget facts there. A nearer place may pick another profile or disable Hermes memory here. Only people change this.",
		profileLabel: "Hermes profile",
		profileNone: "No profile chosen — memory is off here",
		profileGone: "Not on this machine",
		profilesProblem: "Hermes profiles could not be listed",
		profilesWorking: "Reading Hermes profiles…",
		includeRawLabel: "Search raw conversation messages",
		includeRawLine: "Off by default: raw rows are what Hermes stored from chats, not facts.",
		savingLabel: "Allow saving",
		savingLine:
			"Off by default. Agents in this place can then save facts to this profile and correct or forget only the facts Pi Roam wrote.",
		missingProfile: "Choose a Hermes profile, or switch Hermes memory off with Disable here.",
		editFailed: "The change was not saved.",
	},
});
