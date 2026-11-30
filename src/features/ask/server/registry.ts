/**
 * The chat's tool registry (server only), by kind:
 *  - READ: run at once, return data + a card + facts for the number guard (results tools and the account tools).
 *  - PROPOSE: propose_ship and propose_undo. Read only, so no approval step: they read the review (fresh Flagsmith results,
 *    the decided rule in code) or the ship record through read-only deps (read methods only, no Flagsmith admin port, no
 *    Deck.watchedAt stamp), and return a code-drawn approval card plus facts.
 *    They never ship, complete an experiment, change a flag or undo. Only the user's click on that card's button calls
 *    POST /api/decks/[id]/ship (approve: true) or .../ship/undo, which check the owner themselves (the ship route also
 *    re-reads Flagsmith and re-applies the decided rule).
 *  - ACTION: every one has `needsApproval: true`. The stream stops at an approval request carrying a preview built by code
 *    from the user's own data; the tool runs only after the user approves in the chat, and re-checks access in the services.
 *  - CLIENT: no `execute`. The browser runs them (open a page, start a download, switch theme).
 * No tool here ships a winner or undoes a ship: the AI never decides or ships, it can only propose.
 *
 * Flagsmith switches (agent-flags.ts), resolved once per chat request into `run.flags`, missing = off:
 *  - agent_write_actions off: no ACTION and no PROPOSE tool is registered (read-only chat), and every approval is denied.
 *  - agent_ship_proposals off: no PROPOSE tool.
 * Each action and proposal also re-reads the switches right before it runs, so an approval answered after the switch
 * went off is refused. An action's re-read is fresh (it skips the minute-long cache), so it sees the switch at once.
 *
 * Audit log (src/features/agent-activity, `run.audit`): an action's approval request writes a "proposed" row keyed by its
 * tool call id; the approved run marks it "approved" and records the Flagsmith calls the action itself made. A real ship
 * or undo proposal writes a "proposed" row and its id travels on the card (never to the model), so the card's click can
 * mark it approved in the ship route. Logging never changes what a tool does or returns.
 */
import { randomBytes } from "node:crypto";
import { tool, type SingleToolApprovalFunction, type ToolSet } from "ai";
import { z } from "zod";

import type { ToolOutput, ToolStep, SourceFact } from "@/shared/lib/ai";
import { PALETTE_PRESETS } from "@/shared/lib/feel/palettes";
import { validateAppPath, TEST_TABS } from "../app-map";
import { COMPUTE_OPS } from "../compute";
import { buildComponents, devTrace } from "../compose";
import { SEGMENT_BY_NAMES, COMPONENT_NAMES, type AskToolCtx, type ComponentSpec, type RenderedComponent, type ShipProposalCard, type UndoProposalCard } from "../types";
import { ASK_TOOLS, resolveDeck } from "./tools";
import { ACTIONS, ACTION_BY_NAME, type Done } from "./actions";
import * as acct from "./account";
import { getHistoryTool, getWalletTool } from "./swiper";
import { proposeShip, proposeUndo, type ProposalOutput, type ReviewDeps } from "./propose";
import type { AccountAskCtx } from "./account-ctx";
import type { Actor } from "./account";
import { AGENT_FLAGS_OFF, WRITE_ACTIONS_OFF, getAgentFlags, proposalsOffReason, proposalsOn, type AgentFlags, type AgentFlagsReader } from "./agent-flags";
import { logProposal, logRefusal, runApprovedAction, type AuditStore } from "@/features/agent-activity/server/audit";
import { getAgentActivityStore } from "@/features/agent-activity/server/store";
import { resultOfChatAction } from "@/features/agent-activity/rules";

/* Per-request state --------------------------------------------------------------- */

