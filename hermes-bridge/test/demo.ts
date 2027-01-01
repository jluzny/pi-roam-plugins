// A filled throwaway Pi Roam for looking at the settings page by hand: a test server with
// the plugin's page facet and the stand-in server (test/web-standin), holding invented profiles, skills, provider
// tools and changes (test/web-filled.ts). Its address and a throwaway sign-in are written to the mode-600 file given
// as the argument; neither goes to the terminal.
//
// Run:  "$(mise where node@26.15.1)/bin/node" --disable-warning=ExperimentalWarning \
//         --import @earendil-works/pi-roam/v1/testing/register test/demo.ts /tmp/hermes-bridge-demo.txt
// Stop: Ctrl+C (the server and its temporary folders go).

import { open } from "node:fs/promises";
import { BACKGROUND_CONTEXT as context, SIGN_IN_STORAGE } from "@earendil-works/pi-roam/v1";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { owner, testServer } from "@earendil-works/pi-roam/v1/testing";
import { STANDIN, webFacetFolder } from "./web-facet.ts";
import { filledSeed } from "./web-filled.ts";
import { seedStandin } from "./web-standin/seed.ts";

const file = process.argv[2];
if (file === undefined) {
	process.stderr.write("usage: demo.ts <file for the address and the sign-in>\n");
	process.exit(2);
}

const facet = await webFacetFolder();
const server = await testServer({ plugins: [facet.dir, STANDIN] }, context);
try {
	const { pi, thing } = await seedStandin(server, filledSeed());
	const who = await owner(server, context);
	const signIn = await server.host.root(
		async (ctx) =>
			(await ctx.get(SignIns, {})).issue(
				{
					person: who.person,
					name: who.name,
					provider: "test",
					subject: who.person,
					label: "demo",
					kind: "browser",
				},
				ctx,
			),
		context,
	);
	const address = `http://127.0.0.1:${server.port}/w/${pi}/t/${thing}/settings`;
	const handle = await open(file, "w", 0o600);
	try {
		await handle.chmod(0o600);
		await handle.writeFile(
			[
				`address ${address}`,
				`sign-in ${signIn.token}`,
				"",
				"Open the address in a browser, then in its console run:",
				`localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)}, ${JSON.stringify(signIn.token)}); location.reload()`,
				"",
			].join("\n"),
		);
	} finally {
		await handle.close();
	}
	process.stdout.write(`demo: the settings page's address and sign-in are in ${file}\n`);
	await new Promise<void>((resolve) => {
		process.once("SIGINT", resolve);
		process.once("SIGTERM", resolve);
	});
} finally {
	await server.close(context);
	await facet.remove();
}
