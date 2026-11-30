// The agent audit log: the pure rules, the memory store, the audit helpers the chat, the ship and undo routes and the
// cron use, the Agent activity view, and static checks that nothing here can ship, undo or change a flag.
// Fakes only: no MongoDB, no Flagsmith, no model key.
// Run: npm test -- agent-activity
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

delete process.env.MONGODB_URI;

import { sampleFlagsmithResults } from "@/shared/lib/testing/sample-deck";
import { createFlagsmith } from "@/features/flagsmith";
import { timeFlagsmithCall } from "@/features/flagsmith/server/recorder";
import { createMemoryAssistantStore } from "@/features/assistant/server/store";
import { runWatcher, type WatcherDeps } from "@/features/assistant/server/watcher";
import { shipDeck, undoDeck, type FlagsmithPort, type ShipDeps } from "@/features/assistant/ship";
import type { DeckSource, ResultsSource } from "@/features/assistant/server/sources";
import type { ResultsSnapshot, WatchedDeck } from "@/features/assistant/types";
import type { FlagsmithExperimentResults } from "@/types";

import { FlagsmithApiError } from "@/features/flagsmith/errors";
import {
  actionMeta,
  agentTotals,
  argLines,
  callCountOf,
  formatMs,
  median,
  rejectedCalls,
  resultOfChatAction,
  resultOfOutcome,
  sanitiseArgs,
  SERVER_ERROR_TEXT,
  toolLabel,
  watcherRunRow,
  watcherRunsLine,
  MAX_ARGS_CHARS,
} from "../rules";
import { createMemoryAgentActivityStore, getAgentActivityStore, type AgentActivityStore } from "../server/store";
import { agentActionIdFrom, countingStore, logProposal, logRefusal, logRejections, rejectCardProposal, runAndLogWatcher, runApprovedAction, withCardApproval } from "../server/audit";
import { MAX_RECORDED_CALLS } from "@/features/flagsmith/server/recorder";
import { ACTIVITY_LIMIT, DAY_MS, loadAgentActivity } from "../server/service";
import type { AgentActionRow, WatcherRunRow } from "../types";

const NOW = new Date("2026-11-30T10:00:00Z");
const ME = "64b000000000000000000001";
const OTHER = "64b000000000000000000002";
const DECK_ID = "64d000000000000000000001";

/** A clock that moves `stepMs` every time it is read. */
function clock(start = NOW, stepMs = 100) {
  let t = start.getTime();
  return () => {
    const d = new Date(t);
    t += stepMs;
    return d;
  };
}

/** console.error silenced while `fn` runs (the helpers log a failed write), with what was logged. */
async function quiet<T>(fn: () => Promise<T>): Promise<{ value: T; logged: string[] }> {
  const original = console.error;
  const logged: string[] = [];
  console.error = (...args: unknown[]) => void logged.push(args.map(String).join(" "));
  try {
    return { value: await fn(), logged };
  } finally {
    console.error = original;
  }
}

/** A store whose every method throws: the log is down. */
function brokenStore(): AgentActivityStore {
  const fail = async () => {
    throw new Error("mongo down");
  };
  return { propose: fail, reject: fail, approveCall: fail, markRefused: fail, claim: fail, followUp: fail, finish: fail, list: fail, addWatcherRun: fail, countWatcherRuns: fail, firstWatcherRunAt: fail, countChecks: fail, listShipEvents: fail };
}

/** A store that fails the test if anything touches it. */
function untouchable(): AgentActivityStore {
  const never = async () => assert.fail("the audit store must not be touched");
  return { propose: never, reject: never, approveCall: never, markRefused: never, claim: never, followUp: never, finish: never, list: never, addWatcherRun: never, countWatcherRuns: never, firstWatcherRunAt: never, countChecks: never, listShipEvents: never };
}

/* Rules ------------------------------------------------------------------------------------------------------------ */

describe("sanitiseArgs", () => {
  it("drops keys that look like secrets and hides credential-looking values", () => {
    const out = sanitiseArgs({
      name: "Mess Menu",
      apiKey: "abc",
      token: "t",
      password: "p",
      authorization: "x",
      nested: { secret: "s", keep: "yes", sessionId: "z" },
      header: "Bearer abc.def",
      jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.sig",
      server: "ser.abcdefghijklmnop",
      winnerKey: "B",
      $where: "1",
    });
    assert.deepEqual(out, { name: "Mess Menu", nested: { keep: "yes" }, header: "[hidden]", jwt: "[hidden]", server: "[hidden]", winnerKey: "B" });
  });

  it("caps strings, lists and nesting, and keeps plain values", () => {
    const out = sanitiseArgs({ long: "x".repeat(500), list: Array.from({ length: 30 }, (_, i) => i), deep: { a: { b: { c: { d: 1 } } } }, ok: true, n: 3, nan: Number.NaN, fn: () => 1, dotted: { "a.b": 1 } });
    assert.equal((out.long as string).length, 200);
    assert.equal((out.list as number[]).length, 20);
    assert.deepEqual(out.deep, { a: { b: "[nested]" } });
    assert.deepEqual([out.ok, out.n, out.nan, "fn" in out], [true, 3, null, false]);
    assert.deepEqual(out.dotted, { a_b: 1 });
  });

  it("keeps only the key names when the whole is too big, and never throws", () => {
    const big = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`field${i}`, "y".repeat(199)]));
    const out = sanitiseArgs(big);
    assert.equal(out.truncated, true);
    assert.equal((out.keys as string[]).length, 20);
    assert.ok(JSON.stringify(out).length <= MAX_ARGS_CHARS);
    assert.deepEqual(sanitiseArgs(null), {});
    assert.deepEqual(sanitiseArgs(["a"]), {});
    assert.deepEqual(sanitiseArgs("text"), {});
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    assert.doesNotThrow(() => sanitiseArgs(cyclic));
  });
});

describe("totals and the median", () => {
  it("median: odd, even, empty, and ignores missing values", () => {
    assert.equal(median([300, 100, 200]), 200);
    assert.equal(median([100, 400, 200, 300]), 250);
    assert.equal(median([]), null);
    assert.equal(median([null, undefined, Number.NaN]), null);
    assert.equal(median([null, 50]), 50);
  });

  it("agentTotals counts statuses and Flagsmith calls over exactly the rows given", () => {
    const call = { method: "GET", endpoint: "/x", status: 200, ms: 10, at: NOW.toISOString() };
    const rows = [
      { status: "approved" as const, flagsmithCalls: [call, call], totalMs: 900 },
      { status: "approved" as const, flagsmithCalls: [call], totalMs: 1_500 },
      { status: "approved" as const, flagsmithCalls: [], totalMs: null },
      { status: "rejected" as const, flagsmithCalls: [], totalMs: null },
      { status: "proposed" as const, flagsmithCalls: [], totalMs: null },
    ];
    assert.deepEqual(agentTotals(rows), { proposed: 5, approved: 3, rejected: 1, open: 1, flagsmithCalls: 3, medianTotalMs: 1_200, timed: 2 });
    assert.deepEqual(agentTotals([]), { proposed: 0, approved: 0, rejected: 0, open: 0, flagsmithCalls: 0, medianTotalMs: null, timed: 0 });
  });

  it("a later answer on the same card is an approval but not another proposal; counted-only calls are in the call total", () => {
    const call = { method: "GET", endpoint: "/x", status: 200, ms: 10, at: NOW.toISOString() };
    const rows = [
      { status: "rejected" as const, flagsmithCalls: [], totalMs: null, followsId: null },
      { status: "approved" as const, flagsmithCalls: [call, call], flagsmithCallsDropped: 3, totalMs: 800, followsId: "aa1" },
    ];
    assert.deepEqual(agentTotals(rows), { proposed: 1, approved: 1, rejected: 1, open: 0, flagsmithCalls: 5, medianTotalMs: 800, timed: 1 });
    assert.equal(callCountOf({ flagsmithCalls: [call], flagsmithCallsDropped: Number.NaN }), 1);
  });
});

