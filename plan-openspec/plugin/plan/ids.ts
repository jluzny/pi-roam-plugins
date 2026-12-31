// Plan IDs, ranges and warning tokens: the one ID reader every planner helper shares.

// One ID pattern for task bullets, dependency phrases, Open work and warnings: a word of letters, digits, `.` and `-`
// starting with a letter or digit. In running text an ID starts with a capital letter or digit and its trailing sentence
// dots and dashes are left out.
export const PLAN_ID = String.raw`[A-Za-z0-9][A-Za-z0-9.-]*`;
export const TASK_ID = new RegExp(`^${PLAN_ID}$`);

/** Whether bold text reads as a task id rather than a bold word in prose: an id with a digit or a dash. */
export function looksLikeTaskId(text: string): boolean {
	return TASK_ID.test(text) && /[0-9-]/.test(text);
}

export const ID_IN_TEXT = String.raw`[A-Z0-9][A-Za-z0-9.-]*`;
export const ID_AT_START = new RegExp(String.raw`^${ID_IN_TEXT}`);
/** The most slices one range may expand to; a bigger range stays a literal id rather than run out of memory. */
export const RANGE_LIMIT = 1000;

/** The ID-like tokens of running text, in order, with their offsets; trailing `.` and `-` are left out. */
export function idTokens(text: string): { id: string; at: number }[] {
	const out: { id: string; at: number }[] = [];
	const re = new RegExp(String.raw`(?<![A-Za-z0-9._-])${ID_IN_TEXT}(?![A-Za-z0-9._-])`, "g");
	let match = re.exec(text);
	while (match !== null) {
		const id = match[0].replace(/[.-]+$/, "");
		if (id !== "") out.push({ id, at: match.index });
		match = re.exec(text);
	}
	return out;
}

/** The ID at the start of `text`, if one is there: the shared ID pattern, trailing sentence dots left out. */
export function idAtStart(text: string): string | null {
	const match = ID_AT_START.exec(text);
	if (!match) return null;
	const id = match[0].replace(/[.-]+$/, "");
	return id === "" ? null : id;
}

/** `P5-L1..L3` or `P4-QR5..QR8` taken apart, when the right side names the same letters as the left. */
export function rangeOf(id: string): { prefix: string; from: number; to: number } | null {
	const dots = id.indexOf("..");
	if (dots <= 0 || dots + 2 >= id.length) return null;
	const left = id.slice(0, dots);
	const right = id.slice(dots + 2);
	let cut = left.length;
	while (cut > 0 && /[0-9]/.test(left[cut - 1] ?? "")) cut--;
	if (cut === left.length) return null;
	const prefix = left.slice(0, cut);
	const from = Number(left.slice(cut));
	let lettersEnd = 0;
	while (lettersEnd < right.length && /[A-Za-z-]/.test(right[lettersEnd] ?? "")) lettersEnd++;
	if (lettersEnd === 0) return null;
	const rightLetters = right.slice(0, lettersEnd).replace(/-+$/, "");
	const toText = right.slice(lettersEnd);
	if (!/^[0-9]+$/.test(toText)) return null;
	const leftLetters = /([A-Za-z]+)-?$/.exec(prefix)?.[1] ?? "";
	if (rightLetters === "" || rightLetters.toLowerCase() !== leftLetters.toLowerCase()) return null;
	const to = Number(toText);
	if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to)) return null;
	return { prefix, from, to };
}

/** One id or a range expanded to each id; a range past the cap stays one literal id. */
export function expandId(id: string): string[] {
	const range = rangeOf(id);
	if (range === null) return [id];
	if (range.from > range.to) return [`${range.prefix}${range.from}`];
	if (range.to - range.from > RANGE_LIMIT) return [id];
	const out: string[] = [];
	for (let n = range.from; n <= range.to; n++) out.push(`${range.prefix}${n}`);
	return out;
}

/**
 * Task IDs in an Open work row or any running text: every shape a task bullet accepts (`P4-D1`, `P4-QR20`, `P4-ZQ9`,
 * `P6-C4d`, `OS-1`, `T-4b`, `P7-KX-1..5`, a bare milestone `P4`) and ranges such as `P5-L1..L3` or `P4-QR5..QR8`
 * expanded to each slice.
 */
export function idsIn(text: string | null | undefined): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	const add = (id: string): void => {
		if (seen.has(id)) return;
		seen.add(id);
		out.push(id);
	};
	for (const { id } of idTokens(String(text ?? ""))) {
		for (const one of expandId(id)) add(one);
	}
	return out;
}

/** One piece of a warning reason: plain text, or an ID token as written (possibly unknown). */
export type WarningPart = { readonly text: string; readonly id?: string };

/** Splits a warning reason at IDs with the same parser as every other plan ID; punctuation and prose stay text. */
export function warningParts(text: string): WarningPart[] {
	const source = String(text ?? "");
	const out: WarningPart[] = [];
	let at = 0;
	for (const token of idTokens(source)) {
		if (token.at < at) continue;
		const end = token.at + token.id.length;
		if (token.at > at) out.push({ text: source.slice(at, token.at) });
		out.push({ text: token.id, id: token.id });
		at = end;
	}
	if (at < source.length) out.push({ text: source.slice(at) });
	return out;
}
