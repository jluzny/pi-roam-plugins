import { method, obj, opt, SessionId, str } from "@earendil-works/pi-roam/v1";
import { SessionEvent } from "./contract.ts";
import { alertsPlugin } from "./plugin.ts";
import type { ExtraEndpoints } from "./push/post.ts";

/**
 * Endpoints the server may push to besides public https ones. For tests, whose push service is on this machine: only
 * another plugin's code can contribute one, never a setting or a page.
 */
export const TestEndpoints = alertsPlugin.registry<ExtraEndpoints, ExtraEndpoints | undefined>("test-endpoints", {
	version: 1,
});

/** The name this plugin's maker declares: for another plugin's optional check that alerts is installed and on. */
export const ALERTS_PLUGIN_NAME = alertsPlugin.name;

/**
 * What another plugin's server code may tell alerts: a session event to send, or an event key to keep quiet.
 * Another plugin keeps a copy and binds to it by name, version and fingerprint: never edit this v1; add a version
 * with `evolve`.
 */
export const Notice = alertsPlugin.local("notice", {
	version: 1,
	params: {},
	members: {
		// `also`: another event key to record with it before pushing, so its own worker report stays quiet.
		send: method(obj({ session: SessionId, event: SessionEvent, also: opt(str()) })),
		silence: method(obj({ session: SessionId, event: str() })),
	},
});
