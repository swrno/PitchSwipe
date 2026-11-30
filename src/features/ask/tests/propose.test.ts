// propose_ship / propose_undo: the agent proposes, a human approves. Fakes only: no MongoDB, no Flagsmith, no model key.
// Run: npm test -- ask
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

delete process.env.MONGODB_URI;
delete process.env.GROQ_API_KEY;
delete process.env.LLM_API_KEY;

const { ai } = await import("@/shared/lib/ai");
const { buildResultsPayload } = await import("@/features/results/payload");
const { SAMPLE_HEADLINE_DECK_ID, sampleDeckData } = await import("@/shared/lib/testing/sample-deck");
const { createMemoryAssistantStore } = await import("@/features/assistant/server/store");
const { proposeShip, proposeUndo, chanceText, notReadyReasons, srmStatus } = await import("../server/propose");
const reg = await import("../server/registry");
const { pickTools } = await import("../server/router");
const { mockModel, runChat, chatSystemPrompt, proposalLine } = await import("../server/chat");
const { shipRequestFor, undoRequestFor, isFresh, shipStaleReason, PROPOSAL_FRESH_MS } = await import("../ui/proposal-request");
const { readAskOpen, reviewRequest, undoReviewRequest } = await import("../ui/ask-events");

import type { FlagsmithPort, ShipDeps } from "@/features/assistant/ship";
import type { DeckSource, ResultsSource } from "@/features/assistant/server/sources";
import type { ResultsSnapshot, ShipRecord, WatchedDeck } from "@/features/assistant/types";
import type { FlagsmithExperimentResults } from "@/types";
import type { ExperimentResults } from "@/features/flagsmith/results";
import type { AskToolCtx, ShipProposalCard, UndoProposalCard } from "../types";
import type { LiftRow } from "../server/propose";

const NOW = new Date("2026-11-15T13:12:00Z");
/** Both agent switches on (Flagsmith's answer in production). agent-flags.test.ts covers them off. */
const FLAGS_ON = { writeActions: true, shipProposals: true, reason: "flagsmith" as const };
const flagsOn = async () => FLAGS_ON;
const DECK_ID = SAMPLE_HEADLINE_DECK_ID;
const OWNER = "o1";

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
    { key: "C", cardId: "card-C", text: "Your whole ledger for Rs 10 a day." },
  ],
  waitlist: 26,
};

function results(chances: Record<string, number>, identities: Record<string, number> = { A: 85, B: 85, C: 85 }, srm = false): FlagsmithExperimentResults {
  return {
    experimentId: "exp1",
    flagName: DECK.flagName,
    srmWarning: srm,
    refreshedAt: NOW,
    cards: ["A", "B", "C"].map((k) => ({ cardId: `card-${k}`, variantKey: k, identities: identities[k], chanceToBeatControl: chances[k] })),
  };
}

const LIFT: LiftRow[] = [
  { key: "A", isControl: true, chanceToWin: null, lift: null, ciLow: null, ciHigh: null },
  { key: "B", isControl: false, chanceToWin: 0.96, lift: 0.12, ciLow: -0.031, ciHigh: 0.25 },
  { key: "C", isControl: false, chanceToWin: 0.01, lift: -0.2, ciLow: null, ciHigh: null },
];

/**
 * What the wrapper's parser returns for the same read (Flagsmith's keys: "control" for card A), as the app's results
 * source hands it over in ResultsSnapshot.detail.
 */
function detail(
  chances: Record<string, number | null>,
  identities: Record<string, number> = { A: 85, B: 85, C: 85 },
  srm: { p: number | null; source: "flagsmith" | "local" | null } = { p: 0.62, source: "local" },
  lift: LiftRow[] = LIFT,
): ExperimentResults {
  return {
    experimentId: "exp1",
    status: null,
    srmWarning: srm.p !== null && srm.p < 0.001,
    srmPValue: srm.p,
    srmSource: srm.source,
    metricId: "3",
    variants: ["A", "B", "C"].map((k) => {
      const l = lift.find((x) => x.key === k);
      return {
        key: k === "A" ? "control" : k,
        isControl: k === "A",
        identities: identities[k],
        conversions: null,
        chanceToBeatControl: k === "A" ? null : chances[k],
        lift: l?.lift ?? null,
        credibleInterval: l && l.ciLow !== null && l.ciHigh !== null ? [l.ciLow, l.ciHigh] : null,
      };
    }),
    computedAt: NOW,
    raw: null,
  };
}

