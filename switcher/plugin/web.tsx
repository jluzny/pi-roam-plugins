// The page side. Everything hangs on a section of the coding app's rail that draws nothing in it: it stays mounted
// wherever the app shows (also with the rail collapsed or its drawer closed), holds the lists, so the switcher opens at
// once, remembers what was looked at, and draws the switcher.
import {
	defineFacet,
	PI_WORKSPACE,
	RolePlaces,
	type SessionId,
	Translations,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	type Command,
	command,
	useCommand,
	useHeld,
	useLinks,
	useMessages,
	usePageSlot,
	useSelection,
} from "@earendil-works/pi-roam/v1/web";
import { CodingRailSections } from "@earendil-works/pi-roam/v1/web/coding";
import { useRoute } from "@earendil-works/pi-roam/v1/web/kit";
import { markOf, useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import { SubagentPane } from "@earendil-works/pi-roam/v1/web/subagents";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RecentSessions } from "./contract.ts";
import { focusComposer } from "./focus.ts";
import { History } from "./history.ts";
import { messages } from "./messages.ts";
import { advance, arrange, initialIndex, record } from "./order.ts";
import { switcherPlugin } from "./plugin.ts";
import { type Row, Switcher } from "./switcher.tsx";
import { useWaiting } from "./waiting.ts";

const Next: Command = {
	id: switcherPlugin.id("next"),
	title: messages.message("next"),
	// A browser tab keeps Ctrl+Tab for itself (an app window doesn't): Ctrl+` works in both.
	keys: ["ctrl+tab", "ctrl+`"],
};

const Previous: Command = {
	id: switcherPlugin.id("previous"),
	title: messages.message("previous"),
	keys: ["ctrl+shift+tab", "ctrl+shift+[Backquote]"],
};

/** How many sessions, the last touched first, list their subagents. */
const WITH_SUBAGENTS = 30;

const PLACES = { under: PI_WORKSPACE, kind: SessionWorkspace.name, containers: false, makes: "", activity: true };
const LIST = ["list"] as const;
const SUBAGENTS = ["subagents"] as const;
const SCREEN = switcherPlugin.id("switcher");

type Subagent = { readonly conversation: string; readonly name: string; readonly status: Row["status"] };

/** Open: the keys as they were ordered when it opened, and the selected one. */
type Open = { readonly order: readonly string[]; readonly index: number };

