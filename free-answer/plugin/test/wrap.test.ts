// The wrap alone: what it takes, what it leaves to Pi, and that it goes without a trace.
import assert from "node:assert/strict";
import { it } from "node:test";
import { takeWritten } from "../wrap.ts";

const input = { question: "Which?", choices: ["A", "B"] };
const question = () => ({
	validateAnswer(asked: unknown, answer: unknown) {
		const { choices } = asked as { choices?: string[] };
		const { text } = answer as { text: string };
		if (choices !== undefined && !choices.includes(text)) throw new Error("refused");
		if (text === "never") throw new Error("another rule");
	},
});

it("takes a written answer, and leaves blank ones and other rules to Pi", () => {
	const type = question();
	assert.throws(() => type.validateAnswer(input, { text: "C" }), /refused/);
	assert.ok(takeWritten(type));
	type.validateAnswer(input, { text: "A" });
	type.validateAnswer(input, { text: "Neither, wait for me" });
	assert.throws(() => type.validateAnswer(input, { text: "  " }), /refused/);
	assert.throws(() => type.validateAnswer(input, { text: "never" }), /another rule/);
});

it("puts Pi's own back, also when a newer copy wrapped it meanwhile", () => {
	const type = question();
	const first = takeWritten(type)!;
	const second = takeWritten(type)!;
	first();
	type.validateAnswer(input, { text: "C" });
	second();
	assert.throws(() => type.validateAnswer(input, { text: "C" }), /refused/);
	const alone = question();
	const before = alone.validateAnswer;
	takeWritten(alone)!();
	assert.equal(alone.validateAnswer, before);
});

it("returns what Pi's check returns, so an asynchronous one is not dropped", async () => {
	const type = {
		validateAnswer: async (asked: unknown, answer: unknown) => {
			const { text } = answer as { text: string };
			if (text === "never") throw new Error("another rule");
			return { checked: asked !== undefined };
		},
	};
	takeWritten(type)!();
	assert.deepEqual(await type.validateAnswer(input, { text: "C" }), { checked: true });
	await assert.rejects(type.validateAnswer(input, { text: "never" }), /another rule/);
});

it("touches nothing that has another shape", () => {
	for (const type of [undefined, null, {}, { validateAnswer: true }, Object.freeze(question())])
		assert.equal(takeWritten(type), undefined);
});
