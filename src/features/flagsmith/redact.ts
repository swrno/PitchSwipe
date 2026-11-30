/**
 * Redaction for text that is stored or shown (pure, safe in the browser): Flagsmith endpoints noted by the call
 * recorder (server/recorder.ts) and error text kept in the agent audit log (src/features/agent-activity). Admin paths
 * carry the environment key (/api/v1/environments/<key>/...), and FlagsmithApiError repeats the path in its message,
 * so neither is ever kept as it is. Nothing here throws.
 */

const MAX_ENDPOINT = 200;

/** True for a path segment or query value that looks like an API or environment key (never a number or a flag name). */
export function isKeyLike(value: string): boolean {
  if (!value) return false;
  if (/^ser\.\S+$/i.test(value)) return true;
  return /^[A-Za-z0-9]{20,}$/.test(value) && /[A-Za-z]/.test(value) && /\d/.test(value);
}

const decode = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

const withoutSecrets = (text: string, secrets: readonly (string | undefined)[]): string => {
  let out = text;
  for (const secret of secrets) if (secret && secret.length >= 4) out = out.split(secret).join("{key}");
  return out;
};

/**
 * An endpoint safe to store: no origin, the segment after `environments` replaced by {e}, any exact `secrets` value
 * and any key-like segment or query value replaced by {key}, at most 200 characters. Never throws.
 */
export function redactEndpoint(endpoint: unknown, secrets: readonly (string | undefined)[] = []): string {
  try {
    let text = withoutSecrets(String(endpoint ?? ""), secrets);
    text = text.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]+/i, "");
    const hash = text.indexOf("#");
    if (hash >= 0) text = text.slice(0, hash);
    const q = text.indexOf("?");
    const path = q >= 0 ? text.slice(0, q) : text;
    const query = q >= 0 ? text.slice(q + 1) : "";
    const parts = path.split("/");
    const safePath = parts.map((seg, i) => (i > 0 && parts[i - 1] === "environments" && seg ? "{e}" : isKeyLike(decode(seg)) ? "{key}" : seg)).join("/");
    const safeQuery = query
      .split("&")
      .filter(Boolean)
      .map((pair) => {
        const eq = pair.indexOf("=");
        if (eq < 0) return isKeyLike(decode(pair)) ? "{key}" : pair;
        const name = pair.slice(0, eq);
        const value = pair.slice(eq + 1);
        return /key|token|secret|auth/i.test(name) || isKeyLike(decode(value)) ? `${name}={key}` : pair;
      })
      .join("&");
    return (safeQuery ? `${safePath}?${safeQuery}` : safePath).slice(0, MAX_ENDPOINT);
  } catch {
    return "{redacted}";
  }
}

/**
 * Free text (an error message) safe to store: any exact `secrets` value and any key-like word become {key}, and the
 * segment after `/environments/` becomes {e}, the same rules as redactEndpoint. So "Flagsmith GET
 * /api/v1/environments/<key>/featurestates/ failed with HTTP 500" keeps everything but the key. Never throws.
 */
export function redactText(text: unknown, secrets: readonly (string | undefined)[] = []): string {
  try {
    return withoutSecrets(String(text ?? ""), secrets)
      .replace(/(\/environments\/)[^/\s?#&"'`]+/gi, "$1{e}")
      .replace(/\bser\.[A-Za-z0-9_-]+/gi, "{key}")
      .replace(/[A-Za-z0-9]{20,}/g, (word) => (isKeyLike(word) ? "{key}" : word));
  } catch {
    return "{redacted}";
  }
}
