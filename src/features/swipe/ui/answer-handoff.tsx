"use client";

import * as React from "react";
import { createPortal } from "react-dom";
import { motion, useReducedMotion } from "framer-motion";
import { Check, MessageSquarePlus, X } from "lucide-react";
import { AnswerSavedSheet, earningPill } from "@/features/claims/ui/answer-saved-sheet";
import { useAuth } from "@/features/auth/ui/provider";
import type { Fetcher } from "@/features/claims/ui/client";
import { getSwiperGuid } from "@/features/swipe/ui/client";
import type { CardView, SubmitSuccess } from "@/features/swipe/types";
import { cn } from "@/shared/lib/utils";

/**
 * What happens after an answer that is not a claimable yes. Nothing blocks the next card: the next idea loads straight
 * away and this strip slides in with what the answer earned.
 *
 *  - A counted yes does not come here first: the card turns over to "Claim <reward>?" (claim-card-back.tsx).
 *    Once the swiper claims or skips, the strip shows what happened.
 *  - Every stored answer gets "Comment": the optional comment (typed or voice) in a sheet, only on request.
 *  - The strip leaves after a few seconds, but never while a sheet is open or the pointer or focus is on it, and it
 *    stays mounted when the screen behind it changes (the next idea loading must not close a comment sheet).
 *
 * The wallet credit is not here: swipe-experience credits it once per answer, before the next card.
 */
export interface AnswerReceipt {
  /** Changes with every answer, so a new answer replaces the strip and its state. */
  id: number;
  card: CardView;
  /** What the server stored, or null when the answer was ignored (under 300 ms) or a duplicate. */
  result: SubmitSuccess | null;
  error: string | null;
  /** The reward was claimed on the card back. */
  claimed?: boolean;
}

function ownTarget(e: React.SyntheticEvent<HTMLElement>): boolean {
  return e.currentTarget.contains(e.target as Node);
}

const AUTO_HIDE_MS = 6000;

export function AnswerReceiptStrip({
  receipt,
  onDismiss,
  onSheetChange,
}: {
  receipt: AnswerReceipt;
  onDismiss: () => void;
  /** True while the comment sheet is open (the swipe page pauses arrow-key answers). */
  onSheetChange: (open: boolean) => void;
}) {
  const { card, result, error } = receipt;
  const { user, authFetch } = useAuth();
  const fetcher = React.useMemo<Fetcher>(() => (user ? authFetch : (input, init) => fetch(input, init)), [user, authFetch]);
  const swiperGuid = React.useMemo(() => getSwiperGuid(), []);
  const reduceMotion = useReducedMotion();

  const [sheet, setSheetState] = React.useState(false);
  const [commented, setCommented] = React.useState(false);
  const [held, setHeld] = React.useState(false);
  const claimed = receipt.claimed === true;

  const setSheet = React.useCallback(
    (next: boolean) => {
      setSheetState(next);
      // The button that opened the sheet is gone or unfocused when it closes; start the countdown afresh.
      setHeld(false);
      onSheetChange(next);
    },
    [onSheetChange],
  );
  const closeSheet = React.useCallback(() => setSheet(false), [setSheet]);

  // Leaves by itself, never while the sheet is open or the pointer or focus is on it. It sits over the bottom of the
  // screen (the answer bar on phones), so it must not stay there.
  React.useEffect(() => {
    if (sheet || held) return;
    const timer = window.setTimeout(onDismiss, error ? AUTO_HIDE_MS + 1500 : AUTO_HIDE_MS);
    return () => window.clearTimeout(timer);
  }, [sheet, held, error, onDismiss]);

  // A sheet still open when this strip goes away must not leave the swipe page paused.
  React.useEffect(() => () => onSheetChange(false), [onSheetChange]);

  const earned = result !== null && result.earnedRs > 0;
  const title = error ? "Answer not saved" : !result ? "Not counted" : claimed ? "Reward claimed" : "Saved";
  const detail = claimed
    ? `You are on the ${card.product.name} waitlist`
    : (error ?? (result ? earningPill(card, result) : "That answer was too quick to count."));

  return (
    <>
      <motion.div
        role="status"
        aria-live="polite"
        initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 24, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 16, transition: { duration: 0.18 } }}
        transition={{ type: "spring", stiffness: 520, damping: 34 }}
        // Only the strip's own elements hold it. Events from the portalled sheet bubble here through React too.
        onPointerEnter={(e) => ownTarget(e) && setHeld(true)}
        onPointerLeave={() => setHeld(false)}
        onFocusCapture={(e) => ownTarget(e) && setHeld(true)}
        onBlurCapture={(e) => ownTarget(e) && setHeld(false)}
        className="pointer-events-auto w-full max-w-md rounded-2xl border border-border bg-background/95 p-2 pl-2.5 backdrop-blur"
      >
        <div className="flex items-center gap-3">
          <span
            aria-hidden
            className={cn(
              "flex size-9 shrink-0 items-center justify-center rounded-full",
              error
                ? "bg-warning-soft text-warning"
                : earned || claimed
                  ? "bg-accent text-accent-foreground"
                  : "bg-muted text-muted-foreground",
            )}
          >
            {error ? <X className="size-4" /> : <Check className="size-4" strokeWidth={3} />}
          </span>
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block text-sm font-extrabold tracking-tight">{title}</span>
            <span
              className={cn(
                "block truncate text-[0.8125rem]",
                earned && !claimed ? "font-semibold text-accent" : "text-muted-foreground",
              )}
            >
              {detail}
            </span>
          </span>

          {result && !commented ? (
            <button
              type="button"
              onClick={() => setSheet(true)}
              className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-semibold outline-none transition-transform focus-visible:ring-2 focus-visible:ring-ring active:scale-95"
            >
              <MessageSquarePlus aria-hidden className="size-4" /> Comment
            </button>
          ) : null}
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss"
            className="flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X aria-hidden className="size-4" />
          </button>
        </div>
      </motion.div>

      {/* The sheet is a full-screen overlay: portalled out of the animated strip (a transform would trap `fixed`). */}
      {sheet && result ? createPortal(
        <AnswerSavedSheet
          card={card}
          result={result}
          fetcher={fetcher}
          swiperGuid={swiperGuid}
          claimed={claimed}
          onSaved={() => {
            setCommented(true);
            setSheet(false);
          }}
          onClose={closeSheet}
        />,
        document.body,
      ) : null}
    </>
  );
}
