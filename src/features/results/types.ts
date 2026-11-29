/**
 * Client-safe shapes for the founder Results / Who swiped screens (WP7).
 * The payload carries aggregates only: never names, raw IPs, or emails other than
 * explicit waitlist claimants.
 */
import type { DemandCurveData } from "@/features/demand-curve";
import type { State, TestVariable } from "@/shared/lib/lists";
import type { DeckStatus, PriceMode } from "@/types";
import type { SwipesByDay } from "./daily";

export const LEADER_FILTERS = ["everyone", "target", "link"] as const;
export type LeaderFilter = (typeof LEADER_FILTERS)[number];

export const LEADER_FILTER_LABELS: Record<LeaderFilter, string> = {
  everyone: "Everyone",
  target: "Target users",
  link: "Your link only",
};

export const WHO_TABS = ["location", "target", "source", "interests", "daily"] as const;
export type WhoTab = (typeof WHO_TABS)[number];

export const WHO_TAB_LABELS: Record<WhoTab, string> = {
  location: "Location",
  target: "Target users",
  source: "Source",
  interests: "Interests",
  daily: "By day",
};

export interface LeaderRow {
  rank: number;
  key: string;
  /** "Headline B", "Rs 199 / mo". */
  label: string;
  /** What the card says ("Stop chasing payments. Get paid on time."). */
  valueText: string;
  /** Null when the group is under 10 swipers (segment filters only). */
  swipers: number | null;
  saidYes: number | null;
  joined: number | null;
  /** Fraction 0 to 1, null when suppressed. */
  claimRate: number | null;
  /** 90% likely range of the claim rate (always contains `claimRate`), fractions 0 to 1. Null when suppressed. */
  claimLow: number | null;
  claimHigh: number | null;
  /** Flagsmith chance this card is best, 0 to 1. Only on the Everyone filter. */
  chanceBest: number | null;
  suppressed: boolean;
}

export type VerdictKind = "decided" | "leading" | "too_close" | "collecting" | "none";

export interface VerdictView {
  kind: VerdictKind;
  /** Phone headline, e.g. "Headline B is in the lead." */
  headline: string;
  /** Pill text, e.g. "Leading, not decided yet". */
  pill: string;
  leaderKey: string | null;
  leaderLabel: string | null;
  /** Flagsmith chance for the leader, 0 to 1. */
  chance: number | null;
}

export interface SegmentRowView {
  key: string;
  label: string;
  swipers: number;
  saidYes: number;
  joined: number;
  /** Fraction 0 to 1. */
  joinRate: number;
  best: boolean;
}

export interface SegmentView {
  rows: SegmentRowView[];
  /** Groups under 10 swipers rolled together. Null when nothing was hidden. */
  other: { swipers: number; saidYes: number; joined: number; groupCount: number } | null;
  /** True when `other` is big enough (10+) to show its numbers. */
  otherVisible: boolean;
  overall: { swipers: number; saidYes: number; joined: number; rate: number };
  shown: { swipers: number; saidYes: number; joined: number };
  /** Number of groups counted for the Lead line (shown groups + 1 if some were rolled into Other). */
  groupCount: number;
  /** Bars are drawn against this fraction (0.35 by default). */
  axisMax: number;
  /** True for interests: one person can follow several, so groups add up to more than the total. */
  overlapping: boolean;
}

export interface InsightView {
  title: string;
  body: string;
  /** Always a Lead: "Lead: 1 of 6 state groups, 41 swipers. Confirm with a test in Gujarat." */
  lead: string;
  /** Source tab only: feed and link disagree. */
  warning?: boolean;
}

export interface LocationTab extends SegmentView {
  insight: InsightView | null;
  /** Tile-map colouring: state to join rate, only for shown groups. */
  tiles: { state: State; joinRate: number; best: boolean }[];
  hiddenNote: string | null;
}

export interface TargetTab {
  roles: string[];
  target: SegmentRowView | null;
  everyone: SegmentRowView | null;
  /** Both groups are 10+ swipers. */
  enough: boolean;
  total: { swipers: number; saidYes: number; joined: number; text: string };
  insight: InsightView | null;
}

export interface SourceCardRow {
  key: string;
  label: string;
  feed: { swipers: number; saidYes: number; joined: number; rate: number } | null;
  link: { swipers: number; saidYes: number; joined: number; rate: number } | null;
  feedBest: boolean;
  linkBest: boolean;
}

export interface SourceTab extends SegmentView {
  cards: SourceCardRow[];
  totalText: string;
  insight: InsightView | null;
}

export interface InterestsTab extends SegmentView {
  insight: InsightView | null;
  tiles: { value: string; text: string }[];
  totalText: string;
}

export interface SaidYesVsActed {
  swipers: number;
  saidYes: number;
  saidYesPct: number;
  joined: number;
  joinedPct: number;
  /** Percentage points between "said yes" and "joined". */
  gapPoints: number;
  /** Swipers who said yes but did not join the waitlist. */
  notActed: number;
  /** "34 swipers said yes but did not join." */
  headline: string;
  note: string;
}

