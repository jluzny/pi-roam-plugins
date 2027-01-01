// The Node side of the note's component test (`test/component/note.test.tsx`): what only Node can do for the case's own server,
// as `test/web-standin/control.node.ts` does for the settings page. A `<name>.node.ts` module of a component test runs
// in the test's process, on the case's test server.

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { caseServer } from "@earendil-works/pi-roam/v1/testing";

/**
 * Writes the prompt template `name` (its file `<name>.md`) into the case server's user templates folder
 * (`<home>/.config/pi/prompts`), as a person's own prompt template: a frontmatter description and a body. Answers the
 * file's path.
 */
export async function writeTemplate(name: string, description: string, body: string): Promise<string> {
	const server = caseServer();
	const folder = join(server.home, ".config", "pi", "prompts");
	await mkdir(folder, { recursive: true });
	const path = join(folder, `${name}.md`);
	await writeFile(path, `---\ndescription: ${description}\n---\n${body}\n`);
	return path;
}
