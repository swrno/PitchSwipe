/**
 * The agent's switches (server only): two Flagsmith platform flags, read through the app's own Flagsmith client
 * (getPlatformFlags, the same read GET /api/flags makes).
 *  - agent_write_actions off: Ask PitchSwipe is read-only. No action tool is registered and no ship or undo proposal.
 *  - agent_ship_proposals off: no propose_ship / propose_undo. The other actions stay.
 * Fail closed: an error, a timeout or no Flagsmith config turns BOTH off. A good read is cached for a minute (like
 * paid_swiping); a failed one for ten seconds only, so the assistant comes back soon after Flagsmith does.
 * An action's re-read right before it runs asks for a fresh read ({ fresh: true }): it skips a cached good read, so
 * turning write actions off stops the next approved write at once, not a minute later.
 * The switches only take tools away from the agent. Nothing here ships, undoes or writes a flag.
 */
import { isNotConfigured } from "@/features/flagsmith/errors";
import type { PlatformFlags } from "@/features/flagsmith/server/client";

export interface AgentFlags {
  /** agent_write_actions: the action tools, and (with shipProposals) the propose tools. */
  writeActions: boolean;
  /** agent_ship_proposals: propose_ship / propose_undo. They also need writeActions. */
  shipProposals: boolean;
  /** "flagsmith" when Flagsmith answered; otherwise why both are off. */
  reason: "flagsmith" | "not-configured" | "timeout" | "error";
}

/** What every caller gets when the flags cannot be read. */
export const AGENT_FLAGS_OFF: AgentFlags = { writeActions: false, shipProposals: false, reason: "error" };

/** The refusal an action gets when write actions are off (also the approval's denial reason). */
export const WRITE_ACTIONS_OFF = "Write actions are switched off (read-only mode).";
/** The refusal a proposal gets when proposals are off but write actions are on. */
export const SHIP_PROPOSALS_OFF = "Ship and undo proposals are switched off.";

export const AGENT_FLAGS_TTL_MS = 60_000;
export const AGENT_FLAGS_FAIL_TTL_MS = 10_000;
export const AGENT_FLAGS_TIMEOUT_MS = 3_000;

/** True only when both switches are on: a proposal is a write-adjacent tool, so it needs write actions too. */
export const proposalsOn = (flags: AgentFlags): boolean => flags.writeActions && flags.shipProposals;

/** Why a proposal cannot run right now, or null when it can. */
export function proposalsOffReason(flags: AgentFlags): string | null {
  if (!flags.writeActions) return WRITE_ACTIONS_OFF;
  if (!flags.shipProposals) return SHIP_PROPOSALS_OFF;
  return null;
}

class AgentFlagsTimeout extends Error {
  constructor(ms: number) {
    super(`Flagsmith did not answer within ${ms} ms`);
    this.name = "AgentFlagsTimeout";
  }
}

export interface AgentFlagsReadOptions {
  /** Skip a cached good read and ask Flagsmith now (a read already in flight is shared; a failure is still off). */
  fresh?: boolean;
}

/** Reads the agent switches. Never throws: anything but Flagsmith's answer is both off. */
export type AgentFlagsReader = (options?: AgentFlagsReadOptions) => Promise<AgentFlags>;

export interface AgentFlagsDeps {
  /** The platform flags read. Default: the app's Flagsmith client. */
  read?: () => Promise<Pick<PlatformFlags, "agent_write_actions" | "agent_ship_proposals">>;
  now?: () => number;
  timeoutMs?: number;
  ttlMs?: number;
  failTtlMs?: number;
}

const appRead: NonNullable<AgentFlagsDeps["read"]> = async () => (await import("@/features/flagsmith")).getPlatformFlags();

async function readOnce(read: NonNullable<AgentFlagsDeps["read"]>, timeoutMs: number): Promise<AgentFlags> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new AgentFlagsTimeout(timeoutMs)), timeoutMs);
    });
    const flags = await Promise.race([read(), timeout]);
    // Only a literal true turns a switch on (parsePlatformFlags already maps a missing flag to false).
    return { writeActions: flags?.agent_write_actions === true, shipProposals: flags?.agent_ship_proposals === true, reason: "flagsmith" };
  } catch (error) {
    const reason: AgentFlags["reason"] = isNotConfigured(error) ? "not-configured" : error instanceof AgentFlagsTimeout ? "timeout" : "error";
    if (reason !== "not-configured") console.warn("ask: agent flags unreadable, write actions off", reason, error instanceof Error ? error.message : "");
    return { ...AGENT_FLAGS_OFF, reason };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** A cached reader of the agent switches. Tests build their own; the app uses getAgentFlags. */
export function createAgentFlagsReader(deps: AgentFlagsDeps = {}): AgentFlagsReader {
  const read = deps.read ?? appRead;
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? AGENT_FLAGS_TIMEOUT_MS;
  const ttlMs = deps.ttlMs ?? AGENT_FLAGS_TTL_MS;
  const failTtlMs = deps.failTtlMs ?? AGENT_FLAGS_FAIL_TTL_MS;
  let cached: { value: AgentFlags; until: number } | undefined;
  let pending: Promise<AgentFlags> | undefined;
  return (options = {}) => {
    // A fresh read skips only a cached good read: a cached failure is already off, and is not retried any sooner.
    const usable = cached && now() < cached.until && !(options.fresh && cached.value.reason === "flagsmith");
    if (cached && usable) return Promise.resolve(cached.value);
    // One read at a time: requests that arrive while it runs share it.
    pending ??= readOnce(read, timeoutMs)
      .then((value) => {
        cached = { value, until: now() + (value.reason === "flagsmith" ? ttlMs : failTtlMs) };
        return value;
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  };
}

/** The app's reader: Flagsmith's platform flags through the shared client, cached per server instance. */
export const getAgentFlags: AgentFlagsReader = createAgentFlagsReader();
