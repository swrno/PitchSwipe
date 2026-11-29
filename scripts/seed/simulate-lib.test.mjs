// Run: npm test -- seed
// The simulator's pure helpers, and its per-swiper driver run through the app's REAL swipe and claim services on in-memory
// stores with a fake Flagsmith (an array of events). Nothing here touches MongoDB, Firebase or Flagsmith.
import test from "node:test";
import assert from "node:assert/strict";

import { decideSwiper, defaultRates, driveSwiper, parseRates, rng, simEmail, simGuid, simProfile, stopStatus, withFlagsmithRetry } from "./simulate-lib.mjs";
import { examplesPlan, exampleName, MAX_EXAMPLES } from "./example-plan.mjs";
import { FEED_VARIABLES, IDEAS, deckInput, productInput } from "./feed-ideas.mjs";
import { validateDeck } from "../../src/features/decks/validate.ts";
import { validateProduct } from "../../src/features/decks/product.ts";
import { aggregateSwipes, toSwipeRows } from "../../src/features/results/aggregate.ts";
import { ROLES, STATES } from "../../src/shared/lib/lists.ts";
import { isValidGuid, guestKey, parseUserKey } from "../../src/features/swipe/identity.ts";
import { nextCard, submitResponse } from "../../src/features/swipe/server/service.ts";
import { claimReward } from "../../src/features/claims/server/service.ts";
import { createMemorySwipeStore } from "../../src/features/swipe/server/store-memory.ts";
import { createMemoryClaimsStore } from "../../src/features/claims/server/store-memory.ts";
import { sampleSwipeDecks } from "../../src/shared/lib/testing/sample-swipe-decks.ts";

test("rates: parsed, validated, and complete", () => {
  assert.deepEqual(parseRates("A=0.10,B=0.22,C=0.12", ["A", "B", "C"]), { A: 0.1, B: 0.22, C: 0.12 });
  assert.throws(() => parseRates("A=0.1", ["A", "B"]), /missing B/);
  assert.throws(() => parseRates("A=0.1,B=2", ["A", "B"]), /between 0 and 1/);
  assert.throws(() => parseRates("A=0.1,Z=0.2", ["A", "B"]), /not in this test/);
  assert.throws(() => parseRates("A=0.1,A=0.2,B=0.1", ["A", "B"]), /twice/);
  const d = defaultRates(["A", "B", "C"]);
  assert.ok(d.B > d.A * 1.5 && d.B > d.C * 1.5, "one variant is clearly higher by default");
  const aa = defaultRates(["A", "B"], { aa: true });
  assert.equal(aa.A, aa.B);
});

test("guids are stable, valid guest guids, and emails are fake on example.com", () => {
  const g = simGuid("65f000000000000000000001", 7);
  assert.equal(g, simGuid("65f000000000000000000001", 7));
  assert.notEqual(g, simGuid("65f000000000000000000001", 8));
  assert.ok(isValidGuid(g));
  assert.equal(guestKey(g), `g:${g}`);
  assert.match(simEmail(g), /^sim-[0-9a-f]+@example\.com$/);
});

test("decideSwiper: claim rate and yes rate come out as asked, claimers always said yes", () => {
  const r = rng(5);
  let yes = 0, claim = 0;
  const n = 20000;
  for (let i = 0; i < n; i++) {
    const d = decideSwiper(r, 0.2, 0.6);
    if (d.claim) assert.ok(d.yes);
    yes += d.yes; claim += d.claim;
  }
  assert.ok(Math.abs(claim / n - 0.2) < 0.015, `claim ${claim / n}`);
  assert.ok(Math.abs(yes / n - 0.6) < 0.015, `yes ${yes / n}`);
  assert.throws(() => decideSwiper(r, 0.7, 0.6), /yes-rate/);
});

test("stop rule: needs 50 per card AND a decision, or the cap", () => {
  assert.equal(stopStatus({ countedByCard: { A: 60, B: 49 }, decision: "decided", swiped: 120, max: 600 }).done, false);
  assert.equal(stopStatus({ countedByCard: { A: 60, B: 60 }, decision: "too_close", swiped: 120, max: 600 }).done, false);
  assert.deepEqual(stopStatus({ countedByCard: { A: 60, B: 60 }, decision: "decided", swiped: 120, max: 600 }), { done: true, reason: "decided" });
  assert.equal(stopStatus({ countedByCard: { A: 10, B: 10 }, decision: "collecting", swiped: 600, max: 600 }).reason, "max");
});

test("retry: 429 is retried, a plain error is not", async () => {
  let n = 0;
  const deps = withFlagsmithRetry(
    { assign: async () => { if (n++ < 2) throw Object.assign(new Error("rate"), { status: 429 }); return { variant: "control" }; }, trackExposure: async () => { throw new Error("boom"); }, trackAnswerPositive: async () => {} },
    { sleep: async () => {} },
  );
  assert.deepEqual(await deps.assign(), { variant: "control" });
  assert.equal(n, 3);
  await assert.rejects(() => deps.trackExposure(), /boom/);
});

