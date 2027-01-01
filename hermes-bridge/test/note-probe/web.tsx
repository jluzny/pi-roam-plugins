// The probe page for the note's screenshots (`test/note-browser.ts`): a test plugin that fills the page's root (`PageRoot`;
// the chrome, home and onboarding are left out by `pageWorld`) and draws the plugin's own `ReviewNote` renderer — looked
// up in the real `EntryRenderers` registry, which the plugin's web facet fills — once per outcome, in the transcript's
// column width on the page's background and theme. Its data is invented, as in `test/component/note.test.tsx`.

import { defineFacet, type JsonValue, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { PageRoot } from "@earendil-works/pi-roam/v1/web/kit";
import { EntryRenderers } from "@earendil-works/pi-roam/v1/web/transcript";

/** The review note's entry kind (the plugin's `ReviewNote.kind`). */
const NOTE_KIND = "hermes-bridge.review";

/** The notes drawn, one per outcome: done (a waiting skill change with a script, a saved memory change), nothing, failed. */
const NOTES: readonly { readonly outcome: string; readonly data: JsonValue }[] = [
	{
		outcome: "done",
		data: {
			trigger: "automatic",
			outcome: "done",
			summary: "Saved the deploy lesson.",
			changes: [
				{ id: "c-1", part: "skills", name: "deploy-notes", scripts: ["scripts/run.sh"], status: "waiting" },
				{ id: "c-2", part: "memory", name: null, scripts: [], status: "saved" },
			],
			model: "faux/faux-1",
			tokens: 812,
		},
	},
	{
		outcome: "nothing",
		data: {
			trigger: "refine",
			outcome: "nothing",
			summary: "Nothing to save.",
			changes: [],
			model: "faux/faux-1",
			tokens: 96,
		},
	},
	{
		outcome: "failed",
		data: {
			trigger: "automatic",
			outcome: "failed",
			summary: "Review model error: the model did not answer.",
			changes: [],
			model: "faux/faux-1",
			tokens: 0,
		},
	},
];

export default defineFacet((_host, self) => {
	self.contribute(PageRoot, NotePage);
});

/** The page's root: the three notes, in the transcript's column width. */
function NotePage() {
	const renderers = useRegistry(EntryRenderers);
	const Render = renderers?.get(NOTE_KIND)?.value.component;
	const workspace = new URLSearchParams(window.location.search).get("w") ?? "";
	return (
		<main
			data-note-probe=""
			style={{
				boxSizing: "border-box",
				display: "flex",
				flexDirection: "column",
				gap: 24,
				margin: "0 auto",
				maxWidth: 832,
				padding: "24px 12px",
				width: "100%",
			}}
		>
			{NOTES.map(({ outcome, data }) => (
				<div data-transcript-entry={NOTE_KIND} key={outcome}>
					{Render === undefined ? null : (
						<Render
							committed={undefined}
							conversation={"1" as ConversationKey}
							entry={{ kind: NOTE_KIND, data }}
							session={workspace as SessionId}
						/>
					)}
				</div>
			))}
		</main>
	);
}
