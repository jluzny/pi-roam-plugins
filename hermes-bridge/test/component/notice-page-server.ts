// What the waiting notice's page test starts its case server with (`// roam-test: server`): the in-memory backend
// behind the plugin server facet's test switch, so no Hermes is needed to queue a waiting change.

import { controlledBackend, installBackend, uninstallBackend } from "../server-util.ts";

/** The case server's backend: one in-memory backend for the server's life, behind the test switch. */
export async function server(): Promise<{ readonly env: Record<string, string>; close(): Promise<void> }> {
	installBackend(controlledBackend().backend);
	return {
		env: { HERMES_BRIDGE_TEST_BACKEND: "memory", HERMES_BRIDGE_HERMES: "/nonexistent/hermes" },
		close: async () => {
			uninstallBackend();
		},
	};
}
