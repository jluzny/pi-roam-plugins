import { switcherPlugin } from "./plugin.ts";

export const messages = switcherPlugin.messages({
	en: {
		next: "Agent switcher",
		previous: "Agent switcher: previous row",
		hint: "Release Ctrl or press Enter to switch · Esc to cancel",
		title: "Switch session",
		empty: "No sessions",
		unnamed: "New session",
		needsYou: "Needs you",
		failed: "Failed",
		working: "Working",
		unread: "Unread",
		idle: "Idle",
	},
});
