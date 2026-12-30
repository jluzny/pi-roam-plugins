// What an alert says. It is encrypted on its way, but a lock screen shows it to anyone near.

import { formatTime, Question } from "@earendil-works/pi-roam/v1";
import type { Choices, Message, SessionEvent } from "./contract.ts";
import type { Payload } from "./service-worker.ts";

/** The alert for `event` of session `session` named `name`, as a person with `choices` gets it. */
export function alertFor(event: SessionEvent, session: string, name: string, choices: Choices): Payload {
	const what = whatHappened(event);
	const hidden = choices.hideDetails;
	const head = hidden || event.text === undefined ? what : `${what}: ${event.text}`;
	const pause = event.pausedUntil === undefined ? undefined : pausedUntil(event.pausedUntil);
	return {
		title: hidden || name === "" ? "Pi" : name,
		body: pause === undefined ? head : `${head}. ${pause}`,
		path: `/at/w/${encodeURIComponent(session)}`,
		tag: session,
		...(event.pausedUntil === undefined ? {} : { pausedUntil: event.pausedUntil }),
	};
}

const CLOCK: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
const DAY: Intl.DateTimeFormatOptions = {
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
};

function pausedUntil(at: number): string {
	const then = new Date(at);
	const now = new Date();
	const today =
		then.getFullYear() === now.getFullYear() &&
		then.getMonth() === now.getMonth() &&
		then.getDate() === now.getDate();
	return `Paused until ${formatTime(at, today ? CLOCK : DAY)}`;
}

/** An agent's own message; `id` keeps it beside the session's other alerts. */
export function messageFor(
	{ title, text }: Message,
	id: string,
	session: string,
	name: string,
	choices: Choices,
): Payload {
	const hidden = choices.hideDetails;
	return {
		title: hidden ? "Pi" : (title ?? (name === "" ? "Pi" : name)),
		body: hidden ? "A message from an agent" : text,
		path: `/at/w/${encodeURIComponent(session)}`,
		tag: `${session}/${id}`,
	};
}

export const TEST_ALERT = { title: "Pi", body: "Alerts work on this device.", tag: "test" } as const;

function whatHappened({ kind, reason, request }: SessionEvent): string {
	switch (kind) {
		case "finished":
			return "Finished";
		case "failed":
			return FAILURES[reason ?? ""] ?? "Failed";
		case "needsYou":
			if (request?.type === Question.name) return "Has a question";
			return request?.type.endsWith(".sign-in") === true ? "Needs you to sign in" : "Needs you";
	}
}

// Only the code is told, never the failure's own text: that may quote anything.
const FAILURES: Readonly<Record<string, string>> = {
	model_error: "Failed: the model didn't answer",
	resume_stopped: "Stopped: couldn't resume; needs you",
	no_model: "Failed: no model available",
	turn_limit: "Stopped at its turn limit",
	interrupted: "Failed: interrupted too often",
	restart_limit: "Failed: interrupted too often",
};
