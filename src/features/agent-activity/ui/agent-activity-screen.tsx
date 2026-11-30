"use client";

import * as React from "react";
import { useAuth } from "@/features/auth/ui/provider";
import { Badge } from "@/shared/ui/badge";
import { Card } from "@/shared/ui/card";
import { IconLabel, IconTile } from "@/shared/ui/icon";
import { AgentActivitySkeleton } from "@/shared/ui/page-skeletons";
import { plural } from "@/shared/lib/plural";
import { cn } from "@/shared/lib/utils";

import { actionsScopeNote, cardShipLine, decidedToShippedLine, MEASURED_NOTE, nothingMeasured, publishLine, publishMedianLine } from "../measures";
import { actionMeta, argLines, callCountOf, formatMs, STATUS_LABELS, toolLabel, watcherRunsLine } from "../rules";
import type { AgentActionView, AgentActivityView, MeasuredView } from "../types";
import { fetchAgentActivity } from "./api";

/**
 * Settings > Agent activity (the page gates sign-in). What Ask PitchSwipe proposed, what the founder answered, and
 * what each approved step did on Flagsmith. Every number is read from the logs by the API; a value that was not
 * recorded is not shown.
 */
export function AgentActivityScreen() {
  const { loading, authFetch } = useAuth();
  const [view, setView] = React.useState<AgentActivityView | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (loading) return;
    let live = true;
    fetchAgentActivity(authFetch)
      .then((v) => live && setView(v))
      .catch((e) => live && setError(e instanceof Error ? e.message : "Could not load the agent activity."));
    return () => {
      live = false;
    };
  }, [authFetch, loading]);

  if (error && !view) {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-warning-soft p-4 text-sm text-warning">
        <span>{error}</span>
        <button type="button" onClick={() => window.location.reload()} className="inline-flex min-h-11 items-center rounded-lg border border-warning px-4 font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring">
          Try again
        </button>
      </div>
    );
  }
  if (!view) return <AgentActivitySkeleton />;

  const { totals, watcher, actions } = view;
  const median = formatMs(totals.medianTotalMs);
  return (
    <div className="space-y-6">
      <p className="text-muted-foreground">
        What Ask PitchSwipe proposed for you, what you answered, and what each approved step did on Flagsmith. Ask PitchSwipe only proposes: every change
        here ran after your own click. Every number is read from the logs.
      </p>

      <section aria-label="Totals" className="space-y-2">
        <div className={cn("grid grid-cols-2 gap-3", median ? "md:grid-cols-5" : "md:grid-cols-4")}>
          <Stat label="Proposed" value={totals.proposed} />
          <Stat label="Approved" value={totals.approved} accent />
          <Stat label="Rejected" value={totals.rejected} />
          <Stat label="Flagsmith calls" value={totals.flagsmithCalls} />
          {median ? <Stat label="Median approval to done" value={median} hint={`Over ${plural(totals.timed, "finished action")}`} /> : null}
        </div>
        <p className="text-xs text-muted-foreground">
          {actions.length >= view.limit ? `Totals cover your newest ${view.limit} actions, listed below.` : "Totals cover the actions listed below."}
          {totals.open > 0 ? ` ${plural(totals.open, "proposal")} not answered yet.` : ""}
        </p>
      </section>

      <Card className="space-y-1.5 p-4">
        <h2 className="font-semibold">
          <IconLabel icon="live">Watcher</IconLabel>
        </h2>
        <p>
          The watcher checked {plural(watcher.testsChecked24h, "test")} in the last 24 hours
          {watcher.checks24h !== watcher.testsChecked24h ? ` (${plural(watcher.checks24h, "check")})` : ""}.
        </p>
        <p className="text-sm text-muted-foreground">
          {watcherRunsLine(watcher.runs24h, watcher.logStartedAt, view.readAt, when)} It only reads Flagsmith and tells you when a test is decided; it never ships.
        </p>
      </Card>

      {nothingMeasured(view.measured) ? null : <Measured m={view.measured} scope={actionsScopeNote(actions.length, view.limit)} />}

      {actions.length === 0 ? (
        <section className="rounded-xl border border-border bg-card p-8 text-center">
          <IconTile icon="agentActivity" className="mx-auto mb-3" />
          <p className="text-lg font-semibold">No agent actions yet</p>
          <p className="mt-1 text-sm text-muted-foreground">When Ask PitchSwipe proposes a change or a ship, it shows up here with what you answered.</p>
        </section>
      ) : (
        <section aria-label="Actions" className="space-y-2">
          <h2 className="text-sm font-semibold text-muted-foreground">Actions, newest first</h2>
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {actions.map((a) => (
              <ActionRow key={a.id} a={a} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Stat({ label, value, accent, hint }: { label: string; value: number | string; accent?: boolean; hint?: string }) {
  return (
    <Card className="p-4">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn("tnum mt-1 text-xl font-semibold", accent && "text-accent")}>{typeof value === "number" ? value.toLocaleString("en-IN") : value}</p>
      {hint ? <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p> : null}
    </Card>
  );
}

/**
 * Times and counts read from the logs: each successful publish from chat, each test's decided-to-shipped time, and
 * each ship approved on Ask PitchSwipe's card. A measure without data is not shown. `scope` says when the publishes and
 * card ships cover only the newest actions (decided to shipped reads every event).
 */
function Measured({ m, scope }: { m: MeasuredView; scope: string | null }) {
  return (
    <Card className="space-y-4 p-4">
      <div className="space-y-0.5">
        <h2 className="font-semibold">
          <IconLabel icon="measured">Measured</IconLabel>
        </h2>
        <p className="text-sm text-muted-foreground">{MEASURED_NOTE}</p>
      </div>
      {m.publishes.length ? (
        <MeasureGroup title="Tests published from Ask PitchSwipe" footer={m.publishMedian ? publishMedianLine(m.publishMedian) : null} note={scope}>
          {m.publishes.map((p) => (
            <MeasureItem key={p.id} line={publishLine(p)} meta={[when(p.at) && `Approved ${when(p.at)}`]} />
          ))}
        </MeasureGroup>
      ) : null}
      {m.decidedToShipped.length ? (
        <MeasureGroup title="Decided to shipped">
          {m.decidedToShipped.map((d) => (
            <MeasureItem key={d.deckId} line={decidedToShippedLine(d)} meta={[when(d.decidedAt) && `Decided ${when(d.decidedAt)}`, when(d.shippedAt) && `Shipped ${when(d.shippedAt)}`]} />
          ))}
        </MeasureGroup>
      ) : null}
      {m.cardShips.length ? (
        <MeasureGroup title="Ships approved on Ask PitchSwipe's card" note={scope}>
          {m.cardShips.map((c) => (
            <MeasureItem key={c.id} line={cardShipLine(c)} meta={[when(c.at) && `Approved ${when(c.at)}`]} />
          ))}
        </MeasureGroup>
      ) : null}
    </Card>
  );
}

function MeasureGroup({ title, footer, note, children }: { title: string; footer?: string | null; note?: string | null; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="space-y-1.5">
      <h3 className="text-sm font-semibold text-muted-foreground">{title}</h3>
      <ul className="space-y-1.5">{children}</ul>
      {footer ? <p className="tnum text-sm font-medium">{footer}</p> : null}
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
    </section>
  );
}

function MeasureItem({ line, meta }: { line: string; meta: (string | null)[] }) {
  const parts = meta.filter((part): part is string => !!part);
  return (
    <li>
      <p className="tnum break-words text-sm">{line}</p>
      {parts.length ? <p className="tnum text-xs text-muted-foreground">{parts.join(" · ")}</p> : null}
    </li>
  );
}

/** "30 Nov, 14:05" in the viewer's time; null for a missing or broken time. */
function when(iso: string | null): string | null {
  const at = iso ? new Date(iso) : null;
  return at && Number.isFinite(at.getTime()) ? at.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : null;
}

const STATUS_VARIANT = { proposed: "outline", approved: "accent", rejected: "muted" } as const;

function ActionRow({ a }: { a: AgentActionView }) {
  const args = argLines(a.args);
  const meta = actionMeta(a, when);
  const notListed = callCountOf(a) - a.flagsmithCalls.length;
  return (
    <li className="space-y-2 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold">{toolLabel(a.tool)}</p>
          {a.testLabel ? <p className="truncate text-sm text-muted-foreground">{a.testLabel}</p> : null}
        </div>
        <Badge variant={STATUS_VARIANT[a.status]} className="shrink-0">
          {STATUS_LABELS[a.status]}
        </Badge>
      </div>
      <p className="tnum text-xs text-muted-foreground">{meta.join(" · ")}</p>
      {a.result ? (
        <p className={cn("text-sm", a.result.ok ? "text-foreground" : "text-warning")}>{a.result.ok ? (a.result.summary ?? "Done.") : (a.result.error ?? "Not done.")}</p>
      ) : a.status === "approved" ? (
        <p className="text-sm text-muted-foreground">No result was recorded.</p>
      ) : null}
      {args.length ? <p className="break-words text-xs text-muted-foreground">{args.join(" · ")}</p> : null}
      {a.flagsmithCalls.length ? (
        <details className="group rounded-lg bg-muted/50 px-3 py-2 text-sm">
          <summary className="cursor-pointer font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring">Flagsmith calls ({callCountOf(a)})</summary>
          <ol className="mt-2 space-y-1.5">
            {a.flagsmithCalls.map((c, i) => (
              <li key={`${c.at}-${i}`} className="tnum flex flex-wrap items-baseline gap-x-2 text-xs">
                <span className="font-semibold">{c.method}</span>
                <span className="min-w-0 break-all font-mono text-muted-foreground">{c.endpoint}</span>
                <span className={cn(c.status >= 200 && c.status < 300 ? "text-muted-foreground" : "text-warning")}>{c.status === 0 ? "no response" : c.status}</span>
                <span className="text-muted-foreground">{formatMs(c.ms)}</span>
              </li>
            ))}
          </ol>
          {notListed > 0 ? <p className="mt-1.5 text-xs text-muted-foreground">And {plural(notListed, "more call")} not listed.</p> : null}
        </details>
      ) : null}
    </li>
  );
}
