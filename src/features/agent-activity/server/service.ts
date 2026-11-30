/**
 * The Agent activity view (server only): the signed-in user's own audit rows, newest first, with totals over those
 * rows, and the watcher's last 24 hours. Every number comes from agentActions, watcherRuns or assistantEvents.
 */
import { agentTotals } from "../rules";
import type { AgentActivityView } from "../types";
import type { AgentActivityStore } from "./store";

/** The page lists at most this many actions, and its totals cover exactly those. */
export const ACTIVITY_LIMIT = 100;
export const DAY_MS = 24 * 60 * 60 * 1000;

export interface ActivityDeps {
  store: AgentActivityStore;
  /** The user's own and co-founded tests (decks), with a name to show. */
  tests(userId: string): Promise<{ id: string; label: string }[]>;
  now?: () => Date;
}

export async function loadAgentActivity(deps: ActivityDeps, userId: string): Promise<AgentActivityView> {
  const now = deps.now?.() ?? new Date();
  const since = new Date(now.getTime() - DAY_MS);
  const [rows, tests, runs24h] = await Promise.all([deps.store.list(userId, ACTIVITY_LIMIT), deps.tests(userId), deps.store.countWatcherRuns(since)]);
  const checks = await deps.store.countChecks(
    tests.map((t) => t.id),
    since,
  );
  const labels = new Map(tests.map((t) => [t.id, t.label]));
  // The store already filters by user; this keeps any row of someone else off the page whatever a store returns.
  const actions = rows
    .filter((r) => r.userId === userId)
    .slice(0, ACTIVITY_LIMIT)
    .map((r) => ({ ...r, testLabel: r.deckId ? (labels.get(r.deckId) ?? null) : null }));
  return {
    actions,
    totals: agentTotals(actions),
    watcher: { runs24h, checks24h: checks.checks, testsChecked24h: checks.tests },
    limit: ACTIVITY_LIMIT,
    readAt: now.toISOString(),
  };
}

/** The app's wiring: the MongoDB log and the user's tests from the decks store ("Mess Menu Headline test"). */
export async function activityDeps(store: AgentActivityStore): Promise<ActivityDeps> {
  const { getStore } = await import("@/features/decks/server/store");
  const { deckTitle } = await import("@/features/results/cards");
  return {
    store,
    async tests(userId) {
      const decks = await getStore();
      const [products, list] = await Promise.all([decks.listProducts(userId), decks.listDecks(userId)]);
      const names = new Map(products.map((p) => [p.id, p.name]));
      return list.map((d) => ({ id: d._id, label: [names.get(d.productId), deckTitle(d.variable)].filter(Boolean).join(" ") }));
    },
  };
}
