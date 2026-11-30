// Ask PitchSwipe and the agent audit log (src/features/agent-activity): approval requests write a "proposed" row,
// an approved run records the action's own Flagsmith calls, a declined approval marks the row rejected, and a real ship
// or undo proposal carries its row id on the card (never to the model). Fakes and in-memory stores only.
// Run: npm test -- ask
import assert from "node:assert/strict";
import { describe, it } from "node:test";

delete process.env.MONGODB_URI;
delete process.env.GROQ_API_KEY;
delete process.env.LLM_API_KEY;
delete process.env.NEXT_PUBLIC_FLAGSMITH_ENV_KEY;

const { createMemoryStore } = await import("@/features/decks/server/store-memory");
const { setStoreForTests } = await import("@/features/decks/server/store");
const svc = await import("@/features/decks/server/service");
const { createMemoryAssistantStore } = await import("@/features/assistant/server/store");
const { createMemoryAgentActivityStore } = await import("@/features/agent-activity/server/store");
const { timeFlagsmithCall } = await import("@/features/flagsmith/server/recorder");
const reg = await import("../server/registry");
const chat = await import("../server/chat");
const accountCtx = await import("../server/account-ctx");
const { ACTIONS, ACTION_BY_NAME } = await import("../server/actions");
const { FlagsmithApiError } = await import("@/features/flagsmith/errors");
const { shipRequestFor, undoRequestFor, rejectRequestFor } = await import("../ui/proposal-request");

import type { AgentFlags } from "../server/agent-flags";
import type { Actor } from "../server/account";
import type { ReviewDeps } from "../server/propose";
import type { AskToolCtx, ShipProposalCard, UndoProposalCard } from "../types";
import type { ResultsSnapshot, ShipRecord, WatchedDeck } from "@/features/assistant/types";
import type { FlagsmithExperimentResults } from "@/types";

setStoreForTests(createMemoryStore());

const ON: AgentFlags = { writeActions: true, shipProposals: true, reason: "flagsmith" };
const READ_ONLY: AgentFlags = { writeActions: false, shipProposals: true, reason: "flagsmith" };
const NOW = new Date("2026-11-30T10:00:00Z");
const actor = (ownerId: string): Actor => ({ ownerId, pathname: "/", timeZone: "UTC", baseUrl: "https://example.test", userText: "" });
const emptyCtx = (): AskToolCtx => ({ currentDeckId: "", productName: "", decks: {}, comments: async () => [], experiment: async () => null });

type Approval = (input: unknown, options?: { toolCallId?: string }) => Promise<{ type: string; reason?: string }>;
type Tool = { execute?: (input: unknown, opts: unknown) => Promise<unknown> };

/* Approval requests ---------------------------------------------------------------------------------------------- */

