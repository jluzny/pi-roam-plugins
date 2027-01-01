// The waiting notice's page part in a real page against the stand-in server (`test/web-standin`, as
// `test/component/web-settings.test.tsx`): the card counts the place's waiting changes live and links to the change log; it
// shows no memory or skill text and no skill name; nothing waits here (or the bridge is off): it says so and answers
// itself as the person, which approves nothing. The German texts are shown in German.
//
// roam-test: plugins test/web-standin node_modules/@earendil-works/pi-roam/src/api/v1/testing/faux-model-provider

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ThingId } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import type { RequestFormProps } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { SettingsKind } from "../../plugin/contract.ts";
import type { WaitingInput } from "../../plugin/notice.ts";
import { noticeThingOf, WaitingNoticeForm, waitingCountOf } from "../../plugin/web/notice.tsx";
import webFacet from "../../plugin/web.tsx";
import { changeOf } from "../web-filled.ts";
import * as control from "../web-standin/control.node.ts";

const BY = { kind: "plugin", plugin: ids.plugin("hermes-bridge.notice-page-test") } as const;

/** The seeded settings thing in Pi. */
async function seededThing(page: ComponentPage): Promise<ThingId> {
	for (let tries = 0; tries < 400; tries++) {
		const rows = await page.things.placesIn(page.pi);
		const found = rows.find((row) => row.kind === SettingsKind.name);
		if (found !== undefined) return found.thing;
		await new Promise((resolve) => setTimeout(resolve, 15));
	}
	throw new Error("the settings thing was not seeded in Pi");
}

/** Opens a page as an Editor of Pi and answers the seeded settings thing. */
async function open(language?: string): Promise<{ readonly page: ComponentPage; readonly thing: ThingId }> {
	const page = await componentPage({
		facets: [{ name: "hermes-bridge-web", facet: webFacet }],
		as: "editor",
		...(language === undefined ? {} : { language }),
	});
	await page.things.setRole({
		workspace: page.pi,
		party: { kind: "person", person: page.person },
		role: "editor",
		source: BY,
		by: BY,
	});
	return { page, thing: await seededThing(page) };
}

/** A waiting memory change of `id`. */
function waitingOf(id: string) {
	return changeOf({ id, part: "memory", status: "waiting", forward: { target: "memory", changes: [] } });
}

/** The props a request form gets, as the Inbox hands them to the notice's card. */
function noticeProps(
	page: ComponentPage,
	thing: ThingId,
	over: Partial<RequestFormProps<WaitingInput, Record<string, never>>> = {},
): RequestFormProps<WaitingInput, Record<string, never>> {
	return {
		request: "req-1" as never,
		workspace: page.pi,
		place: "Root",
		openSheet: () => {},
		input: { thing },
		why: "",
		asker: "Hermes",
		mine: undefined,
		progress: { answered: 0, declined: 0, of: 1 },
		compact: false,
		status: "open",
		canAnswer: true,
		pending: false,
		failed: false,
		refreshing: false,
		draft: undefined,
		setDraft: () => {},
		answer: async () => {},
		decline: async () => {},
		...over,
	};
}

/** The first element matching `selector`, once it is drawn. */
async function find(selector: string): Promise<HTMLElement> {
	return await waitFor(() => {
		const element = document.querySelector<HTMLElement>(selector);
		assert.ok(element !== null, `${selector} is drawn`);
		return element;
	});
}

describe("the waiting notice's card", () => {
	it("counts the place's waiting changes live and links to the change log", async () => {
		const { page, thing } = await open();
		await control.setSettings({ backend: "hermes", profile: "alpha" });
		await control.addChange(waitingOf("c-wait-1"));
		await control.addChange(waitingOf("c-wait-2"));
		await control.addChange(changeOf({ id: "c-saved", part: "memory", forward: { target: "memory", changes: [] } }));
		const answers: unknown[] = [];
		page.render(
			<WaitingNoticeForm {...noticeProps(page, thing, { answer: async (value) => void answers.push(value) })} />,
		);
		await page.loaded();
		// Two changes wait: the count says so, and the card closes nothing.
		assert.equal((await find("[data-web-notice-count]")).getAttribute("data-web-notice-count"), "2");
		assert.match((await find("[data-web-notice]")).textContent ?? "", /2 changes wait for your approval\./);
		assert.equal(answers.length, 0);
		// The link leads to the settings thing's Settings face, where the change log is.
		const href = (await find("[data-web-notice-open]")).getAttribute("href") ?? "";
		assert.ok(href.includes(String(thing)), `the link names the settings thing: ${href}`);
		assert.ok(href.endsWith("/settings"), `the link leads to the change log: ${href}`);

		// A third waiting change: the count follows the live change log.
		await control.addChange(waitingOf("c-wait-3"));
		await waitFor(() => {
			const count = document.querySelector("[data-web-notice-count]");
			assert.equal(count?.getAttribute("data-web-notice-count"), "3");
			return count;
		});
		assert.match((await find("[data-web-notice]")).textContent ?? "", /3 changes wait for your approval\./);
		// No memory or skill text and no skill name: the card holds only the count and the link.
		const shown = (await find("[data-web-notice]")).textContent ?? "";
		assert.ok(!shown.includes("alpha"), `the card names no profile or skill: ${shown}`);
	});

	it("closes nothing by itself: only the server's own word closes a notice", async () => {
		// This server serves no notice state (the real one does): the card has no closing decision of its own, also when
		// its own view says nothing waits or fails. With the bridge off, it shows the count it has and answers nothing.
		const { page, thing } = await open();
		await control.setSettings({ backend: "hermes", profile: "alpha" });
		await control.addChange(waitingOf("c-wait-1"));
		const answers: unknown[] = [];
		page.render(
			<WaitingNoticeForm {...noticeProps(page, thing, { answer: async (value) => void answers.push(value) })} />,
		);
		await find("[data-web-notice-count]");
		await control.setSettings({ backend: "off" });
		await page.loaded();
		await new Promise((resolve) => setTimeout(resolve, 300));
		assert.deepEqual(answers, []);
	});

	it("says it in German on a German page", async () => {
		const { page, thing } = await open("de");
		await control.setSettings({ backend: "hermes", profile: "alpha" });
		await control.addChange(waitingOf("c-wait-1"));
		page.render(<WaitingNoticeForm {...noticeProps(page, thing)} />);
		await page.loaded();
		const text = (await find("[data-web-notice]")).textContent ?? "";
		assert.match(text, /1 Änderung wartet auf deine Freigabe\./);
		assert.match(text, /Änderungsprotokoll öffnen/);
	});
});

describe("the waiting notice's small helpers", () => {
	it("reads the thing a notice names, and counts the waiting ones", () => {
		assert.equal(noticeThingOf({ thing: "hermes-bridge.settings:x" }), "hermes-bridge.settings:x");
		assert.equal(noticeThingOf({ thing: "" }), undefined);
		assert.equal(noticeThingOf({}), undefined);
		assert.equal(noticeThingOf(null), undefined);
		assert.equal(noticeThingOf("not an object"), undefined);
		assert.equal(waitingCountOf(undefined), undefined);
		assert.equal(waitingCountOf([]), 0);
		assert.equal(
			waitingCountOf([waitingOf("a"), waitingOf("b"), changeOf({ id: "c", part: "memory", forward: {} })]),
			2,
		);
	});
});
