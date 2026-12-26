// The trail through a project's view: each page left behind, with the scroll position it was left at, so Back returns
// to it as it was. The view's own `go` changes the page; `go` here remembers the one being left first, and `back` goes
// to the last one remembered, or to the list without any.

import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef } from "react";
import type { SpotValue } from "./spot.ts";

/** A page left behind, and where it was scrolled to. */
type Place = { readonly spot: SpotValue; readonly scroll: number };

/** A scroll to put back once the page it belongs to is drawn. */
type Pending = { readonly key: string; readonly scroll: number };

/** How many frames putting a scroll back is tried: the page's text may still be on its way with the scroll clamped. */
const FRAMES = 60;

/** What tells two pages apart. */
function keyOf(spot: SpotValue): string {
	return `${spot.list}\n${spot.item ?? ""}\n${spot.part ?? ""}`;
}

/** The box that scrolls `root`'s page: `root` itself, or the nearest ancestor of it that scrolls, else the page. */
function scrollerOf(root: HTMLElement | null): HTMLElement | null {
	for (let at = root; at !== null; at = at.parentElement) {
		const overflow = getComputedStyle(at).overflowY;
		if (overflow === "auto" || overflow === "scroll" || overflow === "overlay") return at;
	}
	const page = document.scrollingElement;
	return page instanceof HTMLElement ? page : null;
}

/** Frames, where the page has them (the server, or a test's plain DOM, may not). */
function nextFrame(callback: () => void): number | undefined {
	return typeof requestAnimationFrame === "function" ? requestAnimationFrame(callback) : undefined;
}

function cancelFrame(frame: number | undefined): void {
	if (frame !== undefined && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
}

/**
 * `go(next)` shows another page, remembering the one shown now and its scroll; `replace(next)` changes the page
 * without adding a way back; `back()` returns to the last page remembered, with its scroll put back after it is drawn,
 * or to the list when there is none. A spot changed outside these (browser Back/Forward, another route change)
 * drops what the trail remembered.
 */
export function useTrail(
	spot: SpotValue,
	go: (spot: SpotValue | undefined) => void,
	root: RefObject<HTMLElement | null>,
): { go: (next: SpotValue) => void; replace: (next: SpotValue) => void; back: () => void } {
	const history = useRef<Place[]>([]);
	const pending = useRef<Pending | undefined>(undefined);
	const frame = useRef<number | undefined>(undefined);
	const here = useRef(spot);
	here.current = spot;
	const spotKey = keyOf(spot);
	const expected = useRef<string | undefined>(undefined);
	const lastKey = useRef(spotKey);

	const stop = useCallback(() => {
		cancelFrame(frame.current);
		frame.current = undefined;
	}, []);

	const restore = useCallback(
		(scroll: number) => {
			stop();
			let left = FRAMES;
			const put = () => {
				const box = scrollerOf(root.current);
				if (box === null) return;
				box.scrollTop = scroll;
				// A page that loads its text a moment later starts short and clamps the scroll: keep putting it back.
				if (box.scrollTop === scroll || left <= 0) return;
				left--;
				frame.current = nextFrame(put);
			};
			put();
		},
		[root, stop],
	);

	useEffect(() => stop, [stop]);

	useLayoutEffect(() => {
		const before = lastKey.current;
		lastKey.current = spotKey;
		if (before !== spotKey) {
			const ours = expected.current === spotKey;
			expected.current = undefined;
			if (!ours) {
				// The spot moved without the trail: what it remembered is no way back from here.
				history.current = [];
				stop();
				pending.current = undefined;
			}
		}
		const want = pending.current;
		if (want === undefined) return;
		pending.current = undefined;
		if (want.key === spotKey) restore(want.scroll);
	}, [spotKey, restore, stop]);

	const goTo = useCallback(
		(next: SpotValue) => {
			stop();
			pending.current = undefined;
			const current = here.current;
			if (keyOf(current) === keyOf(next)) return;
			history.current.push({ spot: current, scroll: scrollerOf(root.current)?.scrollTop ?? 0 });
			// A page opened from a scrolled one starts at its top; Back puts the old scroll back (`pending`).
			pending.current = { key: keyOf(next), scroll: 0 };
			expected.current = keyOf(next);
			go(next);
		},
		[go, root, stop],
	);

	const replace = useCallback(
		(next: SpotValue) => {
			stop();
			if (keyOf(here.current) === keyOf(next)) return;
			pending.current = { key: keyOf(next), scroll: 0 };
			expected.current = keyOf(next);
			go(next);
		},
		[go, stop],
	);

	const back = useCallback(() => {
		stop();
		const current = keyOf(here.current);
		let place = history.current.pop();
		// A page already shown (the route changed outside the trail) is no way back.
		while (place !== undefined && keyOf(place.spot) === current) place = history.current.pop();
		if (place === undefined) {
			pending.current = undefined;
			const next = { list: here.current.list };
			if (keyOf(next) !== current) expected.current = keyOf(next);
			go(next);
			return;
		}
		pending.current = { key: keyOf(place.spot), scroll: place.scroll };
		expected.current = keyOf(place.spot);
		go(place.spot);
	}, [go, stop]);

	return { go: goTo, replace, back };
}
