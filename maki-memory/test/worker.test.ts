// The memory tool and prompt sections through a real session worker (faux
// model, no real model calls).

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { type Context, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { encodeFrontmatter, findGitRoot, NodeFs, projectId, projectMemoryDir } from "../plugin/memory.ts";

type Place = NonNullable<NonNullable<Parameters<typeof testHarness>[1]>["location"]>;

function contentOf(read: { ok: boolean; content?: string }): string {
	assert.ok(read.content !== undefined);
	return read.content;
}

const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));

let savedXdg: string | undefined;
let top: string;
let stateRoot: string;

function initEnv(): void {
	savedXdg = process.env.XDG_STATE_HOME;
	top = mkdtempSync(join(tmpdir(), "maki-memory-worker-"));
	stateRoot = join(top, "state");
	mkdirSync(stateRoot, { recursive: true });
	process.env.XDG_STATE_HOME = stateRoot;
}

afterEach(() => {
	if (savedXdg === undefined) delete process.env.XDG_STATE_HOME;
	else process.env.XDG_STATE_HOME = savedXdg;
	rmSync(top, { recursive: true, force: true });
});

function projectFolder(name: string): string {
	const folder = join(top, name);
	mkdirSync(join(folder, ".git"), { recursive: true });
	return folder;
}

async function deviceOf(server: TestServer, ctx: Context): Promise<Place["machine"]> {
	return server.host.root(
		async (c) => (await c.get(OneThing, { kind: ThisDevice.name })).thing.value as Place["machine"],
		ctx,
	);
}

function askTool(h: TestHarness, args: Parameters<typeof fauxToolCall>[1]): void {
	h.respond([
		fauxAssistantMessage([fauxToolCall("memory", args)], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("done")]),
	]);
}

let t: TestServer;
let harnesses: TestHarness[] = [];

async function startHarness(folder: string, device: Place["machine"]): Promise<TestHarness> {
	const h = await testHarness(
		t,
		{ plugins: [ROOT], location: { machine: device, folder: folder as Place["folder"] } },
		context,
	);
	harnesses.push(h);
	return h;
}

