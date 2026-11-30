import { NextResponse } from "next/server";

import { resolveOwnerId } from "@/features/decks/server/owner";
import { getAgentActivityStore } from "@/features/agent-activity/server/store";
import { activityDeps, loadAgentActivity } from "@/features/agent-activity/server/service";
import { notConfiguredResponse } from "@/shared/lib/not-configured";

export const dynamic = "force-dynamic";

const NO_STORE = { "cache-control": "no-store" };

/**
 * GET /api/agent-actions (signed-in founder): their own Ask PitchSwipe audit rows, newest first (at most 100), totals
 * over those rows, the watcher's last 24 hours, and the measured times (publishes, decided to shipped, card ships).
 * Every number is read from the logs; nothing is estimated.
 */
export async function GET(request: Request) {
  const who = await resolveOwnerId(request);
  if ("response" in who) return who.response;
  const store = getAgentActivityStore();
  if (!store) return notConfiguredResponse();
  try {
    return NextResponse.json(await loadAgentActivity(await activityDeps(store), who.ownerId), { headers: NO_STORE });
  } catch (error) {
    console.error("agent activity failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "Could not load the agent activity. Try again." }, { status: 500, headers: NO_STORE });
  }
}
