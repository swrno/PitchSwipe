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
  /** "checked" events for the founder's own and co-founded tests in the last 24 hours. */
  checks24h: number;
  /** Distinct tests among those checks. */
  testsChecked24h: number;
}

/** GET /api/agent-actions. */
export interface AgentActivityView {
  actions: AgentActionView[];
  /** Totals over `actions` (the newest `limit` rows). */
  totals: AgentTotals;
  watcher: WatcherStats;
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
