// The plugin on the server: the Hermes memory kind (an override kind whose fields live in keyed documents), the
// Python bridge (`bridge.ts`, one process per Pi; reads are read-only, writes are Pi Roam's own pinned facts) and the
// contracts the worker and the page read here. The mapping is read on the server from the caller's session
// (`mapping.ts`): a worker's request never names a profile.

import { existsSync } from "node:fs";
import { allow, type Ctx, constant, defineFacet, deny, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { ServerRuntime, thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	BridgeManager,
	type BridgeOutcome,
	installBridge,
	listProfiles,
	resolveHermesHome,
	stopActiveBridge,
	WRITE_DEADLINE_MS,
} from "./bridge.ts";
import {
	type CorrectAnswer,
	type ForgetAnswer,
	HermesMemoryBridge,
	HermesMemoryKind,
	HermesProfiles,
	type MemoryItem,
	type MemorySource,
	type MemoryVeracity,
	type ReadAnswer,
	type RecallAnswer,
	type RememberAnswer,
	type SectionAnswer,
	type SomeHermesMemoryValue,
	type Unavailable,
} from "./contract.ts";
import { type Mapping, resolveMapping } from "./mapping.ts";
import { profileDbPath, sectionText } from "./memory.ts";
import { HermesMemoryStore, serveMemoryStore } from "./store.ts";

export default defineFacet((host) => {
	// A reload's new facet stops the Python process the one before left running, before any request arrives.
	stopActiveBridge();
	// Made at the first session's first request (a facet setup reads no registry; a session's object does), one for the
	// whole server.
	let bridge: BridgeManager | undefined;
	const bridgeFor = (runtime: ServerRuntime): BridgeManager => {
		if (bridge === undefined) {
			const hermesHome = () => resolveHermesHome(runtime.home);
			bridge = new BridgeManager({ hermesHome, idleMs: idleMsFromEnv() });
			installBridge(bridge);
		}
		return bridge;
	};

	serveMemoryStore(host);
	thingServer(host, HermesMemoryKind, {
		implement: ({ thing, self }) => {
			const store = self.get(HermesMemoryStore, {});
			const values = store.values.at(thing);
			const saving = store.saving.at(thing);
			return {
				profile: () => self.derive([values], ([value]) => value.profile),
				includeRaw: () => self.derive([values], ([value]) => value.includeRaw),
				allowSaving: () => self.derive([saving], ([value]) => value.allowSaving),
				set: (given, ctx) => store.set({ thing, values: given }, ctx),
			};
		},
		making: async ({ thing, input }, ctx) => {
			const given: SomeHermesMemoryValue = {};
			if (input.profile !== undefined) given.profile = input.profile;
			if (input.includeRaw !== undefined) given.includeRaw = input.includeRaw;
			if (input.allowSaving !== undefined) given.allowSaving = input.allowSaving;
			if (given.profile === undefined && given.includeRaw === undefined && given.allowSaving === undefined) return;
			await (await ctx.get(HermesMemoryStore, {})).set({ thing, values: given }, ctx);
		},
		deleted: async (thing, ctx) => {
			await (await ctx.get(HermesMemoryStore, {})).clear({ thing }, ctx);
		},
		// Version 1 holders keep `profile` and `includeRaw`; version 2 only added `allowSaving`, the optional `set` field
		// and the `read` tick's gift of it.
		accepts: { 1: { methods: { set: { args: (old) => old } } } },
	});

	host.serve(
		HermesMemoryBridge,
		(_params, _principal, admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const running = bridgeFor(runtime.value);
			const hermesHome = () => resolveHermesHome(runtime.value.home);
			const asRoot = <T>(fn: (root: Ctx<PiRoamPrincipal>) => Promise<T>, ctx: Ctx<PiRoamPrincipal>) =>
				runtime.value.host.root(fn, ctx);
			return {
				recall: ({ query, limit }, ctx) =>
					asRoot(async (root) => {
						const mapping = await resolveMapping(root, admitted.session);
						return recallFor(running, hermesHome(), mapping, query, limit ?? 8);
					}, ctx),
				read: ({ id }, ctx) =>
					asRoot(async (root) => {
						const mapping = await resolveMapping(root, admitted.session);
						return readFor(running, hermesHome(), mapping, id);
					}, ctx),
				section: (_args, ctx) =>
					asRoot(async (root) => {
						const mapping = await resolveMapping(root, admitted.session);
						return sectionFor(running, hermesHome(), mapping);
					}, ctx),
				remember: ({ text, source, veracity, validUntil, tags }, ctx) =>
					asRoot(async (root) => {
						const mapping = await resolveMapping(root, admitted.session);
						return rememberFor(running, hermesHome(), mapping, admitted.session, {
							text,
							source,
							veracity,
							validUntil,
							tags,
						});
					}, ctx),
				correct: ({ id, text, veracity }, ctx) =>
					asRoot(async (root) => {
						const mapping = await resolveMapping(root, admitted.session);
						return correctFor(running, hermesHome(), mapping, id, text, veracity);
					}, ctx),
				forget: ({ id }, ctx) =>
					asRoot(async (root) => {
						const mapping = await resolveMapping(root, admitted.session);
						return forgetFor(running, hermesHome(), mapping, id);
					}, ctx),
			};
		},
		{
			// The session comes from the caller's principal, never from the request: a worker reaches only its own session.
			admit: (_params, principal) =>
				constant(
					principal.kind === "worker"
						? allow({ session: principal.session })
						: deny("local.mnemosyne: a session's worker only"),
				),
		},
	);

	host.serve(
		HermesProfiles,
		(_params, _principal, _admitted, self) => {
			const runtime = self.registry(ServerRuntime);
			const listed = listProfiles(resolveHermesHome(runtime.value.home));
			return { profiles: constant(listed.profiles), problem: constant(listed.problem) };
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "person" ? allow({}) : deny("local.mnemosyne: the profile list is for people")),
		},
	);
});

