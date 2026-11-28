// Pure planning for the "example tests" in the public feed (seed:feed --examples N). No connection, safe to import in tests.
// Every example is a normal test on a made-up product whose name starts with "Example: ", so nobody mistakes it for a real founder's test.
import { FEED_VARIABLES, IDEAS } from "./feed-ideas.mjs";

export const EXAMPLE_PREFIX = "Example: ";
export const MIN_EXAMPLES = 8;
export const MAX_EXAMPLES = 10;

/** The product name carries the label (max 60 characters in the product rules). */
export function exampleName(name) {
  return name.startsWith(EXAMPLE_PREFIX) ? name : `${EXAMPLE_PREFIX}${name}`.slice(0, 60);
}

/**
 * `count` example tests: one per idea (first ideas in the pool, which belong to different founders), cycling through the
 * test types so the feed shows headline, price, description and reward tests.
 */
export function examplesPlan(count, { pool = IDEAS, variables = FEED_VARIABLES } = {}) {
  if (!Number.isInteger(count) || count < MIN_EXAMPLES || count > MAX_EXAMPLES) {
    throw new Error(`--examples must be a whole number from ${MIN_EXAMPLES} to ${MAX_EXAMPLES}.`);
  }
  if (pool.length < count) throw new Error(`Only ${pool.length} ideas are available.`);
  return pool.slice(0, count).map((idea, i) => ({
    idea: { ...idea, name: exampleName(idea.name) },
    variable: variables[i % variables.length],
  }));
}
