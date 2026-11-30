// The "Measured" section of the Agent activity page: the duration and median helpers, the publish and card-ship
// measures from agentActions rows, the decided-to-shipped pairing from assistantEvents, the display text, the memory
// store's event read, and the section in GET /api/agent-actions. Every value must come from a log; nothing is estimated.
// Fakes only: no MongoDB, no Flagsmith.
// Run: npm test -- agent-activity
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

delete process.env.MONGODB_URI;

import {
  actionsScopeNote,
  cardShipLine,
  cardShipMeasures,
  decidedToShipped,
  decidedToShippedLine,
  durationMs,
  formatDuration,
  formatSeconds,
  isShipEventType,
  MEASURED_NOTE,
  measuredView,
  nothingMeasured,
  publishLine,
  publishMeasures,
  publishMedian,
  publishMedianLine,
  SHIP_EVENT_TYPES,
  testName,
} from "../measures";
import { createMemoryAgentActivityStore } from "../server/store";
import { loadAgentActivity } from "../server/service";
import type { AgentActionRow, FlagsmithCallView, ShipEventRow } from "../types";

const NOW = new Date("2026-11-30T10:00:00Z");
const ME = "64b000000000000000000001";
const DECK = "64d000000000000000000001";
const DECK2 = "64d000000000000000000002";
const NOT_MINE = "64d00000000000000000000f";
const NAMES = new Map([
  [DECK, "Mess Menu Daily · Headline test"],
  [DECK2, "Mess Menu Daily · Price test"],
]);

/** An ISO time `min` minutes after 08:00 on 30 Nov. */
const at = (min: number) => new Date(Date.parse("2026-11-30T08:00:00Z") + min * 60_000).toISOString();

const call = (i: number): FlagsmithCallView => ({ method: "POST", endpoint: `/api/v1/projects/1/features/${i}/`, status: 201, ms: 120, at: NOW.toISOString() });

let seq = 0;
/** An approved, successful row; override what a case needs. */
function row(over: Partial<AgentActionRow> = {}): AgentActionRow {
  return {
    id: `r${++seq}`,
    userId: ME,
    deckId: null,
    tool: "publish_test",
    callId: null,
    args: {},
    status: "approved",
    proposedAt: at(0),
    approvedAt: at(1),
    rejectedAt: null,
    result: { ok: true, summary: "Test published." },
    flagsmithCalls: [call(1), call(2), call(3)],
    flagsmithCallsDropped: 0,
    flagsmithMs: 360,
    totalMs: 4_321,
    followsId: null,
    createdAt: at(0),
    ...over,
  };
}

const ev = (deckId: string, type: ShipEventRow["type"], min: number): ShipEventRow => ({ deckId, type, at: at(min) });

/* Durations and medians ------------------------------------------------------------------------------------------------- */

describe("durationMs", () => {
  it("is the gap between two real times", () => {
    assert.equal(durationMs(at(0), at(26)), 26 * 60_000);
    assert.equal(durationMs(at(5), at(5)), 0);
  });

  it("is null for a missing or broken time, or a time before the start", () => {
    assert.equal(durationMs(null, at(1)), null);
    assert.equal(durationMs(at(1), undefined), null);
    assert.equal(durationMs("", at(1)), null);
    assert.equal(durationMs("not a time", at(1)), null);
    assert.equal(durationMs(at(10), at(9)), null);
  });
});

describe("formatSeconds", () => {
  it("shows seconds with one decimal", () => {
    assert.deepEqual([4_321, 840, 0, 75_300, 2_000].map(formatSeconds), ["4.3 s", "0.8 s", "0.0 s", "75.3 s", "2.0 s"]);
  });

  it("is null for a missing or negative time", () => {
    assert.deepEqual([null, undefined, -1, Number.NaN, Number.POSITIVE_INFINITY].map(formatSeconds), [null, null, null, null, null]);
  });
});

describe("formatDuration", () => {
  it("rounds to the unit it shows", () => {
    const min = 60_000;
    const h = 60 * min;
    assert.deepEqual(
      [0, 45_000, 59_600, 26 * min, 26 * min + 20_000, 59.6 * min, 2 * h, 3 * h + 5 * min, 23 * h + 59.6 * min, 24 * h, 52 * h, 49 * h + 40 * min].map(formatDuration),
      ["0 s", "45 s", "1 min", "26 min", "26 min", "1 h", "2 h", "3 h 5 min", "1 day", "1 day", "2 days 4 h", "2 days 2 h"],
    );
  });

  it("is null for a missing or negative time", () => {
    assert.deepEqual([null, undefined, -5, Number.NaN].map(formatDuration), [null, null, null, null]);
  });
});

