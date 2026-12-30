// A scheduled run stopped by a usage limit resumes, and the resumed run still can't make a schedule: the automation
// plugin's wake-block check sees the schedule's input through the failure, the note and the continue.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { epochNow, Workspace, type WorkspaceId, withTicks } from "@earendil-works/pi-roam/v1";
import { ResumeNote } from "../plugin/contract.ts";
import { as, entriesOf, makeSession, sleep, startWorld, stopWorld } from "./fixture.ts";

const SOURCE = process.env.PI_ROAM_AUTOMATION_PLUGIN;
const present = SOURCE !== undefined && existsSync(join(SOURCE, "plugin.json"));
const failure = (errorMessage: string) => `!error ${errorMessage}`;
const LIMIT =
	"429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly. Use balance to continue.";
const TRY_SCHEDULE =
	"try { await tools.badlogic__automation__tools__schedule({ name: 'Joined', prompt: 'x', every: '1d' }); " +
	"return ['TRY', 'ALLOWED'].join(''); } catch (error) { return ['TRY', 'REFUSED: ', error.message].join(''); }";

async function copyPlugin(): Promise<string> {
	if (SOURCE === undefined) throw new Error("PI_ROAM_AUTOMATION_PLUGIN is required");
	const copy = await mkdtemp(join(tmpdir(), "auto-resume-automation-"));
	for (const name of await readdir(SOURCE))
		if (/\.(ts|tsx|css|json|md)$/.test(name) && name !== "package-lock.json")
			await cp(join(SOURCE, name), join(copy, name));
	return copy;
}

it(
	"a resumed scheduled run still cannot create a schedule",
	{ skip: present ? false : "set PI_ROAM_AUTOMATION_PLUGIN to the automation plugin folder" },
	async () => {
		const automation = await copyPlugin();
		const world = await startWorld([automation]);
		try {
			const { session } = await makeSession(world, "Scheduled", [
				failure(LIMIT),
				`!call codemode ${JSON.stringify({ code: TRY_SCHEDULE })}`,
				"FINAL_DONE",
			]);
			await as(world, world.owner, async (ctx) => {
				const place = withTicks(
					await ctx.get(Workspace, { workspace: session as unknown as WorkspaceId }),
					"make",
				)!;
				await place.makeThing(
					{
						kind: "badlogic.automation.schedule" as never,
						name: "Main",
						input: { task: "Scheduled task", every: 15, first: epochNow() - 1000 },
					},
					ctx,
				);
			});
			const deadline = Date.now() + 12_000;
			let entries: readonly unknown[] = [];
			while (Date.now() < deadline) {
				entries = await entriesOf(world, world.owner, session);
				const text = JSON.stringify(entries).replaceAll("\\", "");
				if (text.includes("FINAL_DONE")) break;
				await sleep(100);
			}
			const text = JSON.stringify(entries).replaceAll("\\", "");
			assert.ok(
				entries.some((entry) => (entry as { kind?: string }).kind === ResumeNote.kind),
				"the resumed run carries its resume note",
			);
			assert.match(text, /TRYREFUSED: automation: this run comes from a schedule/);
			assert.doesNotMatch(text, /TRYALLOWED/);
			assert.ok(text.includes("FINAL_DONE"), "the resumed run finished");
		} finally {
			await stopWorld(world);
			await rm(automation, { recursive: true, force: true });
		}
	},
);