const DECIDED: ResultsSnapshot = { results: results({ A: 0, B: 0.96, C: 0.01 }), swipers: 256, detail: detail({ B: 0.96, C: 0.01 }) };

/** Read fakes plus spies on every method that could write: the Flagsmith port, the store writes and the deck status. */
function harness(snap: ResultsSnapshot, ship: ShipRecord | null = null) {
  const writes: string[] = [];
  const spy = (name: string) => async () => {
    writes.push(name);
    return undefined as never;
  };
  const flagsmith: FlagsmithPort = {
    snapshotFlag: spy("snapshotFlag"),
    completeExperiment: spy("completeExperiment"),
    optionIdsForFlag: spy("optionIdsForFlag"),
    setFlagWeights: spy("setFlagWeights"),
    undoShip: spy("undoShip"),
  };
  const mem = createMemoryAssistantStore();
  const store = {
    ...mem,
    getShip: async (id: string) => (ship && id === ship.deckId ? structuredClone(ship) : mem.getShip(id)),
    saveShip: spy("saveShip"),
    addEvent: spy("addEvent"),
    saveAlert: spy("saveAlert"),
  };
  const decks: DeckSource = {
    listWatchable: async () => [DECK],
    getForOwner: async (o, id) => (o === OWNER && id === DECK_ID ? DECK : null),
    setStatus: spy("setStatus"),
  };
  let reads = 0;
  const res: ResultsSource = {
    get: async () => {
      reads++;
      return snap;
    },
  };
  const deps: ShipDeps = { decks, results: res, store, flagsmith, now: () => NOW };
  return { deps, writes, reads: () => reads };
}

const SHIPPED: ShipRecord = {
  deckId: DECK_ID,
  ownerId: OWNER,
  winnerKey: "B",
  approvedBy: "Arjun Sen",
  approvedAt: "2026-11-15T08:35:00Z",
  chances: [{ key: "B", cardId: "card-B", chance: 0.96, identities: 85 }],
  weights: { A: 0, B: 100, C: 0 },
  previousSnapshot: { featureStateId: 7 },
  completeResponse: null,
  completeConfirmed: true,
};

