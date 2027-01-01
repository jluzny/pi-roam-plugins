// The field in the whole app, in a throwaway Pi: the page, a session's real agent asking, the Inbox, a second question,
// switching the plugin, a server restart, alerts, and the gaps of Pi 1.12. Only the browser's side is a real Chromium;
// the server and workers are real.
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	createHost,
	type PiRoamPrincipal,
	SIGN_IN_STORAGE,
	webSocketLink,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime, WebSocket } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { BROWSER_SKIP, PHONE, SHOTS } from "@earendil-works/pi-roam/v1/testing";
import { Alerts } from "../../.alerts/contract.ts";
import { pushService, testBrowser } from "../../.alerts/test/push-service.ts";
import type { Ask } from "./helpers.ts";
import { DEFAULT_ASK, type World, world } from "./world.ts";

const FIELD = "[data-free-answer] textarea";
const SUBMIT = "[data-free-answer] button[type=submit]";
const PAINTED = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))";

const ALERTS = fileURLToPath(new URL("../../.alerts/", import.meta.url));
const FAKE_PUSH = fileURLToPath(new URL("../../.alerts/test/fake-push/", import.meta.url));

/**
 * Copies Alerts' plugin and fake push service out of `.alerts/` into `folder`, as two folders of one repository: the
 * tests lie inside the Alerts repository, where a Pi may not load them beside the root plugin, and a plugin folder may
 * not start with a dot. The stand-in's contract import is pointed at the copied plugin.
 */
async function copiedAlerts(folder: string): Promise<{ alerts: string; fakePush: string }> {
	const repo = join(folder, "alerts-repo");
	const skipped = ["test", "scripts", "dev", "node_modules", ".git", "shots"];
	await cp(ALERTS, join(repo, "alerts", "plugin"), {
		recursive: true,
		filter: (source) => {
			const top = relative(ALERTS, source).split(sep)[0] ?? "";
			return !skipped.includes(top) && !top.startsWith(".");
		},
	});
	const fakePush = join(repo, "alerts", "test", "fake-push");
	await cp(FAKE_PUSH, fakePush, { recursive: true });
	const file = join(fakePush, "server.ts");
	const source = await readFile(file, "utf8");
	const rewritten = source.replace(
		/(from\s+["'])[^"']*contract\.server\.ts(["'])/,
		"$1../../plugin/contract.server.ts$2",
	);
	assert.notEqual(rewritten, source, "the fake push's contract import was rewritten");
	await writeFile(file, rewritten);
	return { alerts: join(repo, "alerts", "plugin"), fakePush };
}

const shot = (w: World, name: string) => w.browser.screenshot(join(SHOTS, `${name}.png`));
const there = (w: World, selector: string, is = true) =>
	w.browser.wait(`(document.querySelector(${JSON.stringify(selector)}) !== null) === ${is}`);

/** Nothing went wrong that a person, the browser's console or the server's log would show. */
function clean(w: World): void {
	assert.deepEqual(w.browser.errors, []);
	assert.deepEqual(w.server.errors, []);
	assert.deepEqual(w.server.pageErrors, []);
}

const CTRL = 2;
const META = 4;

async function press(w: World, key: string, virtual: number, modifiers = 0): Promise<void> {
	const b = w.browser;
	const event = { key, code: key, windowsVirtualKeyCode: virtual, modifiers };
	await b.call("Input.dispatchKeyEvent", { type: "rawKeyDown", ...event });
	await b.call("Input.dispatchKeyEvent", { type: "keyUp", ...event });
}

/** Focuses the `index`th element matching `selector` through the page and returns nothing. */
async function focusIndex(w: World, selector: string, index: number): Promise<void> {
	await w.browser.evaluate(
		`(() => { const el = document.querySelectorAll(${JSON.stringify(selector)})[${index}]; el.focus(); el.scrollIntoView({ block: "center" }); })()`,
	);
}

async function typeInto(w: World, text: string): Promise<void> {
	await w.browser.call("Input.insertText", { text });
}

async function fieldValues(w: World): Promise<readonly string[]> {
	return w.browser.evaluate(`[...document.querySelectorAll(${JSON.stringify(FIELD)})].map((el) => el.value)`);
}

