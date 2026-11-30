// The agent's Flagsmith switches (agent_write_actions, agent_ship_proposals): fail closed, cached, enforced at registration,
// in each tool's execute, in the approval and in the system prompt. Fakes and the in-memory store only: no MongoDB, no
// Flagsmith, no model key.
// Run: npm test -- ask
import assert from "node:assert/strict";
import { describe, it } from "node:test";

delete process.env.MONGODB_URI;
delete process.env.GROQ_API_KEY;
delete process.env.LLM_API_KEY;
delete process.env.NEXT_PUBLIC_FLAGSMITH_ENV_KEY;

const { createMemoryStore } = await import("@/features/decks/server/store-memory");
const { setStoreForTests } = await import("@/features/decks/server/store");
const svc = await import("@/features/decks/server/service");
const { FlagsmithNotConfigured } = await import("@/features/flagsmith/errors");
const flagsMod = await import("../server/agent-flags");
const reg = await import("../server/registry");
const chat = await import("../server/chat");
const accountCtx = await import("../server/account-ctx");
const { notDoneLine, CANCELLED_LINE, NOT_DONE_LINE } = await import("../ui/action-outcome");

import type { AgentFlags } from "../server/agent-flags";
import type { Actor } from "../server/account";
import type { AskToolCtx } from "../types";

const { createAgentFlagsReader, getAgentFlags, WRITE_ACTIONS_OFF, SHIP_PROPOSALS_OFF, AGENT_FLAGS_TTL_MS, AGENT_FLAGS_FAIL_TTL_MS } = flagsMod;

setStoreForTests(createMemoryStore());

const ON: AgentFlags = { writeActions: true, shipProposals: true, reason: "flagsmith" };
const READ_ONLY: AgentFlags = { writeActions: false, shipProposals: true, reason: "flagsmith" };
const NO_PROPOSALS: AgentFlags = { writeActions: true, shipProposals: false, reason: "flagsmith" };

const actor = (ownerId: string): Actor => ({ ownerId, pathname: "/", timeZone: "UTC", baseUrl: "https://example.test", userText: "" });
const emptyCtx = (): AskToolCtx => ({ currentDeckId: "", productName: "", decks: {}, comments: async () => [], experiment: async () => null });
const quietWarn = () => {
  const warn = console.warn;
  console.warn = () => {};
  return () => void (console.warn = warn);
};

type Tool = { needsApproval?: unknown; execute?: (input: unknown, opts: unknown) => Promise<unknown> };
const toolsFor = (run: ReturnType<typeof reg.newRun>) => reg.buildChatTools(run) as Record<string, Tool>;
const callOpts = { toolCallId: "t1", messages: [] };

/** A switch the test can flip while a run is in flight. */
function switchboard(start: AgentFlags) {
  let current = start;
  return { read: async () => current, set: (next: AgentFlags) => void (current = next) };
}

/* Reading the flags ---------------------------------------------------------------------- */

