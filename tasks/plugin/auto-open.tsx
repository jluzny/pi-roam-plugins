// Opens the Tasks pane once in each new session the person opens in the coding app on this device (a composer part, so
// the cursor stays in the message box), with a switch under the person's Preferences to turn it off on this device.
// "New" is compared with a stored starting point (the first time this device ran this feature): older sessions are
// left as they are, and a session already handled (opened, or left alone because its area had another view) is kept.
// The session's id is a UUIDv7 minted at its make, so its first 48 bits are its creation time; ids of another form are
// treated as old. Nothing here changes the server, the contract or stored data: only page slots in browser storage.

import { bool, nullable, num, obj } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import {
	plugin,
	RowList,
	SwitchRow,
	slotOf,
	useHost,
	useMe,
	useMessages,
	useNarrowViewport,
	usePageSlot,
} from "@earendil-works/pi-roam/v1/web";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import { useDrawingApp } from "@earendil-works/pi-roam/v1/web/kit";
import { type ComposerButtonProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { TasksPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { tasksPlugin } from "./plugin.ts";

const tasksWeb = plugin("powerpack.tasks");

/** Whether auto-open is on for this person and device, and when this device first ran it (`null`: not yet). */
export type AutoOpenState = { readonly on: boolean; readonly since: number | null };

/** The first value of the auto-open slot: on, with no starting point until the feature first runs. */
export const AUTO_OPEN_INITIAL: AutoOpenState = { on: true, since: null };

/** The person's switch and this device's starting point. Stored per person and device, never on the server. */
export const AutoOpen = tasksWeb.pageSlot<AutoOpenState>("auto-open", {
	initial: AUTO_OPEN_INITIAL,
	stored: { version: 1, schema: obj({ on: bool(), since: nullable(num()) }) },
});

/** Per session on this device: its auto-open was already handled (opened, or left alone). */
export const AutoOpened = tasksWeb.pageSlot<boolean>("auto-opened", {
	initial: false,
	stored: { version: 1, schema: bool() },
});

/** Only sessions made within this long (and after the starting point) auto-open; older ones are left alone. */
export const AUTO_OPEN_FRESH_MS = 24 * 60 * 60 * 1000;

/** The part name of the composer hook and the preference section's address name. */
export const AUTO_OPEN_PART = tasksPlugin.id("auto-open");
export const AUTO_OPEN_SECTION = "task-list";

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * When session `id` was made, from its UUIDv7 id's first 48 bits (milliseconds), or `undefined` for an id of another
 * form (an old UUIDv4, or a test's own id), which is then treated as old.
 */
export function sessionCreatedAt(id: string): number | undefined {
	if (!UUID_V7.test(id)) return undefined;
	const ms = Number.parseInt(`${id.slice(0, 8)}${id.slice(9, 13)}`, 16);
	return Number.isSafeInteger(ms) ? ms : undefined;
}

/** What the auto-open does for a session in `AutoOpen`: start the starting point, open, mark handled, or nothing. */
export type AutoOpenAction = "init" | "none" | "mark" | "open";

/** Decides what happens for one session (pure; see the file's head). */
export function autoOpenAction(input: {
	readonly on: boolean;
	readonly narrow: boolean;
	readonly done: boolean;
	readonly since: number | null;
	readonly createdAt: number | undefined;
	readonly now: number;
	readonly hasOtherView: boolean;
}): AutoOpenAction {
	if (input.since === null) return "init";
	if (!input.on || input.done) return "none";
	if (input.createdAt === undefined || input.createdAt <= input.since) return "none";
	if (input.now - input.createdAt > AUTO_OPEN_FRESH_MS) return "none";
	return input.narrow || input.hasOtherView ? "mark" : "open";
}

/** Whether a stored page slot can read its record (1.12's `ready`; on an older Pi Roam a set waits for the person). */
function useSlotReady(handle: {
	readonly subscribe: (changed: () => void) => () => void;
	readonly ready?: () => boolean;
}): boolean {
	const read = useCallback(() => (handle.ready === undefined ? true : handle.ready.call(handle)), [handle]);
	return useSyncExternalStore(handle.subscribe, read, read);
}

/**
 * The composer hook of the Tasks pane's auto-open: draws nothing (its `below` slot's row stays hidden with no visible
 * entry). Mounted in every session composer and on a start screen's composer; there it only records this device's
 * starting point. A viewer without Send has no composer, so it never runs for them, and a session view with no area
 * has no side to open into.
 */
export function TasksAutoOpen({ where, focus }: ComposerButtonProps) {
	const host = useHost();
	const me = useMe();
	const side = useSessionSide();
	const tabs = useSessionTabs();
	const narrow = useNarrowViewport();
	const drawing = useDrawingApp();
	const session = where.session;
	const auto = slotOf(host, AutoOpen);
	const done = slotOf(host, AutoOpened, session ?? "");
	const autoReady = useSlotReady(auto);
	const doneReady = useSlotReady(done);
	const ready = autoReady && doneReady;
	const hasOtherView = tabs !== undefined && tabs.views.length > 1;
	// The focus put back after the area splits survives this effect running again for the new layout.
	const restore = useRef<number | undefined>(undefined);
	useEffect(
		() => () => {
			if (restore.current !== undefined) cancelAnimationFrame(restore.current);
		},
		[],
	);

	useEffect(() => {
		if (me === undefined || !ready) return;
		// Only in the coding app: another app placing a session frame keeps its own look.
		if (drawing !== undefined && drawing !== CodingApp) return;
		// A turn of the event loop lets the page slot read its stored record once the person is known.
		const timer = setTimeout(() => {
			const state = auto.read();
			const action = autoOpenAction({
				on: state.on,
				narrow,
				done: done.read(),
				since: state.since,
				createdAt: session === undefined ? undefined : sessionCreatedAt(session),
				now: Date.now(),
				hasOtherView,
			});
			if (action === "init") {
				auto.set({ ...state, since: Date.now() });
				return;
			}
			if (action === "none" || side === undefined) return;
			done.set(true);
			if (action === "open") {
				// Splitting the area for a new pane moves the transcript in the DOM, which drops the focus Chromium had put
				// in the message box; put it back there (only if it was in the box, never from elsewhere) once the pane drew.
				const at = document.activeElement;
				const inBox = at !== null && at.closest("[data-composer-field]") !== null;
				side.open(TasksPane, undefined, { focus: false });
				if (inBox) {
					let tries = 0;
					const putBack = () => {
						tries += 1;
						const active = document.activeElement;
						if (active === null || active === document.body) {
							focus();
							const now = document.activeElement;
							if (now !== null && now !== document.body) {
								restore.current = undefined;
								return;
							}
						} else if (active !== at) {
							restore.current = undefined;
							return;
						}
						restore.current = tries < 10 ? requestAnimationFrame(putBack) : undefined;
					};
					restore.current = requestAnimationFrame(putBack);
				}
			}
		}, 0);
		return () => clearTimeout(timer);
	}, [me, ready, drawing, session, narrow, hasOtherView, side, auto, done, focus]);

	return null;
}

/** The Preferences section's one switch: open Tasks in new sessions on this device. */
export function TasksPreferencesSection() {
	const me = useMe();
	const [auto, setAuto] = usePageSlot(AutoOpen);
	const { t } = useMessages(messages);
	if (me === undefined) return null;
	return (
		<RowList data={{ "data-tasks-auto-open-row": "" }}>
			<SwitchRow
				checked={auto.on}
				data={{ "data-tasks-auto-open-switch": "" }}
				description={t("autoOpenLine")}
				label={t("autoOpenLabel")}
				// Turning it back on starts from now: sessions made while it was off stay as they are.
				onChange={(on) => setAuto({ on, since: on ? Date.now() : auto.since })}
			/>
		</RowList>
	);
}