/** Focuses the first button in `scope` whose text is exactly `text`. */
async function focusButton(w: World, scope: string, text: string): Promise<void> {
	const ok = await w.browser.evaluate<boolean>(`(() => {
		const el = [...document.querySelectorAll(${JSON.stringify(`${scope} button`)})]
			.find((one) => one.textContent.trim() === ${JSON.stringify(text)});
		if (el === undefined) return false;
		el.focus();
		return document.activeElement === el;
	})()`);
	assert.equal(ok, true, `focused the ${text} button`);
}

/** Presses the first button in `scope` whose text is exactly `text`, with a real mouse click. */
async function clickButton(w: World, scope: string, text: string): Promise<void> {
	const at = await w.browser.evaluate<{ x: number; y: number } | null>(
		`(() => {
			const el = [...document.querySelectorAll(${JSON.stringify(`${scope} button`)})]
				.find((one) => one.textContent.trim() === ${JSON.stringify(text)});
			if (el === undefined) return null;
			el.scrollIntoView({ block: "center" });
			const rect = el.getBoundingClientRect();
			return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
		})()`,
	);
	assert.ok(at !== null, `button ${text}`);
	for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
		await w.browser.call("Input.dispatchMouseEvent", {
			type,
			x: at.x,
			y: at.y,
			button: "left",
			clickCount: 1,
		});
}

it("answers in my own words, as written, and the agent is told", { skip: BROWSER_SKIP }, async () => {
	const w = await world();
	try {
		await w.asked();
		await there(w, FIELD);
		await shot(w, "card-light");
		assert.equal(await w.browser.evaluate(`document.querySelector("${SUBMIT}").disabled`), true);
		await w.browser.type(FIELD, "Neither: raw wood,");
		await typeInto(w, '\nwith "two" coats of oil. ');
		await shot(w, "written-light");
		await w.browser.click(SUBMIT);
		const [request] = await w.cards();
		assert.deepEqual(await w.told(request!), {
			request,
			status: "resolved",
			text: 'Neither: raw wood,\nwith "two" coats of oil. ',
		});
		await w.browser.wait(`document.body.textContent.includes("Understood.")`);
		await w.browser.settled("[data-request-settled]");
		await shot(w, "answered-light");
		clean(w);
	} finally {
		await w.close();
	}
});

it("answers with a choice as before", { skip: BROWSER_SKIP }, async () => {
	const w = await world();
	try {
		await w.asked();
		await w.browser.click(`[data-free-answer] [data-coding-answer="${DEFAULT_ASK.choices![0]!}"]`);
		await w.browser.click(SUBMIT);
		const [request] = await w.cards();
		assert.deepEqual(await w.told(request!), {
			request,
			status: "resolved",
			text: DEFAULT_ASK.choices![0]!,
		});
		clean(w);
	} finally {
		await w.close();
	}
});

it(
	"keeps two open questions apart, and Ctrl+Enter and Cmd+Enter send the field they are in",
	{ skip: BROWSER_SKIP },
	async () => {
		const asks: Ask[] = [
			{ question: "Which colour?", choices: ["Green", "Blue"] },
			{ question: "Which size?", choices: ["Small", "Large"] },
		];
		const w = await world({ asks });
		try {
			await w.asked();
			await w.browser.wait(`document.querySelectorAll(${JSON.stringify(FIELD)}).length === 2`);
			await focusIndex(w, FIELD, 0);
			await typeInto(w, "First card");
			await focusIndex(w, FIELD, 1);
			await typeInto(w, "Second card");
			assert.deepEqual(await fieldValues(w), ["First card", "Second card"]);

			await focusIndex(w, FIELD, 0);
			await press(w, "Enter", 13, CTRL);
			await w.browser.wait(`document.querySelectorAll("[data-request-settled]").length === 1`);
			assert.deepEqual(
				(await w.replies()).map((one) => one.text),
				["First card"],
			);
			assert.deepEqual(await fieldValues(w), ["Second card"], "the other field keeps its words");
			assert.equal(await w.inboxOpen(), 1, "the other question stays open");

			await focusIndex(w, FIELD, 0);
			await press(w, "Enter", 13, META);
			await w.browser.wait(`document.querySelectorAll("[data-request-settled]").length === 2`);
			const replies = await w.replies();
			assert.deepEqual(replies.map((one) => one.text).sort(), ["First card", "Second card"]);
			const cards = await w.cards();
			assert.deepEqual(replies.map((one) => one.request).sort(), [...cards].sort());
			assert.ok(replies.every((one) => one.status === "resolved"));
			assert.equal(await w.inboxOpen(), 0);
			clean(w);
		} finally {
			await w.close();
		}
	},
);

