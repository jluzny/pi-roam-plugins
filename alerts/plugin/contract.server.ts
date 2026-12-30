import { method, obj, SessionId, str } from "@earendil-works/pi-roam/v1";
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

/** What another plugin's server code may tell alerts: a session event to send, or an event key to keep quiet. */
export const Notice = alertsPlugin.local("notice", {
	version: 1,
	params: {},
	members: {
		send: method(obj({ session: SessionId, event: SessionEvent })),
		silence: method(obj({ session: SessionId, event: str() })),
	},
});
