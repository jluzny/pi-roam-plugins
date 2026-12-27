// Copied from power-pack's shared/text.ts: a plugin's folder has to hold all it imports.

/** Truncates text without splitting a UTF-16 surrogate pair and appends a clear marker when clipped. */
export function truncateText(text: string, maxChars: number): { readonly text: string; readonly truncated: boolean } {
	if (text.length <= maxChars) return { text, truncated: false };
	let end = Math.max(0, maxChars);
	if (end > 0) {
		const code = text.charCodeAt(end - 1);
		if (code >= 0xd800 && code <= 0xdbff) end -= 1;
	}
	return {
		text: `${text.slice(0, end)}\n\n[Truncated — showing ${end} of ${text.length} characters]`,
		truncated: true,
	};
}
