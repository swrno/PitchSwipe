/**
 * Storage for the agent audit log (server only): `agentActions` and `watcherRuns` through src/models, plus a read of
 * `assistantEvents` for the watcher's checks. The memory adapter is the test double.
 *
 * Every read and write that touches an action takes the signed-in user's id from resolveOwnerId and filters on it,
 * so a row can only be answered or read by the user it belongs to. Status moves only forward: "proposed" to
 * "approved" or "rejected", each once. A later answer to the same ship or undo card (Approve after "Not now", or a
 * retry after a failed try) never rewrites that row: it gets a row of its own (followUp) that points back to it.
 */
import { isShipEventType, SHIP_EVENT_TYPES } from "../measures";
import type { AgentActionResult, AgentActionRow, FlagsmithCallView, ShipEventRow, ShipEventType, WatcherRunRow } from "../types";

export interface NewProposal {
  userId: string;
  tool: string;
  /** The AI SDK tool call id, when there is one. */
  callId?: string | null;
  /**
   * Reuse a "proposed" row of the same user, tool and call id instead of adding one. The chat's approval function runs
   * again when the user answers, and its one call keeps its one row.
   */
  reuse?: boolean;
  deckId?: string | null;
  /** Already cleaned (rules.ts sanitiseArgs). */
  args: Record<string, unknown>;
  at: Date;
}

export interface FinishedStep {
  result: AgentActionResult;
  flagsmithCalls: FlagsmithCallView[];
  /** Calls made after the recorder's list was full (counted, not listed). */
  flagsmithCallsDropped: number;
  /** Sum of the listed calls' ms; null when some calls were not listed (the sum would be short). */
  flagsmithMs: number | null;
  totalMs: number;
}

/** Which card proposal a ship or undo click names. `winnerKey` (ship only) must be the proposal's own winner. */
export interface CardClick {
  id: string;
  userId: string;
  deckId: string;
  tool: string;
  winnerKey?: string;
  at: Date;
}

export interface AgentActivityStore {
  /** Creates the "proposed" row and returns its id (or the id of the same call's row when it already exists). */
  propose(input: NewProposal): Promise<string | null>;
  /**
   * "proposed" to "rejected" for this user's row, found by id (only among `tools` when given) or by tool call id.
   * False when nothing matched (someone else's row, already answered, unknown id).
   */
  reject(userId: string, where: { id: string; tools?: readonly string[] } | { callId: string; tool: string }, at: Date): Promise<boolean>;
  /**
   * A chat action the user approved: its "proposed" row (same user, tool and call id) becomes "approved". When there is
   * none (its proposal was never written), an "approved" row without a proposal time is created. Returns the row id.
   */
  approveCall(input: Omit<NewProposal, "reuse">): Promise<string | null>;
  /**
   * An approval refused when it was checked again (read-only mode, or the preview failed on the answering request):
   * the user's open row for this call becomes "approved" with `result` { ok: false, error }. Only an existing
   * "proposed" row is changed; nothing is created. False when there was none.
   */
  markRefused(input: { userId: string; tool: string; callId: string; error: string; at: Date }): Promise<boolean>;
  /**
   * A card click: "proposed" to "approved" only for this user's row with this id, deck and tool (and, for a ship, the
   * proposal's own winner). Null otherwise.
   */
  claim(input: CardClick): Promise<string | null>;
  /**
   * A later click on the same card: when the row with this id (same user, deck, tool and winner) was turned down, or
   * approved without a successful result, a new "approved" row is created for this click, with the first row's
   * arguments and `followsId` set to its id. The first row is not changed. Null otherwise.
   */
  followUp(input: CardClick): Promise<string | null>;
  /** Saves what the approved step did. */
  finish(id: string, step: FinishedStep): Promise<void>;
  /** This user's rows, newest first. */
  list(userId: string, limit: number): Promise<AgentActionRow[]>;
  addWatcherRun(row: WatcherRunRow): Promise<void>;
  /** Watcher runs that started at or after `since`. */
  countWatcherRuns(since: Date): Promise<number>;
  /** When the oldest logged watcher run started, or null when none is logged. */
  firstWatcherRunAt(): Promise<string | null>;
  /** "checked" assistant events for these decks since `since`: how many, and on how many distinct decks. */
  countChecks(deckIds: readonly string[], since: Date): Promise<{ checks: number; tests: number }>;
  /** Every "decided", "shipped" and "undone" assistant event of these decks, oldest first (the decided-to-shipped measure). */
  listShipEvents(deckIds: readonly string[]): Promise<ShipEventRow[]>;
}

