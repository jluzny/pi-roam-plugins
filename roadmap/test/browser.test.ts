// Adding a project in the real page: the folder typed into the make form is the one the view reads.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import { BROWSER_SKIP, DESKTOP, openPage, owner, SHOTS } from "@earendil-works/pi-roam/v1/testing";

const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));
const button = (text: string) =>
	`[...document.querySelectorAll("button,[role=option],[role=menuitem]")].find((one) => one.textContent.trim().startsWith(${JSON.stringify(text)}))`;

it("reads the folder named when the project is added", { skip: BROWSER_SKIP }, async () => {
	const folder = await mkdtemp(join(tmpdir(), "pi-roadmap-"));
	await writeFile(join(folder, "PLAN.md"), "# Plan\n\n## Marker section\n\nHello.\n");
	const page = await openPage({ plugins: [ROOT], as: owner, viewport: DESKTOP }, context);
	try {
		const b = page.browser;
		const pi = await page.server.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		await page.open(`/w/${pi}`);
		await b.wait(button("New"));
		await b.evaluate(
			`window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, bubbles: true }))`,
		);
		await b.wait(`document.querySelector("[role=dialog] input") !== null`);
		await b.type("[role=dialog] input", "New thing");
		await b.wait(button("New thing"));
		await b.evaluate(`${button("New thing")}.click()`);
		await b.wait(button("Roadmap"));
		await b.screenshot(join(SHOTS, "roadmap-sheet.png"));
		await b.evaluate(`${button("Roadmap")}.click()`);
		await b.wait(`document.querySelector("[data-roadmap-folder]") !== null`);
		await b.type("[data-roadmap-folder]", folder);
		await b.screenshot(join(SHOTS, "roadmap-make.png"));
		await b.evaluate(`${button("Make")}.click()`);
		await b.wait(`document.body.innerText.includes("Marker section")`);
		assert.ok(true);
	} finally {
		await page.close(context);
		await rm(folder, { recursive: true, force: true });
	}
});
