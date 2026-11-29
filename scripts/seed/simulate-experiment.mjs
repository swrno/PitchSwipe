// Simulated traffic for ONE live test you choose, to show Flagsmith calling a winner (or, with --aa, correctly calling none).
// The hackathon rules allow simulated traffic. Nothing here decides or ships a winner: Flagsmith decides, the founder approves.
//
//   npm run simulate:experiment -- --deck <deck id or slug>                          dry run: prints the plan, writes nothing
//   npm run simulate:experiment -- --deck <deck id or slug> --yes                    writes (needs MONGODB_URI, Firebase admin and Flagsmith env in the shell)
//   ... --rates A=0.10,B=0.22,C=0.12   claim rate per variant (default: B clearly higher)
//   ... --owner-email you@example.com  also check that this account owns the deck (recommended)
//   ... --max 600 --batch 40 --yes-rate 0.6 --poll-seconds 60 --wait-minutes 15 --seed 1
//
//   npm run simulate:experiment -- --aa --owner-email you@example.com                A/A check: creates (with --yes) or reuses a test named "A/A check ..."
//   npm run simulate:experiment -- --aa --owner-email you@example.com --yes          with two identical versions and equal rates; expected result: no winner
//   ... --aa --owner-email you@example.com --fresh --yes   archives the existing A/A check (through the app, so its Flagsmith experiment is
//                                                          closed the usual way) and starts a new one
//
// How it works: each swiper is a database-only user (firebaseUid "sim-<guid>", a fake example.com email,
// role and state from a fixed seeded distribution; never a Firebase account), driven through the SAME server code the real routes use
// (src/features/swipe/server/service.ts nextCard + submitResponse, src/features/claims/server/service.ts claimReward) with the app's
// own dependencies. So the variant comes from Flagsmith (local split if Flagsmith is down), and per swiper the order is
// $flag_exposure, then the answer (answer_positive), then reward_claim for the share that claims. They swipe as "u:<user id>" on the
// test's personal link, counted like any signed-in swiper, and claim with their own email, so Results shows the claims as "joined".
// Claim emails are fake, on example.com, and never printed.
// It keeps going until every card has at least 50 counted swipers and Flagsmith reports >= 95% chance to win for one variant,
// or until --max swipers. It polls the app's own results refresh (Flagsmith allows one refresh per 5 minutes).
// Re-running continues where it stopped (same guids are skipped). Prints counts and status only: no URI, keys, emails or tokens.
import { register } from "node:module";
import { defaultRates, driveSwiper, hashString, parseRates, rng, simGuid, stopStatus, withFlagsmithRetry } from "./simulate-lib.mjs";

register("./mongoose-hooks.mjs", import.meta.url);

const argValue = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const has = (name) => process.argv.includes(name);
const write = has("--yes");
const aa = has("--aa");
const fresh = has("--fresh");
const deckArg = argValue("--deck");
const ownerEmail = argValue("--owner-email");
const num = (name, fallback) => {
  const raw = argValue(name);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) fail(`${name} must be a positive number.`);
  return n;
};
const MAX = Math.floor(num("--max", 600));
const BATCH = Math.floor(num("--batch", 40));
const YES_RATE = num("--yes-rate", 0.6);
const POLL_MS = num("--poll-seconds", 60) * 1000;
const WAIT_MS = num("--wait-minutes", 15) * 60 * 1000;
const SEED = Math.floor(num("--seed", 1));
const MIN_PER_CARD = 50;
const AA_NAME = "A/A check: equal versions";

function fail(message) {
  console.error(`simulate:experiment: ${message}`);
  process.exit(1);
}
const say = (line) => console.log(`simulate:experiment: ${line}`);

