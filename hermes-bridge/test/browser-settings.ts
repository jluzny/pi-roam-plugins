// The settings page in the whole app, loaded as a person loads it: on a throwaway test
// server, on a desktop and on a phone, in the light and in the dark theme. Each case goes through what a person does
// there: connect a profile, choose two skills, approve one change, reject one, undo one, disconnect; a screenshot of
// each stage is kept under `PI_ROAM_SHOTS` for the developer to look at.
//
// The page facet is loaded from a copy of plugin/ in a temporary folder without its server facet (`test/web-facet.ts`);
// the stand-in (test/web-standin) serves the settings kind.
//
// Run with `./test.sh test/browser-settings.ts`.

import assert from "node:assert/strict";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	BROWSER_SKIP,
	DESKTOP,
	type OpenedPage,
	openPage,
	owner,
	PHONE,
	SHOTS,
} from "@earendil-works/pi-roam/v1/testing";
import { STANDIN, webFacetFolder } from "./web-facet.ts";
import { filledSeed } from "./web-filled.ts";
import { seedStandin } from "./web-standin/seed.ts";

/** A page expression: the page painted its next frame (so a screenshot after a scroll shows it). */
const PAINTED = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))";

for (const [name, viewport, colorScheme] of [
	["desktop-light", DESKTOP, "light"],
	["desktop-dark", DESKTOP, "dark"],
	["phone-light", PHONE, "light"],
	["phone-dark", PHONE, "dark"],
] as const)
	it(
		`connect, choose two skills, approve, reject, undo and disconnect (${name})`,
		{ skip: BROWSER_SKIP },
		async () => {
			const facet = await webFacetFolder();
			let page: OpenedPage | undefined;
			try {
				page = await openPage({ plugins: [facet.dir, STANDIN], as: owner, viewport, colorScheme }, context);
				const { browser: b, server } = page;
				const { pi, thing } = await seedStandin(server, filledSeed());
				await page.open(`/w/${pi}/t/${thing}/settings`);
				const shot = (step: string) => join(SHOTS, `settings-${name}-${step}.png`);
				const scrollTo = async (selector: string) => {
					await b.evaluate(
						`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: "start" })`,
					);
					await b.evaluate(PAINTED);
				};

				// Not connected: the stored profile is offered, with Connect.
				await b.wait(
					`document.querySelector("[data-web-connection-line]")?.getAttribute("data-web-connection-line") === "off" && document.querySelector("[data-web-connect]") !== null`,
				);
				await scrollTo("[data-web-settings]");
				await b.screenshot(shot("1-not-connected"));

				// Connect turns the backend on for the stored profile; its skills appear.
				await b.click("[data-web-connect]");
				await b.wait(
					`document.querySelector("[data-web-connection-line]")?.getAttribute("data-web-connection-line") === "connected"`,
				);
				await b.wait(`document.querySelector('[data-web-skill="deploy"]') !== null`);

				// Two skills chosen: both go to the server's list.
				await b.click('[data-web-skill="deploy"]');
				await b.wait(
					`document.querySelector('[data-web-skill="deploy"]')?.getAttribute("aria-checked") === "true"`,
				);
				await b.click('[data-web-skill="review"]');
				await b.wait(
					`document.querySelector('[data-web-skill="review"]')?.getAttribute("aria-checked") === "true"`,
				);
				await scrollTo("[data-web-skills-search]");
				await b.screenshot(shot("2-skills"));

				// Approve one waiting change, reject the other, undo a saved one.
				await scrollTo("[data-web-approve]");
				await b.click('[data-web-approve="c-approve"]');
				await b.wait(
					`document.querySelector('[data-web-change="c-approve"]')?.getAttribute("data-web-status") === "saved"`,
				);
				await b.click('[data-web-reject="c-reject"]');
				await b.wait(
					`document.querySelector('[data-web-change="c-reject"]')?.getAttribute("data-web-status") === "rejected"`,
				);
				await b.click('[data-web-undo="c-undo"]');
				await b.wait(
					`document.querySelector('[data-web-change="c-undo"]')?.getAttribute("data-web-status") === "undone"`,
				);
				await b.wait(`document.querySelector('[data-web-origin="person"]') !== null`);
				await scrollTo("[data-web-changes]");
				await b.screenshot(shot("3-changes"));

				// Disconnect turns the backend off; the profile stays stored.
				await scrollTo("[data-web-disconnect]");
				await b.click("[data-web-disconnect]");
				await b.wait(
					`document.querySelector("[data-web-connection-line]")?.getAttribute("data-web-connection-line") === "off"`,
				);
				await scrollTo("[data-web-settings]");
				await b.screenshot(shot("4-disconnected"));

				assert.deepEqual(server.errors, []);
				assert.deepEqual(b.errors, []);
			} finally {
				await page?.close(context);
				await facet.remove();
			}
		},
	);