describe("publishMedian", () => {
  it("needs 2 or more publishes", () => {
    assert.equal(publishMedian([]), null);
    assert.equal(publishMedian([{ calls: 12, totalMs: 3_000 }]), null);
  });

  it("is the middle value, or the mean of the two middle values", () => {
    assert.deepEqual(publishMedian([{ calls: 12, totalMs: 3_000 }, { calls: 13, totalMs: 5_000 }]), { calls: 12.5, totalMs: 4_000, over: 2 });
    assert.deepEqual(
      publishMedian([
        { calls: 20, totalMs: 9_000 },
        { calls: 12, totalMs: 3_000 },
        { calls: 14, totalMs: 4_100 },
      ]),
      { calls: 14, totalMs: 4_100, over: 3 },
    );
  });
});

/* Rows to measures --------------------------------------------------------------------------------------------------------- */

describe("publishMeasures", () => {
  it("keeps only approved publish_test rows that succeeded and have a recorded time, newest first", () => {
    const rows = [
      row({ id: "old", approvedAt: at(1) }),
      row({ id: "new", approvedAt: at(30), totalMs: 2_000, flagsmithCalls: [call(1)] }),
      row({ id: "rejected", status: "rejected", approvedAt: null, rejectedAt: at(2), result: null, totalMs: null }),
      row({ id: "open", status: "proposed", approvedAt: null, result: null, totalMs: null }),
      row({ id: "failed", result: { ok: false, error: "Only drafts can be published." } }),
      row({ id: "refused", result: { ok: false, error: "Read-only." }, flagsmithCalls: [], flagsmithMs: 0, totalMs: null }),
      row({ id: "no-result", result: null, totalMs: null }),
      row({ id: "no-time", totalMs: null }),
      row({ id: "other-tool", tool: "create_product" }),
      row({ id: "ship", tool: "propose_ship" }),
    ];
    assert.deepEqual(publishMeasures(rows), [
      { id: "new", at: at(30), calls: 1, totalMs: 2_000 },
      { id: "old", at: at(1), calls: 3, totalMs: 4_321 },
    ]);
  });

  it("counts the calls only counted after the recorder's list was full", () => {
    const [p] = publishMeasures([row({ flagsmithCalls: [call(1), call(2)], flagsmithCallsDropped: 4, flagsmithMs: null })]);
    assert.equal(p.calls, 6);
  });

  it("shows no approval time when none was recorded, and still sorts the row by when it was written", () => {
    const out = publishMeasures([row({ id: "b", approvedAt: at(3) }), row({ id: "a", approvedAt: null, createdAt: at(7) }), row({ id: "c", approvedAt: at(10) })]);
    assert.deepEqual(
      out.map((p) => [p.id, p.at]),
      [
        ["c", at(10)],
        ["a", null],
        ["b", at(3)],
      ],
      "the row's write time is never shown as its approval time",
    );
  });
});

describe("cardShipMeasures", () => {
  it("keeps successful ships approved on the card, later answers included, newest first, named by test", () => {
    const rows = [
      row({ id: "first", tool: "propose_ship", deckId: DECK, approvedAt: at(10), totalMs: 3_100 }),
      row({ id: "retry", tool: "propose_ship", deckId: DECK2, followsId: "x", approvedAt: at(50), totalMs: 6_000 }),
      row({ id: "failed", tool: "propose_ship", deckId: DECK, result: { ok: false, error: "Flagsmith could not end the experiment." } }),
      row({ id: "not-now", tool: "propose_ship", deckId: DECK, status: "rejected", result: null, totalMs: null }),
      row({ id: "gone", tool: "propose_ship", deckId: NOT_MINE, approvedAt: at(5), totalMs: 2_500 }),
      row({ id: "undo", tool: "propose_undo", deckId: DECK }),
    ];
    assert.deepEqual(cardShipMeasures(rows, NAMES), [
      { id: "retry", deckId: DECK2, label: "Mess Menu Daily · Price test", at: at(50), totalMs: 6_000 },
      { id: "first", deckId: DECK, label: "Mess Menu Daily · Headline test", at: at(10), totalMs: 3_100 },
      { id: "gone", deckId: NOT_MINE, label: null, at: at(5), totalMs: 2_500 },
    ]);
  });

  it("shows no approval time when none was recorded", () => {
    const [c] = cardShipMeasures([row({ tool: "propose_ship", deckId: DECK, approvedAt: null, createdAt: at(24) })], NAMES);
    assert.equal(c.at, null);
    assert.equal(cardShipLine(c), "Mess Menu Daily · Headline test: approval to done in 4.3 s", "the line still shows");
  });
});

