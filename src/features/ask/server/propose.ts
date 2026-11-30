/**
 * Ship and undo PROPOSALS for the chat (server only). They read and never write:
 *  - propose_ship reads the review through getReview (the same fresh Flagsmith read and decided rule as the review sheet),
 *  - propose_undo reads the ship record through getShipped.
 * The deps they get are read-only (read methods only, no Flagsmith admin port, and in the app no Deck.watchedAt stamp).
 * What they return is an approval card drawn by code from Flagsmith's own numbers, all from the one read the rule used.
 * Only the user's click on that card calls the ship or undo route, which checks the approval and re-reads Flagsmith
 * itself. Nothing here estimates anything: a value Flagsmith did not report is left out.
 */
import { factSlug, type SourceFact, type ToolOutput } from "@/shared/lib/ai";
import { LIMITS } from "@/shared/lib/limits";
import { plural } from "@/shared/lib/plural";
import { getReview, getShipped, writesText, type ReviewDeps } from "@/features/assistant/ship";
import { assessDeck } from "@/features/assistant/decided";
import { cardName } from "@/features/assistant/copy";
import type { ResultsSnapshot, WatchedDeck } from "@/features/assistant/types";
import type { ResultsSource } from "@/features/assistant/server/sources";
import type { FlagsmithPanelView, FlagsmithVariantView } from "@/features/results/types";

import type { ProposalCardRow, ShipProposalCard, UndoProposalCard } from "../types";

export type { ReviewDeps };

/** Lift and its range per card, as the Results payload's Flagsmith panel carries them (null when Flagsmith sent none). */
export type LiftRow = Pick<FlagsmithVariantView, "key" | "isControl" | "chanceToWin" | "lift" | "ciLow" | "ciHigh">;

/** The Results payload's Flagsmith panel: only a fallback for a results source that does not report Flagsmith's detail. */
export type PanelFallback = Pick<FlagsmithPanelView, "srmPValue" | "srmSource"> & { variants: readonly LiftRow[] };

export interface ProposalOptions {
  /** Fact prefix, e.g. "propose_ship1". */
  ref: string;
  /**
   * Used only when the review's own read carries no Flagsmith detail (ResultsSnapshot.detail undefined). The app's
   * results source always carries it, so every number on the card comes from the one read the decided rule used.
   */
  panel?: PanelFallback | null;
}

/** What Flagsmith reported beyond the adapted results: per card key (Flagsmith's "control" mapped to the control card). */
interface FlagsmithDetail {
  variants: Map<string, { chanceToWin: number | null; lift: number | null; ciLow: number | null; ciHigh: number | null }>;
  srmPValue: number | null;
  srmSource: "flagsmith" | "local" | null;
}

function detailOf(controlKey: string, snap: ResultsSnapshot, panel: PanelFallback | null | undefined): FlagsmithDetail | null {
  if (snap.detail !== undefined) {
    const d = snap.detail;
    if (!d) return null;
    return {
      variants: new Map(
        d.variants.map((v) => [
          v.isControl ? controlKey : v.key,
          {
            chanceToWin: v.isControl ? null : v.chanceToBeatControl,
            lift: v.isControl ? null : v.lift,
            ciLow: v.isControl || !v.credibleInterval ? null : v.credibleInterval[0],
            ciHigh: v.isControl || !v.credibleInterval ? null : v.credibleInterval[1],
          },
        ]),
      ),
      srmPValue: d.srmPValue,
      srmSource: d.srmSource,
    };
  }
  if (!panel) return null;
  return {
    variants: new Map(panel.variants.map((v) => [v.key, { chanceToWin: v.chanceToWin, lift: v.lift, ciLow: v.ciLow, ciHigh: v.ciHigh }])),
    srmPValue: panel.srmPValue,
    srmSource: panel.srmSource,
  };
}

/**
 * The sample-ratio line, only for a check that actually ran. Flagsmith's wrapper reports srmWarning false also when no
 * check ran (no srm_p_value from Flagsmith and too few exposures for the local check): then there is no p-value, and
 * the card says nothing rather than "passed". Without Flagsmith's detail only a failure can be reported.
 */
export function srmStatus(srmWarning: boolean, detail: Pick<FlagsmithDetail, "srmPValue" | "srmSource"> | null): { card: { ok: boolean; text: string } | null; forModel: string | null } {
  if (srmWarning) return { card: { ok: false, text: "Sample-ratio check failed: the split between versions is off." }, forModel: "failed" };
  if (!detail) return { card: null, forModel: null };
  if (detail.srmPValue === null) return { card: null, forModel: "not checked yet: too few exposures" };
  const local = detail.srmSource === "local" ? " (checked by PitchSwipe against the configured split)" : "";
  return { card: { ok: true, text: `Sample-ratio check passed${local}.` }, forModel: "passed" };
}

