// Page stand-in tests for powerpack.tasks auto-open: what counts as a new session, opening it once without focus,
// leaving old sessions alone, the narrow viewport, the off switch, and the Preferences row.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type SessionId, uuidv7 } from "@earendil-works/pi-roam/v1";
import { ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { slotOf } from "@earendil-works/pi-roam/v1/web";
import { type SessionSide, SessionSideProvider } from "@earendil-works/pi-roam/v1/web/transcript";
import {
	AUTO_OPEN_FRESH_MS,
	AutoOpen,
	AutoOpened,
	autoOpenAction,
	sessionCreatedAt,
	TasksAutoOpen,
	TasksPreferencesSection,
} from "../auto-open.tsx";
import { TasksPane } from "../contract.web.ts";
import tasksWeb from "../web.tsx";

const pi = ids.workspace("pi");
const conversation = ids.conversation("1");

/** A session id of the form UUIDv7 made at `ms` (its first 48 bits are the time). */
function uuidAt(ms: number): SessionId {
	const hex = ms.toString(16).padStart(12, "0").slice(-12);
	return ids.session(`${hex.slice(0, 8)}-${hex.slice(8, 12)}-7000-8000-000000000000`);
}

type Opened = { readonly page: PageStandIns; readonly calls: unknown[][] };

let opened: Opened | undefined;

afterEach(async () => {
	const current = opened;
	opened = undefined;
	if (current !== undefined) await current.page.close(context);
});

async function openAuto(options: { readonly narrow?: boolean } = {}): Promise<Opened> {
	const calls: unknown[][] = [];
	const page = await pageStandIns(
		{
			tree: { workspace: pi, kind: ids.kind("pi.things.pi"), name: "Root", things: [] },
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "powerpack.tasks", facet: tasksWeb }],
			viewport: options.narrow ? PHONE : undefined,
			address: "/",
		},
		context,
	);
	opened = { page, calls };
	return opened;
}

function fakeSide(calls: unknown[][]): SessionSide {
	return {
		area: "test-area",
		open: (...args: unknown[]) => {
			calls.push(args);
		},
	} as unknown as SessionSide;
}

