// Pure helpers and the per-swiper driver for scripts/seed/simulate-experiment.mjs. No connection here: the driver gets the
// app's own swipe and claim services and their dependencies from the caller, so tests can run it with fakes.

/** Small deterministic generator (same one seed-swipes.mjs uses), so a run with the same --seed repeats. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const hashString = (s) => [...String(s)].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);

/** "A=0.1,B=0.22" -> { A: 0.1, B: 0.22 }. Every variant must be named once, every rate in 0..1. */
export function parseRates(text, keys) {
  const out = {};
  for (const part of String(text).split(",").map((p) => p.trim()).filter(Boolean)) {
    const m = /^([A-Za-z])=(\d*\.?\d+)$/.exec(part);
    if (!m) throw new Error(`Bad rate "${part}". Use A=0.10,B=0.22.`);
    const key = m[1].toUpperCase();
    if (!keys.includes(key)) throw new Error(`Variant ${key} is not in this test (${keys.join(", ")}).`);
    if (key in out) throw new Error(`Variant ${key} is listed twice.`);
    const rate = Number(m[2]);
    if (!(rate >= 0 && rate <= 1)) throw new Error(`Rate for ${key} must be between 0 and 1.`);
    out[key] = rate;
  }
  const missing = keys.filter((k) => !(k in out));
  if (missing.length) throw new Error(`Give a rate for every variant (missing ${missing.join(", ")}).`);
  return out;
}

/** Default claim rates: one variant clearly higher (B), or the same for all in A/A mode. */
export function defaultRates(keys, { aa = false } = {}) {
  if (aa) return Object.fromEntries(keys.map((k) => [k, 0.15]));
  return Object.fromEntries(keys.map((k, i) => [k, i === 0 ? 0.1 : i === 1 ? 0.22 : 0.12]));
}

/**
 * A stable guest guid per (deck, index, seed). 8-64 URL-safe characters and not 24 hex digits, so the app reads it as a
 * guest guid (key "g:<guid>"), never as a user id.
 */
export function simGuid(deckId, index, seed = 1) {
  return `sim-${hashString(`${deckId}:${index}:${seed}`).toString(16).padStart(8, "0")}${hashString(`${seed}:${index}:${deckId}`).toString(16).padStart(8, "0")}`;
}

/** Clearly fake and on a reserved domain (RFC 2606). Never a real address. */
export function simEmail(guid) {
  return `${guid}@example.com`;
}

const pickWeighted = (r, items) => {
  const total = items.reduce((n, [, w]) => n + w, 0);
  let x = r() * total;
  for (const [v, w] of items) if ((x -= w) < 0) return v;
  return items[0][0];
};
const STATE_WEIGHTS = [["Maharashtra", 22], ["Karnataka", 18], ["Delhi", 16], ["Tamil Nadu", 14], ["Uttar Pradesh", 12], ["West Bengal", 10], ["Gujarat", 8]];
const ROLE_WEIGHTS = [["Salaried", 24], ["Student", 20], ["Shop owner", 14], ["Homemaker", 12], ["Freelancer", 10], ["Business owner", 8], ["Farmer", 6], ["Driver", 3], ["Doctor", 3]];
const INTEREST_WEIGHTS = [["Food", 20], ["Retail", 16], ["Education", 14], ["Finance", 14], ["Healthcare", 12], ["Travel", 10], ["Fitness", 8], ["Fashion", 6]];

/**
 * The simulated swiper's database-only profile (never a Firebase user), drawn from a fixed distribution seeded by the guid, so
 * the same guid is always the same person. All of it is simulated, like the traffic.
 */
export function simProfile(guid) {
  const r = rng(hashString(`profile:${guid}`));
  const interests = new Set();
  while (interests.size < 2) interests.add(pickWeighted(r, INTEREST_WEIGHTS));
  return {
    firebaseUid: `sim-${guid}`,
    email: simEmail(guid),
    name: "Simulated swiper",
    role: pickWeighted(r, ROLE_WEIGHTS),
    state: pickWeighted(r, STATE_WEIGHTS),
    interests: [...interests],
  };
}

/**
 * One swiper's answer. `rate` is the share of swipers on this variant that claim the reward (the event the experiment
 * measures); `yesRate` is how many say yes at all (everyone who claims said yes first).
 */
