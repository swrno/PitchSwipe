import { NextResponse } from "next/server";

import { readJson, resolveOwnerId } from "@/features/decks/server/owner";
import { limitKey } from "@/shared/lib/ratelimit";
import { shipDeps } from "@/features/assistant/server/server";
import { undoDeck } from "@/features/assistant/ship";
import { FlagsmithNotConfigured, FlagsmithVersioningError } from "@/features/flagsmith/errors";
import { withCardApproval } from "@/features/agent-activity/server/audit";
import { getAgentActivityStore } from "@/features/agent-activity/server/store";

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/decks/[id]/ship/undo (owner only): writes the pre-ship flag state back, which serves the control card
 * to everyone. The experiment stays completed; the test split does not come back.
 * Optional body { agentActionId } (an Ask PitchSwipe undo card's click) only adds an audit entry when it is this
 * user's still-open undo proposal for this test; without it, or with anyone else's, the undo runs exactly as before.
 */
export async function POST(request: Request, { params }: Ctx) {
  const who = await resolveOwnerId(request);
  if ("response" in who) return who.response;
  const limited = limitKey(`ship-undo:${who.ownerId}`, { limit: 10, windowMs: 60_000 });
  if (limited) return limited;
  const body = (await readJson(request)) as { agentActionId?: unknown } | null;
  try {
    const deckId = (await params).id;
    const undo = async () => undoDeck(await shipDeps(), { ownerId: who.ownerId, deckId });
    const result = await withCardApproval(getAgentActivityStore(), { agentActionId: body?.agentActionId, userId: who.ownerId, deckId, tool: "propose_undo" }, undo, () => "Switched back to the control card.");
    return result.ok
      ? NextResponse.json(result.value)
      : NextResponse.json({ error: result.error }, { status: result.status });
  } catch (error) {
    if (error instanceof FlagsmithNotConfigured) {
      return NextResponse.json({ error: "Flagsmith is not configured on the server." }, { status: 503 });
    }
    // v2 feature versioning refuses direct feature-state writes: retrying cannot help, so say what to change.
    if (error instanceof FlagsmithVersioningError || (error as { code?: unknown })?.code === "FLAGSMITH_V2_VERSIONING") {
      return NextResponse.json({ error: (error as Error).message }, { status: 409 });
    }
    console.error("undo failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "Could not switch back. Try again." }, { status: 502 });
  }
}
