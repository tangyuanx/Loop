const { createHash, randomBytes } = require("node:crypto");
const { syncError } = require("./error.cjs");

function oauthOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && url.origin === value && !url.username && !url.password) return url.origin;
  } catch { /* No configured product service. */ }
  return "";
}

function createOAuth(origin, { fetch = globalThis.fetch, openExternal }) {
  async function call(route, payload, signal) {
    if (!origin) throw syncError("NOTION_OAUTH_UNAVAILABLE");
    let response;
    try {
      response = await fetch(origin + "/oauth/notion/" + route, {
        method: "POST", redirect: "error", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
      });
    } catch {
      throw syncError(signal?.aborted ? "NOTION_INTERRUPTED" : "NOTION_NETWORK");
    }
    if (response.status === 202) return null;
    if (!response.ok) throw syncError({
      401: "NOTION_UNAUTHORIZED", 403: "NOTION_OAUTH_DENIED", 410: "NOTION_OAUTH_EXPIRED", 429: "NOTION_RATE_LIMITED",
    }[response.status] || "NOTION_NETWORK");
    return response.json().catch(() => { throw syncError("NOTION_INVALID_RESPONSE"); });
  }
  return {
    async begin(signal) {
      const verifier = randomBytes(32).toString("base64url");
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      const { state, authorize } = await call("start", { challenge }, signal);
      let url;
      try { url = new URL(authorize); } catch { throw syncError("NOTION_INVALID_RESPONSE"); }
      if (url.username || url.password || url.hash || url.searchParams.getAll("state").length !== 1
        || url.searchParams.getAll("redirect_uri").length !== 1 || url.origin !== "https://api.notion.com" || url.pathname !== "/v1/oauth/authorize"
        || !/^[A-Za-z0-9_-]{43}$/.test(state) || url.searchParams.get("state") !== state
        || url.searchParams.get("redirect_uri") !== origin + "/oauth/notion/callback") throw syncError("NOTION_INVALID_RESPONSE");
      signal?.throwIfAborted();
      await openExternal(url.href);
      return { state, verifier };
    },
    result: (session, signal) => call("result", session, signal),
    refresh: (refreshToken, signal) => call("refresh", { refreshToken }, signal),
  };
}
module.exports = { createOAuth, oauthOrigin };