/* Memory (tests) ------------------------------------------------------------------------------------------------ */

export interface MemoryCheckEvent {
  deckId: string;
  type: string;
  at: string;
}

export interface MemoryAgentActivityStore extends AgentActivityStore {
  /** The rows as stored, for assertions. */
  rows(): AgentActionRow[];
  runs(): WatcherRunRow[];
}

/** This user's row for this card: same id, deck and tool, and for a ship the proposal's own winner. */
function sameCard(r: AgentActionRow, click: CardClick): boolean {
  if (r.id !== click.id || r.userId !== click.userId || r.deckId !== click.deckId || r.tool !== click.tool) return false;
  return click.winnerKey === undefined || r.args.winnerKey === click.winnerKey;
}

/** In-memory store. `events` stands in for assistantEvents (what countChecks and listShipEvents read). */
export function createMemoryAgentActivityStore(seed: { events?: MemoryCheckEvent[] } = {}): MemoryAgentActivityStore {
  const rows: AgentActionRow[] = [];
  const runs: WatcherRunRow[] = [];
  const events = seed.events ?? [];
  let seq = 0;
  const blank = (input: Omit<NewProposal, "at">, status: AgentActionRow["status"], at: Date): AgentActionRow => ({
    id: `aa${++seq}`,
    userId: input.userId,
    deckId: input.deckId ?? null,
    tool: input.tool,
    callId: input.callId ?? null,
    args: structuredClone(input.args),
    status,
    proposedAt: status === "proposed" ? at.toISOString() : null,
    approvedAt: status === "approved" ? at.toISOString() : null,
    rejectedAt: null,
    result: null,
    flagsmithCalls: [],
    flagsmithCallsDropped: 0,
    flagsmithMs: null,
    totalMs: null,
    followsId: null,
    createdAt: at.toISOString(),
  });
  const order = new Map<string, number>();
  const newestOpen = (pred: (r: AgentActionRow) => boolean) => [...rows].reverse().find((r) => r.status === "proposed" && pred(r));

  return {
    async propose(input) {
      if (input.callId && input.reuse) {
        const same = newestOpen((r) => r.userId === input.userId && r.tool === input.tool && r.callId === input.callId);
        if (same) return same.id;
      }
      const row = blank(input, "proposed", input.at);
      rows.push(row);
      order.set(row.id, rows.length);
      return row.id;
    },
    async reject(userId, where, at) {
      const row =
        "id" in where
          ? rows.find((r) => r.id === where.id && r.userId === userId && r.status === "proposed" && (!where.tools || where.tools.includes(r.tool)))
          : newestOpen((r) => r.userId === userId && r.callId === where.callId && r.tool === where.tool);
      if (!row) return false;
      row.status = "rejected";
      row.rejectedAt = at.toISOString();
      return true;
    },
    async approveCall(input) {
      const open = input.callId ? newestOpen((r) => r.userId === input.userId && r.tool === input.tool && r.callId === input.callId) : undefined;
      if (open) {
        open.status = "approved";
        open.approvedAt = input.at.toISOString();
        return open.id;
      }
      const row = blank(input, "approved", input.at);
      rows.push(row);
      order.set(row.id, rows.length);
      return row.id;
    },
    async markRefused(input) {
      const open = newestOpen((r) => r.userId === input.userId && r.tool === input.tool && r.callId === input.callId);
      if (!open) return false;
      open.status = "approved";
      open.approvedAt = input.at.toISOString();
      open.result = { ok: false, error: input.error };
      open.flagsmithCalls = [];
      open.flagsmithCallsDropped = 0;
      open.flagsmithMs = 0;
      return true;
    },
    async claim(input) {
      const row = rows.find((r) => sameCard(r, input) && r.status === "proposed");
      if (!row) return null;
      row.status = "approved";
      row.approvedAt = input.at.toISOString();
      return row.id;
    },
    async followUp(input) {
      const first = rows.find((r) => sameCard(r, input) && (r.status === "rejected" || (r.status === "approved" && r.result?.ok !== true)));
      if (!first) return null;
      const row = blank({ userId: first.userId, tool: first.tool, deckId: first.deckId, args: first.args }, "approved", input.at);
      row.followsId = first.id;
      rows.push(row);
      order.set(row.id, rows.length);
      return row.id;
    },
    async finish(id, step) {
      const row = rows.find((r) => r.id === id);
      if (!row) return;
      row.result = structuredClone(step.result);
      row.flagsmithCalls = structuredClone(step.flagsmithCalls);
      row.flagsmithCallsDropped = step.flagsmithCallsDropped;
      row.flagsmithMs = step.flagsmithMs;
      row.totalMs = step.totalMs;
    },
    async list(userId, limit) {
      return rows
        .filter((r) => r.userId === userId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || (order.get(b.id) ?? 0) - (order.get(a.id) ?? 0))
        .slice(0, limit)
        .map((r) => structuredClone(r));
    },
    async addWatcherRun(row) {
      runs.push(structuredClone(row));
    },
    async countWatcherRuns(since) {
      return runs.filter((r) => Date.parse(r.startedAt) >= since.getTime()).length;
    },
    async firstWatcherRunAt() {
      const times = runs.map((r) => Date.parse(r.startedAt)).filter(Number.isFinite);
      return times.length ? new Date(Math.min(...times)).toISOString() : null;
    },
    async countChecks(deckIds, since) {
      const hits = events.filter((e) => e.type === "checked" && deckIds.includes(e.deckId) && Date.parse(e.at) >= since.getTime());
      return { checks: hits.length, tests: new Set(hits.map((e) => e.deckId)).size };
    },
    async listShipEvents(deckIds) {
      return events
        .filter((e) => deckIds.includes(e.deckId) && isShipEventType(e.type))
        .map((e) => ({ deckId: e.deckId, type: e.type as ShipEventType, at: e.at }))
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    },
    rows: () => rows.map((r) => structuredClone(r)),
    runs: () => runs.map((r) => structuredClone(r)),
  };
}

