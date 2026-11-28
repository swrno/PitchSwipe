/**
 * The Firebase session the SDK saved in this browser, read without waiting for the SDK.
 *
 * On a hard load Firebase calls accounts:lookup before onAuthStateChanged fires, which can take seconds. The ID
 * token it saved is usable straight away (the API verifies it), so a screen can call the API with it in parallel and
 * then check, once sign-in settles, that the SDK agrees (same uid). Client only. Pure parsing is split out for tests.
 */

export interface CachedSession {
  uid: string;
  /** A Firebase ID token that is still valid for at least a minute. */
  token: string;
}

/** The keys the SDK stores its user under: `firebase:authUser:<apiKey>:[DEFAULT]`. */
export function cachedUserKey(apiKey: string): string {
  return `firebase:authUser:${apiKey}:[DEFAULT]`;
}

function base64UrlJson(part: string): Record<string, unknown> | null {
  try {
    const padded = part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "=");
    const text = typeof atob === "function" ? atob(padded) : Buffer.from(padded, "base64").toString("binary");
    const json = decodeURIComponent(
      Array.from(text, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`).join(""),
    );
    const parsed: unknown = JSON.parse(json);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** One stored value (the SDK's serialized user) to a session, or null when it is missing, malformed or about to expire. */
export function sessionFromStoredUser(value: unknown, nowMs: number, marginMs = 60_000): CachedSession | null {
  if (typeof value !== "object" || value === null) return null;
  const user = value as { uid?: unknown; stsTokenManager?: { accessToken?: unknown } };
  const token = user.stsTokenManager?.accessToken;
  if (typeof user.uid !== "string" || !user.uid || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const claims = base64UrlJson(parts[1]);
  if (!claims) return null;
  const exp = typeof claims.exp === "number" ? claims.exp * 1000 : 0;
  const tokenUid = claims.user_id ?? claims.sub;
  if (tokenUid !== user.uid || exp - marginMs <= nowMs) return null;
  return { uid: user.uid, token };
}

/** Records as the SDK's IndexedDB store holds them: `{ fbase_key, value }`. */
export function sessionFromRecords(records: readonly { fbase_key?: unknown; value?: unknown }[], apiKey: string, nowMs: number): CachedSession | null {
  const key = cachedUserKey(apiKey);
  const record = records.find((r) => r.fbase_key === key);
  return record ? sessionFromStoredUser(record.value, nowMs) : null;
}

function readIndexedDb(): Promise<{ fbase_key?: unknown; value?: unknown }[]> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve([]);
      const open = indexedDB.open("firebaseLocalStorageDb");
      // The database does not exist yet (nobody signed in here): do not create an empty one for the SDK to trip over.
      open.onupgradeneeded = () => open.transaction?.abort();
      open.onerror = () => resolve([]);
      open.onsuccess = () => {
        const db = open.result;
        try {
          if (!db.objectStoreNames.contains("firebaseLocalStorage")) {
            db.close();
            return resolve([]);
          }
          const request = db.transaction("firebaseLocalStorage", "readonly").objectStore("firebaseLocalStorage").getAll();
          request.onsuccess = () => {
            db.close();
            resolve(request.result as { fbase_key?: unknown; value?: unknown }[]);
          };
          request.onerror = () => {
            db.close();
            resolve([]);
          };
        } catch {
          db.close();
          resolve([]);
        }
      };
    } catch {
      resolve([]);
    }
  });
}

/** The saved session, or null (signed out, expired, storage blocked, or Firebase not configured). Never throws. */
export async function readCachedSession(apiKey: string | undefined, nowMs = Date.now()): Promise<CachedSession | null> {
  if (!apiKey || typeof window === "undefined") return null;
  try {
    const fromDb = sessionFromRecords(await readIndexedDb(), apiKey, nowMs);
    if (fromDb) return fromDb;
    const raw = window.localStorage.getItem(cachedUserKey(apiKey));
    return raw ? sessionFromStoredUser(JSON.parse(raw), nowMs) : null;
  } catch {
    return null;
  }
}
