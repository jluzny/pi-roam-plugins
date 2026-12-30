// The texts people read.
import { formatTime } from "@earendil-works/pi-roam/v1";
import { autoResumePlugin } from "./plugin.ts";

const CLOCK: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
const DAY: Intl.DateTimeFormatOptions = {
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
};

/** Whether `at` is on today's calendar date, locally. */
function isToday(at: number): boolean {
	const then = new Date(at);
	const now = new Date();
	return (
		then.getFullYear() === now.getFullYear() && then.getMonth() === now.getMonth() && then.getDate() === now.getDate()
	);
}

export const messages = autoResumePlugin.messages({
	en: {
		title: "Auto-resume",
		tickRead: "Read",
		tickEdit: "Edit",
		switchLabel: "Resume after usage limits",
		switchNote:
			"When a usage limit stops a session's agent, the agent continues by itself once the limit's window is open again.",
		pausedUntil: (at: number) => `Paused until ${formatTime(at, isToday(at) ? CLOCK : DAY)}`,
		tryingAgain: (at: number) => `Trying again at ${formatTime(at, isToday(at) ? CLOCK : DAY)}`,
		stoppedAfter: (tries: number) => `Stopped after ${tries} tries`,
		resumeNow: "Resume now",
		cancel: "Cancel",
		resumedAfterLimit: (from: number, to: number) =>
			`Resumed after a limit, paused ${formatTime(from, CLOCK)}–${formatTime(to, CLOCK)}`,
	},
});