it("declines a question", { skip: BROWSER_SKIP }, async () => {
	const w = await world();
	try {
		await w.asked();
		await clickButton(w, "[data-free-answer]", "Decline");
		const [request] = await w.cards();
		const reply = await w.told(request!);
		assert.equal(reply.status, "declined");
		assert.equal(await w.inboxOpen(), 0);
		clean(w);
	} finally {
		await w.close();
	}
});

it("fits a phone in light and dark, and answers in my own words", { skip: BROWSER_SKIP }, async () => {
	const text = "Neither: raw wood, with two coats of oil, and the hinges stay black as they are today.";
	const w = await world({ viewport: PHONE, colorScheme: "light" });
	try {
		await w.asked();
		await w.browser.type(FIELD, text);
		assert.equal(await w.browser.evaluate("document.documentElement.scrollWidth"), PHONE.width);
		await shot(w, "phone-light");
		await w.browser.colorScheme("dark");
		await w.browser.evaluate(PAINTED);
		await shot(w, "phone-dark");
		await w.browser.click(SUBMIT);
		const [request] = await w.cards();
		assert.equal((await w.told(request!)).status, "resolved");
		clean(w);
	} finally {
		await w.close();
	}
});

it("shows the question in Waiting for me and answers it there, dark", { skip: BROWSER_SKIP }, async () => {
	const w = await world({ colorScheme: "dark" });
	try {
		await w.asked();
		await w.browser.type(FIELD, "Raw wood");
		await shot(w, "card-dark");
		await w.browser.click("[data-coding-inbox-entry]");
		await w.browser.wait(`document.querySelector("[data-coding-inbox-row]") !== null`);
		await w.browser.click("[data-coding-inbox-row]");
		await w.browser.wait(`document.querySelector("[data-coding-inbox-detail] ${FIELD}") !== null`);
		assert.equal(
			await w.browser.evaluate(`document.querySelector("[data-coding-inbox-detail] ${FIELD}").value`),
			"Raw wood",
		);
		await w.browser.settled("[data-coding-inbox-detail]");
		await shot(w, "inbox-dark");
		await focusIndex(w, `[data-coding-inbox-detail] ${FIELD}`, 0);
		await press(w, "Enter", 13, CTRL);
		const [request] = await w.cards();
		assert.deepEqual(await w.told(request!), {
			request,
			status: "resolved",
			text: "Raw wood",
		});
		clean(w);
	} finally {
		await w.close();
	}
});

it("goes off with an open card, gives Pi's rule back, and comes back on", { skip: BROWSER_SKIP }, async () => {
	const w = await world({ switchable: true, ownServer: "the owner switches the plugin off and on" });
	try {
		await w.asked();
		await there(w, FIELD);
		const [request] = await w.cards();
		const turn = async (on: boolean) => {
			const { value: runtime } = await w.server.host.registry(ServerRuntime, context);
			const answer = await runtime.plugins.change(
				{ kind: "switch", request: { plugins: ["mirko.free-answer"], on } },
				context,
			);
			assert.notEqual(answer.kind, "refused", JSON.stringify(answer));
		};
		await turn(false);
		await there(w, FIELD, false);
		await w.browser.wait(`document.querySelector("[data-coding-answer]") !== null`);
		await assert.rejects(w.answer(request!, "Written while off"), /Choose one of the offered answers/);
		assert.equal((await w.request(request!)).outcome, null, "the question stays open");
		await turn(true);
		await there(w, FIELD);
		await w.browser.type(FIELD, "Written after turning it back on");
		await w.browser.click(SUBMIT);
		assert.deepEqual(await w.told(request!), {
			request,
			status: "resolved",
			text: "Written after turning it back on",
		});
		clean(w);
	} finally {
		await w.close();
	}
});

