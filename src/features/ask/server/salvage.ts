/**
 * When the model's wording fails the number check, try to save it without ever letting an unverified number through:
 *  1. log why (stage + the offending tokens only: no message text),
 *  2. one repair call on the fast model, given only the allowed {fact.key} placeholders and the problems; the result is re-checked,
 *  3. otherwise keep the sentences that pass and drop only the failing ones,
 *  4. null (the caller shows FALLBACK_TEXT) only when nothing passes.
 * Every candidate goes through the same checkAndFill, so code still fills every number.
 */
import { checkAndFill } from "@/shared/lib/ai";

type Table = Parameters<typeof checkAndFill>[1];
export type Repair = (input: { text: string; problems: string[]; allowed: { key: string; shows: string }[] }) => Promise<string | null>;

/** Offending tokens only (a typed figure, an unknown key). Never the message text. */
export function problemTokens(problems: unknown): string[] {
  if (!Array.isArray(problems)) return [];
  return problems.slice(0, 8).map((p: { type?: string; key?: string; raw?: string }) => `${p.type ?? "problem"}:${p.key ?? p.raw ?? ""}`);
}

/** Sentences, keeping their end marks. Split only at an end mark followed by space, so the dot in {a.b} is never a break. */
export function sentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

/** Sentences of `raw` that pass the number check, filled by code, joined; null when none passes. Sync (no repair call). */
export function salvageSentences(raw: string, table: Table): string | null {
  const kept: string[] = [];
  for (const s of sentences(raw)) {
    const r = checkAndFill(s, table);
    if (r.ok && r.text) kept.push(r.text);
  }
  return kept.length ? kept.join(" ") : null;
}

export async function guardText(
  raw: string,
  table: Table,
  options: { repair?: Repair; allowedFacts?: { key: string; shows: string }[]; log?: (line: string) => void } = {},
): Promise<{ text: string; how: "ok" | "repaired" | "salvaged" } | null> {
  const first = checkAndFill(raw, table);
  if (first.ok) return { text: first.text, how: "ok" };
  const tokens = problemTokens(first.problems);
  options.log?.(`number guard: ${first.stage} failed [${tokens.join(", ")}]`);

  if (options.repair) {
    try {
      const fixed = await options.repair({ text: raw, problems: tokens, allowed: options.allowedFacts ?? [] });
      if (fixed) {
        const again = checkAndFill(fixed.trim(), table);
        if (again.ok && again.text) return { text: again.text, how: "repaired" };
        options.log?.(`number guard: repair still failed [${problemTokens(again.ok ? [] : again.problems).join(", ")}]`);
      }
    } catch {
      options.log?.("number guard: repair call failed");
    }
  }

  const salvaged = salvageSentences(raw, table);
  return salvaged ? { text: salvaged, how: "salvaged" } : null;
}

/** The repair prompt. Short on purpose: it runs on the fast model with a small token budget. */
export function repairPrompt(input: Parameters<Repair>[0]): { system: string; prompt: string } {
  return {
    system:
      "Rewrite the text so it passes a number check. Keep its meaning and length. Never type a digit. State a figure only as a {fact.key} placeholder from the allowed list, or drop the figure. Words such as one, a, none, both are fine. Reply with the rewritten text only.",
    prompt: `Problems: ${input.problems.join(", ") || "unknown"}\nAllowed placeholders (key = what it shows):\n${input.allowed.map((a) => `{${a.key}} = ${a.shows}`).join("\n")}\n\nText:\n${input.text}`,
  };
}
