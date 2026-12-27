// The web tools kind (`web-tools.tools`, target §6): whether the session's agents get the web tools
// (`web_search`, `web_fetch`), one switch each. The plugin seeds one in Pi, so every session has them unless a place
// hides it or a nearer one overrides it. Data only: every facet imports it.

import type { IdOf } from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { webToolsPlugin } from "./plugin.ts";

// The plugin's message catalog, for translations (`translations`).
export { messages } from "./messages.ts";

/** The web tools' switches, in the order Settings shows them. */
export const WEB_SWITCHES = ["search", "fetch"] as const;

/** A web tools switch's name (one of `WEB_SWITCHES`). */
export type WebSwitch = (typeof WEB_SWITCHES)[number];

/** The web tools: one switch per tool; Use gives the agents those switched on. */
export const WebToolsKind = webToolsPlugin.thing("tools", toolSwitches(WEB_SWITCHES, "Web tools"));

/** A web tools thing's id. */
export type WebToolsId = IdOf<typeof WebToolsKind>;