describe("propose_ship", () => {
  it("returns the proposal for a decided test with Flagsmith's numbers and exactly what shipping changes", async () => {
    const h = harness(DECIDED);
    const out = await proposeShip(h.deps, OWNER, DECK_ID, { ref: "propose_ship1" });
    const c = out.card;
    assert.equal(c.kind, "shipProposal");
    assert.deepEqual([c.deckId, c.productName, c.title, c.flagName], [DECK_ID, "Voice Khata", "Headline test", DECK.flagName]);
    assert.deepEqual([c.decided, c.canShip, c.alreadyShipped, c.winnerKey], [true, true, false, "B"]);
    assert.equal(c.winnerText, "Stop chasing payments. Get paid on time.");
    assert.equal(c.headline, "Headline B has a 96% chance of being best. Ship it?");
    assert.equal(c.confirmLabel, "Approve and ship B");
    const b = c.cards.find((r) => r.key === "B")!;
    assert.deepEqual([b.isWinner, b.chance, b.swipers, b.lift, b.liftRange], [true, "96%", "85", "+12.0%", "−3.1% to +25.0%"]);
    const a = c.cards.find((r) => r.key === "A")!;
    assert.deepEqual([a.isControl, a.chance, a.lift], [true, null, null], "the control has no chance or lift of its own");
    assert.equal(c.cards.find((r) => r.key === "C")!.liftRange, null, "a range Flagsmith did not send is left out");
    assert.deepEqual(c.srm, { ok: true, text: "Sample-ratio check passed (checked by PitchSwipe against the configured split)." });
    assert.equal(c.readAt, NOW.toISOString(), "the card says when Flagsmith was read");
    // What shipDeck will do, in the review sheet's own words plus the flag line.
    assert.equal(c.changes[0], "Flagsmith ends the experiment and serves Headline B to everyone, using the same flag.");
    assert.match(c.changes[1], /The flag deck_voice-khata-headline serves the text of Headline B to 100% of visitors: "Stop chasing payments/);
    assert.ok(c.changes.some((l) => l.startsWith("Cards A and C leave the feed.")));
    assert.deepEqual(c.reasons, []);
    assert.equal(h.reads(), 1, "one fresh Flagsmith read, through the review");
  });

  it("gives the model every number as a fact, so text can only cite them through placeholders", async () => {
    const out = await proposeShip(harness(DECIDED).deps, OWNER, DECK_ID, { ref: "propose_ship1" });
    assert.doesNotThrow(() => ai.createSourceTable(out.facts));
    const facts = Object.fromEntries(out.facts.map((f) => [f.key, f.display]));
    assert.equal(facts["propose_ship1.b.chance"], "96%");
    assert.equal(facts["propose_ship1.b.swipers"], "85");
    assert.equal(facts["propose_ship1.b.lift"], "+12.0%");
    assert.equal(facts["propose_ship1.winner.chance"], "96%");
    assert.equal(facts["propose_ship1.rule.chance"], "95%");
    assert.equal(facts["propose_ship1.swipers"], "256");
    assert.equal(facts["propose_ship1.flag.share"], "100%", "the 100% in what will change is a fact too");
    assert.equal(facts["propose_ship1.c.lift"], "−20.0%", "the sign lives in the display; the value is the shown number");
    const r = out.result as { shipped: boolean; canShip: boolean; sampleRatioCheck: string | null };
    assert.deepEqual([r.shipped, r.canShip, r.sampleRatioCheck], [false, true, "passed"]);
  });

  it("leaves lift out when Flagsmith did not return it", async () => {
    const snap = { ...DECIDED, detail: detail({ B: 0.96, C: 0.01 }, undefined, undefined, []) };
    const out = await proposeShip(harness(snap).deps, OWNER, DECK_ID, { ref: "p1" });
    assert.ok(out.card.cards.every((r) => r.lift === null && r.liftRange === null));
    assert.ok(!out.facts.some((f) => f.key.endsWith(".lift")));
  });

  it("takes lift from the review's own Flagsmith read, not from the Results payload loaded earlier", async () => {
    const older: LiftRow[] = [{ key: "B", isControl: false, chanceToWin: 0.9, lift: 0.5, ciLow: 0.1, ciHigh: 0.9 }];
    const out = await proposeShip(harness(DECIDED).deps, OWNER, DECK_ID, { ref: "p1", panel: { variants: older, srmPValue: 0.5, srmSource: "local" } });
    assert.equal(out.card.cards.find((r) => r.key === "B")!.lift, "+12.0%");
    // A results source that reports no detail: the payload is the only place lift can come from.
    const bare = { results: DECIDED.results, swipers: 256 };
    const fallback = await proposeShip(harness(bare).deps, OWNER, DECK_ID, { ref: "p1", panel: { variants: LIFT, srmPValue: 0.5, srmSource: "flagsmith" } });
    assert.equal(fallback.card.cards.find((r) => r.key === "B")!.liftRange, "−3.1% to +25.0%");
    assert.deepEqual(fallback.card.srm, { ok: true, text: "Sample-ratio check passed." });
  });

  it("never claims a sample-ratio check that did not run", async () => {
    // 10/9/9 identities: Flagsmith sent no srm_p_value and the local check needs 100 exposures, so nothing was checked.
    const ids = { A: 10, B: 9, C: 9 };
    const snap: ResultsSnapshot = { results: results({ A: 0, B: 0.6, C: 0.3 }, ids), swipers: 28, detail: detail({ B: 0.6, C: 0.3 }, ids, { p: null, source: null }) };
    const out = await proposeShip(harness(snap).deps, OWNER, DECK_ID, { ref: "p1", panel: { variants: LIFT, srmPValue: 0.5, srmSource: "local" } });
    assert.equal(out.card.srm, null, "the card says nothing about a check that never ran");
    const r = out.result as { sampleRatioCheck: string | null };
    assert.doesNotMatch(String(r.sampleRatioCheck), /passed/);
    assert.match(String(r.sampleRatioCheck), /not checked/);
    assert.doesNotMatch(JSON.stringify(out), /check passed/i);
    // No detail at all (and no payload): only a failure can be reported.
    const bare = await proposeShip(harness({ results: snap.results, swipers: 28 }).deps, OWNER, DECK_ID, { ref: "p1" });
    assert.equal(bare.card.srm, null);
    assert.equal((bare.result as { sampleRatioCheck: string | null }).sampleRatioCheck, null);
    assert.deepEqual(srmStatus(true, null).card, { ok: false, text: "Sample-ratio check failed: the split between versions is off." });
    assert.deepEqual(srmStatus(false, { srmPValue: 0.4, srmSource: "flagsmith" }).card, { ok: true, text: "Sample-ratio check passed." });
  });

  it("describes a logo test's ship as the weights only, as shipDeck does (no text is written)", async () => {
    const logo: WatchedDeck = { ...DECK, noun: "logo", title: "Logo test", flagName: "deck_voice-khata-logo" };
    const h = harness(DECIDED);
    h.deps.decks = { ...h.deps.decks, getForOwner: async (o, id) => (o === OWNER && id === DECK_ID ? logo : null) };
    const c = (await proposeShip(h.deps, OWNER, DECK_ID, { ref: "p1" })).card;
    assert.equal(c.changes[1], "The flag deck_voice-khata-logo serves Logo B to 100% of visitors.");
    assert.ok(!c.changes.join(" ").includes("serves the text"));
  });

  it("explains an undecided test from the rule's own inputs, with no estimate of swipers needed", async () => {
    const ids = { A: 72, B: 71, C: 38 };
    const snap = { results: results({ A: 0, B: 0.91, C: 0.02 }, ids), swipers: 181, detail: detail({ B: 0.91, C: 0.02 }, ids) };
    const out = await proposeShip(harness(snap).deps, OWNER, DECK_ID, { ref: "p1" });
    const c = out.card;
    assert.deepEqual([c.decided, c.canShip, c.winnerKey], [false, false, null]);
    assert.deepEqual(c.changes, []);
    assert.deepEqual(c.reasons, [
      "Headline B is at 91% chance to beat the control; the rule needs 95%.",
      "Headline C has 38 swipers; each version needs 50 (12 more).",
    ]);
    assert.equal(c.headline, "Still collecting swipes. Nothing is ready to ship.");
    assert.ok(!c.reasons.join(" ").match(/reach 95|estimate|about \d/i));
    assert.equal(Object.fromEntries(out.facts.map((f) => [f.key, f.display]))["p1.c.short"], "12 more");
    assert.ok(!out.facts.some((f) => f.key === "p1.flag.share"), "nothing will change, so no 100% fact");
  });

  it("adds the sample-ratio line, and never rounds a near miss up to the rule", async () => {
    const snap = { results: results({ A: 0, B: 0.97, C: 0.01 }, undefined, true), swipers: 255, detail: detail({ B: 0.97, C: 0.01 }, undefined, { p: 0.0002, source: "local" }) };
    const c = (await proposeShip(harness(snap).deps, OWNER, DECK_ID, { ref: "p1" })).card;
    assert.equal(c.canShip, false);
    assert.equal(c.srm?.ok, false);
    assert.ok(c.reasons.some((l) => /sample-ratio check failed/i.test(l)));
    assert.equal(chanceText(0.949).display, "94.9%");
    assert.equal(chanceText(0.96).display, "96%");
    assert.deepEqual(notReadyReasons(DECK, { results: null, swipers: null }), ["Flagsmith has no results for this test right now, so there is nothing to ship."]);
  });

  it("offers nothing to approve for a test that is already shipped", async () => {
    const c = (await proposeShip(harness(DECIDED, SHIPPED).deps, OWNER, DECK_ID, { ref: "p1" })).card;
    assert.deepEqual([c.alreadyShipped, c.canShip, c.headline], [true, false, "Already shipped"]);
  });

  it("refuses another founder's test", async () => {
    await assert.rejects(proposeShip(harness(DECIDED).deps, "intruder", DECK_ID, { ref: "p1" }), /Test not found/);
  });
});

describe("propose_undo", () => {
  it("proposes only for a shipped test that is not undone, with the existing undo copy", async () => {
    const out = await proposeUndo(harness(DECIDED, SHIPPED).deps, OWNER, DECK_ID);
    const c = out.card;
    assert.deepEqual([c.kind, c.canUndo, c.winnerKey, c.controlLabel, c.confirmLabel], ["undoProposal", true, "B", "Headline A", "Undo ship"]);
    assert.equal(c.changes[0], "Undo serves Headline A to everyone again. The test itself will not restart.");
    assert.match(c.changes[1], /The flag deck_voice-khata-headline serves the control text again: "Speak your sales/);
    assert.match(c.changes[2], /experiment stays completed/);
  });

  it("explains why when nothing is shipped or the ship was already undone", async () => {
    const none = (await proposeUndo(harness(DECIDED).deps, OWNER, DECK_ID)).card;
    assert.deepEqual([none.canUndo, none.changes], [false, []]);
    assert.match(none.reasons[0], /Nothing is shipped/);
    const undone = (await proposeUndo(harness(DECIDED, { ...SHIPPED, undoneAt: "2026-11-15T09:00:00Z" }).deps, OWNER, DECK_ID)).card;
    assert.deepEqual([undone.canUndo, undone.headline], [false, "Already undone"]);
    assert.match(undone.reasons[0], /already undone/);
    assert.equal(undone.readAt, NOW.toISOString());
  });

  it("does not call a failed ship attempt 'already undone': it never shipped", async () => {
    // shipDeck saves a refused or failed complete with undoneAt set and completeConfirmed false.
    const failed: ShipRecord = { ...SHIPPED, completeConfirmed: false, completeError: "Flagsmith could not end the experiment", undoneAt: "2026-11-15T08:35:01Z" };
    const c = (await proposeUndo(harness(DECIDED, failed).deps, OWNER, DECK_ID)).card;
    assert.deepEqual([c.canUndo, c.headline, c.approvedLine], [false, "Nothing to undo", null]);
    assert.equal(c.reasons[0], "The last ship attempt did not go through, so nothing is shipped and there is nothing to undo.");
    assert.doesNotMatch(c.reasons.join(" "), /already undone/);
  });
});

describe("proposals never ship, complete, change a flag or undo", () => {
  const emptyRunCtx = (): AskToolCtx => ({ currentDeckId: DECK_ID, productName: "Voice Khata", decks: { [DECK_ID]: { id: DECK_ID, label: "Headline test", payload: samplePayload() } }, comments: async () => [], experiment: async () => null });

  it("calls none of the write methods (Flagsmith port, ship store, deck status)", async () => {
    for (const ship of [null, SHIPPED]) {
      const h = harness(DECIDED, ship);
      await proposeShip(h.deps, OWNER, DECK_ID, { ref: "p1", panel: { variants: LIFT, srmPValue: 0.5, srmSource: "local" } });
      await proposeUndo(h.deps, OWNER, DECK_ID);
      assert.deepEqual(h.writes, []);
    }
  });

  it("the chat tools run without an approval step and still write nothing", async () => {
    const h = harness(DECIDED, SHIPPED);
    const run = reg.newRun(emptyRunCtx(), { ownerId: OWNER, pathname: "/decks", timeZone: "UTC", baseUrl: "https://x.test", userText: "" }, FLAGS_ON);
    run.reviewDeps = async () => h.deps;
    run.readFlags = flagsOn;
    const tools = reg.buildChatTools(run) as Record<string, { needsApproval?: unknown; execute?: (i: unknown, o: unknown) => Promise<unknown> }>;
    for (const name of reg.PROPOSE_TOOL_NAMES) {
      assert.ok(!tools[name].needsApproval, `${name} changes nothing, so it has no approval step`);
      assert.equal(typeof tools[name].execute, "function");
    }
    const ship = (await tools.propose_ship.execute!({ deck: DECK_ID }, { toolCallId: "t1", messages: [] })) as { card: ShipProposalCard; facts: Record<string, string> };
    assert.equal(ship.card.kind, "shipProposal");
    const undo = (await tools.propose_undo.execute!({ deck: DECK_ID }, { toolCallId: "t2", messages: [] })) as { card: UndoProposalCard };
    assert.equal(undo.card.kind, "undoProposal");
    assert.deepEqual(h.writes, []);
    assert.deepEqual(run.steps.map((s) => [s.tool, s.ok]), [["propose_ship", true], ["propose_undo", true]]);
    // The card stays on screen; the model gets the facts and the result only.
    const seen = reg.forModel(ship).value as unknown as Record<string, unknown>;
    assert.ok(!("card" in seen));
  });

  it("no file under src/features/ask imports or names the ship, undo, flag-write or feature-state functions", () => {
    // The last four change a feature's state in Flagsmith (the agent's own switches among them), so the agent never names them.
    const forbidden = ["shipDeck", "undoDeck", "completeExperiment", "setFlagWeights", "writeState", "shipWinner", "undoShip", "setFeatureEnabled", "createBooleanFeature", "archiveFeature", "archiveFlag"];
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) {
          if (name !== "tests") walk(full);
        } else if (/\.(ts|tsx|mjs|js)$/.test(name)) files.push(full);
      }
    };
    walk(root);
    assert.ok(files.length > 20, "walked the feature");
    const importClause = /(?:import|export)\s+(?:type\s+)?([\s\S]*?)\s+from\s+["'][^"']+["']|\{([^}]*)\}\s*=\s*await\s+import\(|import\([^)]*\)\)\s*\.\s*(\w+)/g;
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      for (const m of src.matchAll(importClause)) {
        const names = (m[1] ?? m[2] ?? m[3] ?? "").split(/[^A-Za-z0-9_$]+/);
        for (const f of forbidden) assert.ok(!names.includes(f), `${path.relative(root, file)} imports ${f}`);
      }
      for (const f of forbidden) assert.ok(!new RegExp(`\\b${f}\\b`).test(src), `${path.relative(root, file)} names ${f}`);
    }
  });

  it("the app's review wiring reads Flagsmith without stamping Deck.watchedAt, and Track 1 keeps its stamp", () => {
    const assistant = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../assistant/server");
    const server = readFileSync(path.join(assistant, "server.ts"), "utf8");
    const body = (name: string) => {
      const start = server.indexOf(`export function ${name}(`) >= 0 ? server.indexOf(`export function ${name}(`) : server.indexOf(`export async function ${name}(`);
      assert.ok(start >= 0, name);
      return server.slice(start, server.indexOf("\n}\n", start));
    };
    assert.match(body("reviewDeps"), /createResultsSource\(\{ markWatched: false \}\)/);
    assert.doesNotMatch(body("reviewDeps"), /flagsmith:|saveShip|addEvent|saveAlert|setStatus/, "read methods only");
    for (const name of ["shipDeps", "watcherDeps"]) assert.match(body(name), /createResultsSource\(\)/, `${name} is unchanged`);
    const sources = readFileSync(path.join(assistant, "sources.ts"), "utf8");
    const guard = sources.indexOf("if (opts.markWatched !== false)");
    assert.ok(guard >= 0 && guard < sources.indexOf("watchedAt: new Date()"), "the watchedAt write sits behind the option");
  });
});