export function decideSwiper(r, rate, yesRate) {
  if (yesRate < rate) throw new Error("--yes-rate must be at least the highest claim rate.");
  const claim = r() < rate;
  const yes = claim || r() < (yesRate - rate) / (1 - rate || 1);
  return { yes, claim };
}

/** Stop rule: every card has min counted swipers AND Flagsmith decided, or we reached the cap. */
export function stopStatus({ countedByCard, min = 50, decision, swiped, max }) {
  const enough = Object.values(countedByCard).length > 0 && Object.values(countedByCard).every((n) => n >= min);
  if (enough && decision === "decided") return { done: true, reason: "decided" };
  if (swiped >= max) return { done: true, reason: "max" };
  return { done: false, reason: enough ? "waiting for Flagsmith" : "collecting" };
}

/** Wraps swipe dependencies so a Flagsmith 429/5xx is retried with backoff, instead of storing an answer with no event. */
export function withFlagsmithRetry(deps, { sleep = (ms) => new Promise((r) => setTimeout(r, ms)), tries = 6 } = {}) {
  const retry = (fn) => async (...args) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn(...args);
      } catch (error) {
        const status = error?.status;
        if (attempt >= tries || !(status === 429 || (status >= 500 && status < 600))) throw error;
        await sleep(500 * 2 ** attempt + Math.random() * 300);
      }
    }
  };
  return { ...deps, assign: retry(deps.assign), trackExposure: retry(deps.trackExposure), trackAnswerPositive: retry(deps.trackAnswerPositive) };
}

/**
 * Drives ONE swiper through the app's own code, as a signed-in swiper ("u:<user id>") on a personal link: nextCard (the variant
 * comes from Flagsmith, local split as fallback), submitResponse (stores the answer with the profile's role and state, sends
 * $flag_exposure, then answer_positive), then claimReward with the user's own email (stores the claim, sends reward_claim).
 * Because the swiper is a user whose email is the claim email, the results page counts the claim as "joined".
 * Returns a small status object, never an email or a token.
 *
 * svc = { nextCard, submitResponse, claimReward } from the app's services; swipeDeps/claimsDeps from the app's server wiring.
 * ensureUser(profile) returns the database id of the (upserted, database-only) user for that profile.
 * The clock is virtual: the answer lands `dwellMs` after the card was served, so no sleeping is needed.
 */
export async function driveSwiper({ svc, swipeDeps, claimsDeps, deck, guid, ensureUser, rates, yesRate, random, dwellMs, variantOfCard, onStatus }) {
  const profile = simProfile(guid);
  const userId = await ensureUser(profile);
  const key = `u:${userId}`;
  if (await swipeDeps.store.hasResponded(deck.id, key)) return { status: "already" };
  const clock = { t: Date.now() };
  const deps = { ...swipeDeps, now: () => clock.t };
  // Same shape resolveSwiper builds for a signed-in user. Counting is on, as for a swiper whose quality check passed.
  const swiper = { key, guest: false, role: profile.role, state: profile.state, interests: profile.interests, counting: true };

  const served = await svc.nextCard(deps, { swiper, firstSlug: deck.slug, interests: [], seen: [] });
  if (!served.card || served.card.deckId !== deck.id || !served.token) return { status: "no_card" };
  const variant = variantOfCard(served.card.cardId);
  if (!variant) return { status: "unknown_card" };
  const { yes, claim } = decideSwiper(random, rates[variant] ?? 0, yesRate);

  clock.t += dwellMs;
  const out = await svc.submitResponse(
    deps,
    { deckId: deck.id, cardId: served.card.cardId, answer: yes ? "positive" : "negative", token: served.token },
    { swiper, region: profile.state }, // the route passes the state from the request IP the same way
  );
  if (!out.ok) return { status: "rejected", variant };
  onStatus?.({ variant, counted: out.counted, valid: out.valid });
  let claimed = false;
  let claimSent = false;
  if (claim && yes && out.counted) {
    const res = await svc.claimReward(
      claimsDeps,
      { responseId: out.responseId, token: out.servedToken },
      { swiperKey: key, email: profile.email, emailVerified: true },
    );
    claimed = res.ok;
    claimSent = res.ok && res.sentToFlagsmith;
  }
  return { status: "ok", variant, counted: out.counted && out.valid, yes, claimed, claimSent, answerSent: out.sentToFlagsmith };
}
