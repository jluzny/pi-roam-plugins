// The Hermes backend on throwaway profiles: the shared scenarios on the default profile and on a named one, two
// profiles with a skill of the same name, an external skill folder, usage counting, a binary file and a memory
// file the profile turned off.

import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { type HermesBackend, hermesBackend } from "../plugin/backends/index.ts";
import {
	expectFail,
	expectOk,
	makeHome,
	removeHome,
	SKIP_OUTSIDE_SANDBOX,
	sandboxEnv,
	skillContent,
	type TestHome,
	uniqueTag,
} from "./hermes-util.ts";
import { runScenarios } from "./scenarios.ts";

const scratch = mkdtempSync(join(tmpdir(), "hermes-scenarios-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

function openBackend(home: TestHome, profile = "default"): HermesBackend {
	return hermesBackend({ profile, env: sandboxEnv(home.root) });
}

describe("the Hermes backend on throwaway profiles", { skip: SKIP_OUTSIDE_SANDBOX }, () => {
	it("passes the shared scenarios on the default profile", async () => {
		let home: TestHome | undefined;
		let backend: HermesBackend | undefined;
		try {
			home = makeHome(scratch, "sc-default");
			backend = openBackend(home, "default");
			const active = backend;
			const results = await runScenarios(async () => {
				const opened = expectOk(
					await active.open({ place: "scenarios", conversation: `conv-${uniqueTag()}`, config: {} }),
					"backend.open",
				);
				return {
					conn: opened.connection,
					info: opened.info,
					close: async () => {
						await opened.connection.close();
					},
				};
			});
			const failed = results.filter((result) => !result.ok);
			assert.equal(failed.length, 0, failed.map((f) => `${f.name}: ${f.detail}`).join("; "));
			assert.equal(results.length, 12, `expected 12 shared scenarios, got ${results.length}`);
		} finally {
			await backend?.close();
			removeHome(home);
		}
	});

	it("passes the shared scenarios on a second, named profile", async () => {
		let home: TestHome | undefined;
		let backend: HermesBackend | undefined;
		try {
			home = makeHome(scratch, "sc-named", { profiles: ["second"] });
			backend = openBackend(home, "second");
			const active = backend;
			const results = await runScenarios(async () => {
				const opened = expectOk(
					await active.open({ place: "scenarios", conversation: `conv-${uniqueTag()}`, config: {} }),
					"backend.open",
				);
				return {
					conn: opened.connection,
					info: opened.info,
					close: async () => {
						await opened.connection.close();
					},
				};
			});
			const failed = results.filter((result) => !result.ok);
			assert.equal(failed.length, 0, failed.map((f) => `${f.name}: ${f.detail}`).join("; "));
			assert.equal(results.length, 12, `expected 12 shared scenarios, got ${results.length}`);
		} finally {
			await backend?.close();
			removeHome(home);
		}
	});

	it("keeps two profiles with a skill of the same name byte for byte apart", async () => {
		let home: TestHome | undefined;
		const backends: HermesBackend[] = [];
		try {
			home = makeHome(scratch, "two-profiles", { profiles: ["alpha", "beta"] });
			const name = `twin-${uniqueTag()}`;
			const alpha = openBackend(home, "alpha");
			const beta = openBackend(home, "beta");
			backends.push(alpha, beta);
			const a = expectOk(await alpha.open({ place: "p", conversation: "a", config: {} }), "open alpha");
			const b = expectOk(await beta.open({ place: "p", conversation: "b", config: {} }), "open beta");
			expectOk(
				await a.connection.skills.change(
					[{ do: "create", name, content: skillContent(name, "alpha body") }],
					"agent",
				),
				"create alpha skill",
			);
			expectOk(
				await b.connection.skills.change(
					[{ do: "create", name, content: skillContent(name, "beta body") }],
					"agent",
				),
				"create beta skill",
			);
			const betaFile = join(home.profiles.beta, "skills", name, "SKILL.md");
			const betaBefore = readFileSync(betaFile);
			const alphaRead = expectOk(await a.connection.skills.read(name), "read alpha skill");
			expectOk(
				await a.connection.skills.change(
					[{ do: "patch", name, old: "alpha body", text: "alpha changed" }],
					"agent",
				),
				"patch alpha skill",
			);
			const betaAfter = readFileSync(betaFile);
			assert.ok(betaBefore.equals(betaAfter), "the other profile's SKILL.md changed");
			const betaRead = expectOk(await b.connection.skills.read(name), "read beta skill");
			assert.ok(betaRead.content.includes("beta body"), "beta content lost its body");
			assert.ok(!betaRead.content.includes("alpha changed"), "alpha patch reached beta");
			const alphaAfter = expectOk(await a.connection.skills.read(name), "read alpha after patch");
			assert.ok(alphaAfter.content.includes("alpha changed"), "alpha patch missing");
			assert.ok(alphaRead.folder !== undefined && betaRead.folder !== undefined, "folder missing");
			assert.notEqual(resolve(alphaRead.folder!), resolve(betaRead.folder!), "profiles share a folder");
			await a.connection.close();
			await b.connection.close();
		} finally {
			for (const backend of backends) await backend.close();
			removeHome(home);
		}
	});

	it("reads an external skill's folder and patches the file there", async () => {
		let home: TestHome | undefined;
		let backend: HermesBackend | undefined;
		try {
			const external = join(scratch, "external-skills");
			const name = `ext-${uniqueTag()}`;
			const directory = join(external, name);
			mkdirSync(directory, { recursive: true });
			const original = skillContent(name, "external old line");
			writeFileSync(join(directory, "SKILL.md"), original);
			home = makeHome(scratch, "ext-home", {
				extraConfig: `skills:\n  external_dirs:\n    - ${external}\n`,
			});
			backend = openBackend(home);
			const opened = expectOk(await backend.open({ place: "p", conversation: "c", config: {} }), "open");
			const conn = opened.connection;
			const read = expectOk(await conn.skills.read(name), "read external skill");
			assert.ok(read.folder !== undefined, "external skill has no folder");
			assert.equal(resolve(read.folder!), resolve(directory));
			expectOk(
				await conn.skills.change(
					[{ do: "patch", name, old: "external old line", text: "external new line" }],
					"agent",
				),
				"patch external skill",
			);
			const onDisk = readFileSync(join(directory, "SKILL.md"), "utf8");
			assert.ok(onDisk.includes("external new line"), "patch did not land in the external folder");
			assert.ok(!existsSync(join(home.root, "skills", name)), "a copy was created under the profile's skills");
			await conn.close();
		} finally {
			await backend?.close();
			removeHome(home);
		}
	});

	it("returns folder and counts one use per read, also when reading a file", async () => {
		let home: TestHome | undefined;
		let backend: HermesBackend | undefined;
		try {
			home = makeHome(scratch, "usage-home");
			backend = openBackend(home);
			const opened = expectOk(await backend.open({ place: "p", conversation: "c", config: {} }), "open");
			const conn = opened.connection;
			const name = `uses-${uniqueTag()}`;
			const file = `references/ref-${uniqueTag()}.md`;
			const fileContent = `reference body ${uniqueTag()}\n`;
			expectOk(
				await conn.skills.change([{ do: "create", name, content: skillContent(name, "usage body") }], "agent"),
				"create skill",
			);
			expectOk(
				await conn.skills.change([{ do: "write-file", name, file, content: fileContent }], "agent"),
				"write file",
			);
			const usesOf = async (): Promise<number> => {
				const listed = expectOk(await conn.skills.list({ archived: false }), "skills.list");
				const row = listed.skills.find((skill) => skill.name === name);
				assert.ok(row !== undefined, `skill ${name} missing from skills.list`);
				return row.uses;
			};
			const before = await usesOf();
			const read = expectOk(await conn.skills.read(name), "read skill");
			assert.ok(read.folder !== undefined, "folder missing");
			assert.equal(resolve(read.folder!), resolve(join(home.root, "skills", name)));
			const afterSkill = await usesOf();
			assert.equal(afterSkill, before + 1, `reading the skill changed uses ${before} -> ${afterSkill}`);
			const readFile = expectOk(await conn.skills.read(name, file), "read skill file");
			assert.equal(readFile.content, fileContent);
			assert.ok(readFile.folder !== undefined, "folder missing on a file read");
			const afterFile = await usesOf();
			assert.equal(afterFile, afterSkill + 1, `reading a file changed uses ${afterSkill} -> ${afterFile}`);
			const missingFile = await conn.skills.read(name, `references/missing-${uniqueTag()}.md`);
			assert.equal(missingFile.ok, false, "reading a missing support file should fail");
			assert.equal(missingFile.reason, "not-found");
			assert.equal(await usesOf(), afterFile, "a failed support file read counted a use");
			const templateName = `tpl-${uniqueTag()}`;
			const literal = `literal $${"{HERMES_SKILL_DIR}/path"}`;
			expectOk(
				await conn.skills.change(
					[{ do: "create", name: templateName, content: skillContent(templateName, literal) }],
					"agent",
				),
				"create template skill",
			);
			const templateRead = expectOk(await conn.skills.read(templateName), "read template skill");
			assert.ok(
				templateRead.content.includes(literal),
				"skill read returned preprocessed content instead of the raw SKILL.md file",
			);
			await conn.close();
		} finally {
			await backend?.close();
			removeHome(home);
		}
	});

	it("says when a file is binary and refuses to replace or remove it", async () => {
		let home: TestHome | undefined;
		let backend: HermesBackend | undefined;
		try {
			home = makeHome(scratch, "binary-home");
			backend = openBackend(home);
			const opened = expectOk(await backend.open({ place: "p", conversation: "c", config: {} }), "open");
			const conn = opened.connection;
			const name = `bin-${uniqueTag()}`;
			expectOk(
				await conn.skills.change([{ do: "create", name, content: skillContent(name, "binary checks") }], "agent"),
				"create skill",
			);
			const read = expectOk(await conn.skills.read(name), "read skill");
			assert.ok(read.folder !== undefined, "folder missing");
			const file = "assets/logo.bin";
			const path = join(read.folder!, file);
			mkdirSync(join(read.folder!, "assets"), { recursive: true });
			const bytes = Buffer.from([0x00, 0xff, 0xfe, 0x01, 0x02, 0x80, 0x41]);
			writeFileSync(path, bytes);

			const fileRead = expectOk(await conn.skills.read(name, file), "read binary file");
			assert.match(fileRead.content, /binary/i, `binary notice missing: ${fileRead.content}`);
			assert.ok(fileRead.content.includes("logo.bin"), "binary notice does not name the file");
			assert.ok(
				fileRead.files.includes(file),
				`files list misses the binary file: ${JSON.stringify(fileRead.files)}`,
			);

			expectFail(
				await conn.skills.change([{ do: "write-file", name, file, content: "text now" }], "agent"),
				"invalid",
				"replace binary file",
			);
			expectFail(
				await conn.skills.change([{ do: "remove-file", name, file }], "agent"),
				"invalid",
				"remove binary file",
			);
			expectFail(
				await conn.skills.change([{ do: "patch", name, file, old: "A", text: "B" }], "agent"),
				"invalid",
				"patch binary file",
			);
			assert.ok(readFileSync(path).equals(bytes), "the binary file changed");
			expectOk(
				await conn.skills.change([{ do: "write-file", name, file: "references/new.md", content: "ok\n" }], "agent"),
				"a text file still works",
			);
			await conn.close();
		} finally {
			await backend?.close();
			removeHome(home);
		}
	});

	it("checks a large binary file for changes without loading it whole", async () => {
		let home: TestHome | undefined;
		let backend: HermesBackend | undefined;
		try {
			home = makeHome(scratch, "large-binary-home");
			backend = openBackend(home);
			const opened = expectOk(await backend.open({ place: "p", conversation: "c", config: {} }), "open");
			const conn = opened.connection;
			const name = `large-${uniqueTag()}`;
			expectOk(
				await conn.skills.change([{ do: "create", name, content: skillContent(name, "large checks") }], "agent"),
				"create skill",
			);
			const read = expectOk(await conn.skills.read(name), "read skill");
			assert.ok(read.folder !== undefined, "folder missing");
			const file = "references/large.bin";
			const path = join(read.folder!, file);
			mkdirSync(join(read.folder!, "references"), { recursive: true });
			writeFileSync(path, "text prefix\n");
			truncateSync(path, 128 * 1024 * 1024);
			const pid = backend.bridge.lastPid;
			assert.ok(pid !== null, "companion process id missing");
			const hwmKb = (): number => {
				const match = /VmHWM:\s+(\d+) kB/.exec(readFileSync(`/proc/${pid}/status`, "utf8"));
				return match ? Number(match[1]) : 0;
			};
			const before = hwmKb();
			expectFail(
				await conn.skills.change([{ do: "write-file", name, file, content: "small replacement\n" }], "agent"),
				"invalid",
				"replace large binary file",
			);
			const growth = hwmKb() - before;
			assert.ok(growth < 32 * 1024, `binary precheck grew companion memory by ${growth} kB`);
			await conn.close();
		} finally {
			await backend?.close();
			removeHome(home);
		}
	});

	it("refuses symlinked support files for reads and changes", async () => {
		let home: TestHome | undefined;
		let backend: HermesBackend | undefined;
		try {
			home = makeHome(scratch, "symlink-home");
			backend = openBackend(home);
			const opened = expectOk(await backend.open({ place: "p", conversation: "c", config: {} }), "open");
			const conn = opened.connection;
			const name = `link-${uniqueTag()}`;
			expectOk(
				await conn.skills.change([{ do: "create", name, content: skillContent(name, "symlink checks") }], "agent"),
				"create skill",
			);
			expectOk(
				await conn.skills.change(
					[{ do: "write-file", name, file: "references/real.md", content: "real body\n" }],
					"agent",
				),
				"write real file",
			);
			const read = expectOk(await conn.skills.read(name), "read skill");
			assert.ok(read.folder !== undefined, "folder missing");
			symlinkSync("real.md", join(read.folder!, "references", "link.md"));
			expectFail(await conn.skills.read(name, "references/link.md"), "invalid", "read through a symlink");
			expectFail(
				await conn.skills.change(
					[{ do: "write-file", name, file: "references/link.md", content: "replaced\n" }],
					"agent",
				),
				"invalid",
				"write through a symlink",
			);
			expectFail(
				await conn.skills.change([{ do: "remove-file", name, file: "references/link.md" }], "agent"),
				"invalid",
				"remove through a symlink",
			);
			assert.equal(readFileSync(join(read.folder!, "references", "real.md"), "utf8"), "real body\n");
			await conn.close();
		} finally {
			await backend?.close();
			removeHome(home);
		}
	});

	it("leaves a memory file out when the profile turned it off", async () => {
		let home: TestHome | undefined;
		let backend: HermesBackend | undefined;
		try {
			home = makeHome(scratch, "memory-off", { extraConfig: "memory:\n  memory_enabled: false\n" });
			backend = openBackend(home);
			const opened = expectOk(await backend.open({ place: "p", conversation: "c", config: {} }), "open");
			const conn = opened.connection;
			assert.deepEqual(opened.info.abilities.files, ["user"]);
			const read = expectOk(await conn.memory.read(), "memory.read");
			assert.deepEqual(
				read.targets.map((target) => target.target),
				["user"],
				"memory.read included a memory file that is turned off",
			);
			expectFail(
				await conn.memory.change("memory", [{ do: "add", text: "must not land" }], "agent"),
				"refused",
				"write turned-off memory",
			);
			const added = `user-${uniqueTag()} kept`;
			expectOk(await conn.memory.change("user", [{ do: "add", text: added }], "agent"), "write user file");
			const after = expectOk(await conn.memory.read(), "memory.read after");
			const user = after.targets.find((target) => target.target === "user");
			assert.ok(user?.entries.includes(added), "the user entry did not land");
			await conn.close();
		} finally {
			await backend?.close();
			removeHome(home);
		}
	});

	it("offers no memory file when the profile turned both off", async () => {
		let home: TestHome | undefined;
		let backend: HermesBackend | undefined;
		try {
			home = makeHome(scratch, "memory-both-off", {
				extraConfig: "memory:\n  memory_enabled: false\n  user_profile_enabled: false\n",
			});
			backend = openBackend(home);
			const opened = expectOk(await backend.open({ place: "p", conversation: "c", config: {} }), "open");
			const conn = opened.connection;
			assert.deepEqual(opened.info.abilities.files, []);
			const read = expectOk(await conn.memory.read(), "memory.read");
			assert.deepEqual(read.targets, []);
			expectFail(
				await conn.memory.change("user", [{ do: "add", text: "must not land" }], "agent"),
				"refused",
				"write turned-off user file",
			);
			await conn.close();
		} finally {
			await backend?.close();
			removeHome(home);
		}
	});

	it("serves several connections at once and keeps the others after one closes", async () => {
		let home: TestHome | undefined;
		let backend: HermesBackend | undefined;
		try {
			home = makeHome(scratch, "multi-conn");
			backend = openBackend(home);
			const first = expectOk(await backend.open({ place: "p", conversation: "conv-one", config: {} }), "open one");
			const second = expectOk(await backend.open({ place: "p", conversation: "conv-two", config: {} }), "open two");
			const tag = uniqueTag();
			expectOk(
				await first.connection.memory.change("memory", [{ do: "add", text: `one-${tag}` }], "agent"),
				"add one",
			);
			expectOk(
				await second.connection.memory.change("memory", [{ do: "add", text: `two-${tag}` }], "agent"),
				"add two",
			);
			const both = expectOk(await second.connection.memory.read(), "read two");
			const entries = both.targets.find((target) => target.target === "memory")?.entries ?? [];
			assert.ok(
				entries.includes(`one-${tag}`) && entries.includes(`two-${tag}`),
				"both connections see the profile memory",
			);
			await first.connection.close();
			const still = expectOk(await second.connection.memory.read(), "read after closing the other");
			assert.ok((still.targets.find((target) => target.target === "memory")?.entries ?? []).includes(`two-${tag}`));
			await second.connection.close();
		} finally {
			await backend?.close();
			removeHome(home);
		}
	});
});
