/**
 * The "Measured" section of the Agent activity page (pure, client-safe): times and counts read from the logs, and
 * their display text. Nothing here estimates, or compares a measured time with a guessed one: every value is a
 * recorded call count, a recorded approval-to-done time, or the gap between two real assistantEvents timestamps.
 * A measure without data is an empty list (or null) and the page shows nothing for it.
 */
import { plural } from "@/shared/lib/plural";

import { callCountOf, median } from "./rules";
import type { AgentActionRow, CardShipMeasure, DecidedToShipped, MeasuredView, PublishMeasure, PublishMedian, ShipEventRow, ShipEventType } from "./types";

/* Durations -------------------------------------------------------------------------------------------------------- */

/** Milliseconds from `from` to `to` (ISO times); null when either is not a time or `to` is before `from`. */
export function durationMs(from: string | null | undefined, to: string | null | undefined): number | null {
  const a = typeof from === "string" && from ? Date.parse(from) : Number.NaN;
  const b = typeof to === "string" && to ? Date.parse(to) : Number.NaN;
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return null;
  return b - a;
}

const isMs = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/** "4.3 s": milliseconds as seconds with one decimal. Null for a missing or negative time. */
export function formatSeconds(ms: number | null | undefined): string | null {
  return isMs(ms) ? `${(ms / 1_000).toFixed(1)} s` : null;
}

/** "45 s", "26 min", "3 h 5 min", "1 day", "2 days 4 h". Rounded to the unit shown. Null for a missing or negative time. */
export function formatDuration(ms: number | null | undefined): string | null {
  if (!isMs(ms)) return null;
  const s = Math.round(ms / 1_000);
  if (s < 60) return `${s} s`;
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
  const hours = Math.round(ms / 3_600_000);
  const days = Math.floor(hours / 24);
  return hours % 24 ? `${plural(days, "day")} ${hours % 24} h` : plural(days, "day");
}

/* Rows to measures -------------------------------------------------------------------------------------------------- */

type MeasureRow = Pick<AgentActionRow, "id" | "tool" | "status" | "result" | "flagsmithCalls" | "totalMs" | "approvedAt" | "createdAt" | "deckId"> &
  Partial<Pick<AgentActionRow, "flagsmithCallsDropped">>;

/** An approved step that finished with a successful result and a recorded approval-to-done time. */
const succeeded = (r: MeasureRow): boolean => r.status === "approved" && r.result?.ok === true && isMs(r.totalMs);

/**
 * Newest first by when the row was approved, else by when it was written. A sort key only: a measure's `at` is the
 * recorded approval time or null, never the row's write time shown as an approval.
 */
const sortTime = (r: MeasureRow): number => Date.parse(r.approvedAt ?? r.createdAt) || 0;
const newestFirst = (a: MeasureRow, b: MeasureRow): number => sortTime(b) - sortTime(a);

/** Every approved, successful publish_test with its recorded Flagsmith call count and approval-to-done time, newest first. */
export function publishMeasures(rows: readonly MeasureRow[]): PublishMeasure[] {
  return rows
    .filter((r) => r.tool === "publish_test" && succeeded(r))
    .sort(newestFirst)
    .map((r) => ({ id: r.id, at: r.approvedAt, calls: callCountOf(r), totalMs: r.totalMs as number }));
}

/** The median call count and median time over the publishes measured; null when there are fewer than 2. */
export function publishMedian(publishes: readonly Pick<PublishMeasure, "calls" | "totalMs">[]): PublishMedian | null {
  if (publishes.length < 2) return null;
  const calls = median(publishes.map((p) => p.calls));
  const totalMs = median(publishes.map((p) => p.totalMs));
  return calls === null || totalMs === null ? null : { calls, totalMs, over: publishes.length };
}

/** Ships approved on Ask PitchSwipe's card (propose_ship rows, later answers on the same card included) that succeeded, newest first. */
export function cardShipMeasures(rows: readonly MeasureRow[], names: ReadonlyMap<string, string>): CardShipMeasure[] {
  return rows
    .filter((r) => r.tool === "propose_ship" && succeeded(r))
    .sort(newestFirst)
    .map((r) => ({ id: r.id, deckId: r.deckId, label: r.deckId ? (names.get(r.deckId) ?? null) : null, at: r.approvedAt, totalMs: r.totalMs as number }));
}

/**
 * The publishes and card ships come from the newest `limit` action rows only (the decided-to-shipped list reads every
 * event): "From your newest 100 actions." when the page got that many rows, else null.
 */
export function actionsScopeNote(count: number, limit: number): string | null {
  return count >= limit ? `From your newest ${limit} actions.` : null;
}

/* Decided to shipped ------------------------------------------------------------------------------------------------- */

/** The assistantEvents types the decided-to-shipped measure reads (the store reads only these). */
export const SHIP_EVENT_TYPES: readonly ShipEventType[] = ["decided", "shipped", "undone"];
export const isShipEventType = (type: unknown): type is ShipEventType => SHIP_EVENT_TYPES.includes(type as ShipEventType);

const ORDER: Record<ShipEventType, number> = { decided: 0, shipped: 1, undone: 2 };