export type ProposalOutput<C> = ToolOutput & { card: C };

const RULE_CHANCE_PCT = Math.round(LIMITS.winnerConfidence * 100);
const RULE_SWIPERS = LIMITS.minIdentitiesPerCard;
const int = (n: number) => n.toLocaleString("en-US");

/**
 * Flagsmith's chance as display text. Rounded like the review sheet, except that a chance just under the rule never
 * reads as the rule itself (0.949 is "94.9%", not "95%").
 */
export function chanceText(chance: number): { value: number; display: string } {
  const rounded = Math.round(chance * 100);
  if (chance < LIMITS.winnerConfidence && rounded >= RULE_CHANCE_PCT) {
    const tenth = Math.floor(chance * 1000) / 10;
    return { value: tenth, display: `${tenth.toFixed(1)}%` };
  }
  return { value: rounded, display: `${rounded}%` };
}

/**
 * A lift fraction as the Results page's Flagsmith panel shows it ("+12.0%"). The fact value is the shown magnitude:
 * the number guard matches unsigned number tokens, so the sign lives in the display text ("−3.1%").
 */
export function liftText(fraction: number): { value: number; display: string } {
  const shown = Math.abs(fraction * 100).toFixed(1);
  return { value: Number(shown), display: `${fraction >= 0 ? "+" : "−"}${shown}%` };
}

/**
 * Only the read methods of the deps, so no Flagsmith port, no write method (even one a caller's object happens to
 * carry) and no extra insight read ever travel with a proposal.
 */
function readOnly(deps: ReviewDeps): ReviewDeps {
  return {
    decks: { getForOwner: (ownerId, deckId) => deps.decks.getForOwner(ownerId, deckId) },
    results: { get: (deck, o) => deps.results.get(deck, o) },
    store: { getShip: (deckId) => deps.store.getShip(deckId) },
    now: deps.now,
    siteDomain: deps.siteDomain,
  };
}

const readTime = (deps: ReviewDeps): string => (deps.now?.() ?? new Date()).toISOString();

/* propose_ship ----------------------------------------------------------------------------------- */

/** Why nothing can ship yet, in words built from the same inputs the decided rule reads. Never an estimate. */
export function notReadyReasons(deck: Pick<WatchedDeck, "noun" | "controlKey" | "cards">, snap: ResultsSnapshot): string[] {
  const fl = snap.results;
  if (!fl || fl.cards.length === 0) return ["Flagsmith has no results for this test right now, so there is nothing to ship."];
  const lines: string[] = [];
  const leader = fl.cards
    .filter((c) => c.variantKey !== deck.controlKey)
    .sort((a, b) => b.chanceToBeatControl - a.chanceToBeatControl)[0];
  if (leader) {
    const name = cardName(deck, leader.variantKey);
    const shown = chanceText(leader.chanceToBeatControl).display;
    if (leader.chanceToBeatControl <= 0) lines.push("Flagsmith has not reported a chance to beat the control yet.");
    else if (leader.chanceToBeatControl < LIMITS.winnerConfidence) lines.push(`${name} is at ${shown} chance to beat the control; the rule needs ${RULE_CHANCE_PCT}%.`);
    else lines.push(`${name} is at ${shown} chance to beat the control, which meets the ${RULE_CHANCE_PCT}% the rule needs.`);
  }
  const order = deck.cards.map((c) => c.key);
  const byDeckOrder = [...fl.cards].sort((a, b) => order.indexOf(a.variantKey) - order.indexOf(b.variantKey));
  for (const c of byDeckOrder) {
    if (c.identities < RULE_SWIPERS) {
      lines.push(`${cardName(deck, c.variantKey)} has ${plural(c.identities, "swiper")}; each version needs ${RULE_SWIPERS} (${RULE_SWIPERS - c.identities} more).`);
    }
  }
  if (fl.srmWarning) lines.push("The sample-ratio check failed: the split between versions is off, so no winner can be called.");
  return lines;
}

