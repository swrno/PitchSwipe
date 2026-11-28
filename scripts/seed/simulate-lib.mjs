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
 * Drives ONE swiper through the app's own code: nextCard (the variant comes from Flagsmith, local split as fallback, exactly as
 * for a visitor with a personal link), submitResponse (stores the answer; sends $flag_exposure, then answer_positive), then
 * claimReward (stores the claim and sends reward_claim). Returns a small status object, never an email or a token.
 *
 * svc = { nextCard, submitResponse, claimReward } from the app's services; swipeDeps/claimsDeps from the app's server wiring.
 * The clock is virtual: the answer lands `dwellMs` after the card was served, so no sleeping is needed.
 */
export async function driveSwiper({ svc, swipeDeps, claimsDeps, deck, guid, rates, yesRate, random, dwellMs, variantOfCard, onStatus }) {
  const key = `g:${guid}`;
  if (await swipeDeps.store.hasResponded(deck.id, key)) return { status: "already" };
  const clock = { t: Date.now() };
  const deps = { ...swipeDeps, now: () => clock.t };
  const swiper = { key, guest: true, interests: [], counting: false };

  const served = await svc.nextCard(deps, { swiper, firstSlug: deck.slug, interests: [], seen: [] });
  if (!served.card || served.card.deckId !== deck.id || !served.token) return { status: "no_card" };
  const variant = variantOfCard(served.card.cardId);
  if (!variant) return { status: "unknown_card" };
  const { yes, claim } = decideSwiper(random, rates[variant] ?? 0, yesRate);

  clock.t += dwellMs;
  const out = await svc.submitResponse(
    deps,
    { deckId: deck.id, cardId: served.card.cardId, answer: yes ? "positive" : "negative", token: served.token },
    { swiper },
  );
  if (!out.ok) return { status: "rejected", variant };
  onStatus?.({ variant, counted: out.counted, valid: out.valid });
  let claimed = false;
  let claimSent = false;
  if (claim && yes && out.counted) {
    const res = await svc.claimReward(
      claimsDeps,
      { responseId: out.responseId, token: out.servedToken },
      { swiperKey: key, email: simEmail(guid), emailVerified: true },
    );
    claimed = res.ok;
    claimSent = res.ok && res.sentToFlagsmith;
  }
  return { status: "ok", variant, counted: out.counted && out.valid, yes, claimed, claimSent, answerSent: out.sentToFlagsmith };
}