describe("results, answers and display", () => {
  it("a chat action's result never carries the invite link", () => {
    const done = { title: "Invite sent", text: "They get an email.", href: "/x", linkLabel: "Open", copyText: "https://app.test/invite/secret-token" };
    const r = resultOfChatAction({ ok: true, done });
    assert.deepEqual(r, { ok: true, summary: "Invite sent. They get an email." });
    assert.ok(!JSON.stringify(r).includes("secret-token"));
    assert.deepEqual(resultOfChatAction({ ok: false, error: "Nope." }), { ok: false, error: "Nope." });
  });

  it("a stored error never keeps a Flagsmith key, whatever the action let through", () => {
    const leak = new FlagsmithApiError("GET", "/api/v1/environments/ENVKEY123abc456def789/featurestates/", 500, null);
    const r = resultOfChatAction({ ok: false, error: leak.message });
    assert.equal(r.ok, false);
    assert.ok(!JSON.stringify(r).includes("ENVKEY123abc456def789"));
    assert.match(r.error ?? "", /^Flagsmith GET \/api\/v1\/environments\/\{e\}\/featurestates\/ failed with HTTP 500/);
    const route = resultOfOutcome({ ok: false, error: "Key ser.abcdefghijklmnop and Abc123EnvKeyXyz789Qrs refused." }, () => "x");
    assert.deepEqual(route, { ok: false, error: "Key {key} and {key} refused." });
  });

  it("a route outcome becomes ok + summary, or the route's own error", () => {
    assert.deepEqual(resultOfOutcome({ ok: true, value: { headline: "B is live" } }, (v) => v.headline), { ok: true, summary: "B is live" });
    assert.deepEqual(resultOfOutcome({ ok: true, value: 1 }, () => undefined), { ok: true });
    assert.deepEqual(resultOfOutcome({ ok: false, error: "The test is no longer decided, so nothing was shipped." }, () => "x"), {
      ok: false,
      error: "The test is no longer decided, so nothing was shipped.",
    });
  });

  it("rejectedCalls reads only the last assistant message's declined action calls", () => {
    const declined = { type: "tool-create_product", state: "approval-responded", toolCallId: "c1", approval: { approved: false } };
    const approved = { type: "tool-publish_test", state: "approval-responded", toolCallId: "c2", approval: { approved: true } };
    const client = { type: "tool-open_page", state: "approval-responded", toolCallId: "c3", approval: { approved: false } };
    const msgs = [
      { role: "user", parts: [{ type: "text", text: "hi" }] },
      { role: "assistant", parts: [declined, approved, client, { type: "text", text: "x" }] },
    ];
    assert.deepEqual(rejectedCalls(msgs, ["create_product", "publish_test"]), [{ callId: "c1", tool: "create_product" }]);
    assert.deepEqual(rejectedCalls([...msgs, { role: "user", parts: [] }], ["create_product"]), [], "an older turn's answer is not read again");
    assert.deepEqual(rejectedCalls([], ["create_product"]), []);
  });

  it("labels, times and argument lines", () => {
    assert.equal(toolLabel("propose_ship"), "Ship proposal");
    assert.equal(toolLabel("create_product"), "Create product");
    assert.equal(toolLabel("something_new"), "Something new");
    assert.deepEqual([formatMs(840), formatMs(2_400), formatMs(185_000), formatMs(null), formatMs(-1)], ["840 ms", "2.4 s", "3 min 5 s", null, null]);
    assert.deepEqual(argLines({ name: "Mess Menu", states: ["Goa"], empty: "", none: null }), ["name: Mess Menu", 'states: ["Goa"]']);
  });

  it("actionMeta: an approved step without a result shows no call count and no times", () => {
    const fmt = (iso: string | null) => (iso ? iso.slice(11, 16) : null);
    const call = { method: "PUT", endpoint: "/api/v1/environments/{e}/featurestates/7/", status: 200, ms: 400, at: NOW.toISOString() };
    const base = {
      status: "approved" as const,
      createdAt: "2026-11-30T09:00:00.000Z",
      approvedAt: "2026-11-30T09:01:00.000Z",
      rejectedAt: null,
      result: null,
      flagsmithCalls: [],
      flagsmithMs: null,
      totalMs: null,
    };
    assert.deepEqual(actionMeta(base, fmt), ["09:00", "Approved 09:01"], "running, or its result was never saved: nothing unmeasured");
    assert.deepEqual(actionMeta({ ...base, totalMs: 900 }, fmt), ["09:00", "Approved 09:01"], "no time without a result either");
    const done = { ...base, result: { ok: true, summary: "B is live" }, flagsmithCalls: [call, call], flagsmithMs: 800, totalMs: 2_400 };
    assert.deepEqual(actionMeta(done, fmt), ["09:00", "Approved 09:01", "2 Flagsmith calls", "Approval to done 2.4 s", "Flagsmith 800 ms"]);
    assert.deepEqual(actionMeta({ ...done, flagsmithCallsDropped: 4, flagsmithMs: null }, fmt), ["09:00", "Approved 09:01", "6 Flagsmith calls", "Approval to done 2.4 s"], "no Flagsmith time when calls were not listed");
    assert.deepEqual(actionMeta({ ...done, flagsmithCalls: [], flagsmithMs: 0 }, fmt), ["09:00", "Approved 09:01", "0 Flagsmith calls", "Approval to done 2.4 s"]);
    assert.deepEqual(actionMeta({ ...done, followsId: "aa1" }, fmt).slice(0, 3), ["09:00", "Approved 09:01", "A later answer on the same card"]);
    assert.deepEqual(actionMeta({ ...base, status: "rejected", approvedAt: null, rejectedAt: "2026-11-30T09:02:00.000Z" }, fmt), ["09:00", "Rejected 09:02"]);
    assert.deepEqual(actionMeta({ ...base, status: "proposed", approvedAt: null }, fmt), ["09:00"]);
  });

  it("watcherRunRow: a run's counts, and a failed run without a deck count", () => {
    const startedAt = new Date("2026-11-30T10:00:00Z");
    const finishedAt = new Date("2026-11-30T10:00:02.500Z");
    assert.deepEqual(watcherRunRow({ startedAt, finishedAt, outcomes: [{ action: "raised" }, { action: "error" }, { action: "none" }], checked: 2, decided: 1 }), {
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      ms: 2_500,
      decks: 3,
      checked: 2,
      decided: 1,
      errors: 1,
      failed: false,
    });
    const failed = watcherRunRow({ startedAt, finishedAt, outcomes: null, checked: 0, decided: 0 });
    assert.equal("decks" in failed, false, "no deck count is invented for a run that never listed them");
    assert.deepEqual([failed.errors, failed.failed], [1, true]);
  });
});

/* Store ------------------------------------------------------------------------------------------------------------- */