describe("actionsScopeNote", () => {
  it("says the publishes and card ships cover only the newest actions when the page got the most it lists", () => {
    assert.equal(actionsScopeNote(100, 100), "From your newest 100 actions.");
    assert.equal(actionsScopeNote(120, 100), "From your newest 100 actions.");
    assert.equal(actionsScopeNote(99, 100), null);
    assert.equal(actionsScopeNote(0, 100), null);
  });
});

/* Decided to shipped --------------------------------------------------------------------------------------------------------- */

describe("decidedToShipped", () => {
  it("is the time from the decided event to the shipped event", () => {
    assert.deepEqual(decidedToShipped([ev(DECK, "decided", 0), ev(DECK, "shipped", 26)], NAMES), [
      { deckId: DECK, label: "Mess Menu Daily · Headline test", decidedAt: at(0), shippedAt: at(26), ms: 26 * 60_000 },
    ]);
  });

  it("uses the first decided event before the ship when there are several", () => {
    const out = decidedToShipped([ev(DECK, "decided", 0), ev(DECK, "decided", 90), ev(DECK, "decided", 200), ev(DECK, "shipped", 240)], NAMES);
    assert.deepEqual(
      out.map((d) => [d.decidedAt, d.shippedAt, d.ms]),
      [[at(0), at(240), 240 * 60_000]],
    );
  });

  it("orders the events by time whatever order they come in", () => {
    const out = decidedToShipped([ev(DECK, "shipped", 26), ev(DECK, "decided", 10), ev(DECK, "decided", 0)], NAMES);
    assert.deepEqual(
      out.map((d) => d.ms),
      [26 * 60_000],
    );
  });

  it("drops a ship that was undone", () => {
    assert.deepEqual(decidedToShipped([ev(DECK, "decided", 0), ev(DECK, "shipped", 26), ev(DECK, "undone", 30)], NAMES), []);
  });

  // The watcher writes no new "decided" event once a test has a ship record, and an undo keeps the record, so a ship
  // again after an undo has only the test's first decided event before it.
  it("measures a ship again after an undo from the test's first decided event to the ship that stands", () => {
    const again = [ev(DECK, "decided", 0), ev(DECK, "shipped", 26), ev(DECK, "undone", 30), ev(DECK, "shipped", 60)];
    assert.deepEqual(decidedToShipped(again, NAMES), [{ deckId: DECK, label: "Mess Menu Daily · Headline test", decidedAt: at(0), shippedAt: at(60), ms: 60 * 60_000 }]);
  });

  it("drops a ship again that was undone too", () => {
    assert.deepEqual(decidedToShipped([ev(DECK, "decided", 0), ev(DECK, "shipped", 26), ev(DECK, "undone", 30), ev(DECK, "shipped", 60), ev(DECK, "undone", 75)], NAMES), []);
  });

  it("gives a ship again after an undo no time when the test was never decided", () => {
    assert.deepEqual(decidedToShipped([ev(DECK, "shipped", 5), ev(DECK, "undone", 10), ev(DECK, "shipped", 20)], NAMES), []);
  });

  it("counts a decided event at the same time as the ship as before it", () => {
    assert.deepEqual(
      decidedToShipped([ev(DECK, "shipped", 5), ev(DECK, "decided", 5)], NAMES).map((d) => d.ms),
      [0],
    );
  });

  it("ignores an event type it does not read, inherited object keys included", () => {
    const events = [ev(DECK, "decided", 0), ev(DECK, "shipped", 26), ...["toString", "constructor", "checked"].map((type) => ({ deckId: DECK, type, at: at(30) }) as unknown as ShipEventRow)];
    assert.deepEqual(
      decidedToShipped(events, NAMES).map((d) => d.ms),
      [26 * 60_000],
      "an unknown type is not read as an undo",
    );
  });

  it("shows nothing for a missing event", () => {
    assert.deepEqual(decidedToShipped([ev(DECK, "shipped", 26)], NAMES), [], "shipped before any decided event");
    assert.deepEqual(decidedToShipped([ev(DECK, "decided", 0)], NAMES), [], "decided, not shipped");
    assert.deepEqual(decidedToShipped([ev(DECK, "shipped", 5), ev(DECK, "decided", 10)], NAMES), [], "a decided event after the ship is not its own");
    assert.deepEqual(decidedToShipped([], NAMES), []);
  });

  it("skips events with a broken time and tests that are not the founder's", () => {
    const events = [ev(DECK, "decided", 0), { deckId: DECK, type: "decided" as const, at: "not a time" }, ev(DECK, "shipped", 26), ev(NOT_MINE, "decided", 0), ev(NOT_MINE, "shipped", 3)];
    assert.deepEqual(
      decidedToShipped(events, NAMES).map((d) => [d.deckId, d.ms]),
      [[DECK, 26 * 60_000]],
    );
  });

  it("lists one line per test, newest ship first", () => {
    const events = [ev(DECK, "decided", 0), ev(DECK, "shipped", 26), ev(DECK2, "decided", 10), ev(DECK2, "shipped", 100)];
    assert.deepEqual(
      decidedToShipped(events, NAMES).map((d) => d.deckId),
      [DECK2, DECK],
    );
  });
});

