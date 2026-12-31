// Who `WorkingHere` follows from the session list, on page stand-ins: the first 30 rows, and every session with an
// open question even beyond them. The asked agent's session sits past row 30 and shows as needs-you; a working one
// past row 30, with no question, is not followed and shows not at all.
//
// No assertion passes a DOM node as actual or expected: a failing one makes node:assert inspect the whole jsdom and
// React graph, which can grow to gigabytes. Assertions take booleans and strings, and every wait has a short deadline.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
	allow,
	constant,
	BACKGROUND_CONTEXT as context,
	type EpochMs,
	type KindName,
	type PersonId,
	PI_WORKSPACE,
	Pi,
	RequestInbox,
	type SessionId,
	type ThingId,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ConversationInfo } from "@earendil-works/pi-roam/v1/sessions";
import type { PageStandIns, StandIn, StandInPlace, StandInThing } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { type ReactNode, useRef } from "react";
import type { Change, Project } from "../contract.ts";

const WAIT = { timeout: 4000 };
const ROOT = "/work/demo";
const MACHINE = "m1" as unknown as MachineId;
const ASK = "session-ask" as unknown as SessionId;
const BEYOND = "session-beyond" as unknown as WorkspaceId;
const MAIN = "main" as unknown as ConversationKey;

let page: PageStandIns | undefined;

afterEach(() => {
	page?.close(context);
	page = undefined;
});

function at(ms: number): EpochMs {
	return ms as unknown as EpochMs;
}

function sessionPlace(id: WorkspaceId, index: number, kind: string, name = `Quiet ${index}`): StandInPlace {
	return { workspace: id, kind: kind as unknown as KindName, name, facts: { touchedAt: at(200 + index) } };
}

function agentThing(id: string, kind: string, name: string): StandInThing[] {
	return [
		{
			thing: id as unknown as ThingId,
			kind: kind as unknown as KindName,
			name,
			ticks: ["read"],
			facts: { touchedAt: at(100) },
		},
	];
}

function change(name: string): Change {
	return {
		name,
		path: `${ROOT}/openspec/changes/${name}`,
		root: ROOT,
		worktree: "",
		artifacts: [],
		done: 0,
		total: 2,
		modified: 0,
		stamp: "c1",
		own: false,
	};
}

function project(): Project {
	return {
		kind: "ready",
		name: "Demo",
		root: ROOT,
		main: ROOT,
		store: "",
		worktrees: 1,
		commands: false,
		changes: [change("dock-3-sign"), change("dock-4-lamp")],
		archived: [],
		specs: [],
		live: true,
	};
}

function info(
	run: "idle" | "busy",
	lastActivityAt = 100,
	work?: { readonly rounds: number; readonly step: "thinking" | "tools" },
): ConversationInfo {
	const busy =
		work === undefined
			? { kind: "busy" }
			: {
					kind: "busy",
					work: {
						startedAt: 50,
						rounds: work.rounds,
						step: work.step === "tools" ? { kind: "tools", names: ["bash"] } : { kind: "thinking" },
					},
				};
	return {
		conversation: MAIN,
		name: "main",
		model: null,
		location: { machine: MACHINE, folder: ROOT },
		run: run === "busy" ? busy : { kind: "idle" },
		lastActivityAt,
	} as unknown as ConversationInfo;
}