describe("approval requests write a proposed row", () => {
  it("keyed by the tool call id, once per call (the SDK runs the approval again when the user answers)", async () => {
    const audit = createMemoryAgentActivityStore();
    const approval = reg.buildToolApproval(actor("o-approval"), ON, audit) as unknown as Record<string, Approval>;
    const input = { name: "Mess Menu", industry: "SaaS", token: "should-not-be-stored" };
    assert.equal((await approval.create_product(input, { toolCallId: "call-1" })).type, "user-approval");
    assert.equal((await approval.create_product(input, { toolCallId: "call-1" })).type, "user-approval");
    const rows = audit.rows();
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].userId, rows[0].tool, rows[0].callId, rows[0].status], ["o-approval", "create_product", "call-1", "proposed"]);
    assert.deepEqual(rows[0].args, { name: "Mess Menu", industry: "SaaS" }, "secret-looking keys are dropped");
    assert.ok(rows[0].proposedAt);
  });

  it("publish_test and archive_test record the test they act on; the card's preview does not carry it", async () => {
    const owner = "o-deck-id";
    const made = await svc.createProduct(owner, { name: "Deck Id Co", industry: "Food", targetUsers: [] });
    assert.ok(made.ok);
    const draft = await svc.createDeck(owner, { productId: made.value.id, variable: "headline", cards: [{ variantKey: "A", value: "One" }, { variantKey: "B", value: "Two" }] });
    assert.ok(draft.ok);
    const audit = createMemoryAgentActivityStore();
    const approval = reg.buildToolApproval(actor(owner), ON, audit) as unknown as Record<string, Approval>;
    const asked = await approval.publish_test({ test: draft.value._id }, { toolCallId: "call-publish" });
    assert.equal(asked.type, "user-approval");
    assert.equal(JSON.parse(asked.reason ?? "{}").deckId, undefined, "the preview shown on the card has no deck id");
    const archived = await approval.archive_test({ test: draft.value._id }, { toolCallId: "call-archive" });
    assert.equal(archived.type, "user-approval");
    assert.deepEqual(audit.rows().map((r) => [r.tool, r.deckId]), [["publish_test", draft.value._id], ["archive_test", draft.value._id]]);
    const product = await approval.create_product({ name: "No Deck", industry: "Food" }, { toolCallId: "call-product" });
    assert.equal(product.type, "user-approval");
    assert.equal(audit.rows().find((r) => r.tool === "create_product")?.deckId, null, "an action on no test records none");
  });

  it("writes nothing for a denied call: read-only mode, or a preview that fails", async () => {
    const audit = createMemoryAgentActivityStore();
    const off = reg.buildToolApproval(actor("o-denied"), READ_ONLY, audit) as unknown as Record<string, Approval>;
    assert.equal((await off.create_product({ name: "X", industry: "SaaS" }, { toolCallId: "c1" })).type, "denied");
    const on = reg.buildToolApproval(actor("o-denied"), ON, audit) as unknown as Record<string, Approval>;
    assert.equal((await on.update_product({ product: "nope" }, { toolCallId: "c2" })).type, "denied");
    assert.deepEqual(audit.rows(), []);
  });

  it("an approved call whose preview fails when the SDK checks it again: approved, with the refusal as its result", async () => {
    const audit = createMemoryAgentActivityStore();
    const approval = reg.buildToolApproval(actor("o-recheck"), ON, audit) as unknown as Record<string, Approval>;
    const input = { name: "Recheck", industry: "SaaS" };
    assert.equal((await approval.create_product(input, { toolCallId: "call-r" })).type, "user-approval");
    const def = ACTION_BY_NAME.create_product;
    const original = def.preview;
    // Between the two requests the product came to exist, say: the preview on the answering request throws.
    def.preview = async () => {
      throw new FlagsmithApiError("GET", "/api/v1/environments/ENVKEY123abc456def789/features/", 503, null);
    };
    try {
      const again = await approval.create_product(input, { toolCallId: "call-r" });
      assert.equal(again.type, "denied");
    } finally {
      def.preview = original;
    }
    const rows = audit.rows();
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].status, rows[0].result?.ok], ["approved", false], "the founder answered: the row is no longer waiting");
    assert.ok(rows[0].approvedAt);
    assert.match(rows[0].result?.error ?? "", /^Flagsmith GET \/api\/v1\/environments\/\{e\}\/features\/ failed/);
    assert.ok(!JSON.stringify(rows[0]).includes("ENVKEY123abc456def789"), "the key is not stored");
    // A denial on a first request (no proposal yet) writes nothing.
    const off = reg.buildToolApproval(actor("o-recheck"), READ_ONLY, audit) as unknown as Record<string, Approval>;
    assert.equal((await off.create_product(input, { toolCallId: "call-new" })).type, "denied");
    assert.equal(audit.rows().length, 1);
  });

  it("still asks the user when the log is down", async () => {
    const audit = {
      ...createMemoryAgentActivityStore(),
      propose: async () => {
        throw new Error("mongo down");
      },
    };
    const error = console.error;
    console.error = () => {};
    try {
      const approval = reg.buildToolApproval(actor("o-down"), ON, audit) as unknown as Record<string, Approval>;
      assert.equal((await approval.create_product({ name: "Y", industry: "SaaS" }, { toolCallId: "c1" })).type, "user-approval");
    } finally {
      console.error = error;
    }
  });
});

