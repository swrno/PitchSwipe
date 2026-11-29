/**
 * One set of verdict wording for every place a test result is named: the Results page, the deck switcher,
 * the product overview and the Products page. Pure. Code fills every number; nothing here decides a winner.
 */
import { LIMITS } from "@/shared/lib/limits";
import { article, plural } from "@/shared/lib/plural";

export type VerdictLabelKind = "decided" | "leading" | "too_close" | "collecting" | "none";

/** The four labels a test can carry. "none" (nothing to read yet) is "Not enough data yet" too. */
export const VERDICT_LABELS: Record<VerdictLabelKind, string> = {
  decided: "Winner found",
  leading: "Leading, not decided yet",
  too_close: "Too close to call",
  collecting: "Not enough data yet",
  none: "Not enough data yet",
};

export const pctOf = (x: number): number => Math.round(x * 100);

/** "86% chance". */
export function chanceText(chance: number): string {
  return `${pctOf(chance)}% chance`;
}

/** "an 86% chance", "a 95% chance". */
export function chanceSentence(chance: number): string {
  const p = `${pctOf(chance)}%`;
  return `${article(p)} ${p} chance`;
}

/** "12 of 50 swipers per card": the count alone, for a progress bar label. */
export function countText(have: number, unit = "card", needed: number = LIMITS.minIdentitiesPerCard): string {
  return `${Math.max(0, Math.floor(have))} of ${needed} swipers per ${unit}`;
}

/** "Not enough data yet: 12 of 50 swipers per card". `unit` is "card" or "price". */
export function notEnoughText(have: number, unit = "card", needed: number = LIMITS.minIdentitiesPerCard): string {
  return `Not enough data yet: ${Math.max(0, Math.floor(have))} of ${needed} swipers per ${unit}`;
}

/** "Headline B is ahead (86%, not decided)". */
export function aheadText(label: string, chance: number): string {
  return `${label} is ahead (${pctOf(chance)}%, not decided)`;
}

/** "Leading · 86% chance" for status lines; null when there is no real chance to show. */
export function leadingStatus(chance: number | null | undefined): string | null {
  return chance !== null && chance !== undefined && chance > 0 ? `Leading · ${chanceText(chance)}` : null;
}

/** "1 swiper" / "12 swipers". Re-exported so UI code in this feature has one import for counts. */
export const swipers = (n: number): string => plural(n, "swiper");
