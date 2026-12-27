// The owner's key settings: saving a key encrypts it into Pi's vault and the server's web tools read it back, before
// the shell's variable; clearing it leaves the vault. No network: Tavily and Exa are never called.
import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { owner, person, type TestServer, testServer } from "@earendil-works/pi-roam/v1/testing";
import { WebKeyAdmin } from "../own.ts";
import { WebKeys } from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

let t: TestServer;
before(async () => {
	t = await testServer({ plugins: [ROOT] }, context);
});
after(async () => {
	await t?.close(context);
});

it("saves a key into the vault, reads it before the shell's variable, and clears it", async () => {
	const principal = await owner(t, context);
	const client = await t.client(principal, context);
	const admin = await client.get(WebKeyAdmin, {}, context);
	const before = await admin.status({}, context);
	const exaBefore = before.keys.find((key) => key.provider === "exa")?.source;
	assert.notEqual(before.keys.find((key) => key.provider === "tavily")?.source, "vault");

	const saved = await admin.save({ provider: "tavily", value: "tvly-test-key" }, context);
	assert.equal(saved.keys.find((key) => key.provider === "tavily")?.source, "vault");
	assert.equal(saved.keys.find((key) => key.provider === "exa")?.source, exaBefore);

	const keys = await t.host.get(WebKeys, {}, context);
	const read = await keys.read({ names: ["TAVILY_API_KEY", "EXA_API_KEY"] }, context);
	assert.equal(read.values.TAVILY_API_KEY, "tvly-test-key");

	const cleared = await admin.clear({ provider: "tavily" }, context);
	assert.notEqual(cleared.keys.find((key) => key.provider === "tavily")?.source, "vault");
	const gone = await keys.read({ names: ["TAVILY_API_KEY"] }, context);
	assert.notEqual(gone.values.TAVILY_API_KEY, "tvly-test-key");
});

it("keeps a non-owner out of the key settings", async () => {
	const someone = await person(t, { name: "Someone" }, context);
	const client = await t.client(someone, context);
	await assert.rejects(client.get(WebKeyAdmin, {}, context), /forbidden|owner|not allowed|denied/i);
});