describe("router and prompt", () => {
  const names = (q: string) => pickTools({ question: q, pathname: "/overview" });

  it("offers propose_ship for shipping, winner, roll-out and approval questions", () => {
    for (const q of ["Ship the winner", "Should I roll out B?", "Approve the headline test", "Review my test", "go with the winning headline", "Is it rolling out?"]) {
      assert.ok(names(q).includes("propose_ship"), q);
    }
  });

  it("offers propose_undo for undo, revert, roll back and switch back", () => {
    for (const q of ["undo the ship", "revert the headline test", "roll back please", "switch back to A", "Rollback the price test"]) {
      assert.ok(names(q).includes("propose_undo"), q);
    }
  });

  it("keeps both out of unrelated questions", () => {
    for (const q of ["How many products do I have?", "switch to the midnight theme"]) {
      assert.ok(!names(q).includes("propose_ship") && !names(q).includes("propose_undo"), q);
    }
  });

  it("the system prompt keeps the no-ship rule and points to the card", () => {
    const p = chatSystemPrompt(emptyCtx(), undefined, [], FLAGS_ON);
    assert.match(p, /You cannot ship, stop or restart tests or change flags yourself/);
    assert.match(p, /propose_ship/);
    assert.match(p, /propose_undo/);
    assert.match(p, /Never say you shipped or undid a test, or that a ship or undo happened: only the card reports that/);
    assert.match(p, /You may say a test is already shipped when propose_ship says alreadyShipped/);
  });
});

