// The test gate on the page: the default yes or no form for a boolean answer.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { requestForm } from "@earendil-works/pi-roam/v1/web";
import { GateAsk } from "./contract.ts";

export default defineFacet((_host, self) => {
	requestForm(self, GateAsk);
});
