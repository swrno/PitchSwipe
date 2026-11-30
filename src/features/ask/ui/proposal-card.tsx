"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Check, CheckCircle2, Loader2 } from "lucide-react";

import { assistantJson } from "@/features/assistant/ui/api";
import type { ReviewView, ShippedView } from "@/features/assistant/types";
import type { ProposalCardRow, ShipProposalCard, UndoProposalCard } from "@/features/ask/types";
import { buttonVariants } from "@/shared/ui/button";
import { plural } from "@/shared/lib/plural";
import { cn } from "@/shared/lib/utils";

import { notifyShipChanged, openAsk, reviewRequest, undoReviewRequest } from "./ask-events";
import { isFresh, rejectRequestFor, shipRequestFor, shipStaleReason, shipUrl, undoRequestFor, type ProposalRequest } from "./proposal-request";

/**
 * Approval cards for the chat's propose_ship and propose_undo tools. The tool changed nothing; these cards draw what
 * code read from Flagsmith, with the time it was read. Only a click on the primary button sends a request (built from
 * that click, see proposal-request.ts) to the same routes the ship dialog uses; a ship card first re-reads the review
 * route (read only) and stops if the test changed. A card older than a few minutes (one restored from a saved chat,
 * say) asks again instead of offering its button. What the route answers is shown as it came back.
 * A card with an audit id sends it with Approve or Undo ship, and "Not now" records the proposal as turned down
 * (agent-activity); neither changes what the buttons do.
 */

type Phase<T> =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "done"; value: T }
  | { kind: "error"; message: string }
  | { kind: "stale"; message: string }
  | { kind: "dismissed" };

/** Card counts arrive as formatted strings ("1,200"). */
const num = (s: string): number => Number(s.replace(/,/g, "")) || 0;

/** "14:05" in the viewer's time, or null for a missing or broken time (cards saved before read times existed). */
function clock(iso: string | undefined): string | null {
  const at = iso ? new Date(iso) : null;
  return at && Number.isFinite(at.getTime()) ? at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : null;
}

function staleText(readAt: string | undefined, kind: "ship" | "undo"): string {
  const at = clock(readAt);
  const from = !at ? "This card is from an earlier chat." : kind === "ship" ? `These numbers are from ${at}.` : `This card is from ${at}.`;
  return `${from} Check again for ${kind === "ship" ? "Flagsmith's current numbers" : "the test's current state"} before you decide.`;
}

/** Re-renders now and then, so a card that was fresh when drawn stops offering its button once it is old. */
function useNow(everyMs = 30_000): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

type ClickEvent = React.MouseEvent<HTMLButtonElement>;

function useProposalRequest<T>(deckId: string) {
  const router = useRouter();
  const [phase, setPhase] = React.useState<Phase<T>>({ kind: "idle" });
  const answered = React.useRef(false);
  /**
   * "Not now": hides the card and, once, records the proposal as turned down in the audit log (built from this click;
   * a card without an audit id sends nothing). The log is best effort: a failed write changes nothing on screen.
   */
  const notNow = (req: ProposalRequest | null) => {
    setPhase({ kind: "dismissed" });
    if (!req || answered.current) return;
    answered.current = true;
    void assistantJson(req.method, req.url).catch(() => {});
  };
  /** Sends a request built from the user's click. `recheck` (read only) runs first and may stop it with a reason. */
  const send = async (req: ProposalRequest | null, recheck?: () => Promise<string | null>) => {
    if (!req) return;
    setPhase({ kind: "busy" });
    try {
      const why = recheck ? await recheck() : null;
      if (why) {
        setPhase({ kind: "stale", message: `${why} This card is out of date. Check again for a new one.` });
        return;
      }
      const value = await assistantJson<T>(req.method, req.url, req.body);
      setPhase({ kind: "done", value });
      notifyShipChanged(deckId);
      router.refresh();
    } catch (e) {
      setPhase({ kind: "error", message: e instanceof Error ? e.message : "That did not work. Try again." });
    }
  };
  return { phase, setPhase, send, notNow };
}