/* MongoDB ---------------------------------------------------------------------------------------------------------- */

type Doc = Record<string, unknown>;
const iso = (v: unknown): string | null => (v instanceof Date ? v.toISOString() : typeof v === "string" && v ? new Date(v).toISOString() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function toRow(doc: Doc): AgentActionRow {
  const result = doc.result as Doc | undefined;
  return {
    id: String(doc._id),
    userId: String(doc.userId),
    deckId: doc.deckId ? String(doc.deckId) : null,
    tool: String(doc.tool ?? ""),
    callId: typeof doc.callId === "string" ? doc.callId : null,
    args: doc.args && typeof doc.args === "object" ? (doc.args as Record<string, unknown>) : {},
    status: doc.status === "approved" || doc.status === "rejected" ? doc.status : "proposed",
    proposedAt: iso(doc.proposedAt),
    approvedAt: iso(doc.approvedAt),
    rejectedAt: iso(doc.rejectedAt),
    result:
      result && typeof result.ok === "boolean"
        ? { ok: result.ok, ...(typeof result.summary === "string" ? { summary: result.summary } : {}), ...(typeof result.error === "string" ? { error: result.error } : {}) }
        : null,
    flagsmithCalls: Array.isArray(doc.flagsmithCalls)
      ? (doc.flagsmithCalls as Doc[]).map((c) => ({
          method: String(c.method ?? ""),
          endpoint: String(c.endpoint ?? ""),
          status: num(c.status) ?? 0,
          ms: num(c.ms) ?? 0,
          at: iso(c.at) ?? "",
        }))
      : [],
    flagsmithCallsDropped: num(doc.flagsmithCallsDropped) ?? 0,
    flagsmithMs: num(doc.flagsmithMs),
    totalMs: num(doc.totalMs),
    followsId: doc.followsId ? String(doc.followsId) : null,
    createdAt: iso(doc.createdAt) ?? "",
  };
}

/** The Mongo filter for this user's row for this card (see sameCard). Null when an id is not an ObjectId. */
function cardFilter(click: CardClick, isId: (v: unknown) => boolean): Doc | null {
  if (!isId(click.id) || !isId(click.userId) || !isId(click.deckId)) return null;
  return {
    _id: click.id,
    userId: click.userId,
    deckId: click.deckId,
    tool: click.tool,
    ...(click.winnerKey !== undefined ? { "args.winnerKey": click.winnerKey } : {}),
  };
}

export function createMongoAgentActivityStore(): AgentActivityStore {
  async function load() {
    const { connectDb } = await import("@/shared/lib/db");
    const mongoose = await import("mongoose");
    const models = await import("@/models");
    await connectDb();
    return { isId: mongoose.isValidObjectId, ObjectId: mongoose.Types.ObjectId, ...models };
  }
  const idOf = (doc: unknown): string | null => (doc && typeof doc === "object" && "_id" in doc ? String((doc as Doc)._id) : null);

  return {
    async propose(input) {
      const { AgentAction, isId } = await load();
      if (!isId(input.userId)) return null;
      const fields = {
        args: input.args,
        proposedAt: input.at,
        flagsmithCalls: [],
        ...(input.deckId && isId(input.deckId) ? { deckId: input.deckId } : {}),
      };
      if (!input.callId || !input.reuse) {
        return idOf(await AgentAction.create({ userId: input.userId, tool: input.tool, status: "proposed", ...(input.callId ? { callId: input.callId } : {}), ...fields }));
      }
      // The approval function runs again when the user answers: the same call keeps its one row.
      const doc = await AgentAction.findOneAndUpdate(
        { userId: input.userId, tool: input.tool, callId: input.callId, status: "proposed" },
        { $setOnInsert: fields },
        { upsert: true, returnDocument: "after", sort: { createdAt: -1 } },
      ).lean();
      return idOf(doc);
    },
    async reject(userId, where, at) {
      const { AgentAction, isId } = await load();
      if (!isId(userId)) return false;
      const update = { $set: { status: "rejected", rejectedAt: at } };
      if ("id" in where) {
        if (!isId(where.id)) return false;
        const res = await AgentAction.updateOne(
          { _id: where.id, userId, status: "proposed", ...(where.tools ? { tool: { $in: [...where.tools] } } : {}) },
          update,
        );
        return res.modifiedCount === 1;
      }
      const doc = await AgentAction.findOneAndUpdate({ userId, callId: where.callId, tool: where.tool, status: "proposed" }, update, { sort: { createdAt: -1 } }).lean();
      return !!doc;
    },
    async approveCall(input) {
      const { AgentAction, isId } = await load();
      if (!isId(input.userId)) return null;
      if (input.callId) {
        const doc = await AgentAction.findOneAndUpdate(
          { userId: input.userId, tool: input.tool, callId: input.callId, status: "proposed" },
          { $set: { status: "approved", approvedAt: input.at } },
          { returnDocument: "after", sort: { createdAt: -1 } },
        ).lean();
        if (doc) return idOf(doc);
      }
      return idOf(
        await AgentAction.create({
          userId: input.userId,
          tool: input.tool,
          ...(input.callId ? { callId: input.callId } : {}),
          ...(input.deckId && isId(input.deckId) ? { deckId: input.deckId } : {}),
          args: input.args,
          status: "approved",
          approvedAt: input.at,
          flagsmithCalls: [],
        }),
      );
    },
    async markRefused(input) {
      const { AgentAction, isId } = await load();
      if (!isId(input.userId) || !input.callId) return false;
      // Update only: on the first request no row exists yet, and nothing may be created here.
      const doc = await AgentAction.findOneAndUpdate(
        { userId: input.userId, tool: input.tool, callId: input.callId, status: "proposed" },
        { $set: { status: "approved", approvedAt: input.at, result: { ok: false, error: input.error }, flagsmithCalls: [], flagsmithCallsDropped: 0, flagsmithMs: 0 } },
        { sort: { createdAt: -1 } },
      ).lean();
      return !!doc;
    },
    async claim(input) {
      const { AgentAction, isId } = await load();
      const filter = cardFilter(input, isId);
      if (!filter) return null;
      const doc = await AgentAction.findOneAndUpdate({ ...filter, status: "proposed" }, { $set: { status: "approved", approvedAt: input.at } }, { returnDocument: "after" }).lean();
      return idOf(doc);
    },
    async followUp(input) {
      const { AgentAction, isId } = await load();
      const filter = cardFilter(input, isId);
      if (!filter) return null;
      const first = (await AgentAction.findOne({
        ...filter,
        $or: [{ status: "rejected" }, { status: "approved", "result.ok": { $ne: true } }],
      }).lean()) as unknown as Doc | null;
      if (!first) return null;
      return idOf(
        await AgentAction.create({
          userId: first.userId,
          tool: first.tool,
          deckId: first.deckId,
          args: first.args ?? {},
          status: "approved",
          approvedAt: input.at,
          followsId: first._id,
          flagsmithCalls: [],
        }),
      );
    },
    async finish(id, step) {
      const { AgentAction, isId } = await load();
      if (!isId(id)) return;
      await AgentAction.updateOne(
        { _id: id },
        {
          $set: {
            result: step.result,
            flagsmithCalls: step.flagsmithCalls.map((c) => ({ ...c, at: c.at ? new Date(c.at) : undefined })),
            flagsmithCallsDropped: step.flagsmithCallsDropped,
            flagsmithMs: step.flagsmithMs,
            totalMs: step.totalMs,
          },
        },
      );
    },
    async list(userId, limit) {
      const { AgentAction, isId } = await load();
      if (!isId(userId)) return [];
      const docs = (await AgentAction.find({ userId }).sort({ createdAt: -1 }).limit(limit).lean()) as unknown as Doc[];
      return docs.map(toRow);
    },
    async addWatcherRun(row) {
      const { WatcherRun } = await load();
      // Driver write: `errors` is a reserved Mongoose document name (see src/models).
      await WatcherRun.collection.insertOne({
        startedAt: new Date(row.startedAt),
        finishedAt: new Date(row.finishedAt),
        ms: row.ms,
        ...(row.decks !== undefined ? { decks: row.decks } : {}),
        checked: row.checked,
        decided: row.decided,
        errors: row.errors,
        failed: row.failed,
        createdAt: new Date(),
      });
    },
    async countWatcherRuns(since) {
      const { WatcherRun } = await load();
      return WatcherRun.countDocuments({ startedAt: { $gte: since } });
    },
    async firstWatcherRunAt() {
      const { WatcherRun } = await load();
      const first = (await WatcherRun.findOne({}).sort({ startedAt: 1 }).select("startedAt").lean()) as { startedAt?: Date | string } | null;
      const at = first?.startedAt ? new Date(first.startedAt) : null;
      return at && Number.isFinite(at.getTime()) ? at.toISOString() : null;
    },
    async countChecks(deckIds, since) {
      const { AssistantEvent, isId, ObjectId } = await load();
      const ids = deckIds.filter((id) => isId(id)).map((id) => new ObjectId(id));
      if (!ids.length) return { checks: 0, tests: 0 };
      const groups = (await AssistantEvent.aggregate([
        { $match: { deckId: { $in: ids }, type: "checked", createdAt: { $gte: since } } },
        { $group: { _id: "$deckId", n: { $sum: 1 } } },
      ])) as { _id: unknown; n: number }[];
      return { checks: groups.reduce((sum, g) => sum + g.n, 0), tests: groups.length };
    },
    async listShipEvents(deckIds) {
      const { AssistantEvent, isId, ObjectId } = await load();
      const ids = deckIds.filter((id) => isId(id)).map((id) => new ObjectId(id));
      if (!ids.length) return [];
      // Few rows per test: the watcher writes "decided" only when it raises an alert, and a ship or an undo one each.
      const docs = (await AssistantEvent.find({ deckId: { $in: ids }, type: { $in: [...SHIP_EVENT_TYPES] } }, { deckId: 1, type: 1, createdAt: 1 })
        .sort({ createdAt: 1 })
        .lean()) as unknown as Doc[];
      return docs.flatMap((d) => {
        const at = iso(d.createdAt);
        return at && isShipEventType(d.type) ? [{ deckId: String(d.deckId), type: d.type, at }] : [];
      });
    },
  };
}

let cached: AgentActivityStore | undefined;

/** The MongoDB store, or null when MONGODB_URI is not set (then nothing is logged). */
export function getAgentActivityStore(): AgentActivityStore | null {
  if (!process.env.MONGODB_URI) return null;
  cached ??= createMongoAgentActivityStore();
  return cached;
}
