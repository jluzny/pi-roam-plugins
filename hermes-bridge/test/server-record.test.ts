// Recording on the real server facet with the in-memory backend: the worker's `record` call, the switch kept across a
// restart, what the Settings page lists and deletes, and that an agent never turns recording on.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { owner, type TestServer, type TestThings } from "@earendil-works/pi-roam/v1/testing";
import {
	BY,
	type ControlledBackend,
	controlledBackend,
	holdSettings,
	installBackend,
	makeSession,
	makeSettings,
	roleOnThing,
	startServer,
	thingsOf,
	uninstallBackend,
	waitFor,
	workerCall,
} from "./server-util.ts";

describe("recording on the server", () => {
	let server: TestServer;
	let things: TestThings;
	let backend: ControlledBackend;

	before(async () => {
		backend = controlledBackend();
		installBackend(backend.backend);
		server = await startServer(context);
		things = await thingsOf(server, context);
	});
	after(async () => {
		await server.close(context);
		uninstallBackend();
	});

	const stored = () => [...backend.inner.profile("main").turns.values()].map((turn) => turn.messages[0]!.text);

	it("records through the worker remote, lists without text, deletes, and keeps the switch", async () => {
		const person = await owner(server, context);
		const who = { kind: "person" as const, person: person.person, name: "Owner" };
		const { workspace, session } = await makeSession(server, context, person.person, "Planning");
		const thing = await makeSettings(things, context, workspace, {
			backend: "hermes",
			mode: "like-hermes",
			profile: "main",
		});
		await roleOnThing(things, context, workspace, thing, person.person);
		const record = (entry: string, text: string) =>
			workerCall(server, session, context, (remote, call) =>
				remote.record({ conversation: "1", messages: [{ entry, text }] }, call),
			);
		const page = <T>(run: Parameters<typeof holdSettings<T>>[5]) =>
			holdSettings(server, who, workspace, thing, context, run);

		assert.deepEqual(await record("1", "the heron ledger is kept on Mondays"), { ok: true, recorded: 1 });
		assert.deepEqual(await record("1", "the heron ledger is kept on Mondays"), { ok: true, recorded: 0 });
		assert.deepEqual(stored(), ["the heron ledger is kept on Mondays"]);

		const listed = await page((ref, call) => ref.recorded!({}, call));
		assert.deepEqual(
			listed.map(({ profile, name, count }) => ({ profile, name, count })),
			[{ profile: "main", name: "Planning", count: 1 }],
		);
		assert.ok(!JSON.stringify(listed).includes("heron"));

		await page((ref, call) => ref.set!({ record: false }, call));
		server = await server.restart(context);
		things = await thingsOf(server, context);
		assert.deepEqual(await record("2", "typed with the switch off"), { ok: true, recorded: 0 });
		await page(async (ref) => {
			await waitFor(
				() => ref.record?.value,
				(value) => value === false,
				"the switch off after a restart",
			);
		});

		await page((ref, call) => ref.deleteRecorded!({}, call));
		assert.deepEqual(stored(), []);
		assert.deepEqual(await page((ref, call) => ref.recorded!({}, call)), []);

		// The session's agent, with Admin there: it may read and change the setting, but never list, delete or turn on.
		await things.setRole(
			{ workspace, party: { kind: "agent", session }, role: "admin", source: BY, by: BY },
			context,
		);
		const asAgent = { kind: "worker" as const, session };
		await holdSettings(server, asAgent, workspace, thing, context, async (ref, call) => {
			await waitFor(
				() => ref.configure,
				(configure) => configure !== undefined,
				"configure",
			);
			assert.equal(ref.recorded, undefined, "the list and deletion are people's alone");
			assert.equal(ref.deleteRecorded, undefined);
			await assert.rejects(async () => await ref.configure!({ record: true }, call), /turn recording/);
		});
	});
});