/* Approved runs --------------------------------------------------------------------------------------------------- */

describe("an approved action records its own Flagsmith calls", () => {
  it("marks the row approved and saves only the calls the action made, with its time and result", async () => {
    const owner = "o-run";
    const audit = createMemoryAgentActivityStore();
    const approval = reg.buildToolApproval(actor(owner), ON, audit) as unknown as Record<string, Approval>;
    const input = { name: "Recorded", industry: "SaaS" };
    await approval.create_product(input, { toolCallId: "call-7" });

    const def = ACTIONS.find((a) => a.name === "create_product")!;
    const original = def.run;
    // The action makes one Flagsmith call; the switch re-read before it makes another, which is not the action's.
    def.run = async (args, who) => {
      await timeFlagsmithCall("GET", "/api/v1/environments/EnvKey123abc456DEF789/featurestates/?feature=1", async () => ({ status: 200 }));
      return original(args, who);
    };
    try {
      const run = reg.newRun(emptyCtx(), actor(owner), ON);
      run.audit = audit;
      run.readFlags = async () => {
        await timeFlagsmithCall("GET", "/api/v1/flags/", async () => ({ status: 200 }));
        return ON;
      };
      const tools = reg.buildChatTools(run) as Record<string, Tool>;
      const out = (await tools.create_product.execute!(input, { toolCallId: "call-7", messages: [] })) as { ok: boolean };
      assert.equal(out.ok, true);
    } finally {
      def.run = original;
    }
    assert.equal((await svc.getOverview(owner)).products[0].name, "Recorded");
    const [row] = audit.rows();
    assert.deepEqual([row.status, row.callId], ["approved", "call-7"]);
    assert.ok(row.approvedAt);
    assert.deepEqual(row.flagsmithCalls.map((c) => [c.method, c.endpoint, c.status]), [["GET", "/api/v1/environments/{e}/featurestates/?feature=1", 200]]);
    assert.equal(row.flagsmithMs, row.flagsmithCalls[0].ms);
    assert.ok(typeof row.totalMs === "number" && row.totalMs >= 0);
    assert.deepEqual(row.result, { ok: true, summary: "Product created. Recorded is ready. Add its first test next." });
  });

  it("a Flagsmith error the action lets through is stored without the environment key", async () => {
    const audit = createMemoryAgentActivityStore();
    const def = ACTIONS.find((a) => a.name === "create_product")!;
    const original = def.run;
    def.run = async () => {
      throw new FlagsmithApiError("GET", "/api/v1/environments/ENVKEY123abc456def789/featurestates/", 500, null);
    };
    try {
      const run = reg.newRun(emptyCtx(), actor("o-leak"), ON);
      run.audit = audit;
      run.readFlags = async () => ON;
      const tools = reg.buildChatTools(run) as Record<string, Tool>;
      const out = (await tools.create_product.execute!({ name: "Leak", industry: "SaaS" }, { toolCallId: "c-leak", messages: [] })) as { ok: boolean };
      assert.equal(out.ok, false);
    } finally {
      def.run = original;
    }
    const [row] = audit.rows();
    assert.deepEqual([row.status, row.result?.ok], ["approved", false]);
    assert.equal(row.result?.error, "Flagsmith GET /api/v1/environments/{e}/featurestates/ failed with HTTP 500");
    assert.ok(!JSON.stringify(row).includes("ENVKEY123abc456def789"));
  });

  it("an approval refused at run time (switch went off) is saved as approved with the refusal as its result", async () => {
    const audit = createMemoryAgentActivityStore();
    const run = reg.newRun(emptyCtx(), actor("o-late"), ON);
    run.audit = audit;
    run.readFlags = async () => READ_ONLY;
    const tools = reg.buildChatTools(run) as Record<string, Tool>;
    const out = (await tools.create_product.execute!({ name: "Late", industry: "SaaS" }, { toolCallId: "c9", messages: [] })) as { ok: boolean; error?: string };
    assert.equal(out.ok, false);
    const [row] = audit.rows();
    assert.deepEqual([row.status, row.result?.ok, row.result?.error], ["approved", false, out.error]);
    assert.deepEqual(row.flagsmithCalls, []);
    assert.equal((await svc.getOverview("o-late")).products.length, 0);
  });
});