describe("working here: who is followed", () => {
	it("follows a session beyond the first 30 with an open question, and no other", async () => {
		const { pageStandIns, standIn, standInValue } = await import("@earendil-works/pi-roam/v1/testing/page");
		const { AgentKind, SessionWorkspace } = await import("@earendil-works/pi-roam/v1/sessions");
		const { WorkingHere } = await import("../working-here.tsx");
		const { useWorking } = await import("../working-context.ts");
		const { WorkingSessions } = await import("../contract.ts");

		const fillers = Array.from({ length: 30 }, (_, i) => `session-filler-${i + 1}` as unknown as WorkspaceId);
		const selections = [
			{ selection: { name: WorkingSessions.name }, workspace: PI_WORKSPACE, rows: [...fillers, ASK, BEYOND] },
		];
		const tree: StandInPlace = {
			workspace: PI_WORKSPACE,
			kind: Pi.name,
			name: "Root",
			children: [
				...fillers.map((id, i) => sessionPlace(id, i + 1, SessionWorkspace.name)),
				{
					...sessionPlace(ASK as unknown as WorkspaceId, 31, SessionWorkspace.name, "DOCK-3 Sign"),
					things: agentThing("agent-ask", AgentKind.name, "DOCK-3 Sign"),
				},
				{
					...sessionPlace(BEYOND, 32, SessionWorkspace.name, "DOCK-4 Lamp"),
					things: agentThing("agent-beyond", AgentKind.name, "DOCK-4 Lamp"),
				},
			],
		};

		const askTalk = standInValue({ rows: [info("idle")], moreAfter: false });
		const busyTalk = standInValue({ rows: [info("busy")], moreAfter: false });
		const main = standInValue<ConversationKey | null>(MAIN);
		const none = standInValue(null);
		const empty = standInValue({ rows: [], moreAfter: false });
		const method = async () => null;
		const agentStandIn: StandIn = standIn(AgentKind, ({ workspace, self }) => {
			const asked = workspace === (ASK as unknown as WorkspaceId);
			return {
				conversations: (asked ? askTalk : busyTalk).watch(self),
				model: none.watch(self),
				location: none.watch(self),
				settings: empty.watch(self),
				main: main.watch(self),
				subagents: empty.watch(self),
				archivedSubagents: empty.watch(self),
				setModel: method,
				moveLocation: method,
				setCompaction: method,
				setMain: method,
				addAgent: method,
				setTools: method,
				archiveAgent: method,
			} as never;
		});

		const revision = standInValue("1");
		const inboxRow = { conversation: { session: ASK, key: MAIN }, asker: "GATE-REVIEW" };
		const inbox: StandIn = {
			serve: (host) => {
				host.serve(
					RequestInbox,
					(_params, _principal, _admitted, self) =>
						({
							revision: revision.watch(self),
							count: async () => 1,
							page: async () => ({ rows: [], next: undefined }),
							actionablePage: async () => ({ rows: [inboxRow], next: undefined }),
						}) as never,
					{ admit: () => constant(allow({})) },
				);
			},
		};

		page = await pageStandIns(
			{
				as: { person: "anna" as unknown as PersonId, name: "Anna", owner: true },
				tree,
				selections,
				serve: [agentStandIn, inbox],
			},
			context,
		);

		function Probe(): ReactNode {
			const { workers } = useWorking();
			return (
				<p data-probe="">
					{workers.map((one) => `${one.key}|${one.state}|${one.name}|${one.changes.join(",")}`).join(";")}
				</p>
			);
		}

		page.render(
			<WorkingHere machine={MACHINE} folder={ROOT} read={project()}>
				<Probe />
			</WorkingHere>,
		);

		const expected = `${ASK}/main|needs-you|DOCK-3 Sign|dock-3-sign`;
		await waitFor(() => {
			const now = document.querySelector("[data-probe]")?.textContent ?? "";
			assert.ok(now === expected, `probe reads "${now}" errors ${JSON.stringify(page?.errors.map(String))}`);
		}, WAIT);
		assert.equal(
			document.querySelector("[data-probe]")?.textContent ?? "",
			expected,
			"only the asked session beyond 30",
		);
		assert.equal(
			document.querySelector("[data-probe]")?.textContent?.includes(BEYOND) ?? false,
			false,
			"the working session beyond 30 is not followed",
		);
	});
});