describe("memory store", () => {
  it("reuses one open row per call only when asked, and moves status forward once", async () => {
    const s = createMemoryAgentActivityStore();
    const a = await s.propose({ userId: ME, tool: "create_product", callId: "c1", args: {}, reuse: true, at: NOW });
    assert.equal(await s.propose({ userId: ME, tool: "create_product", callId: "c1", args: {}, reuse: true, at: NOW }), a, "the approval function's second run");
    assert.notEqual(await s.propose({ userId: ME, tool: "propose_ship", callId: "c1", args: {}, at: NOW }), a);
    assert.notEqual(await s.propose({ userId: OTHER, tool: "create_product", callId: "c1", args: {}, reuse: true, at: NOW }), a);
    assert.equal(await s.reject(OTHER, { callId: "c1", tool: "create_product" }, NOW), true, "the other user's own row");
    assert.equal(await s.reject(ME, { callId: "c1", tool: "create_product" }, NOW), true);
    assert.equal(await s.reject(ME, { callId: "c1", tool: "create_product" }, NOW), false, "already answered");
    const mine = s.rows().find((r) => r.id === a)!;
    assert.equal(mine.status, "rejected");
    // A new call with the same id after an answer gets its own row.
    assert.notEqual(await s.propose({ userId: ME, tool: "create_product", callId: "c1", args: {}, reuse: true, at: NOW }), a);
  });

  it("lists only the user's rows, newest first", async () => {
    const s = createMemoryAgentActivityStore();
    await s.propose({ userId: ME, tool: "a", args: {}, at: new Date("2026-11-30T09:00:00Z") });
    await s.propose({ userId: OTHER, tool: "b", args: {}, at: new Date("2026-11-30T09:30:00Z") });
    await s.propose({ userId: ME, tool: "c", args: {}, at: new Date("2026-11-30T09:45:00Z") });
    assert.deepEqual((await s.list(ME, 10)).map((r) => r.tool), ["c", "a"]);
    assert.deepEqual((await s.list(ME, 1)).map((r) => r.tool), ["c"]);
  });

  it("markRefused changes only an existing open row of this user, tool and call; it never creates one", async () => {
    const s = createMemoryAgentActivityStore();
    assert.equal(await s.markRefused({ userId: ME, tool: "create_product", callId: "c1", error: "x", at: NOW }), false);
    assert.deepEqual(s.rows(), [], "the first request: nothing proposed yet, nothing written");
    await s.propose({ userId: ME, tool: "create_product", callId: "c1", args: {}, reuse: true, at: NOW });
    assert.equal(await s.markRefused({ userId: OTHER, tool: "create_product", callId: "c1", error: "x", at: NOW }), false);
    assert.equal(await s.markRefused({ userId: ME, tool: "update_product", callId: "c1", error: "x", at: NOW }), false);
    assert.equal(await s.markRefused({ userId: ME, tool: "create_product", callId: "c1", error: "Read-only.", at: NOW }), true);
    const [row] = s.rows();
    assert.deepEqual([row.status, row.approvedAt, row.result, row.flagsmithCalls, row.totalMs], ["approved", NOW.toISOString(), { ok: false, error: "Read-only." }, [], null]);
    assert.equal(await s.markRefused({ userId: ME, tool: "create_product", callId: "c1", error: "x", at: NOW }), false, "answered once");
  });

  it("claim and followUp check the user, deck, tool and the ship's winner", async () => {
    const s = createMemoryAgentActivityStore();
    const id = (await s.propose({ userId: ME, tool: "propose_ship", deckId: DECK_ID, args: { deck: DECK_ID, winnerKey: "B" }, at: NOW }))!;
    const click = { id, userId: ME, deckId: DECK_ID, tool: "propose_ship", winnerKey: "B", at: NOW };
    assert.equal(await s.followUp(click), null, "an open proposal is claimed, not followed up");
    for (const wrong of [{ userId: OTHER }, { deckId: "64d000000000000000000009" }, { tool: "propose_undo" }, { winnerKey: "C" }]) {
      assert.equal(await s.claim({ ...click, ...wrong }), null, JSON.stringify(wrong));
    }
    assert.equal(s.rows()[0].status, "proposed");
    assert.equal(await s.claim(click), id);
    assert.equal(await s.claim(click), null, "claimed once");
    // Approved with no successful result yet: a later click gets its own row.
    const next = await s.followUp(click);
    assert.ok(next && next !== id);
    assert.equal(await s.followUp({ ...click, winnerKey: "C" }), null);
    const rows = s.rows();
    assert.deepEqual([rows[1].status, rows[1].followsId, rows[1].proposedAt, rows[1].args, rows[1].deckId], ["approved", id, null, { deck: DECK_ID, winnerKey: "B" }, DECK_ID]);
    await s.finish(id, { result: { ok: true }, flagsmithCalls: [], flagsmithCallsDropped: 0, flagsmithMs: 0, totalMs: 1 });
    assert.equal(await s.followUp(click), null, "a proposal that shipped takes no more clicks");
  });

  it("the app store is off without MONGODB_URI", () => {
    assert.equal(getAgentActivityStore(), null);
  });
});

/* Chat actions ----------------------------------------------------------------------------------------------------------- */