if (aa && deckArg) fail("--aa makes or reuses its own test. Do not combine it with --deck.");
if (fresh && !aa) fail("--fresh only goes with --aa.");
if (aa && !ownerEmail) fail("--aa needs --owner-email: the account that will own the A/A check.");
if (!aa && !deckArg) fail("--deck <id or slug> is required. This script never picks a test for you.");
if (!process.env.MONGODB_URI) fail("MONGODB_URI is not set (needed to read the test, even for a dry run).");
if (process.env.PITCHSWIPE_DEMO === "1") fail("PITCHSWIPE_DEMO=1 would use the in-memory demo store. Unset it.");

const { connectDb } = await import("../../src/shared/lib/db.ts");
const models = await import("../../src/models/index.ts");
const { Deck, Card, Response, Claim, User } = models;
const service = await import("../../src/features/decks/server/service.ts");
const { validateDeck } = await import("../../src/features/decks/validate.ts");
const { validateProduct } = await import("../../src/features/decks/product.ts");
const { decideDeck } = await import("../../src/features/results/decision.ts");
const { IDEAS, deckInput } = await import("./feed-ideas.mjs");
const mongoose = (await import("mongoose")).default;

const redact = (t) => String(t).split(process.env.MONGODB_URI).join("<MONGODB_URI>");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (x) => `${Math.round(x * 100)}%`;

/** The A/A test: same headline twice. The second copy has a doubled inner space, which renders identically but passes the
 *  "versions must differ" publish check (the wizard refuses identical versions on purpose, so this goes through the services). */
function aaBodies(productId) {
  const idea = IDEAS[0];
  const text = idea.headlines[0];
  const input = deckInput(idea, "headline", productId);
  input.cards = [
    { variantKey: "A", value: text },
    { variantKey: "B", value: text.replace(" ", "  ") },
  ];
  const product = {
    name: AA_NAME,
    icon: "AA",
    category: "Two identical versions: no winner expected",
    industry: idea.industry,
    showOwnerName: false,
    targetUsers: [],
    audience: { who: "everyone", states: [], interests: [] },
  };
  return { product, deck: { ...input, publish: true } };
}

async function ownerFromEmail(email) {
  const { getFirebaseAdminAuth } = await import("../../src/shared/lib/firebase/admin.ts");
  let fb;
  try {
    fb = await getFirebaseAdminAuth().getUserByEmail(email);
  } catch (error) {
    if (error?.code === "auth/user-not-found") fail("no Firebase account has that email.");
    throw error;
  }
  const user = await User.findOne({ firebaseUid: fb.uid }).select("_id").lean();
  if (!user) fail(`Firebase account ${fb.uid.slice(0, 6)}... has no profile in the database yet.`);
  return String(user._id);
}