describe("scripted model (no LLM key)", () => {
  it("calls propose_ship for a review or ship question, with the mentioned test", async () => {
    const run = reg.newRun(emptyCtx(), { ownerId: OWNER, pathname: "/decks", timeZone: "UTC", baseUrl: "https://x.test", userText: "", mentions: [{ kind: "test", id: DECK_ID, label: "Voice Khata Headline test" }] }, FLAGS_ON);
    const model = mockModel(run, "Review @Voice Khata Headline test and propose shipping its winner") as unknown as { doStream: (o: unknown) => Promise<{ stream: ReadableStream<{ type: string; toolName?: string; input?: string }> }> };
    const { stream } = await model.doStream({ prompt: [] });
    const parts: { type: string; toolName?: string; input?: string }[] = [];
    for await (const p of stream as unknown as AsyncIterable<{ type: string; toolName?: string; input?: string }>) parts.push(p);
    const call = parts.find((p) => p.type === "tool-call");
    assert.equal(call?.toolName, "propose_ship");
    assert.deepEqual(JSON.parse(call?.input ?? "{}"), { deck: DECK_ID });
    const undo = mockModel(reg.newRun(emptyCtx(), null, FLAGS_ON), "please undo the ship") as unknown as typeof model;
    const undoParts: { type: string; toolName?: string }[] = [];
    for await (const p of (await undo.doStream({ prompt: [] })).stream as unknown as AsyncIterable<{ type: string; toolName?: string }>) undoParts.push(p);
    assert.equal(undoParts.find((p) => p.type === "tool-call")?.toolName, "propose_undo");
  });

  it("a full turn shows the card, says nothing shipped, and writes nothing", async () => {
    const h = harness(DECIDED);
    const actor = { ownerId: OWNER, pathname: "/decks", timeZone: "UTC", baseUrl: "https://x.test", userText: "", mentions: [{ kind: "test" as const, id: DECK_ID, label: "Voice Khata Headline test" }] };
    const res = await runChat({
      ctx: emptyCtx(),
      actor,
      messages: [{ id: "u1", role: "user", parts: [{ type: "text", text: "Review @Voice Khata Headline test and propose shipping its winner" }] }],
      reviewDeps: async () => h.deps,
      agentFlags: flagsOn,
    });
    const chunks: Record<string, unknown>[] = [];
    for (const line of (await res.text()).split("\n")) if (line.startsWith("data:") && !line.includes("[DONE]")) chunks.push(JSON.parse(line.slice(5)));
    const input = chunks.find((c) => c.type === "tool-input-available") as { toolName: string };
    assert.equal(input.toolName, "propose_ship");
    assert.ok(!chunks.some((c) => c.type === "tool-approval-request"), "a proposal has no chat approval step: the card is the approval");
    const output = chunks.find((c) => c.type === "tool-output-available") as { output: { card: ShipProposalCard } };
    assert.deepEqual([output.output.card.kind, output.output.card.canShip, output.output.card.winnerKey], ["shipProposal", true, "B"]);
    const text = chunks.filter((c) => c.type === "text-delta").map((c) => c.delta as string).join("");
    assert.match(text, /Nothing changes until you press Approve/);
    assert.doesNotMatch(text, /\bshipped\b/i);
    assert.deepEqual(h.writes, []);
  });

  it("never claims a ship or an undo", () => {
    const lines = [
      proposalLine({ tool: "propose_ship", ok: true, result: { canShip: true } }),
      proposalLine({ tool: "propose_ship", ok: true, result: { canShip: false } }),
      proposalLine({ tool: "propose_undo", ok: true, result: { canUndo: true } }),
      proposalLine({ tool: "propose_ship", ok: false, result: {} }),
    ];
    for (const l of lines) assert.doesNotMatch(l, /\b(has been|was) (shipped|undone)\b|\bis live\b|\d/);
  });
});