/** The real services on in-memory stores; Flagsmith is an event list. */
function world() {
  const decks = sampleSwipeDecks().map((d) => ({ ...d, experimentId: "exp-1" }));
  const deck = decks.find((d) => d.slug === "voice-khata-headline");
  const store = createMemorySwipeStore(decks);
  const claimsStore = createMemoryClaimsStore(() => store.responses());
  const events = [];
  const swipeDeps = {
    store,
    secret: "test-secret-0123456789abcdef",
    now: Date.now,
    paidSwiping: async () => false,
    async assign(d, key) { events.push("assign"); return { variant: d.cards[(key.length) % d.cards.length].variantKey === "A" ? "control" : d.cards[1].variantKey, value: undefined }; },
    async trackExposure() { events.push("$flag_exposure"); },
    async trackAnswerPositive() { events.push("answer_positive"); },
  };
  const claimsDeps = {
    store: claimsStore,
    swipeStore: store,
    secret: swipeDeps.secret,
    now: Date.now,
    paidSwiping: async () => false,
    async trackRewardClaim() { events.push("reward_claim"); },
  };
  const byCard = new Map(deck.cards.map((c) => [c.id, c.variantKey]));
  // A database-only user per profile (the script upserts in MongoDB): same firebaseUid, same id.
  const users = new Map();
  const ensureUser = async (p) => {
    if (!users.has(p.firebaseUid)) users.set(p.firebaseUid, { id: (users.size + 1).toString(16).padStart(24, "a"), email: p.email });
    return users.get(p.firebaseUid).id;
  };
  const claimEmails = [];
  const saveClaim = claimsStore.saveClaim;
  claimsStore.saveClaim = async (input) => { claimEmails.push(input.email); return saveClaim(input); };
  return { users, ensureUser, claimEmails, deck, store, swipeDeps, claimsDeps, events, byCard };
}
const svc = { nextCard, submitResponse, claimReward };

test("driver: a claiming swiper sends exposure, then the answer, then reward_claim, through the app's services", async () => {
  const w = world();
  const guid = simGuid(w.deck.id, 1);
  const rates = { A: 1, B: 1, C: 1 }; // everyone claims
  const r = await driveSwiper({ svc, swipeDeps: w.swipeDeps, claimsDeps: w.claimsDeps, deck: w.deck, guid, ensureUser: w.ensureUser, rates, yesRate: 1, random: rng(1), dwellMs: 3000, variantOfCard: (id) => w.byCard.get(id) });
  assert.equal(r.status, "ok");
  assert.ok(r.counted && r.yes && r.claimed && r.claimSent);
  assert.deepEqual(w.events.filter((e) => e !== "assign"), ["$flag_exposure", "answer_positive", "reward_claim"]);
  const saved = [...w.store.responses()];
  assert.equal(saved.length, 1);
  assert.match(saved[0].swiperKey, /^u:[0-9a-f]{24}$/, "a database user, not a guest");
  assert.equal(saved[0].swiperKey, `u:${w.users.get(`sim-${guid}`).id}`);
  assert.equal(saved[0].region, simProfile(guid).state);
  assert.equal(saved[0].role, simProfile(guid).role);
  assert.equal(saved[0].source, "link");
  assert.equal(saved[0].counted, true);
  assert.equal(saved[0].valid, true);
  assert.equal(saved[0].exposedToFlagsmith, true);
});

test("driver: a no sends the exposure only; no claim without a yes; a repeat guid is skipped", async () => {
  const w = world();
  const guid = simGuid(w.deck.id, 2);
  const common = { svc, swipeDeps: w.swipeDeps, claimsDeps: w.claimsDeps, deck: w.deck, guid, ensureUser: w.ensureUser, yesRate: 0.5, dwellMs: 4000, variantOfCard: (id) => w.byCard.get(id) };
  const r = await driveSwiper({ ...common, rates: { A: 0, B: 0, C: 0 }, random: () => 0.99 });
  assert.equal(r.status, "ok");
  assert.equal(r.yes, false);
  assert.equal(r.claimed, false);
  assert.deepEqual(w.events.filter((e) => e !== "assign"), ["$flag_exposure"]);
  assert.deepEqual(await driveSwiper({ ...common, rates: { A: 1, B: 1, C: 1 }, random: () => 0 }), { status: "already" });
  assert.equal([...w.store.responses()].length, 1);
});

