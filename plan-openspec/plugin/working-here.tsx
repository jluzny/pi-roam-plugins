// Follows who works on the project `read` and tells the views in `children` (`WorkingContext`): the person's
// sessions from their list, and for each followed session its agent thing's conversations. Everything is read on the
// page, as the person; nothing here starts a worker or writes. A loading, refused or failed list just means no marks.

import { PI_WORKSPACE, type SessionId, sessionOf } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ConversationInfo } from "@earendil-works/pi-roam/v1/sessions";
import { useLinks, useSelection, useWorkspace } from "@earendil-works/pi-roam/v1/web";
import { useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { SubagentPane } from "@earendil-works/pi-roam/v1/web/subagents";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type ProjectRead, WorkingSessions } from "./contract.ts";
import { openspecPlugin } from "./plugin.ts";
import { useAsking } from "./waiting.ts";
import { type Agent, type Where, workersIn } from "./working.ts";
import { NOBODY, type Worker, type Working, WorkingContext } from "./working-context.ts";

/** The sessions followed from the list: the first of them, busiest first. */
const FOLLOWED = 30;

/** What a session's agents are: the session's own name and its conversations as `Agent`s. */
function agentsOf(
	conversations: readonly ConversationInfo[],
	mainKey: ConversationKey | null,
	session: SessionId,
	sessionName: string,
): Agent[] {
	return conversations.map((row) => {
		const main = mainKey !== null && row.conversation === mainKey;
		const run = row.run.kind === "busy" ? "busy" : row.run.kind === "failed" ? "failed" : "idle";
		return {
			session,
			sessionName,
			conversation: row.conversation,
			main,
			name: main ? sessionName : row.name,
			run,
			machine: row.location?.machine ?? "",
			folder: row.location?.folder ?? "",
		};
	});
}

/** What tells one report of agents from another: only these fields make a difference to the views. */
function signatureOf(agents: readonly Agent[]): string {
	return agents
		.map((one) => [
			one.session,
			one.sessionName,
			one.conversation,
			one.main,
			one.name,
			one.run,
			one.machine,
			one.folder,
		])
		.join("\n");
}

/** A session's agents told to `ReadyHere`: the session, its name, its agents. */
type Part = { readonly session: SessionId; readonly sessionName: string; readonly agents: readonly Agent[] };

const NO_WORKERS: readonly Worker[] = [];

/**
 * Follows who works on the project `read` and tells the views in `children` (`WorkingContext`). The provider wraps
 * `children` in every state of `read`, so what they draw stays mounted when the project becomes readable.
 */
export function WorkingHere(props: {
	readonly machine: MachineId;
	readonly folder: string;
	readonly read: ProjectRead;
	readonly children: ReactNode;
}): ReactNode {
	return (
		<Followed folder={props.folder} machine={props.machine} read={props.read}>
			{props.children}
		</Followed>
	);
}

