// The agents with a request the person can answer now, read again whenever their inbox changes: by
// `<session>/<conversation>`. Only requests a conversation asked from (a request without one cannot be answered from
// the page) and no mark on the session for a subagent's ask.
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

import { type RequestId, RequestInbox, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";

/** An agent that asked the reader something they can still answer. */
export type Asking = { readonly session: SessionId; readonly conversation: ConversationKey; readonly asker: string };

const NONE: ReadonlyMap<string, Asking> = new Map();
const PAGE = 100;

/** Whether two of these maps hold the same answers. */
function same(before: ReadonlyMap<string, Asking>, after: ReadonlyMap<string, Asking>): boolean {
	if (before.size !== after.size) return false;
	for (const [key, one] of before) {
		const other = after.get(key);
		if (
			other === undefined ||
			other.session !== one.session ||
			other.conversation !== one.conversation ||
			other.asker !== one.asker
		)
			return false;
	}
	return true;
}

/** Those agents by `<session>/<conversation>`, read again whenever the reader's Inbox changes. */
export function useAsking(): ReadonlyMap<string, Asking> {
	const hold = useHeld(RequestInbox, {}, ["revision"]);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const revision = held?.data.revision;
	const { overlap } = useAction(held);
	const [asking, setAsking] = useState(NONE);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a new revision is what asks for a new read
	useEffect(() => {
		if (held === undefined) return;
		let current = true;
		void overlap(async (ctx) => {
			const found = new Map<string, Asking>();
			let after: RequestId | undefined;
			do {
				const page = await held.plain.actionablePage(
					{ limit: PAGE, ...(after === undefined ? {} : { after }) },
					ctx,
				);
				for (const { conversation, asker } of page.rows) {
					if (conversation === undefined) continue;
					const key = `${conversation.session}/${conversation.key}`;
					if (!found.has(key))
						found.set(key, {
							session: conversation.session,
							conversation: conversation.key as ConversationKey,
							asker,
						});
				}
				after = page.next;
			} while (after !== undefined && current);
			return found;
		}).then((read) => {
			// The last answer stays while a new one is read.
			if (current && read.kind === "done") setAsking((before) => (same(before, read.value) ? before : read.value));
		});
		return () => {
			current = false;
		};
	}, [held, revision, overlap]);
	return asking;
}
