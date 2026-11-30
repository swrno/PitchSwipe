/**
 * Writing the agent audit log (server only). Logging is best effort and never in the way:
 *  - a failed write is logged to the console and the action, route or watcher carries on exactly as it would have,
 *  - without a store (no MongoDB, or a test that passes none) every helper here just runs the step.
 *
 * What is recorded, and when:
 *  - chat actions (needsApproval): "proposed" when the approval request is built (keyed by the tool call id),
 *    "rejected" when a later request carries that approval answered false, "approved" when the approved tool runs;
 *    the step then runs inside the Flagsmith recorder and its calls, time and result are saved. An approval the
 *    server refuses when it checks it again (read-only mode, or a preview that now fails) is "approved" with that
 *    refusal as its result, since the AI SDK only checks again an answer the user approved.
 *  - ship and undo proposal cards: "proposed" when a real proposal is returned; the card sends the row's id with its
 *    click and the route marks it "approved" (this user, this deck, this tool, for a ship this winner, still
 *    "proposed") before the unchanged ship or undo call, which runs inside the recorder. A later click on the same
 *    card (Approve after "Not now", or a retry after a failed try) gets a row of its own that points back to the
 *    first one. Without a valid id the route runs exactly as before.
 *  - watcher runs: one row per cron run, written after runWatcher.
 * Nothing here ships, completes, undoes or writes a flag: the steps are passed in by the caller.
 */
import { runWithFlagsmithRecorder, type FlagsmithCall } from "@/features/flagsmith/server/recorder";
import type { AssistantStore } from "@/features/assistant/server/store";
import type { WatcherDeps } from "@/features/assistant/server/watcher";

import { flagsmithMsOf, rejectedCalls, resultOfOutcome, sanitiseArgs, SERVER_ERROR_TEXT, storedError, watcherRunRow } from "../rules";
import type { AgentActionResult, WatcherRunRow } from "../types";
import type { AgentActivityStore } from "./store";

/** A store, or null/undefined for "do not log". */
export type AuditStore = AgentActivityStore | null | undefined;

/** The shape the ship and undo routes return (assistant/ship.ts Outcome). */
export type RouteOutcome<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

type Clock = () => Date;
const systemClock: Clock = () => new Date();

async function safely<T>(what: string, fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    console.error(`agent-activity: could not ${what}`, error instanceof Error ? error.message : error);
    return fallback;
  }
}

/** A tool call id as stored (the AI SDK's ids are short; anything longer is cut). */
const callIdOf = (value: string | null | undefined): string | null => (typeof value === "string" && value ? value.slice(0, 100) : null);

/** What a finished step saves about its Flagsmith calls: the list, the ones only counted, and their time when complete. */
function callFields(calls: FlagsmithCall[], dropped: number) {
  return { flagsmithCalls: calls, flagsmithCallsDropped: dropped, flagsmithMs: dropped > 0 ? null : flagsmithMsOf(calls) };
}

/** Ids the card may send back: a Mongo ObjectId, or the memory store's ids. */
export function agentActionIdFrom(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : null;
}

/* Proposals and answers ------------------------------------------------------------------------------------------ */

/** Records a proposal. Returns the row id, or null when nothing was written. Never throws. */
export async function logProposal(
  store: AuditStore,
  input: { userId: string | undefined; tool: string; callId?: string | null; deckId?: string | null; args: unknown; reuse?: boolean },
  now: Clock = systemClock,
): Promise<string | null> {
  if (!store || !input.userId) return null;
  const { userId } = input;
  return safely(
    "record a proposal",
    () =>
      store.propose({
        userId,
        tool: input.tool,
        callId: callIdOf(input.callId),
        deckId: input.deckId ?? null,
        args: sanitiseArgs(input.args),
        reuse: input.reuse === true,
        at: now(),
      }),
    null,
  );
}

/**
 * An approval the server refused when the AI SDK checked it again on the answering request (read-only mode, or a
 * preview that now fails). The SDK checks again only answers the user approved, so an open row for this call means
 * they said yes: it becomes "approved" with the refusal as its result. Without such a row (the first request, where
 * nothing was proposed yet) nothing is written. Never throws.
 */