/** The provider, mounted in every state of `read`: nobody while the project isn't readable, its agents once it is. */
function Followed({
	machine,
	folder,
	read,
	children,
}: {
	readonly machine: MachineId;
	readonly folder: string;
	readonly read: ProjectRead;
	readonly children: ReactNode;
}): ReactNode {
	const project = read.kind === "ready" ? read : undefined;
	const pi = useWorkspace(PI_WORKSPACE, ["info"]);
	const workspace = pi.kind === "ready" ? pi.held.data.info.workspace : PI_WORKSPACE;
	const selection = useSelection(WorkingSessions, { workspace, screen: openspecPlugin.id("working") });
	const asking = useAsking();
	const links = useLinks();
	const [parts, setParts] = useState<ReadonlyMap<SessionId, Part>>(() => new Map());

	const told = useCallback((session: SessionId, sessionName: string, agents: readonly Agent[]) => {
		setParts((before) => {
			const now = before.get(session);
			if (now !== undefined && now.sessionName === sessionName && signatureOf(now.agents) === signatureOf(agents))
				return before;
			const next = new Map(before);
			next.set(session, { session, sessionName, agents });
			return next;
		});
	}, []);
	const gone = useCallback((session: SessionId) => {
		setParts((before) => {
			if (!before.has(session)) return before;
			const next = new Map(before);
			next.delete(session);
			return next;
		});
	}, []);

	const listed = project !== undefined && selection.kind === "ready" ? selection.rows : [];
	const followed: { readonly session: SessionId; readonly name: string }[] = [];
	if (project !== undefined) {
		const seen = new Set<SessionId>();
		const names = new Map<SessionId, string>();
		for (const row of listed) names.set(sessionOf(row.row), row.name);
		for (const row of listed.slice(0, FOLLOWED)) {
			const session = sessionOf(row.row);
			if (seen.has(session)) continue;
			seen.add(session);
			followed.push({ session, name: row.name });
		}
		// A session with an open question is followed even beyond those, with the asker's words for its name.
		for (const one of asking.values()) {
			if (seen.has(one.session)) continue;
			seen.add(one.session);
			followed.push({ session: one.session, name: names.get(one.session) ?? one.asker });
		}
	}

	const agents = useMemo(() => [...parts.values()].flatMap((part) => part.agents), [parts]);
	const where = useMemo<Where | undefined>(
		() => (project === undefined ? undefined : { machine, folder, project }),
		[machine, folder, project],
	);
	const askingKeys = useMemo(() => new Set(asking.keys()), [asking]);
	const workers = useMemo(
		() => (where === undefined ? NO_WORKERS : workersIn(agents, askingKeys, where)),
		[where, agents, askingKeys],
	);
	const open = useCallback(
		(worker: Worker) => {
			const target = { kind: "workspace" as const, workspace: worker.session };
			if (worker.main) {
				// Name the app: from another app's page a bare piece would stay there.
				links.open(target, { kind: "app", app: CodingApp });
				return;
			}
			links.open(target, {
				kind: "app",
				app: CodingApp,
				piece: ["~side", SubagentPane.part, worker.conversation],
			});
		},
		[links],
	);
	// The same value while the same agents are shown: an agent's step draws nothing around it again.
	const value = useMemo<Working>(() => ({ workers, open }), [workers, open]);
	const kept = useRef<{ readonly signature: string; readonly value: Working } | undefined>(undefined);
	const signature = JSON.stringify(
		workers.map((worker) => [
			worker.key,
			worker.session,
			worker.conversation,
			worker.main,
			worker.name,
			worker.sessionName,
			worker.state,
			worker.changes,
			worker.inProject,
		]),
	);
	if (kept.current?.signature !== signature || kept.current.value.open !== open) kept.current = { signature, value };
	const shown = project === undefined ? NOBODY : kept.current.value;

	return (
		<WorkingContext.Provider value={shown}>
			{followed.map(({ session, name }) => (
				<SessionAgents key={session} name={name} onAgents={told} onGone={gone} session={session} />
			))}
			{children}
		</WorkingContext.Provider>
	);
}

/**
 * One followed session's agents, telling them to the provider only when name, state, machine or folder changed; taking
 * them back when it goes or its agent thing is refused. Draws nothing.
 */
function SessionAgents({
	session,
	name,
	onAgents,
	onGone,
}: {
	readonly session: SessionId;
	readonly name: string;
	readonly onAgents: (session: SessionId, name: string, agents: readonly Agent[]) => void;
	readonly onGone: (session: SessionId) => void;
}): null {
	const hold = useSessionAgent(session, ["conversations", "main"]);
	const ready = hold.kind === "ready" ? hold.held.data : undefined;
	const agents = ready === undefined ? undefined : agentsOf(ready.conversations.rows, ready.main, session, name);
	const signature = agents === undefined ? undefined : signatureOf(agents);
	const told = useRef<string | undefined>(undefined);
	const callbacks = useRef({ onAgents, onGone });
	callbacks.current = { onAgents, onGone };
	// biome-ignore lint/correctness/useExhaustiveDependencies: the signature is what changed means; the rest is how it is told.
	useEffect(() => {
		if (hold.kind === "unavailable" || hold.kind === "failed") {
			told.current = undefined;
			callbacks.current.onGone(session);
			return;
		}
		if (signature === undefined || signature === told.current) return;
		told.current = signature;
		callbacks.current.onAgents(session, name, agents ?? []);
	}, [hold.kind, signature, session, name]);
	useEffect(
		() => () => {
			told.current = undefined;
			callbacks.current.onGone(session);
		},
		[session],
	);
	return null;
}
