// Run: npm test -- seed     (or: node --import ./scripts/register-ts.mjs --test scripts/seed/aa-check.test.mjs)
// A/A check: two identical versions, equal claim rates, realistic numbers of swipers. The decision rule
// (src/features/results/decision.ts, 95% chance to beat control, 50+ identities per card, no SRM warning) must not call a winner.
//
// Flagsmith computes the real "chance to beat control". Here a stand-in does it (Bayesian Beta posteriors, normal approximation)
// only to feed decideDeck realistic numbers; decideDeck itself never computes a probability. No network, no database.
import test from "node:test";
import assert from "node:assert/strict";

import { decideDeck } from "../../src/features/results/decision.ts";
import { rng } from "./simulate-lib.mjs";

const erf = (x) => {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
};
const cdf = (z) => 0.5 * (1 + erf(z / Math.SQRT2));
const posterior = (x, n) => ({ mean: (1 + x) / (2 + n), variance: ((1 + x) * (1 + n - x)) / (((2 + n) ** 2) * (3 + n)) });
const chanceToBeat = (a, b) => cdf((b.mean - a.mean) / Math.sqrt(a.variance + b.variance));

/** One simulated test: n identities per card, claims drawn at each card's true rate, the reported chance vs control A. */
function simulate(random, rates, n) {
  const post = rates.map((p) => {
    let x = 0;
    for (let i = 0; i < n; i++) if (random() < p) x++;
    return posterior(x, n);
  });
  const keys = ["A", "B", "C", "D"];
  return {
    experimentId: "exp",
    flagName: "deck_aa",
    srmWarning: false,
    refreshedAt: new Date(0),
    cards: post.map((q, i) => ({ cardId: `c${i}`, variantKey: keys[i], identities: n, chanceToBeatControl: i === 0 ? 0 : chanceToBeat(post[0], q) })),
  };
}

const winRate = (rates, n, trials, seed) => {
  const random = rng(seed);
  let wins = 0;
  for (let t = 0; t < trials; t++) if (decideDeck(simulate(random, rates, n), "A").status === "decided") wins++;
  return wins / trials;
};

test("A/A: two identical versions at realistic n rarely produce a winner (near the 5% a 95% bar allows)", () => {
  for (const n of [50, 100, 200, 300]) {
    const rate = winRate([0.15, 0.15], n, 3000, 11 + n);
    assert.ok(rate < 0.08, `n=${n}: ${(rate * 100).toFixed(1)}% of A/A runs called a winner`);
  }
});

test("A/A with three identical versions stays low too (two versions to be lucky)", () => {
  const rate = winRate([0.15, 0.15, 0.15], 150, 3000, 99);
  assert.ok(rate < 0.14, `${(rate * 100).toFixed(1)}%`);
});

test("the demo A/A run (fixed seed, 100 per version) calls no winner", () => {
  const results = simulate(rng(2026), [0.15, 0.15], 100);
  assert.notEqual(decideDeck(results, "A").status, "decided");
});

test("the same machinery does find a clear difference (0.10 vs 0.22 at 150 per version)", () => {
  const rate = winRate([0.1, 0.22], 150, 2000, 7);
  assert.ok(rate > 0.8, `${(rate * 100).toFixed(1)}%`);
});

test("decideDeck's guards: control never wins, under 50 identities is collecting, an SRM warning blocks a call", () => {
  const base = simulate(rng(1), [0.1, 0.4], 200);
  assert.equal(decideDeck(base, "A").status, "decided");
  assert.equal(decideDeck(base, "B").status, "too_close", "the control cannot win against itself");
  const small = { ...base, cards: base.cards.map((c) => ({ ...c, identities: 49 })) };
  assert.equal(decideDeck(small, "A").status, "collecting");
  assert.equal(decideDeck({ ...base, srmWarning: true }, "A").status, "too_close");
  assert.equal(decideDeck({ ...base, cards: [] }, "A").status, "collecting");
});