/* Display ------------------------------------------------------------------------------------------------------------------- */

describe("measure text", () => {
  it("publish lines, singular and plural, with seconds to one decimal", () => {
    assert.equal(publishLine({ calls: 14, totalMs: 3_240 }), "publish_test: 14 Flagsmith calls in 3.2 s after one approval");
    assert.equal(publishLine({ calls: 1, totalMs: 800 }), "publish_test: 1 Flagsmith call in 0.8 s after one approval");
  });

  it("the publish median line", () => {
    assert.equal(publishMedianLine({ calls: 14, totalMs: 4_100, over: 3 }), "Median over 3 publishes: 14 Flagsmith calls in 4.1 s");
    assert.equal(publishMedianLine({ calls: 12.5, totalMs: 4_000, over: 2 }), "Median over 2 publishes: 12.5 Flagsmith calls in 4.0 s");
  });

  it("decided to shipped, with the test's product and name", () => {
    assert.equal(decidedToShippedLine({ label: "Mess Menu Daily · Headline test", ms: 26 * 60_000 }), "Mess Menu Daily · Headline test: decided to shipped in 26 min");
    assert.equal(decidedToShippedLine({ label: "Voice Khata · Price test", ms: 27 * 3_600_000 }), "Voice Khata · Price test: decided to shipped in 1 day 3 h");
  });

  it("card ships, with or without the test's name", () => {
    assert.equal(cardShipLine({ label: "Mess Menu Daily · Headline test", totalMs: 3_100 }), "Mess Menu Daily · Headline test: approval to done in 3.1 s");
    assert.equal(cardShipLine({ label: null, totalMs: 3_100 }), "Approval to done in 3.1 s");
  });

  it("the note, and the test name", () => {
    assert.equal(MEASURED_NOTE, "Measured from logs. No estimates.");
    assert.equal(testName({ label: "Mess Menu Daily Headline test", product: "Mess Menu Daily", title: "Headline test" }), "Mess Menu Daily · Headline test");
    assert.equal(testName({ label: "Headline test", product: null, title: "Headline test" }), "Headline test");
    assert.equal(testName({ label: "Voice Khata Headline test" }), "Voice Khata Headline test");
  });
});

