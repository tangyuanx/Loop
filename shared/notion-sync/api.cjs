const { setTimeout: sleep } = require("node:timers/promises");
const { syncError } = require("./error.cjs");

const VERSION = "2025-09-03";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function pageId(value) {
  let candidate = String(value || "").trim();
  if (candidate.startsWith("https://")) {
    try {
      const url = new URL(candidate);
      if (!/(^|\.)(notion\.so|notion\.site|notion\.com)$/.test(url.hostname) || url.username || url.password) return "";
      candidate = url.pathname.match(/([a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/?$/i)?.[1] || "";
    } catch {
      return "";
    }
  }
  if (/^[a-f0-9]{32}$/i.test(candidate)) candidate = candidate.replace(/^(........)(....)(....)(....)(............)$/, "$1-$2-$3-$4-$5");
  return uuid.test(candidate) ? candidate.toLowerCase() : "";
}

function title(parts) {
  return (parts || []).map(part => part.plain_text ?? part.text?.content ?? "").join("");
}

function rich(text) {
  const parts = [];
  let part = "";
  for (const character of String(text ?? "")) {
    if (part.length + character.length > 1800) {
      parts.push({ type: "text", text: { content: part } });
      part = "";
    }
    part += character;
  }
  if (part) parts.push({ type: "text", text: { content: part } });
  if (parts.length > 100) throw syncError("NOTION_REQUEST_SIZE");
  return parts;
}

function createNotionApi(token, { fetch = globalThis.fetch, base = "https://api.notion.com/v1", wait = sleep, spacing = 350, signal, onWait } = {}) {
  let nextRequest = 0;
  async function request(route, { method = "GET", body, retry = method === "GET", version = VERSION } = {}) {
    for (let attempt = 0; ; attempt++) {
      const delay = nextRequest - Date.now();
      if (delay > 0) await wait(delay, undefined, { signal });
      nextRequest = Date.now() + spacing;
      let response;
      try {
        response = await fetch(base + route, {
          method, redirect: "error", signal: signal
            ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
          headers: { Authorization: "Bearer " + token, "Notion-Version": version, "Content-Type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
      } catch {
        if (signal?.aborted) throw syncError("NOTION_INTERRUPTED");
        if (!retry || attempt >= 3) throw syncError("NOTION_NETWORK");
        await wait(350 * 2 ** attempt, undefined, { signal });
        continue;
      }
      if (response.ok) {
        try {
          return await response.json();
        } catch {
          if (attempt < 3 && retry) continue;
          throw syncError("NOTION_INVALID_RESPONSE");
        }
      }
      if (response.status === 429 || response.status === 529) {
        // A 5xx on a non-idempotent write does not prove it was rejected.
        if (response.status === 529 && !retry) throw syncError("NOTION_NETWORK");
        const problem = await response.json().catch(() => null);
        if ([problem?.code, problem?.additional_data?.rate_limit_reason].includes("public_api_request_blocked")) throw syncError("NOTION_REQUEST_BLOCKED");
        const header = response.headers.get("Retry-After");
        const seconds = Number(header);
        const delay = (seconds > 0 ? seconds * 1000 : Date.parse(header) - Date.now()) || 0;
        const retryAfterMs = Math.max(delay, 1000 * 2 ** attempt);
        if (attempt >= 4 || retryAfterMs > 60_000) throw Object.assign(syncError("NOTION_RATE_LIMITED"), { retryAfterMs });
        onWait?.(Date.now() + retryAfterMs);
        try { await wait(retryAfterMs, undefined, { signal }); } finally { onWait?.(null); }
        continue;
      }
      await response.body?.cancel().catch(() => {});
      if (response.status >= 500 && retry && attempt < 3) {
        await wait(350 * 2 ** attempt, undefined, { signal });
        continue;
      }
      const code = {
        401: "NOTION_UNAUTHORIZED", 403: "NOTION_FORBIDDEN", 404: "NOTION_NOT_FOUND",
        400: "NOTION_REQUEST_INVALID", 409: "NOTION_REMOTE_CHANGED", 429: "NOTION_RATE_LIMITED",
      }[response.status] || "NOTION_NETWORK";
      throw syncError(code);
    }
  }

  async function list(route, body, options) {
    const results = [];
    const cursors = new Set();
    let cursor;
    do {
      const separator = route.includes("?") ? "&" : "?";
      const response = body
        ? await request(route, { ...options, method: "POST", body: { ...body, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }, retry: true })
        : await request(route + separator + "page_size=100" + (cursor ? "&start_cursor=" + encodeURIComponent(cursor) : ""), options);
      if (!Array.isArray(response.results)) throw syncError("NOTION_INVALID_RESPONSE");
      if (response.request_status?.type === "incomplete") throw syncError("NOTION_QUERY_LIMIT");
      results.push(...response.results);
      cursor = response.has_more ? response.next_cursor : null;
      if (response.has_more && (!cursor || cursors.has(cursor))) throw syncError("NOTION_INVALID_RESPONSE");
      if (cursor) cursors.add(cursor);
    } while (cursor);
    return results;
  }
  return { request, list };
}

// Search cannot establish exhaustive access. Reject positively identified
// extra roots or an accessible ancestor, and pin all subsequent calls to the
// selected parent. Unknown ancestry is never reported as exclusive access.
async function checkPageScope(api, target) {
  const pages = (await api.list("/search", { filter: { value: "page", property: "object" } }))
    .filter(item => item.object === "page" && !item.archived && !item.in_trash);
  if (pages.some(item => item.id !== target.id && (item.parent?.type === "workspace" ||
    item.id === target.parent?.page_id))) throw syncError("NOTION_EXCESS_ACCESS");
}

module.exports = { VERSION, createNotionApi, checkPageScope, pageId, rich, title };