export async function logRefusal(
  store: AuditStore,
  input: { userId: string | undefined; tool: string; callId?: string | null; reason: unknown },
  now: Clock = systemClock,
): Promise<boolean> {
  const callId = callIdOf(input.callId);
  if (!store || !input.userId || !callId) return false;
  const { userId } = input;
  return safely("record a refused approval", () => store.markRefused({ userId, tool: input.tool, callId, error: storedError(input.reason), at: now() }), false);
}

/** Marks the action calls this request turned down (approval answered false) as rejected. Returns how many. Never throws. */
export async function logRejections(
  store: AuditStore,
  userId: string | undefined,
  messages: readonly { role: string; parts: readonly unknown[] }[],
  toolNames: readonly string[],
  now: Clock = systemClock,
): Promise<number> {
  if (!store || !userId) return 0;
  let n = 0;
  for (const call of rejectedCalls(messages, toolNames)) {
    if (await safely("record a rejection", () => store.reject(userId, call, now()), false)) n++;
  }
  return n;
}

/** The card tools a "Not now" may turn down through POST /api/agent-actions/[id]/reject. */
export const CARD_TOOLS = ["propose_ship", "propose_undo"] as const;

/**
 * "Not now" on a ship or undo proposal card: this user's open card proposal becomes "rejected". Anyone else's row, a
 * chat action's row or an answered one is not found. Store errors are thrown to the route (it answers 500).
 */
export async function rejectCardProposal(store: AgentActivityStore, userId: string, rawId: unknown, now: Clock = systemClock): Promise<RouteOutcome<{ rejected: true }>> {
  const id = agentActionIdFrom(rawId);
  if (!id) return { ok: false, status: 400, error: "Unknown proposal." };
  const done = await store.reject(userId, { id, tools: CARD_TOOLS }, now());
  return done ? { ok: true, value: { rejected: true } } : { ok: false, status: 404, error: "No open proposal with that id." };
}

/* Approved chat actions ---------------------------------------------------------------------------------------------- */

/** Runs a function inside the Flagsmith recorder; the calls are kept by the step, the value or error passes through. */
export type RecordFn = <R>(fn: () => Promise<R>) => Promise<R>;

/**
 * An approved chat action. Marks its row "approved" at once, runs `body`, which wraps the action itself in `record`
 * (only what `record` runs is recorded), then saves the calls, the Flagsmith time, the total time and `result(out)`.
 * Returns exactly what `body` returned, and rethrows exactly what it threw.
 */
export async function runApprovedAction<T>(
  store: AuditStore,
  key: { userId: string | undefined; tool: string; callId?: string | null; args: unknown },
  body: (record: RecordFn) => Promise<T>,
  opts: { result: (out: T) => AgentActionResult; now?: Clock },
): Promise<T> {
  if (!store || !key.userId) return body((fn) => fn());
  const now = opts.now ?? systemClock;
  const { userId } = key;
  const approvedAt = now();
  const id = await safely("record an approval", () => store.approveCall({ userId, tool: key.tool, callId: callIdOf(key.callId), args: sanitiseArgs(key.args), at: approvedAt }), null);
  const calls: FlagsmithCall[] = [];
  let dropped = 0;
  const record: RecordFn = async (fn) => {
    const rec = await runWithFlagsmithRecorder(fn);
    calls.push(...rec.calls);
    dropped += rec.dropped;
    if (!rec.ok) throw rec.error;
    return rec.value;
  };
  const save = (result: AgentActionResult) =>
    id
      ? safely("save an action's result", () => store.finish(id, { result, ...callFields(calls, dropped), totalMs: Math.max(0, now().getTime() - approvedAt.getTime()) }), undefined)
      : Promise.resolve(undefined);
  let out: T;
  try {
    out = await body(record);
  } catch (error) {
    await save({ ok: false, error: SERVER_ERROR_TEXT });
    throw error;
  }
  let result: AgentActionResult;
  try {
    result = opts.result(out);
  } catch {
    result = { ok: false, error: SERVER_ERROR_TEXT };
  }
  await save(result);
  return out;
}

/* Ship and undo cards ---------------------------------------------------------------------------------------------------- */

/** A winner key as the ship proposal stored it ("B"); anything else cannot name a proposal. */
const winnerKeyOf = (value: unknown): string | null => (typeof value === "string" && /^[A-Za-z0-9_-]{1,20}$/.test(value) ? value : null);