function SwitcherSection({ root }: { readonly root: WorkspaceId }) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const places = useHeld(RolePlaces, PLACES, LIST);
	const recent = useSelection(RecentSessions, { workspace: root, screen: SCREEN });
	const sessions = places.kind === "ready" ? places.held.data.list.rows : undefined;
	const facts = recent.kind === "ready" ? recent.rows : undefined;

	const [subagents, setSubagents] = useState<ReadonlyMap<string, readonly Subagent[]>>(new Map());
	const told = useCallback((session: string, list: readonly Subagent[]) => {
		setSubagents((all) => new Map(all).set(session, list));
	}, []);

	const latest = useMemo(
		() =>
			[...(sessions ?? [])]
				.sort((a, b) => (b.activity?.touchedAt ?? 0) - (a.activity?.touchedAt ?? 0))
				.slice(0, WITH_SUBAGENTS)
				.map((row) => row.workspace as string as SessionId),
		[sessions],
	);

	const route = useRoute();
	const shown = route.kind === "target" && route.target.kind === "workspace" ? route.target.workspace : undefined;
	const [side, part, conversation] = route.kind === "target" ? route.piece : [];
	const current =
		shown === undefined
			? undefined
			: side === "~side" && part === SubagentPane.part && conversation !== undefined
				? `${shown}/${conversation}`
				: shown;

	const waiting = useWaiting();
	const rows = useMemo(() => {
		const all = new Map<string, Row>();
		const byId = new Map(facts?.map((row) => [row.row as string, row]));
		for (const place of sessions ?? []) {
			const fact = byId.get(place.workspace);
			const mark = fact === undefined ? "idle" : markOf(fact);
			const attention = place.activity?.attention;
			// A session right below the Pi has no project: its path is the Pi and itself.
			const project = place.path.length > 2 ? place.path.at(-2) : undefined;
			const where = { space: project?.name ?? "", spaceId: project?.workspace ?? "" };
			all.set(place.workspace, {
				...where,
				key: place.workspace,
				session: place.workspace,
				label: place.name || t("unnamed"),
				status: waiting.has(place.workspace)
					? "needs-you"
					: attention === "needs-you" || attention === "failed" || attention === "working"
						? attention
						: mark,
			});
			// A session no longer among the latest is not followed: what was last told of it may be long gone.
			const followed = latest.includes(place.workspace as string as SessionId);
			for (const sub of (followed ? subagents.get(place.workspace) : undefined) ?? []) {
				const key = `${place.workspace}/${sub.conversation}`;
				all.set(key, {
					...where,
					key,
					session: place.workspace,
					conversation: sub.conversation,
					label: sub.name,
					status: waiting.has(key) ? "needs-you" : sub.status,
				});
			}
		}
		return all;
	}, [sessions, latest, facts, subagents, waiting, t]);

	const [history, setHistory] = usePageSlot(History);
	// Only what is listed counts as looked at: a project's or a settings page's address is no session.
	const seen = current !== undefined && rows.has(current) ? current : undefined;
	useEffect(() => {
		if (seen !== undefined) setHistory((before) => record(before, seen));
	}, [seen, setHistory]);

	const [open, setOpen] = useState<Open>();
	const move = (delta: number) => {
		if (open !== undefined) {
			setOpen({ ...open, index: advance(open.index, delta, open.order.length) });
			return;
		}
		const order = arrange(history, [...rows.values()], seen);
		const start = initialIndex(order, seen);
		setOpen({ order, index: delta > 0 ? start : advance(0, -1, order.length) });
	};
	useCommand(Next, () => move(1));
	useCommand(Previous, () => move(-1));

	const finish = (key: string | undefined) => {
		setOpen(undefined);
		const row = key === undefined ? undefined : rows.get(key);
		if (row === undefined) return;
		focusComposer(row.session, row.conversation);
		if (row.key === current) return;
		const target = { kind: "workspace", workspace: row.session } as const;
		if (row.conversation === undefined) links.open(target);
		else links.open(target, { kind: "piece", piece: ["~side", SubagentPane.part, row.conversation] });
	};

	return (
		<>
			{latest.map((session) => (
				<Subagents key={session} onList={told} session={session} />
			))}
			{open === undefined ? null : (
				<Switcher
					index={open.index}
					onFinish={finish}
					onMove={move}
					onSelect={(index) => setOpen({ ...open, index })}
					rows={open.order.flatMap((key) => rows.get(key) ?? [])}
				/>
			)}
		</>
	);
}

/** Tells the section one session's subagents, those not archived; draws nothing. */
function Subagents({
	session,
	onList,
}: {
	readonly session: SessionId;
	readonly onList: (session: string, list: readonly Subagent[]) => void;
}) {
	const agent = useSessionAgent(session, SUBAGENTS);
	const rows = agent.kind === "ready" ? agent.held.data.subagents.rows : undefined;
	useEffect(() => {
		if (rows === undefined) return;
		onList(
			session,
			rows.map((row) => ({
				conversation: row.conversation,
				name: row.name,
				status: row.run.kind === "busy" ? "working" : row.run.kind === "failed" ? "failed" : "idle",
			})),
		);
	}, [session, rows, onList]);
	return null;
}

export default defineFacet((_host, self) => {
	command(self, Next);
	command(self, Previous);
	self.contribute(CodingRailSections, [
		{ slot: "body", part: switcherPlugin.id("switcher"), order: 1000, component: SwitcherSection },
	]);
	self.contribute(Translations, messages.translations);
});
