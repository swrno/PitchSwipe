// The agent's platform flags in a REAL Flagsmith project: create them if missing, or switch them on or off.
//
//   node --env-file=.env --import ./scripts/register-ts.mjs scripts/flagsmith-agent-flags.mjs                    dry run
//   node --env-file=.env --import ./scripts/register-ts.mjs scripts/flagsmith-agent-flags.mjs --yes              create missing (on)
//   node --env-file=.env --import ./scripts/register-ts.mjs scripts/flagsmith-agent-flags.mjs --set agent_write_actions=off --yes
//
// Needs FLAGSMITH_ADMIN_API_KEY, FLAGSMITH_PROJECT_ID, NEXT_PUBLIC_FLAGSMITH_ENV_KEY; optional FLAGSMITH_API_URL,
// FLAGSMITH_ADMIN_AUTH_SCHEME (see .env.example).
//
// Without --yes it only reads, and prints what it would do. With --yes it writes, and only this:
//  - the standard (on/off) features `agent_write_actions` and `agent_ship_proposals`, ONLY when the project has no
//    feature with that name. They are created enabled (default_enabled), so Ask PitchSwipe keeps its actions;
//  - with `--set <name>=on|off` (repeatable): that feature's enabled state in THIS environment (the one
//    NEXT_PUBLIC_FLAGSMITH_ENV_KEY names).
// It touches no other feature and refuses a multivariate (deck) flag or an archived one. It prints flag names and
// on/off states, never a key. The app caches a good read of these flags for up to a minute, so a switch reaches the
// chat within about a minute.
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createFlagsmith, isAdminConfigured, loadConfig } from "../src/features/flagsmith/index.ts";

/** The two switches, in the order they are reported. */
export const AGENT_FLAGS = [
  {
    name: "agent_write_actions",
    description: "Ask PitchSwipe: write actions (create, update, publish, archive, team, website) and ship or undo proposals. Off: read-only chat.",
  },
  {
    name: "agent_ship_proposals",
    description: "Ask PitchSwipe: propose_ship and propose_undo approval cards. Off: no proposals; the other actions stay.",
  },
];
const NAMES = AGENT_FLAGS.map((f) => f.name);

export const USAGE = [
  "Usage: node --env-file=.env --import ./scripts/register-ts.mjs scripts/flagsmith-agent-flags.mjs [--set <flag>=on|off]... [--yes]",
  `  <flag>: ${NAMES.join(" or ")}`,
  "  Without --yes nothing is written (dry run).",
].join("\n");

const onOff = (enabled) => (enabled ? "on" : "off");

/** argv -> { yes, set: { [flag]: boolean } }, or { help } / { error }. */
export function parseArgs(argv) {
  const out = { yes: false, set: {} };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--yes") out.yes = true;
    else if (arg === "--help" || arg === "-h") return { help: true };
    else if (arg === "--set" || arg.startsWith("--set=")) {
      const value = arg === "--set" ? argv[++i] : arg.slice("--set=".length);
      const match = /^([a-z_]+)=(on|off)$/.exec(value ?? "");
      if (!match || !NAMES.includes(match[1])) return { error: `--set takes ${NAMES.join(" or ")}=on|off` };
      out.set[match[1]] = match[2] === "on";
    } else return { error: `unknown argument ${JSON.stringify(arg)}` };
  }
  return out;
}

/** Error text with every secret removed (Flagsmith error paths carry the environment key). */
export function safeText(error, secrets = []) {
  let text = error instanceof Error ? error.message : String(error);
  for (const s of secrets) if (s) text = text.split(s).join("<redacted>");
  return text.slice(0, 300);
}

/**
 * Report each switch and, with `yes`, create it if missing (on) and apply `set`. `admin` needs getBooleanFeature,
 * createBooleanFeature and setFeatureEnabled (FlagsmithAdmin). `readApp` (optional) is the app's own read of the
 * platform flags, printed at the end. Returns true when every step went through.
 */
export async function runAgentFlags({ admin, yes, set = {}, log = console.log, secrets = [], readApp }) {
  const line = (verdict, text) => log(`${verdict.padEnd(6)} ${text}`);
  let ok = true;
  for (const flag of AGENT_FLAGS) {
    const wanted = set[flag.name];
    try {
      let state = await admin.getBooleanFeature(flag.name);
      if (state && (state.archived || state.type === "MULTIVARIATE")) {
        line("FAIL", `${flag.name}: ${state.archived ? "archived in Flagsmith; unarchive it in the dashboard first" : "is a multivariate flag, not on/off; left as it is"}`);
        ok = false;
        continue;
      }
      let created = false;
      if (!state) {
        if (!yes) {
          line("WOULD", `${flag.name}: create it (on in every environment)${wanted === false ? ", then turn it off here" : ""}`);
          continue;
        }
        state = await admin.createBooleanFeature(flag.name, { description: flag.description, defaultEnabled: true });
        created = true;
        line("DONE", `${flag.name}: created, ${onOff(state.enabled)} in this environment`);
      } else {
        line("OK", `${flag.name}: exists, ${onOff(state.enabled)} in this environment`);
      }
      // A flag created just now must end up on unless --set says otherwise.
      const target = wanted ?? (created ? true : undefined);
      if (target === undefined || target === state.enabled) continue;
      if (!yes) {
        line("WOULD", `${flag.name}: turn ${onOff(target)} (now ${onOff(state.enabled)})`);
        continue;
      }
      const after = await admin.setFeatureEnabled(flag.name, target);
      if (after.enabled === target) line("DONE", `${flag.name}: turned ${onOff(target)}`);
      else {
        line("FAIL", `${flag.name}: still ${onOff(after.enabled)} after the update`);
        ok = false;
      }
    } catch (error) {
      line("FAIL", `${flag.name}: ${safeText(error, secrets)}`);
      ok = false;
    }
  }
  if (readApp) {
    try {
      const flags = await readApp();
      line("INFO", `the app's read (/api/v1/flags/): ${NAMES.map((n) => `${n} ${onOff(flags[n] === true)}`).join(", ")}`);
    } catch (error) {
      line("INFO", `the app's read failed (${safeText(error, secrets)}): the chat treats that as both off`);
    }
  }
  return ok;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args.error) {
    if (args.error) console.error(args.error);
    console.error(USAGE);
    process.exit(args.error ? 2 : 0);
  }
  const config = loadConfig();
  if (!isAdminConfigured(config)) {
    console.error("Set FLAGSMITH_ADMIN_API_KEY, FLAGSMITH_PROJECT_ID and NEXT_PUBLIC_FLAGSMITH_ENV_KEY (see .env.example). Nothing was read or written.");
    process.exit(1);
  }
  const { admin, client } = createFlagsmith({ config });
  console.log(args.yes ? `Writing to Flagsmith at ${new URL(config.apiUrl).host}.` : `Dry run against ${new URL(config.apiUrl).host}: reads only. Add --yes to apply.`);
  const ok = await runAgentFlags({
    admin,
    yes: args.yes,
    set: args.set,
    secrets: [config.adminKey, config.environmentKey],
    readApp: () => client.getPlatformFlags(),
  });
  process.exit(ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