describe("getAgentFlags: Flagsmith's platform flags, fail closed", () => {
  it("maps both flags from a good read and caches it for about a minute", async () => {
    let reads = 0;
    let t = 1_000;
    const get = createAgentFlagsReader({ now: () => t, read: async () => (reads++, { agent_write_actions: true, agent_ship_proposals: false }) });
    assert.deepEqual(await get(), { writeActions: true, shipProposals: false, reason: "flagsmith" });
    t += AGENT_FLAGS_TTL_MS - 1;
    await get();
    assert.equal(reads, 1, "served from the cache");
    t += 1;
    await get();
    assert.equal(reads, 2, "read again after a minute");
  });

  it("a flag missing from Flagsmith's answer is off", async () => {
    const get = createAgentFlagsReader({ read: async () => ({}) as never });
    assert.deepEqual(await get(), { writeActions: false, shipProposals: false, reason: "flagsmith" });
  });

  it("an error turns both off, and is cached only briefly", async () => {
    const restore = quietWarn();
    try {
      let reads = 0;
      let t = 0;
      let fail = true;
      const get = createAgentFlagsReader({
        now: () => t,
        read: async () => {
          reads++;
          if (fail) throw new Error("HTTP 503");
          return { agent_write_actions: true, agent_ship_proposals: true };
        },
      });
      assert.deepEqual(await get(), { writeActions: false, shipProposals: false, reason: "error" });
      t += AGENT_FLAGS_FAIL_TTL_MS - 1;
      await get();
      assert.equal(reads, 1);
      fail = false;
      t += 1;
      assert.deepEqual(await get(), ON, "back on soon after Flagsmith is");
      assert.ok(AGENT_FLAGS_FAIL_TTL_MS < AGENT_FLAGS_TTL_MS);
    } finally {
      restore();
    }
  });

  it("a timeout turns both off", async () => {
    const restore = quietWarn();
    try {
      const get = createAgentFlagsReader({ timeoutMs: 20, read: () => new Promise(() => {}) });
      assert.deepEqual(await get(), { writeActions: false, shipProposals: false, reason: "timeout" });
    } finally {
      restore();
    }
  });

  it("no Flagsmith config turns both off", async () => {
    const get = createAgentFlagsReader({
      read: async () => {
        throw new FlagsmithNotConfigured(["NEXT_PUBLIC_FLAGSMITH_ENV_KEY"]);
      },
    });
    assert.deepEqual(await get(), { writeActions: false, shipProposals: false, reason: "not-configured" });
    // The app's own reader, with no environment key set in this process.
    assert.deepEqual(await getAgentFlags(), { writeActions: false, shipProposals: false, reason: "not-configured" });
  });

  it("requests that arrive during a read share it", async () => {
    let reads = 0;
    let release: (v: { agent_write_actions: boolean; agent_ship_proposals: boolean }) => void = () => {};
    const get = createAgentFlagsReader({ read: () => (reads++, new Promise((r) => (release = r))) });
    const both = Promise.all([get(), get()]);
    release({ agent_write_actions: true, agent_ship_proposals: true });
    assert.deepEqual(await both, [ON, ON]);
    assert.equal(reads, 1);
  });

  it("a fresh read skips a cached good read, updates the cache, and still fails closed", async () => {
    const restore = quietWarn();
    try {
      let reads = 0;
      let remote: { agent_write_actions: boolean; agent_ship_proposals: boolean } | Error = { agent_write_actions: true, agent_ship_proposals: true };
      const get = createAgentFlagsReader({
        now: () => 0,
        read: async () => {
          reads++;
          if (remote instanceof Error) throw remote;
          return remote;
        },
      });
      assert.deepEqual(await get(), ON);
      remote = { agent_write_actions: false, agent_ship_proposals: true };
      assert.deepEqual(await get(), ON, "a plain read is still served from the cache");
      assert.equal(reads, 1);
      assert.deepEqual(await get({ fresh: true }), READ_ONLY, "a fresh read asks Flagsmith now");
      assert.equal(reads, 2);
      assert.deepEqual(await get(), READ_ONLY, "and the cache now holds what it saw");
      assert.equal(reads, 2);
      // A failure is off whatever was cached before, and a cached failure is not retried sooner by a fresh read.
      remote = new Error("HTTP 503");
      assert.deepEqual(await get({ fresh: true }), { writeActions: false, shipProposals: false, reason: "error" });
      remote = { agent_write_actions: true, agent_ship_proposals: true };
      assert.deepEqual(await get({ fresh: true }), { writeActions: false, shipProposals: false, reason: "error" });
      assert.equal(reads, 3);
    } finally {
      restore();
    }
  });

  it("a fresh read shares a read already in flight", async () => {
    let reads = 0;
    let release: (v: { agent_write_actions: boolean; agent_ship_proposals: boolean }) => void = () => {};
    const get = createAgentFlagsReader({ read: () => (reads++, new Promise((r) => (release = r))) });
    const both = Promise.all([get(), get({ fresh: true })]);
    release({ agent_write_actions: false, agent_ship_proposals: false });
    assert.deepEqual(await both, [
      { writeActions: false, shipProposals: false, reason: "flagsmith" },
      { writeActions: false, shipProposals: false, reason: "flagsmith" },
    ]);
    assert.equal(reads, 1);
  });
});

/* Registration and prompt ------------------------------------------------------------------ */

