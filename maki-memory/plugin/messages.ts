// The plugin's texts people read: the Memory app page's labels.

import { makiMemoryPlugin } from "./plugin.ts";

export const messages = makiMemoryPlugin.messages({
	en: {
		appTitle: "Memory",
		loading: "Loading…",
		notAvailable: "Not available",
		projects: "Memory folders",
		noProjects: "No memories yet.",
		noNotes: "No memories yet.",
		flat: "Flat",
		grouped: "Grouped",
		back: "Back",
		save: "Save",
		cancel: "Cancel",
		delete: "Delete",
		noteContent: "Note content",
		noTags: "no tags",
		count: "notes",
	},
});