export interface ChatRun {
  ctx: AskToolCtx & Partial<Pick<AccountAskCtx, "ensure">>;
  /** The signed-in user and page. Null only in unit tests of the results tools. */
  actor: Actor | null;
  steps: ToolStep[];
  /** Facts that insight cards added (needed to check the written text). */
  extraFacts: SourceFact[];
  counts: Map<string, number>;
  /** Components the `show` tool drew this request (for "is any data on screen?"). */
  shown?: number;
  /** Read-only review wiring for the propose tools. Tests inject fakes; by default the assistant's own sources. */
  reviewDeps?: () => Promise<ReviewDeps>;
  /** The agent switches for this request, resolved once (Flagsmith platform flags). Both off unless given. */
  flags: AgentFlags;
  /** Re-reads the switches right before an action or proposal runs. Tests inject; by default getAgentFlags. */
  readFlags?: AgentFlagsReader;
  /** Where the audit log is written. Undefined: the app's store (none without MongoDB). Null: not logged. */
  audit?: AuditStore;
}

/** The audit store for this run. */
export const auditOf = (run: Pick<ChatRun, "audit">): AuditStore => (run.audit === undefined ? getAgentActivityStore() : run.audit);

export const newRun = (ctx: ChatRun["ctx"], actor: Actor | null = null, flags: AgentFlags = AGENT_FLAGS_OFF): ChatRun => ({ ctx, actor, steps: [], extraFacts: [], counts: new Map(), flags });

/**
 * The switches as they are now (not as they were when the request started). `fresh` skips a cached good read: an
 * action asks for it, so a write is stopped as soon as the switch is off. Proposals change nothing and use the cache.
 */
const flagsNow = (run: ChatRun, fresh = false): Promise<AgentFlags> => (run.readFlags ?? getAgentFlags)(fresh ? { fresh: true } : undefined);

/** What a results tool says when the user has no tests. It offers to create one only while write actions are on. */
const noTestsYet = (run: ChatRun): string =>
  run.flags.writeActions ? "The user has no tests yet. Offer to create a product or a draft test." : "The user has no tests yet.";

/** The assistant's read-only review sources (no Flagsmith admin port). Loaded on first use only. */
const defaultReviewDeps = async (): Promise<ReviewDeps> => (await import("@/features/assistant/server/server")).reviewDeps();

/* Names -------------------------------------------------------------------------------- */

export const ACCOUNT_READ_TOOLS = ["list_products", "list_tests", "get_plan_usage", "get_wallet", "get_history", "get_current_page", "get_current_time", "get_profile", "list_pages", "compute"] as const;
export const RESULTS_READ_TOOLS = ASK_TOOLS.map((t) => t.name);
export const READ_TOOL_NAMES: readonly string[] = [...RESULTS_READ_TOOLS, ...ACCOUNT_READ_TOOLS];
export const ACTION_TOOL_NAMES: readonly string[] = ACTIONS.map((a) => a.name);
export const CLIENT_TOOL_NAMES = ["open_page", "open_download", "set_theme"] as const;
/** Read-only proposals: they return an approval card; only the user's click on it ships or undoes. */
export const PROPOSE_TOOL_NAMES = ["propose_ship", "propose_undo"] as const;

/** Signs approval requests so a client cannot forge an approval for a call the server never asked about. */
const APPROVAL_SECRET = process.env.CHAT_APPROVAL_SECRET || process.env.SWIPE_SIGNING_SECRET || randomBytes(32).toString("hex");
export const approvalSecret = (): string => APPROVAL_SECRET;

/* Schemas ------------------------------------------------------------------------------- */

const deck = z.string().optional().describe("Test id, or product name plus variable such as 'Mess Menu headline'. Defaults to the test the user is looking at.");

