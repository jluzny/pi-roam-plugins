// What of a person's typed message may be recorded. Pure. Commands and very short messages are left out as Hermes
// leaves them out; a message with a key, a stated password or a sign-in link is left out whole; and a text that is a
// prompt template filled in (a file's text, sent as `/name`) is not something the person typed.

import { checkText } from "./text.ts";

/** Hermes records nothing this short. */
const SHORT = 5;

// A message may have a million characters and is checked in the Pi server, so no pattern here may backtrack from many
// starts over a long run: every repetition is bounded, and what needs a whole web address looks at each address once.

const PASSWORD = "(?:password|passwd|passphrase|passcode|pwd|heslo|hesla|passwort|kennwort|api[ _-]?key)";
const STATES = "(?:is|are|was|ist|lautet|je)";

/** What reads as a password or a key, beyond what `checkText` knows. Wide on purpose: skipping is cheap. */
const SECRETS: readonly { readonly pattern: RegExp; readonly reason: string }[] = [
	{
		pattern:
			/\b(?:password|passwd|passphrase|passcode|pwd|pin|secret|token|api[ _-]?key|access[ _-]?key|client[ _-]?secret|credentials?|recovery[ _-]?code|one[ -]?time[ _-]?code|otp|heslo|passwort|kennwort)\b\s{0,20}(?:is|are|was|ist|je|:|=)\s{0,20}\S/i,
		reason: "states a password or secret",
	},
	// "the password for the db is …", "heslo k … je …"
	{
		pattern: new RegExp(
			`\\b${PASSWORD}\\s{1,10}(?:for|of|to|on|k|ke|ku|do|na|pro|od|u|v|ve|za|für|zum|zur|von|vom|der|des|auf|in|im)\\b` +
				`(?:\\s{1,10}[^\\s:=]{1,40}){0,6}?` +
				`(?:\\s{1,10}${STATES}(?=[\\s:=])|\\s{0,10}[:=])\\s{0,20}[:=]?\\s{0,20}\\S`,
			"i",
		),
		reason: "states a password or secret",
	},
	{
		pattern: /\b(?:my|the)\s{1,10}(?:password|passphrase|pin)\s{1,10}(?=\S{0,200}\d)\S{4}/i,
		reason: "states a password or secret",
	},
	// "user: … pass: …"
	{
		pattern:
			/\b(?:user(?:name)?|usr|login)\s{0,10}[:=]\s{0,10}\S{1,60}?[\s,;/|]{1,5}(?:pass|pwd|passwd|password)\s{0,10}[:=]/i,
		reason: "states a password",
	},
	{ pattern: /\bpw\s{0,10}[:=]\s{0,10}\S/i, reason: "states a password" },
	// "pass: X" alone: X looks like a password (a digit, a symbol or a capital inside), or stands alone on its line
	// with "pass" not after another word, as in "Second pass: done".
	{
		pattern: /\b[Pp](?:ass|ASS)[ \t]{0,10}[:=][ \t]{0,10}(?=\S{0,100}?(?:\d|[!@#$%^&*+=]\S|[a-z][A-Z]))\S{4}/,
		reason: "states a password",
	},
	{
		pattern: /(?:^|[\n.;,:|>(])[ \t]{0,10}[Pp](?:ass|ASS)[ \t]{0,10}[:=][ \t]{0,10}\S{4,200}[ \t]{0,10}(?![^\r\n])/,
		reason: "states a password",
	},
	// The word at the end of a line, and one word alone on the next.
	{
		pattern:
			/\b(?:password|passwd|passphrase|passcode|pwd|pw|heslo|passwort|kennwort)\b[ \t]{0,10}[:=]?[ \t]{0,10}(?:\r?\n[ \t]{0,20}){1,3}\S{4,200}[ \t]{0,10}(?![^\r\n])/i,
		reason: "holds a password on its own line",
	},
	{ pattern: /\bbearer\s{1,10}[A-Za-z0-9._~+/-]{16}/i, reason: "holds an access token" },
	{ pattern: /\btskey-[a-z]{1,20}-[A-Za-z0-9-]{8}/i, reason: "holds a Tailscale key" },
	// Sign-in links, also written without `https://`.
	{ pattern: /\/_pi-roam\/\S{0,500}#\S{8}/i, reason: "holds a sign-in link" },
	{ pattern: /\blogin\.tailscale\.com\/a\/[A-Za-z0-9]/i, reason: "holds a sign-in link" },
	{
		pattern: /\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s/@:]{1,200}:[^\s/@]{1,500}@/i,
		reason: "holds an address with a password",
	},
];

/** A web address: one match takes the whole run, so a text is read once. */
const ADDRESS = /https?:\/\/\S+/gi;
const SIGN_IN_PATH =
	/[/#?&=](?:log[-_]?in|sign[-_]?in|sign[-_]?up|invite|invitation|join|owner|reset(?:[-_]password)?|magic(?:[-_]link)?|activate|verify|confirm|claim|auth|token|session)(?:[/=?#]|%2F)\S{8}/i;
const KEY_PARAMETER =
	/[?#&](?:token|key|api_?key|code|secret|sig|signature|password|auth|access_token|id_token|refresh_token|invite|session|ticket|otp)=[^&#]{6}/i;
/**
 * What follows `host/#` or `host:port#`, with or without a scheme. Only looked ahead at, so a match takes none of the
 * next one.
 */
const FRAGMENT = /[\w\]](?::\d{2,5}\/?|\/)#(?=([^\s#]{1,500}))/g;
/** A host that only signs people in, up to its path. */
const SIGN_IN_HOST = /^https?:\/\/(?:login|signin|auth|sso)\.[^/?#]{1,200}\//i;

/** Whether `part` of an address has a long run of letters and digits mixed, as a token has and words do not. */
const tokenLike = (part: string): boolean =>
	part.match(/[A-Za-z0-9]{12,}/g)?.some((run) => /\d/.test(run) && /[A-Za-z]/.test(run)) === true;

/** Whether the fragment of an address holds a token. */
function tokenFragment(fragment: string): boolean {
	// A token may be cut into short runs by its own `-` and `_`; a heading's anchor has more words, or no capitals.
	const mixed =
		/^[\w.~=-]{20,}$/.test(fragment) &&
		/[a-z]/.test(fragment) &&
		/[A-Z]/.test(fragment) &&
		/\d/.test(fragment) &&
		fragment.split("-").length <= 3;
	return mixed || tokenLike(fragment);
}

function signInLink(address: string): boolean {
	if (SIGN_IN_PATH.test(address) || KEY_PARAMETER.test(address)) return true;
	const host = SIGN_IN_HOST.exec(address);
	if (host !== null && tokenLike(address.slice(host[0].length))) return true;
	const hash = address.indexOf("#");
	return hash >= 0 && tokenFragment(address.slice(hash + 1));
}

/** Why `text` is not recorded because of what it holds, or `undefined`. Never quotes the text. */
export function withheld(text: string): string | undefined {
	const found = checkText(text)?.reason ?? SECRETS.find(({ pattern }) => pattern.test(text))?.reason;
	if (found !== undefined) return found;
	for (const [address] of text.matchAll(ADDRESS)) if (signInLink(address)) return "holds a sign-in link";
	for (const [, fragment] of text.matchAll(FRAGMENT)) if (tokenFragment(fragment!)) return "holds a sign-in link";
	return undefined;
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
