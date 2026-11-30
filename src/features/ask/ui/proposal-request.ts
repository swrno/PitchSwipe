/**
 * The requests a ship or undo approval card may send (pure, client-safe). A request exists only for a real click:
 * the builder needs the click event the browser created for the user (`isTrusted`), so no render, no effect, no model
 * output and no script-made click can produce one. The routes then check the signed-in owner (and the ship route
 * re-reads Flagsmith).
 *
 * Cards come back from saved chats with the numbers they were proposed with, so a card offers its button only while
 * it is fresh (isFresh), and a ship card re-checks the review route, read only, inside the click before it posts
 * (shipStaleReason). An out-of-date card asks again instead.
 *
 * A card with an audit id (agentActionId, agent-activity) sends it with the click, so the route can mark that proposal
 * approved; "Not now" turns it down through POST /api/agent-actions/[id]/reject, also only for a real click.
 */
import type { ReviewView } from "@/features/assistant/types";

import type { ShipProposalCard, UndoProposalCard } from "../types";

/** The parts of a DOM click event the builder checks (React's `event.nativeEvent`). */
export interface UserClick {
  type: string;
  isTrusted: boolean;
}

export interface ProposalRequest {
  method: "POST";
  url: string;
  body?: { approve: true; winnerKey: string; agentActionId?: string } | { agentActionId: string };
}

/** Same path as the ship dialog's deckApi (src/features/assistant/ui/api.ts). GET on it is the read-only review. */
export const shipUrl = (deckId: string) => `/api/decks/${encodeURIComponent(deckId)}/ship`;

/** How long a card's Flagsmith numbers count as current. Older cards (or cards with no read time) ask again. */
export const PROPOSAL_FRESH_MS = 10 * 60_000;

/**
 * Whether a card read at `readAt` (server time, ISO) is still fresh at `now` (browser time, ms). A read time slightly
 * in the future (clock skew between server and browser) counts as fresh; a missing or broken one does not.
 */
export function isFresh(readAt: string | null | undefined, now: number): boolean {
  const at = typeof readAt === "string" ? Date.parse(readAt) : Number.NaN;
  return Number.isFinite(at) && now - at <= PROPOSAL_FRESH_MS;
}

/**
 * Why a ship card may no longer post, given the review route's answer read just now inside the click; null when it
 * may. It must still be decided, not already shipped, and name the same winner the founder is approving.
 */
export function shipStaleReason(card: Pick<ShipProposalCard, "winnerKey">, review: Pick<ReviewView, "decided" | "alreadyShipped" | "winnerKey">): string | null {
  if (review.alreadyShipped) return "This test is already shipped.";
  if (!review.decided || !review.winnerKey) return "Flagsmith no longer reports this test as decided.";
  if (review.winnerKey !== card.winnerKey) return `Flagsmith now reports ${review.winnerKey} as the winner, not ${card.winnerKey ?? "the card's pick"}.`;
  return null;
}

const isUserClick = (click: UserClick | null | undefined): boolean => !!click && click.type === "click" && click.isTrusted === true;

/** POST /api/decks/[id]/ship with { approve: true, winnerKey } — only for a user's click on a card that can ship. */
export function shipRequestFor(card: Pick<ShipProposalCard, "kind" | "deckId" | "canShip" | "winnerKey" | "agentActionId">, click: UserClick | null | undefined): ProposalRequest | null {
  if (!isUserClick(click)) return null;
  if (card.kind !== "shipProposal" || !card.canShip || !card.winnerKey || !card.deckId) return null;
  const audit = card.agentActionId ? { agentActionId: card.agentActionId } : {};
  return { method: "POST", url: shipUrl(card.deckId), body: { approve: true, winnerKey: card.winnerKey, ...audit } };
}

/** POST /api/decks/[id]/ship/undo — only for a user's click on a card that can undo. */
export function undoRequestFor(card: Pick<UndoProposalCard, "kind" | "deckId" | "canUndo" | "agentActionId">, click: UserClick | null | undefined): ProposalRequest | null {
  if (!isUserClick(click)) return null;
  if (card.kind !== "undoProposal" || !card.canUndo || !card.deckId) return null;
  return { method: "POST", url: `${shipUrl(card.deckId)}/undo`, ...(card.agentActionId ? { body: { agentActionId: card.agentActionId } } : {}) };
}

/**
 * POST /api/agent-actions/[id]/reject — "Not now" on a card that could ship or undo and has an audit id, only for a
 * user's click. It only marks the proposal turned down; it changes no test or flag.
 */
export function rejectRequestFor(
  card: { kind: ShipProposalCard["kind"] | UndoProposalCard["kind"]; agentActionId?: string; canShip?: boolean; canUndo?: boolean },
  click: UserClick | null | undefined,
): ProposalRequest | null {
  if (!isUserClick(click) || !card.agentActionId) return null;
  const open = card.kind === "shipProposal" ? card.canShip === true : card.kind === "undoProposal" ? card.canUndo === true : false;
  if (!open) return null;
  return { method: "POST", url: `/api/agent-actions/${encodeURIComponent(card.agentActionId)}/reject` };
}
