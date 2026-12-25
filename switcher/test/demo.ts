// A seeded test Pi left running, to try the switcher by hand or with agent-browser:
// `./heavy.sh node --import @earendil-works/pi-roam/v1/testing/register switcher/test/demo.ts <file>` writes the
// address and a throwaway sign-in token to <file>.
import { writeFile } from "node:fs/promises";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { owner, testServer } from "@earendil-works/pi-roam/v1/testing";
import { PLUGINS, seed } from "./seed.ts";

const server = await testServer({ plugins: PLUGINS }, context);
const as = await owner(server, context);
const { person, name } = as;
const { paths } = await seed(server, as, context);
const issued = await server.host.root(
	async (ctx) =>
		(await ctx.get(SignIns, {})).issue(
			{ person, name, provider: "test", subject: person, label: "demo", kind: "browser" },
			ctx,
		),
	context,
);
await writeFile(
	process.argv[2]!,
	JSON.stringify({ origin: `http://127.0.0.1:${server.port}`, token: issued.token, paths: Object.fromEntries(paths) }),
	{ mode: 0o600 },
);
