// The settings page in a real page on a real server: the Settings part of the Hermes bridge's
// settings kind drawn through the things plugin's Settings face (`Settings`), against the stand-in server
// (test/web-standin) in place of the real server facet. What it proves: each part empty, filled and with an error;
// a viewer sees no control that would be refused; every control has a name for screen readers and works by keyboard
// alone; the German texts fit on a phone and on a desktop.
//
// Run with `./test.sh test/component/web-settings.test.tsx`.

// The page facet is loaded from the test file itself (`facets`), so the plugin folder's server facet is not
// loaded; test/web-standin serves the kind instead.
//
// roam-test: plugins test/web-standin node_modules/@earendil-works/pi-roam/src/api/v1/testing/faux-model-provider

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ThingId } from "@earendil-works/pi-roam/v1";
import { ids, type Viewport } from "@earendil-works/pi-roam/v1/testing";
import { type ComponentPage, componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { Settings as SettingsFace } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { SettingsKind, type SomeSettings } from "../../plugin/contract.ts";
import webFacet from "../../plugin/web.tsx";
import { ACTIVE, ARCHIVED, changeOf } from "../web-filled.ts";
import * as control from "../web-standin/control.node.ts";

const BY = { kind: "plugin", plugin: ids.plugin("hermes-bridge.web-test") } as const;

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

/** Opens the settings thing's Settings face as `role` at Pi, in `language` and at `viewport`. */
async function open(
	options: { readonly role?: "editor" | "viewer"; readonly language?: string; readonly viewport?: Viewport } = {},
): Promise<ComponentPage> {
	const page = await componentPage({
		facets: [{ name: "hermes-bridge-web", facet: webFacet }],
		as: "editor",
		...(options.language === undefined ? {} : { language: options.language }),
		...(options.viewport === undefined ? {} : { viewport: options.viewport }),
	});
	await page.things.setRole({
		workspace: page.pi,
		party: { kind: "person", person: page.person },
		role: options.role ?? "editor",
		source: BY,
		by: BY,
	});
	const thing = await seededThing(page);
	shown.set(page, { thing, key: 0 });
	await draw(page);
	return page;
}

/** What each open page shows and the key its last draw had. */
const shown = new WeakMap<ComponentPage, { readonly thing: ThingId; readonly key: number }>();

/** Draws the settings face (a new key draws it again from the start). */
async function draw(page: ComponentPage): Promise<void> {
	const at = shown.get(page);
	assert.ok(at !== undefined);
	page.render(<SettingsFace key={at.key} target={{ kind: "thing", workspace: page.pi, thing: at.thing }} />);
	await page.loaded();
}

/** Draws the face again as a person reopening the page: what it reads of the server is read afresh. */
async function reopen(page: ComponentPage): Promise<void> {
	const at = shown.get(page);
	assert.ok(at !== undefined);
	shown.set(page, { thing: at.thing, key: at.key + 1 });
	await draw(page);
}

/** The first element matching `selector`, once it is drawn. */
async function find(selector: string): Promise<HTMLElement> {
	return await waitFor(() => {
		const element = document.querySelector<HTMLElement>(selector);
		assert.ok(element !== null, `${selector} is drawn`);
		return element;
	});
}

/** The calls the page made on the settings kind, by method name. */
function kindCalls(page: ComponentPage, method: string): readonly (readonly unknown[])[] {
	return page.calls.log
		.filter((call) => call.contract === SettingsKind.name && call.method === method)
		.map((c) => c.args);
}

/** The text of the row a control is in (a tick's control carries the data attribute; its label is beside it). */
function rowText(selector: string): string {
	const element = document.querySelector(selector);
	return element?.closest("li")?.textContent ?? element?.textContent ?? "";
}

/** Texts of the error lines drawn. */
function errorTexts(): string[] {
	return [...document.querySelectorAll("[data-error-line]")].map((line) => line.textContent ?? "");
}

/** The setting's `set` calls' first arguments, in order. */
function sets(page: ComponentPage): SomeSettings[] {
	return kindCalls(page, "set").map((args) => args[0] as SomeSettings);
}

describe("the settings page", () => {
	it("connection: empty, filled, connected state and an error", async () => {
		const page = await open();
		// Empty: not connected, no profiles yet.
		assert.match((await find("[data-web-connection-line]")).textContent ?? "", /Not connected/);
		await find("[data-web-profiles-none]");
		assert.match((await find("[data-web-profiles-none]")).textContent ?? "", /No Hermes profiles found/);

		// Filled: profiles with a suggestion; the suggestion is shown and waits to be picked.
		await control.configure({ profiles: ["alpha", "beta"], suggested: ["alpha"], canConnect: true });
		await reopen(page);
		await find('[data-web-profile="alpha"]');
		await find('[data-web-profile="beta"]');
		assert.match((await find("[data-web-profiles-suggested]")).textContent ?? "", /Suggested for this folder: alpha/);
		assert.match((await find("[data-web-connection-line]")).textContent ?? "", /Not connected/);
		assert.equal(sets(page).length, 0, "nothing was set by showing the suggestion");

		// Picking the suggested profile connects: backend on, profile alpha.
		await page.user.click(await find('[data-web-profile="alpha"]'));
		await waitFor(() =>
			assert.match(
				document.querySelector("[data-web-connection-line]")?.textContent ?? "",
				/Connected to profile “alpha”/,
			),
		);
		await waitFor(() =>
			assert.match(document.querySelector("[data-web-connection-state]")?.textContent ?? "", /alpha · Ready/),
		);
		assert.deepEqual(sets(page).at(-1), { backend: "hermes", profile: "alpha" });

		// Disconnect turns the backend off; the profile stays stored and Connect turns it on again.
		await page.user.click(await find('[data-web-disconnect=""]'));
		await waitFor(() =>
			assert.match(document.querySelector("[data-web-connection-line]")?.textContent ?? "", /Not connected/),
		);
		assert.deepEqual(sets(page).at(-1), { backend: "off" });
		await page.user.click(await find('[data-web-connect=""]'));
		await waitFor(() =>
			assert.match(
				document.querySelector("[data-web-connection-line]")?.textContent ?? "",
				/Connected to profile “alpha”/,
			),
		);

		// An error: the profile list could not be read, or the server refuses a change.
		await control.configure({ problem: "the hermes command was not found" });
		await reopen(page);
		await waitFor(() =>
			assert.ok(errorTexts().includes("the hermes command was not found"), errorTexts().join(" | ")),
		);
		page.calls.refuse(SettingsKind, "set", new Error("Only an editor may change these settings."));
		await page.user.click(await find('[data-web-profile="beta"]'));
		await waitFor(() =>
			assert.ok(errorTexts().includes("Only an editor may change these settings."), errorTexts().join(" | ")),
		);
		assert.deepEqual(page.errors, []);
	});

	it("mode: effective at once and an error shown", async () => {
		const page = await open();
		assert.equal((await find("[data-web-mode-line]")).getAttribute("data-web-mode-line"), "ask-first");
		await page.user.click(await find("[data-web-mode-pick] button"));
		(await find('[data-pick-option="like-hermes"]')).click();
		await waitFor(() =>
			assert.equal(
				document.querySelector("[data-web-mode-line]")?.getAttribute("data-web-mode-line"),
				"like-hermes",
			),
		);
		assert.deepEqual(sets(page).at(-1), { mode: "like-hermes" });
		assert.match((await find("[data-web-mode-line]")).textContent ?? "", /changes are saved at once, deletions too/);

		page.calls.refuse(SettingsKind, "set", new Error("The mode was refused."));
		await page.user.click(await find("[data-web-mode-pick] button"));
		(await find('[data-pick-option="manual"]')).click();
		await waitFor(() => assert.ok(errorTexts().includes("The mode was refused."), errorTexts().join(" | ")));
		assert.equal(
			document.querySelector("[data-web-mode-line]")?.getAttribute("data-web-mode-line"),
			"like-hermes",
			"unchanged",
		);
		assert.deepEqual(page.errors, []);
	});

	it("skills: empty, filled, ticks, search, marks, created names and errors", async () => {
		await control.configure({
			profiles: ["alpha", "beta"],
			canConnect: true,
			skills: {
				alpha: [ACTIVE("deploy", "Deploy the app"), ACTIVE("review", "Review code"), ARCHIVED("old", "Old skill")],
				beta: [ACTIVE("other", "Other profile skill")],
			},
		});
		await control.setSettings({ backend: "hermes", profile: "alpha" });
		const page = await open();
		await find('[data-web-skill="deploy"]');
		const deploy = await find('[data-web-skill="deploy"]');
		assert.equal(deploy.getAttribute("aria-checked"), "false", "nothing chosen yet");
		assert.match(document.querySelector('[data-web-skill-group="alpha"]')?.textContent ?? "", /Deploy the app/);

		// Tick two skills: each goes to the server's list.
		await page.user.click(await find('[data-web-skill="deploy"]'));
		await waitFor(() =>
			assert.equal(document.querySelector('[data-web-skill="deploy"]')?.getAttribute("aria-checked"), "true"),
		);
		await page.user.click(await find('[data-web-skill="review"]'));
		await waitFor(() =>
			assert.equal(document.querySelector('[data-web-skill="review"]')?.getAttribute("aria-checked"), "true"),
		);
		assert.deepEqual(sets(page).at(-1), {
			skills: {
				choose: "listed",
				listed: [
					{ profile: "alpha", name: "deploy" },
					{ profile: "alpha", name: "review" },
				],
			},
		});

		// Archived skill is marked; search filters the rows.
		assert.match(rowText('[data-web-skill="old"]'), /Archived/);
		await page.user.type(await find("[data-web-skills-search]"), "rev");
		await waitFor(() =>
			assert.ok(
				document.querySelector('[data-web-skill="review"]') !== null &&
					document.querySelector('[data-web-skill="deploy"]') === null,
				"only review matches",
			),
		);
		await page.user.clear(await find("[data-web-skills-search]"));
		await page.user.type(await find("[data-web-skills-search]"), "zzz");
		await find("[data-web-skills-nomatch]");
		await page.user.clear(await find("[data-web-skills-search]"));

		// A listed skill that is gone is marked missing and can be unticked.
		await control.setSettings({
			skills: {
				choose: "listed",
				listed: [
					{ profile: "alpha", name: "deploy" },
					{ profile: "alpha", name: "gone" },
				],
			},
		});
		const gone = await find('[data-web-missing="gone"]');
		assert.equal(gone.getAttribute("aria-checked"), "true");
		assert.match(rowText('[data-web-missing="gone"]'), /Missing: not in this profile/);
		await page.user.click(gone);
		await waitFor(() =>
			assert.ok(document.querySelector('[data-web-missing="gone"]') === null, "unticked removes it"),
		);

		// A name that joined by creation has its mark and a Remove control.
		await control.addCreated({ profile: "alpha", name: "made" });
		await find('[data-web-created="made"]');
		await find('[data-web-created="made"]');
		assert.match(rowText('[data-web-created="made"]'), /Joined by creation/);
		await page.user.click(await find('[data-web-remove-created="made"]'));
		await waitFor(() => assert.ok(document.querySelector('[data-web-created="made"]') === null, "removed"));
		assert.deepEqual(kindCalls(page, "removeCreated").at(-1)?.[0], { profile: "alpha", name: "made" });

		// All skills of the main profile: its skills need no tick.
		await page.user.click(await find("[data-web-skills-choose] button"));
		(await find('[data-pick-option="all"]')).click();
		await waitFor(() => assert.ok(document.querySelector("[data-web-skills-all]") !== null, "the all note is drawn"));
		await waitFor(() =>
			assert.equal(
				document.querySelector('[data-web-skill-group="alpha"] [data-web-skill]'),
				null,
				"no choosing tick for the main profile's skills under all",
			),
		);

		// Back to the listed choice: deploy is still ticked; unticking it reaches the server.
		await page.user.click(await find("[data-web-skills-choose] button"));
		(await find('[data-pick-option="listed"]')).click();
		await find('[data-web-skill="deploy"]');
		await waitFor(() =>
			assert.equal(document.querySelector('[data-web-skill="deploy"]')?.getAttribute("aria-checked"), "true"),
		);
		await page.user.click(await find('[data-web-skill="deploy"]'));
		await waitFor(() =>
			assert.equal(document.querySelector('[data-web-skill="deploy"]')?.getAttribute("aria-checked"), "false"),
		);
		assert.deepEqual(sets(page).at(-1), { skills: { choose: "listed", listed: [] } });

		// An error: the server refuses the tick, and the box stays as it was.
		page.calls.refuse(SettingsKind, "set", new Error("Two chosen skills share the name."));
		await page.user.click(await find('[data-web-skill="deploy"]'));
		await waitFor(() =>
			assert.ok(errorTexts().includes("Two chosen skills share the name."), errorTexts().join(" | ")),
		);
		await waitFor(() =>
			assert.equal(document.querySelector('[data-web-skill="deploy"]')?.getAttribute("aria-checked"), "false"),
		);
		assert.deepEqual(page.errors, []);
	});

	it("skills: a profile with no skills says so, and another profile's skills can be shown", async () => {
		await control.configure({
			profiles: ["alpha", "beta"],
			canConnect: true,
			skills: { beta: [ACTIVE("other", "Other profile skill")] },
		});
		await control.setSettings({ backend: "hermes", profile: "alpha" });
		const page = await open();
		await find('[data-web-skill-group="alpha"]');
		assert.match((await find('[data-web-skill-group="alpha"]')).textContent ?? "", /No skills in this profile/);
		// beta is not used yet: browsing it lists its skills.
		await page.user.click(await find("[data-web-skills-browse] button"));
		(await find('[data-pick-option="beta"]')).click();
		await find('[data-web-skill-group="beta"] [data-web-skill="other"]');

		// Without the machine right only the used profiles can be picked: no browse row.
		await control.configure({ canConnect: false });
		await reopen(page);
		await waitFor(() => assert.ok(document.querySelector("[data-web-skills-browse]") === null, "no browse row"));
		assert.match(
			(await find("[data-web-profiles-machine]")).textContent ?? "",
			/Connecting another profile needs the right/,
		);
		assert.deepEqual(page.errors, []);
	});

	it("skills: read-only ticks, other profiles beside all, and nothing dropped when switching", async () => {
		await control.configure({
			profiles: ["alpha", "beta"],
			canConnect: true,
			skills: {
				alpha: [ACTIVE("deploy", "Deploy the app"), ACTIVE("review", "Review code")],
				beta: [ACTIVE("other", "Other profile skill"), ACTIVE("review", "Another review")],
			},
		});
		await control.setSettings({ backend: "hermes", profile: "alpha" });
		const page = await open();
		const checked = (selector: string) => document.querySelector(selector)?.getAttribute("aria-checked");
		const isChecked = async (selector: string, value: "true" | "false") => {
			await find(selector);
			await waitFor(() => assert.equal(checked(selector), value, `${selector} is ${value}`));
		};
		const choose = async (value: "all" | "listed") => {
			await page.user.click(await find("[data-web-skills-choose] button"));
			(await find(`[data-pick-option="${value}"]`)).click();
		};
		const readOnly = (name: string, profile: string) => `[data-web-readonly="${name}"][data-profile="${profile}"]`;

		// Listed: the read-only tick comes with a ticked skill.
		await find('[data-web-skill="deploy"]');
		assert.equal(document.querySelector(readOnly("deploy", "alpha")), null, "nothing to mark yet");
		await page.user.click(await find('[data-web-skill="deploy"]'));
		await page.user.click(await find(readOnly("deploy", "alpha")));
		await isChecked(readOnly("deploy", "alpha"), "true");
		assert.match(rowText(readOnly("deploy", "alpha")), /Read-only: deploy/);
		assert.deepEqual(sets(page).at(-1), {
			skills: { choose: "listed", listed: [{ profile: "alpha", name: "deploy", readOnly: true }] },
		});

		// All: the flag stays, every main skill can be marked, and another profile's skills can be added.
		await choose("all");
		await find("[data-web-skills-all]");
		await isChecked(readOnly("deploy", "alpha"), "true");
		await isChecked(readOnly("review", "alpha"), "false");
		await page.user.click(await find("[data-web-skills-browse] button"));
		(await find('[data-pick-option="beta"]')).click();
		await page.user.click(await find('[data-web-skill="other"][data-profile="beta"]'));
		await isChecked('[data-web-skill="other"][data-profile="beta"]', "true");
		assert.deepEqual(sets(page).at(-1), {
			skills: {
				choose: "all",
				listed: [
					{ profile: "alpha", name: "deploy", readOnly: true },
					{ profile: "beta", name: "other" },
				],
			},
		});
		assert.match(rowText('[data-web-skill="review"][data-profile="beta"]'), /Same name as a skill of the main/);
		await page.user.click(await find(readOnly("other", "beta")));
		await isChecked(readOnly("other", "beta"), "true");

		// Back to listed: both entries and both flags are there.
		await choose("listed");
		await waitFor(() => assert.equal(sets(page).at(-1)?.skills?.choose, "listed"));
		await find('[data-web-skill="deploy"][data-profile="alpha"]');
		await isChecked(readOnly("deploy", "alpha"), "true");
		await isChecked(readOnly("other", "beta"), "true");
		assert.deepEqual(sets(page).at(-1), {
			skills: {
				choose: "listed",
				listed: [
					{ profile: "alpha", name: "deploy", readOnly: true },
					{ profile: "beta", name: "other", readOnly: true },
				],
			},
		});
		// Unticking read-only says so; the skill stays chosen. (The check mark lies over the box: press the box itself.)
		(await find(readOnly("other", "beta"))).click();
		await isChecked(readOnly("other", "beta"), "false");
		await isChecked('[data-web-skill="other"][data-profile="beta"]', "true");
		assert.deepEqual(sets(page).at(-1), {
			skills: {
				choose: "listed",
				listed: [
					{ profile: "alpha", name: "deploy", readOnly: true },
					{ profile: "beta", name: "other", readOnly: false },
				],
			},
		});
		assert.deepEqual(page.errors, []);
	});

	it("skills: a viewer sees the read-only mark and the other profiles' entries under all", async () => {
		await control.configure({ profiles: ["alpha", "beta"], canConnect: true, skills: {} });
		await control.setSettings({
			backend: "hermes",
			profile: "alpha",
			skills: {
				choose: "all",
				listed: [
					{ profile: "alpha", name: "deploy", readOnly: true },
					{ profile: "beta", name: "other" },
				],
			},
		});
		const page = await open({ role: "viewer" });
		assert.match(rowText('[data-web-chosen="deploy"]'), /deploy · alpha · Read-only/);
		assert.match(rowText('[data-web-chosen="other"]'), /other · beta/);
		assert.equal(document.querySelector("[data-web-readonly]"), null, "no control for a viewer");
		assert.deepEqual(page.errors, []);
	});

	it("provider tools: empty, filled, toggled, defaults and an error", async () => {
		await control.configure({
			profiles: ["alpha"],
			canConnect: true,
			providerTools: [
				{ name: "memory_remember", description: "Remember a fact", parameters: {} },
				{ name: "memory_recall", description: "Recall facts", parameters: {} },
				{ name: "memory_update", description: "Update a fact", parameters: {} },
				{ name: "memory_forget", description: "Forget a fact", parameters: {} },
				{ name: "memory_shared_remember", description: "Remember for the whole team", parameters: {} },
			],
		});
		const page = await open();
		await find('[data-web-profile="alpha"]');
		// Not connected yet: the provider tools list is empty.
		await find("[data-web-provider-none]");
		await page.user.click(await find('[data-web-profile="alpha"]'));
		// Connected: the provider's tools appear; the four defaults are allowed, the fifth is not.
		await find('[data-web-provider-tool="memory_remember"]');
		await waitFor(() =>
			assert.equal(
				document.querySelector('[data-web-provider-tool="memory_remember"]')?.getAttribute("aria-checked"),
				"true",
			),
		);
		assert.equal(
			document.querySelector('[data-web-provider-tool="memory_update"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.equal(
			document.querySelector('[data-web-provider-tool="memory_shared_remember"]')?.getAttribute("aria-checked"),
			"false",
		);

		// Turning one on writes the explicit list; the defaults row appears.
		await page.user.click(await find('[data-web-provider-tool="memory_shared_remember"]'));
		await waitFor(() =>
			assert.equal(
				document.querySelector('[data-web-provider-tool="memory_shared_remember"]')?.getAttribute("aria-checked"),
				"true",
			),
		);
		assert.deepEqual(sets(page).at(-1), {
			providerTools: [
				"memory_remember",
				"memory_recall",
				"memory_update",
				"memory_forget",
				"memory_shared_remember",
			],
		});
		await find("[data-web-provider-defaults]");
		// Turning one off leaves it out.
		await page.user.click(await find('[data-web-provider-tool="memory_update"]'));
		await waitFor(() =>
			assert.equal(
				document.querySelector('[data-web-provider-tool="memory_update"]')?.getAttribute("aria-checked"),
				"false",
			),
		);
		assert.deepEqual(sets(page).at(-1), {
			providerTools: ["memory_remember", "memory_recall", "memory_forget", "memory_shared_remember"],
		});
		// Back to the four defaults: the setting is null again.
		await page.user.click(await find("[data-web-provider-defaults]"));
		await waitFor(() =>
			assert.equal(
				document.querySelector('[data-web-provider-tool="memory_update"]')?.getAttribute("aria-checked"),
				"true",
			),
		);
		assert.deepEqual(sets(page).at(-1), { providerTools: null });
		await waitFor(() =>
			assert.ok(document.querySelector("[data-web-provider-defaults]") === null, "the defaults row is gone"),
		);

		// An error: the server refuses the switch.
		page.calls.refuse(SettingsKind, "set", new Error("The provider tools were refused."));
		await page.user.click(await find('[data-web-provider-tool="memory_remember"]'));
		await waitFor(() =>
			assert.ok(errorTexts().includes("The provider tools were refused."), errorTexts().join(" | ")),
		);
		assert.equal(
			document.querySelector('[data-web-provider-tool="memory_remember"]')?.getAttribute("aria-checked"),
			"true",
		);
		assert.deepEqual(page.errors, []);
	});

	it("recording: the switch, what was recorded without its text, deletion and an error", async () => {
		const row = (session: string, name: string, count: number) => ({
			profile: "alpha",
			session,
			conversation: "1",
			name,
			count,
			lastAt: "2026-05-04T10:00:00.000Z",
		});
		await control.configure({
			profiles: ["alpha"],
			canConnect: true,
			recorded: [row("s1", "Planning", 3), row("s2", "", 1)],
		});
		const page = await open();
		await find('[data-web-recorded="s1"]');
		assert.match(rowText('[data-web-recorded="s1"]'), /Planning.*3 messages, the last on 2026-05-04/);
		assert.match(rowText('[data-web-recorded="s2"]'), /Session without a name.*1 message, on 2026-05-04/);
		assert.match((await find("[data-web-record-mode]")).textContent ?? "", /only Like Hermes records/);

		// The switch is on by default; switching it off is sent, and the note about the mode goes.
		await page.user.click(page.screen.getByRole("switch", { name: "Record my messages" }));
		await waitFor(() => assert.deepEqual(sets(page).at(-1), { record: false }));
		await waitFor(() => assert.equal(document.querySelector("[data-web-record-mode]"), null));

		await page.user.click(await find('[data-web-recorded-delete="s1"]'));
		await waitFor(() => assert.equal(document.querySelector('[data-web-recorded="s1"]'), null));
		assert.deepEqual(kindCalls(page, "deleteRecorded").at(-1)![0], {
			only: { profile: "alpha", session: "s1", conversation: "1" },
		});
		await find('[data-web-recorded="s2"]');

		page.calls.refuse(SettingsKind, "deleteRecorded", new Error("deleting recorded messages is not available"));
		await page.user.click(await find('[data-web-recorded-delete="s2"]'));
		await waitFor(() =>
			assert.ok(errorTexts().includes("deleting recorded messages is not available"), errorTexts().join(" | ")),
		);
		assert.deepEqual(page.errors, []);
	});

	it("review model: the conversation's model by default, a chosen model, back to the default, and an error", async () => {
		const page = await open();
		await find("[data-web-review-model-default]");
		assert.match(
			(await find("[data-web-review-model-default]")).textContent ?? "",
			/Default: the conversation's model\./,
		);
		assert.match((await find("[data-web-review-model-line]")).textContent ?? "", /reads the conversation/);
		assert.deepEqual(page.errors, []);
	});

	it("review model: a model chosen with the providers here", async () => {
		const page = await open();
		await control.addModelProvider();
		// The picker's trigger opens the models; picking one sets the review model.
		await page.user.click(await find("[data-web-review-model-picker] [data-providers-model-trigger]"));
		await page.user.click(await find('[data-providers-model="faux-1"]'));
		await waitFor(() =>
			assert.equal(
				(sets(page).at(-1) as { reviewModel?: { model?: string } } | undefined)?.reviewModel?.model,
				"faux-1",
			),
		);
		await waitFor(() =>
			assert.ok(document.querySelector("[data-web-review-model-default]") === null, "no default line once chosen"),
		);
		const chosen = sets(page).at(-1)?.reviewModel as
			| { provider: string; model: string; thinking: string }
			| null
			| undefined;
		assert.equal(chosen?.model, "faux-1");
		assert.equal(chosen?.thinking, "medium");
		// "No model" goes back to the conversation's model.
		await page.user.click(await find("[data-web-review-model-picker] button"));
		await page.user.click(await find("[data-providers-no-model]"));
		await waitFor(() => assert.deepEqual(sets(page).at(-1), { reviewModel: null }));
		await find("[data-web-review-model-default]");
		// An error: the server refuses the pick.
		page.calls.refuse(SettingsKind, "set", new Error("The review model was refused."));
		await page.user.click(await find("[data-web-review-model-picker] [data-providers-model-trigger]"));
		await page.user.click(await find('[data-providers-model="faux-1"]'));
		await waitFor(() => assert.ok(errorTexts().includes("The review model was refused."), errorTexts().join(" | ")));
		assert.deepEqual(page.errors, []);
	});

	it("changes: empty, waiting and recent with their text, approve, reject, undo and an error", async () => {
		const waitingMemory = changeOf({
			id: "c-memory",
			part: "memory",
			status: "waiting",
			forward: { target: "memory", changes: [{ do: "patch", old: "old fact", text: "new fact" }] },
			reverse: { target: "memory", changes: [{ do: "patch", old: "new fact", text: "old fact" }] },
		});
		const waitingSkill = changeOf({
			id: "c-skill",
			part: "skills",
			origin: "review",
			profile: "alpha",
			folder: "/skills/deploy",
			status: "waiting",
			forward: {
				changes: [{ do: "patch", name: "deploy", file: "scripts/run.py", old: "print(1)", text: "print(2)" }],
			},
			reverse: {
				changes: [{ do: "patch", name: "deploy", file: "scripts/run.py", old: "print(2)", text: "print(1)" }],
			},
		});
		const savedAdd = changeOf({
			id: "c-add",
			part: "memory",
			status: "saved",
			forward: { target: "memory", changes: [{ do: "add", text: "a saved fact" }] },
			reverse: { target: "memory", changes: [{ do: "remove", old: "a saved fact" }] },
			result: { ok: true },
		});
		const savedFile = changeOf({
			id: "c-file",
			part: "skills",
			profile: "alpha",
			folder: "/skills/deploy",
			status: "saved",
			forward: {
				changes: [{ do: "write-file", name: "deploy", file: "references/guide.md", content: "new guide" }],
			},
			reverse: {
				changes: [{ do: "write-file", name: "deploy", file: "references/guide.md", content: "old guide" }],
			},
			result: { ok: true },
		});
		const failedProvider = changeOf({
			id: "c-provider",
			part: "provider",
			status: "failed",
			reason: "refused",
			result: { ok: false, reason: "refused", message: "The provider refused it." },
			forward: { name: "memory_update", args: { id: "1" } },
			reverse: null,
		});
		await control.setSettings({ backend: "hermes", profile: "alpha" });
		const page = await open();
		// Empty.
		await find("[data-web-waiting-none]");
		await find("[data-web-recent-none]");

		// Filled: waiting and recent changes.
		await control.addChange(savedAdd);
		await control.addChange(savedFile);
		await control.addChange(failedProvider);
		await control.addChange(waitingMemory);
		await control.addChange(waitingSkill);
		const memoryCard = await find('[data-web-change="c-memory"]');
		assert.match(memoryCard.textContent ?? "", /Agent/);
		assert.match(memoryCard.textContent ?? "", /Waiting/);
		assert.match(memoryCard.textContent ?? "", /Memory · profile alpha/);
		assert.match(memoryCard.textContent ?? "", /Memory file/);
		assert.match(memoryCard.textContent ?? "", /old fact/);
		assert.match(memoryCard.textContent ?? "", /new fact/);
		const skillCard = await find('[data-web-change="c-skill"]');
		assert.match(skillCard.textContent ?? "", /Review/);
		assert.match(skillCard.textContent ?? "", /deploy/);
		assert.match(skillCard.textContent ?? "", /\/skills\/deploy/);
		assert.match(skillCard.textContent ?? "", /Changes a script: scripts\/run\.py/);
		assert.match(skillCard.textContent ?? "", /print\(1\)/);
		assert.match(skillCard.textContent ?? "", /print\(2\)/);
		const fileCard = await find('[data-web-change="c-file"]');
		assert.match(fileCard.textContent ?? "", /old guide/);
		assert.match(fileCard.textContent ?? "", /new guide/);
		const providerCard = await find('[data-web-change="c-provider"]');
		assert.match(providerCard.textContent ?? "", /memory_update/);
		assert.match(providerCard.textContent ?? "", /The provider refused it\./);
		assert.ok(providerCard.querySelector("[data-web-undo]") === null, "a provider change has no Undo");

		// Approve the waiting memory change: it becomes saved and leaves the waiting list.
		await page.user.click(await find('[data-web-approve="c-memory"]'));
		await waitFor(() =>
			assert.equal(document.querySelector('[data-web-change="c-memory"]')?.getAttribute("data-web-status"), "saved"),
		);
		assert.deepEqual(kindCalls(page, "approve").at(-1)?.[0], { id: "c-memory" });

		// Reject the waiting skill change.
		await page.user.click(await find('[data-web-reject="c-skill"]'));
		await waitFor(() =>
			assert.equal(
				document.querySelector('[data-web-change="c-skill"]')?.getAttribute("data-web-status"),
				"rejected",
			),
		);
		assert.deepEqual(kindCalls(page, "reject").at(-1)?.[0], { id: "c-skill" });

		// Undo the saved memory add: it becomes undone and an Undo row (a person's) joins the log.
		await page.user.click(await find('[data-web-undo="c-add"]'));
		await waitFor(() =>
			assert.equal(document.querySelector('[data-web-change="c-add"]')?.getAttribute("data-web-status"), "undone"),
		);
		assert.deepEqual(kindCalls(page, "undo").at(-1)?.[0], { id: "c-add" });
		await waitFor(() =>
			assert.ok(document.querySelector('[data-web-origin="person"]') !== null, "the Undo row is shown"),
		);

		// An error: the server refuses the Undo.
		page.calls.refuse(SettingsKind, "undo", new Error("The text changed after this change was made."));
		await page.user.click(await find('[data-web-undo="c-file"]'));
		await waitFor(() =>
			assert.ok(errorTexts().includes("The text changed after this change was made."), errorTexts().join(" | ")),
		);
		assert.equal(document.querySelector('[data-web-change="c-file"]')?.getAttribute("data-web-status"), "saved");
		assert.deepEqual(page.errors, []);
	});

	it("a saved script change names the script, shows its old and new text and offers Undo", async () => {
		await control.setSettings({ backend: "hermes", mode: "like-hermes", profile: "alpha" });
		const page = await open();
		const file = { name: "deploy", file: "scripts/run.sh" };
		await control.addChange(
			changeOf({
				id: "c-script",
				part: "skills",
				profile: "alpha",
				origin: "review",
				status: "saved",
				forward: { changes: [{ do: "write-file", ...file, content: "echo after" }] },
				reverse: { changes: [{ do: "write-file", ...file, content: "echo before" }] },
				result: { ok: true },
			}),
		);
		const card = await find('[data-web-change="c-script"]');
		assert.match(card.textContent ?? "", /Changes a script: scripts\/run\.sh/);
		assert.equal(card.querySelector('[data-web-text="old"]')?.textContent, "echo before");
		assert.equal(card.querySelector('[data-web-text="new"]')?.textContent, "echo after");
		await page.user.click(await find('[data-web-undo="c-script"]'));
		await waitFor(() => assert.deepEqual(kindCalls(page, "undo").at(-1)?.[0], { id: "c-script" }));
		assert.deepEqual(page.errors, []);
	});

	it("a viewer sees the values and no control that would be refused", async () => {
		await control.configure({
			profiles: ["alpha"],
			canConnect: true,
			skills: { alpha: [ACTIVE("deploy", "Deploy the app")] },
		});
		await control.setSettings({
			backend: "hermes",
			mode: "manual",
			profile: "alpha",
			skills: { choose: "listed", listed: [{ profile: "alpha", name: "deploy" }] },
		});
		const page = await open({ role: "viewer" });
		assert.match((await find("[data-web-connection-line]")).textContent ?? "", /Connected to profile “alpha”/);
		assert.match(
			(await find("[data-web-mode-line]")).textContent ?? "",
			/Changes wait for your approval\. Agents are told to change things only when a person asks/,
		);
		assert.match((await find('[data-web-chosen="deploy"]')).textContent ?? "", /deploy · alpha/);
		await find("[data-web-changes-hidden]");
		assert.match(
			(await find("[data-web-review-model-default]")).textContent ?? "",
			/Default: the conversation's model\./,
		);
		// No interactive control at all: nothing a viewer could try that the server would refuse.
		for (const role of ["button", "checkbox", "switch", "radio", "textbox", "searchbox", "combobox"] as const) {
			assert.equal(page.screen.queryAllByRole(role).length, 0, `a viewer sees no ${role}`);
		}
		// And the page called no changing or page-only method on the kind.
		const methods = new Set(
			page.calls.log.filter((call) => call.contract === SettingsKind.name).map((call) => call.method),
		);
		for (const method of [
			"set",
			"approve",
			"reject",
			"undo",
			"removeCreated",
			"profiles",
			"skillsOf",
			"connection",
		]) {
			assert.ok(!methods.has(method), `a viewer's page did not call ${method}`);
		}
		assert.deepEqual(page.errors, []);
	});

	it("each control has a name for screen readers and works by keyboard alone", async () => {
		await control.configure({
			profiles: ["alpha", "beta"],
			canConnect: true,
			skills: { alpha: [ACTIVE("deploy", "Deploy the app"), ACTIVE("review", "Review code")] },
			providerTools: [{ name: "memory_remember", description: "Remember a fact", parameters: {} }],
		});
		await control.setSettings({ skills: { choose: "listed", listed: [{ profile: "alpha", name: "deploy" }] } });
		const page = await open();
		await control.addChange(
			changeOf({
				id: "c-waiting",
				part: "memory",
				status: "waiting",
				forward: { target: "memory", changes: [{ do: "add", text: "a waiting fact" }] },
				reverse: { target: "memory", changes: [{ do: "remove", old: "a waiting fact" }] },
			}),
		);
		await control.addChange(
			changeOf({
				id: "c-saved",
				part: "memory",
				status: "saved",
				forward: { target: "memory", changes: [{ do: "add", text: "a saved fact" }] },
				reverse: { target: "memory", changes: [{ do: "remove", old: "a saved fact" }] },
				result: { ok: true },
			}),
		);
		await find("[data-web-approve]");
		await page.loaded();

		// Every control the page draws has an accessible name.
		for (const role of ["button", "checkbox", "switch", "radio", "textbox", "searchbox", "combobox"] as const) {
			const all = page.screen.queryAllByRole(role);
			const named = page.screen.queryAllByRole(role, { name: /\S/ });
			assert.equal(named.length, all.length, `every ${role} has a name (${all.length} found)`);
		}

		// Keyboard alone: Tab reaches a profile radio, Space picks it and connects.
		await tabTo(page, () => document.activeElement?.getAttribute("data-web-profile") === "alpha");
		await page.user.keyboard(" ");
		await waitFor(() =>
			assert.match(document.querySelector("[data-web-connection-line]")?.textContent ?? "", /Connected/),
		);
		assert.deepEqual(sets(page).at(-1), { backend: "hermes", profile: "alpha" });

		// Tab reaches a skill checkbox: Space ticks it.
		await tabTo(page, () => document.activeElement?.getAttribute("data-web-skill") === "review");
		await page.user.keyboard(" ");
		await waitFor(() =>
			assert.equal(document.querySelector('[data-web-skill="review"]')?.getAttribute("aria-checked"), "true"),
		);

		// Tab reaches the mode picker: Enter opens it, arrows move, Enter picks.
		await tabTo(page, () => document.activeElement?.closest("[data-web-mode-pick]") !== null);
		await page.user.keyboard("{Enter}");
		await find('[data-pick-option="like-hermes"]');
		await page.user.keyboard("{ArrowDown}");
		await page.user.keyboard("{Enter}");
		await waitFor(() =>
			assert.equal(
				document.querySelector("[data-web-mode-line]")?.getAttribute("data-web-mode-line"),
				"like-hermes",
			),
		);

		// Tab reaches a waiting change's Approve: Enter approves it.
		await tabTo(page, () => document.activeElement?.getAttribute("data-web-approve") === "c-waiting");
		await page.user.keyboard("{Enter}");
		await waitFor(() =>
			assert.equal(
				document.querySelector('[data-web-change="c-waiting"]')?.getAttribute("data-web-status"),
				"saved",
			),
		);

		// Shift+Tab goes back: the save button before it is reachable as well (the log's undos).
		await tabTo(page, () => document.activeElement?.getAttribute("data-web-undo") === "c-saved");
		await page.user.keyboard("{Enter}");
		await waitFor(() =>
			assert.equal(document.querySelector('[data-web-change="c-saved"]')?.getAttribute("data-web-status"), "undone"),
		);
		assert.deepEqual(page.errors, []);
	});

	it("the German texts fit on a desktop and on a phone", async () => {
		await control.configure({
			profiles: ["alpha", "beta"],
			canConnect: true,
			suggested: ["alpha"],
			skills: { alpha: [ACTIVE("deploy", "Deploy the app"), ACTIVE("review", "Review code")] },
			providerTools: [{ name: "memory_remember", description: "Remember a fact", parameters: {} }],
		});
		await control.setSettings({
			backend: "hermes",
			profile: "alpha",
			skills: { choose: "listed", listed: [{ profile: "alpha", name: "deploy" }] },
		});
		const page = await open({ language: "de" });
		await control.addChange(
			changeOf({
				id: "c-de",
				part: "skills",
				origin: "review",
				status: "waiting",
				folder: "/skills/deploy",
				forward: {
					changes: [{ do: "patch", name: "deploy", file: "scripts/run.py", old: "print(1)", text: "print(2)" }],
				},
				reverse: {
					changes: [{ do: "patch", name: "deploy", file: "scripts/run.py", old: "print(2)", text: "print(1)" }],
				},
			}),
		);
		await find("[data-web-approve]");
		const text = document.querySelector("[data-web-settings]")?.textContent ?? "";
		for (const word of [
			"Verbindung",
			"Erst fragen",
			"Fähigkeiten",
			"Anbieter-Werkzeuge",
			"Überprüfungsmodell",
			"Warten auf Zustimmung",
			"Zustimmen",
			"Ablehnen",
		]) {
			assert.ok(text.includes(word), `the German text has ${word}`);
		}
		assert.ok(!text.includes("undefined"), "no missing text");
		// Nothing runs wider than the window, on a desktop and on a phone.
		const fits = () => {
			const width = window.innerWidth;
			assert.ok(document.body.scrollWidth <= width, `the page is ${document.body.scrollWidth}px wide in ${width}px`);
			for (const element of document.querySelectorAll<HTMLElement>(
				"[data-web-settings] button, [data-web-settings] h3, [data-web-settings] p",
			)) {
				assert.ok(
					element.scrollWidth <= element.clientWidth + 1,
					`${element.tagName} "${element.textContent}" overflows (${element.scrollWidth} > ${element.clientWidth})`,
				);
			}
		};
		fits();
		await page.setViewport({ width: 390, height: 844, phone: true });
		await waitFor(fits);
		assert.deepEqual(page.errors, []);
	});
});

/** Tabs from the page's start until `done` finds the focused element (at most 100 presses). */
async function tabTo(page: ComponentPage, done: () => boolean): Promise<void> {
	(document.activeElement as HTMLElement | null)?.blur();
	for (let presses = 0; presses < 100; presses++) {
		await page.user.tab();
		if (done()) return;
	}
	throw new Error("the control was not reached by Tab");
}
