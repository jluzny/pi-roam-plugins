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
 * The session's agents as the Tasks pane lists them: its main agent first (idle or not), then its subagents under it,
 * only while they work or failed. Archived subagents are not in the reported conversations; finished ones stay out so
 * they do not pile up. Subagents sort failed, working, then by name.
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
	const main = agents.find((agent) => agent.main);
	const subagents = agents
		.filter((agent) => !agent.main)
		.sort(
			(a, b) =>
				ORDER[a.state] - ORDER[b.state] ||
				a.name.localeCompare(b.name) ||
				a.sessionName.localeCompare(b.sessionName) ||
				a.key.localeCompare(b.key),
		);
	return main === undefined ? subagents : [main, ...subagents];
}

function AgentMark({ state, label }: { readonly state: AgentState; readonly label: string }): ReactNode {
	return (
		<span aria-hidden="true" className={styles.agentMark} data-state={state} data-task-agent-mark="" title={label}>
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
					const word = t(STATE_KEYS[agent.state]);
					return (
						<li
							className={agent.main ? styles.agentLine : `${styles.agentLine} ${styles.agentSub}`}
							data-state={agent.state}
							data-task-agent={agent.key}
							key={agent.key}
						>
							<AgentMark label={word} state={agent.state} />
							{agent.main ? null : <span className={styles.hidden}>{t("subagent")}</span>}
							<span className={styles.agentName} data-task-agent-name="">
								{name}
							</span>
							<span
								className={agent.state === "failed" ? styles.agentFailed : styles.hidden}
								data-state={agent.state}
								data-task-agent-state=""
							>
								{word}
							</span>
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
						</li>
					);
				})}
			</ul>
		</section>
	);
}
