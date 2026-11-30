import { NextResponse } from "next/server";

import { readJson, resolveOwnerId } from "@/features/decks/server/owner";
import { limitKey } from "@/shared/lib/ratelimit";
import { shipDeps } from "@/features/assistant/server/server";
import { getReview, shipDeck, type Outcome } from "@/features/assistant/ship";
import { FlagsmithNotConfigured } from "@/features/flagsmith/errors";
import { withCardApproval } from "@/features/agent-activity/server/audit";
import { getAgentActivityStore } from "@/features/agent-activity/server/store";

type Ctx = { params: Promise<{ id: string }> };
const NO_STORE = { "cache-control": "no-store" };

function send<T>(result: Outcome<T>) {
  return result.ok
    ? NextResponse.json(result.value, { headers: NO_STORE })
    : NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE });
}

/** GET /api/decks/[id]/ship: data for the review sheet (read only, owner only). */
export async function GET(request: Request, { params }: Ctx) {
  const who = await resolveOwnerId(request);
  if ("response" in who) return who.response;
  try {
    return send(await getReview(await shipDeps(), who.ownerId, (await params).id));
  } catch (error) {
    console.error("ship review failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "Could not load the review. Try again." }, { status: 500, headers: NO_STORE });
  }
}

/**
 * POST /api/decks/[id]/ship  body { approve: true, winnerKey?, agentActionId? }
 * The only way a winner is shipped: the signed-in owner must send explicit approval.
 * Re-checks Flagsmith's decision, completes the experiment, sets weights 100/0, logs events.
 * `agentActionId` (sent by an Ask PitchSwipe proposal card's Approve click) only adds an audit entry: when it is this
 * user's ship proposal for this test and `winnerKey` is that proposal's winner, the click is recorded as approved with
 * the ship's Flagsmith calls. Without it, or with anyone else's, the ship runs exactly as before.
 */
export async function POST(request: Request, { params }: Ctx) {
  const who = await resolveOwnerId(request);
  if ("response" in who) return who.response;
  const limited = limitKey(`ship:${who.ownerId}`, { limit: 10, windowMs: 60_000 }, NO_STORE);
  if (limited) return limited;
  const body = (await readJson(request)) as { approve?: unknown; winnerKey?: unknown; agentActionId?: unknown } | null;
  try {
    const deckId = (await params).id;
    const ship = async () =>
      shipDeck(await shipDeps(), {
        ownerId: who.ownerId,
        deckId,
        approve: body?.approve,
        winnerKey: body?.winnerKey,
      });
    // Only an explicit approval can mark the proposal approved; shipDeck still refuses anything else with 400.
    const agentActionId = body?.approve === true ? body.agentActionId : undefined;
    const audit = { agentActionId, userId: who.ownerId, deckId, tool: "propose_ship" as const, winnerKey: body?.winnerKey };
    return send(await withCardApproval(getAgentActivityStore(), audit, ship, (v) => v.headline));
  } catch (error) {
    if (error instanceof FlagsmithNotConfigured) {
      return NextResponse.json({ error: "Flagsmith is not configured on the server, so nothing was shipped." }, { status: 503, headers: NO_STORE });
    }
    console.error("ship failed", error instanceof Error ? error.message : error);
    return NextResponse.json({ error: "Shipping failed. Check Results, then try again." }, { status: 502, headers: NO_STORE });
  }
}
