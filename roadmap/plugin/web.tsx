// The project on the page: the kind's title and icon, its one view (the roadmap of the project it names, read-only), its
// texts.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { BuildIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { ProjectKind, ProjectView } from "./contract.ts";
import { messages } from "./messages.ts";
import { ProjectMake } from "./project-make.tsx";
import { PROJECT_READ, ProjectScreen } from "./project-view.tsx";

export default defineFacet((_host, self) => {
	thingPage(self, ProjectKind, {
		title: messages.message("kindTitle"),
		icon: BuildIcon,
		make: { component: ProjectMake },
		// Content: a project is read, never shaped by the place. Its one view reads the root and draws the roadmap.
		views: [
			{
				id: ProjectView,
				title: messages.message("view"),
				area: "main",
				component: ProjectScreen,
				read: PROJECT_READ,
			},
		],
	});
	self.contribute(Translations, messages.translations);
});
