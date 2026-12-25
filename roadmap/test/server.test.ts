// The project kind on the server: its root defaults to the default folder and is named at make; Read gives the roadmap
// and a file's text under the root; a Viewer reads, and a path outside PLAN.md and openspec/ is refused.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { DEFAULT_ROOT, ProjectKind } from "../plugin/contract.ts";
import { roadmapPlugin } from "../plugin/plugin.ts";
import projectServer from "../plugin/server.ts";

const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));

let k: KindServer<typeof ProjectKind>;
beforeEach(async () => {
	k = await kindServer({ name: roadmapPlugin.name, root: ROOT, server: projectServer }, ProjectKind, context);
});
afterEach(() => k.close());

/** A small project on disk: a plan, one open change, one archived change, one spec. */
async function fixtureProject(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "roadmap-"));
	await writeFile(join(dir, "PLAN.md"), "# Plan\n\n## M1\n\n- [x] a1 First task\n");
	await mkdir(join(dir, "openspec", "changes", "a1-first", "specs", "cap"), { recursive: true });
	await writeFile(join(dir, "openspec", "changes", "a1-first", "proposal.md"), "# Proposal\n");
	await mkdir(join(dir, "openspec", "changes", "archive", "2025-01-01-old"), { recursive: true });
	await mkdir(join(dir, "openspec", "specs", "cap"), { recursive: true });
	await writeFile(join(dir, "openspec", "specs", "cap", "spec.md"), "# Cap\n");
	return dir;
}

it("reads the default root, the default folder, when a make names none", async () => {
	const ann = await k.person("Ann");
	const project = await k.thingIn(k.pi);
	await k.role(k.pi, project, { kind: "person", person: ann.person }, "viewer");
	await k.holding(ann, k.pi, project, async (ref, ctx) => {
		await until(ref.root!, (root) => root === DEFAULT_ROOT, within("the root", ctx));
		assert.equal(DEFAULT_ROOT, "/srv/project");
	});
});

it("reads the roadmap and a file for a Viewer, from the root the make named", async () => {
	const dir = await fixtureProject();
	try {
		const ann = await k.person("Ann");
		const project = await k.thingIn(k.pi, "Fixture", { root: dir });
		await k.role(k.pi, project, { kind: "person", person: ann.person }, "viewer");
		await k.holding(ann, k.pi, project, async (ref, ctx) => {
			const roadmap = (await ref.roadmap!(ctx)) as {
				plan: { found: boolean };
				changes: { name: string; archived: boolean }[];
				specs: { name: string }[];
			};
			assert.equal(roadmap.plan.found, true);
			assert.deepEqual(
				roadmap.changes.map((change) => [change.name, change.archived]),
				[
					["a1-first", false],
					["2025-01-01-old", true],
				],
			);
			assert.deepEqual(
				roadmap.specs.map((spec) => spec.name),
				["cap"],
			);
			assert.equal(await ref.file!({ path: "PLAN.md" }, ctx), "# Plan\n\n## M1\n\n- [x] a1 First task\n");
			await assert.rejects(ref.file!({ path: "../etc/passwd" }, ctx));
			await assert.rejects(ref.file!({ path: join(dir, "..", "secret") }, ctx));
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

it("refuses a make whose root is not absolute", async () => {
	await assert.rejects(k.thingIn(k.pi, "Relative", { root: "srv/project" }));
});