test("driver: a card the swiper answers in under 2 s is not counted and never claims", async () => {
  const w = world();
  const r = await driveSwiper({ svc, swipeDeps: w.swipeDeps, claimsDeps: w.claimsDeps, deck: w.deck, guid: simGuid(w.deck.id, 3), ensureUser: w.ensureUser, rates: { A: 1, B: 1, C: 1 }, yesRate: 1, random: () => 0, dwellMs: 1000, variantOfCard: (id) => w.byCard.get(id) });
  assert.equal(r.counted, false);
  assert.equal(r.claimed, false);
  assert.ok(!w.events.includes("reward_claim") && !w.events.includes("$flag_exposure"));
});

test("example tests: 8 to 10, labelled, distinct products, and every one passes the publish checks", () => {
  assert.throws(() => examplesPlan(7), /8 to 10/);
  assert.throws(() => examplesPlan(11), /8 to 10/);
  for (const n of [8, 10]) {
    const plan = examplesPlan(n);
    assert.equal(plan.length, n);
    assert.equal(new Set(plan.map((x) => x.idea.name)).size, n, "one product each");
    assert.ok(new Set(plan.map((x) => x.variable)).size >= 3, "mixed test types");
    for (const { idea, variable } of plan) {
      assert.match(idea.name, /^Example: /);
      assert.ok(idea.name.length <= 60);
      assert.ok(FEED_VARIABLES.includes(variable));
      assert.ok(validateProduct(productInput(idea)).ok, idea.name);
      const d = validateDeck(deckInput(idea, variable, "000000000000000000000000"), "publish");
      assert.ok(d.ok, `${idea.name}: ${JSON.stringify(d.errors)}`);
    }
  }
  assert.equal(exampleName("Example: X"), "Example: X");
  assert.equal(MAX_EXAMPLES, 10);
  assert.ok(IDEAS.length >= MAX_EXAMPLES);
});

test("the A/A test's two versions look identical but pass the publish check", () => {
  const text = IDEAS[0].headlines[0];
  const input = deckInput(IDEAS[0], "headline", "000000000000000000000000");
  input.cards = [{ variantKey: "A", value: text }, { variantKey: "B", value: text.replace(" ", "  ") }];
  assert.ok(validateDeck(input, "publish").ok);
  assert.equal(input.cards[0].value.replace(/\s+/g, " "), input.cards[1].value.replace(/\s+/g, " "), "same words once whitespace collapses");
});

test("sim users: stable, database-only profiles with a valid role and state, fake email", () => {
  const g = simGuid("65f000000000000000000001", 4);
  assert.deepEqual(simProfile(g), simProfile(g));
  const p = simProfile(g);
  assert.equal(p.firebaseUid, `sim-${g}`);
  assert.match(p.email, /@example\.com$/);
  assert.ok(ROLES.includes(p.role) && STATES.includes(p.state));
  const states = new Set(Array.from({ length: 60 }, (_, i) => simProfile(simGuid("d", i)).state));
  assert.ok(states.size >= 4, "a spread of states for the Location card");
});

test("results: simulated claims count as joined (swiper email = claim email), and a re-run adds nothing", async () => {
  const w = world();
  const run = (i) => driveSwiper({ svc, swipeDeps: w.swipeDeps, claimsDeps: w.claimsDeps, deck: w.deck, guid: simGuid(w.deck.id, i), ensureUser: w.ensureUser, rates: { A: 0.5, B: 0.5, C: 0.5 }, yesRate: 0.8, random: rng(1000 + i), dwellMs: 3000, variantOfCard: (id) => w.byCard.get(id) });
  const first = [];
  for (let i = 0; i < 60; i++) first.push(await run(i));
  const claimed = first.filter((r) => r.claimed).length;
  assert.ok(claimed > 10);
  assert.deepEqual((await run(0)).status, "already");
  assert.equal(w.users.size, 60, "same guid, same user");

  // The same join rule as src/features/results/server/load.ts: a swipe is "joined" when its swiper's account email is a claim email.
  const emailById = new Map([...w.users.values()].map((u) => [u.id, u.email]));
  const claimSet = new Set(w.claimEmails.map((e) => e.toLowerCase()));
  const cardKeys = w.deck.cards.map((c) => c.variantKey);
  const keyOf = new Map(w.deck.cards.map((c) => [c.id, c.variantKey]));
  const rows = [...w.store.responses()].filter((r) => r.counted && r.valid).map((r) => ({
    cardKey: keyOf.get(r.cardId), source: r.source, isTargetUser: r.isTargetUser, answer: r.answer, region: r.region, interests: [],
    joined: claimSet.has(emailById.get(parseUserKey(r.swiperKey)).toLowerCase()), valid: r.valid, counted: r.counted,
  }));
  const agg = aggregateSwipes(toSwipeRows(rows), cardKeys);
  assert.equal(agg.total.swipers, 60);
  assert.equal(agg.total.joined, claimed, "every simulated claim shows as joined");
  assert.ok(agg.location.length >= 3, "Location card has states to show");
  assert.ok(agg.target.length >= 1);
});
