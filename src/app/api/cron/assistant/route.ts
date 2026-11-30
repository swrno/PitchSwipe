import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";

import { watcherDeps } from "@/features/assistant/server/server";
import { runWatcher } from "@/features/assistant/server/watcher";
import { runAndLogWatcher } from "@/features/agent-activity/server/audit";
import { getAgentActivityStore } from "@/features/agent-activity/server/store";

export const dynamic = "force-dynamic";

function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false; // closed by default: no secret, no watcher
  const given = request.headers.get("authorization") ?? "";
  const want = `Bearer ${secret}`;
  const a = Buffer.from(given);
  const b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * GET or POST /api/cron/assistant (every 5 minutes, header `Authorization: Bearer $CRON_SECRET`).
 * Checks live decks, records assistantEvents, raises or withdraws "Test decided" alerts.
 * It never ships, stops or changes a test or a flag.
 * Each run also writes one watcherRuns row (time, decks, checks, alerts raised, errors) for the Agent activity page;
 * a failed log write never fails the run.
 */
async function handle(request: Request) {
  if (!process.env.CRON_SECRET) {
    return NextResponse.json({ error: "CRON_SECRET is not set." }, { status: 503 });
  }
  if (!authorized(request)) return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  try {
    const outcomes = await runAndLogWatcher(watcherDeps(), runWatcher, { save: async (row) => getAgentActivityStore()?.addWatcherRun(row) });
    return NextResponse.json({ checked: outcomes.length, outcomes }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.error("assistant cron failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "The watcher failed." }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