describe("chat actions: proposal, approval with Flagsmith calls, rejection", () => {
  it("an approved action is marked approved, records only the calls inside record(), and saves time and result", async () => {
    const s = createMemoryAgentActivityStore();
    const proposed = await logProposal(s, { userId: ME, tool: "publish_test", callId: "call-1", args: { test: "Mess Menu headline", apiKey: "x" }, reuse: true }, clock());
    assert.ok(proposed);
    const { admin } = createFlagsmith({
      config: { apiUrl: "https://flagsmith.test", eventsUrl: "https://events.flagsmith.test", adminKey: "k", authScheme: "Api-Key", projectId: "7", environmentKey: "EnvKey123abcDEF456ghi" },
      http: async () => ({ status: 200, json: {} }),
    });
    const out = await runApprovedAction(
      s,
      { userId: ME, tool: "publish_test", callId: "call-1", args: { test: "Mess Menu headline" } },
      async (record) => {
        await admin.startExperiment("1"); // the guard's own call: outside record, not part of the action
        const done = await record(async () => {
          await admin.startExperiment("2");
          await admin.startExperiment("3");
          return { title: "Test published", text: "Mess Menu Headline test is live." };
        });
        return { ok: true as const, done };
      },
      { result: resultOfChatAction, now: clock(NOW, 250) },
    );
    assert.equal(out.ok, true);
    const [row] = s.rows();
    assert.equal(row.id, proposed, "the proposal's own row");
    assert.deepEqual([row.status, row.userId, row.tool, row.callId], ["approved", ME, "publish_test", "call-1"]);
    assert.deepEqual(row.args, { test: "Mess Menu headline" }, "the secret-looking key was dropped at proposal time");
    assert.equal(row.approvedAt, NOW.toISOString());
    assert.deepEqual(row.flagsmithCalls.map((c) => c.endpoint), ["/api/v1/environments/{e}/experiments/2/start/", "/api/v1/environments/{e}/experiments/3/start/"]);
    assert.equal(row.flagsmithMs, row.flagsmithCalls.reduce((sum, c) => sum + c.ms, 0));
    assert.equal(row.totalMs, 250, "approval to done, from the clock");
    assert.deepEqual(row.result, { ok: true, summary: "Test published. Mess Menu Headline test is live." });
  });

  it("calls made after the recorder's list was full are counted, and no Flagsmith time is saved for the step", async () => {
    const s = createMemoryAgentActivityStore();
    await runApprovedAction(
      s,
      { userId: ME, tool: "publish_test", callId: "c-many", args: {} },
      async (record) =>
        record(async () => {
          for (let i = 0; i < MAX_RECORDED_CALLS + 3; i++) await timeFlagsmithCall("GET", "/api/v1/flags/", async () => ({ status: 200 }));
          return { ok: true as const, done: { title: "Done", text: "" } };
        }),
      { result: resultOfChatAction },
    );
    const [row] = s.rows();
    assert.deepEqual([row.flagsmithCalls.length, row.flagsmithCallsDropped, row.flagsmithMs], [MAX_RECORDED_CALLS, 3, null]);
    assert.equal(agentTotals(s.rows()).flagsmithCalls, MAX_RECORDED_CALLS + 3);
  });

  it("returns exactly what the action returned, rethrows what it threw, and records a thrown step as a server error", async () => {
    const s = createMemoryAgentActivityStore();
    const boom = new Error("Flagsmith POST /api/v1/environments/EnvKey123/x failed");
    await assert.rejects(
      runApprovedAction(s, { userId: ME, tool: "archive_test", callId: "c9", args: {} }, async (record) => record(async () => Promise.reject(boom)), { result: () => ({ ok: true }) }),
      (e) => e === boom,
    );
    const [row] = s.rows();
    assert.deepEqual([row.status, row.result], ["approved", { ok: false, error: SERVER_ERROR_TEXT }]);
    assert.equal(row.proposedAt, null, "no proposal was logged for this call, so none is claimed");
    assert.ok(!JSON.stringify(row).includes("EnvKey123"), "the error text, which can carry keys, is not stored");
  });

  it("without a store or a user it only runs the action; a broken log changes nothing", async () => {
    const value = { ok: true as const, done: { title: "t", text: "x" } };
    assert.equal(await runApprovedAction(null, { userId: ME, tool: "t", args: {} }, async (record) => record(async () => value), { result: resultOfChatAction }), value);
    assert.equal(await runApprovedAction(untouchable(), { userId: undefined, tool: "t", args: {} }, async () => value, { result: resultOfChatAction }), value);
    const { value: out, logged } = await quiet(() => runApprovedAction(brokenStore(), { userId: ME, tool: "t", callId: "c", args: {} }, async (record) => record(async () => value), { result: resultOfChatAction }));
    assert.equal(out, value);
    assert.ok(logged.some((l) => l.includes("could not record an approval")));
    assert.equal((await quiet(() => logProposal(brokenStore(), { userId: ME, tool: "t", args: {} }))).value, null);
    assert.equal(await logProposal(null, { userId: ME, tool: "t", args: {} }), null);
  });

  it("a later request that answers the approval with false marks the row rejected", async () => {
    const s = createMemoryAgentActivityStore();
    await logProposal(s, { userId: ME, tool: "create_product", callId: "c1", args: { name: "X" }, reuse: true });
    await logProposal(s, { userId: ME, tool: "create_product", callId: "c2", args: { name: "Y" }, reuse: true });
    const messages = [
      { role: "user", parts: [{ type: "text", text: "Create X" }] },
      { role: "assistant", parts: [{ type: "tool-create_product", toolCallId: "c1", state: "approval-responded", approval: { id: "ap1", approved: false } }] },
    ];
    assert.equal(await logRejections(s, OTHER, messages, ["create_product"]), 0, "someone else's request cannot answer my row");
    assert.equal(await logRejections(s, ME, messages, ["create_product"]), 1);
    assert.equal(await logRejections(s, ME, messages, ["create_product"]), 0, "answered once");
    assert.deepEqual(s.rows().map((r) => [r.callId, r.status]), [["c1", "rejected"], ["c2", "proposed"]]);
    assert.ok(s.rows()[0].rejectedAt);
    assert.equal((await quiet(() => logRejections(brokenStore(), ME, messages, ["create_product"]))).value, 0);
  });

  it("an approval refused when checked again is saved as approved with the refusal, keys redacted", async () => {
    const s = createMemoryAgentActivityStore();
    assert.equal(await logRefusal(s, { userId: ME, tool: "publish_test", callId: "c1", reason: "x" }), false, "no open row: nothing written");
    await logProposal(s, { userId: ME, tool: "publish_test", callId: "c1", args: {}, reuse: true });
    const reason = new FlagsmithApiError("GET", "/api/v1/environments/ENVKEY123abc456def789/features/", 503, null).message;
    assert.equal(await logRefusal(s, { userId: ME, tool: "publish_test", callId: "c1", reason }, () => NOW), true);
    const [row] = s.rows();
    assert.deepEqual([row.status, row.approvedAt, row.result?.ok], ["approved", NOW.toISOString(), false]);
    assert.ok(!JSON.stringify(row).includes("ENVKEY123abc456def789"));
    assert.equal(await logRefusal(s, { userId: ME, tool: "publish_test", callId: null, reason: "x" }), false);
    assert.equal(await logRefusal(null, { userId: ME, tool: "publish_test", callId: "c1", reason: "x" }), false);
    assert.equal((await quiet(() => logRefusal(brokenStore(), { userId: ME, tool: "publish_test", callId: "c1", reason: "x" }))).value, false);
  });
});

/* Ship and undo cards ----------------------------------------------------------------------------------------------------- */

const DECK: WatchedDeck = {
  deckId: DECK_ID,
  ownerId: ME,
  ownerEmail: "arjun@example.com",
  ownerName: "Arjun Sen",
  productName: "Voice Khata",
  title: "Headline test",
  noun: "headline",
  flagName: "deck_voice-khata-headline",
  experimentId: "exp1",
  controlKey: "A",
  cards: [
    { key: "A", cardId: "card-A", text: "Speak your sales. The ledger writes itself." },
    { key: "B", cardId: "card-B", text: "Stop chasing payments. Get paid on time." },
    { key: "C", cardId: "card-C", text: "Your whole ledger for Rs 10 a day." },
  ],
  waitlist: 26,
};

function results(chances: Record<string, number>, identities = 85): FlagsmithExperimentResults {
  return {
    ...sampleFlagsmithResults(),
    srmWarning: false,
    cards: ["A", "B", "C"].map((k) => ({ cardId: `card-${k}`, variantKey: k, identities, chanceToBeatControl: chances[k] })),
  };
}
const DECIDED: ResultsSnapshot = { results: results({ A: 0.03, B: 0.96, C: 0.01 }), swipers: 256 };

/**
 * Ship deps over fakes. Each Flagsmith port method makes one call through timeFlagsmithCall, the way the admin's own
 * call does, so a recorder around the ship sees them; `order` lists them as Flagsmith received them.
 */
function shipHarness() {
  const order: string[] = [];
  const env = "/api/v1/environments/EnvKey123abcDEF456ghi";
  const hit = <T>(method: string, p: string, value: T) => timeFlagsmithCall(method, `${env}${p}`, async () => (order.push(`${method} ${p}`), { status: 200, value })).then((r) => r.value);
  const flagsmith: FlagsmithPort = {
    snapshotFlag: () => hit("GET", "/featurestates/?feature=5", { featureStateId: 7 }),
    completeExperiment: () => hit("POST", "/experiments/exp1/complete/", { alreadyCompleted: false, response: { status: "completed" } }),
    optionIdsForFlag: () => hit("GET", "/features/5/", { B: 101, C: 102 }),
    setFlagWeights: () => hit("PUT", "/featurestates/7/", undefined),
    undoShip: () => hit("PUT", "/featurestates/7/", undefined),
  };
  const statuses: string[] = [];
  const decks: DeckSource = {
    listWatchable: async () => [DECK],
    getForOwner: async (o, id) => (o === ME && id === DECK_ID ? DECK : null),
    setStatus: async (_o, _d, s) => void statuses.push(s),
  };
  const res: ResultsSource = { get: async () => DECIDED };
  const deps: ShipDeps = { decks, results: res, store: createMemoryAssistantStore(), flagsmith, now: () => NOW };
  return { deps, order, statuses };
}

