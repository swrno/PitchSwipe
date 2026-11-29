"use client";

import * as React from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Check, Gift, Heart } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { claimRewardRequest, founderFirstName, rewardClaimLine, sentenceCase, type Fetcher } from "@/features/claims/ui/client";
import { haptic } from "@/shared/lib/feel/haptics";
import type { CardView, SubmitSuccess } from "@/features/swipe/types";
import { ProductTile } from "@/features/swipe/ui/deck-card";
import { ClaimSheet } from "./claim-sheet";

/**
 * The back of the card after a counted yes: "You said yes. Claim <reward>?". Claiming is the conversion this
 * experiment measures, so it gets the whole card instead of a toast that times out. Nothing here goes away by itself:
 * the swiper taps Claim (then the consent sheet shows which verified email is shared, then one more tap) or Skip.
 */
export function ClaimCardBack({
  card,
  result,
  fetcher,
  swiperGuid,
  email,
  verified,
  autoOpen = false,
  onDone,
}: {
  card: CardView;
  result: SubmitSuccess;
  fetcher: Fetcher;
  swiperGuid: string;
  /** Verified email that will be shared; undefined when not signed in. */
  email?: string;
  verified: boolean;
  /** The swiper tapped the reward on the card: show the consent sheet straight away. */
  autoOpen?: boolean;
  /** Leaving this card: `claimed` says whether the reward was claimed. The next idea loads after this. */
  onDone: (claimed: boolean) => void;
}) {
  const reduce = useReducedMotion();
  const founder = founderFirstName(card.ownerName);
  // A sample test has no founder behind it: no reward, and no email is collected.
  const example = card.example === true;
  const [sheet, setSheet] = React.useState(autoOpen && !example);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [claimed, setClaimed] = React.useState(false);
  const primary = React.useRef<HTMLButtonElement>(null);

  // Keyboard users land on the main action; the sheet takes focus itself while it is open.
  React.useEffect(() => {
    if (!sheet) primary.current?.focus({ preventScroll: true });
  }, [sheet, claimed]);

  async function claim() {
    setBusy(true);
    setError(null);
    try {
      await claimRewardRequest(fetcher, { swiperGuid, responseId: result.responseId, token: result.servedToken });
      setClaimed(true);
      haptic("success");
      setSheet(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not claim the reward.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <motion.section
        aria-labelledby="claim-back-title"
        // The card turns over: its back comes round to face the swiper.
        initial={reduce ? { opacity: 0 } : { rotateY: -90, opacity: 0 }}
        animate={reduce ? { opacity: 1 } : { rotateY: 0, opacity: 1 }}
        transition={reduce ? { duration: 0.15 } : { type: "spring", stiffness: 260, damping: 26 }}
        style={{ transformPerspective: 1200 }}
        className="flex min-h-[26rem] flex-col rounded-3xl border border-border bg-card p-5 text-card-foreground shadow-[0_8px_30px_rgba(0,0,0,0.06)] md:min-h-[30rem] md:p-8"
      >
        <header className="flex items-center gap-3.5 md:gap-4" lang="en">
          <ProductTile card={card} />
          <div className="min-w-0">
            <p className="truncate text-xl font-extrabold leading-tight tracking-tight">{card.product.name}</p>
            <p className="truncate text-sm text-muted-foreground">{card.product.category}</p>
          </div>
        </header>

        <div className="flex flex-1 flex-col justify-center py-6 md:py-8" role="status" aria-live="polite">
          <span
            aria-hidden
            className="flex size-14 items-center justify-center rounded-full bg-accent text-accent-foreground md:size-16"
          >
            {claimed || example ? <Check className="size-7" strokeWidth={3} /> : <Heart className="size-7 fill-current" />}
          </span>
          {example ? (
            <h2 id="claim-back-title" className="mt-5 text-2xl font-extrabold leading-[1.15] tracking-tight md:text-3xl" lang="en">
              Example test: there is no reward to claim. Thanks for answering.
            </h2>
          ) : claimed ? (
            <>
              <h2 id="claim-back-title" className="mt-5 text-3xl font-extrabold leading-[1.08] tracking-tight md:text-4xl">
                Reward claimed.
              </h2>
              <p className="mt-3 text-lg text-muted-foreground">
                You are on the {card.product.name} waitlist. {sentenceCase(founder)} will contact you at launch, or before.
              </p>
            </>
          ) : (
            <>
              <h2 id="claim-back-title" className="mt-5 text-3xl font-extrabold leading-[1.08] tracking-tight md:text-4xl">
                You said yes.
                <span className="mt-1 block text-accent" lang={card.lang}>
                  {rewardClaimLine(card.reward)}
                </span>
              </h2>
              <p className="mt-3 text-base text-muted-foreground">
                Your verified email goes to {founder} only if you claim. Skip and nothing is shared.
              </p>
            </>
          )}
          {error && !sheet ? (
            <p role="alert" className="mt-3 text-sm font-semibold text-destructive">
              {error}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-2">
          {example ? (
            <Button ref={primary} size="lg" className="w-full" onClick={() => onDone(false)}>
              Next idea
            </Button>
          ) : claimed ? (
            <Button ref={primary} size="lg" className="w-full" onClick={() => onDone(true)}>
              Next idea
            </Button>
          ) : (
            <>
              <Button ref={primary} size="lg" className="w-full" onClick={() => setSheet(true)}>
                <Gift aria-hidden /> Claim
              </Button>
              <button
                type="button"
                onClick={() => onDone(false)}
                className="inline-flex min-h-11 items-center justify-center rounded-lg px-4 text-sm font-semibold text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                Skip
              </button>
            </>
          )}
        </div>
      </motion.section>

      {sheet && !example ? (
        <ClaimSheet
          card={card}
          email={email}
          verified={verified}
          busy={busy}
          error={error}
          onClaim={() => void claim()}
          onSkip={() => {
            setSheet(false);
            setError(null);
          }}
        />
      ) : null}
    </>
  );
}
