/**
 * The line an action's confirmation card shows once the action will not run (pure, client-safe, tested with node:test).
 *  - The user pressed Cancel: "Cancelled. Nothing was changed."
 *  - The user pressed Approve and the server then refused the call (for example write actions were switched off in
 *    Flagsmith in between). The SDK sends only `tool-output-denied`, with no reason, so the part keeps the user's
 *    `approved: true`: "Not done. Nothing was changed." The chat text says why.
 */
export const CANCELLED_LINE = "Cancelled. Nothing was changed.";
export const NOT_DONE_LINE = "Not done. Nothing was changed.";

export interface ActionPartLike {
  state?: string;
  approval?: { approved?: boolean };
}

/** The not-done line for this part, or null while the action can still run or has a result. */
export function notDoneLine(part: ActionPartLike): string | null {
  if (part.state === "approval-responded" && part.approval?.approved === false) return CANCELLED_LINE;
  if (part.state !== "output-denied") return null;
  return part.approval?.approved === true ? NOT_DONE_LINE : CANCELLED_LINE;
}
