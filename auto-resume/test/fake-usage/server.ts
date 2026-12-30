// A test's stand-in for the usage endpoints: the server and the test share this process.
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { UsageSources } from "../../plugin/contract.server.ts";

type Reader = (provider: string, now: number) => Promise<unknown>;

export default defineFacet((_host, self) => {
	self.contribute(UsageSources, async (provider, now) => {
		const read = Reflect.get(globalThis, "autoResumeFakeUsage") as Reader | undefined;
		if (read === undefined) return { kind: "none" };
		return (await read(provider, now)) as never;
	});
});
