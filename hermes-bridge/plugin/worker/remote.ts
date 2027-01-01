// The calls to the server's worker remote (`HermesBridgeWorker`, contract.ts), each in a Chord call scope of the
// session's worker, and the local deadline for the calls a model request waits for: a server that does not answer
// neither holds a request nor freezes later offer updates. One generic call serves every method.

import { awaitWithContext, type Context, type Static, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	type CallAnswer,
	type ChangeAnswer,
	HermesBridgeWorker,
	type OfferAnswer,
	type PromptAnswer,
	type RecallAnswer,
	type RecordAnswer,
	type SearchAnswer,
	type SearchAsk,
	type SkillReadAnswer,
	type WorkerOrigin,
} from "../contract.ts";
import type { Json, MemoryChange, SkillChange, Target } from "../interface.ts";

/**
 * How long a call a model request waits for may take. The core's own short wait is 500 ms and its answer (a loading
 * line, a loading offer) still has to arrive: this leaves it room, while a server that does not answer at all is
 * given up on.
 */
export const DEADLINE_MS = 750;

/**
 * The limit of the `offer` and `prompt` calls: the core's first attempt waits up to 8 s for a cold start, and a worker
 * must be ready (its offer answered) within the harness's 10 s.
 */
export const FIRST_DEADLINE_MS = 9_000;

/** `bounded`, with its limit chosen by the caller of `patient`. */
export type Bounded = <T>(context: Context, run: (context: Context) => Promise<T>) => Promise<T | undefined>;

/** `bounded` with `FIRST_DEADLINE_MS`; once a call ran out of time, with `DEADLINE_MS` until one gets an answer. */
export function patient(): Bounded {
	let unanswered = false;
	return async (context, run) => {
		const limit = unanswered ? DEADLINE_MS : FIRST_DEADLINE_MS;
		const started = performance.now();
		const answer = await bounded(context, run, limit);
		// A call that failed at once (a reload, say) says nothing about a server that hangs.
		unanswered = answer === undefined && (unanswered || performance.now() - started >= limit - 100);
		return answer;
	};
}

/** The remote's methods: their arguments and answers, as the frozen contract declares them. */
type Args = {
	prompt: { conversation: string; tools: string[] };
	recall: { conversation: string; message: string };
	record: { conversation: string; messages: { entry: string; text: string }[] };
	offer: { conversation: string };
	skillRead: { conversation: string; name: string; file?: string };
	skillChange: { conversation: string; toolCall: string; origin: WorkerOrigin; changes: SkillChange[] };
	memoryChange: {
		conversation: string;
		toolCall: string;
		origin: WorkerOrigin;
		target: Target;
		changes: MemoryChange[];
	};
	providerCall: { conversation: string; toolCall: string; origin: WorkerOrigin; name: string; args: Json };
	search: { conversation: string; ask: Static<typeof SearchAsk> };
};
type Answers = {
	prompt: Static<typeof PromptAnswer>;
	recall: Static<typeof RecallAnswer>;
	record: Static<typeof RecordAnswer>;
	offer: Static<typeof OfferAnswer>;
	skillRead: Static<typeof SkillReadAnswer>;
	skillChange: Static<typeof ChangeAnswer>;
	memoryChange: Static<typeof ChangeAnswer>;
	providerCall: Static<typeof CallAnswer>;
	search: Static<typeof SearchAnswer>;
};
/** One of the worker remote's methods. */
export type RemoteMethod = keyof Args;
/** The arguments of remote method `M`. */
export type RemoteArgs<M extends RemoteMethod> = Args[M];
/** The answer of remote method `M`. */
export type RemoteAnswer<M extends RemoteMethod> = Answers[M];
/** One remote call. `context` is a harness context (the worker's host is in it) or one derived from a harness context. */
export type RemoteCall = <M extends RemoteMethod>(method: M, args: Args[M], context: Context) => Promise<Answers[M]>;

/** Calls `method` of the worker remote in a Chord scope of the session's worker. */
export const callRemote: RemoteCall = (method, args, context) =>
	chord(async (ctx) => {
		const remote = await ctx.get(HermesBridgeWorker, {});
		const send = remote[method as keyof typeof remote] as (args: unknown, ctx: unknown) => Promise<never>;
		return await send(args, ctx);
	}, context);

/**
 * `run` with a deadline of `ms`: resolves `undefined` when it fails or passes the deadline, and rethrows only when
 * `context` itself was aborted (the worker ending).
 */
export async function bounded<T>(
	context: Context,
	run: (context: Context) => Promise<T>,
	ms: number = DEADLINE_MS,
): Promise<T | undefined> {
	const deadline = withAbortSignal(AbortSignal.timeout(ms), context);
	try {
		return await awaitWithContext(run(deadline), deadline);
	} catch (error) {
		if (context.abortSignal?.aborted === true) throw error;
		return undefined;
	}
}
