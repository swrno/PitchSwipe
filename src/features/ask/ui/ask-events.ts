/**
 * Opening the Ask panel from another part of the app (client-safe). A page dispatches ASK_OPEN_EVENT with a prompt and
 * the test it is about; AskFab opens the panel and the panel sends that prompt once, with the test as an @mention.
 * The server re-checks the mentioned id against the signed-in user's access, as it does for a picked mention.
 */
export const ASK_OPEN_EVENT = "pitchswipe:ask-open";

export interface AskOpenRequest {
  prompt: string;
  mention: { kind: "test"; id: string; label: string };
}

const MAX_PROMPT = 500;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

const labelOf = (label: string) => label.replace(/\s+/g, " ").trim().slice(0, 80) || "this test";

/** The message "Ask PitchSwipe to review" sends: the agent answers it with propose_ship for that test. */
export function reviewRequest(test: { deckId: string; label: string }): AskOpenRequest {
  const label = labelOf(test.label);
  return {
    prompt: `Review @${label} and propose shipping its winner if Flagsmith says it is decided.`,
    mention: { kind: "test", id: test.deckId, label },
  };
}

/** The message an out-of-date undo card sends to check again: the agent answers it with propose_undo for that test. */
export function undoReviewRequest(test: { deckId: string; label: string }): AskOpenRequest {
  const label = labelOf(test.label);
  return {
    prompt: `Propose to undo the ship of @${label} if it is still shipped.`,
    mention: { kind: "test", id: test.deckId, label },
  };
}

/** The event's detail when it is a well-formed request, else null (anything else on the event is ignored). */
export function readAskOpen(detail: unknown): AskOpenRequest | null {
  const d = detail as { prompt?: unknown; mention?: { kind?: unknown; id?: unknown; label?: unknown } } | null;
  if (!d || typeof d.prompt !== "string" || !d.prompt.trim() || d.prompt.length > MAX_PROMPT) return null;
  const m = d.mention;
  if (!m || m.kind !== "test" || typeof m.id !== "string" || !ID.test(m.id) || typeof m.label !== "string") return null;
  return { prompt: d.prompt.trim(), mention: { kind: "test", id: m.id, label: m.label.slice(0, 80) } };
}

/** Opens the Ask panel and sends the request once. No-op outside the browser. */
export function openAsk(request: AskOpenRequest): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(ASK_OPEN_EVENT, { detail: request }));
}

/**
 * Fired after a ship or an undo from an approval card succeeds, so screens that fetch their own data on the client
 * (the "Test decided" card on My decks) load again instead of waiting for their next poll.
 */
export const SHIP_CHANGED_EVENT = "pitchswipe:ship-changed";

export function notifyShipChanged(deckId: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(SHIP_CHANGED_EVENT, { detail: { deckId } }));
}
