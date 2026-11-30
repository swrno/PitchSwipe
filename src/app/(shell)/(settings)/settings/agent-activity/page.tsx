import type { Metadata } from "next";
import { SignInGate } from "@/shared/shell/sign-in-gate";
import { AgentActivityScreen } from "@/features/agent-activity/ui/agent-activity-screen";

export const metadata: Metadata = { title: "Agent activity" };
export const dynamic = "force-dynamic";

/**
 * Settings > Agent activity: what Ask PitchSwipe proposed for the signed-in founder, what they answered, and the
 * Flagsmith calls each approved step made. Signed-in founders with a verified email only; the API checks it again.
 */
export default function AgentActivityPage() {
  return (
    <SignInGate verified what="your agent activity">
      <AgentActivityScreen />
    </SignInGate>
  );
}
