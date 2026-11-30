/**
 * Agent activity: the audit log of what Ask PitchSwipe proposed, what the founder answered, and what each approved step
 * did on Flagsmith. Client-safe types only. Every number in these views is read from the logs (agentActions,
 * watcherRuns, assistantEvents) or measured on a real Flagsmith call; a value that was not recorded is null.
 */
import type { AgentActionStatus } from "@/types";

export type { AgentActionStatus };

/** One recorded Flagsmith HTTP call (endpoint keys redacted). */
export interface FlagsmithCallView {
  method: string;
  endpoint: string;
  /** HTTP status, or 0 when no response came back. */
  status: number;
  ms: number;
  at: string;
}

export interface AgentActionResult {
  ok: boolean;
  summary?: string;
  error?: string;
}

/** A stored audit row, as the store returns it (dates as ISO strings). */
export interface AgentActionRow {
  id: string;
  userId: string;
  deckId: string | null;
  tool: string;
  callId: string | null;
  args: Record<string, unknown>;
  status: AgentActionStatus;
  proposedAt: string | null;
  approvedAt: string | null;
  rejectedAt: string | null;
  result: AgentActionResult | null;
  flagsmithCalls: FlagsmithCallView[];
  /** Calls the step made after the recorder's list was full: counted, not listed (0 when none). */
  flagsmithCallsDropped: number;
  /** Sum of the listed calls' ms; null until the approved step finished, and when some calls were not listed. */
  flagsmithMs: number | null;
  /** Approval to done; null until the approved step finished. */
  totalMs: number | null;
  /**
   * Set on a later answer to the same ship or undo card (Approve after "Not now", or again after a failed try): the
   * id of the card's first row. Such a row is not a new proposal.
   */
  followsId: string | null;
  createdAt: string;
}

/** A row for the Agent activity page: the stored row plus the test's name when it is one of the founder's tests. */
export interface AgentActionView extends AgentActionRow {
  testLabel: string | null;
}

export interface AgentTotals {
  /** Every action the agent proposed (all rows but later answers to the same card). */
  proposed: number;
  approved: number;
  rejected: number;
  /** Still waiting for an answer (status "proposed"). */
  open: number;
  /** Flagsmith calls the approved steps made (listed and counted-only). */
  flagsmithCalls: number;
  /** Median approval-to-done time over the rows that have one; null when none has. */
  medianTotalMs: number | null;
  /** How many rows the median is over. */
  timed: number;
}

export interface WatcherStats {
  /** Watcher runs that started in the last 24 hours (all tests, the watcher is one job). */
  runs24h: number;
  /** When the first logged watcher run started (null: none logged yet). Runs before it were never logged, so a count
   * over a window that starts earlier would be short. */
  logStartedAt: string | null;
  /** "checked" events for the founder's own and co-founded tests in the last 24 hours. */
  checks24h: number;
  /** Distinct tests among those checks. */
  testsChecked24h: number;
}

/* Measured --------------------------------------------------------------------------------------------------------- */

/** The assistantEvents types the decided-to-shipped measure reads. */
export type ShipEventType = "decided" | "shipped" | "undone";

/** One "decided", "shipped" or "undone" assistant event of a test, as the store returns it. */
export interface ShipEventRow {
  deckId: string;
  type: ShipEventType;
  /** The event's createdAt (ISO). */
  at: string;
}

/** One approved publish_test that finished with a successful result: its recorded calls and approval-to-done time. */
export interface PublishMeasure {
  id: string;
  /** When it was approved (ISO); null when no approval time was recorded (the page then shows none). */
  at: string | null;
  /** Flagsmith calls the step made (listed and counted-only). */
  calls: number;
  totalMs: number;
}

/** Medians over the publishes measured (only when there are 2 or more). */
export interface PublishMedian {
  calls: number;
  totalMs: number;
  /** How many publishes the medians are over. */
  over: number;
}

/**
 * A test whose ship stands: its first "decided" event before the ship, and the "shipped" event itself (after a ship,
 * an undo and a ship again, the ship that stands).
 */
export interface DecidedToShipped {
  deckId: string;
  /** "Mess Menu Daily · Headline test" */
  label: string;
  decidedAt: string;
  shippedAt: string;
  ms: number;
}

/** A ship approved on Ask PitchSwipe's card that finished with a successful result. */
export interface CardShipMeasure {
  id: string;
  deckId: string | null;
  /** The test's name, or null when it is not one of the founder's tests any more. */
  label: string | null;
  /** When it was approved (ISO); null when no approval time was recorded (the page then shows none). */
  at: string | null;
  totalMs: number;
}

/** The "Measured" section: only times and counts read from the logs, never an estimate. An empty list shows nothing. */
export interface MeasuredView {
  /** Newest first. */
  publishes: PublishMeasure[];
  /** Null when fewer than 2 publishes were measured. */
  publishMedian: PublishMedian | null;
  /** Newest ship first. */
  decidedToShipped: DecidedToShipped[];
  /** Newest first. */
  cardShips: CardShipMeasure[];
}

/** GET /api/agent-actions. */
export interface AgentActivityView {
  actions: AgentActionView[];
  /** Totals over `actions` (the newest `limit` rows). */
  totals: AgentTotals;
  watcher: WatcherStats;
  /**
   * Publishes and card ships from `actions` (so only the newest `limit` rows); decided to shipped from every assistant
   * event of the founder's tests.
   */
  measured: MeasuredView;
  limit: number;
  /** When the server read the logs (ISO). */
  readAt: string;
}

/** One watcher run row, as the cron route writes it. */
export interface WatcherRunRow {
  startedAt: string;
  finishedAt: string;
  ms: number;
  /** Watchable decks this run; absent when the run failed before listing them. */
  decks?: number;
  checked: number;
  decided: number;
  errors: number;
  failed: boolean;
}
