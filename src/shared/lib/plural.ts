/** "1 swiper", "2 swipers", "1,200 swipers". Pass `many` for irregular words: plural(n, "person", "people"). */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;
}

/** "a" or "an" before a number or word as it is read aloud: "an 86% chance", "an 8", "a 95%". */
export function article(next: string): "a" | "an" {
  const t = next.trim().toLowerCase();
  if (/^(8|11|18)(\D|$)/.test(t) || /^8\d*(\D|$)/.test(t)) return "an";
  return /^[aeiou]/.test(t) ? "an" : "a";
}
