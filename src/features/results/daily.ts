/**
 * "Swipes by day": per-day counts for one test, bucketed in the viewer's time zone. Pure, no I/O.
 *
 * Counts exactly the swipes the page totals count (valid AND counted, see `toSwipeRows`), so with no cap hit the
 * days add up to the totals. Every number and the summary line are filled by code.
 */
import type { ResponseInput } from "./aggregate";

export const DEFAULT_TIME_ZONE = "Asia/Kolkata";
/** At most this many days are drawn (the last 60, ending today). */
export const MAX_DAYS = 60;

export interface DayPoint {
  /** Calendar day in the chart's time zone, "2026-11-21". */
  date: string;
  /** "21 Nov". */
  label: string;
  swipes: number;
  saidYes: number;
  /** Swipes that day from people who joined the waitlist (same rule as the page's joined total). */
  joined: number;
}

export interface SwipesByDay {
  timeZone: string;
  days: DayPoint[];
  /** Sums over the drawn days. Equal to the page totals unless `capped`. */
  totals: { swipes: number; saidYes: number; joined: number };
  /** Older days than the last 60 exist and are not drawn. */
  capped: boolean;
  /** At least one drawn day has someone who joined; the joined line is only drawn then. */
  hasJoined: boolean;
  busiest: { label: string; swipes: number } | null;
  /** "Busiest day: 24 Nov, 38 swipes". Empty when there are no swipes. */
  summary: string;
}

/** One counted swipe with its time. */
export interface DailyRow {
  at: Date;
  saidYes: boolean;
  joined: boolean;
}

/** A valid IANA zone, else the default. Intl is the validator. */
export function resolveTimeZone(tz: unknown): string {
  if (typeof tz !== "string" || tz.length === 0 || tz.length > 64) return DEFAULT_TIME_ZONE;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

/** "2026-11-21" for the instant, as seen on a wall calendar in `timeZone`. */
export function dayKey(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  // Some engines print 24-hour midnight oddly, but never for date parts.
  return `${get("year").padStart(4, "0")}-${get("month")}-${get("day")}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function dayLabel(key: string): string {
  const [, m, d] = key.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

const toUtc = (key: string) => {
  const [y, m, d] = key.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const DAY_MS = 86_400_000;

/** Counted swipes (valid and counted, same filter as `toSwipeRows`) that carry a time. */
export function dailyRows(inputs: readonly (ResponseInput & { at?: Date })[]): DailyRow[] {
  return inputs
    .filter((r) => r.valid && r.counted && r.at instanceof Date && !Number.isNaN(r.at.getTime()))
    .map((r) => ({ at: r.at as Date, saidYes: r.answer === "positive", joined: r.joined }));
}

export function buildSwipesByDay(rows: readonly DailyRow[], now: Date, timeZone: string | null | undefined): SwipesByDay {
  const tz = resolveTimeZone(timeZone);
  const empty: SwipesByDay = { timeZone: tz, days: [], totals: { swipes: 0, saidYes: 0, joined: 0 }, capped: false, hasJoined: false, busiest: null, summary: "" };
  if (rows.length === 0) return empty;

  const byDay = new Map<string, { swipes: number; saidYes: number; joined: number }>();
  for (const r of rows) {
    const k = dayKey(r.at, tz);
    const t = byDay.get(k) ?? { swipes: 0, saidYes: 0, joined: 0 };
    t.swipes += 1;
    if (r.saidYes) t.saidYes += 1;
    if (r.joined) t.joined += 1;
    byDay.set(k, t);
  }

  const keys = [...byDay.keys()].sort();
  const today = dayKey(now, tz);
  // A swipe dated after "today" (clock skew) still counts: the axis runs to whichever is later.
  const last = toUtc(keys[keys.length - 1]) > toUtc(today) ? keys[keys.length - 1] : today;
  const first = toUtc(keys[0]);
  const lastMs = toUtc(last);
  const span = Math.round((lastMs - first) / DAY_MS) + 1;
  const capped = span > MAX_DAYS;
  const startMs = capped ? lastMs - (MAX_DAYS - 1) * DAY_MS : first;

  const days: DayPoint[] = [];
  for (let ms = startMs; ms <= lastMs; ms += DAY_MS) {
    const date = fromUtc(ms);
    const t = byDay.get(date);
    days.push({ date, label: dayLabel(date), swipes: t?.swipes ?? 0, saidYes: t?.saidYes ?? 0, joined: t?.joined ?? 0 });
  }

  const totals = days.reduce((a, d) => ({ swipes: a.swipes + d.swipes, saidYes: a.saidYes + d.saidYes, joined: a.joined + d.joined }), { swipes: 0, saidYes: 0, joined: 0 });
  // Busiest = most swipes; a tie goes to the most recent day.
  let top: DayPoint | null = null;
  for (const d of days) if (d.swipes > 0 && (!top || d.swipes >= top.swipes)) top = d;
  const busiest = top ? { label: top.label, swipes: top.swipes } : null;
  return {
    timeZone: tz,
    days,
    totals,
    capped,
    hasJoined: totals.joined > 0,
    busiest,
    summary: busiest ? `Busiest day: ${busiest.label}, ${busiest.swipes} ${busiest.swipes === 1 ? "swipe" : "swipes"}` : "",
  };
}

/**
 * Which points get a value label. Always the peak (latest one on a tie); then the last day and every Nth point,
 * but only where it keeps at least `ceil(n / maxLabels)` points from a label already placed, so labels never overlap.
 * When there is room for every point (n <= maxLabels), every point is labelled.
 */
export function labelIndexes(values: readonly number[], maxLabels: number): Set<number> {
  const n = values.length;
  const out = new Set<number>();
  if (n === 0) return out;
  const cap = Math.max(1, Math.floor(maxLabels));
  const gap = Math.ceil(n / cap);
  let peak = 0;
  values.forEach((v, i) => {
    if (v >= values[peak]) peak = i;
  });
  const far = (i: number) => [...out].every((j) => Math.abs(i - j) >= gap);
  if (values[peak] > 0) out.add(peak);
  if (!out.has(n - 1) && far(n - 1)) out.add(n - 1);
  for (let i = 0; i < n; i += gap) if (!out.has(i) && far(i)) out.add(i);
  return out;
}

/** About `maxTicks` evenly spaced day indexes for the x axis, always including the first and last day. */
export function axisIndexes(n: number, maxTicks: number): number[] {
  if (n <= 0) return [];
  const k = Math.max(2, Math.min(n, Math.floor(maxTicks)));
  if (n === 1) return [0];
  return [...new Set(Array.from({ length: k }, (_, i) => Math.round((i * (n - 1)) / (k - 1))))];
}

/** A round y-axis top and its gridline values (0 up to `max`, whole numbers, at most 4 steps). */
export function yScale(dataMax: number): { max: number; ticks: number[] } {
  const m = Math.max(1, Math.ceil(dataMax));
  let step = 1;
  for (let p = 1; ; p *= 10) {
    const found = [1, 2, 5].map((k) => k * p).find((st) => Math.ceil(m / st) <= 4);
    if (found) {
      step = found;
      break;
    }
  }
  const max = Math.ceil(m / step) * step;
  return { max, ticks: Array.from({ length: max / step + 1 }, (_, i) => i * step) };
}
