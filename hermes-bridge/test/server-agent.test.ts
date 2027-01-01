// A session's agents and the settings kind on a test server with the in-memory backend: what Admin, an elevation and
// the end of an elevation give them, that they never get what only people have (approve, reject, undo, the change
// log, the page's members), making and configuring under the rules of `core/agent.ts` and of the Settings page, and
// waiting changes across an agent's profile change.

import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { Ctx, PiRoamPrincipal, Reference, SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { BACKGROUND_CONTEXT as context, NO_TIME, sessionOf, until, Workspace } from "@earendil-works/pi-roam/v1";
import { owner, type PagePerson, person, type TestServer, type TestThings } from "@earendil-works/pi-roam/v1/testing";
import { type Change, type Choices, type SettingsId, SettingsKind, type SomeSettings } from "../plugin/contract.ts";
import { skillContent } from "./core-testing.ts";
import { type MemoryBackend, seedSkill } from "./memory-backend.ts";
import {
	asPrincipal,
	BY,
	type ControlledBackend,
	controlledBackend,
	deviceOf,
	holdSettings,
	installBackend,
	makePlace,
	makeSession,
	makeSettings,
	startServer,
	storedRowsOf,
	thingsOf,
	waitFor,
	workerCall,
} from "./server-util.ts";

type Settings = Reference<typeof SettingsKind.contract>;
const PEOPLES = [
	"set",
	"approve",
	"reject",
	"undo",
	"removeCreated",
	"changes",
	"profiles",
	"skillsOf",
	"connection",
] as const;

describe("a session's agents and the Hermes settings", () => {
	let server: TestServer;
	let things: TestThings;
	let backend: ControlledBackend;
	let admin: PagePerson;
	let scratch: string;
	let previousHermes: string | undefined;
	let counter = 0;

	before(async () => {
		scratch = await mkdtemp(join(tmpdir(), "agent-hermes-"));
		const fake = join(scratch, "fake-hermes");
		await writeFile(
			fake,
			[
				"#!/bin/sh",
				'case "$1 $2" in "profile list") cat <<EOF',
				"",
				" Profile          Model                        Gateway      Alias        Distribution",
				" ───────────────    ───────────────────────────    ───────────    ───────────    ────────────────────",
				"  default         fake-model                   stopped      —            —",
				"  alpha           fake-model                   stopped      —            —",
				"  beta            fake-model                   stopped      —            —",
				"  bare            fake-model                   stopped      —            —",
				"EOF",
				";; *) exit 1 ;; esac",
				"",
			].join("\n"),
		);
		await chmod(fake, 0o755);
		await mkdir(join(scratch, "x"), { recursive: true });
		previousHermes = process.env.HERMES_BRIDGE_HERMES;
		process.env.HERMES_BRIDGE_HERMES = fake;

		backend = controlledBackend();
		// `ghost` is no profile and `bare` has no companion: opening either fails as the Hermes client says it.
		const wrapped: MemoryBackend = {
			...backend.backend,
			open: async (at) => {
				const profile = (at.config as { profile?: string }).profile;
				if (profile === "ghost") {
					return { ok: false, reason: "unavailable", message: "profile 'ghost' does not exist" };
				}
				if (profile === "bare") {
					return {
						ok: false,
						reason: "unavailable",
						message: "the companion is not installed for profile 'bare'",
					};
				}
				return await backend.backend.open(at);
			},
		};
		installBackend(wrapped);
		seedSkill(backend.inner, "alpha", { name: "one", content: skillContent("one", "SECRET BODY of one.") });
		seedSkill(backend.inner, "alpha", { name: "two", content: skillContent("two", "Body of two.") });
		seedSkill(backend.inner, "beta", { name: "extra", content: skillContent("extra", "Body of extra.") });
		server = await startServer(context);
		things = await thingsOf(server, context);
		admin = await owner(server, context);
	});

	after(async () => {
		await server?.close(context);
		if (previousHermes === undefined) delete process.env.HERMES_BRIDGE_HERMES;
		else process.env.HERMES_BRIDGE_HERMES = previousHermes;
		await rm(scratch, { recursive: true, force: true });
	});

	const name = (prefix: string): string => `${prefix} ${++counter}`;
	const place = (prefix: string, parent: WorkspaceId = things.pi): Promise<WorkspaceId> =>
		makePlace(things, context, parent, name(prefix));
	const agentSession = async (): Promise<SessionId> =>
		(await makeSession(server, context, admin.person, name("Agent"))).session;
	const party = (session: SessionId) => ({ kind: "agent", session }) as const;
	const giveRole = (workspace: WorkspaceId, session: SessionId, role: "viewer" | "editor" | "admin") =>
		things.setRole(
			{
				workspace,
				party: party(session),
				role,
				source: { kind: "manual" },
				by: { kind: "system", as: "owner" },
			},
			context,
		);
	const elevate = (workspace: WorkspaceId, session: SessionId) =>
		things.elevate({ workspace, party: party(session), until: NO_TIME, by: BY }, context);
	const takeBack = (workspace: WorkspaceId, session: SessionId) =>
		things.takeBack({ workspace, party: party(session) }, context);
	const hideDevice = async (workspace: WorkspaceId) =>
		things.setSwitch(
			{ workspace, item: { kind: "thing", thing: (await deviceOf(server, context)) as never }, shown: false },
			context,
		);

	/** Runs `fn` with the settings thing held as session `session`'s agents. */
	const asAgent = <T>(
		session: SessionId,
		workspace: WorkspaceId,
		thing: SettingsId,
		fn: (ref: Settings, call: Ctx<PiRoamPrincipal>) => Promise<T>,
	): Promise<T> => holdSettings(server, { kind: "worker", session }, workspace, thing, context, fn);
	const configure = (session: SessionId, workspace: WorkspaceId, thing: SettingsId, patch: SomeSettings) =>
		asAgent(session, workspace, thing, async (ref, call) => {
			assert.ok(ref.configure, "the agent has no configure here");
			await ref.configure(patch, call);
		});
	const choices = (session: SessionId, workspace: WorkspaceId, thing: SettingsId): Promise<Choices> =>
		asAgent(session, workspace, thing, async (ref, call) => await ref.choices!({}, call));
	/** A make through the place's `Workspace` as the agents (the path every agent make takes). */
	const agentMake = (session: SessionId, workspace: WorkspaceId, input: SomeSettings): Promise<string> =>
		asPrincipal(server, { kind: "worker", session }, context, async (call) => {
			const at = await call.get(Workspace, { workspace });
			try {
				assert.ok(at.makeThing, "the agent may make nothing here");
				return (await at.makeThing({ kind: SettingsKind.name, name: "Hermes", input }, call)).thing;
			} finally {
				at.release();
			}
		});
	const settingsOf = async (thing: SettingsId): Promise<Record<string, unknown> | undefined> => {
		const rows = await storedRowsOf(server, context, thing);
		return rows.settings[0] as Record<string, unknown> | undefined;
	};
	const read = (workspace: WorkspaceId, thing: SettingsId) =>
		holdSettings(server, admin, workspace, thing, context, async (ref, call) => ({
			backend: await until(ref.backend!, (v) => v !== undefined, call),
			mode: await until(ref.mode!, (v) => v !== undefined, call),
			profile: await until(ref.profile!, (v) => v !== undefined, call),
			skills: await until(ref.skills!, (v) => v !== undefined, call),
			providerTools: await until(ref.providerTools!, (v) => v !== undefined, call),
		}));
	const failed =
		(pattern: RegExp) =>
		(error: unknown): boolean => {
			assert.match(String((error as Error).message), pattern);
			return true;
		};

	it("needs Admin to configure: refused without, given by an elevation, refused again once it ended", async () => {
		const ws = await place("elevation");
		const thing = await makeSettings(things, context, ws, { backend: "hermes", profile: "alpha" });
		const session = await agentSession();
		// No role there at all: nothing to hold.
		await assert.rejects(asAgent(session, ws, thing, async () => undefined));
		for (const role of ["viewer", "editor"] as const) {
			await giveRole(ws, session, role);
			await asAgent(session, ws, thing, async (ref) => {
				assert.ok(ref.choices, `${role}: reads`);
				assert.equal(ref.configure, undefined, `${role}: no configure`);
			});
		}
		await elevate(ws, session);
		await configure(session, ws, thing, { mode: "manual" });
		assert.equal((await read(ws, thing)).mode, "manual");
		// A reference held from before the elevation's end loses the member with it.
		await asAgent(session, ws, thing, async (ref, call) => {
			assert.ok(ref.configure);
			await takeBack(ws, session);
			await waitFor(
				() => ref.configure,
				(member) => member === undefined,
				"the member to go",
			).catch(() => undefined);
			await assert.rejects(async () => await ref.configure!({ mode: "ask-first" }, call));
		});
		await asAgent(session, ws, thing, async (ref) => assert.equal(ref.configure, undefined));
		assert.equal((await read(ws, thing)).mode, "manual");
	});

	it("gives no configure to Admin below the place a setting lives in", async () => {
		const parent = await place("above");
		const thing = await makeSettings(things, context, parent, { backend: "hermes", profile: "alpha" });
		const child = await place("below", parent);
		const session = await agentSession();
		await elevate(child, session);
		await asAgent(session, child, thing, async (ref) => {
			assert.ok(ref.choices);
			assert.equal(ref.configure, undefined);
		});
	});

	it("keeps read-only flags across a restart, and through a person's change that doesn't mention them", async () => {
		const ws = await place("restart");
		const entry = { profile: "alpha", name: "one" };
		const thing = await makeSettings(things, context, ws, {
			backend: "hermes",
			profile: "alpha",
			skills: { choose: "listed", listed: [{ ...entry, readOnly: true }] },
		});
		server = await server.restart(context);
		things = await thingsOf(server, context);
		admin = await owner(server, context);
		assert.deepEqual((await read(ws, thing)).skills.listed, [{ ...entry, readOnly: true }]);
		// As a version 1 page sends it: without the flag, also when it switches to all.
		await holdSettings(server, admin, ws, thing, context, async (ref, call) => {
			await ref.set!({ skills: { choose: "all", listed: [entry] } }, call);
		});
		assert.deepEqual((await read(ws, thing)).skills, { choose: "all", listed: [{ ...entry, readOnly: true }] });
		// The settings table stores the choice as it always did; the flag is in its own table.
		assert.deepEqual((await settingsOf(thing))!.skills, { choose: "all", listed: [entry] });
		await holdSettings(server, admin, ws, thing, context, async (ref, call) => {
			await ref.set!({ skills: { choose: "all", listed: [{ ...entry, readOnly: false }] } }, call);
		});
		assert.deepEqual((await read(ws, thing)).skills.listed, [entry]);
	});

	it("never gives an agent the people's members, and gives people none of the agents'", async () => {
		const ws = await place("exposure");
		const thing = await makeSettings(things, context, ws, { backend: "hermes", profile: "alpha" });
		const session = await agentSession();
		await giveRole(ws, session, "admin");
		for (const elevated of [false, true]) {
			if (elevated) await elevate(ws, session);
			await asAgent(session, ws, thing, async (ref) => {
				for (const member of PEOPLES) assert.equal(ref[member], undefined, `an agent must not get ${member}`);
				assert.ok(ref.configure && ref.choices);
			});
		}
		const people = [admin];
		for (const role of ["viewer", "editor"] as const) {
			people.push(await person(server, { name: name(role), in: [ws], role }, context));
		}
		for (const who of people) {
			await holdSettings(server, who, ws, thing, context, async (ref) => {
				assert.equal(ref.configure, undefined);
				assert.equal(ref.choices, undefined);
			});
		}
	});

	it("makes a setting from the one in effect, one per place, and never looser than it", async () => {
		const parent = await place("parent");
		await makeSettings(things, context, parent, {
			backend: "hermes",
			profile: "alpha",
			skills: { choose: "listed", listed: [{ profile: "alpha", name: "one", readOnly: true }] },
			providerTools: ["memory_recall"],
		});
		const child = await place("child", parent);
		const session = await agentSession();
		await giveRole(child, session, "editor");
		await assert.rejects(agentMake(session, child, { backend: "off" }));
		await elevate(child, session);
		const marked = [{ profile: "alpha", name: "one", readOnly: true }];
		const kept: SomeSettings = {
			backend: "hermes",
			profile: "alpha",
			skills: { choose: "listed", listed: marked },
			providerTools: ["memory_recall"],
		};
		await assert.rejects(agentMake(session, child, { ...kept, mode: "like-hermes" }), failed(/Like Hermes/));
		// Leaving the inherited restrictions out would loosen them, also for a setting that is off.
		await assert.rejects(agentMake(session, child, {}), failed(/read-only/));
		await assert.rejects(agentMake(session, child, { ...kept, providerTools: null }), failed(/provider tools/));
		const made = (await agentMake(session, child, kept)) as SettingsId;
		assert.deepEqual((await read(child, made)).skills, kept.skills);
		await assert.rejects(agentMake(session, child, kept), failed(/one|already/i));
		await takeBack(child, session);
		await assert.rejects(agentMake(session, await place("sibling", parent), kept));
	});

	it("makes a Like Hermes setting only where Like Hermes is in effect already", async () => {
		const parent = await place("likes");
		await makeSettings(things, context, parent, { backend: "hermes", profile: "alpha", mode: "like-hermes" });
		const child = await place("likes child", parent);
		const bare = await place("no setting");
		const session = await agentSession();
		await elevate(parent, session);
		await elevate(bare, session);
		await assert.rejects(
			agentMake(session, bare, { backend: "hermes", profile: "alpha", mode: "like-hermes" }),
			failed(/Like Hermes/),
		);
		await assert.rejects(
			agentMake(session, child, { backend: "hermes", profile: "beta", mode: "like-hermes" }),
			failed(/Like Hermes/),
		);
		await agentMake(session, child, { backend: "hermes", profile: "alpha", mode: "like-hermes" });
		await agentMake(session, bare, { backend: "hermes", profile: "alpha" });
	});

	it("configures only the fields given, and saves nothing of a change that is refused", async () => {
		const ws = await place("configure");
		const thing = await makeSettings(things, context, ws, {
			backend: "hermes",
			profile: "alpha",
			mode: "manual",
			skills: { choose: "listed", listed: [{ profile: "alpha", name: "one", readOnly: true }] },
		});
		const session = await agentSession();
		await elevate(ws, session);
		const before = await read(ws, thing);
		const refused: Array<[SomeSettings, RegExp]> = [
			[{ mode: "like-hermes", profile: "beta" }, /Like Hermes/],
			[{ profile: "ghost" }, /ghost.*does not exist/],
			[{ profile: "bare" }, /companion is not installed/],
			[
				{ skills: { choose: "listed", listed: [{ profile: "alpha", name: "nope" }] }, mode: "ask-first" },
				/read-only/,
			],
			[
				{
					skills: {
						choose: "listed",
						listed: [
							{ profile: "alpha", name: "one" },
							{ profile: "alpha", name: "nope" },
						],
					},
					mode: "ask-first",
				},
				/no skill "nope"/,
			],
			[{ skills: { choose: "all", listed: [] } }, /read-only/],
			[{ skills: { choose: "listed", listed: [{ profile: "alpha", name: "one", readOnly: false }] } }, /read-only/],
			[{ providerTools: ["memory_shared_remember"] }, /provider tools/],
		];
		for (const [patch, why] of refused) {
			await assert.rejects(configure(session, ws, thing, patch), failed(why), JSON.stringify(patch));
			assert.deepEqual(await read(ws, thing), before, JSON.stringify(patch));
		}
		await configure(session, ws, thing, { mode: "ask-first" });
		assert.deepEqual(await read(ws, thing), { ...before, mode: "ask-first" });
		// Adding the flag to another skill and another profile's skill beside "all": allowed outside Like Hermes. An
		// entry sent without its flag keeps it.
		await configure(session, ws, thing, {
			skills: {
				choose: "all",
				listed: [
					{ profile: "alpha", name: "one" },
					{ profile: "alpha", name: "two", readOnly: true },
					{ profile: "beta", name: "extra" },
				],
			},
			providerTools: ["memory_recall"],
		});
		const after = await read(ws, thing);
		assert.deepEqual(after.skills, {
			choose: "all",
			listed: [
				{ profile: "alpha", name: "one", readOnly: true },
				{ profile: "alpha", name: "two", readOnly: true },
				{ profile: "beta", name: "extra" },
			],
		});
		assert.deepEqual(after.providerTools, ["memory_recall"]);
		await assert.rejects(configure(session, ws, thing, { providerTools: null }), failed(/provider tools/));
		// A person still may.
		await holdSettings(server, admin, ws, thing, context, async (ref, call) => {
			await ref.set!({ providerTools: null, mode: "like-hermes" }, call);
		});
		assert.equal((await read(ws, thing)).mode, "like-hermes");
		await configure(session, ws, thing, { mode: "ask-first" });
	});

	it("needs the right to work on the server's machine to connect another profile, and shows only used ones without it", async () => {
		const ws = await place("machine");
		const thing = await makeSettings(things, context, ws, { backend: "hermes", profile: "alpha" });
		const session = await agentSession();
		await elevate(ws, session);
		const open = await choices(session, ws, thing);
		assert.equal(open.canConnect, true);
		assert.deepEqual(
			open.profiles.map((p) => [p.profile, p.used, p.companion]),
			[
				["default", false, "ready"],
				["alpha", true, "ready"],
				["beta", false, "ready"],
				["bare", false, "unavailable"],
			],
		);
		assert.deepEqual(
			open.profiles[1]!.skills.map((s) => s.name),
			["one", "two"],
		);
		assert.ok(open.providerTools.some((t) => t.name === "memory_recall" && t.allowed));
		assert.ok(!JSON.stringify(open).includes("SECRET BODY"));

		await hideDevice(ws);
		await assert.rejects(configure(session, ws, thing, { profile: "beta" }));
		await assert.rejects(
			configure(session, ws, thing, {
				skills: { choose: "all", listed: [{ profile: "beta", name: "extra" }] },
			}),
		);
		const limited = await choices(session, ws, thing);
		assert.equal(limited.canConnect, false);
		assert.deepEqual(
			limited.profiles.map((p) => p.profile),
			["alpha"],
		);
		assert.equal((await read(ws, thing)).profile, "alpha");
		// What connects nothing new still works.
		await configure(session, ws, thing, { mode: "manual" });
	});

	it("starts no profile for a setting that is off without the machine right", async () => {
		const ws = await place("offchoices");
		const thing = await makeSettings(things, context, ws, {});
		const session = await agentSession();
		await giveRole(ws, session, "viewer");
		const limitedWs = await choices(session, ws, thing);
		assert.equal(limitedWs.canConnect, true);
		assert.equal(limitedWs.profiles.find((p) => p.profile === "alpha")!.companion, "ready");
		await hideDevice(ws);
		backend.reset();
		const none = await choices(session, ws, thing);
		assert.deepEqual(none.profiles, []);
		assert.deepEqual(backend.opens, []);
	});

	it("leaves waiting changes unsent when an agent changes the profile, and shows the agent none of them", async () => {
		const ws = await place("waiting");
		const thing = await makeSettings(things, context, ws, { backend: "hermes", profile: "alpha" });
		const session = await agentSession();
		// The session's own worker uses the place's settings; here the place itself stands in for it.
		const waiting = await workerCall(server, sessionOf(ws), context, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "w1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "SECRET CHANGE TEXT" }],
				},
				call,
			),
		);
		assert.ok(waiting.ok && waiting.kind === "waiting");
		const id = (waiting as { id: string }).id;
		await elevate(ws, session);
		await configure(session, ws, thing, { profile: "beta" });
		assert.ok(!JSON.stringify(await choices(session, ws, thing)).includes("SECRET CHANGE TEXT"));
		const changes = async (): Promise<readonly Change[]> => (await storedRowsOf(server, context, thing)).changes;
		await holdSettings(server, admin, ws, thing, context, async (ref, call) => {
			await assert.rejects(ref.approve!({ id }, call), failed(/profile "alpha" is no longer allowed/));
		});
		assert.equal((await changes())[0]!.status, "waiting");
		assert.deepEqual(backend.inner.profile("beta").memory.memory, []);
		assert.deepEqual(backend.inner.profile("alpha").memory.memory, []);
		await configure(session, ws, thing, { profile: "alpha" });
		await holdSettings(server, admin, ws, thing, context, async (ref, call) => {
			await ref.approve!({ id }, call);
		});
		assert.deepEqual(backend.inner.profile("alpha").memory.memory, ["SECRET CHANGE TEXT"]);
		assert.deepEqual(backend.inner.profile("beta").memory.memory, []);
		assert.equal((await settingsOf(thing))!.profile, "alpha");
	});
	/** A session below `parent`, and its own agents' offer (what its worker would be given). */
	const sessionBelow = async (parent: WorkspaceId) =>
		await makeSession(server, context, admin.person, name("Agent"), { model: null, location: null }, parent);
	const offerOf = async (session: SessionId): Promise<string> => {
		const answer = await workerCall(server, session, context, (remote, call) =>
			remote.offer({ conversation: "c1" }, call),
		);
		assert.ok(answer.ok);
		return answer.state;
	};
	/** `removeThing` or `moveThing` on a place's `Workspace` as a session's agents. */
	const agentRemove = (session: SessionId, workspace: WorkspaceId, thing: SettingsId): Promise<void> =>
		asPrincipal(server, { kind: "worker", session }, context, async (call) => {
			const at = await call.get(Workspace, { workspace });
			try {
				assert.ok(at.removeThing, "the agent holds Move there");
				await at.removeThing({ thing }, call);
			} finally {
				at.release();
			}
		});
	const agentMove = (session: SessionId, from: WorkspaceId, to: WorkspaceId, thing: SettingsId): Promise<void> =>
		asPrincipal(server, { kind: "worker", session }, context, async (call) => {
			const at = await call.get(Workspace, { workspace: to });
			try {
				assert.ok(at.moveThing, "the agent holds Move there");
				await at.moveThing({ thing, from }, call);
			} finally {
				at.release();
			}
		});

	it("asks Admin of an agent to delete or move a setting: a session's own agents can't without it", async () => {
		const above = await place("guarded");
		await makeSettings(things, context, above, { backend: "hermes", profile: "alpha", mode: "like-hermes" });
		const { workspace, session } = await sessionBelow(above);
		const own = await makeSettings(things, context, workspace, { backend: "hermes", profile: "alpha" });
		const elsewhere = await place("destination");
		await giveRole(elsewhere, session, "editor");
		// Removing it would let the looser one above take over, and take the waiting changes and the log with it.
		await assert.rejects(agentRemove(session, workspace, own), failed(/asks admin/));
		await assert.rejects(agentMove(session, workspace, elsewhere, own));
		assert.equal((await settingsOf(own))?.mode, "ask-first");
		// With Admin it is the agent's right, as configure is.
		await elevate(workspace, session);
		await agentRemove(session, workspace, own);
		// The kind's `deleted` clears the rows after the removal's commit.
		await waitFor(
			() => settingsOf(own),
			(row) => row === undefined,
			"the deleted setting's rows",
		);
	});

	it("makes nothing for an agent where Hermes was turned off: Disable here, here or above", async () => {
		const above = await place("disabled");
		const inherited = await makeSettings(things, context, above, { backend: "hermes", profile: "alpha" });
		const hide = (workspace: WorkspaceId) =>
			things.setSwitch({ workspace, item: { kind: "thing", thing: inherited }, shown: false }, context);
		const refused = failed(/turned off/);

		const here = await sessionBelow(above);
		assert.equal(await offerOf(here.session), "ready");
		await hide(here.workspace);
		assert.equal(await offerOf(here.session), "off");
		await elevate(here.workspace, here.session);
		await assert.rejects(agentMake(here.session, here.workspace, { backend: "hermes", profile: "alpha" }), refused);
		await assert.rejects(agentMake(here.session, here.workspace, {}), refused);

		// Turned off at a place between: nothing comes down to the sessions below it.
		const middle = await place("middle", above);
		await hide(middle);
		const below = await sessionBelow(middle);
		assert.equal(await offerOf(below.session), "off");
		await elevate(below.workspace, below.session);
		await assert.rejects(agentMake(below.session, below.workspace, { backend: "hermes", profile: "alpha" }), refused);

		// A person may still make one there.
		await makeSettings(things, context, middle, { backend: "hermes", profile: "beta" });
		assert.equal(await offerOf(below.session), "ready");
	});

	it("keeps a place with Inherit things off without the setting from above, and agents make none there", async () => {
		const above = await place("inherit");
		const inherited = await makeSettings(things, context, above, { backend: "hermes", profile: "alpha" });
		const middle = await place("quiet", above);
		const { workspace, session } = await sessionBelow(middle);
		assert.equal(await offerOf(session), "ready");
		for (const quiet of [workspace, middle]) {
			await things.setDefaults({ workspace: quiet, showsThings: false }, context);
			assert.equal(await offerOf(session), "off", "not in a quiet place, or below one");
			await elevate(workspace, session);
			const asked = await asAgent(session, workspace, inherited, async (ref, call) => ({
				quiet: (await ref.choices!({ at: workspace }, call)).inEffect,
				home: (await ref.choices!({}, call)).inEffect,
			}));
			assert.deepEqual(asked, { quiet: false, home: true });
			await assert.rejects(
				agentMake(session, workspace, { backend: "hermes", profile: "alpha" }),
				failed(/turned off/),
			);
			await things.setDefaults({ workspace: quiet, showsThings: true }, context);
			assert.equal(await offerOf(session), "ready");
		}
		// A setting living in the quiet place is its own, and applies.
		await things.setDefaults({ workspace: middle, showsThings: false }, context);
		await makeSettings(things, context, middle, { backend: "hermes", profile: "beta" });
		assert.equal(await offerOf(session), "ready");
	});
	it("gives an agent without Admin nothing of a setting from above where Inherit things is off", async () => {
		const above = await place("readfloor");
		const inherited = await makeSettings(things, context, above, {
			backend: "hermes",
			profile: "alpha",
			skills: { choose: "listed", listed: [{ profile: "alpha", name: "one" }] },
		});
		const middle = await place("readfloor-quiet", above);
		const { workspace, session } = await sessionBelow(middle);
		const quiet = (shown: boolean) => things.setDefaults({ workspace: middle, showsThings: shown }, context);
		await asAgent(session, workspace, inherited, async (ref, call) => {
			const seen = async (profile: string, backend: string, listed: number) => {
				await until(ref.profile!, (value) => value === profile, call);
				await until(ref.backend!, (value) => value === backend, call);
				await until(ref.skills!, (value) => value?.listed.length === listed, call);
			};
			await seen("alpha", "hermes", 1);
			assert.equal((await ref.choices!({}, call)).inEffect, true);
			// Turned off while held: the values go, and the choices are refused.
			await quiet(false);
			await seen("", "off", 0);
			await assert.rejects(ref.choices!({}, call), failed(/Inherit things/));
			await assert.rejects(ref.choices!({ at: above }, call), failed(/Inherit things/));
			// Admin there may switch Inherit things on again itself, and reads it.
			await elevate(workspace, session);
			await seen("alpha", "hermes", 1);
			assert.equal((await ref.choices!({ at: workspace }, call)).inEffect, false);
			await takeBack(workspace, session);
			await seen("", "off", 0);
			await quiet(true);
			await seen("alpha", "hermes", 1);
		});
		// Held for the first time while it is off: the same.
		await quiet(false);
		await asAgent(session, workspace, inherited, async (ref, call) => {
			assert.equal(await until(ref.profile!, (value) => value !== undefined, call), "");
			assert.deepEqual(await until(ref.created!, (value) => value !== undefined, call), []);
			await assert.rejects(ref.choices!({}, call), failed(/Inherit things/));
		});
		// Where the setting lives the same agents read it as before.
		await giveRole(above, session, "viewer");
		await asAgent(session, above, inherited, async (ref, call) => {
			await until(ref.profile!, (value) => value === "alpha", call);
			assert.ok((await ref.choices!({}, call)).profiles.length > 0);
		});
	});

	it("stays off under Enable here where Inherit things is off; a setting made at the place turns it on", async () => {
		const above = await place("workaround");
		const inherited = await makeSettings(things, context, above, { backend: "hermes", profile: "alpha" });
		const middle = await place("workaround-quiet", above);
		const { session } = await sessionBelow(middle);
		await things.setDefaults({ workspace: middle, showsThings: false }, context);
		await things.setSwitch({ workspace: middle, item: { kind: "thing", thing: inherited }, shown: true }, context);
		assert.equal(await offerOf(session), "off");
		// What a person does: a setting of the place's own, made there. Connecting a profile needs the server's machine
		// there, which "Inherit things" off hides too: it is enabled there first.
		const make = () =>
			asPrincipal(server, admin, context, async (call) => {
				const at = await call.get(Workspace, { workspace: middle });
				try {
					const input = { backend: "hermes", profile: "alpha" };
					await at.makeThing!({ kind: SettingsKind.name, name: "Hermes", input }, call);
				} finally {
					at.release();
				}
			});
		await assert.rejects(make(), failed(/machine .* is not available/));
		const device = (await deviceOf(server, context)) as never;
		await things.setSwitch({ workspace: middle, item: { kind: "thing", thing: device }, shown: true }, context);
		await make();
		assert.equal(await offerOf(session), "ready");
	});
});
