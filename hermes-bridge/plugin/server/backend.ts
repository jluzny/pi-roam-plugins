// The Core's backend: one Hermes client per profile (one companion per profile, closed on plugin stop/restart), or
// the in-memory test backend under HERMES_BRIDGE_TEST_BACKEND=memory (globalThis[TEST_BACKEND]); off opens nothing,
// aborted calls stop waiting at once and a connection that opens after the abort is closed.
import { type HermesBackend, hermesBackend } from "../backends/index.ts";
import * as i from "../interface.ts";

export const TEST_BACKEND = Symbol.for("hermes-bridge.test-backend");
export const TEST_BACKEND_ENV = "HERMES_BRIDGE_TEST_BACKEND";
const PROFILE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const CANCELLED = "the call was cancelled";
export type ProfilesBackend = i.Backend & { close(): Promise<void> };
export type ProfilesBackendOptions = { isOff(place: string): Promise<boolean>; signal(): AbortSignal | undefined };
const profileOf = (c: i.Json) => {
	const p =
		c !== null && typeof c === "object" && !Array.isArray(c) ? (c as { profile?: unknown }).profile : undefined;
	return typeof p === "string" && PROFILE_RE.test(p) ? p : undefined;
};

const opensWhileOff = (c: i.Json) =>
	c !== null && typeof c === "object" && !Array.isArray(c) && (c as { evenIfOff?: unknown }).evenIfOff === true;

/** Runs 'run' under 'signal': abort rejects at once; a value arriving after the abort goes to 'late' (if given). */
function guardedCall<T>(signal: AbortSignal | undefined, run: () => Promise<T>, late?: (value: T) => void): Promise<T> {
	if (signal === undefined) return run();
	if (signal.aborted) return Promise.reject(new Error(CANCELLED));
	return new Promise<T>((resolve, reject) => {
		let done = false;
		const opening = run();
		const cancel = () => {
			if (done) return;
			done = true;
			reject(new Error(CANCELLED));
			if (late !== undefined) void opening.then(late, () => undefined);
		};
		const finish = (settle: () => void) => {
			if (done) return;
			done = true;
			signal.removeEventListener("abort", cancel);
			settle();
		};
		signal.addEventListener("abort", cancel, { once: true });
		opening.then(
			(value) => finish(() => resolve(value)),
			(error: unknown) => finish(() => reject(error)),
		);
	});
}

/** Guards a connection's operation groups: each call waits only while its context is live. */
function guardConnection(connection: i.Connection, signal: () => AbortSignal | undefined): i.Connection {
	const wrap = <T extends object>(target: T): T =>
		new Proxy(target, {
			get(obj, key, receiver) {
				const value = Reflect.get(obj, key, receiver);
				if (typeof value !== "function") return value;
				return (...args: unknown[]) => guardedCall(signal(), () => Promise.resolve(value.apply(obj, args)));
			},
		});
	return {
		close: () => connection.close(),
		memory: wrap(connection.memory),
		skills: wrap(connection.skills),
		sessions: wrap(connection.sessions),
		...(connection.learning === undefined
			? {}
			: { learning: () => guardedCall(signal(), () => connection.learning!()) }),
	};
}

export function createProfilesBackend(options: ProfilesBackendOptions): ProfilesBackend {
	const testMode = process.env[TEST_BACKEND_ENV] === "memory";
	const hermes = new Map<string, HermesBackend>();
	const testBackend = testMode
		? ((globalThis as Record<symbol, unknown>)[TEST_BACKEND] as i.Backend | undefined)
		: undefined;
	/** Set at plugin stop: an open still under way (its `isOff` not answered yet) then starts nothing. */
	let stopped = false;
	const innerFor = (profile: string): i.Backend | undefined => {
		if (testMode) return testBackend;
		let backend = hermes.get(profile);
		if (backend === undefined) {
			backend = hermesBackend({ profile });
			hermes.set(profile, backend);
		}
		return backend;
	};
	return {
		name: "hermes",
		async open(at) {
			const profile = profileOf(at.config);
			if (profile === undefined) return i.failure("invalid", "hermes-bridge: no valid profile name was given");
			// `evenIfOff` is the core's own, for an agent's checks of a choice before it is connected.
			if (!opensWhileOff(at.config) && (await options.isOff(at.place))) {
				return i.failure("unavailable", "Hermes is off here");
			}
			if (stopped) return i.failure("unavailable", "hermes-bridge: the plugin stopped");
			const inner = innerFor(profile);
			if (inner === undefined) return i.failure("unavailable", "hermes-bridge: the test backend is not installed");
			try {
				const opened = await guardedCall(
					options.signal(),
					() => inner.open(at),
					(result) => result.ok && void result.connection.close().catch(() => undefined),
				);
				return opened.ok
					? { ok: true, connection: guardConnection(opened.connection, options.signal), info: opened.info }
					: opened;
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return i.failure("refused", `hermes-bridge: the backend could not open profile "${profile}": ${message}`);
			}
		},
		async close() {
			stopped = true;
			const closing = [...hermes.values()].map((backend) => backend.close());
			hermes.clear();
			await Promise.allSettled(closing);
		},
	};
}
