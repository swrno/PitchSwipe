/**
 * Records the Flagsmith HTTP calls made inside one scope (server only), for the agent audit log
 * (src/features/agent-activity). FlagsmithAdmin.call and FlagsmithClient's calls report each request's method, endpoint
 * (keys redacted), HTTP status and time to the recorder of the scope they run in (AsyncLocalStorage, so two requests
 * running at once never see each other's calls).
 *
 * Outside a scope nothing is recorded: the call runs exactly as it did before. Inside one, recording never throws and
 * never changes a call or its result: a failed call still throws its own error, after it was noted with status 0
 * when no response came back.
 */
import { AsyncLocalStorage } from "node:async_hooks";

import { redactEndpoint } from "../redact";

// The redaction rules live in ../redact.ts (pure, also used for stored error text); re-exported for the recorder's callers.
export { isKeyLike, redactEndpoint, redactText } from "../redact";

/** One Flagsmith HTTP call: what was asked, what came back, and how long it took. */
export interface FlagsmithCall {
  method: string;
  /** Path (and query) with the environment key and any key-like segment replaced, e.g. /api/v1/environments/{e}/experiments/7/. */
  endpoint: string;
  /** HTTP status, or 0 when no response came back (network error or timeout). */
  status: number;
  /** Wall-clock time of the call, in whole milliseconds. */
  ms: number;
  /** When the call started (ISO). */
  at: string;
}

/**
 * What ran inside the recorder, with the Flagsmith calls it made. `error` is exactly what the function threw.
 * `dropped` counts the calls made after the scope was full (MAX_RECORDED_CALLS): they were made but are not listed.
 */
export type Recorded<T> = { calls: FlagsmithCall[]; dropped: number } & ({ ok: true; value: T } | { ok: false; error: unknown });

/** A scope lists at most this many calls (a ship makes about ten); later ones are only counted. */
export const MAX_RECORDED_CALLS = 50;

interface Scope {
  calls: FlagsmithCall[];
  dropped: number;
}

const scope = new AsyncLocalStorage<Scope>();

/**
 * Runs `fn` with a fresh recorder and returns its value (or the error it threw) with the Flagsmith calls it made.
 * It never throws itself: the caller decides what to do with `error`.
 */
export async function runWithFlagsmithRecorder<T>(fn: () => Promise<T> | T): Promise<Recorded<T>> {
  const rec: Scope = { calls: [], dropped: 0 };
  try {
    const value = await scope.run(rec, fn);
    return { ok: true, value, calls: [...rec.calls], dropped: rec.dropped };
  } catch (error) {
    return { ok: false, error, calls: [...rec.calls], dropped: rec.dropped };
  }
}

function note(rec: Scope, method: string, endpoint: unknown, secrets: readonly (string | undefined)[], status: number, startedAt: number, started: number): void {
  try {
    if (rec.calls.length >= MAX_RECORDED_CALLS) {
      rec.dropped += 1;
      return;
    }
    rec.calls.push({
      method: String(method).toUpperCase().slice(0, 10),
      endpoint: redactEndpoint(endpoint, secrets),
      status: Number.isInteger(status) ? status : 0,
      ms: Math.max(0, Math.round(performance.now() - started)),
      at: new Date(startedAt).toISOString(),
    });
  } catch {
    // Recording is best effort and must never reach the call.
  }
}

/**
 * Sends one Flagsmith request through `send` and, only inside a recorder scope, notes it. Outside a scope this is
 * `send()` and nothing else. The response (or the error) is passed back untouched.
 */
export async function timeFlagsmithCall<R>(method: string, endpoint: unknown, send: () => Promise<R>, secrets: readonly (string | undefined)[] = []): Promise<R> {
  let rec: Scope | undefined;
  try {
    rec = scope.getStore();
  } catch {
    rec = undefined;
  }
  if (!rec) return send();
  const startedAt = Date.now();
  const started = performance.now();
  let status = 0;
  try {
    const response = await send();
    const code = (response as { status?: unknown } | null | undefined)?.status;
    status = typeof code === "number" ? code : 0;
    return response;
  } finally {
    note(rec, method, endpoint, secrets, status, startedAt, started);
  }
}
