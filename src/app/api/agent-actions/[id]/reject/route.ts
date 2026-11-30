import { NextResponse } from "next/server";

import { resolveOwnerId } from "@/features/decks/server/owner";
import { limitKey } from "@/shared/lib/ratelimit";
import { rejectCardProposal } from "@/features/agent-activity/server/audit";
import { getAgentActivityStore } from "@/features/agent-activity/server/store";
import { notConfiguredResponse } from "@/shared/lib/not-configured";

type Ctx = { params: Promise<{ id: string }> };
const NO_STORE = { "cache-control": "no-store" };

/**
 * POST /api/agent-actions/[id]/reject (signed-in founder): "Not now" on an Ask PitchSwipe ship or undo proposal card.
 * Marks that proposal "rejected" in the audit log, only when it is the caller's own and still open. It changes nothing
 * else: no test, flag or experiment.
 */
export async function POST(request: Request, { params }: Ctx) {
  const who = await resolveOwnerId(request);
  if ("response" in who) return who.response;
  const limited = limitKey(`agent-reject:${who.ownerId}`, { limit: 30, windowMs: 60_000 }, NO_STORE);
  if (limited) return limited;
  const store = getAgentActivityStore();
  if (!store) return notConfiguredResponse();
  try {
    const result = await rejectCardProposal(store, who.ownerId, (await params).id);
    return result.ok
      ? NextResponse.json(result.value, { headers: NO_STORE })
      : NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE });
  } catch (error) {
    console.error("agent reject failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "Could not save that. Try again." }, { status: 500, headers: NO_STORE });
  }
}