export async function proposeShip(deps: ReviewDeps, ownerId: string, deckId: string, opts: ProposalOptions): Promise<ProposalOutput<ShipProposalCard>> {
  const read = readOnly(deps);
  // getReview reads Flagsmith once; keep what it read, so every number on the card is the one the rule saw.
  const seen: { deck?: WatchedDeck; snap?: ResultsSnapshot } = {};
  const results: ResultsSource = {
    async get(deck, o) {
      const snap = await read.results.get(deck, o);
      seen.deck = deck;
      seen.snap = snap;
      return snap;
    },
  };
  const out = await getReview({ ...read, results }, ownerId, deckId);
  if (!out.ok) throw new Error(out.error);
  const review = out.value;
  const { deck, snap } = seen;
  if (!deck || !snap) throw new Error("Could not read this test's results.");

  const readAt = readTime(read);
  const ref = opts.ref;
  const facts: SourceFact[] = [];
  const add = (key: string, label: string, value: number, display: string) => facts.push({ key: `${ref}.${key}`, label, value, display });
  add("rule.chance", "Chance the rule needs", RULE_CHANCE_PCT, `${RULE_CHANCE_PCT}%`);
  add("rule.swipers", "Swipers each version needs", RULE_SWIPERS, int(RULE_SWIPERS));
  if (review.swipers !== null) add("swipers", "Valid swipers", review.swipers, int(review.swipers));

  const fl = snap.results;
  const flDetail = fl ? detailOf(deck.controlKey, snap, opts.panel) : null;
  const cards: ProposalCardRow[] = deck.cards.map((c) => {
    const isControl = c.key === deck.controlKey;
    const label = cardName(deck, c.key);
    const slug = factSlug(c.key);
    const r = fl?.cards.find((x) => x.variantKey === c.key);
    const detail = flDetail?.variants.get(c.key);
    let chance: string | null = null;
    // Flagsmith reports no chance until it has enough data; the wrapper then sends 0, which is not a real 0%.
    const notComputed = detail !== undefined && detail.chanceToWin === null && r?.chanceToBeatControl === 0;
    if (r && !isControl && !notComputed) {
      const t = chanceText(r.chanceToBeatControl);
      chance = t.display;
      add(`${slug}.chance`, `${label} Flagsmith chance to beat the control`, t.value, t.display);
    }
    let swipers: string | null = null;
    if (r) {
      swipers = int(r.identities);
      add(`${slug}.swipers`, `${label} swipers in Flagsmith`, r.identities, swipers);
      if (r.identities < RULE_SWIPERS) add(`${slug}.short`, `${label} swipers still needed`, RULE_SWIPERS - r.identities, `${int(RULE_SWIPERS - r.identities)} more`);
    }
    let lift: string | null = null;
    let liftRange: string | null = null;
    if (!isControl && detail && detail.lift !== null) {
      const t = liftText(detail.lift);
      lift = t.display;
      add(`${slug}.lift`, `${label} lift vs the control`, t.value, t.display);
      if (detail.ciLow !== null && detail.ciHigh !== null) {
        const lo = liftText(detail.ciLow);
        const hi = liftText(detail.ciHigh);
        liftRange = `${lo.display} to ${hi.display}`;
        add(`${slug}.liftLow`, `${label} lift range low`, lo.value, lo.display);
        add(`${slug}.liftHigh`, `${label} lift range high`, hi.value, hi.display);
      }
    }
    return { key: c.key, label, text: c.text, isWinner: c.key === review.winnerKey, isControl, chance, swipers, lift, liftRange };
  });

  const assessment = assessDeck(fl, deck.controlKey, snap.swipers);
  const canShip = review.decided && !review.alreadyShipped && review.winnerKey !== null;
  const winnerName = review.winnerKey ? cardName(deck, review.winnerKey) : "";
  if (review.decided && review.winnerKey) {
    const t = chanceText(fl?.cards.find((c) => c.variantKey === review.winnerKey)?.chanceToBeatControl ?? 0);
    add("winner.chance", `${winnerName} Flagsmith chance to beat the control`, t.value, t.display);
  }
  add("waitlist", "Waitlist emails", deck.waitlist, int(deck.waitlist));
  if (canShip) add("flag.share", "Share of visitors the winner is served to after shipping", 100, "100%");

  // The same gate as the ship route: only text tests get the winner's text written as the flag's value; the others get
  // the 100/0 weights alone.
  const flagLine =
    writesText(deck.noun) && review.winnerText
      ? `The flag ${deck.flagName} serves the text of ${winnerName} to 100% of visitors: "${review.winnerText}".`
      : `The flag ${deck.flagName} serves ${winnerName} to 100% of visitors.`;
  const changes = canShip ? [review.steps[0], flagLine, ...review.steps.slice(1)].filter(Boolean) : [];
  const reasons = review.alreadyShipped
    ? ["This test is already shipped. Ask to undo the ship if you want to switch back."]
    : assessment.decided
      ? []
      : notReadyReasons(deck, snap);

  const srm = fl ? srmStatus(fl.srmWarning, flDetail) : { card: null, forModel: null };
  const card: ShipProposalCard = {
    kind: "shipProposal",
    deckId: deck.deckId,
    productName: deck.productName,
    title: deck.title,
    flagName: deck.flagName,
    decided: review.decided,
    alreadyShipped: review.alreadyShipped,
    canShip,
    winnerKey: review.winnerKey,
    winnerText: review.winnerText,
    headline: review.alreadyShipped ? "Already shipped" : canShip ? review.headline : (review.notDecidedText ?? "Not decided yet"),
    fromLine: review.fromLine,
    readAt,
    cards,
    srm: srm.card,
    changes,
    reasons,
    confirmLabel: `Approve and ship ${review.winnerKey ?? ""}`.trim(),
  };
  const result = {
    deckId: deck.deckId,
    deck: `${deck.productName} ${deck.title}`,
    decided: review.decided,
    canShip,
    alreadyShipped: review.alreadyShipped,
    winnerKey: review.winnerKey,
    cards: cards.map((c) => ({ key: c.key, isWinner: c.isWinner, isControl: c.isControl, chance: c.chance, swipers: c.swipers, lift: c.lift, liftRange: c.liftRange })),
    sampleRatioCheck: srm.forModel,
    reasons,
    changes,
    shipped: false,
    note: canShip ? "Nothing has changed. The user ships only by pressing Approve on the card." : "Nothing can be shipped now. Nothing has changed.",
  };
  return {
    result,
    facts,
    card,
    summary: canShip ? `Prepared a ship proposal for the ${deck.noun} test` : `Checked whether the ${deck.noun} test can ship`,
    call: `propose_ship(deck=${JSON.stringify(deck.deckId)})`,
  };
}