it(
	"keeps an open question across a server restart and takes a written answer after it",
	{ skip: BROWSER_SKIP },
	async () => {
		const w = await world({ ownServer: "the server restarts with an open question" });
		try {
			await w.asked();
			await there(w, FIELD);
			const token = await w.browser.evaluate<string | null>(
				`localStorage.getItem(${JSON.stringify(SIGN_IN_STORAGE)})`,
			);
			assert.ok(token !== null && token !== "", "the page was signed in");
			const [request] = await w.cards();
			w.setServer(await w.server.restart(context));
			assert.equal((await w.request(request!)).outcome, null, "the question is still open");
			const origin = w.origin();
			await w.browser.open(`${origin}/_pi-roam/signed-in`);
			await w.browser.evaluate(`localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)}, ${JSON.stringify(token)})`);
			await w.browser.open(`${origin}/at/w/${w.session}`);
			await w.browser.wait(`document.querySelector(${JSON.stringify(FIELD)}) !== null`);
			await w.browser.wait(`document.body.textContent.includes(${JSON.stringify(DEFAULT_ASK.question)})`);
			await w.browser.type(FIELD, "Written after the restart");
			await w.browser.click(SUBMIT);
			assert.deepEqual(await w.told(request!), {
				request,
				status: "resolved",
				text: "Written after the restart",
			});
			assert.deepEqual(w.server.errors, []);
			assert.deepEqual(w.server.pageErrors, []);
		} finally {
			await w.close();
		}
	},
);

it(
	"fires the alerts alert for a question that has the field, and nothing clashes",
	{ skip: BROWSER_SKIP },
	async () => {
		const service = await pushService();
		const phone = testBrowser(service, "/phone", "Chrome · Android");
		const folder = await mkdtemp(join(tmpdir(), "free-answer-alerts-"));
		const free = join(folder, "free-answer");
		await cp(fileURLToPath(new URL("../plugin/", import.meta.url)), free, { recursive: true });
		const copied = await copiedAlerts(folder);
		let w: World | undefined;
		try {
			w = await world({
				plugins: [free, copied.alerts, copied.fakePush],
				ownServer: "with the alerts plugin beside it",
				idleMs: 60_000,
			});
			// As a browser signed in for real does, so the device is not forgotten as a signed-out one.
			await withRealSignIn(w, async (ctx) => {
				const alerts = await ctx.get(Alerts, {});
				await alerts.key({}, ctx);
				await alerts.add(phone.device, ctx);
			});
			await w.send();
			const [request] = await w.cards();
			await poll(() => phone.alerts().length >= 1);
			const alert = phone.alerts()[0]!;
			assert.equal(alert.title, "Gate");
			assert.match(alert.body ?? "", /Has a question: Which colour for the garden gate\?/);
			await w.page.open(`/at/w/${w.session}`);
			await there(w, FIELD);
			await w.browser.type(FIELD, "Green, please");
			await w.browser.click(SUBMIT);
			assert.deepEqual(await w.told(request!), {
				request,
				status: "resolved",
				text: "Green, please",
			});
			clean(w);
		} finally {
			await w?.close();
			await service.close();
			await rm(folder, { recursive: true, force: true });
		}
	},
);

/** A client holding a real sign-in of the sign-in plugin, as a browser page does. */
async function withRealSignIn<T>(w: World, run: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	const { token } = await w.server.host.root(
		async (ctx) =>
			(await ctx.get(SignIns, {})).issue(
				{
					person: w.page.as.person,
					name: w.page.as.name,
					provider: "test",
					subject: w.page.as.person,
					label: "free-answer test",
					kind: "browser",
				},
				ctx,
			),
		context,
	);
	const socket = new WebSocket(`ws://127.0.0.1:${w.server.port}/chord`, {
		headers: { authorization: `Bearer ${token}` },
	});
	const client = createHost<PiRoamPrincipal>({ onError: () => {} });
	client.connect(webSocketLink(socket), { principal: { kind: "server" } }, context);
	try {
		await client.load([], context);
		return await client.root(run, context);
	} finally {
		await client.close(context);
	}
}