const INPUT_SCHEMAS: Record<string, z.ZodObject> = {
  get_results: z.object({ deck }),
  get_segments: z.object({ deck, by: z.enum(SEGMENT_BY_NAMES).describe("What to split by") }),
  get_experiment: z.object({ deck }),
  get_price_curve: z.object({ deck }),
  get_comments: z.object({
    deck,
    card: z.string().optional().describe('Card key such as "C"'),
    language: z.string().optional().describe('Spoken language such as "Hindi"'),
  }),
  draft_deck: z.object({
    variable: z.enum(["headline", "description", "reward", "price", "language"]),
    versions: z.array(z.string()).optional().describe("2 to 4 short versions in words, no digits"),
    audience: z.array(z.string()).optional(),
    state: z.string().optional(),
    lock_from_deck: z.string().optional(),
  }),
};

const count = z.number().int().min(0).max(1_000_000_000);
const rateSide = z.object({ label: z.string().max(30).optional(), count, total: count });

const ACCOUNT_SCHEMAS = {
  list_products: z.object({}),
  list_tests: z.object({ product: z.string().optional().describe("Product id or name"), status: z.enum(["draft", "live", "decided", "shipped", "closed"]).optional() }),
  get_plan_usage: z.object({}),
  get_wallet: z.object({}),
  get_history: z.object({}),
  get_current_page: z.object({}),
  get_current_time: z.object({ test: z.string().optional().describe("Test id or name: also returns days since it was created"), product: z.string().optional() }),
  get_profile: z.object({}),
  list_pages: z.object({}),
  compute: z.object({
    op: z.enum(COMPUTE_OPS),
    values: z.array(z.number()).max(50).optional().describe("difference/ratio/percent_change/percent_of take 2 (first, second); sum/average take any"),
    a: rateSide.optional().describe("compare_rates: first version, count of successes out of total"),
    b: rateSide.optional(),
    from: z.string().optional().describe("days_between: YYYY-MM-DD"),
    to: z.string().optional(),
  }),
};

const ACCOUNT_DESC: Record<(typeof ACCOUNT_READ_TOOLS)[number], string> = {
  list_products: "The user's products with tests, live tests, swipes and waitlist per product, plus totals.",
  list_tests: "The user's tests across products: variable, status, swipes, waitlist, link. Filter by product or status.",
  get_plan_usage: "Plan name, tests used and tests left.",
  get_wallet: "The user's swiper earnings: balance, this week, today. Payouts are coming soon.",
  get_history: "The user's recent swiper answers and earnings.",
  get_current_page: "The page the user is on, with the product and test in view (checked against their access).",
  get_current_time: "Server time and the user's local date and time. With `test`: days since that test was created.",
  get_profile: "Who the user is: name, founder or swiper, plan, tests left, theme in use.",
  list_pages: "Every page and tab of the app with its path, for open_page and for 'where is X?'.",
  compute: "Safe maths. Returns results as facts you cite with placeholders. Use it for any difference, ratio, percent or comparison; never compute yourself.",
};

const ACCOUNT_RUN = {
  list_products: acct.listProductsTool,
  list_tests: acct.listTestsTool,
  get_plan_usage: acct.getPlanUsageTool,
  get_wallet: getWalletTool,
  get_history: getHistoryTool,
  get_current_page: acct.getCurrentPageTool,
  get_current_time: acct.getCurrentTimeTool,
  get_profile: acct.getProfileTool,
  list_pages: acct.listPagesTool,
  compute: acct.computeTool,
} as const;

type AccountRunner = (args: Record<string, unknown>, actor: Actor, ref: string) => Promise<ToolOutput & { card?: RenderedComponent }>;

const showSchema = z.object({
  components: z
    .array(
      z.object({
        component: z.enum(COMPONENT_NAMES),
        source: z.string().optional().describe('Tool call id from a data tool result, e.g. "get_segments#1"'),
        highlight: z.string().optional().describe("Row label or card key to emphasise"),
        pick: z.array(z.string()).optional().describe("commentQuotes: comment ids"),
        text: z.string().optional().describe("insightCard: wording with {fact.key} placeholders, never digits"),
      }),
    )
    .max(6),
});

/**
 * What the MODEL sees of a tool result. The card is for the screen only (it repeats the data), and an invite link is a secret
 * for the user, so neither goes back to the model. This is also where most of the token saving comes from.
 */
