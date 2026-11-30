/**
 * Shapes for "Ask your results" (WP13, spec 05 section 6.7). Client-safe: aggregates and comment
 * text only, never names, raw IPs, emails or audio URLs.
 */
import type { FlagsmithExperimentResults } from "@/types";
import type { ResultsPayload } from "@/features/results/types";

/** The model's component spec: it points at a tool result, code fills every number. */
export interface ComponentSpec {
  component: string;
  /** Tool step id, e.g. "get_segments#1". */
  source?: string;
  /** Row label or card key to emphasise. */
  highlight?: string;
  /** commentQuotes: comment ids from the get_comments result. */
  pick?: string[];
  /** insightCard: wording with {fact.key} placeholders. */
  text?: string;
}

export const SEGMENT_BY_NAMES = ["state", "source", "interest", "target"] as const;

export const COMPONENT_NAMES = [
  "statRow",
  "barList",
  "demandCurve",
  "commentQuotes",
  "insightCard",
  "deckDraft",
  "reviewAndShip",
] as const;
export type ComponentName = (typeof COMPONENT_NAMES)[number];

export interface BarRow {
  label: string;
  /** "22%" */
  valueText: string;
  /** "9 of 41" */
  countText: string;
  /** 0 to 1, bar width. */
  fraction: number;
  highlight: boolean;
}

export type RenderedComponent =
  | { kind: "statRow"; items: { label: string; value: string }[] }
  | { kind: "barList"; title: string; subtitle: string; rows: BarRow[]; footnote: string | null }
  | { kind: "commentQuotes"; quotes: { id: string; text: string; meta: string; voice: boolean }[] }
  | { kind: "insightCard"; tag: string; tagLabel: string; text: string; sourceLine: string }
  | { kind: "deckDraft"; title: string; chips: string[]; published: false }
  | { kind: "reviewAndShip"; deckId: string; label: string; text: string }
  | KpiRowCard
  | ProductListCard
  | TestTableCard
  | ComparisonCard
  | PageLinkCard
  | DoneCard
  | ShipProposalCard
  | UndoProposalCard;

/** One card of a test on a ship proposal. Every value is display text made by code from Flagsmith's own numbers; null = not reported. */
export interface ProposalCardRow {
  key: string;
  /** "Headline B" */
  label: string;
  text: string;
  isWinner: boolean;
  isControl: boolean;
  /** Flagsmith chance to beat the control, "96%". Null for the control (it cannot beat itself) or when Flagsmith sent none. */
  chance: string | null;
  /** Flagsmith identities on this card, "85". */
  swipers: string | null;
  /** Lift vs the control as Flagsmith reports it, "+12.0%". */
  lift: string | null;
  /** Its credible interval, "-3.1% to +25.0%". */
  liftRange: string | null;
}

/**
 * The approval card the propose_ship tool returns. It changes nothing: only a click on its Approve button calls the
 * ship route (POST /api/decks/[id]/ship with approve: true), which re-reads Flagsmith before it ships.
 */
export interface ShipProposalCard {
  kind: "shipProposal";
  deckId: string;
  productName: string;
  /** "Headline test" */
  title: string;
  flagName: string;
  decided: boolean;
  alreadyShipped: boolean;
  /** Decided and not shipped yet: only then the card offers Approve. */
  canShip: boolean;
  winnerKey: string | null;
  winnerText: string | null;
  headline: string;
  /** "From Flagsmith experiment deck_x · 256 valid swipers" (the total is valid swipers in PitchSwipe's logs). */
  fromLine: string;
  /** When PitchSwipe read Flagsmith for this card (ISO). The card offers Approve only while this is recent. */
  readAt: string;
  cards: ProposalCardRow[];
  /**
   * Sample-ratio check on the split, from the same Flagsmith read. Null when it did not run (too few exposures) or no
   * results came back: the card then says nothing about it rather than claim a check that never happened.
   */
  srm: { ok: boolean; text: string } | null;
  /** What shipping does, in order (decided only). */
  changes: string[];
  /** Why nothing can ship yet (not decided, or already shipped). */
  reasons: string[];
  /** "Approve and ship B" */
  confirmLabel: string;
  /** The audit row of this proposal (agent-activity). Sent back with the Approve click; the ship route checks it is the user's own. */
  agentActionId?: string;
}

