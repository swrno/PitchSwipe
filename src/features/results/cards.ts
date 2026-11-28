/** Card labels and the deck switcher text. Pure, client-safe. */
import { TEST_VARIABLE_LABELS, type TestVariable } from "@/shared/lib/lists";
import { deckStatusView, type DeckStatusInput } from "@/features/decks/status";
import { parsePrice } from "@/features/decks/price";
import { deckLabel } from "@/features/decks/views";
import type { PriceMode } from "@/types";

import { chanceText } from "./labels";
import type { CardMeta } from "./leaderboard";

/** "Which X is winning" wording per test type. */
export const VARIABLE_NOUN: Record<TestVariable, string> = {
  headline: "headline",
  description: "description",
  reward: "reward",
  price: "price",
  productUI: "product screens",
  logo: "logo",
  language: "language",
};

/** "Headline test", "Launch reward test", "Product UI test". */
export function deckTitle(variable: TestVariable): string {
  return `${deckLabel(variable)} test`;
}

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    if (typeof o.name === "string") return o.name; // logo
    if (typeof o.headline === "string") return o.headline; // language version
    if (Array.isArray(value)) return `${value.length} screens`; // product UI
  }
  return "";
}

export interface CardSource {
  variantKey: string;
  value: unknown;
}

/** "200" and "Rs 200/mo" both read "Rs 200 / mo", so a price is never named without its currency. */
export function priceCardLabel(text: string): string {
  const parsed = parsePrice(text);
  if (!parsed) return text;
  const amount = parsed.amount.toLocaleString("en-IN", { maximumFractionDigits: 2 });
  const unit = parsed.unit.replace("/", "/ ").trim();
  return unit ? `Rs ${amount} ${unit}` : `Rs ${amount}`;
}

/** One entry per card, control (first) card first. Price level decks are labelled by their price. */
export function cardMetas(variable: TestVariable, priceMode: PriceMode | undefined, cards: readonly CardSource[]): CardMeta[] {
  return cards.map((c) => {
    const text = textOf(c.value);
    const byPrice = variable === "price" && priceMode === "level" && text !== "";
    return {
      key: c.variantKey,
      label: byPrice ? priceCardLabel(text) : `${TEST_VARIABLE_LABELS[variable]} ${c.variantKey}`,
      valueText: text,
    };
  });
}

/**
 * Status line in the deck switcher: "Won", "Leading · 88% chance", "Live". The same wording on the deck on
 * screen and on the others. A chance of 0 (Flagsmith has no inference yet) is never shown.
 */
export function switcherStatusText(deck: DeckStatusInput, _current?: boolean): string {
  void _current;
  const view = deckStatusView(deck);
  const base = view.label.split(" · ")[0];
  if (deck.chance === undefined || deck.chance <= 0 || deck.status === "draft" || deck.status === "closed") return base;
  return `${base} · ${chanceText(deck.chance)}`;
}