/* Full chat turns (scripted model) ------------------------------------------------------------------------------------ */

async function turn(raw: unknown[], who: Actor, audit: ReturnType<typeof createMemoryAgentActivityStore>, flags: AgentFlags = ON) {
  const res = await chat.runChat({ ctx: await accountCtx.buildAccountCtx(who), actor: who, messages: chat.cleanChatMessages(raw), agentFlags: async () => flags, audit });
  const chunks: Record<string, unknown>[] = [];
  for (const line of (await res.text()).split("\n")) if (line.startsWith("data:") && !line.includes("[DONE]")) chunks.push(JSON.parse(line.slice(5)));
  return chunks;
}

describe("a chat turn and its answer", () => {
  for (const approved of [false, true]) {
    it(approved ? "approve: the same row becomes approved with the action's result" : "decline: the row becomes rejected and nothing changes", async () => {
      const owner = approved ? "o-chat-yes" : "o-chat-no";
      const who = actor(owner);
      const audit = createMemoryAgentActivityStore();
      const user = { role: "user", parts: [{ type: "text", text: "Create a product called Audit Beta" }] };
      const first = await turn([user], who, audit);
      const req = first.find((c) => c.type === "tool-approval-request") as { approvalId: string; toolCallId: string; signature?: string };
      assert.ok(req, "asks for approval");
      assert.deepEqual(audit.rows().map((r) => [r.tool, r.callId, r.status]), [["create_product", req.toolCallId, "proposed"]]);
      const input = (first.find((c) => c.type === "tool-input-available") as { input: unknown }).input;
      const answer = [
        user,
        { role: "assistant", parts: [{ type: "tool-create_product", toolCallId: req.toolCallId, state: "approval-responded", input, approval: { id: req.approvalId, approved, signature: req.signature } }] },
      ];
      await turn(answer, who, audit);
      const rows = audit.rows();
      assert.equal(rows.length, 1, "one row for the call, across both requests");
      if (approved) {
        assert.equal(rows[0].status, "approved");
        assert.equal(rows[0].result?.ok, true);
        assert.match(rows[0].result?.summary ?? "", /^Product created\./);
        assert.equal((await svc.getOverview(owner)).products.length, 1);
      } else {
        assert.equal(rows[0].status, "rejected");
        assert.ok(rows[0].rejectedAt);
        assert.equal(rows[0].result, null);
        assert.equal((await svc.getOverview(owner)).products.length, 0);
      }
    });
  }

  it("approve after the chat went read-only: the server refuses, and the row records the answer and the refusal", async () => {
    const owner = "o-chat-readonly";
    const who = actor(owner);
    const audit = createMemoryAgentActivityStore();
    const user = { role: "user", parts: [{ type: "text", text: "Create a product called Audit Gamma" }] };
    const first = await turn([user], who, audit);
    const req = first.find((c) => c.type === "tool-approval-request") as { approvalId: string; toolCallId: string; signature?: string };
    assert.ok(req, "asks for approval");
    const input = (first.find((c) => c.type === "tool-input-available") as { input: unknown }).input;
    const answer = [
      user,
      { role: "assistant", parts: [{ type: "tool-create_product", toolCallId: req.toolCallId, state: "approval-responded", input, approval: { id: req.approvalId, approved: true, signature: req.signature } }] },
    ];
    await turn(answer, who, audit, READ_ONLY);
    const rows = audit.rows();
    assert.equal(rows.length, 1);
    assert.notEqual(rows[0].status, "proposed", "not counted as waiting for an answer");
    assert.deepEqual([rows[0].status, rows[0].result?.ok], ["approved", false]);
    assert.ok(rows[0].result?.error);
    assert.deepEqual(rows[0].flagsmithCalls, []);
    assert.equal((await svc.getOverview(owner)).products.length, 0, "nothing was created");
  });
});

