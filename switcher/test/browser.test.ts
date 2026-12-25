// The switcher in a real page over real sessions: held by Ctrl, back and forth, and into a subagent's tab.
import assert from "node:assert/strict";
import { join } from "node:path";
import { it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { BROWSER_SKIP, callAnswer, DESKTOP, openPage, owner, SHOTS } from "@earendil-works/pi-roam/v1/testing";
import { PLUGINS, seed } from "./seed.ts";

type Page = Awaited<ReturnType<typeof openPage>>["browser"];

const CTRL = 2;

async function press(b: Page, key: string, code: string, virtual: number, modifiers: number) {
	const event = { key, code, windowsVirtualKeyCode: virtual, modifiers };
	await b.call("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event });
	await b.call("Input.dispatchKeyEvent", { type: "keyUp", ...event });
}
const ctrl = (b: Page, type: "rawKeyDown" | "keyUp") =>
	b.call("Input.dispatchKeyEvent", {
		type,
		key: "Control",
		code: "ControlLeft",
		windowsVirtualKeyCode: 17,
		modifiers: type === "keyUp" ? 0 : CTRL,
	});
const tab = (b: Page) => press(b, "Tab", "Tab", 9, CTRL);

const ROWS = `[...document.querySelectorAll("[data-switcher-row]")]`;
const OPEN = `document.querySelector("[data-switcher]") !== null`;
const CLOSED = `document.querySelector("[data-switcher]") === null`;
const FOCUSED = `document.activeElement.closest("[data-composer-field]") !== null`;
const at = (path: string) => `location.pathname === ${JSON.stringify(path)}`;

it("goes to the previous one and back, and opens a subagent", { skip: BROWSER_SKIP }, async () => {
	const page = await openPage(
		{ plugins: PLUGINS, as: owner, viewport: DESKTOP, allowWarnings: "the test model" },
		context,
	);
	try {
		const b = page.browser;
		const ask = `return await tools.pi__things__workspace__ask({ question: "Deploy?" });`;
		const { paths } = await seed(page.server, page.as, context, [
			["webshop", "Asks to deploy", [callAnswer("codemode", { code: ask }), "Waiting."]],
		]);
		const login = paths.get("Fix login")!;
		const guide = paths.get("Write guide")!;
		await page.open(guide);
		await b.wait(`document.body.innerText.includes("Written.")`);
		await page.open(login);
		await b.wait(`document.body.innerText.includes("Found the cause.")`);

		await ctrl(b, "rawKeyDown");
		await tab(b);
		// The subagent's row is the last to arrive: its session's agent thing is read after the list.
		await b.wait(`${OPEN} && ${ROWS}.length === 6`);
		// Asking the person comes right after what was used, ahead of the working and the rest.
		await b.wait(`${ROWS}.some((row) => row.querySelector("[data-status=needs-you]") !== null)`);
		assert.deepEqual(
			await b.evaluate(`${ROWS}.slice(0, 2).map((row) => row.querySelector("[class*=label]").textContent)`),
			["Fix login", "Write guide"],
		);
		await b.screenshot(join(SHOTS, "switcher-open.png"));
		await ctrl(b, "keyUp");
		await b.wait(`${CLOSED} && ${at(guide)}`);

		await ctrl(b, "rawKeyDown");
		await tab(b);
		await b.wait(OPEN);
		await ctrl(b, "keyUp");
		await b.wait(`${CLOSED} && ${at(login)}`);

		await ctrl(b, "rawKeyDown");
		await tab(b);
		await b.wait(OPEN);
		await press(b, "Escape", "Escape", 27, CTRL);
		await ctrl(b, "keyUp");
		await b.wait(`${CLOSED} && ${at(login)}`);

		await ctrl(b, "rawKeyDown");
		await tab(b);
		await b.wait(OPEN);
		await b.click('[data-switcher-row*="/"]');
		await ctrl(b, "keyUp");
		await b.wait(`location.pathname.includes("~side/pi.subagents.pane/")`);
		// What is typed next goes to whom was picked: the subagent, then its own session again.
		await b.wait(`${FOCUSED} && document.activeElement.closest("[data-subagents-pane]") !== null`);
		await ctrl(b, "rawKeyDown");
		await tab(b);
		await b.wait(OPEN);
		await ctrl(b, "keyUp");
		await b.wait(`${CLOSED} && ${at(login)}`);
		await b.wait(`${FOCUSED} && document.activeElement.closest("[data-subagents-pane]") === null`);
	} finally {
		await page.close(context);
	}
});