describe("working here: renders", () => {
	it("keeps the children mounted as the project becomes readable", async () => {
		const { pageStandIns, standIn, standInValue } = await import("@earendil-works/pi-roam/v1/testing/page");
		const { AgentKind, SessionWorkspace } = await import("@earendil-works/pi-roam/v1/sessions");
		const { WorkingHere } = await import("../working-here.tsx");
		const { useWorking } = await import("../working-context.ts");
		const { WorkingSessions } = await import("../contract.ts");

		const LIVE = "session-live" as unknown as SessionId;
		const selections = [{ selection: { name: WorkingSessions.name }, workspace: PI_WORKSPACE, rows: [LIVE] }];
		const tree: StandInPlace = {
			workspace: PI_WORKSPACE,
			kind: Pi.name,
			name: "Root",
			children: [
				{
					...sessionPlace(LIVE as unknown as WorkspaceId, 1, SessionWorkspace.name, "DOCK-3 Sign"),
					things: agentThing("agent-live", AgentKind.name, "DOCK-3 Sign"),
				},
			],
		};

		const talk = standInValue({ rows: [info("busy", 100, { rounds: 0, step: "thinking" })], moreAfter: false });
		const main = standInValue<ConversationKey | null>(MAIN);
		const none = standInValue(null);
		const empty = standInValue({ rows: [], moreAfter: false });
		const method = async () => null;
		const agentStandIn: StandIn = standIn(
			AgentKind,
			({ self }) =>
				({
					conversations: talk.watch(self),
					model: none.watch(self),
					location: none.watch(self),
					settings: empty.watch(self),
					main: main.watch(self),
					subagents: empty.watch(self),
					archivedSubagents: empty.watch(self),
					setModel: method,
					moveLocation: method,
					setCompaction: method,
					setMain: method,
					addAgent: method,
					setTools: method,
					archiveAgent: method,
				}) as never,
		);

		page = await pageStandIns(
			{
				as: { person: "anna" as unknown as PersonId, name: "Anna", owner: true },
				tree,
				selections,
				serve: [agentStandIn],
			},
			context,
		);

		// One token per mount: a remount makes a new one.
		const tokens: object[] = [];
		function Probe(): ReactNode {
			const token = useRef<object | null>(null);
			if (token.current === null) token.current = {};
			tokens.push(token.current);
			const { workers } = useWorking();
			return (
				<p data-probe="">
					{workers.map((one) => `${one.key}|${one.state}|${one.name}|${one.changes.join(",")}`).join(";")}
				</p>
			);
		}

		page.render(
			<WorkingHere machine={MACHINE} folder={ROOT} read={{ kind: "none" }}>
				<Probe />
			</WorkingHere>,
		);
		await waitFor(() => assert.ok(document.querySelector("[data-probe]") !== null, "probe while unreadable"), WAIT);
		assert.equal(
			document.querySelector("[data-probe]")?.textContent ?? "",
			"",
			"nobody while the project is unreadable",
		);

		page.render(
			<WorkingHere machine={MACHINE} folder={ROOT} read={project()}>
				<Probe />
			</WorkingHere>,
		);
		const expected = `${LIVE}/main|working|DOCK-3 Sign|dock-3-sign`;
		await waitFor(() => {
			const now = document.querySelector("[data-probe]")?.textContent ?? "";
			assert.ok(now === expected, `probe reads "${now}"`);
		}, WAIT);
		assert.equal(new Set(tokens).size, 1, "the children stayed mounted");
	});

	it("updates when a main agent moves from outside the project into it with the same state", async () => {
		const { pageStandIns, standIn, standInValue } = await import("@earendil-works/pi-roam/v1/testing/page");
		const { AgentKind, SessionWorkspace } = await import("@earendil-works/pi-roam/v1/sessions");
		const { WorkingHere } = await import("../working-here.tsx");
		const { useWorking } = await import("../working-context.ts");
		const { WorkingSessions } = await import("../contract.ts");

		const LIVE = "session-live" as unknown as SessionId;
		const SUB = "sub" as unknown as ConversationKey;
		const selections = [{ selection: { name: WorkingSessions.name }, workspace: PI_WORKSPACE, rows: [LIVE] }];
		const tree: StandInPlace = {
			workspace: PI_WORKSPACE,
			kind: Pi.name,
			name: "Root",
			children: [
				{
					...sessionPlace(LIVE as unknown as WorkspaceId, 1, SessionWorkspace.name, "Quay work"),
					things: agentThing("agent-live", AgentKind.name, "Quay work"),
				},
			],
		};
		const talkRow = (
			conversation: ConversationKey,
			name: string,
			location: { readonly machine: MachineId; readonly folder: string } | null,
		): ConversationInfo =>
			({
				conversation,
				name,
				model: null,
				location,
				run: { kind: "busy" },
				lastActivityAt: 100,
			}) as unknown as ConversationInfo;
		const outside = [
			talkRow(MAIN, "main", null),
			talkRow(SUB, "dock-3-sign-checker", { machine: MACHINE, folder: ROOT }),
		];
		const inside = [
			talkRow(MAIN, "main", { machine: MACHINE, folder: ROOT }),
			talkRow(SUB, "dock-3-sign-checker", { machine: MACHINE, folder: ROOT }),
		];
		const talk = standInValue({ rows: outside, moreAfter: false });
		const main = standInValue<ConversationKey | null>(MAIN);
		const none = standInValue(null);
		const empty = standInValue({ rows: [], moreAfter: false });
		const method = async () => null;
		const agentStandIn: StandIn = standIn(
			AgentKind,
			({ self }) =>
				({
					conversations: talk.watch(self),
					model: none.watch(self),
					location: none.watch(self),
					settings: empty.watch(self),
					main: main.watch(self),
					subagents: empty.watch(self),
					archivedSubagents: empty.watch(self),
					setModel: method,
					moveLocation: method,
					setCompaction: method,
					setMain: method,
					addAgent: method,
					setTools: method,
					archiveAgent: method,
				}) as never,
		);

		page = await pageStandIns(
			{
				as: { person: "anna" as unknown as PersonId, name: "Anna", owner: true },
				tree,
				selections,
				serve: [agentStandIn],
			},
			context,
		);

		function Probe(): ReactNode {
			const { workers } = useWorking();
			return (
				<p data-probe="">
					{workers
						.map(
							(one) =>
								`${one.key}|${one.state}|${one.inProject === false ? "outside" : "inside"}|${one.changes.join(",")}`,
						)
						.join(";")}
				</p>
			);
		}

		page.render(
			<WorkingHere machine={MACHINE} folder={ROOT} read={project()}>
				<Probe />
			</WorkingHere>,
		);
		const before = `${LIVE}/main|working|outside|;${LIVE}/sub|working|inside|dock-3-sign`;
		await waitFor(() => {
			const now = document.querySelector("[data-probe]")?.textContent ?? "";
			assert.ok(now === before, `probe reads "${now}" errors ${JSON.stringify(page?.errors.map(String))}`);
		}, WAIT);

		talk.set({ rows: inside, moreAfter: false });
		const after = `${LIVE}/main|working|inside|;${LIVE}/sub|working|inside|dock-3-sign`;
		await waitFor(() => {
			const now = document.querySelector("[data-probe]")?.textContent ?? "";
			assert.ok(now === after, `probe reads "${now}"`);
		}, WAIT);
	});

	it("does not re-render a WorkingContext consumer while a conversation's activity changes", async () => {
		const { pageStandIns, standIn, standInValue } = await import("@earendil-works/pi-roam/v1/testing/page");
		const { AgentKind, SessionWorkspace } = await import("@earendil-works/pi-roam/v1/sessions");
		const { WorkingHere } = await import("../working-here.tsx");
		const { useWorking } = await import("../working-context.ts");
		const { WorkingSessions } = await import("../contract.ts");
		const { useSessionAgent } = await import("@earendil-works/pi-roam/v1/web/sessions");

		const LIVE = "session-live" as unknown as SessionId;
		const selections = [{ selection: { name: WorkingSessions.name }, workspace: PI_WORKSPACE, rows: [LIVE] }];
		const tree: StandInPlace = {
			workspace: PI_WORKSPACE,
			kind: Pi.name,
			name: "Root",
			children: [
				{
					...sessionPlace(LIVE as unknown as WorkspaceId, 1, SessionWorkspace.name, "DOCK-3 Sign"),
					things: agentThing("agent-live", AgentKind.name, "DOCK-3 Sign"),
				},
			],
		};

		const talk = standInValue({ rows: [info("busy", 100, { rounds: 0, step: "thinking" })], moreAfter: false });
		const main = standInValue<ConversationKey | null>(MAIN);
		const none = standInValue(null);
		const empty = standInValue({ rows: [], moreAfter: false });
		const method = async () => null;
		const agentStandIn: StandIn = standIn(
			AgentKind,
			({ self }) =>
				({
					conversations: talk.watch(self),
					model: none.watch(self),
					location: none.watch(self),
					settings: empty.watch(self),
					main: main.watch(self),
					subagents: empty.watch(self),
					archivedSubagents: empty.watch(self),
					setModel: method,
					moveLocation: method,
					setCompaction: method,
					setMain: method,
					addAgent: method,
					setTools: method,
					archiveAgent: method,
				}) as never,
		);

		page = await pageStandIns(
			{
				as: { person: "anna" as unknown as PersonId, name: "Anna", owner: true },
				tree,
				selections,
				serve: [agentStandIn],
			},
			context,
		);

		// Counts every render of the consumer; the witness follows the same agent thing outside WorkingContext, so
		// the test can wait for the change to arrive without touching the consumer.
		let renders = 0;
		function Probe(): ReactNode {
			renders += 1;
			const { workers } = useWorking();
			return (
				<p data-probe="">
					{workers.map((one) => `${one.key}|${one.state}|${one.name}|${one.changes.join(",")}`).join(";")}
				</p>
			);
		}
		function Witness(): ReactNode {
			const hold = useSessionAgent(LIVE, ["conversations"]);
			const row = hold.kind === "ready" ? hold.held.data.conversations.rows[0] : undefined;
			return (
				<p data-witness="">
					{row === undefined ? hold.kind : JSON.stringify({ at: row.lastActivityAt, run: row.run })}
				</p>
			);
		}

		page.render(
			<WorkingHere machine={MACHINE} folder={ROOT} read={project()}>
				<Probe />
				<Witness />
			</WorkingHere>,
		);

		const expected = `${LIVE}/main|working|DOCK-3 Sign|dock-3-sign`;
		await waitFor(() => {
			const now = document.querySelector("[data-probe]")?.textContent ?? "";
			const seen = document.querySelector("[data-witness]")?.textContent ?? "";
			assert.ok(now === expected && seen.includes('"at":100'), `probe "${now}" witness ${seen}`);
		}, WAIT);
		const before = renders;
		talk.set({ rows: [info("busy", 200, { rounds: 2, step: "tools" })], moreAfter: false });
		await waitFor(() => {
			const seen = document.querySelector("[data-witness]")?.textContent ?? "";
			assert.ok(seen.includes('"at":200') && seen.includes('"tools"'), `witness ${seen}`);
		}, WAIT);
		await new Promise((resolve) => setTimeout(resolve, 150));
		assert.equal(renders, before, `the consumer rendered ${renders - before} more times`);
	});
});
