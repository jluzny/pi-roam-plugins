// The Agents section of the Tasks pane: the session's main agent and its working subagents, each with its state and
// Open. Reads only what the page already holds; Open goes to the agent's session or its subagent tab, as Plan & OpenSpec
// does.

import { Button } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ConversationInfo } from "@earendil-works/pi-roam/v1/sessions";
import { useLinks, useMessages } from "@earendil-works/pi-roam/v1/web";
import { SubagentPane } from "@earendil-works/pi-roam/v1/web/subagents";
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import type { ReactNode } from "react";
import { messages } from "./messages.ts";
import styles from "./tasks.module.css";

/** A conversation's run as the Agents section shows it: failed, working, or quiet (idle and stopped). */
export type AgentState = "failed" | "working" | "idle";

/** One agent of the session as the Agents section lists it. */
export type SessionAgent = {
	readonly key: string;
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	readonly main: boolean;
	readonly name: string;
	readonly sessionName: string;
	readonly state: AgentState;
};

const ORDER: Readonly<Record<AgentState, number>> = { failed: 0, working: 1, idle: 2 };

/**
 * The session's agents as the Tasks pane lists them: its main agent always (idle or not), and its subagents only while
 * they work or failed. Archived subagents are not in the reported conversations; finished ones stay out so they do not
 * pile up. Sorted failed, working, idle, then by name.
 */
export function sessionAgentsOf(
	conversations: readonly ConversationInfo[],
	mainKey: ConversationKey | null,
	session: SessionId,
	sessionName: string,
): readonly SessionAgent[] {
	const agents: SessionAgent[] = [];
	for (const row of conversations) {
		const main = mainKey !== null && row.conversation === mainKey;
		const state: AgentState = row.run.kind === "busy" ? "working" : row.run.kind === "failed" ? "failed" : "idle";
		if (!main && state === "idle") continue;
		agents.push({
			key: `${session}/${row.conversation}`,
			session,
			conversation: row.conversation,
			main,
			name: main ? sessionName : row.name,
			sessionName,
			state,
		});
	}
	return agents.sort(
		(a, b) =>
			ORDER[a.state] - ORDER[b.state] ||
			a.name.localeCompare(b.name) ||
			a.sessionName.localeCompare(b.sessionName) ||
			a.key.localeCompare(b.key),
	);
}

function AgentMark({ state }: { readonly state: AgentState }): ReactNode {
	return (
		<span aria-hidden="true" className={styles.agentMark} data-state={state}>
			{state === "working" ? <WorkingMark working /> : <span className={styles.agentDot} data-task-agent-dot="" />}
		</span>
	);
}

const STATE_KEYS = {
	working: "agentWorking",
	failed: "agentFailed",
	idle: "agentIdle",
} as const;

/** The Agents section: nothing while there are no agents to show. */
export function AgentsSection({ agents }: { readonly agents: readonly SessionAgent[] }): ReactNode {
	const { t } = useMessages(messages);
	const links = useLinks();
	if (agents.length === 0) return null;
	const open = (agent: SessionAgent) => {
		const target = { kind: "workspace" as const, workspace: agent.session };
		if (agent.main) {
			// Name the app: from another app's page a bare piece would stay there.
			links.open(target, { kind: "app", app: CodingApp });
			return;
		}
		links.open(target, {
			kind: "app",
			app: CodingApp,
			piece: ["~side", SubagentPane.part, agent.conversation],
		});
	};
	return (
		<section className={styles.agents} data-task-agents="">
			<h3 className={styles.agentsTitle}>{t("agentsTitle")}</h3>
			<ul className={styles.agentRows}>
				{agents.map((agent) => {
					const name = agent.name === "" ? t("unnamed") : agent.name;
					return (
						<li className={styles.agentLine} data-state={agent.state} data-task-agent={agent.key} key={agent.key}>
							<AgentMark state={agent.state} />
							<span className={styles.agentState} data-state={agent.state}>
								{t(STATE_KEYS[agent.state])}
							</span>
							<span className={styles.agentName}>{name}</span>
							<span className={styles.agentEnd}>
								{!agent.main && agent.sessionName !== "" ? (
									<span className={styles.agentQuiet}>{agent.sessionName}</span>
								) : null}
								<Button
									aria-label={t("openAgentNamed", name)}
									className={styles.agentOpen}
									data-task-open-agent={agent.key}
									density="compact"
									hierarchy="tertiary"
									onClick={() => open(agent)}
								>
									{t("openAgent")}
								</Button>
							</span>
						</li>
					);
				})}
			</ul>
		</section>
	);
}