function composerAt(session: SessionId | undefined) {
	return {
		where: { workspace: pi, ...(session === undefined ? {} : { session, conversation }) },
		insert: () => {},
		focus: () => {},
	};
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits up to `timeout` ms for `check` to pass, failing with its error instead of hanging. */
async function until(check: () => void, timeout = 5_000): Promise<void> {
	const start = Date.now();
	for (;;) {
		try {
			check();
			return;
		} catch (error) {
			if (Date.now() - start > timeout) throw error;
			await wait(20);
		}
	}
}

describe("powerpack.tasks auto-open", () => {
	it("reads a session's creation time from its UUIDv7 id, and treats other ids as old", () => {
		assert.equal(sessionCreatedAt(uuidAt(1_700_000_000_000)), 1_700_000_000_000);
		const now = Date.now();
		const made = sessionCreatedAt(uuidv7());
		assert.equal(typeof made, "number");
		assert.ok(made! >= now - 5_000 && made! <= now + 1_000, `within a moment of now (${made})`);
		assert.equal(sessionCreatedAt(ids.session("s1")), undefined, "a session id of a test's own is old");
		assert.equal(sessionCreatedAt("550e8400-e29b-41d4-a716-446655440000"), undefined, "a UUIDv4 is old");
		assert.equal(sessionCreatedAt("not-a-uuid"), undefined);
	});

	it("decides init, open, mark or nothing from the switch, width, mark, age and other views", () => {
		const base = {
			on: true,
			narrow: false,
			done: false,
			since: 1_000_000,
			createdAt: 2_000_000,
			now: 3_000_000,
			hasOtherView: false,
		};
		assert.equal(autoOpenAction({ ...base, since: null }), "init", "a first run starts the point, even turned off");
		assert.equal(autoOpenAction({ ...base, since: null, on: false }), "init");
		assert.equal(autoOpenAction(base), "open");
		assert.equal(autoOpenAction({ ...base, hasOtherView: true }), "mark", "another pane open is left alone");
		assert.equal(autoOpenAction({ ...base, narrow: true }), "mark", "a phone marks it handled");
		assert.equal(autoOpenAction({ ...base, narrow: true, hasOtherView: true }), "mark");
		assert.equal(autoOpenAction({ ...base, on: false }), "none");
		assert.equal(autoOpenAction({ ...base, done: true }), "none", "handled once");
		assert.equal(autoOpenAction({ ...base, createdAt: 1_000_000 }), "none", "made at the point is old");
		assert.equal(autoOpenAction({ ...base, createdAt: 999_999 }), "none");
		assert.equal(autoOpenAction({ ...base, createdAt: undefined }), "none", "unknown ids are old");
		assert.equal(
			autoOpenAction({
				...base,
				since: base.now - AUTO_OPEN_FRESH_MS - 10,
				createdAt: base.now - AUTO_OPEN_FRESH_MS,
			}),
			"open",
			"exactly within the freshness limit",
		);
		assert.equal(
			autoOpenAction({
				...base,
				since: base.now - AUTO_OPEN_FRESH_MS - 10,
				createdAt: base.now - AUTO_OPEN_FRESH_MS - 1,
			}),
			"none",
			"stale sessions stay as they are",
		);
	});

	it("opens the Tasks pane once for a new session, without focus, and marks it handled", async () => {
		const { page, calls } = await openAuto();
		const session = uuidAt(Date.now());
		slotOf(page.host, AutoOpen).set({ on: true, since: Date.now() - 60_000 });
		const side = fakeSide(calls);
		page.render(
			<SessionSideProvider value={side}>
				<TasksAutoOpen {...composerAt(session)} />
			</SessionSideProvider>,
		);
		await until(() => assert.equal(calls.length, 1));
		assert.equal(calls[0]?.[0], TasksPane);
		assert.equal(calls[0]?.[1], undefined);
		assert.deepEqual(calls[0]?.[2], { focus: false });
		assert.equal(slotOf(page.host, AutoOpened, session).read(), true, "marked handled");
		page.render(null);
		page.render(
			<SessionSideProvider value={side}>
				<TasksAutoOpen {...composerAt(session)} />
			</SessionSideProvider>,
		);
		await wait(100);
		assert.equal(calls.length, 1, "never opens again in the same session");
		assert.deepEqual(page.errors, []);
	});

	it("does not open a session older than the freshness limit", async () => {
		const { page, calls } = await openAuto();
		const stale = uuidAt(Date.now() - AUTO_OPEN_FRESH_MS - 60_000);
		slotOf(page.host, AutoOpen).set({ on: true, since: Date.now() - AUTO_OPEN_FRESH_MS - 120_000 });
		page.render(
			<SessionSideProvider value={fakeSide(calls)}>
				<TasksAutoOpen {...composerAt(stale)} />
			</SessionSideProvider>,
		);
		await wait(150);
		assert.equal(calls.length, 0, "a stale session is left alone");
		assert.equal(slotOf(page.host, AutoOpened, stale).read(), false);
		assert.deepEqual(page.errors, []);
	});

	it("records the starting point on first run, leaves older sessions alone and opens a later one", async () => {
		const { page, calls } = await openAuto();
		const old = uuidAt(Date.now() - 600_000);
		const side = fakeSide(calls);
		const auto = slotOf(page.host, AutoOpen);
		assert.equal(auto.read().since, null, "no starting point yet");
		page.render(
			<SessionSideProvider value={side}>
				<TasksAutoOpen {...composerAt(old)} />
			</SessionSideProvider>,
		);
		await until(() => assert.equal(typeof auto.read().since, "number"));
		const since = auto.read().since!;
		assert.ok(since > sessionCreatedAt(old)!, "the existing session is older than the point");
		await wait(100);
		assert.equal(calls.length, 0, "an existing session is left alone");
		assert.equal(slotOf(page.host, AutoOpened, old).read(), false, "not marked handled");

		page.render(null);
		const later = uuidAt(since + 1_000);
		page.render(
			<SessionSideProvider value={side}>
				<TasksAutoOpen {...composerAt(later)} />
			</SessionSideProvider>,
		);
		await until(() => assert.equal(calls.length, 1));
		assert.equal(slotOf(page.host, AutoOpened, later).read(), true);

		page.render(null);
		page.render(
			<SessionSideProvider value={side}>
				<TasksAutoOpen {...composerAt(ids.session("s1"))} />
			</SessionSideProvider>,
		);
		await wait(100);
		assert.equal(calls.length, 1, "an id of another form is treated as old");
		assert.deepEqual(page.errors, []);
	});

	it("records the starting point on a start screen without a session, and opens nothing there", async () => {
		const { page, calls } = await openAuto();
		slotOf(page.host, AutoOpen);
		const side = fakeSide(calls);
		page.render(
			<SessionSideProvider value={side}>
				<TasksAutoOpen {...composerAt(undefined)} />
			</SessionSideProvider>,
		);
		await until(() => assert.equal(typeof slotOf(page.host, AutoOpen).read().since, "number"));
		await wait(100);
		assert.equal(calls.length, 0);
		assert.deepEqual(page.errors, []);
	});

	it("does not open on a narrow viewport, when turned off, or when already handled", async () => {
		const narrow = await openAuto({ narrow: true });
		const session = uuidAt(Date.now());
		slotOf(narrow.page.host, AutoOpen).set({ on: true, since: Date.now() - 60_000 });
		narrow.page.render(
			<SessionSideProvider value={fakeSide(narrow.calls)}>
				<TasksAutoOpen {...composerAt(session)} />
			</SessionSideProvider>,
		);
		await wait(150);
		assert.equal(narrow.calls.length, 0, "no pane on a phone");
		assert.equal(slotOf(narrow.page.host, AutoOpened, session).read(), true, "marked handled on a phone");
		assert.deepEqual(narrow.page.errors, []);
		await narrow.page.close(context);
		opened = undefined;

		const off = await openAuto();
		const offSession = uuidAt(Date.now());
		slotOf(off.page.host, AutoOpen).set({ on: false, since: Date.now() - 60_000 });
		off.page.render(
			<SessionSideProvider value={fakeSide(off.calls)}>
				<TasksAutoOpen {...composerAt(offSession)} />
			</SessionSideProvider>,
		);
		await wait(150);
		assert.equal(off.calls.length, 0, "no pane when switched off");
		assert.equal(slotOf(off.page.host, AutoOpened, offSession).read(), false, "not marked handled while off");
		assert.deepEqual(off.page.errors, []);
		await off.page.close(context);
		opened = undefined;

		const done = await openAuto();
		const doneSession = uuidAt(Date.now());
		slotOf(done.page.host, AutoOpen).set({ on: true, since: Date.now() - 60_000 });
		slotOf(done.page.host, AutoOpened, doneSession).set(true);
		done.page.render(
			<SessionSideProvider value={fakeSide(done.calls)}>
				<TasksAutoOpen {...composerAt(doneSession)} />
			</SessionSideProvider>,
		);
		await wait(150);
		assert.equal(done.calls.length, 0, "a session already handled is not reopened");
		assert.deepEqual(done.page.errors, []);
	});

	it("does nothing outside a session area, without marking the session", async () => {
		const { page, calls } = await openAuto();
		const session = uuidAt(Date.now());
		slotOf(page.host, AutoOpen).set({ on: true, since: Date.now() - 60_000 });
		page.render(<TasksAutoOpen {...composerAt(session)} />);
		await wait(150);
		assert.equal(calls.length, 0);
		assert.equal(slotOf(page.host, AutoOpened, session).read(), false, "a session view with no side stays new");
		assert.deepEqual(page.errors, []);
	});

	it("switches auto-open off and on from the Preferences row, starting afresh when turned on", async () => {
		const { page } = await openAuto();
		slotOf(page.host, AutoOpen).set({ on: false, since: 12_345 });
		page.render(<TasksPreferencesSection />);
		let toggle: Element | null = null;
		await until(() => {
			toggle = document.querySelector("[data-tasks-auto-open-switch]");
			assert.notEqual(toggle, null, "the Preferences row draws its switch");
		});
		assert.equal(page.screen.getByRole("switch").getAttribute("aria-labelledby") !== null, true);
		assert.match(page.screen.getByText("Open Tasks in new sessions").textContent ?? "", /Open Tasks in new sessions/);
		const checked = () => toggle!.getAttribute("aria-checked") === "true";
		await until(() => assert.equal(checked(), false, "reads the stored off value"));
		const before = Date.now();
		await page.user.click(toggle!);
		await until(() => {
			const now = slotOf(page.host, AutoOpen).read();
			assert.equal(now.on, true);
			assert.ok(
				typeof now.since === "number" && now.since >= before && now.since <= Date.now(),
				"turning on starts from now",
			);
			assert.notEqual(now.since, 12_345, "old sessions stay as they are");
		});
		await until(() => assert.equal(checked(), true));
		const sinceOn = slotOf(page.host, AutoOpen).read().since;
		await page.user.click(toggle!);
		await until(() => assert.deepEqual(slotOf(page.host, AutoOpen).read(), { on: false, since: sinceOn }));
		await until(() => assert.equal(checked(), false));
		assert.deepEqual(page.errors, []);
	});
});
