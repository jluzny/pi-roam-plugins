import { plugin } from "@earendil-works/pi-roam/v1/web";
import { switcherPlugin } from "./plugin.ts";

export const switcherWeb = plugin(switcherPlugin.name);