describe("approval card requests", () => {
  const card = { kind: "shipProposal" as const, deckId: DECK_ID, canShip: true, winnerKey: "B" };
  const click = { type: "click", isTrusted: true };

  it("sends approve: true only for a real click on a card that can ship", () => {
    assert.deepEqual(shipRequestFor(card, click), { method: "POST", url: `/api/decks/${DECK_ID}/ship`, body: { approve: true, winnerKey: "B" } });
    assert.equal(shipRequestFor(card, null), null, "no click, no request (render, effect or model output)");
    assert.equal(shipRequestFor(card, undefined), null);
    assert.equal(shipRequestFor(card, { type: "click", isTrusted: false }), null, "a script-made click is refused");
    assert.equal(shipRequestFor(card, { type: "keydown", isTrusted: true }), null);
    assert.equal(shipRequestFor({ ...card, canShip: false }, click), null);
    assert.equal(shipRequestFor({ ...card, winnerKey: null }, click), null);
  });

  it("undo posts to the undo route, with no approve body, only on a real click", () => {
    const u = { kind: "undoProposal" as const, deckId: "a b", canUndo: true };
    assert.deepEqual(undoRequestFor(u, click), { method: "POST", url: "/api/decks/a%20b/ship/undo" });
    assert.equal(undoRequestFor(u, null), null);
    assert.equal(undoRequestFor({ ...u, canUndo: false }, click), null);
  });

  it("a card offers its button only while its read is recent (a card from a saved chat asks again)", () => {
    const at = Date.parse("2026-11-15T13:12:00Z");
    const readAt = new Date(at).toISOString();
    assert.equal(isFresh(readAt, at + 60_000), true);
    assert.equal(isFresh(readAt, at + PROPOSAL_FRESH_MS), true);
    assert.equal(isFresh(readAt, at + PROPOSAL_FRESH_MS + 1), false);
    assert.equal(isFresh(readAt, at - 30_000), true, "a browser clock a little behind the server still counts");
    assert.equal(isFresh(undefined, at), false, "a card saved before read times existed");
    assert.equal(isFresh("not a time", at), false);
  });

  it("re-checks the review inside the click: posts only if still decided, not shipped, same winner", () => {
    const review = { decided: true, alreadyShipped: false, winnerKey: "B" };
    assert.equal(shipStaleReason({ winnerKey: "B" }, review), null);
    assert.match(String(shipStaleReason({ winnerKey: "B" }, { ...review, alreadyShipped: true })), /already shipped/);
    assert.match(String(shipStaleReason({ winnerKey: "B" }, { ...review, decided: false, winnerKey: null })), /no longer reports this test as decided/);
    assert.match(String(shipStaleReason({ winnerKey: "B" }, { ...review, winnerKey: "C" })), /now reports C as the winner, not B/);
  });
});

