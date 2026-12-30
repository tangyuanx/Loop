const { createHash, randomBytes } = require("node:crypto");
const { VERSION } = require("./api.cjs");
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

const DEFAULT_REDIRECT_URI = "http://127.0.0.1:43821/oauth/notion/callback";
const OAUTH_TIMEOUT = 10 * 60_000;

function validateOAuthApp(value) {
  const trim = field => typeof field === "string" ? field.trim() : "";
  const clientId = trim(value?.clientId);
  const clientSecret = trim(value?.clientSecret);
  const redirectUri = trim(value?.redirectUri ?? DEFAULT_REDIRECT_URI);
  // The same URI is intercepted by Electron or served exclusively on IPv4 loopback.
  // Require its canonical spelling so URL normalization cannot change the target.
  let url;
  try { url = new URL(redirectUri); } catch { throw syncError("NOTION_OAUTH_APP_INVALID"); }
  if (!/^[\w.-]{1,256}$/.test(clientId) || !/^[!-~]{1,1024}$/.test(clientSecret)
    || url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !Number(url.port)
    || redirectUri !== url.origin + url.pathname || redirectUri.length > 1024) {
    throw syncError("NOTION_OAUTH_APP_INVALID");
  }
  return { clientId, clientSecret, redirectUri };
}

function createOAuthCallback(redirectUri, state) {
  let consumed = false;
  function matches(raw) {
    return typeof raw === "string" && raw.split("?", 1)[0] === redirectUri && !raw.includes("#");
  }
  function consume(raw) {
    if (consumed) throw syncError("NOTION_OAUTH_REPLAY");
    if (!matches(raw)) throw syncError("NOTION_INVALID_RESPONSE");
    const query = new URL(raw).searchParams;
    const codes = query.getAll("code");
    const errors = query.getAll("error");
    if (query.getAll("state").length !== 1 || query.get("state") !== state || !state
        || codes.length + errors.length !== 1 || !(codes[0] || errors[0])?.trim()) {
      throw syncError("NOTION_INVALID_RESPONSE");
    }
    consumed = true;
    if (errors.length) throw syncError(errors[0] === "access_denied" ? "NOTION_OAUTH_DENIED" : "NOTION_OAUTH_APP_INVALID");
    return codes[0];
  }
  return { redirectUri, matches, consume };
}

function createDirectOAuth({ clientId, clientSecret, redirectUri, fetch = globalThis.fetch,
  authorizeInWindow, authorizeInBrowser, base = "https://api.notion.com/v1" }) {
  const app = validateOAuthApp({ clientId, clientSecret, redirectUri });
  async function exchange(body, signal) {
    const refreshing = body.grant_type === "refresh_token";
    let response;
    try {
      response = await fetch(base + "/oauth/token", {
        method: "POST", redirect: "error", cache: "no-store", credentials: "omit",
        headers: {
          Authorization: "Basic " + Buffer.from(app.clientId + ":" + app.clientSecret).toString("base64"),
          "Content-Type": "application/json", "Notion-Version": VERSION, Accept: "application/json",
        },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
      });
    } catch {
      throw syncError(signal?.aborted ? "NOTION_INTERRUPTED" : "NOTION_NETWORK");
    }
    const result = await response.json().catch(() => null);
    if (!response.ok) {
      if (response.status === 429) throw syncError("NOTION_RATE_LIMITED");
      if (response.status === 403) throw syncError("NOTION_OAUTH_DENIED");
      if (result?.error === "invalid_grant") throw syncError(refreshing ? "NOTION_UNAUTHORIZED" : "NOTION_OAUTH_EXPIRED");
      if (result?.error === "invalid_client" || response.status === 401) throw syncError("NOTION_OAUTH_APP_INVALID");
      throw syncError(response.status === 400 ? "NOTION_OAUTH_APP_INVALID" : "NOTION_NETWORK");
    }
    if (![result?.access_token, result?.refresh_token, result?.workspace_id, result?.bot_id]
      .every(field => typeof field === "string" && field.trim())) throw syncError("NOTION_INVALID_RESPONSE");
    return { accessToken: result.access_token, refreshToken: result.refresh_token, workspaceId: result.workspace_id,
      workspace: result.workspace_name || "Notion", botId: result.bot_id, account: result.owner?.user?.name || "Notion",
      oauthMode: "direct", clientId: app.clientId };
  }
  return {
    async begin(signal, transport = "window") {
      const authorize = transport === "browser" ? authorizeInBrowser : authorizeInWindow;
      if (!authorize || !["browser", "window"].includes(transport)) throw syncError("NOTION_REQUEST_INVALID");
      signal?.throwIfAborted();
      const state = randomBytes(32).toString("base64url");
      const url = new URL(base + "/oauth/authorize");
      url.search = new URLSearchParams({ owner: "user", response_type: "code", client_id: app.clientId,
        redirect_uri: app.redirectUri, state });
      const callback = createOAuthCallback(app.redirectUri, state);
      const code = await authorize({ url: url.href, callback, signal });
      signal?.throwIfAborted();
      return exchange({ grant_type: "authorization_code", code, redirect_uri: app.redirectUri }, signal);
    },
    refresh: (refreshToken, signal) => exchange({ grant_type: "refresh_token", refresh_token: refreshToken }, signal),
  };
}

module.exports = { createOAuth, oauthOrigin, createDirectOAuth, validateOAuthApp, createOAuthCallback, DEFAULT_REDIRECT_URI, OAUTH_TIMEOUT };
