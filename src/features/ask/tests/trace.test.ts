// Run: npm test -- ask
// Internal trace lines ("Hid a card", "Skipped statRow") stay in the server dev log, and the "could not check the numbers"
// line never appears when no data is shown. In-memory only: no database, no network, no model key.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

delete process.env.MONGODB_URI;

const { buildFactTable } = await import("@/shared/lib/ai");
const { buildComponents, composeAnswer, FALLBACK_TEXT, NO_DATA_TEXT } = await import("../compose");
const { salvageSentences } = await import("../server/salvage");
const { createMemoryStore } = await import("@/features/decks/server/store-memory");
const { setStoreForTests } = await import("@/features/decks/server/store");
const reg = await import("../server/registry");
const { numberGuard } = await import("../server/chat");

const TRACE = /Hid a card|Skipped|Hid the written|could not be checked|at most 2 Leads/i;
const table = buildFactTable([{ key: "p.total", label: "Products", value: 10, display: "10" }]);
const statStep = {
  id: "get_segments#1",
  ref: "get_segments1",
  tool: "get_segments",
  args: {},
  ok: true,
  summary: "s",
  call: "get_segments()",
  result: {},
  facts: [],
};

describe("trace lines stay in the dev log", () => {
  it("buildComponents keeps hid/skipped lines in trace, not notes", () => {
    const out = buildComponents([statStep as never], [{ component: "statRow", source: "get_segments#1" }, { component: "nonsense" }]);
    assert.ok(out.trace.some((l) => /Skipped statRow: it needs get_results/.test(l)));
    assert.deepEqual(out.notes, []);
  });

  it("composeAnswer logs the lines and returns no notes", () => {
    const lines: string[] = [];
    const loop = { steps: [statStep as never], final: { text: "Hello there.", components: [{ component: "statRow", source: "get_segments#1" }] }, model: "m" };
    const a = composeAnswer(loop, { name: "t", model: "m" }, (l) => lines.push(l));
    assert.ok(lines.some((l) => /Skipped statRow/.test(l)));
    assert.deepEqual(a.notes, []);
    assert.ok(!JSON.stringify(a).match(TRACE), "nothing internal in the answer");
  });

  it("a loop error is logged, not shown", () => {
    const lines: string[] = [];
    const a = composeAnswer({ steps: [], final: null, model: "m", error: "provider exploded: key sk-123" } as never, { name: "t", model: "m" }, (l) => lines.push(l));
    assert.deepEqual(a.notes, []);
    assert.ok(!JSON.stringify(a).includes("sk-123"));
    assert.ok(lines.some((l) => l.includes("provider exploded")));
  });

  it("the show tool returns no trace text to the browser", async () => {
    setStoreForTests(createMemoryStore());
    const run = reg.newRun({ currentDeckId: "", productName: "", decks: {}, comments: async () => [], experiment: async () => null });
    run.steps.push(statStep as never);
    const tools = reg.buildChatTools(run) as Record<string, { execute: (i: unknown, o: unknown) => Promise<{ components: unknown[]; notes: string[] }> }>;
    const out = await tools.show.execute({ components: [{ component: "statRow", source: "get_segments#1" }] }, {});
    assert.deepEqual(out.notes, []);
    assert.ok(!JSON.stringify(out).match(TRACE));
  });
});

describe("could not check the numbers needs data on screen", () => {
  it("keeps the sentences that pass instead of the safe line", () => {
    assert.equal(salvageSentences("You have {p.total} products. About 42 are live.", table), "You have 10 products.");
    assert.equal(salvageSentences("It is 99 now.", table), null);
  });

  it("composeAnswer: failing text with no component never says 'showing only the data'", () => {
    const a = composeAnswer({ steps: [], final: { text: "It is 99 now.", components: [] }, model: "m" }, { name: "t", model: "m" }, () => {});
    assert.equal(a.text, NO_DATA_TEXT);
    assert.notEqual(a.text, FALLBACK_TEXT);
    assert.equal(a.components.length, 0);
  });

  it("composeAnswer: partly good text is salvaged", () => {
    const a = composeAnswer({ steps: [], final: { text: "It is 99 now. Nice work.", components: [] }, model: "m" }, { name: "t", model: "m" }, () => {});
    assert.equal(a.text, "Nice work.");
  });

  async function guard(run: ReturnType<typeof reg.newRun>, text: string): Promise<string> {
    const t = numberGuard(run)({ tools: {}, stopStream() {} } as never);
    const w = t.writable.getWriter();
    const r = t.readable.getReader();
    void (async () => {
      await w.write({ type: "text-start", id: "1" } as never);
      await w.write({ type: "text-delta", id: "1", text } as never);
      await w.write({ type: "text-end", id: "1" } as never);
      await w.close();
    })();
    let out = "";
    for (;;) {
      const { value, done } = await r.read();
      if (done) break;
      if ((value as { type: string }).type === "text-delta") out += (value as unknown as { text: string }).text;
    }
    return out;
  }
  const empty = { currentDeckId: "", productName: "", decks: {}, comments: async () => [], experiment: async () => null };

  it("chat guard: no data shown gives the no-data line, data shown gives 'showing only the data'", async () => {
    assert.equal(await guard(reg.newRun(empty), "You have 42 products."), NO_DATA_TEXT);
    const shown = reg.newRun(empty);
    shown.shown = 2;
    assert.equal(await guard(shown, "You have 42 products."), FALLBACK_TEXT);
  });
});