export function forModel(output: unknown): { type: "json"; value: never } {
  if (output && typeof output === "object") {
    const { card: _card, ...rest } = output as Record<string, unknown>;
    void _card;
    const done = rest.done as Record<string, unknown> | undefined;
    if (done && "copyText" in done) {
      const { copyText: _c, ...safe } = done;
      void _c;
      rest.done = { ...safe, linkReady: true };
    }
    return { type: "json", value: rest as never };
  }
  return { type: "json", value: output as never };
}

/* Running a step ------------------------------------------------------------------------- */

async function step(run: ChatRun, name: string, args: Record<string, unknown>, fn: (ref: string) => Promise<ToolOutput & { card?: RenderedComponent }>) {
  const n = (run.counts.get(name) ?? 0) + 1;
  run.counts.set(name, n);
  const id = `${name}#${n}`;
  const ref = `${name}${n}`;
  try {
    const out = await fn(ref);
    run.steps.push({ id, ref, tool: name, args, ok: true, summary: out.summary, call: out.call, result: out.result, facts: out.facts });
    if (out.card) run.shown = (run.shown ?? 0) + 1; // account tools draw their own card
    return { id, summary: out.summary, call: out.call, result: out.result, card: out.card, facts: Object.fromEntries(out.facts.map((f) => [f.key, f.display])) };
  } catch (error) {
    const message = error instanceof Error ? error.message : "The tool failed.";
    run.steps.push({ id, ref, tool: name, args, ok: false, summary: "", call: name, result: { error: message }, facts: [] });
    return { id, error: message };
  }
}

const needActor = (run: ChatRun): Actor => {
  if (!run.actor) throw new Error("Not signed in.");
  return run.actor;
};

/** The test a proposal is about, found the same way the results tools find theirs (and checked against the user's access). */
async function proposalDeck(run: ChatRun, token: unknown): Promise<string> {
  let wanted = token;
  if (run.ctx.ensure) {
    const loaded = await run.ctx.ensure(token);
    if (loaded) wanted = loaded;
  }
  if (!Object.keys(run.ctx.decks).length) throw new Error(noTestsYet(run));
  return resolveDeck(run.ctx as AskToolCtx, wanted).id;
}

/**
 * A real proposal (the card offers Approve or Undo ship) gets a "proposed" audit row, and the card carries its id. The
 * model never sees it (forModel drops the card). A proposal that cannot ship or undo gets no row.
 */
async function withAuditId<C extends ShipProposalCard | UndoProposalCard>(run: ChatRun, userId: string, tool: string, out: ProposalOutput<C>, callId?: string): Promise<ProposalOutput<C>> {
  const card = out.card;
  const real = card.kind === "shipProposal" ? card.canShip : card.canUndo;
  if (!real) return out;
  const args = card.kind === "shipProposal" ? { deck: card.deckId, winnerKey: card.winnerKey } : { deck: card.deckId };
  const id = await logProposal(auditOf(run), { userId, tool, callId, deckId: card.deckId, args });
  return id ? { ...out, card: { ...card, agentActionId: id } } : out;
}

const PROPOSE_DESC: Record<(typeof PROPOSE_TOOL_NAMES)[number], string> = {
  propose_ship:
    "Propose shipping a test's winner. Code reads Flagsmith's fresh results and the decided rule, and the user sees an approval card with the chance, lift, swipers per card, the sample-ratio check and exactly what shipping changes. Changes nothing: only the user's click on Approve ships. When the test is not decided, the result says why.",
  propose_undo:
    "Propose switching a shipped test back to its control card. The user sees an approval card with what undo changes. Changes nothing: only the user's click on Undo ship undoes it. When nothing is shipped, the result says why.",
};

/* Tools --------------------------------------------------------------------------------------- */

