// Run: npm test -- flagsmith
// The Flagsmith call recorder behind the agent audit log: it notes calls only inside its scope, redacts keys, and never
// throws or changes a call. Fake HTTP only: no network.
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createFlagsmith, FlagsmithApiError, type HttpClient, type HttpRequest } from "../index";
import { MAX_RECORDED_CALLS, isKeyLike, redactEndpoint, redactText, runWithFlagsmithRecorder, timeFlagsmithCall } from "../server/recorder";

const CONFIG = {
  apiUrl: "https://flagsmith.test",
  eventsUrl: "https://events.flagsmith.test",
  adminKey: "admin-secret-key",
  authScheme: "Api-Key",
  projectId: "7",
  environmentKey: "Abc123EnvKeyXyz789Qrs",
};

/** A fake Flagsmith: answers every request with `status` and records what it was sent. */
function fakeHttp(status = 200, json: unknown = {}) {
  const seen: HttpRequest[] = [];
  const http: HttpClient = async (req) => {
    seen.push(req);
    return { status, json };
  };
  return { http, seen };
}

describe("runWithFlagsmithRecorder", () => {
  it("records the admin's calls only inside its scope, with the environment key redacted", async () => {
    const { http, seen } = fakeHttp(200, {});
    const { admin } = createFlagsmith({ config: CONFIG, http });
    await admin.startExperiment("41"); // outside: nothing is recorded anywhere
    const rec = await runWithFlagsmithRecorder(() => admin.startExperiment("42"));
    await admin.startExperiment("43");
    assert.equal(rec.ok, true);
    assert.equal(rec.calls.length, 1, "only the call made inside the scope");
    assert.equal(rec.dropped, 0);
    const [call] = rec.calls;
    assert.equal(call.method, "POST");
    assert.equal(call.endpoint, "/api/v1/environments/{e}/experiments/42/start/");
    assert.equal(call.status, 200);
    assert.ok(Number.isInteger(call.ms) && call.ms >= 0);
    assert.ok(!Number.isNaN(Date.parse(call.at)));
    assert.ok(!JSON.stringify(rec.calls).includes(CONFIG.environmentKey), "the key never reaches the record");
    // The requests Flagsmith received are the same with or without a recorder.
    assert.equal(seen.length, 3);
    assert.deepEqual(seen[1].headers, seen[0].headers);
    assert.equal(seen[1].url, "https://flagsmith.test/api/v1/environments/Abc123EnvKeyXyz789Qrs/experiments/42/start/");
  });

  it("records the client's calls (flags and events) without the origin or the key", async () => {
    const { http } = fakeHttp(202, { accepted: 1, rejected: [] });
    const { client } = createFlagsmith({ config: CONFIG, http });
    const rec = await runWithFlagsmithRecorder(async () => {
      await client.trackEvent({ deckId: "d1", swiperGuid: "g1", flagName: "deck_x", event: "reward_claim", source: "feed", counted: true });
      return "done";
    });
    assert.deepEqual(rec.ok && rec.value, "done");
    assert.deepEqual(rec.calls.map((c) => [c.method, c.endpoint, c.status]), [["POST", "/v1/events", 202]]);
  });

  it("keeps two scopes running at the same time apart", async () => {
    const { http } = fakeHttp();
    const { admin } = createFlagsmith({ config: CONFIG, http });
    const tick = () => new Promise((r) => setTimeout(r, 5));
    const [a, b] = await Promise.all([
      runWithFlagsmithRecorder(async () => {
        await admin.startExperiment("1");
        await tick();
        await admin.startExperiment("2");
      }),
      runWithFlagsmithRecorder(async () => {
        await tick();
        await admin.startExperiment("3");
      }),
    ]);
    assert.deepEqual(a.calls.map((c) => c.endpoint.split("/")[6]), ["1", "2"]);
    assert.deepEqual(b.calls.map((c) => c.endpoint.split("/")[6]), ["3"]);
  });

  it("hands back exactly the error the function threw, with the calls made before it", async () => {
    const { http } = fakeHttp(400, { detail: "nope" });
    const { admin } = createFlagsmith({ config: CONFIG, http });
    const rec = await runWithFlagsmithRecorder(() => admin.startExperiment("9"));
    assert.equal(rec.ok, false);
    assert.ok(!rec.ok && rec.error instanceof FlagsmithApiError, "the admin's own error, unchanged");
    assert.deepEqual(rec.calls.map((c) => c.status), [400], "a refused call is recorded with Flagsmith's status");
    const thrown = new Error("boom");
    const bad = await runWithFlagsmithRecorder(() => {
      throw thrown;
    });
    assert.equal(!bad.ok && bad.error, thrown);
  });
});

