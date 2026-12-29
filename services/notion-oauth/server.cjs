const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomBytes, createHash, createCipheriv, createDecipheriv, timingSafeEqual } = require("node:crypto");

const encoded = /^[A-Za-z0-9_-]{43}$/;
const ttl = 10 * 60_000;
const callbackPath = "/oauth/notion/callback";
const digest = value => createHash("sha256").update(value).digest("base64url");

function secureEqual(a, b) {
  return encoded.test(a) && encoded.test(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function configFromEnv(env = process.env) {
  const origin = new URL(env.NOTION_OAUTH_ORIGIN);
  const key = Buffer.from(env.NOTION_OAUTH_STORAGE_KEY || "", "base64");
  if (origin.protocol !== "https:" || origin.origin !== env.NOTION_OAUTH_ORIGIN || key.length !== 32
      || !env.NOTION_OAUTH_CLIENT_ID || !env.NOTION_OAUTH_CLIENT_SECRET || !path.isAbsolute(env.NOTION_OAUTH_STORE || "")) {
    throw new Error("Incomplete Notion OAuth server configuration");
  }
  return { origin: origin.origin, directory: env.NOTION_OAUTH_STORE, key,
    clientId: env.NOTION_OAUTH_CLIENT_ID, clientSecret: env.NOTION_OAUTH_CLIENT_SECRET };
}

function seal(value, key, state) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(state));
  const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
}

function unseal(value, key, state) {
  const data = Buffer.from(value, "base64");
  const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
  cipher.setAAD(Buffer.from(state));
  cipher.setAuthTag(data.subarray(12, 28));
  return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]));
}

async function readBody(req) {
  if (req.headers["content-type"] !== "application/json") return null;
  const parts = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 8192) return null;
    parts.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(parts)); } catch { return null; }
}

function createServer({ origin, directory, key, clientId, clientSecret, fetch = globalThis.fetch, now = Date.now }) {
  const redirectUri = origin + callbackPath;
  async function sweep() {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    const sessions = entries.filter(entry => entry.isDirectory() && encoded.test(entry.name));
    for (const entry of sessions) {
      const folder = path.join(directory, entry.name);
      const stats = await fs.stat(folder).catch(() => null);
      if (stats && now() - stats.birthtimeMs > ttl + 60_000) await fs.rm(folder, { force: true, recursive: true });
    }
    return sessions.length;
  }

  async function exchange(body) {
    const response = await fetch("https://api.notion.com/v1/oauth/token", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { Authorization: "Basic " + Buffer.from(clientId + ":" + clientSecret).toString("base64"),
        "Content-Type": "application/json", "Notion-Version": "2025-09-03" },
      body: JSON.stringify(body),
    });
    if (!response.ok) return { status: response.status >= 500 || response.status === 429 ? 503 : 401 };
    const result = await response.json();
    if (typeof result.access_token !== "string" || typeof result.bot_id !== "string") return { status: 503 };
    return { status: 200, tokens: { accessToken: result.access_token, refreshToken: result.refresh_token,
      workspaceId: result.workspace_id, workspace: result.workspace_name, botId: result.bot_id,
      account: result.owner?.user?.name } };
  }

  return http.createServer({ requestTimeout: 20_000 }, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
    function json(status, value = {}) {
      res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    }
    function message(status, value) {
      res.writeHead(status, { "Content-Type": "text/html; charset=utf-8" })
        .end("<!doctype html><html lang='zh-CN'><meta charset='utf-8'><title>Loop · Notion</title><p>" + value + "</p></html>");
    }
    try {
      const url = new URL(req.url, origin);
      if (req.method === "GET" && url.pathname === "/health") return json(200, { ok: true });
      if (req.method === "POST" && url.pathname === "/oauth/notion/start") {
        const body = await readBody(req);
        if (!encoded.test(body?.challenge || "")) return json(400);
        await fs.mkdir(directory, { recursive: true, mode: 0o700 });
        if (await sweep() >= 1000) return json(429);
        const state = randomBytes(32).toString("base64url");
        const folder = path.join(directory, state);
        await fs.mkdir(folder, { mode: 0o700 });
        await fs.writeFile(path.join(folder, "session"), JSON.stringify({ challenge: body.challenge, expires: now() + ttl }), { flag: "wx", mode: 0o600 });
        const authorize = new URL("https://api.notion.com/v1/oauth/authorize");
        authorize.search = new URLSearchParams({ client_id: clientId, response_type: "code", owner: "user", redirect_uri: redirectUri, state });
        return json(200, { state, authorize: authorize.href });
      }
      if (req.method === "POST" && url.pathname === "/oauth/notion/refresh") {
        const body = await readBody(req);
        if (typeof body?.refreshToken !== "string" || body.refreshToken.length > 2048 || !body.refreshToken) return json(400);
        const result = await exchange({ grant_type: "refresh_token", refresh_token: body.refreshToken });
        return json(result.status, result.tokens);
      }
      if (url.pathname !== callbackPath && url.pathname !== "/oauth/notion/result") return json(404);
      const body = req.method === "POST" ? await readBody(req) : null;
      if (url.pathname === callbackPath && (url.searchParams.getAll("state").length !== 1 || url.searchParams.getAll("code").length > 1)) return json(400);
      const state = body?.state || url.searchParams.get("state") || "";
      if (!encoded.test(state)) return json(400);
      const folder = path.join(directory, state);
      const session = await fs.readFile(path.join(folder, "session"), "utf8").then(JSON.parse).catch(() => null);
      if (!session || session.expires <= now()) return json(410);
      const resultPath = path.join(folder, "result");
      if (req.method === "GET" && url.pathname === callbackPath) {
        try {
          await fs.writeFile(path.join(folder, "used"), "", { flag: "wx", mode: 0o600 });
        } catch (error) {
          if (error.code === "EEXIST") return message(409, "此授权请求已处理，请返回 Loop。");
          throw error;
        }
        const code = url.searchParams.get("code");
        let result = { status: 403 };
        if (code && code.length <= 2048 && !url.searchParams.has("error")) {
          result = await exchange({ grant_type: "authorization_code", code, redirect_uri: redirectUri })
            .catch(() => ({ status: 503 }));
        }
        await fs.writeFile(resultPath + ".tmp", seal(result, key, state), { flag: "wx", mode: 0o600 });
        await fs.rename(resultPath + ".tmp", resultPath);
        return result.status === 200
          ? message(200, "已授权。请返回 Loop 选择同步页面。")
          : message(400, "授权未完成，请返回 Loop 重试。");
      }
      if (req.method === "POST" && url.pathname === "/oauth/notion/result") {
        if (!encoded.test(body?.verifier || "") || !secureEqual(digest(body.verifier), session.challenge)) return json(403);
        // Atomically claim a completed session. Even a concurrent request from
        // the same client must not redeem the same token pair again.
        const claimed = path.join(folder, "claimed");
        const encrypted = await fs.readFile(resultPath, "utf8").catch(error => {
          if (error.code !== "ENOENT") throw error;
          return "";
        });
        if (!encrypted) return json(202);
        try { await fs.writeFile(claimed, "", { flag: "wx", mode: 0o600 }); }
        catch (error) { if (error.code === "EEXIST") return json(410); throw error; }
        const result = unseal(encrypted, key, state);
        return json(result.status, result.tokens);
      }
      return json(405);
    } catch {
      if (!res.headersSent) json(503);
      else res.end();
    }
  });
}

if (require.main === module) {
  createServer(configFromEnv()).listen(Number(process.env.PORT || 3100), "0.0.0.0");
}

module.exports = { createServer, configFromEnv };
