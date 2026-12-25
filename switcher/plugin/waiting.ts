// The sessions and subagents with a request the person can answer now, read again whenever their inbox changes. A
// session's row says `needs-you` to nobody, so the inbox is asked.
//
// Adapted from `use-waiting.ts` of pi-roam-threads (https://github.com/dbachelder/pi-roam-threads):
//
// MIT License, Copyright (c) 2026 Dan Bachelder
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
// documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
// rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
// Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
// WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
// COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import { type RequestId, RequestInbox } from "@earendil-works/pi-roam/v1";
import { useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";

const NONE: ReadonlySet<string> = new Set();
const PAGE = 100;

/** The switcher's row keys asking something: a session's, and `<session>/<conversation>` for who asked there. */
export function useWaiting(): ReadonlySet<string> {
	const hold = useHeld(RequestInbox, {}, ["revision"]);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const revision = held?.data.revision;
	const { overlap } = useAction(held);
	const [waiting, setWaiting] = useState(NONE);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new revision is what asks for a new read
	useEffect(() => {
		if (held === undefined) return;
		let current = true;
		void overlap(async (ctx) => {
			const keys = new Set<string>();
			let after: RequestId | undefined;
			do {
				const page = await held.plain.actionablePage(
					{ limit: PAGE, ...(after === undefined ? {} : { after }) },
					ctx,
				);
				for (const { conversation, workspace } of page.rows) {
					if (conversation === null || conversation === undefined) keys.add(workspace as string);
					else {
						keys.add(`${conversation.session}/${conversation.key}`);
						keys.add(conversation.session);
					}
				}
				after = page.next;
			} while (after !== undefined && current);
			return keys;
		}).then((read) => {
			if (current && read.kind === "done") setWaiting(read.value);
		});
		return () => {
			current = false;
		};
	}, [held, revision, overlap]);
	return waiting;
}
