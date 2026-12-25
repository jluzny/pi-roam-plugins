// What was looked at, the last first, kept on this device.
import { arr, str } from "@earendil-works/pi-roam/v1";
import { switcherWeb } from "./web-plugin.ts";

export const History = switcherWeb.pageSlot<readonly string[]>("history", {
	initial: [],
	stored: { version: 1, schema: arr(str({ max: 100 }), { max: 500 }) },
});
