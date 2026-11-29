/**
 * Presentation pass over the price curve (demand-curve `shapeDemandCurve`). Pure.
 * - Wording: until a price is decided it is "ahead", never "earns the most".
 * - Points: the 90% range is the Beta(1 + joined, 1 + swipers - joined) posterior (demand-curve), so the point drawn
 *   against it is that posterior's mean, (joined + 1) / (swipers + 2), not the raw rate. The mean always sits inside its
 *   own range, the range stays a true 90% range, and the raw count stays visible as "X of N joined".
  * Every number comes from the curve; nothing is invented here.
 */
import { formatNumber, formatRs, type DemandCurveData, type DemandRow } from "@/features/demand-curve";

import { VERDICT_LABELS, aheadText, chanceText } from "./labels";

/** Shown instead of a rate, range or revenue until a version has swipers. */
export const NO_DATA = "—";

const pct = (x: number): number => Math.round(x * 100);

/** Posterior mean of the join rate under the same uniform prior as the 90% range. */
export const posteriorRate = (joined: number, swipers: number): number => (joined + 1) / (swipers + 2);

function fixRow(row: DemandRow): DemandRow {
  if (row.swipers === 0) return { ...row, joinedText: NO_DATA, revenueText: NO_DATA };
  const rate = posteriorRate(row.joined, row.swipers);
  const joinedPct = pct(rate);
  const revenue = Math.round(row.price * rate * 100);
  return {
    ...row,
    joinedPct,
    joinedText: `${joinedPct}% (${row.joinedLowPct}–${row.joinedHighPct}%)`,
    revenue,
    revenueText: `${formatRs(revenue)} (${formatNumber(row.revenueLow)}–${formatNumber(row.revenueHigh)})`,
  };
}

/** Smallest whole 10% at or above x (at least 10%), and its ticks, for the join-rate chart. */
function rateAxis(x: number): { yMax: number; ticks: number[] } {
  const yMax = Math.min(1, Math.max(0.1, Math.ceil(x * 10 - 1e-9) / 10));
  const ticks: number[] = [];
  for (let t = 0; t <= Math.round(yMax * 10); t++) ticks.push(t / 10);
  return { yMax, ticks };
}

export function presentPriceCurve(curve: DemandCurveData): DemandCurveData {
  const rows = curve.rows.map(fixRow);
  const points = curve.lineChart.points.map((p, i) => {
    const r = rows[i];
    if (!r) return p;
    if (r.swipers === 0) return { ...p, text: NO_DATA };
    const rate = posteriorRate(r.joined, r.swipers);
    return { ...p, rate, text: `${pct(rate)}%` };
  });
  // The axis is sized from the points as drawn (posterior means) and their 90% ranges, so no dot, label or range
  // runs past the top. Sizing it from the raw rates clipped a 22% point on a 20% axis.
  const axis = rateAxis(Math.max(0, ...points.filter((p) => p.text !== NO_DATA).map((p) => Math.max(p.rate, p.high))));
  // Revenue bars use the same posterior revenue as the table rows, so chart and table agree.
  const bars = curve.barChart.bars.map((b, i) => {
    const r = rows[i];
    if (!r) return b;
    if (r.swipers === 0) return { ...b, valueText: NO_DATA };
    return { ...b, value: r.revenue, valueText: formatRs(r.revenue) };
  });
  const best = rows.find((r) => r.isBest);
  const isResult = curve.verdict === "result";
  const headline = !best
    ? `${VERDICT_LABELS.collecting}.`
    : isResult
      ? `${best.priceShort} earns the most.`
      : `${aheadText(best.priceShort, best.chance)}.`;
  return {
    ...curve,
    rows,
    headline,
    chanceBadge: !best
      ? `${VERDICT_LABELS.collecting}`
      : isResult
        ? `${chanceText(best.chance)} · ${VERDICT_LABELS.decided}`
        : `${chanceText(best.chance)} · not decided`,
    bestTileLabel: !best ? "Ahead · no sign-ups yet" : isResult ? `Earns the most · ${pct(best.chance)}% chance` : `Ahead · ${pct(best.chance)}% chance`,
    barChart: {
      ...curve.barChart,
      yMax: Math.max(0, ...bars.map((b) => b.value)),
      bars,
    },
    lineChart: {
      ...curve.lineChart,
      ...axis,
      points,
    },
  };
}