const shipCall = (deps: ShipDeps) => () => shipDeck(deps, { ownerId: ME, deckId: DECK_ID, approve: true, winnerKey: "B" });

describe("ship and undo routes with a proposal card's agentActionId", () => {
  it("a valid id: marked approved before the ship, which runs unchanged inside the recorder; calls, time and result saved", async () => {
    const s = createMemoryAgentActivityStore();
    const id = (await logProposal(s, { userId: ME, tool: "propose_ship", callId: "t1", deckId: DECK_ID, args: { deck: DECK_ID, winnerKey: "B" } }))!;
    const h = shipHarness();
    let statusAtShip = "";
    const out = await withCardApproval(
      s,
      { agentActionId: id, userId: ME, deckId: DECK_ID, tool: "propose_ship", winnerKey: "B" },
      async () => {
        statusAtShip = s.rows()[0].status;
        return shipCall(h.deps)();
      },
      (v) => v.headline,
      clock(NOW, 1_000),
    );
    assert.equal(statusAtShip, "approved", "approved before shipDeck ran");
    assert.equal(out.ok, true);
    const row = s.rows()[0];
    assert.deepEqual([row.status, row.approvedAt, row.totalMs], ["approved", NOW.toISOString(), 1_000]);
    assert.deepEqual(
      row.flagsmithCalls.map((c) => `${c.method} ${c.endpoint}`),
      h.order.map((o) => `${o.split(" ")[0]} /api/v1/environments/{e}${o.split(" ")[1]}`),
      "every Flagsmith call of the ship, in order, keys redacted",
    );
    assert.ok(row.flagsmithCalls.length >= 3);
    assert.deepEqual(row.result, { ok: true, summary: out.ok ? out.value.headline : "" });
    // The ship itself is the same as without an id: same Flagsmith calls, same outcome.
    const plain = shipHarness();
    const direct = await shipCall(plain.deps)();
    assert.deepEqual(plain.order, h.order);
    assert.deepEqual(direct, out);
  });

  it("no id (or a malformed one): the route's call runs exactly as before and the log is not touched", async () => {
    for (const agentActionId of [undefined, null, 42, "", "bad id!", "x".repeat(65)]) {
      const h = shipHarness();
      const out = await withCardApproval(untouchable(), { agentActionId, userId: ME, deckId: DECK_ID, tool: "propose_ship" }, shipCall(h.deps), (v) => v.headline);
      const plain = shipHarness();
      assert.deepEqual(out, await shipCall(plain.deps)());
      assert.deepEqual(h.order, plain.order);
    }
    // A ship click that names no usable winner cannot match a proposal: the log is not touched either.
    for (const winnerKey of [undefined, null, 42, "", "B C", "x".repeat(21)]) {
      const h = shipHarness();
      const out = await withCardApproval(untouchable(), { agentActionId: "aa1", userId: ME, deckId: DECK_ID, tool: "propose_ship", winnerKey }, shipCall(h.deps), (v) => v.headline);
      assert.equal(out.ok, true, String(winnerKey));
    }
    assert.equal(agentActionIdFrom("64b000000000000000000001"), "64b000000000000000000001");
    assert.equal(agentActionIdFrom("../x"), null);
  });

  it("someone else's id, another deck's, another tool's, another winner's or a shipped one is ignored: the call runs, no row changes", async () => {
    const s = createMemoryAgentActivityStore();
    const args = { winnerKey: "B" };
    const theirs = (await logProposal(s, { userId: OTHER, tool: "propose_ship", deckId: DECK_ID, args }))!;
    const otherDeck = (await logProposal(s, { userId: ME, tool: "propose_ship", deckId: "64d000000000000000000009", args }))!;
    const undoRow = (await logProposal(s, { userId: ME, tool: "propose_undo", deckId: DECK_ID, args: {} }))!;
    const winnerC = (await logProposal(s, { userId: ME, tool: "propose_ship", deckId: DECK_ID, args: { winnerKey: "C" } }))!;
    const shipped = (await logProposal(s, { userId: ME, tool: "propose_ship", deckId: DECK_ID, args }))!;
    await withCardApproval(s, { agentActionId: shipped, userId: ME, deckId: DECK_ID, tool: "propose_ship", winnerKey: "B" }, async () => ({ ok: true as const, value: "shipped" }), () => "B is live");
    const before = s.rows();
    for (const id of [theirs, otherDeck, undoRow, winnerC, shipped, "aa999"]) {
      let ran = 0;
      const out = await withCardApproval(s, { agentActionId: id, userId: ME, deckId: DECK_ID, tool: "propose_ship", winnerKey: "B" }, async () => (ran++, { ok: true as const, value: "shipped" }), () => "x");
      assert.deepEqual([ran, out], [1, { ok: true, value: "shipped" }], id);
    }
    assert.deepEqual(s.rows(), before, "no row was approved, added or given a result");
  });

  it("a B proposal's id with a click for C is not recorded as that proposal's approval", async () => {
    const s = createMemoryAgentActivityStore();
    const id = (await logProposal(s, { userId: ME, tool: "propose_ship", deckId: DECK_ID, args: { deck: DECK_ID, winnerKey: "B" } }))!;
    const h = shipHarness();
    const out = await withCardApproval(s, { agentActionId: id, userId: ME, deckId: DECK_ID, tool: "propose_ship", winnerKey: "C" }, () => shipDeck(h.deps, { ownerId: ME, deckId: DECK_ID, approve: true, winnerKey: "C" }), (v) => v.headline);
    const plain = await shipDeck(shipHarness().deps, { ownerId: ME, deckId: DECK_ID, approve: true, winnerKey: "C" });
    assert.deepEqual(out, plain, "the route's own answer, unchanged");
    assert.deepEqual(s.rows().map((r) => [r.status, r.result]), [["proposed", null]]);
  });

  it("an id is used once: a second click with it runs the route without logging again", async () => {
    const s = createMemoryAgentActivityStore();
    const id = (await logProposal(s, { userId: ME, tool: "propose_undo", deckId: DECK_ID, args: {} }))!;
    const call = async () => ({ ok: true as const, value: { undone: true as const } });
    await withCardApproval(s, { agentActionId: id, userId: ME, deckId: DECK_ID, tool: "propose_undo" }, call, () => "Switched back to the control card.", clock());
    const first = s.rows()[0];
    await withCardApproval(s, { agentActionId: id, userId: ME, deckId: DECK_ID, tool: "propose_undo" }, call, () => "again", clock(new Date(NOW.getTime() + 60_000)));
    assert.deepEqual(s.rows()[0], first);
    assert.deepEqual(first.result, { ok: true, summary: "Switched back to the control card." });
  });

  it("a refused ship is saved with the route's own error; a thrown one is rethrown as is and saved as a server error", async () => {
    const s = createMemoryAgentActivityStore();
    const a = (await logProposal(s, { userId: ME, tool: "propose_ship", deckId: DECK_ID, args: { winnerKey: "B" } }))!;
    const h = shipHarness();
    h.deps.results = { get: async () => ({ results: results({ A: 0.4, B: 0.5, C: 0.1 }), swipers: 256 }) };
    const refused = await withCardApproval(s, { agentActionId: a, userId: ME, deckId: DECK_ID, tool: "propose_ship", winnerKey: "B" }, shipCall(h.deps), (v) => v.headline);
    assert.equal(refused.ok, false);
    assert.deepEqual(s.rows()[0].result, { ok: false, error: !refused.ok ? refused.error : "" });
    const b = (await logProposal(s, { userId: ME, tool: "propose_undo", deckId: DECK_ID, args: {} }))!;
    const boom = new Error("Flagsmith down");
    await assert.rejects(
      withCardApproval(s, { agentActionId: b, userId: ME, deckId: DECK_ID, tool: "propose_undo" }, async () => Promise.reject(boom), () => "x"),
      (e) => e === boom,
    );
    assert.deepEqual(s.rows().find((r) => r.id === b)!.result, { ok: false, error: SERVER_ERROR_TEXT });
  });

  it("a retry after a failed try gets its own row with its own calls; the failed try stays as it was", async () => {
    const s = createMemoryAgentActivityStore();
    const id = (await logProposal(s, { userId: ME, tool: "propose_ship", deckId: DECK_ID, args: { deck: DECK_ID, winnerKey: "B" } }))!;
    const h = shipHarness();
    const undecided = h.deps.results;
    h.deps.results = { get: async () => ({ results: results({ A: 0.4, B: 0.5, C: 0.1 }), swipers: 256 }) };
    const input = { agentActionId: id, userId: ME, deckId: DECK_ID, tool: "propose_ship" as const, winnerKey: "B" };
    assert.equal((await withCardApproval(s, input, shipCall(h.deps), (v) => v.headline)).ok, false);
    const failed = s.rows()[0];
    h.deps.results = undecided;
    const out = await withCardApproval(s, input, shipCall(h.deps), (v) => v.headline, clock(NOW, 500));
    assert.equal(out.ok, true);
    const [first, retry] = s.rows();
    assert.deepEqual(first, failed, "the failed try is kept as it was");
    assert.deepEqual([retry.status, retry.followsId, retry.approvedAt, retry.totalMs, retry.result?.ok], ["approved", id, NOW.toISOString(), 500, true]);
    assert.ok(retry.flagsmithCalls.length >= 3, "the successful ship's calls are on the retry's row");
    assert.deepEqual(agentTotals(s.rows()), { proposed: 1, approved: 2, rejected: 0, open: 0, flagsmithCalls: first.flagsmithCalls.length + retry.flagsmithCalls.length, medianTotalMs: median([first.totalMs, 500]), timed: 2 });
  });

  it("a broken log never stops the ship or undo", async () => {
    const h = shipHarness();
    const { value, logged } = await quiet(() => withCardApproval(brokenStore(), { agentActionId: "aa1", userId: ME, deckId: DECK_ID, tool: "propose_ship", winnerKey: "B" }, shipCall(h.deps), (v) => v.headline));
    assert.equal(value.ok, true);
    assert.ok(logged.some((l) => l.includes("could not record an approval")), "the broken log was reached");
    const undone = await quiet(() =>
      withCardApproval(brokenStore(), { agentActionId: "aa1", userId: ME, deckId: DECK_ID, tool: "propose_undo" }, () => undoDeck(h.deps, { ownerId: ME, deckId: DECK_ID }), () => "x"),
    );
    assert.deepEqual(undone.value, { ok: true, value: { undone: true } });
  });
});