/* Proposals ------------------------------------------------------------------------------------------------------------- */

const DECK_ID = "64d0000000000000000000a1";
const OWNER = "o-propose";
const DECK: WatchedDeck = {
  deckId: DECK_ID,
  ownerId: OWNER,
  ownerName: "Arjun Sen",
  productName: "Voice Khata",
  title: "Headline test",
  noun: "headline",
  flagName: "deck_voice-khata-headline",
  experimentId: "exp1",
  controlKey: "A",
  cards: [
    { key: "A", cardId: "card-A", text: "Speak your sales. The ledger writes itself." },
    { key: "B", cardId: "card-B", text: "Stop chasing payments. Get paid on time." },
  ],
  waitlist: 26,
};
const fl = (b: number): FlagsmithExperimentResults => ({
  experimentId: "exp1",
  flagName: DECK.flagName,
  srmWarning: false,
  refreshedAt: NOW,
  cards: [
    { cardId: "card-A", variantKey: "A", identities: 85, chanceToBeatControl: 0 },
    { cardId: "card-B", variantKey: "B", identities: 85, chanceToBeatControl: b },
  ],
});
const SHIPPED: ShipRecord = {
  deckId: DECK_ID,
  ownerId: OWNER,
  winnerKey: "B",
  approvedBy: "Arjun Sen",
  approvedAt: "2026-11-30T08:35:00Z",
  chances: [{ key: "B", cardId: "card-B", chance: 0.96, identities: 85 }],
  weights: { A: 0, B: 100 },
  previousSnapshot: { featureStateId: 7 },
  completeResponse: null,
  completeConfirmed: true,
};

function reviewDeps(snap: ResultsSnapshot, ship: ShipRecord | null = null): ReviewDeps {
  const store = createMemoryAssistantStore();
  return {
    decks: { getForOwner: async (o, id) => (o === OWNER && id === DECK_ID ? DECK : null) },
    results: { get: async () => snap },
    store: { getShip: async (id) => (ship && id === ship.deckId ? structuredClone(ship) : store.getShip(id)) },
    now: () => NOW,
  };
}

function proposalRun(deps: ReviewDeps, audit: ReturnType<typeof createMemoryAgentActivityStore>) {
  const ctx: AskToolCtx = { currentDeckId: DECK_ID, productName: "Voice Khata", decks: { [DECK_ID]: { id: DECK_ID, label: "Headline test", payload: {} as never } }, comments: async () => [], experiment: async () => null };
  const run = reg.newRun(ctx, actor(OWNER), ON);
  run.audit = audit;
  run.readFlags = async () => ON;
  run.reviewDeps = async () => deps;
  return reg.buildChatTools(run) as Record<string, Tool>;
}