/** The chosen mapping, checked against this machine: a profile that is not here answers `missing-profile`. */
type Chosen = {
	readonly profile: string;
	readonly includeRaw: boolean;
	readonly allowSaving: boolean;
	readonly project: string | undefined;
};

function chosen(hermesHome: string, mapping: Mapping): Chosen | Unavailable {
	if (mapping.kind === "none") {
		return unavailable(
			"no-mapping",
			"Hermes memory is not set here: no Hermes memory mapping applies in this session.",
		);
	}
	if (mapping.kind === "no-profile") {
		return unavailable(
			"no-profile",
			"No Hermes profile is chosen for Hermes memory here; a person chooses one in its Settings.",
		);
	}
	const db = profileDbPath(hermesHome, mapping.profile);
	if (db === undefined) {
		return unavailable("bad-request", `"${mapping.profile}" is not a valid Hermes profile name.`);
	}
	if (!existsSync(db)) {
		return unavailable(
			"missing-profile",
			`Hermes profile "${mapping.profile}" has no Mnemosyne database on this machine; Hermes memory is off here.`,
		);
	}
	return {
		profile: mapping.profile,
		includeRaw: mapping.includeRaw,
		allowSaving: mapping.allowSaving,
		project: mapping.project,
	};
}

/** Refuses saving when the mapping has its saving switch off. */
function savingOff(ready: Chosen): Unavailable | undefined {
	if (ready.allowSaving) return undefined;
	return unavailable(
		"saving-off",
		"Saving is off for Hermes memory here; a person can turn saving on in its Settings.",
	);
}

async function recallFor(
	bridge: BridgeManager,
	hermesHome: string,
	mapping: Mapping,
	query: string,
	limit: number,
): Promise<RecallAnswer> {
	const ready = chosen(hermesHome, mapping);
	if ("kind" in ready) return ready;
	const outcome = await bridge.request<{ results: MemoryItem[]; hiddenRaw: number }>({
		op: "recall",
		profile: ready.profile,
		query,
		limit,
		includeRaw: ready.includeRaw,
		project: ready.project ?? null,
	});
	if (outcome.kind !== "ok") return unavailable(outcome.reason, outcome.message);
	return {
		kind: "ok",
		profile: ready.profile,
		results: outcome.result.results,
		hiddenRaw: outcome.result.hiddenRaw,
	};
}

async function readFor(bridge: BridgeManager, hermesHome: string, mapping: Mapping, id: string): Promise<ReadAnswer> {
	const ready = chosen(hermesHome, mapping);
	if ("kind" in ready) return ready;
	const outcome = await bridge.request<{ found: boolean; item?: MemoryItem; pinned?: boolean }>({
		op: "read",
		profile: ready.profile,
		id,
		includeRaw: ready.includeRaw,
	});
	if (outcome.kind !== "ok") return unavailable(outcome.reason, outcome.message);
	if (!outcome.result.found || outcome.result.item === undefined) {
		return unavailable("not-found", `No fact with id "${id}" is in Hermes profile "${ready.profile}".`);
	}
	return { kind: "ok", profile: ready.profile, item: outcome.result.item, pinned: outcome.result.pinned === true };
}

async function sectionFor(bridge: BridgeManager, hermesHome: string, mapping: Mapping): Promise<SectionAnswer> {
	const ready = chosen(hermesHome, mapping);
	if ("kind" in ready) {
		// No mapping or no profile chosen: no prompt section at all. A chosen profile that is missing or a bridge that
		// fails: no section either, and the tool answers say why.
		return ready.reason === "no-mapping" || ready.reason === "no-profile" ? { kind: "none" } : ready;
	}
	if (ready.project === undefined) return { kind: "none" };
	const outcome = await bridge.request<{ facts: MemoryItem[] }>({
		op: "pinned",
		profile: ready.profile,
		project: ready.project,
		includeRaw: ready.includeRaw,
	});
	if (outcome.kind !== "ok") return unavailable(outcome.reason, outcome.message);
	const text = sectionText({ profile: ready.profile, project: ready.project, facts: outcome.result.facts });
	return text === undefined ? { kind: "none" } : { kind: "ok", text };
}

