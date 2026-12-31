// The test gate on the server: its request type, so an agent may raise it.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { serveRequestTypes } from "@earendil-works/pi-roam/v1/server";
import { GateAsk } from "./contract.ts";

export default defineFacet((_host, self) => {
	serveRequestTypes(self, [GateAsk]);
});
