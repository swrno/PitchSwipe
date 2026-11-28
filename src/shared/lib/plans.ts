/**
 * The founder's deck plan. Billing is not built yet, so every founder is on the Flagsmith Hackathon plan:
 * 1,000 free decks. Shown as "decks left" in the top bar; no limit is enforced yet.
 */
export const CURRENT_PLAN = { name: "Flagsmith Hackathon", deckAllowance: 1000 } as const;

export function decksLeft(used: number, allowance: number = CURRENT_PLAN.deckAllowance): number {
  return Math.max(0, allowance - Math.max(0, used));
}

/**
 * What each plan gives, in one place so the landing page and the Plan page cannot disagree.
 * "current" is what the code does today: publish() lists every live test in the swipe feed, every test has a share
 * link (/d/<slug>), and no test limit is enforced beyond the counter. "soon" plans are shown, not sold: billing is not
 * built, so nothing here is enforced.
 */
export interface PlanInfo {
  id: string;
  name: string;
  price: string;
  unit?: string;
  perks: string[];
  badge?: string;
  status: "current" | "soon";
}

export const PLANS: readonly PlanInfo[] = [
  {
    id: "hackathon",
    name: CURRENT_PLAN.name,
    price: "Rs 0",
    unit: `${CURRENT_PLAN.deckAllowance.toLocaleString("en-IN")} tests`,
    perks: ["Every live test shows in the swipe feed", "A share link for your own audience", "AI drafting"],
    status: "current",
  },
  {
    id: "free",
    name: "Free",
    price: "Rs 0",
    unit: "Planned",
    perks: ["1 live test", "Personal link only, not in the swipe feed"],
    status: "soon",
  },
  {
    id: "pack-10",
    name: "10 tests",
    price: "Rs 200",
    unit: "Rs 20 a test",
    perks: ["Listed in the swipe feed", "Free audience targeting", "AI drafting"],
    status: "soon",
  },
  {
    id: "pack-100",
    name: "100 tests",
    price: "Rs 1,600",
    unit: "Rs 16 a test",
    perks: ["Everything in 10 tests", "For founders testing many ideas or products"],
    badge: "Save 20%",
    status: "soon",
  },
];
