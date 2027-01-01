// On a test server: loading the prompt section goes on after the request that started it was answered (its context is
// sealed then, so the load must not hang on it), and a later request gets the section.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { TestServer, TestThings } from "@earendil-works/pi-roam/v1/testing";
import { skillContent } from "./core-testing.ts";
import { seedSkill } from "./memory-backend.ts";
import {
	type ControlledBackend,
	controlledBackend,
	installBackend,
	makePlace,
	makeSettings,
	startServer,
	thingsOf,
	uninstallBackend,
	workerCall,
} from "./server-util.ts";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe("the server facet's prompt section", () => {
	let server: TestServer;
	let things: TestThings;
	let backend: ControlledBackend;
	/** How long the backend's `open` takes. */
	let openMs = 0;

	before(async () => {
		backend = controlledBackend();
		const open = backend.backend.open.bind(backend.backend);
		installBackend({
			...backend.backend,
			open: async (at) => {
				if (openMs > 0) await sleep(openMs);
				return await open(at);
			},
		});
		server = await startServer(context);
		things = await thingsOf(server, context);
	});

	after(async () => {
		await server?.close(context);
		uninstallBackend();
	});

	async function place(profile: string): Promise<WorkspaceId> {
		seedSkill(backend.inner, profile, {
			name: "notes",
			content: skillContent("notes", "Write short notes.", "Writes notes."),
		});
		const ws = await makePlace(things, context, things.pi, profile);
		await makeSettings(things, context, ws, {
			backend: "hermes",
			profile,
			skills: { choose: "all", listed: [] },
		});
		return ws;
	}
	async function prompt(ws: WorkspaceId, conversation: string): Promise<string> {
		const answer = await workerCall(server, sessionOf(ws), context, (remote, call) =>
			remote.prompt({ conversation, tools: [] }, call),
		);
		assert.ok(answer.ok, JSON.stringify(answer));
		return answer.text;
	}

	it("finishes loading after the request that started it was answered", async () => {
		const ws = await place("slow");
		// A failed attempt first: the place then waits only shortly.
		backend.setIntercept(async (op, run) => {
			if (op === "skills.list") return { ok: false, reason: "refused", message: "no" };
			return await run();
		});
		assert.match(await prompt(ws, "c1"), /Loading profile "slow"/);
		// Opening and reading both take longer than the request waits.
		openMs = 700;
		backend.reset();
		backend.setIntercept(async (op, run) => {
			if (op === "memory.read") await sleep(300);
			return await run();
		});
		assert.match(await prompt(ws, "c2"), /Loading profile "slow"/);
		await sleep(900);
		assert.match(await prompt(ws, "c2"), /## Skills\n- notes: Writes notes\./);
		assert.deepEqual(backend.opens, ["slow"], "the one connection was not cancelled and opened again");
		assert.equal(backend.log.filter((entry) => entry === "slow:skills.list").length, 1);
	});

	it("has the section on the first request on a cold start", async () => {
		openMs = 1_500;
		backend.reset();
		backend.setIntercept(async (op, run) => {
			if (op === "skills.list") await sleep(1_100);
			return await run();
		});
		const ws = await place("cold");
		assert.match(await prompt(ws, "c1"), /- notes: Writes notes\./);
		openMs = 0;
		backend.reset();
	});
});
