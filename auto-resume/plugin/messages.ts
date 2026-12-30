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
		switchLabel: "Resume after limits, overloads, server errors and dropped connections",
		switchNote:
			"When a usage limit, an overload, a server error or a dropped connection stops a session's agent, the agent continues by itself: after the limit's window opens again, or after a growing wait.",
		pausedUntil: (at: number) => `Paused until ${formatTime(at, isToday(at) ? CLOCK : DAY)}`,
		tryingAgain: (at: number) => `Trying again at ${formatTime(at, isToday(at) ? CLOCK : DAY)}`,
		stoppedAfter: (tries: number) => `Stopped after ${tries} tries`,
		couldntResume: "Couldn't resume",
		resumeNow: "Resume now",
		cancel: "Cancel",
		resumedAfterLimit: (from: number, to: number) =>
			`Resumed after a limit, paused ${formatTime(from, CLOCK)}–${formatTime(to, CLOCK)}`,
		resumedAfterConnection: (from: number, to: number) =>
			`Resumed after a connection problem, paused ${formatTime(from, CLOCK)}–${formatTime(to, CLOCK)}`,
		resumedAfterServerError: (from: number, to: number) =>
			`Resumed after a server error, paused ${formatTime(from, CLOCK)}–${formatTime(to, CLOCK)}`,
		checkAgain: "Check again",
		checking: "Checking…",
		checkedAt: (at: number) => `Checked ${formatTime(at, isToday(at) ? CLOCK : DAY)}`,
		usageRead: (label: string, windows: string) => `${label}: ${windows}`,
		usageUnreadable: (label: string, reason: string) => `${label}: can't be read (${reason})`,
		usageNoReset: (names: string) => `${names}: no reset time, so interval retries apply.`,
		windowUsed: (label: string, percent: number, reset: string) =>
			`${label} ${percent}% used${reset === "" ? "" : `, ${reset}`}`,
		windowBlocked: (label: string, reset: string) => `${label}: limit reached${reset === "" ? "" : `, ${reset}`}`,
		windowReset: (at: number) => `resets ${formatTime(at, isToday(at) ? CLOCK : DAY)}`,
		reasonRefused: "refused",
		reasonRefusedWith: (status: number) => `refused, ${status}`,
		reasonTimedOut: "timed out",
		reasonNotSignedIn: "not signed in",
		reasonCustomAddress: "custom address",
		reasonPiRefused: (code: string) => `Pi refused the sign-in (${code})`,
		reasonNotJson: "answer isn't JSON",
		reasonTooLarge: "answer too large",
		reasonNoLimits: (fields: string) =>
			fields === "" ? "no known limits in the answer" : `no known limits in the answer (fields: ${fields})`,
		reasonCouldntOpen: "couldn't open the provider",
		note: (from: string, provider: string, now: string) =>
			`Work stopped at ${from} because ${provider} reached a limit; it is now ${now}. Continue where you stopped. Anything you read before the pause may be out of date: check it again before acting on it. Subagents that failed with a rate or usage limit kept their context: message them to go on, don't start new ones.`,
		noteConnection: (from: string, provider: string, now: string) =>
			`Work stopped at ${from} because the connection to ${provider} failed; it is now ${now}. Continue where you stopped. Anything you read before the pause may be out of date: check it again before acting on it. A tool call that was under way may or may not have run: check before repeating it. If subagents failed with the same problem, they kept their context: message them to go on, don't start new ones.`,
		noteServer: (from: string, provider: string, now: string) =>
			`Work stopped at ${from} because ${provider} had a server error; it is now ${now}. Continue where you stopped. Anything you read before the pause may be out of date: check it again before acting on it. A tool call that was under way may or may not have run: check before repeating it. If subagents failed with the same problem, they kept their context: message them to go on, don't start new ones.`,
	},
});