export interface WhoSwipedView {
  validSwipers: number;
  hasData: boolean;
  location: LocationTab;
  target: TargetTab;
  source: SourceTab;
  interests: InterestsTab;
  saidYesVsActed: SaidYesVsActed;
  /** Per-day swipes for the "Swipes by day" line chart. */
  swipesByDay: SwipesByDay;
}

export interface ClaimantView {
  email: string;
  cardLabel: string;
  /** "Today", "Yesterday" or a short date. */
  when: string;
}

export interface WaitlistView {
  count: number;
  reward: string | null;
  /** First few only. The full list is the CSV. */
  preview: ClaimantView[];
  moreCount: number;
  /** "all 3 headlines" style text for the phone card. */
  acrossText: string;
}

export interface TotalsView {
  swipers: number;
  saidYes: number;
  saidYesPct: number;
  joined: number;
  joinedPct: number;
  feed: number;
  link: number;
  targetSharePct: number;
}

export interface DeckMeta {
  id: string;
  productId: string;
  productName: string;
  /** "Headline test". */
  label: string;
  variable: TestVariable;
  /** "headline", "price", "product screens"... for "Which X is winning". */
  noun: string;
  flagName: string;
  status: DeckStatus;
  priceMode?: PriceMode;
  /** Founder-facing status label from My decks (WP5), e.g. "Won". */
  statusLabel: string;
  /** The deck's own stored Flagsmith experiment id; the panel falls back to it until Flagsmith reports. */
  experimentId?: string;
  /**
   * Real mode only: set when the deck is NOT running on Flagsmith (local split, no winner call). The text is the
   * stored publish failure reason, or "" when Flagsmith was not configured at publish.
   */
  localSplitReason?: string;
}

export interface AssistantNote {
  refreshedAt: string | null;
  minutesAgo: number | null;
}

/** How much data the test has. Drives "Not enough data yet: X of 50 swipers per card" and its progress bar. */
export interface EvidenceView {
  /** Swipers per card needed before a winner can be called (50). */
  needed: number;
  /** The smallest card's swiper count. */
  perCardMin: number;
  /** Every card has `needed` swipers. */
  enough: boolean;
  /** Flagsmith has computed a chance for the challengers (inference is not null). */
  hasInference: boolean;
  /** 0 to 1, for the progress bar. */
  fraction: number;
  /** "Not enough data yet: 12 of 50 swipers per card", or null when there is enough. */
  text: string | null;
  /** "12 of 50 swipers per card": the count alone (the bar label), or null when there is enough. */
  countText: string | null;
  /** "card" or "price". */
  unit: string;
}

export interface FlagsmithVariantView {
  /** Card key ("A") and its label ("Headline A"). */
  key: string;
  label: string;
  isControl: boolean;
  /** Exposed identities (n). */
  exposures: number;
  /** Identities that converted (sum). Null when Flagsmith sent none. */
  conversions: number | null;
  /** Chance to beat control, 0 to 1. Null for control or when inference is null. */
  chanceToWin: number | null;
  /** Relative lift as a fraction (0.12 = +12%) and its credible interval. Null when inference is null. */
  lift: number | null;
  ciLow: number | null;
  ciHigh: number | null;
}

/** What Flagsmith itself reports, shown on every test's Results page. */
export interface FlagsmithPanelView {
  /** "flagsmith" when the test runs as a Flagsmith experiment, "local" for the local split. */
  mode: "flagsmith" | "local";
  flagName: string;
  experimentId: string | null;
  /** "Running", "Final", "Completed", "Archived". Null on a local split. */
  status: string | null;
  /** The metric Flagsmith decides on. */
  metric: string;
  variants: FlagsmithVariantView[];
  srmPValue: number | null;
  srmSource: "flagsmith" | "local" | null;
  srmWarning: boolean;
  /** Null until Flagsmith has computed results. */
  computedAt: string | null;
  /** Dashboard page of the flag (built from non-secret ids). Null when the ids are not configured. */
  url: string | null;
  /** True when Flagsmith could not be read just now (configured, but no results came back). */
  unavailable: boolean;
  /** Local split only: why (the stored publish failure, or "" when Flagsmith was never configured). */
  localReason: string;
}

export interface ResultsPayload {
  deck: DeckMeta;
  /** The hypothesis the experiment was created with. */
  hypothesis: string;
  evidence: EvidenceView;
  flagsmith: FlagsmithPanelView;
  verdict: VerdictView;
  totals: TotalsView;
  leaderboard: Record<LeaderFilter, LeaderRow[]>;
  waitlist: WaitlistView;
  whoSwiped: WhoSwipedView;
  /** Present for "find the best price" decks. */
  priceCurve: DemandCurveData | null;
  assistant: AssistantNote;
  /** False when Flagsmith could not be read (not configured or error). */
  flagsmithAvailable: boolean;
  generatedAt: string;
}

export interface SwitcherItem {
  id: string;
  label: string;
  /** "Leading · 91% chance", "Won · 95% chance". */
  statusText: string;
  current: boolean;
}

export interface SwitcherView {
  productId: string;
  productName: string;
  productIcon: string;
  accent: "green" | "blue" | "purple";
  currentId: string;
  currentLabel: string;
  items: SwitcherItem[];
}

