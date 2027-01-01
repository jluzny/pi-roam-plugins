// The review note's look in the whole app page: the note in each outcome, on a desktop and on
// a phone, in the light and in the dark, with a screenshot of each case under `PI_ROAM_SHOTS` for the developer to look
// at. The note is drawn by the plugin's own `entryRenderer` (plugin/web/review-note.tsx), which the plugin's web facet
// registers, on a test probe page (test/note-probe) that fills the page's root for the case — the chrome and home are
// left out — as a transcript's row would hold it. A full-page test (`openPage`), because a component test's page has no
// browser to take a screenshot with. The settings kind is served by the stand-in (test/web-standin), so the note's link
// has a settings thing to point at; the real server facet is not loaded (the page facet is a copy of plugin/ without
// it, test/web-facet.ts).
//
// Run with `./test.sh test/note-browser.ts`.

import assert from "node:assert/strict";
import { join } from "node:path";
import { it } from "node:test";
import { BROWSER_SKIP, DESKTOP, type PageWorld, PHONE, pageWorld, SHOTS } from "@earendil-works/pi-roam/v1/testing";
import { STANDIN, webFacetFolder } from "./web-facet.ts";

/** The probe plugin's folder: the page's root, drawing the note. */
const PROBE = new URL("./note-probe/", import.meta.url).pathname;

/** A page expression: the page painted its next frame (so the screenshot after a change shows it). */
const PAINTED = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))";

for (const [name, viewport, colorScheme] of [
	["desktop-light", DESKTOP, "light"],
	["desktop-dark", DESKTOP, "dark"],
	["phone-light", PHONE, "light"],
	["phone-dark", PHONE, "dark"],
] as const)
	it(`the note in each outcome (${name})`, { skip: BROWSER_SKIP }, async () => {
		const facet = await webFacetFolder();
		let world: PageWorld | undefined;
		try {
			world = await pageWorld({ plugins: [facet.dir, STANDIN, PROBE], viewport, colorScheme });
			await world.probe("note");
			// The three outcomes of the probe page are drawn, each by the plugin's renderer, with the settings link.
			for (const outcome of ["done", "nothing", "failed"]) {
				await world.shows(`[data-note][data-note-outcome="${outcome}"]`);
			}
			await world.page.browser.wait(
				`document.querySelectorAll("[data-note]").length === 3 && document.querySelector("[data-note-settings]") !== null`,
			);
			await world.page.browser.evaluate(PAINTED);
			await world.page.browser.screenshot(join(SHOTS, `note-${name}.png`));
			// Drawn inside the page's width, on a phone too.
			const width = await world.page.browser.evaluate<number>(
				`Math.max(...[...document.querySelectorAll("[data-note]")].map((note) => note.getBoundingClientRect().right))`,
			);
			const inner = await world.page.browser.evaluate<number>("window.innerWidth");
			assert.ok(width <= inner + 1, `the notes fit the page: ${width} of ${inner}`);
			assert.deepEqual(world.page.server.errors, []);
			assert.deepEqual(world.page.browser.errors, []);
		} finally {
			await world?.close();
			await facet.remove();
		}
	});