it(
	"sends with Ctrl+Enter from a focused choice and on a question without choices, and not from Decline",
	{ skip: BROWSER_SKIP },
	async () => {
		const asks: Ask[] = [
			{ question: "What name for the gate?", why: "The sign is painted today." },
			{ question: "Which colour?", choices: ["Green", "Blue"] },
		];
		const w = await world({ asks });
		try {
			await w.asked();
			await w.browser.wait(`document.querySelectorAll("form").length >= 2`);
			const [noChoices, withChoices] = await w.cards();
			assert.equal(await w.browser.evaluate(`document.querySelectorAll("[data-free-answer]").length`), 1);
			await w.browser.wait(`document.querySelector("form:not([data-free-answer]) textarea") !== null`);
			await w.browser.type("form:not([data-free-answer]) textarea", "Oak");
			// Pi's own form has its Decline focused: the shortcut must neither send nor press it.
			await focusButton(w, "form:not([data-free-answer])", "Decline");
			await press(w, "Enter", 13, CTRL);
			await w.browser.evaluate(PAINTED);
			assert.equal((await w.request(noChoices!)).outcome, null, "Ctrl+Enter on Decline sends nothing");
			await focusIndex(w, "form:not([data-free-answer]) textarea", 0);
			await press(w, "Enter", 13, CTRL);
			await w.browser.wait(`document.querySelectorAll("[data-request-settled]").length === 1`);
			assert.deepEqual(await w.told(noChoices!), {
				request: noChoices,
				status: "resolved",
				text: "Oak",
			});

			await w.browser.click(`[data-free-answer] [data-coding-answer="${asks[1]!.choices![0]!}"]`);
			await w.browser.evaluate(`document.querySelector("[data-free-answer] [data-coding-answer]").focus()`);
			assert.equal(
				await w.browser.evaluate(`document.activeElement.matches("[data-free-answer] [data-coding-answer]")`),
				true,
				"a choice has the focus",
			);
			await press(w, "Enter", 13, META);
			await w.browser.wait(`document.querySelectorAll("[data-request-settled]").length === 2`);
			assert.deepEqual(await w.told(withChoices!), {
				request: withChoices,
				status: "resolved",
				text: asks[1]!.choices![0]!,
			});
			clean(w);
		} finally {
			await w.close();
		}
	},
);

it("sends once from a focused Submit, and a focused Decline sends no answer", { skip: BROWSER_SKIP }, async () => {
	const w = await world();
	try {
		await w.asked();
		await w.browser.type(FIELD, "Neither: raw wood");
		await focusButton(w, "[data-free-answer]", "Decline");
		await press(w, "Enter", 13, CTRL);
		await w.browser.evaluate(PAINTED);
		const [request] = await w.cards();
		assert.equal((await w.request(request!)).outcome, null, "a focused Decline sends no answer");
		assert.equal(await w.inboxOpen(), 1, "and the shortcut does not press it");

		await focusButton(w, "[data-free-answer]", "Submit");
		await press(w, "Enter", 13, CTRL);
		await w.browser.wait(`document.querySelectorAll("[data-request-settled]").length === 1`);
		assert.deepEqual(await w.told(request!), {
			request,
			status: "resolved",
			text: "Neither: raw wood",
		});
		assert.equal((await w.replies()).length, 1, "one reply, not two");
		clean(w);
	} finally {
		await w.close();
	}
});

