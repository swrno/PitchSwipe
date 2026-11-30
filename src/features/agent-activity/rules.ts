/**
 * Pure rules for the agent audit log (no React, no database): cleaning tool arguments before they are stored, the
 * totals and the median on the Agent activity page, the watcher run row, and display text. Nothing here estimates:
 * a value that was not recorded stays null and the page shows nothing for it.
 */
import { redactText } from "@/features/flagsmith/redact";
import { plural } from "@/shared/lib/plural";

import type { AgentActionResult, AgentActionRow, AgentActionStatus, AgentTotals, FlagsmithCallView, WatcherRunRow } from "./types";

/* Arguments ---------------------------------------------------------------------------------------- */

/** Stored arguments are at most this long as JSON; a larger set keeps only its key names. */
export const MAX_ARGS_CHARS = 2_000;
const MAX_STRING = 200;
const MAX_ITEMS = 20;
const MAX_KEYS = 30;
const MAX_DEPTH = 3;

/** Key names that look like a secret or a token (an `apiKey`, `token`, `password`, `authorization`, ...). */
export function isSecretKey(key: string): boolean {
  return /^key$/i.test(key) || /pass(word|code)?$|passwd|secret|token|api[-_]?key|apikey|auth|cookie|signature|credential|session|bearer|private[-_]?key/i.test(key);
}

/** Values that are a credential whatever their key: a bearer header, a JWT, a Flagsmith server key. */
function isSecretValue(value: string): boolean {
  return /^bearer\s/i.test(value) || /^eyJ[\w-]{8,}\.[\w-]{8,}\./.test(value) || /^ser\.\S{8,}$/i.test(value);
}

function clean(value: unknown, depth: number): unknown {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return isSecretValue(value) ? "[hidden]" : value.slice(0, MAX_STRING);
  if (typeof value !== "object") return undefined; // functions, symbols, bigints
  if (depth >= MAX_DEPTH) return "[nested]";
  if (Array.isArray(value)) return value.slice(0, MAX_ITEMS).map((v) => clean(v, depth + 1) ?? null);
  const out: Record<string, unknown> = {};
  for (const [rawKey, v] of Object.entries(value as Record<string, unknown>).slice(0, MAX_KEYS)) {
    if (isSecretKey(rawKey) || rawKey.startsWith("$")) continue;
    const cleaned = clean(v, depth + 1);
    if (cleaned === undefined) continue;
    out[rawKey.replace(/\./g, "_").slice(0, 40)] = cleaned;
  }
  return out;
}

/**
 * The tool arguments as they are stored: keys that look like secrets dropped, credential-looking values hidden, strings,
 * lists and nesting capped, and the whole at most MAX_ARGS_CHARS of JSON (else only the key names are kept).
 */
export function sanitiseArgs(args: unknown): Record<string, unknown> {
  try {
    if (!args || typeof args !== "object" || Array.isArray(args)) return {};
    const out = clean(args, 0) as Record<string, unknown>;
    if (JSON.stringify(out).length <= MAX_ARGS_CHARS) return out;
    return { truncated: true, keys: Object.keys(out).slice(0, MAX_ITEMS) };
  } catch {
    return {};
  }
}

/* Totals ------------------------------------------------------------------------------------------ */