describe("memory through a real worker", () => {
	beforeEach(async () => {
		initEnv();
		harnesses = [];
		t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	});
	afterEach(async () => {
		try {
			for (const h of harnesses) await h.close(context);
		} finally {
			await t?.close(context);
		}
	});

	it("lists, writes, reads, appends and deletes notes in the project folder, and reports dir", async () => {
		const folder = projectFolder("proj-one");
		const device = await deviceOf(t, context);
		const h = await startHarness(folder, device);
		const store = new NodeFs();
		const memoryDir = projectMemoryDir(folder, join(stateRoot, "maki"), store);
		assert.equal(memoryDir, join(stateRoot, "maki", "projects", projectId(findGitRoot(folder, store)), "memories"));

		askTool(h, { command: "list" });
		const listed = await h.ask("List memories.", context);
		assert.equal(listed.status, "done");
		assert.equal(h.results().at(-1)!.isError, false);
		assert.equal(h.results().at(-1)!.text, `dir: ${memoryDir}\n\nNo memories yet.`);

		askTool(h, {
			command: "write",
			path: "arch.md",
			content: "We use FNV for folder names.",
			tags: ["Architecture"],
		});
		await h.ask("Write a memory.", context);
		assert.match(
			h.results().at(-1)!.text,
			/^wrote arch\.md \(tags: architecture\)\. normalized: Architecture -> architecture$/,
		);
		assert.equal(
			contentOf(store.read(join(memoryDir, "arch.md"))),
			`${encodeFrontmatter(["architecture"])}We use FNV for folder names.`,
		);

		askTool(h, { command: "read", path: "arch.md" });
		await h.ask("Read it.", context);
		assert.match(h.results().at(-1)!.text, /^dir: /);
		assert.ok(h.results().at(-1)!.text.includes("arch.md ("));
		assert.ok(h.results().at(-1)!.text.includes("[architecture]"));
		assert.ok(h.results().at(-1)!.text.includes("We use FNV for folder names."));

		askTool(h, { command: "append", path: "arch.md", content: "More detail." });
		await h.ask("Append to it.", context);
		assert.match(h.results().at(-1)!.text, /^appended arch\.md \(now \d+ bytes; tags: architecture\)/);
		assert.ok(
			contentOf(store.read(join(memoryDir, "arch.md"))).endsWith("We use FNV for folder names.\nMore detail.\n"),
		);

		askTool(h, { command: "write", path: "arch.md", content: "replaced" });
		await h.ask("Overwrite without force.", context);
		assert.equal(h.results().at(-1)!.isError, true);
		assert.match(h.results().at(-1)!.text, /^error: memory already holds \d+ bytes/);

		askTool(h, { command: "list" });
		await h.ask("List again.", context);
		assert.match(h.results().at(-1)!.text, /architecture \(1\)\n {2}- arch\.md \(\d+ bytes\)/);

		askTool(h, { command: "delete", path: "arch.md" });
		await h.ask("Delete it.", context);
		assert.equal(h.results().at(-1)!.text, "deleted arch.md");
		assert.equal(store.exists(join(memoryDir, "arch.md")), false);
	});

	it("adds the Memory tags line (up to 50 tags, frequency order) and usage hint to the prompt", async () => {
		const folder = projectFolder("proj-prompt");
		const device = await deviceOf(t, context);
		const memoryDir = projectMemoryDir(folder, join(stateRoot, "maki"), new NodeFs());
		mkdirSync(memoryDir, { recursive: true });
		writeFileSync(join(memoryDir, "one.md"), `${encodeFrontmatter(["rare", "common"])}one`);
		writeFileSync(join(memoryDir, "two.md"), `${encodeFrontmatter(["common"])}two`);
		writeFileSync(join(memoryDir, "three.md"), "untagged body");
		const h = await startHarness(folder, device);
		h.respond([fauxAssistantMessage([fauxText("ok")])]);
		await h.ask("hello", context);
		const sections = h.sections();
		const tags = sections.get("memory_tags");
		assert.ok(tags !== undefined, "memory_tags section is sent");
		assert.match(tags!, /^Memory tags \(memory `read` by `tags`\): common, rare, three$/);
		assert.equal(
			sections.get("memory_usage"),
			"- Proactively save non-obvious project gotchas and architecture decisions to **memory**.",
		);
	});

	it("truncates the tag line above 50 tags", async () => {
		const folder = projectFolder("proj-many-tags");
		const device = await deviceOf(t, context);
		const memoryDir = projectMemoryDir(folder, join(stateRoot, "maki"), new NodeFs());
		mkdirSync(memoryDir, { recursive: true });
		for (let i = 1; i <= 52; i++) {
			writeFileSync(join(memoryDir, `f${i}.md`), encodeFrontmatter([`tag${i}`]) + String(i));
		}
		const h = await startHarness(folder, device);
		h.respond([fauxAssistantMessage([fauxText("ok")])]);
		await h.ask("hello", context);
		const tags = h.sections().get("memory_tags")!;
		assert.ok(tags.includes("2 tags omitted; use `list` to see all"), tags);
	});

	it("omits the tag line for a project without notes", async () => {
		const folder = projectFolder("proj-empty");
		const device = await deviceOf(t, context);
		const h = await startHarness(folder, device);
		h.respond([fauxAssistantMessage([fauxText("ok")])]);
		await h.ask("hello", context);
		assert.equal(h.sections().get("memory_tags"), undefined);
		assert.ok(h.sections().get("memory_usage") !== undefined);
	});

	it("keeps two projects isolated: a session reaches only its own project folder", async () => {
		const folderA = projectFolder("iso-a");
		const folderB = projectFolder("iso-b");
		const device = await deviceOf(t, context);
		const hA = await startHarness(folderA, device);
		const hB = await startHarness(folderB, device);
		askTool(hA, { command: "write", path: "only-a.md", content: "A secret", tags: ["a"] });
		await hA.ask("Write A.", context);
		askTool(hB, { command: "list" });
		await hB.ask("List B.", context);
		assert.equal(hB.results().at(-1)!.isError, false);
		assert.match(hB.results().at(-1)!.text, /No memories yet\./);
		askTool(hB, { command: "read", path: "only-a.md" });
		await hB.ask("Try to read A from B.", context);
		assert.equal(hB.results().at(-1)!.isError, true);
		assert.match(hB.results().at(-1)!.text, /^error: read error:/);
		const dirA = hA && projectMemoryDir(folderA, join(stateRoot, "maki"), new NodeFs());
		const dirB = projectMemoryDir(folderB, join(stateRoot, "maki"), new NodeFs());
		assert.notEqual(dirA, dirB);
	});
});
