// Session search snippets: Hermes's session_search tool wraps matched terms of a snippet in `>>>term<<<`
// (tools/session_search_tool.py, _derived_snippet). The Hermes backend takes that one marker layer off what agents
// see, without damaging text that itself contains >>> or <<< (code, diffs, Python prompts).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { stripSearchMarkers } from "../plugin/backends/hermes.ts";

describe("session search snippets", () => {
	it("removes the markers Hermes puts around matched terms", () => {
		assert.equal(stripSearchMarkers("The >>>deployment<<< checklist", "deployment"), "The deployment checklist");
		assert.equal(stripSearchMarkers("item >>>5<<< here", "5"), "item 5 here");
		assert.equal(stripSearchMarkers(">>>Deploy<<< the >>>checklist<<<", "deploy checklist"), "Deploy the checklist");
		assert.equal(stripSearchMarkers(">>>foo bar<<< end", '"foo bar"'), "foo bar end");
		assert.equal(
			stripSearchMarkers("run >>>my-app.config.ts<<< now", "my-app.config.ts"),
			"run my-app.config.ts now",
		);
		assert.equal(stripSearchMarkers(">>>deployment<<< and >>>deploys<<<", "deploy*"), "deployment and deploys");
		assert.equal(stripSearchMarkers("keep >>>OR<<<", "foo OR bar"), "keep >>>OR<<<");
	});

	it("leaves >>> and <<< that the text itself has", () => {
		assert.equal(stripSearchMarkers(">>> print(1)\n<<< end", "deployment"), ">>> print(1)\n<<< end");
		// Markers that already wrapped a query term: one layer off restores the text as it was.
		assert.equal(stripSearchMarkers(">>>>>>weird<<<<<<", "weird"), ">>>weird<<<");
		assert.equal(stripSearchMarkers(">>> >>>print<<<(1)", "print"), ">>> print(1)");
		assert.equal(stripSearchMarkers("<<< >>>end<<<", "end"), "<<< end");
		assert.equal(stripSearchMarkers(">>> note <<<", "end"), ">>> note <<<");
	});

	it("does nothing without a query term", () => {
		assert.equal(stripSearchMarkers(">>>x<<<", ""), ">>>x<<<");
		assert.equal(stripSearchMarkers("plain", "word"), "plain");
	});
});