/** The approval card the propose_undo tool returns. Only a click on "Undo ship" calls POST /api/decks/[id]/ship/undo. */
export interface UndoProposalCard {
  kind: "undoProposal";
  deckId: string;
  productName: string;
  title: string;
  flagName: string;
  /** Shipped and not undone yet: only then the card offers Undo. */
  canUndo: boolean;
  winnerKey: string | null;
  controlKey: string;
  /** "Headline A" */
  controlLabel: string;
  headline: string;
  /** "Approved by Arjun Sen at 14:05" */
  approvedLine: string | null;
  /** When PitchSwipe read the ship record for this card (ISO). The card offers Undo only while this is recent. */
  readAt: string;
  changes: string[];
  reasons: string[];
  confirmLabel: string;
  /** The audit row of this proposal (agent-activity). Sent back with the Undo click; the undo route checks it is the user's own. */
  agentActionId?: string;
}

/** Cards the account tools return. Every number is already display text made by code from tool data. */
export interface KpiRowCard {
  kind: "kpiRow";
  items: { label: string; value: string; hint?: string }[];
}
export interface ProductListCard {
  kind: "productList";
  items: { id: string; name: string; href: string; role: "owner" | "cofounder"; tests: string; live: string; swipers: string; waitlist: string }[];
  more: string | null;
}
export interface TestTableCard {
  kind: "testTable";
  rows: { id: string; product: string; variable: string; status: string; tone: string; swipers: string; waitlist: string; href: string }[];
  more: string | null;
}
export interface ComparisonCard {
  kind: "comparison";
  title: string;
  rows: { label: string; valueText: string; countText: string; fraction: number; winner: boolean }[];
  footnote: string | null;
}
export interface PageLinkCard {
  kind: "pageLink";
  title: string;
  description: string;
  href: string;
}
export interface DoneCard {
  kind: "done";
  title: string;
  text: string;
  href: string;
  linkLabel: string;
  /** A one-time link only the user may copy (an invite link). Never sent to the model, never saved. */
  copyText?: string;
}

export interface ChatStep {
  id: string;
  tool: string;
  /** "Looked up results by state" */
  summary: string;
  /** get_segments(deck="voice-khata-headline", by="state") */
  call: string;
  ok: boolean;
}

export interface AskAnswer {
  text: string;
  steps: ChatStep[];
  components: RenderedComponent[];
  /** Plain-words notes meant for the user. Internal trace lines (hid / skipped) never go here: they go to the server dev log. */
  notes: string[];
  provider: string;
  model: string;
}

export interface HistoryTurn {
  role: "user" | "assistant";
  text: string;
}

export interface AskRequest {
  question: string;
  history?: HistoryTurn[];
}

export interface CommentRow {
  id: string;
  cardKey: string;
  cardLabel: string;
  text: string;
  kind: "typed" | "voice";
  /** Voice notes: spoken language, "Hindi". */
  language?: string;
  seconds?: number;
  state?: string;
  role?: string;
}

export interface DeckInContext {
  id: string;
  label: string;
  payload: ResultsPayload;
}

/** Everything the tools read. Built per request for one owner; tools can reach only these decks. */
export interface AskToolCtx {
  currentDeckId: string;
  productName: string;
  decks: Record<string, DeckInContext>;
  comments(deckId: string): Promise<CommentRow[]>;
  experiment(deckId: string): Promise<FlagsmithExperimentResults | null>;
}

/** Header line numbers: "4 decks · 612 swipes · updated 2 min ago". */
export type AskHeader = {
  productName: string;
  decks: number;
  swipers: number;
  /** "swipes": the sum of counted swipes across decks (the same person can be counted once per deck). */
  swipersLabel: "swipes";
  updated: string | null;
};