function Tag({ tone, children }: { tone: "accent" | "muted"; children: React.ReactNode }) {
  return (
    <span className={cn("inline-block rounded-full px-2.5 py-0.5 text-xs font-bold", tone === "accent" ? "bg-accent-soft text-accent" : "bg-muted text-muted-foreground")}>
      {children}
    </span>
  );
}

function Lines({ title, lines, numbered }: { title: string; lines: string[]; numbered?: boolean }) {
  if (!lines.length) return null;
  return (
    <div className="space-y-1.5">
      <h4 className="text-sm font-bold">{title}</h4>
      <ol className="space-y-1.5">
        {lines.map((l, i) => (
          <li key={l} className="flex gap-2 text-sm text-muted-foreground">
            {numbered ? (
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-muted text-[0.7rem] font-bold text-foreground">{i + 1}</span>
            ) : (
              <span aria-hidden className="mt-2 size-1.5 shrink-0 rounded-full bg-muted-foreground/60" />
            )}
            <span className="min-w-0">{l}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function CardRow({ r }: { r: ProposalCardRow }) {
  return (
    <li className={cn("flex items-start gap-2.5 rounded-xl border px-3 py-2.5", r.isWinner ? "border-2 border-primary" : "border-border")}>
      <span className={cn("grid size-7 shrink-0 place-items-center rounded-md text-xs font-bold text-white", r.isWinner ? "bg-accent" : "bg-muted-foreground/40")}>{r.key}</span>
      <div className="min-w-0 flex-1">
        <p className={cn("text-sm leading-snug", r.isWinner && "font-bold")}>{r.text}</p>
        <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
          {[r.isControl ? "Control" : null, r.swipers !== null ? plural(num(r.swipers), "swiper") : null, r.lift !== null ? `lift ${r.lift}` : null, r.liftRange ? `range ${r.liftRange}` : null]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      {r.chance !== null && <span className={cn("shrink-0 text-base tabular-nums", r.isWinner ? "font-extrabold" : "font-semibold")}>{r.chance}</span>}
    </li>
  );
}

function Buttons({ busy, confirmLabel, busyLabel, onNotNow, onConfirm }: { busy: boolean; confirmLabel: string; busyLabel: string; onNotNow: (e: ClickEvent) => void; onConfirm: (e: ClickEvent) => void }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-2">
      <button type="button" disabled={busy} onClick={onNotNow} className={cn(buttonVariants({ variant: "outline" }), "w-full px-3 disabled:opacity-50")}>
        Not now
      </button>
      <button type="button" disabled={busy} onClick={onConfirm} className={cn(buttonVariants(), "w-full px-3 disabled:opacity-50")}>
        {busy ? (
          <>
            <Loader2 aria-hidden className="size-4 animate-spin" />
            {busyLabel}
          </>
        ) : (
          confirmLabel
        )}
      </button>
    </div>
  );
}

function Dismissed({ text, onShow }: { text: string; onShow: () => void }) {
  return (
    <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl bg-muted px-3.5 py-3 text-sm text-muted-foreground">
      {text}
      <button type="button" onClick={onShow} className="font-medium text-foreground underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        Show the card again
      </button>
    </p>
  );
}

function ErrorLine({ message }: { message: string }) {
  return (
    <p role="alert" className="rounded-xl bg-warning-soft px-3 py-2.5 text-sm text-warning">
      {message}
    </p>
  );
}

/** An out-of-date card: what is old, and "Check again", which asks the chat for a new card (it changes nothing). */
function Stale({ message, onNotNow, onCheckAgain }: { message: string; onNotNow: (e: ClickEvent) => void; onCheckAgain: () => void }) {
  return (
    <>
      <p role="status" className="rounded-xl bg-muted px-3 py-2.5 text-sm text-muted-foreground">
        {message}
      </p>
      <Buttons busy={false} confirmLabel="Check again" busyLabel="" onNotNow={onNotNow} onConfirm={onCheckAgain} />
    </>
  );
}

/** propose_ship: Flagsmith's numbers, what shipping changes, and Approve / Not now. */
export function ShipProposal({ c }: { c: ShipProposalCard }) {
  const { phase, setPhase, send, notNow } = useProposalRequest<ShippedView>(c.deckId);
  const onNotNow = (e: ClickEvent) => notNow(rejectRequestFor(c, e.nativeEvent));
  const now = useNow();
  if (phase.kind === "dismissed") return <Dismissed text="Not shipped. Nothing changed." onShow={() => setPhase({ kind: "idle" })} />;
  if (phase.kind === "done") {
    const v = phase.value;
    return (
      <section role="status" aria-label="Shipped" className="space-y-3 rounded-2xl border border-accent/40 bg-accent-soft p-4">
        <p className="flex items-start gap-2.5 font-bold">
          <CheckCircle2 aria-hidden className="mt-0.5 size-5 shrink-0 text-accent" />
          {v.headline}
        </p>
        {v.approvedLine && <p className="text-sm text-muted-foreground">{v.approvedLine}</p>}
        <ul className="space-y-2">
          {v.ticks.map((t) => (
            <li key={t.title} className="flex gap-2.5 text-sm">
              <span className={cn("mt-0.5 grid size-5 shrink-0 place-items-center rounded-full", t.ok ? "bg-accent text-accent-foreground" : "bg-warning text-white")}>
                {t.ok ? <Check aria-hidden className="size-3.5" /> : <span aria-hidden className="text-[0.7rem] font-bold">!</span>}
              </span>
              <span className="min-w-0">
                <span className="block font-semibold">{t.title}</span>
                <span className="block text-xs text-muted-foreground">{t.detail}</span>
              </span>
            </li>
          ))}
        </ul>
      </section>
    );
  }
  const busy = phase.kind === "busy";
  const stale = phase.kind === "stale" ? phase.message : c.canShip && !busy && !isFresh(c.readAt, now) ? staleText(c.readAt, "ship") : null;
  const checkedAt = clock(c.readAt);
  const approve = (e: ClickEvent) => {
    // Built from this click, before anything else runs; a card that went old meanwhile stops here.
    const req = shipRequestFor(c, e.nativeEvent);
    if (!req) return;
    if (!isFresh(c.readAt, Date.now())) {
      setPhase({ kind: "stale", message: staleText(c.readAt, "ship") });
      return;
    }
    void send(req, async () => shipStaleReason(c, await assistantJson<ReviewView>("GET", shipUrl(c.deckId))));
  };
  return (
    <section className="space-y-3 rounded-2xl border border-border bg-card p-4" aria-label={`Ship proposal: ${c.productName} ${c.title}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tag tone={c.canShip ? "accent" : "muted"}>{c.alreadyShipped ? "Already shipped" : c.decided ? "Test decided" : "Not ready to ship"}</Tag>
        <span className="text-xs text-muted-foreground">
          {c.productName} · {c.title}
        </span>
      </div>
      <h3 className="text-base font-extrabold leading-snug tracking-tight">{c.headline}</h3>
      <p className="text-xs text-muted-foreground">
        {c.fromLine}
        {checkedAt && <span className="block">Checked with Flagsmith at {checkedAt}</span>}
      </p>
      <ul className="space-y-2" aria-label="Cards">
        {c.cards.map((r) => (
          <CardRow key={r.key} r={r} />
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        Percent: Flagsmith&apos;s chance to beat the control. Swipers per card: identities Flagsmith counted. The total is valid swipers in
        PitchSwipe&apos;s logs.
      </p>
      {c.srm && (
        <p className={cn("flex items-center gap-1.5 text-sm", c.srm.ok ? "text-muted-foreground" : "text-warning")}>
          {c.srm.ok ? <Check aria-hidden className="size-4 shrink-0" /> : <AlertTriangle aria-hidden className="size-4 shrink-0" />}
          {c.srm.text}
        </p>
      )}
      <Lines title="When you approve" lines={c.changes} numbered />
      <Lines title={c.alreadyShipped ? "Why there is nothing to ship" : "Why it cannot ship yet"} lines={c.reasons} />
      {phase.kind === "error" && <ErrorLine message={phase.message} />}
      {c.canShip && stale ? (
        <Stale
          message={stale}
          onNotNow={onNotNow}
          onCheckAgain={() => openAsk(reviewRequest({ deckId: c.deckId, label: `${c.productName} ${c.title}` }))}
        />
      ) : c.canShip ? (
        <Buttons busy={busy} confirmLabel={c.confirmLabel} busyLabel="Shipping..." onNotNow={onNotNow} onConfirm={approve} />
      ) : (
        <p className="text-xs text-muted-foreground">Nothing was changed.</p>
      )}
    </section>
  );
}

/** propose_undo: what switching back changes, and Undo ship / Not now. */
export function UndoProposal({ c }: { c: UndoProposalCard }) {
  const { phase, setPhase, send, notNow } = useProposalRequest<{ undone?: boolean }>(c.deckId);
  const onNotNow = (e: ClickEvent) => notNow(rejectRequestFor(c, e.nativeEvent));
  const now = useNow();
  if (phase.kind === "dismissed") return <Dismissed text="Not undone. Nothing changed." onShow={() => setPhase({ kind: "idle" })} />;
  if (phase.kind === "done") {
    return (
      <section role="status" aria-label="Switched back" className="flex items-start gap-2.5 rounded-2xl border border-accent/40 bg-accent-soft p-4 text-sm">
        <CheckCircle2 aria-hidden className="mt-0.5 size-5 shrink-0 text-accent" />
        <span>
          <span className="block font-bold">{phase.value.undone ? `Switched back to ${c.controlLabel}.` : "The undo route answered without confirming."}</span>
          {phase.value.undone && <span className="block text-muted-foreground">The Flagsmith experiment stays completed. The test does not restart.</span>}
        </span>
      </section>
    );
  }
  const busy = phase.kind === "busy";
  const stale = phase.kind === "stale" ? phase.message : c.canUndo && !busy && !isFresh(c.readAt, now) ? staleText(c.readAt, "undo") : null;
  const checkedAt = clock(c.readAt);
  const undo = (e: ClickEvent) => {
    const req = undoRequestFor(c, e.nativeEvent);
    if (!req) return;
    if (!isFresh(c.readAt, Date.now())) {
      setPhase({ kind: "stale", message: staleText(c.readAt, "undo") });
      return;
    }
    void send(req);
  };
  return (
    <section className="space-y-3 rounded-2xl border border-border bg-card p-4" aria-label={`Undo proposal: ${c.productName} ${c.title}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Tag tone={c.canUndo ? "accent" : "muted"}>{c.canUndo ? "Shipped" : "Nothing to undo"}</Tag>
        <span className="text-xs text-muted-foreground">
          {c.productName} · {c.title}
        </span>
      </div>
      <h3 className="text-base font-extrabold leading-snug tracking-tight">{c.headline}</h3>
      {(c.approvedLine || checkedAt) && (
        <p className="text-xs text-muted-foreground">
          {c.approvedLine}
          {checkedAt && <span className="block">Checked at {checkedAt}</span>}
        </p>
      )}
      <Lines title="When you undo" lines={c.changes} numbered />
      <Lines title="Why not" lines={c.reasons} />
      {phase.kind === "error" && <ErrorLine message={phase.message} />}
      {c.canUndo && stale ? (
        <Stale
          message={stale}
          onNotNow={onNotNow}
          onCheckAgain={() => openAsk(undoReviewRequest({ deckId: c.deckId, label: `${c.productName} ${c.title}` }))}
        />
      ) : c.canUndo ? (
        <Buttons busy={busy} confirmLabel={c.confirmLabel} busyLabel="Switching back..." onNotNow={onNotNow} onConfirm={undo} />
      ) : (
        <p className="text-xs text-muted-foreground">Nothing was changed.</p>
      )}
    </section>
  );
}
