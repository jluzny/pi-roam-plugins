// The reader against a small project on disk and against a folder with nothing in it.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { readRoadmap } from "../plugin/lib/roadmap.ts";

it("reads tasks with their status, changes with task counts, and specs", async () => {
	const root = await mkdtemp(join(tmpdir(), "roadmap-reader-"));
	try {
		const put = async (path: string, text: string) => {
			await mkdir(join(root, path, ".."), { recursive: true });
			await writeFile(join(root, path), text);
		};
		await put(
			"PLAN.md",
			"# Plan\n\n**P1 tasks**\n- **P1-A** Open one. [x](openspec/changes/p1-a/)\n- **P1-B** Old one\n  [y](openspec/specs/cap/spec.md)\n- **P1-C** No folder\n",
		);
		await put("openspec/changes/p1-a/tasks.md", "- [x] one\n- [ ] two\n");
		await put("openspec/changes/archive/2025-01-01-p1-b/specs/cap/spec.md", "# Delta\n");
		await put("openspec/specs/cap/spec.md", "# Cap\n");
		const roadmap = await readRoadmap(root);
		const [milestone] = roadmap.plan.milestones;
		assert.equal(milestone?.title, "P1 tasks");
		assert.deepEqual(
			milestone?.tasks.map((task) => [task.id, task.status]),
			[
				["P1-A", "open"],
				["P1-B", "done"],
				["P1-C", "other"],
			],
		);
		assert.deepEqual(milestone?.tasks[1]?.links, ["openspec/specs/cap/spec.md"]);
		assert.deepEqual(roadmap.changes[0]?.tasks, { done: 1, total: 2 });
		assert.deepEqual(roadmap.changes[1]?.deltaSpecs, ["openspec/changes/archive/2025-01-01-p1-b/specs/cap/spec.md"]);
		assert.deepEqual(roadmap.specs, [{ name: "cap", path: "openspec/specs/cap/spec.md" }]);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

it("gives empty lists for a folder with no plan and no openspec", async () => {
	const roadmap = await readRoadmap("/nonexistent-project");
	assert.equal(roadmap.plan.found, false);
	assert.deepEqual([roadmap.plan.milestones, roadmap.changes, roadmap.specs], [[], [], []]);
});
