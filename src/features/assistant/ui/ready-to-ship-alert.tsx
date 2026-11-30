"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Bell, Sparkles } from "lucide-react";

import type { AlertView } from "@/features/assistant/types";
import { SHIP_CHANGED_EVENT, openAsk, reviewRequest } from "@/features/ask/ui/ask-events";
import { cn } from "@/shared/lib/utils";

import { assistantJson } from "./api";
import { ShipReviewDialog } from "./ship-dialog";

function ago(iso: string, now: number): string {
  const min = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  return h < 24 ? `${h} h ago` : `${Math.round(h / 24)} d ago`;
}

/**
 * Dark "Test decided" card at the top of My decks (phone 17, web 19). Renders nothing when no
 * alert is open. "Review and ship" opens the review sheet; "Later" snoozes the alert for 24 h.
 * "Ask PitchSwipe to review" opens the chat with this test mentioned: the assistant answers with
 * an approval card, and only the founder's click on it ships. After a ship or undo from that card it loads again at once.
 * Re-checks every minute so a withdrawn alert disappears.
 */
export function ReadyToShipAlert({ className, onChanged }: { className?: string; onChanged?: () => void }) {
  const router = useRouter();
  const [alerts, setAlerts] = React.useState<AlertView[]>([]);
  const [reviewing, setReviewing] = React.useState<string | null>(null);
  const [now, setNow] = React.useState(() => Date.now());

  const load = React.useCallback(() => {
    assistantJson<{ alerts: AlertView[] }>("GET", "/api/notifications")
      .then((d) => {
        setAlerts(d.alerts);
        setNow(Date.now());
      })
      .catch(() => setAlerts([]));
  }, []);

  React.useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  // A ship or an undo from the chat's approval card: load again now rather than at the next poll.
  const changed = React.useRef(onChanged);
  React.useEffect(() => {
    changed.current = onChanged;
  }, [onChanged]);
  React.useEffect(() => {
    const onShipChanged = () => {
      load();
      changed.current?.();
    };
    window.addEventListener(SHIP_CHANGED_EVENT, onShipChanged);
    return () => window.removeEventListener(SHIP_CHANGED_EVENT, onShipChanged);
  }, [load]);

  async function later(deckId: string) {
    setAlerts((a) => a.filter((x) => x.deckId !== deckId));
    try {
      await assistantJson("POST", "/api/notifications", { deckId, action: "snooze" });
    } catch {
      load();
    }
  }

  if (alerts.length === 0 && !reviewing) return null;

  return (
    <>
      {alerts.map((a) => (
        <section
          key={a.deckId}
          aria-label="Test decided"
          className={cn("rounded-xl bg-card border border-border neutral-ink p-5 md:p-5", className)}
        >
          <div className="mb-3 flex items-center justify-between gap-3 text-sm">
            <span className="flex items-center gap-2 rounded-full border border-border bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
              <Bell className="size-3.5" aria-hidden /> Test decided
            </span>
            <span className="font-semibold text-muted-foreground">Assistant · {ago(a.raisedAt, now)}</span>
          </div>
          <h2 className="text-lg font-semibold tracking-tight mb-3 md:text-[1.7rem]">{a.headline}</h2>
          <p className="mb-5 text-muted-foreground">{a.body}</p>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => setReviewing(a.deckId)}
              className="pressable h-12 flex-1 rounded-full bg-accent text-base font-semibold text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink md:max-w-xs"
            >
              Review and ship
            </button>
            <button
              type="button"
              onClick={() => later(a.deckId)}
              className="pressable h-12 rounded-lg border-2 border-ink px-7 text-base font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
            >
              Later
            </button>
            <button
              type="button"
              onClick={() => openAsk(reviewRequest({ deckId: a.deckId, label: `${a.productName} ${a.title}` }))}
              className="pressable flex h-12 w-full items-center justify-center gap-2 rounded-lg border border-border px-5 text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink md:w-auto"
            >
              <Sparkles className="size-4" aria-hidden /> Ask PitchSwipe to review
            </button>
          </div>
        </section>
      ))}
      {reviewing && (
        <ShipReviewDialog
          deckId={reviewing}
          open
          onClose={() => {
            setReviewing(null);
            load();
          }}
          onChanged={() => {
            load();
            router.refresh();
            onChanged?.();
          }}
        />
      )}
    </>
  );
}
