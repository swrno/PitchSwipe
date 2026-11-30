// scripts/flagsmith-agent-flags.mjs: argument parsing, dry run by default, create-if-missing (on), --set, no keys printed.
// A fake admin only: no network. The admin methods themselves are tested against the fake Flagsmith in the flagsmith suite.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { AGENT_FLAGS, parseArgs, runAgentFlags, safeText } from "../flagsmith-agent-flags.mjs";

const SECRET_ADMIN = "admin-secret-123";
const SECRET_ENV = "ENVKEY456";

/** Fake FlagsmithAdmin: features by name, with a log of every write. */
function fakeAdmin(features = {}) {
  const db = structuredClone(features);
  const writes = [];
  let seq = 10;
  return {
    db,
    writes,
    async getBooleanFeature(name) {
      const f = db[name];
      return f ? { name, featureId: f.id, type: f.type ?? "STANDARD", archived: f.archived === true, enabled: f.enabled } : null;
    },
    async createBooleanFeature(name, options) {
      writes.push(["create", name, options]);
      db[name] = { id: ++seq, type: "STANDARD", enabled: options.defaultEnabled === true };
      return this.getBooleanFeature(name);
    },
    async setFeatureEnabled(name, enabled) {
      writes.push(["set", name, enabled]);
      db[name].enabled = enabled;
      return this.getBooleanFeature(name);
    },
  };
}

async function run(admin, opts) {
  const lines = [];
  const ok = await runAgentFlags({ admin, log: (l) => lines.push(l), secrets: [SECRET_ADMIN, SECRET_ENV], ...opts });
  return { ok, lines, text: lines.join("\n") };
}

describe("parseArgs", () => {
  it("is a dry run unless --yes, and takes --set name=on|off in both forms", () => {
    assert.deepEqual(parseArgs([]), { yes: false, set: {} });
    assert.deepEqual(parseArgs(["--yes"]), { yes: true, set: {} });
    assert.deepEqual(parseArgs(["--set", "agent_write_actions=off", "--set=agent_ship_proposals=on", "--yes"]), {
      yes: true,
      set: { agent_write_actions: false, agent_ship_proposals: true },
    });
  });

  it("refuses other flags, other values and unknown arguments", () => {
    for (const argv of [["--set", "paid_swiping=off"], ["--set", "agent_write_actions=maybe"], ["--set"], ["--force"], ["agent_write_actions=off"]]) {
      assert.ok(parseArgs(argv).error, argv.join(" "));
    }
    assert.deepEqual(parseArgs(["--help"]), { help: true });
  });
});

describe("runAgentFlags", () => {
  it("dry run: reads only and says what it would do", async () => {
    const admin = fakeAdmin({ agent_write_actions: { id: 1, enabled: true } });
    const { ok, text } = await run(admin, { yes: false, set: { agent_write_actions: false } });
    assert.equal(ok, true);
    assert.deepEqual(admin.writes, []);
    assert.match(text, /OK\s+agent_write_actions: exists, on in this environment/);
    assert.match(text, /WOULD\s+agent_write_actions: turn off \(now on\)/);
    assert.match(text, /WOULD\s+agent_ship_proposals: create it \(on in every environment\)/);
  });

  it("--yes creates only the missing flags, enabled, and leaves existing ones as they are", async () => {
    const admin = fakeAdmin({ agent_write_actions: { id: 1, enabled: false } });
    const { ok, text } = await run(admin, { yes: true });
    assert.equal(ok, true);
    assert.deepEqual(admin.writes.map((w) => w.slice(0, 2)), [["create", "agent_ship_proposals"]]);
    assert.equal(admin.writes[0][2].defaultEnabled, true);
    assert.equal(admin.db.agent_ship_proposals.enabled, true);
    assert.equal(admin.db.agent_write_actions.enabled, false, "an existing flag is never switched without --set");
    assert.match(text, /DONE\s+agent_ship_proposals: created, on in this environment/);
    assert.deepEqual(AGENT_FLAGS.map((f) => f.name), ["agent_write_actions", "agent_ship_proposals"]);
  });

  it("--set flips the environment state, and skips a flag already in that state", async () => {
    const admin = fakeAdmin({ agent_write_actions: { id: 1, enabled: true }, agent_ship_proposals: { id: 2, enabled: false } });
    const { ok, text } = await run(admin, { yes: true, set: { agent_write_actions: false, agent_ship_proposals: false } });
    assert.equal(ok, true);
    assert.deepEqual(admin.writes, [["set", "agent_write_actions", false]]);
    assert.match(text, /DONE\s+agent_write_actions: turned off/);
    // And back on, for the end of the live demo.
    await run(admin, { yes: true, set: { agent_write_actions: true } });
    assert.equal(admin.db.agent_write_actions.enabled, true);
  });

  it("a created flag that came back off is turned on, unless --set asks for off", async () => {
    const admin = fakeAdmin();
    admin.createBooleanFeature = async function (name, options) {
      admin.writes.push(["create", name, options]);
      admin.db[name] = { id: 5, type: "STANDARD", enabled: false };
      return this.getBooleanFeature(name);
    };
    await run(admin, { yes: true, set: { agent_ship_proposals: false } });
    assert.equal(admin.db.agent_write_actions.enabled, true);
    assert.equal(admin.db.agent_ship_proposals.enabled, false);
  });

  it("refuses an archived or multivariate feature and reports failures without printing keys", async () => {
    const admin = fakeAdmin({ agent_write_actions: { id: 1, enabled: true, archived: true }, agent_ship_proposals: { id: 2, enabled: true, type: "MULTIVARIATE" } });
    const { ok, text } = await run(admin, { yes: true, set: { agent_write_actions: false, agent_ship_proposals: false } });
    assert.equal(ok, false);
    assert.deepEqual(admin.writes, []);
    assert.match(text, /FAIL\s+agent_write_actions: archived/);
    assert.match(text, /FAIL\s+agent_ship_proposals: is a multivariate flag/);

    const leaky = fakeAdmin();
    leaky.getBooleanFeature = async () => {
      throw new Error(`Flagsmith GET /api/v1/environments/${SECRET_ENV}/featurestates/ failed with HTTP 403 (key ${SECRET_ADMIN})`);
    };
    const failed = await run(leaky, {
      yes: true,
      readApp: async () => {
        throw new Error(`bad key ${SECRET_ENV}`);
      },
    });
    assert.equal(failed.ok, false);
    assert.match(failed.text, /HTTP 403/);
    assert.ok(!failed.text.includes(SECRET_ENV) && !failed.text.includes(SECRET_ADMIN), "no key in the output");
    assert.equal(safeText(new Error(`x ${SECRET_ADMIN} y`), [SECRET_ADMIN, undefined]), "x <redacted> y");
  });

  it("prints the app's own read of the switches at the end", async () => {
    const admin = fakeAdmin({ agent_write_actions: { id: 1, enabled: true }, agent_ship_proposals: { id: 2, enabled: true } });
    const { text } = await run(admin, { yes: false, readApp: async () => ({ agent_write_actions: true, agent_ship_proposals: false }) });
    assert.match(text, /INFO\s+the app's read \(\/api\/v1\/flags\/\): agent_write_actions on, agent_ship_proposals off/);
  });
});
