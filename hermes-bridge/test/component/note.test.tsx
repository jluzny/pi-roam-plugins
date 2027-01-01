// The page parts for reviews and commands in a real page on a real server: the review note's renderer
// (the entry kind `ReviewNote`) and the composer's `/learn` and `/refine` completions. What it proves: the note in each
// outcome (done, nothing, failed) shows the summary, one line per change (skill name, changed scripts, saved or
// waiting), the model and the tokens, and a link to the settings, at a desktop's and a phone's width, in the light and
// in the dark; a viewer sees the note without any action; the composer lists `/learn` and `/refine` beside a person's
// own prompt template, and a template named `learn` is still listed and picked as a template.
//
// The page facet is the plugin's own (`plugin/web.tsx`, which loads `web/review-note.tsx` and `web/commands.tsx`);
// `test/web-standin` serves the settings kind in place of the real server facet, so a settings thing is seeded in
// Pi and the note's link has a thing to point at.
//
// roam-test: plugins test/web-standin node_modules/@earendil-works/pi-roam/src/api/v1/testing/faux-model-provider

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionId, ThingId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { DESKTOP, ids, PHONE, type Viewport } from "@earendil-works/pi-roam/v1/testing";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { Composer } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import { ReviewNote, type ReviewNoteData, SettingsKind } from "../../plugin/contract.ts";
import { ReviewNoteBody } from "../../plugin/web/review-note.tsx";
import webFacet from "../../plugin/web.tsx";
import * as helper from "./note-helpers.node.ts";

const BY = { kind: "plugin", plugin: ids.plugin("hermes-bridge.note-test") } as const;

/** The seeded settings thing in Pi, once the things layer has made it. */
async function seededThing(page: ComponentPage): Promise<ThingId> {
	for (let tries = 0; tries < 400; tries++) {
		const rows = await page.things.placesIn(page.pi);
		const found = rows.find((row) => row.kind === SettingsKind.name);
		if (found !== undefined) return found.thing;
		await new Promise((resolve) => setTimeout(resolve, 15));
	}
	throw new Error("the settings thing was not seeded in Pi");
}

/** The note's data for an outcome: `done` has a waiting skill change with a script and a saved memory change. */
function noteOf(over: Partial<ReviewNoteData> = {}): ReviewNoteData {
	return {
		trigger: "automatic",
		outcome: "done",
		summary: "Saved the deploy lesson.",
		changes: [
			{ id: "c-1", part: "skills", name: "deploy-notes", scripts: ["scripts/run.sh"], status: "waiting" },
			{ id: "c-2", part: "memory", name: null, scripts: [], status: "saved" },
		],
		model: "faux/faux-1",
		tokens: 1234,
		...over,
	};
}

/** Draws the note for `data` as the transcript's entry renderer is given it. */
function draw(page: ComponentPage, data: ReviewNoteData): void {
	page.render(
		<ReviewNoteBody
			committed={undefined}
			conversation={"1" as ConversationKey}
			entry={{ kind: ReviewNote.kind, data }}
			session={page.team as unknown as SessionId}
		/>,
	);
}

/** The note's element, once it is drawn with outcome `outcome` and trigger `trigger`. */
async function note(outcome: ReviewNoteData["outcome"], trigger: ReviewNoteData["trigger"]): Promise<HTMLElement> {
	return await waitFor(() => {
		const element = document.querySelector<HTMLElement>(
			`[data-note][data-note-outcome="${outcome}"][data-note-trigger="${trigger}"]`,
		);
		assert.ok(element !== null, `the note with ${outcome}/${trigger} is drawn`);
		return element;
	});
}

/** The first element matching `selector` inside `root`, once it is there. */
async function inside(root: ParentNode, selector: string): Promise<HTMLElement> {
	return await waitFor(() => {
		const element = root.querySelector<HTMLElement>(selector);
		assert.ok(element !== null, `${selector} is drawn`);
		return element;
	});
}

