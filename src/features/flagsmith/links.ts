/**
 * Link from a Results page to the flag in the Flagsmith dashboard. Pure. Uses only ids that are not secret:
 * the project id and the environment's public client key (the dashboard's environment path segment).
 * Never the admin key. The experiment itself has no stable dashboard route we can rely on, so this opens
 * the flag's page; the experiment is listed there.
 */

export interface DashboardLinkInput {
  /** FLAGSMITH_API_URL (api.flagsmith.com for Cloud). Empty means Cloud. */
  apiUrl?: string;
  projectId?: string;
  /** The environment's public client key (NEXT_PUBLIC_FLAGSMITH_ENV_KEY). */
  environmentKey?: string;
  /** The flag's feature id, when known: opens that flag's panel. */
  featureId?: number;
}

/** Dashboard origin for an API URL: api.flagsmith.com -> app.flagsmith.com; a self-hosted API keeps its own origin. */
export function dashboardOrigin(apiUrl?: string): string {
  try {
    const url = new URL(apiUrl || "https://api.flagsmith.com");
    const host = url.hostname.toLowerCase();
    if (host === "flagsmith.com" || host.endsWith(".flagsmith.com")) return "https://app.flagsmith.com";
    return url.origin;
  } catch {
    return "https://app.flagsmith.com";
  }
}

/** The flag's dashboard URL, or null when the project or environment id is not configured. */
export function flagDashboardUrl(input: DashboardLinkInput): string | null {
  const project = input.projectId?.trim();
  const env = input.environmentKey?.trim();
  if (!project || !env) return null;
  const base = `${dashboardOrigin(input.apiUrl)}/project/${encodeURIComponent(project)}/environment/${encodeURIComponent(env)}/features`;
  return input.featureId !== undefined ? `${base}?feature=${encodeURIComponent(String(input.featureId))}` : base;
}
