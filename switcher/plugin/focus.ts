// Puts the keyboard where the person chose to go, once that session is drawn: otherwise it stays in the terminal or the
// subagent's field they came from, and what they type next goes there. Read off the coding app's marks in the page.

/** How long a session may take to draw before the focus is left alone. */
const PATIENCE = 5000;

export function focusComposer(session: string, conversation: string | undefined): void {
	// A touch screen would open its keyboard over what was just asked for.
	if (matchMedia("(pointer: coarse)").matches) return;
	const until = performance.now() + PATIENCE;
	let taken = false;
	// The person has moved on by themselves: theirs to keep.
	const leave = () => {
		taken = true;
	};
	const events = ["keydown", "pointerdown"] as const;
	for (const event of events) window.addEventListener(event, leave, true);
	const done = () => {
		for (const event of events) window.removeEventListener(event, leave, true);
	};
	const look = () => {
		if (taken || performance.now() > until) return done();
		const frame = document.querySelector(`[data-coding-session="${CSS.escape(session)}"]`);
		const field = [
			...(frame?.querySelectorAll<HTMLElement>('[data-composer-field] [contenteditable="true"]') ?? []),
		].find((one) => one.closest("[data-subagents-pane]")?.getAttribute("data-subagents-pane") === conversation);
		if (field === undefined) return void requestAnimationFrame(look);
		field.focus();
		done();
	};
	// After the switcher has closed and the address has changed.
	requestAnimationFrame(look);
}
