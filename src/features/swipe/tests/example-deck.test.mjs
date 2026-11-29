// Run: npm test -- example-deck
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isExampleDeck } from "../starter.ts";
import { rewardClaimLine } from "../../claims/ui/client.ts";

describe("isExampleDeck", () => {
  it("is true for a flagged deck or a seed-founder owner", () => {
    assert.equal(isExampleDeck({ example: true }, "someone"), true);
    assert.equal(isExampleDeck({}, "founder-pitchswipe-ananya"), true);
  });
  it("is false for a real founder or a missing owner", () => {
    assert.equal(isExampleDeck({}, "abc123"), false);
    assert.equal(isExampleDeck({}, "house-pitchswipe-ideas-lab"), false);
    assert.equal(isExampleDeck({}, undefined), false);
  });
});

describe("rewardClaimLine", () => {
  it("reads naturally for every wording", () => {
    assert.equal(rewardClaimLine("Get first access if this gets built"), "Claim your reward: first access if this gets built");
    assert.equal(rewardClaimLine("First access if this gets built."), "Claim your reward: first access if this gets built");
    assert.equal(rewardClaimLine("20% off for life"), "Claim your reward: 20% off for life");
    assert.equal(rewardClaimLine("API credits worth Rs 500"), "Claim your reward: API credits worth Rs 500");
    assert.equal(rewardClaimLine(""), "Claim your launch reward");
  });
});
