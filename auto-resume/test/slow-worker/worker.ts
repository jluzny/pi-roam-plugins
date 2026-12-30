// A worker plugin that takes a moment to load when a test asks, so a test can restart the server while a go waits.
import { defineFacet } from "@earendil-works/pi-roam/v1";

const wait = Number(process.env.PI_AUTO_RESUME_SLOW_WORKER_MS ?? "0");
const until = Date.now() + (Number.isFinite(wait) && wait > 0 ? wait : 0);
while (Date.now() < until) {}

export default defineFacet(() => {});