/** A page with the plugin's page facet and the stand-in server, with a seeded settings thing visible to `as`. */
async function open(options: {
	readonly as?: "owner" | "editor" | "viewer";
	readonly viewport?: Viewport;
	readonly colorScheme?: "light" | "dark";
	readonly language?: string;
}): Promise<{ readonly page: ComponentPage; readonly settings: ThingId }> {
	const page = await componentPage({
		facets: [{ name: "hermes-bridge-web", facet: webFacet }],
		as: options.as ?? "editor",
		...(options.viewport === undefined ? {} : { viewport: options.viewport }),
		...(options.colorScheme === undefined ? {} : { colorScheme: options.colorScheme }),
		...(options.language === undefined ? {} : { language: options.language }),
	});
	if (options.as !== "owner") {
		await page.things.setRole({
			workspace: page.pi,
			party: { kind: "person", person: page.person },
			role: options.as === "viewer" ? "viewer" : "editor",
			source: BY,
			by: BY,
		});
	}
	return { page, settings: await seededThing(page) };
}

describe("the review note in the transcript", () => {
	for (const [name, viewport, colorScheme] of [
		["desktop, light", DESKTOP, "light"],
		["desktop, dark", DESKTOP, "dark"],
		["phone, light", PHONE, "light"],
		["phone, dark", PHONE, "dark"],
	] as const) {
		it(`each outcome: summary, a line per change, model, tokens and the settings link (${name})`, async () => {
			const { page, settings } = await open({ viewport, colorScheme });
			// Done: the summary, both changes (the skill's name, its script, saved or waiting), the model and the tokens.
			draw(page, noteOf());
			const shown = await note("done", "automatic");
			await inside(shown, "[data-note-summary]");
			assert.equal(shown.querySelector("[data-note-summary]")?.textContent, "Saved the deploy lesson.");
			const lines = [...shown.querySelectorAll("[data-note-change]")].map((element) => ({
				status: element.getAttribute("data-note-status"),
				text: element.textContent ?? "",
			}));
			assert.deepEqual(
				lines.map((line) => line.status),
				["waiting", "saved"],
			);
			assert.match(lines[0]!.text, /deploy-notes · Waiting/);
			assert.match(lines[0]!.text, /Changes a script: scripts\/run\.sh/);
			assert.match(lines[1]!.text, /Memory · Saved/);
			assert.equal(shown.querySelector("[data-note-model]")?.getAttribute("data-note-model"), "faux/faux-1");
			assert.equal(shown.querySelector("[data-note-tokens]")?.getAttribute("data-note-tokens"), "1234");
			assert.match(shown.querySelector("[data-note-model]")?.textContent ?? "", /Model: faux\/faux-1 · 1234 tokens/);
			// The link to the settings: the thing in effect at the session's place (the seeded one in Pi), its Settings face.
			const link = await inside(shown, "[data-note-settings]");
			const href = link.getAttribute("href") ?? "";
			assert.ok(href.startsWith(`/at/w/${page.pi}/`), `the link leads to the settings thing: ${href}`);
			assert.ok(href.endsWith(`/t/${settings}/settings`), `the link asks for the Settings face: ${href}`);
			assert.match(link.textContent ?? "", /Text, approval and Undo in Settings/);
			assert.equal(shown.querySelectorAll("button").length, 0, "the note has no controls of its own");

			// Nothing: the outcome says so; no change lines; still the model, tokens and the link.
			draw(page, noteOf({ outcome: "nothing", summary: "Nothing to save.", changes: [], trigger: "refine" }));
			const nothing = await note("nothing", "refine");
			assert.equal(nothing.querySelectorAll("[data-note-change]").length, 0);
			assert.match(nothing.textContent ?? "", /Nothing to save/);
			assert.equal(nothing.querySelector("[data-note-summary]")?.textContent, "Nothing to save.");
			assert.ok(nothing.querySelector("[data-note-settings]") !== null);

			// Failed: the outcome and the failure's words (the summary carries them).
			draw(page, noteOf({ outcome: "failed", summary: "Review model error: no answer", changes: [] }));
			const failed = await note("failed", "automatic");
			assert.match(failed.textContent ?? "", /Failed/);
			assert.match(failed.textContent ?? "", /Review model error: no answer/);

			// Drawn inside the page's width, on a phone too.
			draw(page, noteOf());
			const last = await note("done", "automatic");
			const box = last.getBoundingClientRect();
			assert.ok(box.width > 0 && box.width <= window.innerWidth + 1, `the note fits the page: ${box.width}`);
		});
	}

	it("a saved script change is named, with the way to its text and Undo", async () => {
		const { page, settings } = await open({});
		const change = { id: "c-3", part: "skills", name: "deploy-notes", status: "saved" } as const;
		draw(page, noteOf({ changes: [{ ...change, scripts: ["scripts/run.sh", "scripts/check.py"] }] }));
		const shown = await note("done", "automatic");
		const line = await inside(shown, "[data-note-change]");
		assert.match(line.textContent ?? "", /deploy-notes · Saved/);
		assert.match(line.textContent ?? "", /scripts\/run\.sh, scripts\/check\.py/);
		const link = await inside(shown, "[data-note-settings]");
		assert.ok((link.getAttribute("href") ?? "").endsWith(`/t/${settings}/settings`));
		assert.match(link.textContent ?? "", /Text, approval and Undo in Settings/);
	});

	it("a viewer sees the note without any action", async () => {
		const { page } = await open({ as: "viewer" });
		draw(page, noteOf());
		const shown = await note("done", "automatic");
		assert.match(shown.textContent ?? "", /Saved the deploy lesson\./);
		assert.equal(shown.querySelectorAll("button").length, 0);
		assert.equal(shown.querySelectorAll("input, select, textarea").length, 0);
		assert.equal(page.screen.queryByRole("button", { name: /Approve|Reject|Undo/i }), null);
	});

	it("the German texts of the note are drawn", async () => {
		const { page } = await open({ language: "de", viewport: PHONE });
		draw(page, noteOf());
		const shown = await note("done", "automatic");
		await inside(shown, "[data-note-settings]");
		assert.match(shown.textContent ?? "", /Überprüfung/);
		assert.match(shown.textContent ?? "", /deploy-notes · Wartet/);
		assert.match(shown.textContent ?? "", /Modell: faux\/faux-1 · 1234 Tokens/);
		assert.match(shown.textContent ?? "", /Text, Zustimmung und Rückgängig in den Einstellungen/);
	});
});