describe("Ask PitchSwipe to review", () => {
  it("builds a prompt the router and the scripted model answer with propose_ship, for the mentioned test", () => {
    const req = reviewRequest({ deckId: DECK_ID, label: "Voice Khata  Headline test" });
    assert.deepEqual(req.mention, { kind: "test", id: DECK_ID, label: "Voice Khata Headline test" });
    assert.ok(req.prompt.includes("@Voice Khata Headline test"));
    assert.ok(pickTools({ question: req.prompt, pathname: "/decks", mentions: [{ kind: "test" }] }).includes("propose_ship"));
    assert.deepEqual(readAskOpen(req), req);
  });

  it("an out-of-date undo card's 'Check again' asks for propose_undo on the same test", async () => {
    const req = undoReviewRequest({ deckId: DECK_ID, label: "Voice Khata Headline test" });
    assert.deepEqual(req.mention, { kind: "test", id: DECK_ID, label: "Voice Khata Headline test" });
    assert.ok(pickTools({ question: req.prompt, pathname: "/decks", mentions: [{ kind: "test" }] }).includes("propose_undo"));
    const run = reg.newRun(emptyCtx(), { ownerId: OWNER, pathname: "/decks", timeZone: "UTC", baseUrl: "https://x.test", userText: "", mentions: [req.mention] }, FLAGS_ON);
    const model = mockModel(run, req.prompt) as unknown as { doStream: (o: unknown) => Promise<{ stream: AsyncIterable<{ type: string; toolName?: string; input?: string }> }> };
    const parts: { type: string; toolName?: string; input?: string }[] = [];
    for await (const p of (await model.doStream({ prompt: [] })).stream) parts.push(p);
    const call = parts.find((p) => p.type === "tool-call");
    assert.equal(call?.toolName, "propose_undo");
    assert.deepEqual(JSON.parse(call?.input ?? "{}"), { deck: DECK_ID });
  });

  it("ignores a malformed open event", () => {
    for (const bad of [null, "x", { prompt: "" }, { prompt: "hi", mention: { kind: "product", id: "p", label: "x" } }, { prompt: "hi", mention: { kind: "test", id: "../x", label: "x" } }]) {
      assert.equal(readAskOpen(bad), null);
    }
  });
});

/* helpers -------------------------------------------------------------------------------- */

function samplePayload() {
  const d = sampleDeckData(DECK_ID, NOW)!;
  return buildResultsPayload({
    deck: { id: DECK_ID, productId: "sample-product", productName: "Voice Khata", label: "Headline test", variable: "headline", noun: "headline", flagName: DECK.flagName, status: "live", statusLabel: "Live" },
    cards: d.cards,
    controlKey: d.controlKey,
    aggregates: d.aggregates,
    flagsmith: d.flagsmith,
    claimants: d.claimants,
    reward: d.reward,
    targetRoles: d.targetRoles,
    now: NOW,
  });
}

function emptyCtx(): AskToolCtx {
  return { currentDeckId: DECK_ID, productName: "Voice Khata", decks: { [DECK_ID]: { id: DECK_ID, label: "Headline test", payload: samplePayload() } }, comments: async () => [], experiment: async () => null };
}
