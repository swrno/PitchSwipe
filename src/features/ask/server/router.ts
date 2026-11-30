/**
 * A cheap code router: which tools the model may see this step. Sending all ~30 tool schemas every step costs thousands of
 * tokens (Groq's free tier is 8,000 per minute per model). The router uses the question's intent words, the page, any
 * @mentions and the tools already used this turn. It only narrows the list; every tool still checks access when it runs.
 */
import { ACTION_NAMES, CLIENT_NAMES, matchAppPage } from "../app-map";

/** Always available: context and utilities, and the component drawer. */
export const ALWAYS_TOOLS = ["get_current_page", "get_current_time", "compute", "show"] as const;

const RESULTS = ["get_results", "get_segments", "get_experiment", "get_price_curve", "get_comments"];
const LOOKUP = ["list_products", "list_tests"];

const RULES: { re: RegExp; tools: string[] }[] = [
  { re: /\b(product|products|how many|which (product|test)|my tests?|tests? (do|have)|all tests|list|waitlist)\b/i, tools: LOOKUP },
  { re: /\b(left|plan|allowance|quota|used|usage)\b/i, tools: ["get_plan_usage", "get_profile"] },
  { re: /\b(who am i|profile|my name|theme am i|account)\b/i, tools: ["get_profile"] },
  { re: /\b(earn|earning|wallet|balance|payout|history|swiped|my swipes)\b/i, tools: ["get_wallet", "get_history"] },
  { re: /\b(result|results|winner|won|lose|lost|leader|leading|segment|state|source|interest|target users?|price|prices|comment|comments|voice|chance|sure|decided|swipes?|swipers?|join|joined|claim|why|which card|version|headline|description|reward)\b/i, tools: [...RESULTS, "draft_deck"] },
  { re: /\b(where|page|pages|tab|tabs|navigate|go to|take me|open)\b/i, tools: ["list_pages"] },
  { re: /\b(create|new|add|make)\b.*\bproduct\b|\bproduct\b.*\b(create|new)\b/i, tools: ["create_product", ...LOOKUP] },
  { re: /\b(rename|update|change|edit|set)\b.*\b(product|name|category|industry|audience|target)\b|\b(product|audience|category)\b.*\b(rename|update|change|edit)\b/i, tools: ["update_product", ...LOOKUP] },
  { re: /\b(draft|test idea|new test|create (a )?test|headline test|price test|versions?)\b/i, tools: ["create_test_draft", "draft_deck", ...LOOKUP] },
  { re: /\bpublish|go live|launch\b/i, tools: ["publish_test", ...LOOKUP] },
  // Proposals only: the user ships or undoes by clicking the card the tool returns.
  { re: /\b(ship|ships|shipping|shipped|winner|winning|roll ?out|rolling out|approve|approval|go with|review)\b/i, tools: ["propose_ship", ...LOOKUP] },
  { re: /\b(undo|undone|revert|reverting|roll ?back|rolling back|switch (it )?back|unship)\b/i, tools: ["propose_undo", ...LOOKUP] },
  { re: /\barchive|archived?\b/i, tools: ["archive_test", ...LOOKUP] },
  { re: /\b(invite|co-?founders?|team|teammate|partner)\b/i, tools: ["invite_cofounder", "remove_cofounder", ...LOOKUP] },
  { re: /\b(remove|kick|revoke)\b.*\b(co-?founder|member|team)\b/i, tools: ["remove_cofounder", ...LOOKUP] },
  { re: /\b(website|site|domain|url|snippet)\b/i, tools: ["set_website", "remove_website", ...LOOKUP] },
  { re: /\b(open|go to|take me|show me the page|navigate)\b/i, tools: ["open_page", ...LOOKUP] },
  { re: /\b(download|export|csv|xlsx|pdf|report)\b/i, tools: ["open_download", ...LOOKUP] },
  { re: /\b(theme|dark|light|mode|palette|colou?r|midnight|forest|paper|graphite|harbour|sand|violet|ember|nordic|carbon|rose)\b/i, tools: ["set_theme"] },
];

const DEFAULT_TOOLS = [...LOOKUP, "get_plan_usage"];

export interface RouteInput {
  question: string;
  pathname: string;
  /** Tools the messages already contain (a resumed approval or browser tool). */
  resumed?: string[];
  mentions?: { kind: "product" | "test" }[];
  /** Tools already called this turn. */
  used?: string[];
}

export function pickTools(input: RouteInput): string[] {
  const set = new Set<string>(ALWAYS_TOOLS);
  for (const rule of RULES) if (rule.re.test(input.question)) rule.tools.forEach((t) => set.add(t));

  // The page's own object: a test page reads that test's results; a product page can look up its tests.
  const page = matchAppPage(input.pathname.split("?")[0]);
  if (page?.page.idKind === "test") RESULTS.forEach((t) => set.add(t));
  if (page?.page.idKind === "product") LOOKUP.forEach((t) => set.add(t));
  if (input.mentions?.some((m) => m.kind === "test")) RESULTS.forEach((t) => set.add(t));
  if (input.mentions?.length) LOOKUP.forEach((t) => set.add(t));

  // Nothing matched beyond the always-on tools: a small general set instead of everything.
  if (set.size === ALWAYS_TOOLS.length) DEFAULT_TOOLS.forEach((t) => set.add(t));

  // Resumed turns and tools already used stay available.
  for (const t of [...(input.resumed ?? []), ...(input.used ?? [])]) set.add(t);

  // Any action or open_page needs to find the target first.
  if ([...set].some((t) => (ACTION_NAMES as readonly string[]).includes(t) || t === "open_page" || t === "open_download")) LOOKUP.forEach((t) => set.add(t));
  return [...set];
}

/** Names of action and client tools present in the messages (a resumed turn must keep them callable). */
export function resumedTools(messages: { parts: { type: string }[] }[]): string[] {
  const known = new Set<string>([...ACTION_NAMES, ...CLIENT_NAMES]);
  return [...new Set(messages.flatMap((m) => m.parts.map((p) => p.type.slice(5)).filter((n) => known.has(n))))];
}