/** The median of the finite numbers given, or null when there are none. */
export function median(values: readonly (number | null | undefined)[]): number | null {
  const xs = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

/** Sum of the recorded calls' ms. */
export function flagsmithMsOf(calls: readonly Pick<FlagsmithCallView, "ms">[]): number {
  return calls.reduce((sum, c) => sum + (Number.isFinite(c.ms) && c.ms > 0 ? c.ms : 0), 0);
}

const count = (rows: readonly Pick<AgentActionRow, "status">[], status: AgentActionStatus) => rows.filter((r) => r.status === status).length;

type TotalsRow = Pick<AgentActionRow, "status" | "flagsmithCalls" | "totalMs"> & Partial<Pick<AgentActionRow, "flagsmithCallsDropped" | "followsId">>;

/** Flagsmith calls one row's step made: the listed ones plus the ones only counted after the list was full. */
export function callCountOf(row: Pick<TotalsRow, "flagsmithCalls" | "flagsmithCallsDropped">): number {
  const listed = Array.isArray(row.flagsmithCalls) ? row.flagsmithCalls.length : 0;
  const dropped = typeof row.flagsmithCallsDropped === "number" && Number.isFinite(row.flagsmithCallsDropped) && row.flagsmithCallsDropped > 0 ? row.flagsmithCallsDropped : 0;
  return listed + dropped;
}

/**
 * The Agent activity totals, over exactly the rows given. A later answer to the same card (followsId) counts as an
 * approval, with its own calls and time, but not as another proposal.
 */
export function agentTotals(rows: readonly TotalsRow[]): AgentTotals {
  const times = rows.map((r) => r.totalMs).filter((ms): ms is number => typeof ms === "number" && Number.isFinite(ms) && ms >= 0);
  return {
    proposed: rows.filter((r) => !r.followsId).length,
    approved: count(rows, "approved"),
    rejected: count(rows, "rejected"),
    open: count(rows, "proposed"),
    flagsmithCalls: rows.reduce((sum, r) => sum + callCountOf(r), 0),
    medianTotalMs: median(times),
    timed: times.length,
  };
}

/* Results ------------------------------------------------------------------------------------------ */

/** What a step that threw is recorded as. The error itself can carry Flagsmith paths, so it is never stored. */
export const SERVER_ERROR_TEXT = "Failed with a server error.";
const MAX_RESULT_TEXT = 300;
const clip = (text: string) => text.slice(0, MAX_RESULT_TEXT);

/**
 * Error text as it is stored: the environment key and any key-like word replaced (flagsmith/redact.ts), so a
 * FlagsmithApiError message ("Flagsmith GET /api/v1/environments/<key>/... failed with HTTP 500") never keeps its key.
 */
export const storedError = (error: unknown): string => clip(redactText(error));

/** A route outcome ({ ok, value } or { ok: false, error }) as a stored result. */
export function resultOfOutcome<T>(outcome: { ok: true; value: T } | { ok: false; error: string }, summary: (value: T) => string | undefined): AgentActionResult {
  if (!outcome.ok) return { ok: false, error: storedError(outcome.error) };
  const text = summary(outcome.value);
  return text ? { ok: true, summary: clip(text) } : { ok: true };
}

/** A chat action's tool output as a stored result. An invite link (copyText) is never part of it. */
export function resultOfChatAction(out: { ok: true; done: { title: string; text: string } } | { ok: false; error: string }): AgentActionResult {
  if (!out.ok) return { ok: false, error: storedError(out.error) };
  return { ok: true, summary: clip([out.done.title, out.done.text].filter(Boolean).join(". ")) };
}

/* Answers in a chat request ----------------------------------------------------------------------------- */

/**
 * Action calls the founder turned down, read from the request's last assistant message (the parts the browser sends
 * back as "approval-responded" with approved false). Only tools in `toolNames` count.
 */
export function rejectedCalls(messages: readonly { role: string; parts: readonly unknown[] }[], toolNames: readonly string[]): { callId: string; tool: string }[] {
  const last = messages[messages.length - 1];
  if (!last || last.role !== "assistant") return [];
  const out: { callId: string; tool: string }[] = [];
  for (const raw of last.parts) {
    const p = raw as { type?: unknown; state?: unknown; toolCallId?: unknown; approval?: { approved?: unknown } };
    const type = typeof p.type === "string" ? p.type : "";
    if (!type.startsWith("tool-")) continue;
    const tool = type.slice(5);
    if (!toolNames.includes(tool) || p.state !== "approval-responded" || p.approval?.approved !== false) continue;
    if (typeof p.toolCallId === "string" && p.toolCallId) out.push({ callId: p.toolCallId.slice(0, 100), tool });
  }
  return out;
}

/* Watcher runs ----------------------------------------------------------------------------------------------- */

/**
 * The row one watcher run writes. `outcomes` is what runWatcher returned (null when it threw); `checked` and `decided`
 * are the "checked" and "decided" events the run actually wrote.
 */
export function watcherRunRow(input: {
  startedAt: Date;
  finishedAt: Date;
  outcomes: readonly { action: string }[] | null;
  checked: number;
  decided: number;
}): WatcherRunRow {
  const failed = input.outcomes === null;
  const deckErrors = input.outcomes ? input.outcomes.filter((o) => o.action === "error").length : 0;
  return {
    startedAt: input.startedAt.toISOString(),
    finishedAt: input.finishedAt.toISOString(),
    ms: Math.max(0, input.finishedAt.getTime() - input.startedAt.getTime()),
    ...(input.outcomes ? { decks: input.outcomes.length } : {}),
    checked: input.checked,
    decided: input.decided,
    errors: deckErrors + (failed ? 1 : 0),
    failed,
  };
}

/**
 * The watcher-runs sentence. Runs are logged only since the run log started, so when it started inside the 24-hour
 * window the count covers only the time since then, and the sentence says so instead of claiming a full day.
 */
export function watcherRunsLine(runs24h: number, logStartedAt: string | null, nowIso: string, when: (iso: string | null) => string | null): string {
  const started = logStartedAt ? Date.parse(logStartedAt) : NaN;
  if (!Number.isFinite(started)) return "No watcher run is logged yet.";
  const dayAgo = Date.parse(nowIso) - 24 * 60 * 60 * 1000;
  if (started > dayAgo) {
    const at = when(logStartedAt);
    return `${plural(runs24h, "run")} logged since the run log started${at ? ` (${at})` : ""}.`;
  }
  return `It ran ${plural(runs24h, "time")} in the last 24 hours.`;
}

/* Display ------------------------------------------------------------------------------------------------------ */

const TOOL_LABELS: Record<string, string> = {
  create_product: "Create product",
  update_product: "Update product",
  create_test_draft: "Draft a test",
  publish_test: "Publish test",
  archive_test: "Archive test",
  invite_cofounder: "Invite co-founder",
  remove_cofounder: "Remove co-founder",
  set_website: "Set website",
  remove_website: "Remove website",
  propose_ship: "Ship proposal",
  propose_undo: "Undo proposal",
};

/** "Ship proposal" for propose_ship; an unknown tool reads as its name with spaces. */
export function toolLabel(tool: string): string {
  if (TOOL_LABELS[tool]) return TOOL_LABELS[tool];
  const words = tool.replace(/_/g, " ").trim();
  return words ? words[0].toUpperCase() + words.slice(1) : "Action";
}

export const STATUS_LABELS: Record<AgentActionStatus, string> = { proposed: "Proposed", approved: "Approved", rejected: "Rejected" };

/** "840 ms", "2.4 s", "3 min 5 s". Null for a missing time. */
export function formatMs(ms: number | null | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1_000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1_000).toFixed(1)} s`;
  const s = Math.round(ms / 1_000);
  return `${Math.floor(s / 60)} min ${s % 60} s`;
}

/**
 * The meta line of one row on the page: when it was proposed, when it was answered, and for an approved step that
 * finished (it has a result) its Flagsmith call count and times. A step without a result (still running, or its
 * result was never saved) shows no count and no time: nothing that was not measured. `when` formats a time.
 */
export function actionMeta(
  row: Pick<AgentActionRow, "status" | "createdAt" | "approvedAt" | "rejectedAt" | "result" | "flagsmithCalls" | "flagsmithMs" | "totalMs"> &
    Partial<Pick<AgentActionRow, "flagsmithCallsDropped" | "followsId">>,
  when: (iso: string | null) => string | null,
): string[] {
  const answeredAt = row.status === "approved" ? row.approvedAt : row.status === "rejected" ? row.rejectedAt : null;
  const answered = answeredAt ? when(answeredAt) : null;
  const finished = row.status === "approved" && !!row.result;
  const calls = callCountOf(row);
  const total = finished ? formatMs(row.totalMs) : null;
  const fsTime = finished && calls > 0 ? formatMs(row.flagsmithMs) : null;
  return [
    when(row.createdAt),
    answered ? `${STATUS_LABELS[row.status]} ${answered}` : null,
    row.followsId ? "A later answer on the same card" : null,
    finished ? plural(calls, "Flagsmith call") : null,
    total ? `Approval to done ${total}` : null,
    fsTime ? `Flagsmith ${fsTime}` : null,
  ].filter((part): part is string => !!part);
}

/** The stored arguments as short "name: value" lines for the page. */
export function argLines(args: Record<string, unknown>, max = 4): string[] {
  return Object.entries(args)
    .filter(([, v]) => v !== null && v !== undefined && v !== "")
    .slice(0, max)
    .map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`.slice(0, 120));
}
