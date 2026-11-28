"use client";

import * as React from "react";
import { Check, Flag, Loader2 } from "lucide-react";
import { cn } from "@/shared/lib/utils";

/**
 * The steps the publish call runs on the server, in order (see src/features/flagsmith/README.md, "1. Publish"). The
 * publish route answers once, at the end, and does not stream, so this list cannot be driven by the server step by
 * step. It advances on a timer instead and HOLDS on its last step until the response arrives: it never shows a step as
 * done before the server has answered, and when the answer comes, `outcome` says what really happened.
 */
export const PUBLISH_STEPS = [
  { label: "Saving your cards", detail: "Checking every field and locking the versions." },
  { label: "Creating the Flagsmith flag", detail: "One flag, with one option per version." },
  { label: "Adding the metrics", detail: "Reward claims and positive answers." },
  { label: "Creating the experiment", detail: "Flagsmith will split swipers across your versions." },
  { label: "Starting the experiment", detail: "Nearly there. This is the slowest step." },
] as const;

/** Seconds after the click at which each step is shown as started. The last step stays until the server responds. */
const STEP_AT_S = [0, 1.2, 3.5, 6, 9];

/** Index of the step in progress: starts at 0 on mount and advances with time. */
function useStepOnTimer(): number {
  const [step, setStep] = React.useState(0);
  React.useEffect(() => {
    const timers = STEP_AT_S.map((s, i) => window.setTimeout(() => setStep(i), s * 1000));
    return () => timers.forEach(window.clearTimeout);
  }, []);
  return step;
}

/** What the server reported once it answered. */
export interface PublishOutcome {
  /** True when a Flagsmith experiment is running for the test. */
  onFlagsmith: boolean;
  flagName?: string;
  /** The safe reason Flagsmith was not used, when it was not. */
  flagsmithError?: string;
}

/** Mount it when publishing starts and unmount it when the flow ends. */
export function PublishProgress({ outcome }: { outcome?: PublishOutcome }) {
  const step = useStepOnTimer();
  const done = outcome !== undefined;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/85 p-4 backdrop-blur-sm" role="status" aria-live="polite" aria-busy={!done}>
      <div className="w-full max-w-md space-y-4 rounded-2xl border border-border bg-card p-6">
        <p className="flex items-center gap-2 font-semibold">
          <Flag aria-hidden className="size-5 text-accent" /> Setting up your test on Flagsmith
        </p>
        <ol className="space-y-3">
          {PUBLISH_STEPS.map((s, i) => {
            const state = done ? "done" : i < step ? "done" : i === step ? "active" : "todo";
            return (
              <li key={s.label} className={cn("flex items-start gap-3", state === "todo" && "text-muted-foreground")}>
                <span
                  aria-hidden
                  className={cn(
                    "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full",
                    state === "done" ? "bg-accent text-accent-foreground" : "border border-border",
                  )}
                >
                  {state === "done" ? <Check className="size-3" strokeWidth={3} /> : state === "active" ? <Loader2 className="size-3 animate-spin" /> : null}
                </span>
                <span>
                  <span className="block font-medium">{s.label}{state === "active" ? "…" : ""}</span>
                  {state === "active" ? <span className="block text-sm text-muted-foreground">{s.detail}</span> : null}
                </span>
              </li>
            );
          })}
        </ol>
        {done ? (
          <p className="text-sm text-muted-foreground">
            {outcome.onFlagsmith
              ? `Done. Flagsmith experiment running${outcome.flagName ? ` on flag ${outcome.flagName}` : ""}.`
              : `Your test is live, but it is not running on Flagsmith${outcome.flagsmithError ? ` (${outcome.flagsmithError})` : ""}. It uses a local split and will not call a winner.`}
          </p>
        ) : (
          <p className="text-sm text-muted-foreground">This usually takes 8 to 18 seconds. Please keep this page open.</p>
        )}
      </div>
    </div>
  );
}
