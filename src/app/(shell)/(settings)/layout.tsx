import { PageHeader } from "@/shared/shell/page-header";

const TABS = [
  { icon: "profile", label: "Profile", href: "/profile" },
  { icon: "appearance", label: "Appearance", href: "/appearance" },
  { icon: "plan", label: "Plan", href: "/settings/plan" },
  { icon: "agentActivity", label: "Agent activity", href: "/settings/agent-activity" },
] as const;

/** Settings: Profile, Appearance, Plan and Agent activity share one header with tabs. */
export default function SettingsLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <div>
      <PageHeader icon="settings" title="Settings" description="Manage your profile, colours, test plan and what Ask PitchSwipe did for you." tabs={TABS} tabsLabel="Settings sections" />
      {children}
    </div>
  );
}