export function buildChatTools(run: ChatRun): ToolSet {
  const tools: ToolSet = {};

  for (const def of ASK_TOOLS) {
    tools[def.name] = tool({
      description: def.description,
      inputSchema: INPUT_SCHEMAS[def.name] ?? z.object({}),
      toModelOutput: ({ output }) => forModel(output),
      execute: (input) =>
        step(run, def.name, input as Record<string, unknown>, async (ref) => {
          const args = { ...(input as Record<string, unknown>) };
          // Account scope: load the named test (any the user can open) before the tool looks it up.
          if (run.ctx.ensure) {
            const loaded = await run.ctx.ensure(args.deck);
            if (loaded) args.deck = loaded;
            if (!Object.keys(run.ctx.decks).length) throw new Error(noTestsYet(run));
          }
          return def.run(args, run.ctx as AskToolCtx, ref);
        }),
    });
  }

  for (const name of ACCOUNT_READ_TOOLS) {
    tools[name] = tool({
      description: ACCOUNT_DESC[name],
      inputSchema: ACCOUNT_SCHEMAS[name] as z.ZodObject,
      toModelOutput: ({ output }) => forModel(output),
      execute: (input: unknown) => step(run, name, input as Record<string, unknown>, (ref) => (ACCOUNT_RUN[name] as AccountRunner)(input as Record<string, unknown>, needActor(run), ref)),
    });
  }

  // Proposals: read only, so no approval step. They resolve the test like the results tools, then hand back a card.
  // The card's own button is the only way to ship or undo (a human click that calls the ship route).
  // Registered only while both switches are on, and refused if either went off since the request started.
  for (const name of proposalsOn(run.flags) ? PROPOSE_TOOL_NAMES : []) {
    tools[name] = tool({
      description: PROPOSE_DESC[name],
      inputSchema: z.object({ deck }),
      toModelOutput: ({ output }) => forModel(output),
      execute: (input: { deck?: string }, options?: { toolCallId?: string }) =>
        step(run, name, input as Record<string, unknown>, async (ref) => {
          const off = proposalsOffReason(await flagsNow(run));
          if (off) throw new Error(off);
          const actor = needActor(run);
          const deckId = await proposalDeck(run, input.deck);
          const deps = await (run.reviewDeps ?? defaultReviewDeps)();
          if (name === "propose_undo") return withAuditId(run, actor.ownerId, name, await proposeUndo(deps, actor.ownerId, deckId), options?.toolCallId);
          // The card's numbers come from the review's own Flagsmith read; the Results payload is only a fallback.
          return withAuditId(run, actor.ownerId, name, await proposeShip(deps, actor.ownerId, deckId, { ref, panel: run.ctx.decks[deckId]?.payload.flagsmith }), options?.toolCallId);
        }),
    });
  }

  tools.show = tool({
    description:
      "Draw results components from results tools you already called. Once, then 1 or 2 sentences. Not for lists, plan or wallet: those draw their own cards.",
    inputSchema: showSchema,
    async execute(input: z.infer<typeof showSchema>): Promise<{ components: RenderedComponent[]; notes: string[] }> {
      const built = buildComponents(run.steps, input.components as ComponentSpec[]);
      run.extraFacts.push(...built.extraFacts);
      run.shown = (run.shown ?? 0) + built.components.length;
      // Internal "hid / skipped" lines stay in the server dev log; only plain notes for the user go back to the browser.
      for (const line of built.trace) devTrace(line);
      return { components: built.components, notes: built.notes };
    },
  });

  // Actions: approval first (needsApproval), then the service call. The result is the only proof the model may cite.
  // None is registered in read-only mode, and each re-reads the switch (fresh, not cached) right before it runs.
  // The audit row is marked approved as the run starts; only the service call itself runs inside the Flagsmith recorder.
  for (const def of run.flags.writeActions ? ACTIONS : []) {
    tools[def.name] = tool({
      description: `${def.description} Needs the user's approval first.`,
      inputSchema: def.input,
      needsApproval: true,
      toModelOutput: ({ output }) => forModel(output),
      execute(input, options): Promise<{ ok: true; done: Done } | { ok: false; error: string }> {
        return runApprovedAction(
          auditOf(run),
          { userId: run.actor?.ownerId, tool: def.name, callId: options?.toolCallId, args: input },
          async (record): Promise<{ ok: true; done: Done } | { ok: false; error: string }> => {
            try {
              if (!(await flagsNow(run, true)).writeActions) throw new Error(WRITE_ACTIONS_OFF);
              const actor = needActor(run);
              return { ok: true, done: await record(() => def.run(input as Record<string, unknown>, actor)) };
            } catch (error) {
              return { ok: false, error: error instanceof Error ? error.message : "That did not work." };
            }
          },
          { result: resultOfChatAction },
        );
      },
    });
  }

  // Client tools: no execute. The browser runs them and sends the output back.
  tools.open_page = tool({
    description: "Open an app page for the user (internal path from list_pages or a link a tool gave you). Open a test's Review and ship screen only when get_experiment says decided.",
    inputSchema: z.object({ path: z.string().refine((p) => validateAppPath(p).ok, "Use an app path from list_pages.") }),
  });
  tools.open_download = tool({
    description: "Start a results download in the browser. tab: results (report + summary), audience (every swipe), waitlist (emails). scope: this test or all tests of its product.",
    inputSchema: z.object({ test: z.string().min(1).max(64).describe("Test id"), scope: z.enum(["deck", "product"]).default("deck"), tab: z.enum(TEST_TABS.filter((t) => t.id !== "share").map((t) => t.id) as ["results", "audience", "waitlist"]) }),
  });
  tools.set_theme = tool({
    description: "Switch the app's color theme and/or light or dark mode in this browser.",
    inputSchema: z.object({ preset: z.enum(PALETTE_PRESETS.map((p) => p.id) as [string, ...string[]]).optional(), mode: z.enum(["light", "dark"]).optional() }).refine((v) => v.preset || v.mode, "Give a preset or a mode."),
  });
  return tools;
}

