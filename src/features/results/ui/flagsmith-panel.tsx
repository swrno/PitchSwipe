import { ExternalLink, FlaskConical, Flag, ServerOff, ShieldAlert, ShieldCheck } from "lucide-react";

import { plural } from "@/shared/lib/plural";
import { Card } from "@/shared/ui/card";
import { cn } from "@/shared/lib/utils";

import type { FlagsmithPanelView, FlagsmithVariantView } from "../types";

const pctSigned = (x: number): string => `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(1)}%`;
const pct0 = (x: number): string => `${Math.round(x * 100)}%`;

/** "0.482", or "<0.001" for a tiny p-value (never "0"). */
export function formatP(p: number): string {
  return p < 0.001 ? "<0.001" : p.toFixed(3);
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 truncate text-sm font-semibold">{children}</dd>
    </div>
  );
}

function VariantRow({ v, hasInference }: { v: FlagsmithVariantView; hasInference: boolean }) {
  const num = "px-3 py-2.5 text-right tabular-nums";
  const dash = <span className="text-muted-foreground">{hasInference || v.isControl ? "–" : "not yet"}</span>;
  return (
    <tr className="border-b border-border last:border-b-0">
      <th scope="row" className="px-3 py-2.5 text-left font-semibold">
        {v.label}
        {v.isControl && <span className="ml-2 text-xs font-normal text-muted-foreground">control</span>}
      </th>
      <td className={num}>{v.exposures.toLocaleString("en-IN")}</td>
      <td className={num}>{v.conversions === null ? dash : v.conversions.toLocaleString("en-IN")}</td>
      <td className={num}>{v.chanceToWin === null ? dash : pct0(v.chanceToWin)}</td>
      <td className={num}>{v.lift === null ? dash : pctSigned(v.lift)}</td>
      <td className={cn(num, "whitespace-nowrap")}>
        {v.ciLow === null || v.ciHigh === null ? dash : `${pctSigned(v.ciLow)} to ${pctSigned(v.ciHigh)}`}
      </td>
    </tr>
  );
}

/**
 * What Flagsmith itself reports for this test. Shown on every Results page: the experiment, its numbers and a
 * link to the flag. A local split says so plainly instead.
 */
export function FlagsmithPanel({ view }: { view: FlagsmithPanelView }) {
  const head = (
    <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
      <Flag aria-hidden className="size-5 text-accent" /> Flagsmith
      <span className="text-sm font-medium text-muted-foreground">the experiment behind this test</span>
    </h2>
  );

  if (view.mode === "local") {
    return (
      <Card className="space-y-2 p-4 md:p-5">
        {head}
        <p className="flex items-start gap-2 text-sm">
          <ServerOff aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span>
            <strong>Local split: this test is not running on Flagsmith.</strong> Cards are shown to swipers by
            PitchSwipe itself, so there are no Flagsmith exposures, chances or lifts, and no winner is called.
            {view.localReason ? ` Reason: ${view.localReason}.` : ""}
          </span>
        </p>
        <p className="text-xs text-muted-foreground">Flag name reserved for this test: {view.flagName}</p>
      </Card>
    );
  }

  const hasInference = view.variants.some((v) => !v.isControl && v.chanceToWin !== null);
  return (
    <Card className="space-y-4 p-4 md:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {head}
        {view.url && (
          <a
            href={view.url}
            target="_blank"
            rel="noreferrer noopener"
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-background px-3 text-sm font-semibold hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            View in Flagsmith <ExternalLink aria-hidden className="size-4" />
          </a>
        )}
      </div>

      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        <Fact label="Flag name">
          <code className="text-[0.8125rem]" title={view.flagName}>{view.flagName}</code>
        </Fact>
        <Fact label="Experiment id">{view.experimentId ?? "Not created"}</Fact>
        <Fact label="Status">{view.status ?? "Unknown"}</Fact>
        <Fact label="Metric">{view.metric}</Fact>
      </dl>

      {view.unavailable || view.variants.length === 0 ? (
        <p className="flex items-start gap-2 rounded-xl bg-muted p-3 text-sm text-muted-foreground">
          <FlaskConical aria-hidden className="mt-0.5 size-4 shrink-0" />
          Flagsmith has not reported results for this experiment yet. Exposures, conversions and chances appear once it
          has computed them (it refreshes about every 5 minutes).
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] border-collapse text-sm">
            <thead>
              <tr className="border-b border-border text-muted-foreground">
                <th scope="col" className="px-3 py-2 text-left font-semibold">Variant</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Exposures (n)</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Conversions</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Chance to win</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Lift</th>
                <th scope="col" className="px-3 py-2 text-right font-semibold">Lift range (low to high)</th>
              </tr>
            </thead>
            <tbody>
              {view.variants.map((v) => (
                <VariantRow key={v.key} v={v} hasInference={hasInference} />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!view.unavailable && view.variants.length > 0 && !hasInference && (
        <p className="text-xs text-muted-foreground">
          Flagsmith has no chance or lift yet (it needs more exposures), so those columns stay empty rather than show 0%.
        </p>
      )}

      <p
        className={cn(
          "flex items-start gap-2 text-sm",
          view.srmWarning ? "rounded-xl bg-warning-soft p-3 font-medium text-warning" : "text-muted-foreground",
        )}
      >
        {view.srmWarning ? (
          <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
        ) : (
          <ShieldCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
        )}
        <span>
          <strong>SRM p-value: </strong>
          {view.srmPValue === null
            ? "not enough exposures to check the split yet."
            : `${formatP(view.srmPValue)}${view.srmSource === "local" ? " (checked here against the configured split)" : ""}. ${
                view.srmWarning
                  ? "Below 0.001: the split is uneven, so no winner is called."
                  : "Above 0.001: the split looks even."
              }`}
        </span>
      </p>
      {view.computedAt && (
        <p className="text-xs text-muted-foreground">
          Flagsmith computed these {plural(view.variants.reduce((n, v) => n + v.exposures, 0), "exposure")} on{" "}
          {new Date(view.computedAt).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}.
        </p>
      )}
    </Card>
  );
}
