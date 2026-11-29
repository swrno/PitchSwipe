/**
 * Starter decks: the house account's decks from `npm run seed:feed` (scripts/seed/feed-ideas.mjs). They keep the feed
 * from being empty, but a founder's own deck always gets more of the traffic, so real experiments reach a decision first.
 */
export const STARTER_OWNER_UID = "house-pitchswipe-ideas-lab";

/** Share of feed traffic a starter deck gets relative to a founder's deck (1 = equal). */
export const STARTER_FEED_WEIGHT = 0.25;

/** The seed accounts that own the invented sample founders (scripts/seed/feed-ideas.mjs). */
export const EXAMPLE_OWNER_UID_PREFIX = "founder-pitchswipe-";

/** A sample deck: flagged `example`, or owned by one of the invented seed founders. No real founder stands behind it. */
export function isExampleDeck(deck: { example?: boolean }, ownerFirebaseUid?: string | null): boolean {
  return deck.example === true || (typeof ownerFirebaseUid === "string" && ownerFirebaseUid.startsWith(EXAMPLE_OWNER_UID_PREFIX));
}
