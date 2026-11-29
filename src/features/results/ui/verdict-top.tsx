import { FlaskConical } from "lucide-react";

import { aheadText, chanceSentence } from "../labels";
import type { EvidenceView, LeaderRow, ResultsPayload } from "../types";
import { cn } from "@/shared/lib/utils";

const pct1 = (x: number) => `${(x * 100).toFixed(1)}%`;

/** The hypothesis the experiment holds, at the top of every test. */
export function HypothesisLine({ text }: { text: string }) {
  return (
    <p className="flex items-start gap-2 text-sm text-muted-foreground">
      <FlaskConical aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" />
      <span>
        <strong className="text-foreground">Hypothesis:</strong> {text}
      </span>
    </p>
  );
}

/** "Not enough data yet: 12 of 50 swipers per card" with a progress bar. Renders nothing once there is enough. */
export function EvidenceBar({ evidence }: { evidence: EvidenceView }) {
  if (evidence.enough || !evidence.countText) return null;
  const width = Math.round(evidence.fraction * 100);
  return (
    <div className="space-y-1.5">
      <p className="text-sm font-semibold">{evidence.countText}</p>
      <div
        className="h-2.5 max-w-md overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={evidence.needed}
        aria-valuenow={Math.min(evidence.perCardMin, evidence.needed)}
        aria-label={evidence.countText}
      >
        <div className="h-full rounded-full bg-accent motion-safe:transition-[width] motion-safe:duration-700" style={{ width: `${width}%` }} />
      </div>
    </div>
  );
}

/** Claim rate with its 90% likely range per card: the same "number plus range" the price test shows. */
function Ranges({ rows }: { rows: LeaderRow[] }) {
  const shown = rows.filter((r) => !r.suppressed && r.claimRate !== null && r.claimLow != null && r.claimHigh != null);
  if (shown.length === 0) return null;
  return (
    <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3" aria-label="Claim rate with 90% likely range">
      {shown.map((r) => (
        <li key={r.key} className="rounded-xl border border-border bg-card px-4 py-3">
          <p className="text-sm font-semibold text-muted-foreground">{r.label}</p>
          <p className="tnum text-2xl font-semibold">{(r.swipers ?? 0) > 0 ? pct1(r.claimRate ?? 0) : "—"}</p>
          <p className="tnum text-xs text-muted-foreground">
            {(r.swipers ?? 0) > 0 ? `likely range ${pct1(r.claimLow ?? 0)} to ${pct1(r.claimHigh ?? 0)} (90%)` : "likely range —"}
          </p>
        </li>
      ))}
    </ul>
  );
}

/**
 * Big verdict for a headline-style test, laid out like the price test: the verdict, the chance, then the
 * ranges. The chance is Flagsmith's; it is only shown when there is one.
 */
export function VerdictBlock({ data }: { data: ResultsPayload }) {
  const { verdict, evidence, leaderboard } = data;
  const decided = verdict.kind === "decided";
  const noData = verdict.kind === "collecting" || verdict.kind === "none";
  const showChance = verdict.chance !== null && verdict.kind !== "collecting" && verdict.kind !== "none";
  return (
    <div className="flex flex-col gap-4">
      <h1
        className={cn(
          "max-w-[18ch] border-b-4 pb-1 text-4xl font-extrabold leading-[1.05] tracking-tight md:max-w-3xl md:border-b-0 md:text-5xl",
          decided ? "border-accent" : "border-border",
        )}
      >
        {verdict.kind === "leading" && verdict.leaderLabel && verdict.chance !== null
          ? `${aheadText(verdict.leaderLabel, verdict.chance)}.`
          : verdict.headline}
      </h1>
      <div className="flex flex-wrap items-center gap-2">
        {!noData && (
          <span
            className={cn(
              "rounded-lg border px-3 py-1 text-sm font-semibold",
              decided ? "border-transparent bg-accent-soft text-accent" : "border-border bg-background text-muted-foreground",
            )}
          >
            {verdict.pill}
          </span>
        )}
        {showChance && (
          <span className="text-sm text-muted-foreground">
            Flagsmith gives {verdict.leaderLabel} {chanceSentence(verdict.chance ?? 0)} of beating the control.
          </span>
        )}
      </div>
      <EvidenceBar evidence={evidence} />
      <Ranges rows={leaderboard.everyone} />
    </div>
  );
}