/* propose_undo ----------------------------------------------------------------------------------- */

export async function proposeUndo(deps: ReviewDeps, ownerId: string, deckId: string): Promise<ProposalOutput<UndoProposalCard>> {
  const read = readOnly(deps);
  const deck = await read.decks.getForOwner(ownerId, deckId);
  if (!deck) throw new Error("Test not found.");
  const readAt = readTime(read);
  const record = await read.store.getShip(deckId);
  const shipped = await getShipped(read, ownerId, deckId);
  const controlName = cardName(deck, deck.controlKey);
  const controlText = deck.cards.find((c) => c.key === deck.controlKey)?.text ?? null;
  const canUndo = shipped.ok && shipped.value.undoAvailable;

  let headline: string;
  let reasons: string[] = [];
  let changes: string[] = [];
  if (!shipped.ok) {
    headline = "Nothing to undo";
    reasons = ["Nothing is shipped for this test, so there is nothing to undo."];
  } else if (!shipped.value.undoAvailable && record?.completeConfirmed !== true) {
    // The ship route saves a failed attempt (no Flagsmith option, or complete refused or failed) with undoneAt set.
    headline = "Nothing to undo";
    reasons = ["The last ship attempt did not go through, so nothing is shipped and there is nothing to undo."];
  } else if (!shipped.value.undoAvailable) {
    headline = "Already undone";
    reasons = ["This ship was already undone, so there is nothing to switch back."];
  } else {
    headline = `Switch the ${deck.noun} test back to ${controlName}?`;
    changes = [
      // The shipped screen's own undo line when there is one.
      shipped.value.undoNote ?? `Undo serves ${controlName} to everyone again. The test itself will not restart.`,
      controlText ? `The flag ${deck.flagName} serves the control text again: "${controlText}".` : `The flag ${deck.flagName} serves the control again.`,
      "The Flagsmith experiment stays completed, so the test split does not come back.",
    ];
  }
  const winnerKey = shipped.ok ? shipped.value.winnerKey : null;
  const card: UndoProposalCard = {
    kind: "undoProposal",
    deckId: deck.deckId,
    productName: deck.productName,
    title: deck.title,
    flagName: deck.flagName,
    canUndo,
    winnerKey,
    controlKey: deck.controlKey,
    controlLabel: controlName,
    headline,
    // A failed attempt was never approved into a ship, so it gets no "Approved by" line.
    approvedLine: shipped.ok && (shipped.value.undoAvailable || record?.completeConfirmed === true) ? shipped.value.approvedLine : null,
    readAt,
    changes,
    reasons,
    confirmLabel: "Undo ship",
  };
  return {
    result: {
      deckId: deck.deckId,
      deck: `${deck.productName} ${deck.title}`,
      canUndo,
      winnerKey,
      controlKey: deck.controlKey,
      reasons,
      changes,
      undone: false,
      note: canUndo ? "Nothing has changed. The user undoes the ship only by pressing Undo ship on the card." : "There is nothing to undo. Nothing has changed.",
    },
    facts: [],
    card,
    summary: canUndo ? `Prepared an undo proposal for the ${deck.noun} test` : `Checked whether the ${deck.noun} test can be switched back`,
    call: `propose_undo(deck=${JSON.stringify(deck.deckId)})`,
  };
}
