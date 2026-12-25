import assert from "node:assert/strict";
import { it } from "node:test";
import { advance, arrange, type Entry, initialIndex, record } from "../plugin/order.ts";

const entry = (key: string, status: Entry["status"] = "idle", space = "a"): Entry => ({
	key,
	label: key,
	space,
	status,
});

it("orders the current one, then the used, then those needing you, working, the rest", () => {
	const entries = [
		entry("z"),
		entry("work", "working"),
		entry("ask", "needs-you", "z"),
		entry("unread", "unread", "b"),
		entry("used"),
		entry("now"),
	];
	assert.deepEqual(arrange(["used", "gone"], entries, "now"), ["now", "used", "ask", "work", "z", "unread"]);
});

it("starts on the previous one, on the first without a current one, and wraps", () => {
	assert.equal(initialIndex(["a", "b"], "a"), 1);
	assert.equal(initialIndex(["a", "b"], undefined), 0);
	assert.equal(initialIndex(["a"], "a"), 0);
	assert.equal(advance(0, -1, 3), 2);
	assert.equal(advance(2, 1, 3), 0);
	assert.deepEqual(record(["a", "b"], "b"), ["b", "a"]);
});