describe("Not now on a card: POST /api/agent-actions/[id]/reject", () => {
  it("rejects only the caller's own open ship or undo proposal", async () => {
    const s = createMemoryAgentActivityStore();
    const mine = (await logProposal(s, { userId: ME, tool: "propose_ship", deckId: DECK_ID, args: { winnerKey: "B" } }))!;
    const theirs = (await logProposal(s, { userId: OTHER, tool: "propose_undo", deckId: DECK_ID, args: {} }))!;
    const chat = (await logProposal(s, { userId: ME, tool: "create_product", callId: "c1", args: {}, reuse: true }))!;
    assert.deepEqual(await rejectCardProposal(s, ME, theirs, () => NOW), { ok: false, status: 404, error: "No open proposal with that id." });
    assert.deepEqual(await rejectCardProposal(s, ME, chat, () => NOW), { ok: false, status: 404, error: "No open proposal with that id." }, "a chat action is answered in the chat");
    assert.deepEqual(await rejectCardProposal(s, ME, { $ne: null }, () => NOW), { ok: false, status: 400, error: "Unknown proposal." });
    assert.deepEqual(await rejectCardProposal(s, ME, mine, () => NOW), { ok: true, value: { rejected: true } });
    assert.equal((await rejectCardProposal(s, ME, mine, () => NOW)).ok, false, "answered once");
    assert.deepEqual(s.rows().map((r) => r.status), ["rejected", "proposed", "proposed"]);
  });

  it("Not now, then Show the card again, then Approve: the turn-down stays, and the ship gets its own approved row", async () => {
    const s = createMemoryAgentActivityStore();
    const id = (await logProposal(s, { userId: ME, tool: "propose_ship", deckId: DECK_ID, args: { deck: DECK_ID, winnerKey: "B" } }))!;
    assert.equal((await rejectCardProposal(s, ME, id, () => NOW)).ok, true);
    const h = shipHarness();
    const later = new Date(NOW.getTime() + 60_000);
    const out = await withCardApproval(s, { agentActionId: id, userId: ME, deckId: DECK_ID, tool: "propose_ship", winnerKey: "B" }, shipCall(h.deps), (v) => v.headline, clock(later, 900));
    assert.equal(out.ok, true);
    assert.deepEqual(out, await shipCall(shipHarness().deps)(), "the ship itself is unchanged");
    const [first, second] = s.rows();
    assert.deepEqual([first.status, first.rejectedAt, first.result], ["rejected", NOW.toISOString(), null], "the Not now is kept");
    assert.deepEqual([second.status, second.followsId, second.approvedAt, second.totalMs], ["approved", id, later.toISOString(), 900]);
    assert.deepEqual(second.flagsmithCalls.map((c) => c.method), h.order.map((o) => o.split(" ")[0]), "the ship's calls are recorded");
    assert.deepEqual(second.result, { ok: true, summary: out.ok ? out.value.headline : "" });
    const totals = agentTotals(s.rows());
    assert.deepEqual([totals.proposed, totals.approved, totals.rejected], [1, 1, 1]);
    // The same for an undo card.
    const u = (await logProposal(s, { userId: ME, tool: "propose_undo", deckId: DECK_ID, args: { deck: DECK_ID } }))!;
    await rejectCardProposal(s, ME, u, () => NOW);
    await withCardApproval(s, { agentActionId: u, userId: ME, deckId: DECK_ID, tool: "propose_undo" }, async () => ({ ok: true as const, value: { undone: true } }), () => "Switched back to the control card.");
    assert.deepEqual(s.rows().slice(2).map((r) => [r.tool, r.status, r.followsId]), [["propose_undo", "rejected", null], ["propose_undo", "approved", u]]);
  });
});

/* The Agent activity view ------------------------------------------------------------------------------------------------- */