it("sends nothing with an empty answer, and says why", { skip: BROWSER_SKIP }, async () => {
	const asks: Ask[] = [
		{ question: "What name for the gate?", why: "The sign is painted today." },
		{ question: "Which colour?", choices: ["Green", "Blue"] },
	];
	const w = await world({ asks });
	try {
		await w.asked();
		await w.browser.wait(`document.querySelector("form:not([data-free-answer]) textarea") !== null`);
		const [noChoices, withChoices] = await w.cards();
		await focusIndex(w, "form:not([data-free-answer]) textarea", 0);
		await press(w, "Enter", 13, CTRL);
		await w.browser.evaluate(PAINTED);
		assert.equal((await w.request(noChoices!)).outcome, null, "an empty answer is not sent");
		assert.equal(
			await w.browser.evaluate(`document.querySelector("form:not([data-free-answer]) [role=alert]") !== null`),
			true,
			"Pi's form says what is wrong",
		);
		await w.browser.type("form:not([data-free-answer]) textarea", "   ");
		await press(w, "Enter", 13, CTRL);
		await w.browser.evaluate(PAINTED);
		assert.equal((await w.request(noChoices!)).outcome, null, "spaces are not an answer");

		await focusIndex(w, FIELD, 0);
		await press(w, "Enter", 13, CTRL);
		await w.browser.evaluate(PAINTED);
		assert.equal((await w.request(withChoices!)).outcome, null, "nothing marked sends no answer");
		assert.equal(
			await w.browser.evaluate(`document.querySelector("[data-free-answer] [role=alert]") !== null`),
			true,
			"the field's form says what is wrong",
		);
		clean(w);
	} finally {
		await w.close();
	}
});

it("stays quiet while an input method composes and when the key repeats", { skip: BROWSER_SKIP }, async () => {
	const w = await world();
	try {
		await w.asked();
		await w.browser.type(FIELD, "Composed answer");
		const [request] = await w.cards();
		const composing = await w.browser.evaluate<boolean>(
			`(() => {
				const el = document.querySelector(${JSON.stringify(FIELD)});
				el.focus();
				const event = new KeyboardEvent("keydown", {
					key: "Enter",
					code: "Enter",
					ctrlKey: true,
					isComposing: true,
					bubbles: true,
					cancelable: true,
				});
				el.dispatchEvent(event);
				return event.defaultPrevented;
			})()`,
		);
		await w.browser.evaluate(PAINTED);
		assert.equal(composing, false, "a composing key was left to the input method");
		assert.equal((await w.request(request!)).outcome, null, "composing Ctrl+Enter sends nothing");

		const composing229 = await w.browser.evaluate<boolean>(
			`(() => {
				const el = document.querySelector(${JSON.stringify(FIELD)});
				el.focus();
				const event = new KeyboardEvent("keydown", {
					key: "Enter",
					code: "Enter",
					ctrlKey: true,
					bubbles: true,
					cancelable: true,
				});
				Object.defineProperty(event, "keyCode", { value: 229 });
				el.dispatchEvent(event);
				return event.defaultPrevented;
			})()`,
		);
		await w.browser.evaluate(PAINTED);
		assert.equal(composing229, false, "key 229 was left to the input method");
		assert.equal((await w.request(request!)).outcome, null, "key 229 sends nothing");

		const repeated = await w.browser.evaluate<boolean>(
			`(() => {
				const el = document.querySelector(${JSON.stringify(FIELD)});
				el.focus();
				const event = new KeyboardEvent("keydown", {
					key: "Enter",
					code: "Enter",
					ctrlKey: true,
					repeat: true,
					bubbles: true,
					cancelable: true,
				});
				el.dispatchEvent(event);
				return event.defaultPrevented;
			})()`,
		);
		await w.browser.evaluate(PAINTED);
		assert.equal(repeated, false, "a repeated key was ignored");
		assert.equal((await w.request(request!)).outcome, null, "a repeated Ctrl+Enter sends nothing");

		await focusIndex(w, FIELD, 0);
		await press(w, "Enter", 13, CTRL);
		await w.browser.wait(`document.querySelectorAll("[data-request-settled]").length === 1`);
		assert.deepEqual(await w.told(request!), {
			request,
			status: "resolved",
			text: "Composed answer",
		});
		clean(w);
	} finally {
		await w.close();
	}
});

async function poll(done: () => boolean | Promise<boolean>): Promise<void> {
	for (let tries = 0; tries < 500; tries++) {
		if (await done()) return;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	assert.fail("nothing came");
}