/* Approval previews ------------------------------------------------------------------------------ */

/**
 * For each action: the preview the user sees, built by code from their own data. A failed preview denies the call (the model
 * is told why). In read-only mode every action is denied, including an approval answered before the switch went off.
 * Each approval request writes a "proposed" audit row keyed by its tool call id (one row per call: this function runs
 * again when the user answers, and the row is reused). The SDK runs it again only for an answer the user approved, so
 * a call denied here that already has an open row was approved by the user and refused now: the row records that.
 */
export function buildToolApproval(actor: Actor, flags: AgentFlags = AGENT_FLAGS_OFF, audit: AuditStore = null): Record<string, SingleToolApprovalFunction<never, never, never>> {
  const out: Record<string, SingleToolApprovalFunction<never, never, never>> = {};
  for (const def of ACTIONS) {
    out[def.name] = (async (input: unknown, options?: { toolCallId?: string }) => {
      const deny = async (reason: string) => {
        await logRefusal(audit, { userId: actor.ownerId, tool: def.name, callId: options?.toolCallId, reason });
        return { type: "denied" as const, reason };
      };
      if (!flags.writeActions) return deny(WRITE_ACTIONS_OFF);
      let reason: string;
      let deckId: string | null = null;
      try {
        const { deckId: target, ...shown } = await ACTION_BY_NAME[def.name].preview(input as Record<string, unknown>, actor);
        deckId = target ?? null;
        reason = JSON.stringify(shown);
      } catch (error) {
        return deny(error instanceof Error ? error.message : "That cannot be done.");
      }
      await logProposal(audit, { userId: actor.ownerId, tool: def.name, callId: options?.toolCallId, deckId, args: input, reuse: true });
      return { type: "user-approval" as const, reason };
    }) as unknown as SingleToolApprovalFunction<never, never, never>;
  }
  return out;
}
