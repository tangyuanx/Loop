const http = require("node:http");
const { syncError } = require("./error.cjs");
const { OAUTH_TIMEOUT } = require("./oauth.cjs");

function authorizeInBrowser({ url, callback, signal, openExternal, focus, timeout = OAUTH_TIMEOUT }) {
  return new Promise((resolve, reject) => {
    const target = new URL(callback.redirectUri);
    if (target.protocol !== "http:" || target.hostname !== "127.0.0.1" || !Number(target.port)) {
      return reject(syncError("NOTION_OAUTH_APP_INVALID"));
    }
    if (signal?.aborted) return reject(syncError("NOTION_OAUTH_CANCELLED"));
    let settled = false;
    const server = http.createServer({ requestTimeout: 5000, headersTimeout: 5000 }, (req, res) => {
      function page(status, text) {
        res.writeHead(status, {
          "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
        });
        res.end("<!doctype html><html lang='zh-CN'><meta charset='utf-8'><title>Loop · Notion</title><p>" + text + "</p></html>");
      }
      const raw = target.origin + req.url;
      if (req.method !== "GET" || req.headers.host !== target.host || !callback.matches(raw)) {
        return page(400, "回调地址无效，请返回 Loop 检查配置。");
      }
      let code, failure;
      try { code = callback.consume(raw); }
      catch (error) {
        if (error.code === "NOTION_OAUTH_REPLAY") return page(409, "此授权已处理，请返回 Loop。");
        if (error.code === "NOTION_INVALID_RESPONSE") return page(400, "授权请求无效，请返回 Loop 重试。");
        failure = error;
      }
      // The state is spent before any asynchronous work. Drain the response and
      // any already pipelined replays, then release the port without waiting for token exchange.
      res.once("finish", () => finish(failure, code));
      res.once("close", () => finish(failure, code));
      page(failure ? 403 : 200, failure ? "未完成授权，请返回 Loop。" : "已授权，请返回 Loop。可以关闭此页面。");
    });
    const timer = setTimeout(() => finish(syncError("NOTION_OAUTH_EXPIRED")), timeout);
    const cancel = () => finish(syncError("NOTION_OAUTH_CANCELLED"));
    function finish(error, code) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      server.close();
      server.closeAllConnections();
      if (error) reject(error);
      else {
        resolve(code);
        focus?.();
      }
    }
    signal?.addEventListener("abort", cancel, { once: true });
    server.on("error", error => finish(syncError(error.code === "EADDRINUSE" ? "NOTION_OAUTH_PORT_BUSY" : "NOTION_NETWORK")));
    server.listen(Number(target.port), "127.0.0.1", async () => {
      if (settled) return server.close();
      try { await openExternal(url); }
      catch { finish(syncError("NOTION_NETWORK")); }
    });
  });
}

module.exports = { authorizeInBrowser };