describe("timeFlagsmithCall never changes a call", () => {
  it("outside a scope it is the call itself: same value, nothing noted", async () => {
    const response = { status: 201, json: { id: 1 } };
    assert.equal(await timeFlagsmithCall("GET", "/x", async () => response), response);
  });

  it("inside a scope it returns the same object and rethrows the same error, noting status 0 when nothing came back", async () => {
    const response = { status: 204, json: null };
    const network = new TypeError("fetch failed");
    const rec = await runWithFlagsmithRecorder(async () => {
      assert.equal(await timeFlagsmithCall("GET", "/api/v1/flags/", async () => response), response);
      await assert.rejects(
        timeFlagsmithCall("POST", "/api/v1/identities/", async () => {
          throw network;
        }),
        (e) => e === network,
      );
      // An odd response shape or endpoint is passed through and still noted.
      const odd = await timeFlagsmithCall("get", { not: "a string" }, async () => "plain" as unknown as { status: number });
      assert.equal(odd, "plain");
    });
    assert.equal(rec.ok, true);
    assert.deepEqual(rec.calls.map((c) => [c.method, c.status]), [["GET", 204], ["POST", 0], ["GET", 0]]);
    assert.equal(rec.calls[2].endpoint, "[object Object]");
  });

  it("stops listing after the cap but keeps making the calls, and counts the ones it did not list", async () => {
    let made = 0;
    const rec = await runWithFlagsmithRecorder(async () => {
      for (let i = 0; i < MAX_RECORDED_CALLS + 5; i++) await timeFlagsmithCall("GET", "/x", async () => (made++, { status: 200 }));
    });
    assert.equal(made, MAX_RECORDED_CALLS + 5);
    assert.equal(rec.calls.length, MAX_RECORDED_CALLS);
    assert.equal(rec.dropped, 5, "nothing is lost without a trace");
    const failed = await runWithFlagsmithRecorder(async () => {
      for (let i = 0; i < MAX_RECORDED_CALLS + 2; i++) await timeFlagsmithCall("GET", "/x", async () => ({ status: 200 }));
      throw new Error("after the calls");
    });
    assert.deepEqual([failed.ok, failed.calls.length, failed.dropped], [false, MAX_RECORDED_CALLS, 2], "also when the function throws");
  });
});

describe("redactEndpoint", () => {
  it("replaces the environment key, key-like segments and values, and exact secrets", () => {
    assert.equal(redactEndpoint("/api/v1/environments/anything/featurestates/12/"), "/api/v1/environments/{e}/featurestates/12/");
    assert.equal(redactEndpoint("https://events.flagsmith.test/v1/events"), "/v1/events");
    assert.equal(redactEndpoint("/api/v1/identities/ser.abcdefghijkl/"), "/api/v1/identities/{key}/");
    assert.equal(redactEndpoint("/api/v1/x/?key=short&q=reward_claim&id=Zx9Qw8Er7Ty6Ui5Op4As"), "/api/v1/x/?key={key}&q=reward_claim&id={key}");
    assert.equal(redactEndpoint("/a/my-secret-value/b", ["my-secret-value"]), "/a/{key}/b");
    assert.equal(redactEndpoint("/a#frag"), "/a");
  });

  it("keeps numeric ids, flag names and ordinary words readable", () => {
    assert.equal(
      redactEndpoint("/api/v1/projects/7/features/?search=deck_voice-khata-headline-2&page_size=100"),
      "/api/v1/projects/7/features/?search=deck_voice-khata-headline-2&page_size=100",
    );
    assert.equal(isKeyLike("12345678901234567890123"), false, "a long number is an id, not a key");
    assert.equal(isKeyLike("featurestates"), false);
    assert.equal(isKeyLike("6745a1b2c3d4e5f6a7b8c9d0"), true, "a 24-character hex string looks like a key and is hidden");
  });

  it("redactText: an error message keeps its words but not the environment key or a key-like word", () => {
    const error = new FlagsmithApiError("GET", "/api/v1/environments/ENVKEY123abc456def789/featurestates/?feature=5", 500, null);
    const text = redactText(error.message);
    assert.equal(text, "Flagsmith GET /api/v1/environments/{e}/featurestates/?feature=5 failed with HTTP 500");
    assert.equal(redactText("Bad key ser.abcdefghijkl, try Abc123EnvKeyXyz789Qrs."), "Bad key {key}, try {key}.");
    assert.equal(redactText("admin-secret-key was refused", [CONFIG.adminKey]), "{key} was refused");
    assert.equal(redactText("The test is no longer decided, so nothing was shipped."), "The test is no longer decided, so nothing was shipped.");
    assert.equal(redactText("deck_voice-khata-headline-2 and 12345678901234567890123 stay"), "deck_voice-khata-headline-2 and 12345678901234567890123 stay");
    assert.equal(redactText(undefined), "");
    const hostile = { toString: () => { throw new Error("no"); } };
    assert.equal(redactText(hostile), "{redacted}");
  });

  it("caps the length and never throws", () => {
    assert.equal(redactEndpoint(`/${"a".repeat(500)}`).length, 200);
    assert.equal(redactEndpoint(undefined), "");
    assert.equal(redactEndpoint(null), "");
    const hostile = { toString: () => { throw new Error("no"); } };
    assert.equal(redactEndpoint(hostile), "{redacted}");
  });
});
