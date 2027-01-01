// The waiting notice end to end on the plugin's own server facet in a real page: a change that waits puts one notice
// in the Inbox of the person who may approve there (the page's Editor at Pi); approving the last waiting change on the
// change log closes the notice, and nothing is left in the Inbox. The plugin loads whole (`// roam-test: plugins
// plugin`), with the in-memory backend behind its test switch
// (`test/component/notice-page-server.ts`), so no Hermes is needed.
//
// roam-test: plugins plugin
// roam-test: server test/component/notice-page-server.ts

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import type { RequestFormProps } from "@earendil-works/pi-roam/v1/web";
import { Settings as SettingsFace } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import type { WaitingInput } from "../../plugin/notice.ts";
import { WaitingNoticeForm } from "../../plugin/web/notice.tsx";
import webFacet from "../../plugin/web.tsx";
import * as helper from "./notice-helpers.node.ts";

const BY = { kind: "plugin", plugin: ids.plugin("hermes-bridge.notice-page") } as const;
const NOTICE = "hermes-bridge.waiting";

/** Polls \`probe\` until it answers true, or fails after 15 s. */
async function untilTrue(probe: () => Promise<boolean>, what: string): Promise<void> {
	const started = Date.now();
	for (;;) {
		if (await probe()) return;
		if (Date.now() - started > 15_000) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

/** The first element matching \`selector\`, once it is drawn; rejects with the page's text after \`ms\`. */
async function find(selector: string, ms = 10_000): Promise<HTMLElement> {
	const started = Date.now();
	for (;;) {
		const element = document.querySelector<HTMLElement>(selector);
		if (element !== null) return element;
		if (Date.now() - started > ms) {
			throw new Error(`${selector} is not drawn; page: ${(document.body.textContent ?? "").slice(0, 800)}`);
		}
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

/** The props a request form gets, as the Inbox hands them to the notice's card. */
function noticeProps(
	page: ComponentPage,
	thing: string,
	request: string,
	answer: (value: Record<string, never>) => Promise<void>,
): RequestFormProps<WaitingInput, Record<string, never>> {
	return {
		request: request as never,
		workspace: page.pi,
		place: "Global",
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
		answer,
		decline: async () => {},
	};
}

describe("the waiting notice on the plugin's server", () => {
	it("shows in the approver's Inbox and closes when the last waiting change is approved", async () => {
		const page: ComponentPage = await componentPage({
			as: "editor",
			facets: [{ name: "hermes-bridge-web", facet: webFacet }],
		});
		await page.things.setRole({
			workspace: page.pi,
			party: { kind: "person", person: page.person },
			role: "editor",
			source: BY,
			by: BY,
		});
		const thing = await helper.seededThing();
		// The seeded settings thing in Pi starts off: turn it on as the server, as a Pi admin would with the machine right.
		await helper.configure(page.pi, thing, { backend: "hermes", profile: "alpha" });
		page.render(<SettingsFace key={1} target={{ kind: "thing", workspace: page.pi, thing: thing as never }} />);
		await page.loaded();

		// A change that waits: the server raises the place's notice by itself.
		const change = await helper.waitingChange(page.pi, "p1", "a fact that waits");
		await untilTrue(async () => {
			const rows = await helper.noticesOf(page.person, page.name);
			return rows.some((row) => row.type === NOTICE);
		}, "the notice in the Inbox");
		const open = (await helper.noticesOf(page.person, page.name)).filter((row) => row.type === NOTICE);
		assert.equal(open.length, 1);
		const notice = open[0]!.request;
		assert.equal(await helper.outcomeOf(notice), "open");

		// The change log shows the waiting change; approving it leaves nothing waiting, and the page closes the notice.
		await page.loaded();
		const approve = await find(`[data-web-approve="${change}"]`);
		await page.user.click(approve);
		await waitFor(() =>
			assert.equal(
				document.querySelector(`[data-web-change="${change}"]`)?.getAttribute("data-web-status"),
				"saved",
			),
		);
		await untilTrue(async () => (await helper.outcomeOf(notice)) === "resolved", "the notice to close");
		await untilTrue(
			async () => (await helper.noticesOf(page.person, page.name)).every((row) => row.type !== NOTICE),
			"the notice to leave the Inbox",
		);
	});

	it("counts the waiting changes on its card and answers itself when the server finds it stale", async () => {
		const page: ComponentPage = await componentPage({
			as: "editor",
			facets: [{ name: "hermes-bridge-web", facet: webFacet }],
		});
		await page.things.setRole({
			workspace: page.pi,
			party: { kind: "person", person: page.person },
			role: "editor",
			source: BY,
			by: BY,
		});
		const thing = await helper.seededThing();
		await helper.configure(page.pi, thing, { backend: "hermes", profile: "alpha" });
		await helper.waitingChange(page.pi, "p3", "a fact the card counts");
		let notice = "";
		await untilTrue(async () => {
			const rows = await helper.noticesOf(page.person, page.name);
			notice = rows.find((row) => row.type === NOTICE)?.request ?? "";
			return notice !== "";
		}, "the notice in the Inbox");
		const answers: unknown[] = [];
		page.render(
			<WaitingNoticeForm
				{...noticeProps(page, thing, notice, async (value) => {
					answers.push(value);
					await helper.answerAs(page.person, page.name, notice);
				})}
			/>,
		);
		await page.loaded();
		assert.equal((await find("[data-web-notice-count]")).getAttribute("data-web-notice-count"), "1");
		assert.match((await find("[data-web-notice]")).textContent ?? "", /1 change waits for your approval./);
		assert.deepEqual(answers, []);

		// The bridge is turned off: the server names the notice stale, and the card answers it with the empty answer.
		await helper.configure(page.pi, thing, { backend: "off" });
		await untilTrue(async () => answers.length === 1, "the card to close the notice");
		assert.deepEqual(answers, [{}]);
		await find("[data-web-notice-stale]");
		assert.equal(await helper.outcomeOf(notice), "resolved");
	});

	it("shows a waiting change's notice only to the people who may approve there", async () => {
		const page: ComponentPage = await componentPage({
			as: "viewer",
			facets: [{ name: "hermes-bridge-web", facet: webFacet }],
		});
		const thing = await helper.seededThing();
		await helper.configure(page.pi, thing, { backend: "hermes", profile: "alpha" });
		// A viewer of Pi may read there but approves nothing: no notice.
		await helper.waitingChange(page.pi, "p2", "another fact that waits");
		await new Promise((resolve) => setTimeout(resolve, 500));
		assert.deepEqual(await helper.noticesOf(page.person, page.name), []);
	});
});