describe("write actions off: a read-only chat", () => {
  it("registers no action tool and no proposal tool; reads, client tools and show stay", () => {
    for (const run of [reg.newRun(emptyCtx(), actor("o1"), READ_ONLY), reg.newRun(emptyCtx(), actor("o1"))]) {
      const tools = toolsFor(run);
      for (const name of [...reg.ACTION_TOOL_NAMES, ...reg.PROPOSE_TOOL_NAMES]) assert.ok(!(name in tools), `${name} must not be registered`);
      for (const name of [...reg.READ_TOOL_NAMES, ...reg.CLIENT_TOOL_NAMES, "show"]) assert.ok(name in tools, `${name} stays`);
    }
    assert.equal(reg.ACTION_TOOL_NAMES.length, 9);
    assert.deepEqual(
      [...reg.ACTION_TOOL_NAMES].sort(),
      ["archive_test", "create_product", "create_test_draft", "invite_cofounder", "publish_test", "remove_cofounder", "remove_website", "set_website", "update_product"],
    );
  });

  it("the system prompt says read-only, names no action or proposal tool, and still allows questions", () => {
    for (const p of [chat.chatSystemPrompt(emptyCtx(), undefined, [], READ_ONLY), chat.chatSystemPrompt(emptyCtx())]) {
      assert.match(p, /read-only mode/);
      assert.match(p, /When the user asks to create, publish, archive, ship or undo \(or any other change to their account\), say in one sentence that Ask PitchSwipe is in read-only mode right now/);
      assert.match(p, /You may still answer questions with the read tools/);
      // The browser tools stay, so the prompt does not forbid them: switching the theme or opening a page is still fine.
      assert.match(p, /you cannot create, change, publish or archive anything in the account, or propose a ship or undo \(you can still open pages, start downloads and switch the theme\)/);
      assert.doesNotMatch(p, /you cannot change anything/i);
      for (const name of reg.CLIENT_TOOL_NAMES) assert.ok(p.includes(name), `the prompt still lists ${name}`);
      // Nothing points the model at an action it does not have.
      assert.doesNotMatch(p, /To act on a product or test/);
      assert.doesNotMatch(p, /call the action/);
      assert.match(p, /Write plain text; \*\*bold\*\* and short lists are fine\./);
      for (const name of [...reg.ACTION_TOOL_NAMES, ...reg.PROPOSE_TOOL_NAMES]) assert.ok(!p.includes(name), `the prompt does not offer ${name}`);
      assert.doesNotMatch(p, /Everything the app's screens can do, you can do/);
      assert.match(p, /You cannot ship, stop or restart tests or change flags yourself/);
    }
    const on = chat.chatSystemPrompt(emptyCtx(), undefined, [], ON);
    assert.doesNotMatch(on, /Read-only mode: write actions are switched off/);
    assert.match(on, /Act \(the user approves each one in a card first\): create_product/);
    assert.match(on, /To act on a product or test, look it up with list_products or list_tests \(a lookup draws no card for the user\), then call the action\. Write plain text/);
    assert.match(on, /Everything the app's screens can do, you can do through your tools\./);
  });

  it("every approval is denied with the read-only reason, even for the owner's valid call", async () => {
    for (const approval of [reg.buildToolApproval(actor("o1"), READ_ONLY), reg.buildToolApproval(actor("o1"))]) {
      assert.deepEqual(Object.keys(approval).sort(), [...reg.ACTION_TOOL_NAMES].sort());
      const out = await (approval.create_product as unknown as (i: unknown) => Promise<{ type: string; reason?: string }>)({ name: "Ok", industry: "SaaS" });
      assert.deepEqual(out, { type: "denied", reason: WRITE_ACTIONS_OFF });
    }
    const on = await (reg.buildToolApproval(actor("o1"), ON).create_product as unknown as (i: unknown) => Promise<{ type: string }>)({ name: "Ok", industry: "SaaS" });
    assert.equal(on.type, "user-approval");
  });

  it("a results tool with no tests offers to create one only while write actions are on", async () => {
    const noTests = (): AskToolCtx & { ensure: (token: unknown) => Promise<string | null> } => ({ ...emptyCtx(), ensure: async () => null });
    const off = (await toolsFor(reg.newRun(noTests(), actor("o1"), READ_ONLY)).get_results.execute!({ deck: "d1" }, callOpts)) as { error?: string };
    assert.equal(off.error, "The user has no tests yet.");
    const on = (await toolsFor(reg.newRun(noTests(), actor("o1"), ON)).get_results.execute!({ deck: "d1" }, callOpts)) as { error?: string };
    assert.equal(on.error, "The user has no tests yet. Offer to create a product or a draft test.");
  });
});

describe("ship proposals off", () => {
  it("only propose_ship and propose_undo disappear", () => {
    const tools = toolsFor(reg.newRun(emptyCtx(), actor("o1"), NO_PROPOSALS));
    for (const name of reg.PROPOSE_TOOL_NAMES) assert.ok(!(name in tools), name);
    for (const name of reg.ACTION_TOOL_NAMES) assert.equal(tools[name].needsApproval, true, `${name} stays, with approval`);
    const all = toolsFor(reg.newRun(emptyCtx(), actor("o1"), ON));
    assert.deepEqual(Object.keys(all).filter((n) => !(n in tools)).sort(), [...reg.PROPOSE_TOOL_NAMES].sort());
  });

  it("the prompt keeps the actions, drops the propose instructions and says proposals are off", () => {
    const p = chat.chatSystemPrompt(emptyCtx(), undefined, [], NO_PROPOSALS);
    assert.match(p, /Act \(the user approves each one in a card first\)/);
    assert.match(p, /Ship and undo proposals are switched off right now/);
    assert.ok(!p.includes("call propose_ship") && !p.includes("Prefer propose_ship"));
  });
});

/* Re-read right before running -------------------------------------------------------------- */

describe("each action and proposal re-reads the switches before it runs", () => {
  it("an approved action is refused when write actions went off between approval and execution", async () => {
    const owner = "owner-flip";
    const sw = switchboard(ON);
    const run = reg.newRun(emptyCtx(), actor(owner), ON);
    run.readFlags = sw.read;
    const tools = toolsFor(run);
    sw.set(READ_ONLY);
    const refused = await tools.create_product.execute!({ name: "Too Late", industry: "SaaS" }, callOpts);
    assert.deepEqual(refused, { ok: false, error: WRITE_ACTIONS_OFF });
    assert.equal((await svc.getOverview(owner)).products.length, 0, "nothing was created");
    // Same tool, switch back on: the service call runs.
    sw.set(ON);
    const done = (await tools.create_product.execute!({ name: "On Time", industry: "SaaS" }, callOpts)) as { ok: boolean };
    assert.equal(done.ok, true);
    assert.equal((await svc.getOverview(owner)).products[0].name, "On Time");
  });

  it("an action's re-read is fresh: a cached ON read does not let it through once the switch is off", async () => {
    const owner = "owner-fresh";
    let remote = { agent_write_actions: true, agent_ship_proposals: true };
    let reads = 0;
    // The clock never moves, so a plain read would be served from the cache for as long as the test runs.
    const readFlags = createAgentFlagsReader({ now: () => 0, read: async () => (reads++, remote) });
    const atStart = await readFlags();
    assert.deepEqual(atStart, ON);
    const run = reg.newRun(emptyCtx(), actor(owner), atStart);
    run.readFlags = readFlags;
    const tools = toolsFor(run);
    remote = { agent_write_actions: false, agent_ship_proposals: true };
    assert.deepEqual(await readFlags(), ON, "the minute-long cache still says on");
    const refused = await tools.create_product.execute!({ name: "Cached", industry: "SaaS" }, callOpts);
    assert.deepEqual(refused, { ok: false, error: WRITE_ACTIONS_OFF });
    assert.equal(reads, 2, "the action asked Flagsmith itself");
    assert.equal((await svc.getOverview(owner)).products.length, 0, "nothing was created");
    // Proposals change nothing, so they keep using the cache (which now holds the fresh answer).
    run.reviewDeps = async () => {
      throw new Error("must not be read");
    };
    const proposal = (await tools.propose_ship.execute!({ deck: "d1" }, callOpts)) as { error?: string };
    assert.equal(proposal.error, WRITE_ACTIONS_OFF);
    assert.equal(reads, 2);
  });

  it("a proposal refuses when either switch went off, before it reads anything", async () => {
    for (const [off, reason] of [
      [READ_ONLY, WRITE_ACTIONS_OFF],
      [NO_PROPOSALS, SHIP_PROPOSALS_OFF],
    ] as const) {
      const sw = switchboard(ON);
      let reviewed = 0;
      const run = reg.newRun(emptyCtx(), actor("o1"), ON);
      run.readFlags = sw.read;
      run.reviewDeps = async () => {
        reviewed++;
        throw new Error("must not be read");
      };
      const tools = toolsFor(run);
      sw.set(off);
      for (const name of reg.PROPOSE_TOOL_NAMES) {
        const out = (await tools[name].execute!({ deck: "d1" }, callOpts)) as { error?: string };
        assert.equal(out.error, reason, name);
      }
      assert.equal(reviewed, 0);
      assert.deepEqual(run.steps.map((s) => s.ok), [false, false]);
    }
  });
});

/* A full chat turn (scripted model) ----------------------------------------------------------- */

async function turn(raw: unknown[], who: Actor, agentFlags: () => Promise<AgentFlags>) {
  const res = await chat.runChat({ ctx: await accountCtx.buildAccountCtx(who), actor: who, messages: chat.cleanChatMessages(raw), agentFlags });
  const chunks: Record<string, unknown>[] = [];
  for (const line of (await res.text()).split("\n")) if (line.startsWith("data:") && !line.includes("[DONE]")) chunks.push(JSON.parse(line.slice(5)));
  return chunks;
}
const textOf = (chunks: Record<string, unknown>[]) => chunks.filter((c) => c.type === "text-delta").map((c) => c.delta as string).join("");

describe("runChat resolves the switches once per request", () => {
  it("read-only: asking to create something gets the read-only line, no approval card and no change", async () => {
    const who = actor("owner-ro");
    let reads = 0;
    const chunks = await turn([{ role: "user", parts: [{ type: "text", text: "Create a product called Quiet One" }] }], who, async () => (reads++, READ_ONLY));
    assert.ok(!chunks.some((c) => c.type === "tool-approval-request" || c.type === "tool-input-available"));
    assert.match(textOf(chunks), /read-only mode/);
    assert.equal((await svc.getOverview("owner-ro")).products.length, 0);
    assert.equal(reads, 1, "read once for the request");
  });

  it("proposals off: a ship question is answered in words, with no proposal tool call", async () => {
    const chunks = await turn([{ role: "user", parts: [{ type: "text", text: "Ship the winner" }] }], actor("owner-np"), async () => NO_PROPOSALS);
    assert.ok(!chunks.some((c) => c.type === "tool-input-available"));
    assert.match(textOf(chunks), /proposals are switched off/);
    assert.doesNotMatch(textOf(chunks), /\bshipped\b/i);
  });

  it("an approval answered after the switch went off changes nothing", async () => {
    const who = actor("owner-late");
    const user = { role: "user", parts: [{ type: "text", text: "Create a product called Late Beta" }] };
    const first = await turn([user], who, async () => ON);
    const req = first.find((c) => c.type === "tool-approval-request") as { approvalId: string; toolCallId: string; signature?: string };
    assert.ok(req, "asks for approval while the switch is on");
    const input = (first.find((c) => c.type === "tool-input-available") as { input: unknown }).input;
    const approved = [
      user,
      { role: "assistant", parts: [{ type: "tool-create_product", toolCallId: req.toolCallId, state: "approval-responded", input, approval: { id: req.approvalId, approved: true, signature: req.signature } }] },
    ];

    // The switch is off for the whole next request: no action tool, and the approval is denied.
    const off = await turn(approved, who, async () => READ_ONLY);
    assert.ok(!off.some((c) => c.type === "tool-output-available"));
    // The browser gets only tool-output-denied, and its part keeps the user's approved: true, so the card says "Not done".
    assert.ok(off.some((c) => c.type === "tool-output-denied" && c.toolCallId === req.toolCallId));
    assert.ok(!off.some((c) => c.type === "tool-approval-response"));
    assert.equal(notDoneLine({ state: "output-denied", approval: { approved: true } }), NOT_DONE_LINE);
    assert.match(textOf(off), /read-only mode/);
    assert.equal((await svc.getOverview("owner-late")).products.length, 0);

    // On when the request starts, off by the time the tool runs: execute re-reads and refuses.
    const reads = [ON, READ_ONLY];
    const flipped = await turn(approved, who, async () => reads.shift() ?? READ_ONLY);
    const out = flipped.find((c) => c.type === "tool-output-available") as { output: { ok: boolean; error?: string } } | undefined;
    assert.deepEqual(out?.output, { ok: false, error: WRITE_ACTIONS_OFF });
    assert.equal((await svc.getOverview("owner-late")).products.length, 0);
  });
});

/* The card's copy once an action will not run ----------------------------------------------------------- */

describe("action card: cancelled by the user, or not done after the user approved", () => {
  it("says Cancelled only when the user pressed Cancel", () => {
    assert.equal(notDoneLine({ state: "approval-responded", approval: { approved: false } }), CANCELLED_LINE);
    assert.equal(notDoneLine({ state: "output-denied", approval: { approved: false } }), CANCELLED_LINE);
    assert.equal(notDoneLine({ state: "output-denied" }), CANCELLED_LINE);
    assert.equal(CANCELLED_LINE, "Cancelled. Nothing was changed.");
  });

  it("says Not done when the user approved and the server refused (for example read-only mode)", () => {
    assert.equal(notDoneLine({ state: "output-denied", approval: { approved: true } }), NOT_DONE_LINE);
    assert.equal(NOT_DONE_LINE, "Not done. Nothing was changed.");
  });

  it("says nothing while the action can still run or has a result", () => {
    for (const state of ["input-streaming", "input-available", "approval-requested", "output-available", "output-error", undefined]) {
      assert.equal(notDoneLine({ state, approval: { approved: true } }), null, String(state));
    }
    assert.equal(notDoneLine({ state: "approval-responded", approval: { approved: true } }), null, "approved and working");
  });
});
