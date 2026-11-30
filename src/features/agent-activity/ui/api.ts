/** Browser-side read of the Agent activity page (client-safe, no server imports). */
import type { AgentActivityView } from "../types";

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export const AGENT_ACTIVITY_URL = "/api/agent-actions";

/** GET /api/agent-actions with the caller's sign-in. Throws the route's own message on an error. */
export async function fetchAgentActivity(fetcher: Fetcher): Promise<AgentActivityView> {
  const res = await fetcher(AGENT_ACTIVITY_URL);
  const data = (await res.json().catch(() => null)) as (AgentActivityView & { error?: unknown }) | null;
  if (!res.ok || !data) throw new Error(typeof data?.error === "string" ? data.error : "Could not load the agent activity.");
  return data;
}
