// Run: npm test -- auth
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { cachedUserKey, sessionFromRecords, sessionFromStoredUser } from "../cached-session";

const NOW = Date.parse("2026-11-29T10:00:00Z");
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (claims: Record<string, unknown>) => `${b64({ alg: "RS256" })}.${b64(claims)}.sig`;
const stored = (claims: Record<string, unknown>, uid = "uid-1") => ({ uid, stsTokenManager: { accessToken: jwt(claims) } });

describe("cached Firebase session", () => {
  it("reads the uid and token of a still-valid saved user", () => {
    const exp = Math.floor(NOW / 1000) + 1800;
    const session = sessionFromStoredUser(stored({ user_id: "uid-1", exp }), NOW);
    assert.equal(session?.uid, "uid-1");
    assert.equal(typeof session?.token, "string");
  });

  it("refuses an expired or nearly expired token, a uid mismatch and junk", () => {
    const soon = Math.floor(NOW / 1000) + 20;
    assert.equal(sessionFromStoredUser(stored({ user_id: "uid-1", exp: soon }), NOW), null);
    assert.equal(sessionFromStoredUser(stored({ user_id: "uid-1", exp: Math.floor(NOW / 1000) - 5 }), NOW), null);
    assert.equal(sessionFromStoredUser(stored({ user_id: "someone-else", exp: Math.floor(NOW / 1000) + 1800 }), NOW), null);
    assert.equal(sessionFromStoredUser({ uid: "uid-1", stsTokenManager: { accessToken: "nope" } }, NOW), null);
    assert.equal(sessionFromStoredUser(null, NOW), null);
  });

  it("finds the user under the SDK's key among the stored records", () => {
    const exp = Math.floor(NOW / 1000) + 1800;
    const records = [
      { fbase_key: "firebase:authUser:OTHER:[DEFAULT]", value: stored({ user_id: "x", exp }, "x") },
      { fbase_key: cachedUserKey("KEY"), value: stored({ sub: "uid-1", exp }) },
    ];
    assert.equal(sessionFromRecords(records, "KEY", NOW)?.uid, "uid-1");
    assert.equal(sessionFromRecords(records, "MISSING", NOW), null);
  });
});
