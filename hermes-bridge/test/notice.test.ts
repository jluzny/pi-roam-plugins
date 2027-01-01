// The waiting notice (`docs/design.md` §2, "The waiting notice"): a change that starts waiting for approval puts one
// notice request in the Inbox of the people who may approve there, and it clears when nothing at the place waits
// any more.
// A server test with the in-memory backend behind the test switch: the notice is raised by the server when a change
// is written as waiting (any path: an agent's tool, a review, a provider tool), it names no memory or skill text,
// viewers and people without Edit there get none, a second waiting change gives no second notice, a later batch
// gives a new one, and a restart neither duplicates nor loses it.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { RequestId, RequestView, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { BACKGROUND_CONTEXT as context, Request, RequestInbox, sessionOf, until } from "@earendil-works/pi-roam/v1";
import { owner, type PagePerson, person, type TestServer, type TestThings } from "@earendil-works/pi-roam/v1/testing";
import type { Change, SettingsId } from "../plugin/contract.ts";
import { NoticeState, WaitingNotice } from "../plugin/notice.ts";
import {
	asPrincipal,
	type ControlledBackend,
	controlledBackend,
	holdSettings,
	installBackend,
	makePlace,
	makeSettings,
	startServer,
	thingsOf,
	waitFor,
	workerCall,
} from "./server-util.ts";