describe("measuredView", () => {
  it("is empty, and hidden, when nothing was measured", () => {
    const m = measuredView({ actions: [row({ status: "rejected", result: null, totalMs: null })], events: [ev(DECK, "decided", 0)], names: NAMES });
    assert.deepEqual(m, { publishes: [], publishMedian: null, decidedToShipped: [], cardShips: [] });
    assert.equal(nothingMeasured(m), true);
    assert.equal(nothingMeasured(undefined), true, "a response without the section shows nothing");
  });

  it("has the median only with 2 or more publishes", () => {
    const one = measuredView({ actions: [row()], events: [], names: NAMES });
    assert.equal(one.publishes.length, 1);
    assert.equal(one.publishMedian, null);
    assert.equal(nothingMeasured(one), false);
    const two = measuredView({ actions: [row({ totalMs: 3_000 }), row({ totalMs: 5_000, flagsmithCalls: [call(1)] })], events: [], names: NAMES });
    assert.deepEqual(two.publishMedian, { calls: 2, totalMs: 4_000, over: 2 });
  });

  it("each measure shows on its own", () => {
    assert.equal(nothingMeasured(measuredView({ actions: [], events: [ev(DECK, "decided", 0), ev(DECK, "shipped", 26)], names: NAMES })), false);
    assert.equal(nothingMeasured(measuredView({ actions: [row({ tool: "propose_ship", deckId: DECK })], events: [], names: NAMES })), false);
  });
});

/* Store and API -------------------------------------------------------------------------------------------------------------- */

