/**
 * Follow-up chips under the last answer, built in code from the tools the answer used (no extra model call).
 * A chip either sends a prompt (`text`) or opens an app page (`href`, always an app path built by code).
 */
export interface Chip {
  label: string;
  text?: string;
  href?: string;
}

interface PartLike {
  type: string;
  state?: string;
  output?: unknown;
}

type Card = { kind?: string; items?: { name?: string; href?: string }[]; rows?: { product?: string; variable?: string; href?: string }[] };

const MAX_CHIPS = 3;

export function followUps(parts: PartLike[]): Chip[] {
  const used = new Set(parts.filter((p) => p.type.startsWith("tool-") && p.state === "output-available").map((p) => p.type.slice(5)));
  const cardOf = (tool: string): Card | undefined => (parts.find((p) => p.type === `tool-${tool}`)?.output as { card?: Card } | undefined)?.card;
  const chips: Chip[] = [];
  const add = (c: Chip) => {
    if (chips.length < MAX_CHIPS && !chips.some((x) => x.label === c.label)) chips.push(c);
  };

  const products = cardOf("list_products");
  if (products?.items?.length) {
    add({ label: "Which product has the most swipes?", text: "Which product has the most swipes?" });
    const first = products.items[0];
    if (first.name && first.href) add({ label: `Open ${first.name}`, href: first.href });
    add({ label: "How many tests do I have left?", text: "How many tests do I have left?" });
  }
  const tests = cardOf("list_tests");
  if (tests?.rows?.length) {
    const first = tests.rows[0];
    if (first.href) add({ label: `Open ${first.product ?? "test"} ${first.variable ?? ""}`.trim(), href: first.href });
    add({ label: "Which test is leading?", text: "Which of my live tests is leading?" });
  }
  if (used.has("get_plan_usage")) add({ label: "Show my products", text: "Show my products" });
  if (used.has("get_wallet")) add({ label: "Open my history", href: "/history" });
  if (["get_results", "get_segments", "get_experiment", "get_comments", "get_price_curve"].some((t) => used.has(t))) {
    add({ label: "What should I test next?", text: "What should I test next?" });
    add({ label: "Do target users disagree?", text: "Do target users disagree with everyone else?" });
  }
  if (used.has("create_product")) add({ label: "Draft a first test", text: "Draft a headline test for my newest product" });
  return chips;
}