describe("loadAgentActivity (GET /api/agent-actions)", () => {
  it("returns only the caller's rows with totals and the watcher's last 24 hours", async () => {
    const recent = new Date(NOW.getTime() - 60 * 60_000).toISOString();
    const old = new Date(NOW.getTime() - DAY_MS - 1).toISOString();
    const s = createMemoryAgentActivityStore({
      events: [
        { deckId: DECK_ID, type: "checked", at: recent },
        { deckId: DECK_ID, type: "checked", at: recent },
        { deckId: DECK_ID, type: "decided", at: recent },
        { deckId: DECK_ID, type: "checked", at: old },
        { deckId: "64d000000000000000000002", type: "checked", at: recent },
        { deckId: "64d00000000000000000000f", type: "checked", at: recent },
      ],
    });
    const a = (await logProposal(s, { userId: ME, tool: "propose_ship", deckId: DECK_ID, args: { winnerKey: "B" } }, () => new Date(NOW.getTime() - 3_000)))!;
    await withCardApproval(s, { agentActionId: a, userId: ME, deckId: DECK_ID, tool: "propose_ship", winnerKey: "B" }, async () => ({ ok: true as const, value: "B is live" }), (v) => v, clock(NOW, 700));
    await logProposal(s, { userId: ME, tool: "create_product", callId: "c1", args: { name: "X" }, reuse: true }, () => new Date(NOW.getTime() - 2_000));
    await s.reject(ME, { callId: "c1", tool: "create_product" }, NOW);
    await logProposal(s, { userId: OTHER, tool: "propose_undo", deckId: DECK_ID, args: {} }, () => new Date(NOW.getTime() - 1_000));
    await s.addWatcherRun(watcherRunRow({ startedAt: new Date(NOW.getTime() - 5 * 60_000), finishedAt: new Date(NOW.getTime() - 5 * 60_000 + 900), outcomes: [], checked: 0, decided: 0 }));
    await s.addWatcherRun(watcherRunRow({ startedAt: new Date(NOW.getTime() - DAY_MS - 60_000), finishedAt: new Date(NOW.getTime() - DAY_MS), outcomes: [], checked: 0, decided: 0 }));

    const view = await loadAgentActivity(
      {
        store: s,
        now: () => NOW,
        tests: async (userId) => (userId === ME ? [{ id: DECK_ID, label: "Voice Khata Headline test" }, { id: "64d000000000000000000002", label: "Voice Khata Price test" }] : []),
      },
      ME,
    );
    assert.ok(view.actions.every((r) => r.userId === ME), "only the caller's rows");
    assert.deepEqual(view.actions.map((r) => [r.tool, r.status, r.testLabel]), [
      ["create_product", "rejected", null],
      ["propose_ship", "approved", "Voice Khata Headline test"],
    ]);
    assert.deepEqual(view.totals, { proposed: 2, approved: 1, rejected: 1, open: 0, flagsmithCalls: 0, medianTotalMs: 700, timed: 1 });
    assert.deepEqual(view.watcher, { runs24h: 1, logStartedAt: new Date(NOW.getTime() - DAY_MS - 60_000).toISOString(), checks24h: 3, testsChecked24h: 2 }, "the founder's own tests, in the last 24 hours");
    assert.deepEqual([view.limit, view.readAt], [ACTIVITY_LIMIT, NOW.toISOString()]);
  });

  it("drops any row of another user a store hands back, and caps the list", async () => {
    const mem = createMemoryAgentActivityStore();
    const row = (userId: string, i: number): AgentActionRow => ({
      id: `r${i}`,
      userId,
      deckId: null,
      tool: "create_product",
      callId: null,
      args: {},
      status: "proposed",
      proposedAt: null,
      approvedAt: null,
      rejectedAt: null,
      result: null,
      flagsmithCalls: [],
      flagsmithCallsDropped: 0,
      flagsmithMs: null,
      totalMs: null,
      followsId: null,
      createdAt: NOW.toISOString(),
    });
    const leaky: AgentActivityStore = { ...mem, list: async () => [row(OTHER, 0), ...Array.from({ length: ACTIVITY_LIMIT + 5 }, (_, i) => row(ME, i + 1))] };
    const view = await loadAgentActivity({ store: leaky, tests: async () => [], now: () => NOW }, ME);
    assert.equal(view.actions.length, ACTIVITY_LIMIT);
    assert.ok(view.actions.every((r) => r.userId === ME));
    assert.equal(view.totals.proposed, ACTIVITY_LIMIT);
    assert.deepEqual(view.watcher, { runs24h: 0, logStartedAt: null, checks24h: 0, testsChecked24h: 0 });
  });
});

describe("watcher runs sentence", () => {
  const now = "2026-11-30T10:00:00.000Z";
  const at = (iso: string | null) => (iso ? `at ${iso.slice(11, 16)}` : null);
  it("says when nothing is logged yet", () => {
    assert.equal(watcherRunsLine(0, null, now, at), "No watcher run is logged yet.");
  });
  it("does not claim a full day when the run log started inside the last 24 hours", () => {
    const line = watcherRunsLine(2, "2026-11-30T02:25:01.000Z", now, at);
    assert.equal(line, "2 runs logged since the run log started (at 02:25).");
    assert.ok(!/24 hours/.test(line));
  });
  it("counts the last 24 hours once the log is older than that", () => {
    assert.equal(watcherRunsLine(288, "2026-11-28T09:00:00.000Z", now, at), "It ran 288 times in the last 24 hours.");
    assert.equal(watcherRunsLine(1, "2026-11-28T09:00:00.000Z", now, at), "It ran 1 time in the last 24 hours.");
  });
  it("the memory store reports the oldest logged run", async () => {
    const mem = createMemoryAgentActivityStore();
    assert.equal(await mem.firstWatcherRunAt(), null);
    const run = (startedAt: string) => ({ startedAt, finishedAt: startedAt, ms: 0, decks: 0, checked: 0, decided: 0, errors: 0, failed: false });
    await mem.addWatcherRun(run("2026-11-30T09:00:00.000Z"));
    await mem.addWatcherRun(run("2026-11-30T08:00:00.000Z"));
    assert.equal(await mem.firstWatcherRunAt(), "2026-11-30T08:00:00.000Z");
  });
  it("the screen uses the sentence, not a fixed 24-hour claim", () => {
    const screen = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "ui", "agent-activity-screen.tsx"), "utf8");
    assert.match(screen, /watcherRunsLine\(watcher\.runs24h, watcher\.logStartedAt/);
    assert.ok(!/It ran \{plural/.test(screen));
  });
});

/* Watcher runs ---------------------------------------------------------------------------------------------------------------- */

function watcherDeps(): WatcherDeps {
  const decks: DeckSource = {
    listWatchable: async () => [DECK, { ...DECK, deckId: "64d000000000000000000002" }],
    getForOwner: async () => DECK,
    setStatus: async () => undefined,
  };
  const res: ResultsSource = { get: async () => DECIDED };
  return { decks, results: res, store: createMemoryAssistantStore(), mailer: { send: async () => true }, baseUrl: "https://app.test", now: () => NOW };
}