describe("isShipEventType", () => {
  it("is true only for the three types the measure reads", () => {
    assert.deepEqual([...SHIP_EVENT_TYPES], ["decided", "shipped", "undone"]);
    assert.deepEqual(["decided", "shipped", "undone", "checked", "approved", "toString", "constructor", "__proto__", "", null, 1].map(isShipEventType), [
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe("memory store listShipEvents", () => {
  it("returns only these decks' decided, shipped and undone events, oldest first", async () => {
    const s = createMemoryAgentActivityStore({
      events: [
        { deckId: DECK, type: "shipped", at: at(26) },
        { deckId: DECK, type: "checked", at: at(1) },
        { deckId: DECK, type: "approved", at: at(26) },
        { deckId: DECK, type: "decided", at: at(0) },
        { deckId: DECK2, type: "undone", at: at(40) },
        { deckId: NOT_MINE, type: "decided", at: at(2) },
      ],
    });
    assert.deepEqual(await s.listShipEvents([DECK, DECK2]), [ev(DECK, "decided", 0), ev(DECK, "shipped", 26), ev(DECK2, "undone", 40)]);
    assert.deepEqual(await s.listShipEvents([]), []);
  });
});

describe("loadAgentActivity: the Measured section", () => {
  it("measures the caller's publishes and card ships and their own tests' decided-to-shipped times", async () => {
    const s = createMemoryAgentActivityStore({
      events: [
        { deckId: DECK, type: "decided", at: at(0) },
        { deckId: DECK, type: "checked", at: at(5) },
        { deckId: DECK, type: "shipped", at: at(26) },
        { deckId: DECK2, type: "decided", at: at(10) },
        { deckId: DECK2, type: "shipped", at: at(20) },
        { deckId: DECK2, type: "undone", at: at(30) },
        { deckId: NOT_MINE, type: "decided", at: at(0) },
        { deckId: NOT_MINE, type: "shipped", at: at(1) },
      ],
    });
    const finish = async (id: string | null, calls: number, totalMs: number) =>
      s.finish(id!, { result: { ok: true, summary: "Done." }, flagsmithCalls: Array.from({ length: calls }, (_, i) => call(i)), flagsmithCallsDropped: 0, flagsmithMs: calls * 120, totalMs });
    await finish(await s.approveCall({ userId: ME, tool: "publish_test", callId: "p1", args: { test: "Headline" }, at: new Date(at(1)) }), 12, 3_000);
    await finish(await s.approveCall({ userId: ME, tool: "publish_test", callId: "p2", args: { test: "Price" }, at: new Date(at(2)) }), 14, 5_000);
    await finish(await s.approveCall({ userId: "64b000000000000000000002", tool: "publish_test", callId: "p3", args: {}, at: new Date(at(3)) }), 99, 99_000);
    const ship = await s.propose({ userId: ME, tool: "propose_ship", deckId: DECK, args: { winnerKey: "B" }, at: new Date(at(24)) });
    await s.claim({ id: ship!, userId: ME, deckId: DECK, tool: "propose_ship", winnerKey: "B", at: new Date(at(26)) });
    await finish(ship, 4, 3_100);

    const view = await loadAgentActivity(
      {
        store: s,
        now: () => NOW,
        tests: async (userId) =>
          userId === ME
            ? [
                { id: DECK, label: "Mess Menu Daily Headline test", product: "Mess Menu Daily", title: "Headline test" },
                { id: DECK2, label: "Mess Menu Daily Price test", product: "Mess Menu Daily", title: "Price test" },
              ]
            : [],
      },
      ME,
    );
    const m = view.measured;
    assert.deepEqual(
      m.publishes.map((p) => publishLine(p)),
      ["publish_test: 14 Flagsmith calls in 5.0 s after one approval", "publish_test: 12 Flagsmith calls in 3.0 s after one approval"],
      "the caller's own publishes, newest first",
    );
    assert.equal(publishMedianLine(m.publishMedian!), "Median over 2 publishes: 13 Flagsmith calls in 4.0 s");
    assert.deepEqual(
      m.decidedToShipped.map((d) => decidedToShippedLine(d)),
      ["Mess Menu Daily · Headline test: decided to shipped in 26 min"],
      "the undone ship and the other founder's test are not shown",
    );
    assert.deepEqual(
      m.cardShips.map((c) => cardShipLine(c)),
      ["Mess Menu Daily · Headline test: approval to done in 3.1 s"],
    );
    assert.deepEqual(
      view.actions.map((a) => a.testLabel),
      ["Mess Menu Daily Headline test", null, null],
      "the action list keeps its own label",
    );
  });

  it("is empty for a founder with no measured steps", async () => {
    const view = await loadAgentActivity({ store: createMemoryAgentActivityStore(), tests: async () => [], now: () => NOW }, ME);
    assert.deepEqual(view.measured, { publishes: [], publishMedian: null, decidedToShipped: [], cardShips: [] });
  });
});

/* Static checks ------------------------------------------------------------------------------------------------------------- */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

describe("Measured wiring", () => {
  const files = ["src/features/agent-activity/measures.ts", "src/features/agent-activity/types.ts", "src/features/agent-activity/server/service.ts", "src/features/agent-activity/ui/agent-activity-screen.tsx"];

  it("no time-saved figure is computed or shown", () => {
    for (const file of files) {
      const src = read(file);
      assert.doesNotMatch(src, /\b(minutes?|mins?|hours?|time)[\s_-]*saved\b/i, `${file} names a saved time`);
      assert.doesNotMatch(src, /\bsaved(Ms|Minutes|Min|Time)\b|\btimeSaved\b|\bminutesSaved\b/, `${file} has a saved-time field`);
    }
  });

  it("the page shows the section only when something was measured, with the note", () => {
    const screen = read("src/features/agent-activity/ui/agent-activity-screen.tsx");
    assert.match(screen, /nothingMeasured\(view\.measured\) \? null : <Measured m=\{view\.measured\} scope=\{actionsScopeNote\(actions\.length, view\.limit\)\} \/>/);
    assert.match(screen, /\{MEASURED_NOTE\}/);
    assert.match(screen, /m\.publishMedian \? publishMedianLine\(m\.publishMedian\) : null/);
  });

  it("the publish and card-ship groups say when they cover only the newest actions", () => {
    const screen = read("src/features/agent-activity/ui/agent-activity-screen.tsx");
    assert.match(screen, /<MeasureGroup title="Tests published from Ask PitchSwipe" [^>]*note=\{scope\}>/);
    assert.match(screen, /<MeasureGroup title="Ships approved on Ask PitchSwipe's card" note=\{scope\}>/);
    assert.doesNotMatch(screen, /<MeasureGroup title="Decided to shipped"[^>]*note=/, "decided to shipped reads every event");
    assert.match(screen, /\{note \? <p className="text-xs text-muted-foreground">\{note\}<\/p> : null\}/);
  });

  it("an approval time is shown only when one was recorded", () => {
    const measures = read("src/features/agent-activity/measures.ts");
    assert.doesNotMatch(measures, /at: r\.approvedAt \?\?/, "no fallback to another time");
    const screen = read("src/features/agent-activity/ui/agent-activity-screen.tsx");
    assert.match(screen, /when\(p\.at\) && `Approved \$\{when\(p\.at\)\}`/);
    assert.match(screen, /when\(c\.at\) && `Approved \$\{when\(c\.at\)\}`/);
  });

  it("the API computes the section on the server", () => {
    const service = read("src/features/agent-activity/server/service.ts");
    assert.match(service, /measured: measuredView\(\{ actions, events: shipEvents, names: /);
    assert.match(service, /deps\.store\.listShipEvents\(deckIds\)/);
  });
});
