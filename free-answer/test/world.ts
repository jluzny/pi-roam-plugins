// A throwaway Pi with one project and one session whose agent asks real questions, and its page.

import { cp } from "node:fs/promises";
import { join } from "node:path";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	Request,
	type RequestId,
	RequestInbox,
	type SessionId,
	sessionOf,
	until,
	uuidv7,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	DESKTOP,
	ids,
	openPage,
	owner,
	person,
	TEST_MODEL_PROVIDER,
	testModelProvider,
	thingsStore,
	type Viewport,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { type Ask, askCode, cardsIn, mainOf, type Reply, ROOT, replyIn, replyOf, type View } from "./helpers.ts";

export type Scripted = readonly (string | ReturnType<typeof callAnswer>)[];

export const DEFAULT_ASK: Ask = {
	question: "Which colour for the garden gate?",
	choices: ["Green, as the fence", "Dark blue"],
	why: "The paint is ordered tonight.",
};

export type WorldOptions = {
	readonly viewport?: Viewport;
	readonly colorScheme?: "light" | "dark";
	/** Plugins under test besides the test model; defaults to the free-answer plugin. */
	readonly plugins?: readonly string[];
	readonly leaveOut?: readonly string[];
	/** Puts a copy in the Pi's own plugin folder and applies, so the owner can switch it off and on. */
	readonly switchable?: boolean;
	readonly asks?: readonly Ask[];
	/** The agent's scripted messages after its asks. */
	readonly script?: Scripted;
	readonly ownServer?: string;
	readonly allowWarnings?: string;
	readonly idleMs?: number;
};

export type World = Awaited<ReturnType<typeof world>>;

/** An invented person for the screenshots and the tests. */
const PERSON = "Rowan Hale";

export async function world(options: WorldOptions = {}) {
	const asks = options.asks ?? [DEFAULT_ASK];
	const script = options.script ?? [callAnswer("codemode", { code: askCode(asks) }), "I asked you.", "Understood."];
	let project!: WorkspaceId;
	let session!: SessionId;
	const page = await openPage(
		{
			plugins: [...(options.plugins ?? (options.switchable === true ? [] : [ROOT])), TEST_MODEL_PROVIDER],
			...(options.leaveOut === undefined ? {} : { leaveOut: options.leaveOut }),
			viewport: options.viewport ?? DESKTOP,
			colorScheme: options.colorScheme ?? "light",
			as: async (server, ctx) => {
				const store = await thingsStore(server.host, ctx);
				const machine = await owner(server, ctx);
				const by = { kind: "person", person: machine.person } as const;
				project = await store.makeWorkspace(
					{
						kind: Project.name,
						workspace: store.pi,
						name: "Garden",
						input: { folder: ids.folder(server.home) },
						by,
					},
					ctx,
				);
				const provider = await testModelProvider(
					server,
					{ workspace: project, by: machine, script: [...script] },
					ctx,
				);
				const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
				session = sessionOf(
					await store.makeWorkspace(
						{
							kind: SessionWorkspace.name,
							workspace: project,
							name: "Gate",
							input: { model },
							by,
						},
						ctx,
					),
				);
				return await person(server, { name: PERSON, in: [store.pi, project, session], role: "editor" }, ctx);
			},
			...(options.allowWarnings === undefined ? {} : { allowWarnings: options.allowWarnings }),
			...(options.idleMs === undefined ? {} : { idleMs: options.idleMs }),
			ownServer: options.ownServer ?? "it applies, and its question type is wrapped",
		},
		context,
	);
	const { browser } = page;
	let server = page.server;
	const asServer = <T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) => server.host.root(fn, context);
	const asPerson = async <T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>) =>
		(await server.client(page.as, context)).root(fn, context);
	if (options.switchable === true) {
		await cp(ROOT, join(server.userRoot, "free-answer"), {
			recursive: true,
			filter: (path) => !/\/(test|docs)$/.test(path),
		});
		await server.apply(context);
	}
	return {
		page,
		browser,
		get server() {
			return server;
		},
		/** The server to talk to from here on, after a restart. */
		setServer(next: typeof server) {
			server = next;
		},
		origin: () => `http://127.0.0.1:${server.port}`,
		session,
		asServer,
		asPerson,
		/** Sends the person's message that starts the agent's turn, without opening the session. */
		async send(text = "Paint the gate."): Promise<void> {
			await asPerson(async (ctx) => {
				const feed = await mainOf(session, ctx);
				await withTicks(feed, "send")!.submit({ parts: [text], whenBusy: "steer", requestId: uuidv7() }, ctx);
			});
		},
		/** Has the agent ask, and opens the session on its cards. */
		async asked(): Promise<void> {
			await this.send();
			await page.open(`/at/w/${session}`);
			await browser.wait(`document.body.textContent.includes("I asked you.")`);
			const first = asks[0]!;
			if (first.choices === undefined) {
				await browser.wait(`document.querySelector("form textarea") !== null`);
			} else {
				await browser.wait(
					`document.querySelectorAll("[data-free-answer]").length >= ${asks.filter((ask) => ask.choices !== undefined).length}`,
				);
			}
		},
		/** The conversation's request card ids, in order, once all asks are raised. */
		async cards(): Promise<readonly string[]> {
			return asPerson((ctx) => cardsIn(session, ctx, asks.length));
		},
		/** Waits until the agent is told how `request` settled. */
		async told(request: string): Promise<Reply> {
			return asPerson((ctx) => replyIn(session, ctx, request));
		},
		/** The reply entries in the conversation so far. */
		async replies(): Promise<readonly Reply[]> {
			return asPerson(async (ctx) => {
				const read = withTicks(await mainOf(session, ctx), "read")!;
				const view = (await until(read.view, (now) => now !== null, within("the conversation", ctx))) as View;
				return (view?.entries ?? [])
					.filter((entry) => entry.kind === "pi.things.reply")
					.map((entry) => replyOf({ entries: [entry] })!)
					.filter((one): one is Reply => one !== undefined);
			});
		},
		/** Reads one request as the person. */
		async request(id: string) {
			return asPerson(async (ctx) => {
				const ref = await ctx.get(Request, { request: id as RequestId });
				return ref.read!({}, ctx);
			});
		},
		/** How many requests the person may answer now. */
		async inboxOpen(): Promise<number> {
			return asPerson(async (ctx) => {
				const inbox = await ctx.get(RequestInbox, {});
				return (await inbox.actionablePage({ limit: 100 }, ctx)).rows.length;
			});
		},
		/** The open requests in the person's Inbox, newest first. */
		async inboxRows() {
			return asPerson(async (ctx) => {
				const inbox = await ctx.get(RequestInbox, {});
				return (await inbox.actionablePage({ limit: 100 }, ctx)).rows;
			});
		},
		/** Answers `request` with written text as the person. */
		async answer(id: string, text: string) {
			return asPerson(async (ctx) =>
				(await ctx.get(Request, { request: id as RequestId })).answer!({ answer: { text } }, ctx),
			);
		},
		/** Declines `request` as the person. */
		async decline(id: string) {
			return asPerson(async (ctx) => (await ctx.get(Request, { request: id as RequestId })).decline!({}, ctx));
		},
		/** Closes the page, the server it started and a restarted one. */
		async close(): Promise<void> {
			try {
				await page.close(context);
			} finally {
				if (server !== page.server) await server.close(context);
			}
		},
	};
}