async function rememberFor(
	bridge: BridgeManager,
	hermesHome: string,
	mapping: Mapping,
	session: string,
	fact: {
		readonly text: string;
		readonly source: MemorySource;
		readonly veracity: MemoryVeracity;
		readonly validUntil?: string;
		readonly tags?: readonly string[];
	},
): Promise<RememberAnswer> {
	const ready = chosen(hermesHome, mapping);
	if ("kind" in ready) return ready;
	const off = savingOff(ready);
	if (off !== undefined) return off;
	if (ready.project === undefined) {
		return unavailable(
			"no-project",
			"Saving needs a project: this session is not in a project, so there is no project name for the fact.",
		);
	}
	const outcome = await bridge.request<{ duplicate: boolean; pinned: boolean; item: MemoryItem }>(
		{
			op: "remember",
			profile: ready.profile,
			project: ready.project,
			session,
			text: fact.text,
			source: fact.source,
			veracity: fact.veracity,
			validUntil: fact.validUntil ?? null,
			tags: fact.tags === undefined ? [] : [...fact.tags],
		},
		{ deadlineMs: writeDeadlineMs() },
	);
	if (outcome.kind !== "ok") return writeFailure("remember", outcome);
	return {
		kind: "ok",
		profile: ready.profile,
		item: outcome.result.item,
		pinned: outcome.result.pinned === true,
		duplicate: outcome.result.duplicate === true,
	};
}

async function correctFor(
	bridge: BridgeManager,
	hermesHome: string,
	mapping: Mapping,
	id: string,
	text: string,
	veracity: MemoryVeracity | undefined,
): Promise<CorrectAnswer> {
	const ready = chosen(hermesHome, mapping);
	if ("kind" in ready) return ready;
	const off = savingOff(ready);
	if (off !== undefined) return off;
	const outcome = await bridge.request<{ pinned: boolean; item: MemoryItem }>(
		{
			op: "correct",
			profile: ready.profile,
			id,
			text,
			veracity: veracity ?? null,
			project: ready.project ?? null,
		},
		{ deadlineMs: writeDeadlineMs() },
	);
	if (outcome.kind !== "ok") return writeFailure("correct", outcome);
	return {
		kind: "ok",
		profile: ready.profile,
		item: outcome.result.item,
		pinned: outcome.result.pinned === true,
	};
}

async function forgetFor(
	bridge: BridgeManager,
	hermesHome: string,
	mapping: Mapping,
	id: string,
): Promise<ForgetAnswer> {
	const ready = chosen(hermesHome, mapping);
	if ("kind" in ready) return ready;
	const off = savingOff(ready);
	if (off !== undefined) return off;
	const outcome = await bridge.request<{ id: string }>(
		{ op: "forget", profile: ready.profile, id },
		{ deadlineMs: writeDeadlineMs() },
	);
	if (outcome.kind !== "ok") return writeFailure("forget", outcome);
	return { kind: "ok", profile: ready.profile, id: outcome.result.id };
}

function unavailable(reason: Unavailable["reason"], message: string): Unavailable {
	return { kind: "unavailable", reason, message };
}

/** A write's failure: a send that timed out may already have happened, so say so in the model's words. */
function writeFailure(
	op: "remember" | "correct" | "forget",
	outcome: Extract<BridgeOutcome<unknown>, { kind: "unavailable" }>,
): Unavailable {
	if (outcome.message.includes("may or may not have been saved")) {
		if (op === "forget") {
			return unavailable(
				outcome.reason,
				"Forgetting did not finish; the fact may or may not be gone. Retrying forget is safe.",
			);
		}
		if (op === "correct") {
			return unavailable(
				outcome.reason,
				"The correction did not finish; the fact may or may not have changed. Search with recall before trying again.",
			);
		}
		return unavailable(
			outcome.reason,
			"Saving did not finish; the fact may or may not have been saved. Search with recall before trying again.",
		);
	}
	return unavailable(outcome.reason, outcome.message);
}

/** How long a write may wait for the database lock: the plugin's override for tests, else `WRITE_DEADLINE_MS`. */
function writeDeadlineMs(): number {
	const raw = process.env.PI_MNEMOSYNE_WRITE_DEADLINE_MS?.trim();
	if (raw === undefined || raw === "") return WRITE_DEADLINE_MS;
	const value = Number(raw);
	return Number.isFinite(value) && value > 0 ? value : WRITE_DEADLINE_MS;
}

/** How long an idle bridge stays up: the plugin's override for tests, else the bridge's default. */
function idleMsFromEnv(): number | undefined {
	const raw = process.env.PI_MNEMOSYNE_IDLE_MS?.trim();
	if (raw === undefined || raw === "") return undefined;
	const value = Number(raw);
	return Number.isFinite(value) && value > 0 ? value : undefined;
}