/**
 * For each of the founder's tests whose ship stands: the time from the test's first "decided" event before that ship
 * to the "shipped" event itself. Per test, in time order (a decided event before a ship at the same time):
 *  - the ship that stands is the last "shipped" event with no "undone" event after it; a test whose last ship was
 *    undone has no measure;
 *  - it pairs with the test's first "decided" event, when that is at or before the ship. A test that was shipped,
 *    undone and shipped again pairs the ship that stands with that same first decided event: the watcher never writes
 *    another "decided" event once a test has a ship record (watcher.ts checkDeck), and an undo keeps the record
 *    (marked undone), so the first decision is the only one the test has. The line then reads from that decision to
 *    the ship that stands;
 *  - a ship with no decided event before it (shipped before the watcher raised one) has no measure.
 * Only tests in `names` count (the founder's own and co-founded tests), and only events with a real time. Newest ship
 * first.
 */
export function decidedToShipped(events: readonly ShipEventRow[], names: ReadonlyMap<string, string>): DecidedToShipped[] {
  const byDeck = new Map<string, { type: ShipEventType; at: string; t: number }[]>();
  for (const e of events) {
    const t = typeof e.at === "string" ? Date.parse(e.at) : Number.NaN;
    if (!names.has(e.deckId) || !Number.isFinite(t) || !isShipEventType(e.type)) continue;
    const list = byDeck.get(e.deckId) ?? [];
    list.push({ type: e.type, at: new Date(t).toISOString(), t });
    byDeck.set(e.deckId, list);
  }
  const out: DecidedToShipped[] = [];
  for (const [deckId, list] of byDeck) {
    list.sort((a, b) => a.t - b.t || ORDER[a.type] - ORDER[b.type]);
    let firstDecided: (typeof list)[number] | null = null;
    let standing: (typeof list)[number] | null = null;
    for (const e of list) {
      if (e.type === "decided") firstDecided ??= e;
      else if (e.type === "shipped") standing = e;
      else standing = null; // undone: the ship before it no longer stands
    }
    if (!standing || !firstDecided || firstDecided.t > standing.t) continue;
    const ms = durationMs(firstDecided.at, standing.at);
    if (ms !== null) out.push({ deckId, label: names.get(deckId) as string, decidedAt: firstDecided.at, shippedAt: standing.at, ms });
  }
  return out.sort((a, b) => Date.parse(b.shippedAt) - Date.parse(a.shippedAt));
}

/** Everything the "Measured" section shows. `names` maps the founder's test ids to "Product · Test". */
export function measuredView(input: { actions: readonly MeasureRow[]; events: readonly ShipEventRow[]; names: ReadonlyMap<string, string> }): MeasuredView {
  const publishes = publishMeasures(input.actions);
  return {
    publishes,
    publishMedian: publishMedian(publishes),
    decidedToShipped: decidedToShipped(input.events, input.names),
    cardShips: cardShipMeasures(input.actions, input.names),
  };
}

/** True when the section has nothing to show, or no section came back (then the page hides it). */
export const nothingMeasured = (m: MeasuredView | null | undefined): boolean =>
  !m || (!m.publishes?.length && !m.decidedToShipped?.length && !m.cardShips?.length);

/** "Mess Menu Daily · Headline test", or the plain label when the product or test name is missing. */
export function testName(t: { label: string; product?: string | null; title?: string | null }): string {
  return t.product && t.title ? `${t.product} · ${t.title}` : t.label;
}

/* Display ------------------------------------------------------------------------------------------------------------ */

export const MEASURED_NOTE = "Measured from logs. No estimates.";

/** "12" or "12.5" (a median of an even number of counts). */
const countText = (n: number) => (Number.isInteger(n) ? n.toLocaleString("en-IN") : n.toFixed(1));

/** "publish_test: 14 Flagsmith calls in 3.2 s after one approval". */
export function publishLine(p: Pick<PublishMeasure, "calls" | "totalMs">): string {
  return `publish_test: ${plural(p.calls, "Flagsmith call")} in ${formatSeconds(p.totalMs)} after one approval`;
}

/** "Median over 3 publishes: 14 Flagsmith calls in 3.2 s". */
export function publishMedianLine(m: PublishMedian): string {
  return `Median over ${plural(m.over, "publish", "publishes")}: ${countText(m.calls)} ${m.calls === 1 ? "Flagsmith call" : "Flagsmith calls"} in ${formatSeconds(m.totalMs)}`;
}

/** "Mess Menu Daily · Headline test: decided to shipped in 26 min". */
export function decidedToShippedLine(d: Pick<DecidedToShipped, "label" | "ms">): string {
  return `${d.label}: decided to shipped in ${formatDuration(d.ms)}`;
}

/** "Mess Menu Daily · Headline test: approval to done in 3.1 s" (no name when the test is not one of the founder's any more). */
export function cardShipLine(c: Pick<CardShipMeasure, "label" | "totalMs">): string {
  const text = `approval to done in ${formatSeconds(c.totalMs)}`;
  return c.label ? `${c.label}: ${text}` : text[0].toUpperCase() + text.slice(1);
}
