// The order of the switcher, as in the herdr desktop app mod it is modelled on.

export type Status = "needs-you" | "failed" | "working" | "unread" | "idle";

export type Entry = {
	readonly key: string;
	readonly label: string;
	/** The project's name; `""` outside any. */
	readonly space: string;
	readonly status: Status;
};

/**
 * The one shown now, then the ones used before it; then those needing you, then the working ones, then the rest, each
 * group by project and name. Only keys among `entries` come out.
 */
export function arrange(history: readonly string[], entries: readonly Entry[], current: string | undefined): string[] {
	const live = new Set(entries.map((entry) => entry.key));
	const order = new Set<string>();
	for (const key of [current, ...history]) if (key !== undefined && live.has(key)) order.add(key);
	const group = ({ status }: Entry) =>
		status === "needs-you" || status === "failed" ? 1 : status === "working" ? 2 : 3;
	const left = entries
		.filter((entry) => !order.has(entry.key))
		.sort((a, b) => group(a) - group(b) || a.space.localeCompare(b.space) || a.label.localeCompare(b.label));
	return [...order, ...left.map((entry) => entry.key)];
}

/** `history` with `current` moved to its front. */
export function record(history: readonly string[], current: string): string[] {
	return [...new Set([current, ...history])].slice(0, 500);
}

/** Where the selection starts: on the one before, so one tap goes back to it. */
export function initialIndex(order: readonly string[], current: string | undefined): number {
	return order.length > 1 && order[0] === current ? 1 : 0;
}

export function advance(index: number, delta: number, count: number): number {
	return count ? (index + delta + count) % count : 0;
}
