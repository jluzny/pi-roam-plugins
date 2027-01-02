// Machine right, settings rules, place resolution and conversation location for the server facet.
import * as pi from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { checkMachine, machineAnswer, machineAvailable } from "@earendil-works/pi-roam/v1/server/environments";
import { nearestDefaults } from "@earendil-works/pi-roam/v1/server/sessions";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import * as c from "../contract.ts";
import { chosenEntries, mergeSettings } from "../core/index.ts";

type X = pi.Ctx<pi.PiRoamPrincipal>;
const wsOf = (s: pi.SessionId) => s as unknown as pi.WorkspaceId;
const thisDevice = async (root: X): Promise<pi.ThingId> =>
	(await root.get(OneThing, { kind: ThisDevice.name })).thing.value;

export { mergeSettings };
export const initialSettings = (patch: c.SomeSettings): c.Settings => mergeSettings(c.DEFAULT_SETTINGS, patch);

export function usedProfiles(s: c.Settings, created: readonly c.CreatedEntry[]): string[] {
	const every = [s.profile, ...chosenEntries(s, created).map((entry) => entry.profile)];
	return [...new Set(every.filter((p) => p !== ""))].sort();
}

export function needsMachineRight(cur: c.Settings, next: c.Settings, created: readonly c.CreatedEntry[]): boolean {
	if (next.profile !== cur.profile) return true;
	// A listed skill of another profile opens that profile, under `all` too.
	const used = new Set(usedProfiles(cur, created));
	return next.skills.listed.some((e) => !used.has(e.profile));
}

async function machineAt(root: X, w: pi.WorkspaceId, caller: pi.Caller) {
	const device = await thisDevice(root);
	return { device, answer: await machineAnswer(await root.get(Things, {}), w, device, caller, root) };
}
export const machineAllowed = async (root: X, w: pi.WorkspaceId, caller: pi.Caller): Promise<boolean> =>
	machineAvailable(caller, (await machineAt(root, w, caller)).answer);
export async function requireMachine(root: X, w: pi.WorkspaceId, caller: pi.Caller): Promise<void> {
	const { device, answer } = await machineAt(root, w, caller);
	checkMachine(device, caller, answer);
}

export async function workspaceInfo(root: X, w: pi.WorkspaceId) {
	const place = await root.get(pi.Workspace, { workspace: w });
	try {
		return await pi.until(place.info, (v) => v !== undefined, root);
	} finally {
		place.release();
	}
}
/** The name of `session`, `""` when it has none or is gone. */
export async function sessionName(root: X, session: pi.SessionId): Promise<string> {
	const info = await workspaceInfo(root, wsOf(session));
	return info.present ? info.name : "";
}
async function folderOn(root: X, w: pi.WorkspaceId): Promise<string | undefined> {
	const defaults = await nearestDefaults(w, root);
	if (defaults.location?.kind !== "folder") return undefined;
	const { machine, folder } = defaults.location.location;
	const device = await thisDevice(root);
	return device !== "" && machine === device ? folder : undefined;
}
export async function projectFolderOf(root: X, w: pi.WorkspaceId): Promise<string | undefined> {
	for (let cur: pi.WorkspaceId | null = w, n = 0; cur !== null && n < 64; n++) {
		const info = await workspaceInfo(root, cur);
		if (info.parent === null) return undefined;
		if (info.kind === Project.name) return await folderOn(root, cur).catch(() => undefined);
		cur = info.parent;
	}
	return undefined;
}

async function listRows(root: X, w: pi.WorkspaceId, kind: pi.KindName) {
	const listed = await root.get(pi.ThingsList, { workspace: w, kind, from: "" });
	const watch = await listed.list.watch(root);
	try {
		return watch.value.rows;
	} finally {
		await watch.stop();
		listed.release();
	}
}

/**
 * Whether "Inherit things" is off at a place from `w` up to below `home`. Pi Roam shows a kind that asks a rung there
 * (`placeAtLeast`) all the same; the bridge doesn't use a setting from above through such a place.
 */
export async function quietBetween(
	w: pi.WorkspaceId,
	home: pi.WorkspaceId,
	read: (place: pi.WorkspaceId) => ReturnType<typeof workspaceInfo>,
): Promise<boolean> {
	let cur: pi.WorkspaceId | null = w;
	for (let n = 0; cur !== null && cur !== home && n < 64; n++) {
		const info: Awaited<ReturnType<typeof workspaceInfo>> = await read(cur);
		if (!info.present || !info.showsThings) return true;
		cur = info.parent;
	}
	return cur !== home;
}

/**
 * The setting in effect at `w` (`near`: the nearest its list gives there, unless it comes from above through a place
 * with "Inherit things" off), and `off`: whether Hermes was turned off there (none in effect, or one hidden).
 */
export async function settingsAt(
	root: X,
	w: pi.WorkspaceId,
): Promise<{ near: c.SettingsId | undefined; off: boolean }> {
	const rows = await listRows(root, w, c.SettingsKind.name);
	const row = rows.filter((e) => e.hidden !== true).at(-1);
	const near =
		row === undefined || (row.from !== null && (await quietBetween(w, row.from, (at) => workspaceInfo(root, at))))
			? undefined
			: pi.idOf(c.SettingsKind, row as never);
	return { near, off: near === undefined || rows.some((e) => e.hidden === true) };
}

export async function placeForSession(root: X, session: pi.SessionId): Promise<c.SettingsId | undefined> {
	return (await settingsAt(root, wsOf(session))).near;
}

/** This conversation's machine: the worker's reported location, else the session's choices. */
export async function worksOnServerMachine(root: X, session: pi.SessionId, conversation: string): Promise<boolean> {
	const device = await thisDevice(root);
	if (device === "") return false;
	const workspace = wsOf(session);
	const row = (await listRows(root, workspace, AgentKind.name)).filter((e) => e.hidden !== true).at(-1);
	const agentThing = row === undefined ? undefined : pi.idOf(AgentKind, row as never);
	if (agentThing === undefined) return false;
	const agent = await root.get(AgentKind.contract, { workspace, thing: agentThing }).catch(() => undefined);
	if (agent === undefined) return false;
	try {
		const reported = (await pi.until(agent.conversations, (v) => v !== undefined, root)).rows.find(
			(e) => e.conversation === conversation,
		);
		if (reported !== undefined) return reported.location?.machine === device;
		const settings = await pi.until(agent.settings, (v) => v !== undefined, root);
		const own = await pi.until(agent.location, (v) => v !== undefined, root);
		const main = await pi.until(agent.main, (v) => v !== undefined, root);
		const ownOf = (key: string | null): Location | null | undefined =>
			key === null ? undefined : settings.rows.find((e) => e.conversation === key)?.location;
		const mainOwn = ownOf(main);
		const keyOwn = conversation === main ? undefined : ownOf(conversation);
		const chosen = keyOwn === undefined ? (mainOwn === undefined ? own : mainOwn) : keyOwn;
		return chosen !== null && chosen !== undefined && chosen.machine === device;
	} finally {
		agent.release();
	}
}
