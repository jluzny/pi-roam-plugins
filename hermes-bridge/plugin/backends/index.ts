// The choice of a backend for a place (docs/design.md section 2): `off` starts nothing, `hermes` is one companion client
// per profile. Also the profile list and the profile suggestion for the settings page.

import type { BackendChoice } from "../contract.ts";
import { type HermesBackend, type HermesBackendOptions, hermesBackend } from "./hermes.ts";

export type { HermesBackend, HermesBackendOptions, HermesDeadlines, HermesEnv } from "./hermes.ts";
export {
	CHANGE_DEADLINE_MS,
	CURATOR_DEADLINE_MS,
	hermesBackend,
	IDLE_MS,
	READ_DEADLINE_MS,
	SHUTDOWN_DEADLINE_MS,
	START_DEADLINE_MS,
} from "./hermes.ts";
export type { ProfileQueryOptions, ProfilesResult } from "./profiles.ts";
export { listProfiles, suggestProfile } from "./profiles.ts";

/** The backend for a place's `backend` setting and profile: `off` means nothing connected and no process. */
export function createBackend(choice: BackendChoice, options: HermesBackendOptions): HermesBackend | null {
	if (choice === "off") return null;
	return hermesBackend(options);
}
