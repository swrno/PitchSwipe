/**
 * The hypothesis sent to the Flagsmith experiment, and the same text shown on the Results page.
 * Pure and client-safe: one function, so what the founder reads is what Flagsmith holds.
 */

export const REWARD_CLAIM_PHRASE = "reward claims";

/**
 * "B gets more reward claims than A." for two cards, "B or C gets more reward claims than A." for more.
 * @param variantKeys one key per card, control first ("A", "B", "C").
 * @param label optional card name for each key ("Headline B"); the plain key is used when absent.
 */
export function defaultHypothesis(variantKeys: readonly string[], label: (key: string) => string = (k) => k): string {
  const [control, ...challengers] = variantKeys;
  if (control === undefined || challengers.length === 0) return `One card gets more ${REWARD_CLAIM_PHRASE} than control.`;
  const names = challengers.map(label);
  const subject =
    names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
  return `${subject} gets more ${REWARD_CLAIM_PHRASE} than ${label(control)}.`;
}