/** The composer's part for our commands, in the `/` list. */
const COMMANDS_GROUP = "hermes-bridge.commands";
/** The prompt plugin's part for the templates, in the same list. */
const TEMPLATES_GROUP = "pi.prompt.templates";

describe("the composer's /list", () => {
	it("lists /learn and /refine beside a prompt template, and a template named learn is listed and picked too", async () => {
		const { page } = await open({ as: "owner", viewport: DESKTOP });
		await helper.writeTemplate("learn", "My own learn template", "Do these steps: $ARGUMENTS");
		page.render(
			<Composer draft="hermes-bridge-note-test" send={async () => undefined} where={{ workspace: page.team }} />,
		);
		await page.loaded();
		const field = await waitFor(() => {
			const element = document.querySelector<HTMLElement>("[data-message]");
			assert.ok(element !== null, "the composer's field is drawn");
			return element;
		});
		await page.user.type(field, "/");
		const popup = await waitFor(() => {
			const element = document.querySelector<HTMLElement>("[data-suggestions]");
			assert.ok(element !== null, "the / list is open");
			return element;
		});
		const commands = await inside(popup, `[data-suggestion-group="${COMMANDS_GROUP}"]`);
		assert.match(commands.textContent ?? "", /learn/);
		assert.match(commands.textContent ?? "", /refine/);
		assert.match(commands.textContent ?? "", /Learn a skill from sources and save it/);
		assert.match(commands.textContent ?? "", /Review this conversation now/);
		// The person's own template, named `learn`, is listed beside them, with its own description.
		const templates = await inside(popup, `[data-suggestion-group="${TEMPLATES_GROUP}"]`);
		assert.match(templates.textContent ?? "", /learn/);
		assert.match(templates.textContent ?? "", /My own learn template/);

		// Picking the template (not our command) inserts `/learn `, ready for the template's arguments.
		const rows = [...templates.querySelectorAll<HTMLElement>('[data-suggestion="learn"]')];
		assert.equal(rows.length, 1, "the template's row is listed");
		await page.user.click(rows[0]!);
		await waitFor(() => assert.match(field.textContent ?? "", /\/learn /));
	});
});