try {
  await connectDb();
  say(`database "${mongoose.connection.name}" connected, ${write ? "WRITE mode (--yes)" : "dry run (read only)"}`);

  let deckDoc;
  let ownerId = ownerEmail ? await ownerFromEmail(ownerEmail) : undefined;
  if (ownerEmail) say("owner account found");

  if (aa) {
    const bodies = aaBodies("000000000000000000000000");
    const p = validateProduct(bodies.product);
    const d = validateDeck(bodies.deck, "publish");
    if (!p.ok || !d.ok) fail(`the A/A test does not pass the publish checks: ${JSON.stringify([...p.errors, ...d.errors]).slice(0, 300)}`);
    const products = await service.listProducts(ownerId);
    const existing = products.find((x) => x.name === AA_NAME);
    const decks = existing ? (await service.listDecks(ownerId)).filter((x) => x.productId === existing.id && x.status === "live") : [];
    if (decks.length && fresh) {
      if (!write) say(`--fresh: would archive ${decks.length} live A/A check test(s) and create a new one.`);
      else {
        for (const old of decks) {
          const archived = await service.patchDeck(ownerId, old._id, { archived: true });
          if (!archived.ok) fail(`could not archive the old A/A check ${old._id.slice(-6)}: ${archived.error}`);
          say(`archived the old A/A check ${old._id.slice(-6)} through the app (its Flagsmith experiment is closed the usual way)`);
        }
      }
    }
    if (decks.length && !fresh) {
      deckDoc = decks[decks.length - 1];
      say(`A/A check exists: reusing test ${deckDoc._id.slice(-6)}`);
    } else if (!write) {
      say(`would create product "${AA_NAME}" with one live headline test: 2 identical versions (A, B), not listed in the public feed.`);
    } else {
      let productId = existing?.id;
      if (!productId) {
        const made = await service.createProduct(ownerId, bodies.product);
        if (!made.ok) fail(`could not create the A/A product: ${made.error}`);
        productId = made.value.id;
      }
      const created = await service.createDeck(ownerId, { ...bodies.deck, productId });
      if (!created.ok) fail(`could not publish the A/A test: ${created.error} ${(created.errors ?? []).map((e) => e.message).join(" ")}`);
      deckDoc = created.value;
      await Deck.updateOne({ _id: deckDoc._id }, { $set: { listedInFeed: false } }); // reachable by its link only
      say(`created the A/A check, test ${deckDoc._id.slice(-6)}, ${deckDoc.experimentId ? "with a Flagsmith experiment" : "WITHOUT a Flagsmith experiment (local split only)"}`);
    }
  } else {
    const filter = /^[0-9a-f]{24}$/i.test(deckArg) ? { _id: deckArg } : { slug: deckArg };
    const found = await Deck.findOne(filter).lean();
    if (!found) fail("no test with that id or slug.");
    if (ownerId && String(found.ownerId) !== ownerId) fail("that test belongs to a different account than --owner-email. Nothing done.");
    deckDoc = { ...found, _id: String(found._id) };
  }

  // Dry run before anything exists (A/A not created yet): print what a real run would do and stop.
  if (!deckDoc) {
    say(`plan: equal claim rate 15% on both versions, until each has ${MIN_PER_CARD} counted swipers (cap ${MAX}); expected result: no winner.`);
    say("dry run, nothing written. Add --yes to write.");
    process.exit(0);
  }

  const deckId = String(deckDoc._id);
  const cards = (await Card.find({ deckId }).select("variantKey").sort({ variantKey: 1 }).lean()).map((c) => ({ id: String(c._id), key: c.variantKey }));
  if (cards.length < 2) fail("that test has fewer than 2 versions.");
  if (deckDoc.status !== "live") fail(`that test is "${deckDoc.status}", not live. Simulated swipes only go to live tests.`);
  if (!deckDoc.experimentId) fail("that test has no Flagsmith experiment (local split), so Flagsmith cannot call a winner. Nothing done.");
  const keys = cards.map((c) => c.key);
  const controlKey = keys[0];
  const rates = argValue("--rates") ? parseRates(argValue("--rates"), keys) : defaultRates(keys, { aa });
  if (Math.max(...Object.values(rates)) > YES_RATE) fail("--yes-rate must be at least the highest claim rate.");
  const counted = async () => Object.fromEntries(await Promise.all(cards.map(async (c) => [c.key, await Response.countDocuments({ deckId, cardId: c.id, valid: true, counted: true })])));
  const before = await counted();
  say(`test ${deckId.slice(-6)} (${deckDoc.variable}, ${keys.length} versions: ${keys.join(", ")}), control ${controlKey}, status ${deckDoc.status}${deckDoc.example ? ", marked as an example" : ""}`);
  say(`counted swipers now: ${keys.map((k) => `${k}:${before[k]}`).join(" ")}`);
  say(`plan: simulated users "sim-..." (database only, fake example.com emails), up to ${MAX} (batches of ${BATCH}), claim rates ${keys.map((k) => `${k}=${pct(rates[k])}`).join(" ")}, yes rate ${pct(YES_RATE)}${aa ? ", A/A (equal rates, expected: no winner)" : ""}`);
  say(`order per swiper: $flag_exposure, answer, then reward_claim for the claiming share. Stops at >= ${MIN_PER_CARD} counted per version and >= 95% chance for one version, or at --max. Polls Flagsmith every ${POLL_MS / 1000}s for up to ${WAIT_MS / 60000} min after each batch.`);
  if (!write) {
    say("dry run, nothing written. Add --yes to write.");
    process.exit(0);
  }

  // ---- Write mode: same code path as the real routes. ----
  const swipeSvc = await import("../../src/features/swipe/server/service.ts");
  const claimSvc = await import("../../src/features/claims/server/service.ts");
  const swipeServer = await import("../../src/features/swipe/server/server.ts");
  const claimsServer = await import("../../src/features/claims/server/server.ts");
  const flagsmith = await import("../../src/features/flagsmith/index.ts");
  const svc = { nextCard: swipeSvc.nextCard, submitResponse: swipeSvc.submitResponse, claimReward: claimSvc.claimReward };

  const stats = { assignFails: 0 };
  const baseDeps = await swipeServer.defaultDeps();
  const swipeDeps = withFlagsmithRetry({
    ...baseDeps,
    async assign(...args) {
      try {
        return await baseDeps.assign(...args);
      } catch (error) {
        stats.assignFails++;
        throw error; // nextCard falls back to the local split, as the app does
      }
    },
  });
  const claimsDeps = await claimsServer.claimsDeps();
  const byCardId = new Map(cards.map((c) => [c.id, c.key]));
  const swipeDeck = await swipeDeps.store.getDeckById(deckId);
  if (!swipeDeck) fail("the swipe store cannot read that test.");

  // Database-only user per simulated swiper (never Firebase): upserted by its fixed firebaseUid, so a re-run finds the same user.
  const userIds = new Map();
  async function ensureUser(profile) {
    const known = userIds.get(profile.firebaseUid);
    if (known) return known;
    const { firebaseUid, name, email, role, state, interests } = profile;
    const user = await User.findOneAndUpdate(
      { firebaseUid },
      { $setOnInsert: { firebaseUid, name, email, emailVerified: true, roles: ["swiper"], role, state, interests, counting: true, qualityScore: 85, checkReasons: [], createdAt: new Date() } },
      { upsert: true, returnDocument: "after", lean: true },
    );
    const id = String(user._id);
    userIds.set(firebaseUid, id);
    return id;
  }

  const tally = { processed: 0, already: 0, ok: 0, counted: 0, yes: 0, claimed: 0, claimEvents: 0, answerEvents: 0, skipped: 0, failed: 0 };
  const per = Object.fromEntries(keys.map((k) => [k, { swipers: 0, claims: 0 }]));
  let index = 0;

  async function sendBatch(size) {
    const todo = Array.from({ length: size }, () => index++);
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const i = todo[next++];
        const guid = simGuid(deckId, i, SEED);
        // Each swiper has its own dice, so a run with the same --seed repeats whatever the order of the requests.
        const swiperRandom = rng(hashString(`${SEED}:${deckId}:${i}`));
        try {
          const r = await driveSwiper({
            svc, swipeDeps, claimsDeps, deck: swipeDeck, guid, ensureUser, rates, yesRate: YES_RATE, random: swiperRandom,
            dwellMs: 2500 + Math.floor(swiperRandom() * 7000), variantOfCard: (id) => byCardId.get(id),
          });
          tally.processed++;
          if (r.status === "already") tally.already++;
          else if (r.status !== "ok") tally.skipped++;
          else {
            tally.ok++;
            per[r.variant].swipers++;
            if (r.counted) tally.counted++;
            if (r.yes) tally.yes++;
            if (r.answerSent) tally.answerEvents++;
            if (r.claimed) { tally.claimed++; per[r.variant].claims++; }
            if (r.claimSent) tally.claimEvents++;
          }
        } catch (error) {
          tally.failed++;
          if (tally.failed <= 3) console.warn(`simulate:experiment: one swiper failed: ${redact(error?.message ?? error).slice(0, 160)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: 5 }, worker));
  }

  async function poll() {
    try {
      const out = await flagsmith.getExperimentResults(deckDoc.experimentId, {
        flagName: deckDoc.flagName,
        cardIds: Object.fromEntries(cards.map((c) => [c.key, c.id])),
        controlKey,
        rewardMetricId: deckDoc.rewardMetricId,
      });
      if (!out.results) return { decision: "collecting", line: "Flagsmith has no results yet" };
      const decision = decideDeck(out.results, controlKey);
      const cardsLine = out.results.cards.map((c) => `${c.variantKey}:${c.identities} ids, ${pct(c.chanceToBeatControl)} chance`).join(" | ");
      return {
        decision: decision.status,
        winner: decision.status === "decided" ? decision.winner.variantKey : undefined,
        line: `Flagsmith: ${decision.status}${decision.status === "decided" ? ` (${decision.winner.variantKey})` : ""}, ${cardsLine}${out.results.srmWarning ? ", SRM warning" : ""}${out.refreshed ? "" : ` (refresh ${out.refreshSkipped ?? "skipped"})`}`,
      };
    } catch (error) {
      return { decision: "collecting", line: `Flagsmith results unavailable: ${redact(error?.message ?? error).slice(0, 120)}` };
    }
  }

  let last = { decision: "collecting", line: "" };
  let lastBatchAt = 0;
  for (;;) {
    const have = await counted();
    const enough = keys.every((k) => have[k] >= MIN_PER_CARD);
    if (stopStatus({ countedByCard: have, min: MIN_PER_CARD, decision: last.decision, swiped: 0, max: MAX }).reason === "decided") break;
    const waitedOut = Date.now() - lastBatchAt >= WAIT_MS;
    if (index < MAX && (!enough || waitedOut)) {
      await sendBatch(Math.min(BATCH, MAX - index));
      lastBatchAt = Date.now();
      const now = await counted();
      say(`sent ${index} swipers so far; counted ${keys.map((k) => `${k}:${now[k]}`).join(" ")}; claims ${keys.map((k) => `${k}:${per[k].claims}`).join(" ")}`);
    } else if (index >= MAX && (!enough || waitedOut)) {
      break; // cap reached and Flagsmith had its time
    } else {
      await sleep(POLL_MS);
    }
    last = await poll();
    say(last.line);
  }

  const after = await counted();
  const exposed = await Response.countDocuments({ deckId, exposedToFlagsmith: true });
  const claimsStored = await Claim.countDocuments({ deckId, email: /^sim-.*@example\.com$/ });
  say(`done. Swipers handled ${tally.processed} (${tally.already} already done, ${tally.skipped} skipped, ${tally.failed} failed); new answers ${tally.ok}, yes ${tally.yes}, claims ${tally.claimed}.`);
  say(`Flagsmith events accepted: answer_positive ${tally.answerEvents}, reward_claim ${tally.claimEvents}; responses with an exposure on file: ${exposed}.`);
  say(`counted per version: ${keys.map((k) => `${k}:${after[k]}`).join(" ")}; simulated claims stored: ${claimsStored}; Flagsmith variant lookups that fell back to the local split: ${stats.assignFails}.`);
  if (last.decision === "decided") say(`RESULT: Flagsmith called a winner (${last.winner}). Nothing is shipped: the founder approves it on the Review and ship screen.${aa ? " (For an A/A check this is a false alarm, expected in about 1 of 20 runs at a 95% bar.)" : ""}`);
  else say(`RESULT: no winner called (${last.decision}).${aa ? " That is the expected answer for two identical versions." : " Flagsmith can need a few more minutes, or the gap is too small: run again to add swipers."}`);
} catch (error) {
  console.error(`simulate:experiment: failed: ${redact(error?.message ?? error)}`);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect().catch(() => {});
}
process.exit(process.exitCode ?? 0);