describe("watcher runs (GET/POST /api/cron/assistant)", () => {
  it("writes one row per run with the decks, the checks and the alerts it actually wrote", async () => {
    const rows: WatcherRunRow[] = [];
    const deps = watcherDeps();
    const outcomes = await runAndLogWatcher(deps, runWatcher, { save: async (row) => void rows.push(row), now: clock(NOW, 1_200) });
    assert.deepEqual(outcomes.map((o) => o.action), ["raised", "raised"]);
    assert.deepEqual(rows.slice(0, 1), [{ startedAt: NOW.toISOString(), finishedAt: new Date(NOW.getTime() + 1_200).toISOString(), ms: 1_200, decks: 2, checked: 2, decided: 2, errors: 0, failed: false }]);
    // The watcher's own events reached the real store through the counting wrapper.
    assert.equal((await deps.store.lastCheck(DECK_ID))?.type, "checked");
    // A second run: alerts exist now, so the decks are checked again but nothing new is raised.
    await runAndLogWatcher(deps, runWatcher, { save: async (row) => void rows.push(row), now: clock(NOW, 0) });
    assert.deepEqual([rows[1].checked, rows[1].decided], [2, 0]);
  });

  it("a failing deck counts as an error, and the run still logs", async () => {
    const rows: { errors: number; decks?: number }[] = [];
    const deps = watcherDeps();
    let n = 0;
    deps.results = { get: async () => (n++ === 0 ? Promise.reject(new Error("Flagsmith 503")) : DECIDED) };
    const { value: outcomes } = await quiet(() => runAndLogWatcher(deps, runWatcher, { save: async (row) => void rows.push(row) }));
    assert.deepEqual(outcomes.map((o) => o.action), ["error", "raised"]);
    assert.deepEqual([rows[0].decks, rows[0].errors], [2, 1]);
  });

  it("a log write that fails never fails the cron run", async () => {
    const deps = watcherDeps();
    const { value: outcomes, logged } = await quiet(() =>
      runAndLogWatcher(deps, runWatcher, {
        save: async () => {
          throw new Error("mongo down");
        },
      }),
    );
    assert.equal(outcomes.length, 2);
    assert.ok(logged.some((l) => l.includes("could not record a watcher run")));
  });

  it("a run that throws is logged as failed and rethrown as is, even when the log write fails too", async () => {
    const rows: { failed: boolean; errors: number }[] = [];
    const boom = new Error("listWatchable failed");
    const deps = watcherDeps();
    deps.decks = { ...deps.decks, listWatchable: async () => Promise.reject(boom) };
    await assert.rejects(runAndLogWatcher(deps, runWatcher, { save: async (row) => void rows.push(row) }), (e) => e === boom);
    assert.deepEqual([rows[0].failed, rows[0].errors, "decks" in rows[0]], [true, 1, false]);
    await quiet(() =>
      assert.rejects(
        runAndLogWatcher(deps, runWatcher, {
          save: async () => {
            throw new Error("down");
          },
        }),
        (e) => e === boom,
      ),
    );
  });

  it("countingStore passes every call through and counts only events that were written", async () => {
    const base = createMemoryAssistantStore();
    const counts = { checked: 0, decided: 0 };
    const store = countingStore(base, counts);
    const event = { deckId: "d", chances: [], swipers: 0, checksPassed: true, at: NOW.toISOString() };
    await store.addEvent({ ...event, type: "checked" });
    await store.addEvent({ ...event, type: "decided" });
    await store.addEvent({ ...event, type: "approved" });
    assert.deepEqual(counts, { checked: 1, decided: 1 });
    assert.equal((await base.lastCheck("d"))?.type, "checked");
    const failing = countingStore({ ...base, addEvent: async () => Promise.reject(new Error("no")) }, counts);
    await assert.rejects(failing.addEvent({ ...event, type: "checked" }));
    assert.deepEqual(counts, { checked: 1, decided: 1 }, "a failed write is not counted");
  });
});

/* Static checks --------------------------------------------------------------------------------------------------------------- */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

describe("wiring", () => {
  it("nothing in agent-activity names a function that ships, completes, undoes or writes a flag", () => {
    const forbidden = ["shipDeck", "undoDeck", "completeExperiment", "setFlagWeights", "writeState", "shipWinner", "undoShip", "setFeatureEnabled"];
    const dir = path.join(ROOT, "src/features/agent-activity");
    const files: string[] = [];
    const walk = (d: string) => {
      for (const name of readdirSync(d)) {
        const full = path.join(d, name);
        if (statSync(full).isDirectory()) {
          if (name !== "tests") walk(full);
        } else if (/\.(ts|tsx)$/.test(name)) files.push(full);
      }
    };
    walk(dir);
    assert.ok(files.length >= 6);
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      for (const f of forbidden) assert.ok(!new RegExp(`\\b${f}\\b`).test(src), `${path.relative(ROOT, file)} names ${f}`);
    }
  });

  it("the ship route keeps its approval check and passes the id only with approve: true", () => {
    const src = read("src/app/api/decks/[id]/ship/route.ts");
    assert.match(src, /shipDeck\(await shipDeps\(\), \{\s*ownerId: who\.ownerId,\s*deckId,\s*approve: body\?\.approve,\s*winnerKey: body\?\.winnerKey,\s*\}\)/);
    assert.match(src, /const agentActionId = body\?\.approve === true \? body\.agentActionId : undefined;/);
    assert.match(src, /const audit = \{ agentActionId, userId: who\.ownerId, deckId, tool: "propose_ship" as const, winnerKey: body\?\.winnerKey \};/);
    assert.match(src, /withCardApproval\(getAgentActivityStore\(\), audit, ship,/);
    const ship = read("src/features/assistant/ship.ts");
    assert.match(ship, /if \(input\.approve !== true\) return fail\(400,/, "shipDeck still refuses without approve: true");
  });

  it("the undo route and the cron go through the audit helpers; the reject route only rejects", () => {
    const undo = read("src/app/api/decks/[id]/ship/undo/route.ts");
    assert.match(undo, /undoDeck\(await shipDeps\(\), \{ ownerId: who\.ownerId, deckId \}\)/);
    assert.match(undo, /withCardApproval\(getAgentActivityStore\(\), \{ agentActionId: body\?\.agentActionId, userId: who\.ownerId, deckId, tool: "propose_undo" \}, undo,/);
    const cron = read("src/app/api/cron/assistant/route.ts");
    assert.match(cron, /runAndLogWatcher\(watcherDeps\(\), runWatcher,/);
    const reject = read("src/app/api/agent-actions/[id]/reject/route.ts");
    assert.match(reject, /resolveOwnerId\(request\)/);
    assert.match(reject, /rejectCardProposal\(store, who\.ownerId,/);
    assert.doesNotMatch(reject, /shipDeck|undoDeck|shipDeps|flagsmith\//i);
    const list = read("src/app/api/agent-actions/route.ts");
    assert.match(list, /resolveOwnerId\(request\)/);
    assert.match(list, /loadAgentActivity\(await activityDeps\(store\), who\.ownerId\)/);
  });

  it("the new collections are in the index list", async () => {
    const models = read("src/models/index.ts");
    assert.match(models, /"AgentAction",\s*"WatcherRun",\s*\] as const;/);
    assert.match(models, /agentActionSchema\.index\(\{ userId: 1, createdAt: -1 \}\)/);
    assert.match(models, /collection: "agentActions"/);
    assert.match(models, /collection: "watcherRuns"/);
    assert.match(models, /assistantEventSchema\.index\(\{ deckId: 1, type: 1, createdAt: -1 \}\)/, "the 24-hour check count and lastCheck read by deck, type and time");
  });

  it("deleting an account deletes its audit rows", () => {
    const src = read("src/app/api/profile/route.ts");
    assert.match(src, /AgentAction\.deleteMany\(\{ userId \}\)/);
    assert.match(src, /import \{[^}]*\bAgentAction\b[^}]*\} from "@\/models";/);
    const del = src.slice(src.indexOf("export async function DELETE"));
    assert.ok(del.indexOf("AgentAction.deleteMany({ userId })") < del.indexOf("User.deleteOne({ _id: userId })"), "before the User row, whose id is the key");
    assert.match(src, /AgentAction \{ userId: user\._id \}/, "listed under DELETED in the route's doc comment");
  });
});