/**
 * A ship or undo route call from a proposal card. When `agentActionId` is a row of this user, for this deck and tool
 * (and for a ship, the winner the click names is the proposal's own), still "proposed", it is marked "approved"
 * before `call` runs inside the Flagsmith recorder, and the calls, time and result are saved afterwards. A later click
 * on the same card (its row turned down, or approved without a successful result) gets a new "approved" row that
 * points back to it, so every ship or undo clicked on a card is in the log. Otherwise (no id, someone else's, another
 * deck or winner, already shipped, no store, or the log is down) this is `call()` and nothing else. The route's
 * result, or error, passes through untouched.
 */
export async function withCardApproval<T>(
  store: AuditStore,
  input: { agentActionId: unknown; userId: string; deckId: string; tool: "propose_ship" | "propose_undo"; winnerKey?: unknown },
  call: () => Promise<RouteOutcome<T>>,
  summary: (value: T) => string | undefined,
  now: Clock = systemClock,
): Promise<RouteOutcome<T>> {
  const id = agentActionIdFrom(input.agentActionId);
  if (!store || !id) return call();
  // A ship click must name the proposal's own winner, else the row would describe a ship that was not approved.
  const winnerKey = input.tool === "propose_ship" ? winnerKeyOf(input.winnerKey) : undefined;
  if (winnerKey === null) return call();
  const approvedAt = now();
  const click = { id, userId: input.userId, deckId: input.deckId, tool: input.tool, ...(winnerKey ? { winnerKey } : {}), at: approvedAt };
  const claimed = (await safely("record an approval", () => store.claim(click), null)) ?? (await safely("record a later answer", () => store.followUp(click), null));
  if (!claimed) return call();
  const rec = await runWithFlagsmithRecorder(call);
  let result: AgentActionResult;
  try {
    result = rec.ok ? resultOfOutcome(rec.value, summary) : { ok: false, error: SERVER_ERROR_TEXT };
  } catch {
    result = { ok: false, error: SERVER_ERROR_TEXT };
  }
  await safely(
    "save an action's result",
    () => store.finish(claimed, { result, ...callFields(rec.calls, rec.dropped), totalMs: Math.max(0, now().getTime() - approvedAt.getTime()) }),
    undefined,
  );
  if (!rec.ok) throw rec.error;
  return rec.value;
}

/* Watcher runs -------------------------------------------------------------------------------------------------------------- */

/** The assistant store with its writes counted: "checked" and "decided" events that were actually written. */
export function countingStore(base: AssistantStore, counts: { checked: number; decided: number }): AssistantStore {
  return {
    getAlert: (deckId) => base.getAlert(deckId),
    saveAlert: (alert) => base.saveAlert(alert),
    listAlerts: (ownerId) => base.listAlerts(ownerId),
    getShip: (deckId) => base.getShip(deckId),
    saveShip: (ship) => base.saveShip(ship),
    lastCheck: (deckId) => base.lastCheck(deckId),
    async addEvent(event) {
      await base.addEvent(event);
      if (event.type === "checked") counts.checked += 1;
      else if (event.type === "decided") counts.decided += 1;
    },
  };
}

/**
 * Runs the watcher and writes one watcherRuns row for the run (also for a run that threw, then rethrows). The watcher
 * gets the same deps with its store's event writes counted. A failed log write never fails the run.
 */
export async function runAndLogWatcher<O extends { action: string }>(
  deps: WatcherDeps,
  run: (deps: WatcherDeps) => Promise<O[]>,
  opts: { save: (row: WatcherRunRow) => Promise<void>; now?: Clock },
): Promise<O[]> {
  const now = opts.now ?? systemClock;
  const startedAt = now();
  const counts = { checked: 0, decided: 0 };
  const write = (outcomes: O[] | null) =>
    safely("record a watcher run", async () => opts.save(watcherRunRow({ startedAt, finishedAt: now(), outcomes, ...counts })), undefined);
  let outcomes: O[];
  try {
    outcomes = await run({ ...deps, store: countingStore(deps.store, counts) });
  } catch (error) {
    await write(null);
    throw error;
  }
  await write(outcomes);
  return outcomes;
}