describe("the waiting notice", () => {
	let server: TestServer;
	let things: TestThings;
	let backend: ControlledBackend;
	let admin: PagePerson;
	let counter = 0;

	before(async () => {
		backend = controlledBackend();
		installBackend(backend.backend);
		server = await startServer(context);
		things = await thingsOf(server, context);
		admin = await owner(server, context);
	});

	after(async () => {
		await server?.close(context);
	});

	function uniqueName(prefix: string): string {
		counter += 1;
		return `${prefix} ${counter}`;
	}
	async function place(name: string): Promise<WorkspaceId> {
		return await makePlace(things, context, things.pi, name);
	}
	async function settings(workspace: WorkspaceId, input: Record<string, unknown> = {}): Promise<SettingsId> {
		return await makeSettings(things, context, workspace, input);
	}
	async function editorIn(workspace: WorkspaceId): Promise<PagePerson> {
		return await person(server, { name: uniqueName("Ed"), in: [workspace], role: "editor" }, context);
	}
	async function viewerIn(workspace: WorkspaceId): Promise<PagePerson> {
		return await person(server, { name: uniqueName("View"), in: [workspace], role: "viewer" }, context);
	}
	/** A person with no role at the place at all. */
	async function outsider(name: string): Promise<PagePerson> {
		return await person(server, { name: uniqueName(name), in: [], role: "viewer" }, context);
	}
	/** A memory change from a session that works at `ws`: in "Ask first" it waits for approval, and answers its id. */
	async function waitingChange(
		ws: WorkspaceId,
		toolCall: string,
		text: string,
		origin: "agent" | "review" = "agent",
	): Promise<string> {
		const answer = (await workerCall(server, sessionOf(ws), context, (remote, call) =>
			remote.memoryChange(
				{ conversation: "c1", toolCall, origin, target: "memory", changes: [{ do: "add", text }] },
				call,
			),
		)) as { ok: boolean; kind?: string; id?: string };
		assert.equal(answer.ok, true);
		assert.equal(answer.kind, "waiting");
		return answer.id!;
	}
	/** The change rows of `thing`, as its editor reads them. */
	async function changesOf(ws: WorkspaceId, thing: SettingsId, who: PagePerson): Promise<readonly Change[]> {
		return await holdSettings(server, who, ws, thing, context, async (ref, call) => [
			...(await until(ref.changes!, (value) => value !== undefined, call)),
		]);
	}
	/** The notice requests open in `who`'s Inbox (the Inbox's actionable page, as the page reads it). */
	async function noticesOf(who: PagePerson): Promise<readonly RequestView[]> {
		return await asPrincipal(server, who, context, async (call) => {
			const inbox = await call.get(RequestInbox, {});
			try {
				const page = await inbox.actionablePage({ limit: 50 }, call);
				return page.rows.filter((row) => row.type === WaitingNotice.name);
			} finally {
				inbox.release();
			}
		});
	}
	/** The number of all requests in `who`'s Inbox, whatever their type. */
	async function inboxCount(who: PagePerson): Promise<number> {
		return await asPrincipal(server, who, context, async (call) => {
			const inbox = await call.get(RequestInbox, {});
			try {
				return await inbox.count({}, call);
			} finally {
				inbox.release();
			}
		});
	}
	/** The notices for `thing` in `who`'s Inbox. */
	async function noticesFor(who: PagePerson, thing: SettingsId): Promise<readonly RequestView[]> {
		return (await noticesOf(who)).filter((row) => (row.input as { thing?: string }).thing === thing);
	}
	/** The notice for `thing` in `who`'s Inbox, once it is there. */
	async function noticeFor(who: PagePerson, thing: SettingsId): Promise<RequestView> {
		const rows = await waitFor(
			() => noticesFor(who, thing),
			(found) => found.length > 0,
			"the waiting notice",
		);
		return rows[0]!;
	}
	/** What the server tells the page: the open notice request to close ("" while a change waits or none is open). */
	async function closingOf(who: PagePerson, thing: SettingsId): Promise<string> {
		return await asPrincipal(server, who, context, async (call) => {
			const ref = await call.get(NoticeState, { thing });
			try {
				return (await until(ref.closing!, (value) => typeof value === "string", call)) ?? "";
			} finally {
				ref.release();
			}
		});
	}
	/** Turns the bridge of the place off or on again (same profile). */
	async function setBridge(ws: WorkspaceId, thing: SettingsId, who: PagePerson, on: boolean): Promise<void> {
		await holdSettings(server, who, ws, thing, context, async (ref, call) => {
			await ref.set!({ backend: on ? "hermes" : "off" }, call);
		});
	}
	/** What the page does when nothing waits any more: the person answers the notice (no approval, only the notice). */
	async function closeNotice(who: PagePerson, request: RequestId): Promise<void> {
		await asPrincipal(server, who, context, async (call) => {
			const ref = await call.get(Request, { request });
			try {
				await ref.answer!({ answer: {} }, call);
			} finally {
				ref.release();
			}
		});
	}

	it("tells the people who may approve there when a change waits, and only them", async () => {
		const ws = await place("notice-editors");
		const thing = await settings(ws, { backend: "hermes", profile: "notice1" });
		const ed = await editorIn(ws);
		const viewer = await viewerIn(ws);
		const nobody = await outsider("Outsider");
		backend.reset();

		await waitingChange(ws, "n1", "notice one remembers the colour blue");
		const notice = await noticeFor(ed, thing);
		// The notice lives at the place and carries nothing of the change's text.
		assert.equal(notice.workspace, ws);
		const shown = `${notice.description} ${notice.why} ${JSON.stringify(notice.input)} ${JSON.stringify(notice.title ?? "")}`;
		assert.ok(!shown.includes("colour blue"), `the notice must carry no change text: ${shown}`);

		// A viewer of the place and a person without a role there see nothing in their Inbox.
		assert.deepEqual(await noticesOf(viewer), []);
		assert.equal(await inboxCount(viewer), 0);
		assert.deepEqual(await noticesOf(nobody), []);
		assert.equal(await inboxCount(nobody), 0);
		// Pi tells the owner only when nobody else may answer there (its own rule for requests): here the place's
		// editor is told, not the owner.
		assert.deepEqual(await noticesFor(admin, thing), []);
	});

	it("gives one notice for several waiting changes and a new one for a later batch", async () => {
		const ws = await place("notice-batch");
		const thing = await settings(ws, { backend: "hermes", profile: "notice2" });
		const ed = await editorIn(ws);

		const first = await waitingChange(ws, "b1", "batch one");
		const one = await noticeFor(ed, thing);
		const second = await waitingChange(ws, "b2", "batch two");
		const third = await waitingChange(ws, "b3", "batch three");
		// Still the one notice, though three changes wait.
		const rows = await noticesFor(ed, thing);
		assert.equal(rows.length, 1);
		assert.equal(rows[0]!.request, one.request);

		// The person approves two and rejects one: nothing waits, so the page closes the notice as the person.
		await holdSettings(server, ed, ws, thing, context, async (ref, call) => {
			await ref.approve!({ id: first }, call);
			await ref.approve!({ id: second }, call);
			await ref.reject!({ id: third }, call);
		});
		await closeNotice(ed, one.request);
		assert.deepEqual(await noticesFor(ed, thing), []);

		// A later change at the same place: a new notice.
		await waitingChange(ws, "b4", "batch four");
		const later = await noticeFor(ed, thing);
		assert.notEqual(later.request, one.request);
	});

	it("keeps the notice across a restart and raises none while one is open", async () => {
		const ws = await place("notice-restart");
		const thing = await settings(ws, { backend: "hermes", profile: "notice3" });
		const ed = await editorIn(ws);
		await waitingChange(ws, "r1", "restart one");
		const notice = await noticeFor(ed, thing);

		server = await server.restart(context);
		things = await thingsOf(server, context);
		const kept = await noticesFor(ed, thing);
		assert.equal(kept.length, 1);
		assert.equal(kept[0]!.request, notice.request);

		// Another waiting change after the restart joins the same notice, rather than raising a second one.
		await waitingChange(ws, "r2", "restart two");
		const after = await noticesFor(ed, thing);
		assert.equal(after.length, 1);
		assert.equal(after[0]!.request, notice.request);
	});

	it("notices a review's and a provider tool's waiting change too", async () => {
		const ws = await place("notice-other-paths");
		const thing = await settings(ws, { backend: "hermes", profile: "notice4" });
		const ed = await editorIn(ws);

		// A review's memory change (an add waits in Ask first).
		const reviewed = await waitingChange(ws, "o1", "review add", "review");
		const notice = await noticeFor(ed, thing);

		// A provider tool that waits (in Ask first every provider tool but `_recall` waits).
		const called = (await workerCall(server, sessionOf(ws), context, (remote, call) =>
			remote.providerCall(
				{ conversation: "c1", toolCall: "o2", origin: "agent", name: "memory_remember", args: { text: "x" } },
				call,
			),
		)) as { ok: boolean; kind?: string };
		assert.equal(called.ok, true);
		assert.equal(called.kind, "waiting");
		const rows = await noticesFor(ed, thing);
		assert.equal(rows.length, 1);
		assert.equal(rows[0]!.request, notice.request);

		// Both changes are on record as waiting, in the change log of the place.
		const changes = await changesOf(ws, thing, ed);
		assert.ok(changes.some((change) => change.id === reviewed && change.status === "waiting"));
	});

	it("closes the notice when its place is removed", async () => {
		// Pi closes the requests living in a removed place (`place-gone`): no notice is left behind in the Inbox.
		const ws = await place("notice-removed");
		const thing = await settings(ws, { backend: "hermes", profile: "notice5" });
		const ed = await editorIn(ws);
		await waitingChange(ws, "g1", "gone place");
		await noticeFor(ed, thing);
		await things.removeWorkspace({ workspace: ws, parent: things.pi }, context);
		const rows = await waitFor(
			() => noticesFor(ed, thing),
			(found) => found.length === 0,
			"the closed notice",
		);
		assert.deepEqual(rows, []);
		assert.equal(await inboxCount(ed), 0);
	});

	it("gives the notice the longest lifetime a request allows, so no waiting change is left unannounced", async () => {
		const day = 24 * 60 * 60 * 1000;
		assert.equal(WaitingNotice.lasts, 90 * day);
		// A notice closed while a change still waits (a person's answer, or its expiry) is raised again.
		const ws = await place("notice-again");
		const thing = await settings(ws, { backend: "hermes", profile: "notice6" });
		const ed = await editorIn(ws);
		await waitingChange(ws, "a1", "still waiting after the notice closed");
		const first = await noticeFor(ed, thing);
		await closeNotice(ed, first.request);
		const again = await waitFor(
			() => noticesFor(ed, thing),
			(found) => found.length === 1 && found[0]!.request !== first.request,
			"the notice raised again",
			25_000,
		);
		assert.equal(again.length, 1);
	});

	it("keeps the notice off while the bridge is off and raises it again when the bridge is back on", async () => {
		const ws = await place("notice-off-on");
		const thing = await settings(ws, { backend: "hermes", profile: "notice7" });
		const ed = await editorIn(ws);
		await waitingChange(ws, "f1", "waits while the bridge is off");
		const first = await noticeFor(ed, thing);
		await setBridge(ws, thing, ed, false);
		await closeNotice(ed, first.request);
		// A wait longer than a sweep: with the bridge off, nothing is raised.
		await new Promise((resolve) => setTimeout(resolve, 6_000));
		assert.deepEqual(await noticesFor(ed, thing), []);
		// The bridge comes back on, and the waiting change is announced again.
		await setBridge(ws, thing, ed, true);
		const again = await noticeFor(ed, thing);
		assert.notEqual(again.request, first.request);
	});

	it("raises the notice at start when a waiting change has none open", async () => {
		const ws = await place("notice-start");
		const thing = await settings(ws, { backend: "hermes", profile: "notice8" });
		const ed = await editorIn(ws);
		await waitingChange(ws, "s1", "still waiting across the restart");
		const first = await noticeFor(ed, thing);
		await closeNotice(ed, first.request);
		server = await server.restart(context);
		things = await thingsOf(server, context);
		const again = await waitFor(
			() => noticesFor(ed, thing),
			(found) => found.length === 1 && found[0]!.request !== first.request,
			"the notice raised at start",
			25_000,
		);
		assert.equal(again.length, 1);
	});

	it("names to the page only the notice the server itself finds stale", async () => {
		const ws = await place("notice-state");
		const thing = await settings(ws, { backend: "hermes", profile: "notice9" });
		const ed = await editorIn(ws);
		const viewer = await viewerIn(ws);
		// Nothing waits and there was never a notice: nothing to close.
		assert.equal(await closingOf(ed, thing), "");
		const id = await waitingChange(ws, "c1", "waiting on purpose");
		const notice = await noticeFor(ed, thing);
		// A change waits: the server names nothing to close, whatever the page still shows.
		assert.equal(await closingOf(ed, thing), "");
		await holdSettings(server, ed, ws, thing, context, async (ref, call) => {
			await ref.reject!({ id }, call);
		});
		// Nothing waits: the server names the notice to close, and the viewer may read the same (it closes nothing).
		await waitFor(
			() => closingOf(ed, thing),
			(closing) => closing === notice.request,
			"the server to name the notice to close",
		);
		assert.equal(await closingOf(viewer, thing), notice.request);
		await closeNotice(ed, notice.request);
		const gone = await waitFor(
			() => closingOf(ed, thing),
			(closing) => closing === "",
			"the notice the server names to be closed",
		);
		assert.equal(gone, "");
	});

	it("keeps the notice a removed settings thing had open, and the server names it to close", async () => {
		const ws = await place("notice-thing-removed");
		const thing = await settings(ws, { backend: "hermes", profile: "notice10" });
		const ed = await editorIn(ws);
		await waitingChange(ws, "x1", "waits before the thing goes");
		const notice = await noticeFor(ed, thing);
		await things.remove({ workspace: ws, thing }, context);
		// The thing is gone: the server asks for the open notice to be closed, and raises none for the removed thing.
		await waitFor(
			() => closingOf(ed, thing),
			(closing) => closing === notice.request,
			"the server to name it",
		);
		await closeNotice(ed, notice.request);
		const gone = await waitFor(
			() => closingOf(ed, thing),
			(closing) => closing === "",
			"the removed thing's notice closed",
		);
		assert.equal(gone, "");
		await new Promise((resolve) => setTimeout(resolve, 6_000));
		assert.deepEqual(await noticesFor(ed, thing), []);
	});
});
