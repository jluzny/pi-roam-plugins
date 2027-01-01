// The server side on a real Pi: a session's worker asks with the `ask` tool, and the person's answer through Pi's own
// Request contract settles it and reaches the asking agent. No page is opened here; the browser test covers the form.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type FolderPath,
	type PiRoamPrincipal,
	Request,
	type RequestId,
	RequestInbox,
	type SessionId,
	sessionOf,
	until,
	uuidv7,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner as machineOwner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { FreeAnswers } from "../plugin/own.ts";
import { type Ask, askCode, cardsIn, mainOf, ROOT, replyIn } from "./helpers.ts";

let t: TestServer;
let folder: FolderPath;
let owner: PagePerson;
let home: Awaited<ReturnType<typeof makeWorkspace>>["workspace"];
let named = 0;

beforeEach(async () => {
	folder = ids.folder(await mkdtemp(join(tmpdir(), "free-answer-server-")));
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
	home = await asServer(async (ctx) => {
		const things = await ctx.get(Things, {});
		const by = { kind: "person", person: owner.person } as const;
		return (
			await makeWorkspace(
				things,
				Project,
				{ workspace: await things.pi({}, ctx), name: "Garden", input: { folder }, by },
				ctx,
			)
		).workspace;
	});
});

afterEach(async () => {
	await t?.close(context);
	await rm(folder, { recursive: true, force: true });
});

it("takes a written answer and a choice, and tells the asking agent", async () => {
	const colour = await asked([{ question: "Which colour?", choices: ["Green", "Blue"] }]);
	const size = await asked([{ question: "Which size?", choices: ["Small", "Large"] }]);
	await answer(colour.session, colour.cards[0]!, "Neither: raw wood");
	await answer(size.session, size.cards[0]!, "Large");
	assert.deepEqual(await reply(colour.session, colour.cards[0]!), {
		request: colour.cards[0],
		status: "resolved",
		text: "Neither: raw wood",
	});
	assert.deepEqual(await reply(size.session, size.cards[0]!), {
		request: size.cards[0],
		status: "resolved",
		text: "Large",
	});
});

it("declines a question", async () => {
	const one = await asked([{ question: "Which colour?", choices: ["Green", "Blue"] }]);
	await as(owner, async (ctx) => (await ctx.get(Request, { request: one.cards[0]! as RequestId })).decline!({}, ctx));
	assert.equal((await reply(one.session, one.cards[0]!)).status, "declined");
	assert.equal(await inboxOpen(), 0);
});

it("keeps two open questions apart and settles only the answered one", async () => {
	const asks: Ask[] = [
		{ question: "Which colour?", choices: ["Green", "Blue"] },
		{ question: "Which size?", choices: ["Small", "Large"] },
	];
	const one = await asked(asks);
	assert.equal(one.cards.length, 2);
	const [first, second] = one.cards as [string, string];
	assert.equal((await readRequest(first)).outcome, null);
	assert.equal((await readRequest(second)).outcome, null);
	await answer(one.session, first, "First, in my own words");
	assert.deepEqual(await reply(one.session, first), {
		request: first,
		status: "resolved",
		text: "First, in my own words",
	});
	assert.equal((await readRequest(first)).outcome?.kind, "resolved");
	assert.equal((await readRequest(second)).outcome, null, "the other question stays open");
	assert.deepEqual(await inboxIds(), [second]);
	await answer(one.session, second, "Small");
	assert.deepEqual(await reply(one.session, second), {
		request: second,
		status: "resolved",
		text: "Small",
	});
	assert.equal(await inboxOpen(), 0);
});

it("takes a written answer to a question open before a server restart", async () => {
	const one = await asked([{ question: "Which colour?", choices: ["Green", "Blue"] }]);
	const request = one.cards[0]!;
	t = await t.restart(context);
	await activate();
	await answer(one.session, request, "Written after the restart");
	assert.deepEqual(await reply(one.session, request), {
		request,
		status: "resolved",
		text: "Written after the restart",
	});
});

function asServer<T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return t.host.root(fn, context);
}

async function as<T>(who: PagePerson, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return (await t.client(who, context)).root(fn, context);
}

/** Makes a session whose agent asks every ask in one turn, sends it, and waits for the cards. */
async function asked(asks: readonly Ask[]): Promise<{ session: SessionId; cards: readonly string[] }> {
	await activate();
	const provider = await testModelProvider(
		t,
		{
			workspace: home,
			by: owner,
			script: [callAnswer("codemode", { code: askCode(asks) }), "I asked you.", "Understood."],
		},
		context,
	);
	const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
	const session = await asServer(async (ctx) =>
		sessionOf(
			(
				await makeWorkspace(
					await ctx.get(Things, {}),
					SessionWorkspace,
					{
						workspace: home,
						name: `Ask ${++named}`,
						input: { model },
						by: { kind: "person", person: owner.person },
					},
					ctx,
				)
			).workspace,
		),
	);
	await as(owner, async (ctx) => {
		const feed = await mainOf(session, ctx);
		await withTicks(feed, "send")!.submit({ parts: ["Go."], whenBusy: "steer", requestId: uuidv7() }, ctx);
	});
	const cards = await as(owner, (ctx) => cardsIn(session, ctx, asks.length));
	return { session, cards };
}

function answer(session: SessionId, request: string, text: string): Promise<unknown> {
	void session;
	return as(owner, async (ctx) =>
		(await ctx.get(Request, { request: request as RequestId })).answer!({ answer: { text } }, ctx),
	);
}

function readRequest(request: string) {
	return as(owner, async (ctx) => {
		const ref = await ctx.get(Request, { request: request as RequestId });
		return ref.read!({}, ctx);
	});
}

function reply(session: SessionId, request: string) {
	return as(owner, (ctx) => replyIn(session, ctx, request));
}

async function inboxIds(): Promise<readonly string[]> {
	return as(owner, async (ctx) => {
		const inbox = await ctx.get(RequestInbox, {});
		return (await inbox.actionablePage({ limit: 100 }, ctx)).rows.map((row) => row.request);
	});
}

function inboxOpen(): Promise<number> {
	return as(owner, async (ctx) => {
		const inbox = await ctx.get(RequestInbox, {});
		return inbox.count({}, ctx);
	});
}

/** A page holds this plugin's state, which turns its server wrap on; do the same before answering without a page. */
async function activate(): Promise<void> {
	await as(owner, async (ctx) => {
		const free = await ctx.get(FreeAnswers, {});
		await until(free.taken, (taken) => taken === true, within("the question's wrap", ctx));
	});
}