describe("ship and undo proposals carry their audit row id on the card only", () => {
  it("a real ship proposal: a proposed row for this deck, its id on the card, not in what the model sees", async () => {
    const audit = createMemoryAgentActivityStore();
    const tools = proposalRun(reviewDeps({ results: fl(0.96), swipers: 170 }), audit);
    const out = (await tools.propose_ship.execute!({ deck: DECK_ID }, { toolCallId: "t1", messages: [] })) as { card: ShipProposalCard };
    assert.equal(out.card.canShip, true);
    const [row] = audit.rows();
    assert.deepEqual([row.tool, row.deckId, row.userId, row.callId, row.status], ["propose_ship", DECK_ID, OWNER, "t1", "proposed"]);
    assert.deepEqual(row.args, { deck: DECK_ID, winnerKey: "B" });
    assert.equal(out.card.agentActionId, row.id);
    const seen = JSON.stringify(reg.forModel(out).value);
    assert.ok(!seen.includes(row.id), "the model never gets the id");
  });

  it("a proposal that cannot ship gets no row and no id", async () => {
    const audit = createMemoryAgentActivityStore();
    const tools = proposalRun(reviewDeps({ results: fl(0.9), swipers: 170 }), audit);
    const out = (await tools.propose_ship.execute!({ deck: DECK_ID }, { toolCallId: "t2", messages: [] })) as { card: ShipProposalCard };
    assert.equal(out.card.canShip, false);
    assert.equal(out.card.agentActionId, undefined);
    assert.deepEqual(audit.rows(), []);
  });

  it("a real undo proposal gets a row; nothing to undo gets none", async () => {
    const audit = createMemoryAgentActivityStore();
    const undo = (await proposalRun(reviewDeps({ results: fl(0.96), swipers: 170 }, SHIPPED), audit).propose_undo.execute!({ deck: DECK_ID }, { toolCallId: "t3", messages: [] })) as { card: UndoProposalCard };
    assert.equal(undo.card.canUndo, true);
    assert.equal(undo.card.agentActionId, audit.rows()[0].id);
    assert.deepEqual(audit.rows()[0].args, { deck: DECK_ID });
    const none = (await proposalRun(reviewDeps({ results: fl(0.96), swipers: 170 }), audit).propose_undo.execute!({ deck: DECK_ID }, { toolCallId: "t4", messages: [] })) as { card: UndoProposalCard };
    assert.equal(none.card.agentActionId, undefined);
    assert.equal(audit.rows().length, 1);
  });
});

describe("the card's requests carry the id only for a real click", () => {
  const click = { type: "click", isTrusted: true };
  it("Approve and Undo ship send the id with the click", () => {
    const ship = { kind: "shipProposal" as const, deckId: "d1", canShip: true, winnerKey: "B", agentActionId: "aa1" };
    assert.deepEqual(shipRequestFor(ship, click), { method: "POST", url: "/api/decks/d1/ship", body: { approve: true, winnerKey: "B", agentActionId: "aa1" } });
    const undo = { kind: "undoProposal" as const, deckId: "d1", canUndo: true, agentActionId: "aa2" };
    assert.deepEqual(undoRequestFor(undo, click), { method: "POST", url: "/api/decks/d1/ship/undo", body: { agentActionId: "aa2" } });
    assert.deepEqual(undoRequestFor({ ...undo, agentActionId: undefined }, click), { method: "POST", url: "/api/decks/d1/ship/undo" }, "no id, the request is as before");
  });

  it("Not now posts the reject request only for a real click on an open card with an id", () => {
    const ship = { kind: "shipProposal" as const, canShip: true, agentActionId: "aa 1" };
    assert.deepEqual(rejectRequestFor(ship, click), { method: "POST", url: "/api/agent-actions/aa%201/reject" });
    assert.equal(rejectRequestFor(ship, { type: "click", isTrusted: false }), null);
    assert.equal(rejectRequestFor(ship, null), null);
    assert.equal(rejectRequestFor({ ...ship, agentActionId: undefined }, click), null);
    assert.equal(rejectRequestFor({ ...ship, canShip: false }, click), null);
    assert.deepEqual(rejectRequestFor({ kind: "undoProposal", canUndo: true, agentActionId: "aa2" }, click), { method: "POST", url: "/api/agent-actions/aa2/reject" });
    assert.equal(rejectRequestFor({ kind: "undoProposal", canUndo: false, agentActionId: "aa2" }, click), null);
  });
});
