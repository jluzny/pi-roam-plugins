// What of a person's typed message may be recorded. Pure. Commands and very short messages are left out as Hermes
// leaves them out; a message with a key, a stated password or a sign-in link is left out whole; and a text that is a
// prompt template filled in (a file's text, sent as `/name`) is not something the person typed.

import { checkText } from "./text.ts";

/** Hermes records nothing this short. */
const SHORT = 5;

/** What reads as a password or a sign-in link, beyond the keys `checkText` knows. Wide on purpose: skipping is cheap. */
const SECRETS: readonly { readonly pattern: RegExp; readonly reason: string }[] = [
	{
		pattern:
			/\b(?:password|passwd|passphrase|passcode|pwd|pin|secret|token|api[ _-]?key|access[ _-]?key|client[ _-]?secret|credentials?|recovery[ _-]?code|one[ -]?time[ _-]?code|otp|heslo|passwort|kennwort)\b\s*(?:is|are|was|ist|je|:|=)\s*\S/i,
		reason: "states a password or secret",
	},
	{ pattern: /\b(?:my|the)\s+(?:password|passphrase|pin)\s+(?=\S*\d)\S{4,}/i, reason: "states a password or secret" },
	{ pattern: /\bbearer\s+[A-Za-z0-9._~+/-]{16,}/i, reason: "holds an access token" },
	{ pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/i, reason: "holds an address with a password" },
	{
		pattern:
			/\bhttps?:\/\/\S*?[/#?&=](?:log[-_]?in|sign[-_]?in|sign[-_]?up|invite|invitation|join|owner|reset(?:[-_]password)?|magic(?:[-_]link)?|activate|verify|confirm|claim|auth|token|session)(?:[/=?#]|%2F)\S{8,}/i,
		reason: "holds a sign-in link",
	},
	{
		pattern:
			/\bhttps?:\/\/\S*?[?#&](?:token|key|api_?key|code|secret|sig|signature|password|auth|access_token|id_token|refresh_token|invite|session|ticket|otp)=[^\s&#]{6,}/i,
		reason: "holds a link with a key in it",
	},
	{ pattern: /\/_pi-roam\/\S*#\S{8,}/i, reason: "holds a sign-in link" },
];

/** Why `text` is not recorded because of what it holds, or `undefined`. Never quotes the text. */
export function withheld(text: string): string | undefined {
	return checkText(text)?.reason ?? SECRETS.find(({ pattern }) => pattern.test(text))?.reason;
}

/** Whether `text` is one Hermes would not record either: a command, or very short. */
export function notRecorded(text: string): boolean {
	const said = text.trim();
	return said.startsWith("/") || said.length <= SHORT;
}

/** A template's placeholders, as the prompt plugin fills them. */
const PLACEHOLDER = /\$\{(?:\d+|ARGUMENTS|@):-[^}]*\}|\$\{@:\d+(?::\d+)?\}|\$(?:ARGUMENTS|@|\d+)/g;
const FRONTMATTER = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/;
/** A template with less of its own text than this is mostly its arguments: what it makes is what the person typed. */
const OWN_TEXT = 20;

/** Whether `said` is the prompt template `file` (its whole text) filled in: its own words are all there, in order. */
export function fromTemplate(said: string, file: string): boolean {
	const parts = file
		.replace(FRONTMATTER, "")
		.split(PLACEHOLDER)
		.map((part) => part.replace(/\r\n/g, "\n").trim());
	if (parts.reduce((length, part) => length + part.length, 0) < OWN_TEXT) return false;
	const text = said.replace(/\r\n/g, "\n").trim();
	if (!text.startsWith(parts[0]!)) return false;
	let at = parts[0]!.length;
	for (const part of parts.slice(1)) {
		const found = text.indexOf(part, at);
		if (found < 0) return false;
		at = found + part.length;
	}
	return true;
}
