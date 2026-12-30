const http = require("node:http");
const { createHash, randomBytes, randomUUID } = require("node:crypto");

function notionFixture({ pageSize = 2 } = {}) {
  const parentId = randomUUID();
  const otherParentId = randomUUID();
  const databaseId = randomUUID();
  const sourceId = randomUUID();
  const pages = new Map();
  const blocks = new Map();
  const views = new Map();
  const calls = [];
  const authorizations = new Map();
  const codes = new Map();
  const refreshTokens = new Set();
  const clientId = "fixture-client";
  const clientSecret = "fixture-secret";
  const timestamp = new Date(Date.UTC(2026, 0, 1));
  let database;
  let hook;
  let step = 0;
  const now = () => new Date(timestamp.getTime() + step++ * 1000).toISOString();
  const property = (type, value) => ({ type, [type]: value });
  const parents = new Map([[parentId, "Sandbox parent"], [otherParentId, "Sandbox alternate"]]);
  const parentPage = (id, name) => ({ object: "page", id, in_trash: false,
    properties: { Name: property("title", [{ plain_text: name }]) } });
  const freshPage = properties => ({ object: "page", id: randomUUID(), parent: { data_source_id: sourceId }, properties,
    created_time: now(), last_edited_time: now(), in_trash: false });
  function paginated(results, cursor) {
    const offset = Number(cursor || "0");
    const next = offset + pageSize;
    return { results: results.slice(offset, next), has_more: next < results.length,
      next_cursor: next < results.length ? String(next) : null };
  }
  const fixtures = {
    parentId, otherParentId, pages, blocks, views, calls, sourceId, databaseId, clientId, clientSecret,
    setHook(value) { hook = value; },
    update(id, properties) {
      const row = pages.get(id);
      Object.assign(row.properties, properties);
      row.last_edited_time = now();
    },
    trash(id, value) {
      const row = pages.get(id);
      row.in_trash = value;
      row.last_edited_time = now();
    },
    addPage(name, properties = {}) {
      const row = freshPage({ Name: property("title", [{ plain_text: name }]), ...properties });
      pages.set(row.id, row);
      return row;
    },
  };
  fixtures.start = async () => {
    const server = http.createServer(async (req, res) => {
      try {
        const url = new URL(req.url, "http://localhost");
        const route = url.pathname.replace(/^\/v1/, "");
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
        const method = req.method;
        const cursor = body.start_cursor || url.searchParams.get("start_cursor");
        const version = req.headers["notion-version"];
        calls.push({ method, route, ...(cursor ? { cursor } : {}), version });
        const send = (status, value, headers = {}) => res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(value));
        const handle = () => {
          if (route === "/oauth/authorize") {
            const params = url.searchParams;
            const state = params.get("state");
            const redirect = params.get("redirect_uri");
            if (method !== "GET" || !/^http:\/\/127\.0\.0\.1:\d+\//.test(redirect) || !state
              || params.get("owner") !== "user" || params.get("response_type") !== "code") return [400, {}];
            const location = new URL(redirect);
            location.searchParams.set("state", state);
            if (params.get("client_id") !== clientId) location.searchParams.set("error", "invalid_client");
            else {
              const code = randomBytes(24).toString("base64url");
              codes.set(code, redirect);
              location.searchParams.set("code", code);
            }
            return [302, {}, { Location: location.href, "Cache-Control": "no-store" }];
          }
          if (route === "/oauth/token") {
            if (method !== "POST" || version !== "2025-09-03") return [400, {}];
            if (req.headers.authorization !== "Basic " + Buffer.from(clientId + ":" + clientSecret).toString("base64")) {
              return [401, { error: "invalid_client" }];
            }
            const refreshing = body.grant_type === "refresh_token";
            if (refreshing) {
              if (!refreshTokens.delete(body.refresh_token)) return [400, { error: "invalid_grant" }];
            } else if (body.grant_type !== "authorization_code" || !codes.has(body.code)
              || codes.get(body.code) !== body.redirect_uri || !codes.delete(body.code)) return [403, { error: "access_denied" }];
            const refresh = randomBytes(24).toString("base64url");
            refreshTokens.add(refresh);
            return [200, { access_token: refreshing ? "fixture-refresh" : "fixture-token", refresh_token: refresh,
              workspace_id: "fixture-workspace", workspace_name: "Sandbox", bot_id: "fixture-bot", owner: { user: { name: "Fixture" } } }];
          }
          if (route === "/oauth/notion/start") {
            const state = randomBytes(32).toString("base64url");
            authorizations.set(state, body.challenge);
            const authorize = new URL("https://api.notion.com/v1/oauth/authorize");
            authorize.search = new URLSearchParams({ state, redirect_uri: "https://notion-fixture.invalid/oauth/notion/callback" });
            return [200, { state, authorize: authorize.href }];
          }
          if (route === "/oauth/notion/result") {
            const expected = authorizations.get(body.state);
            if (!expected || expected !== createHash("sha256").update(body.verifier).digest("base64url")) return [403, {}];
            authorizations.delete(body.state);
            return [200, { accessToken: "fixture-token", refreshToken: "fixture-refresh",
              workspaceId: "fixture-workspace", workspace: "Sandbox", botId: "fixture-bot", account: "Fixture" }];
          }
          if (!/^Bearer (fixture-token|fixture-refresh)$/.test(req.headers.authorization || "")) return [401, {}];
          if (route.startsWith("/views")) {
            if (version !== "2026-12-01") return [400, {}];
            if (method === "GET" && route === "/views" && url.searchParams.get("database_id") === databaseId) {
              return [200, paginated([...views.keys()].map(id => ({ object: "view", id })), cursor)];
            }
            if (method === "GET" && route.startsWith("/views/")) return [200, views.get(route.slice(7))];
            if (method === "POST" && route === "/views" && body.database_id === databaseId && body.data_source_id === sourceId) {
              const view = { ...body, id: randomUUID() };
              views.set(view.id, view);
              return [200, view];
            }
            return [400, {}];
          }
          if (version !== "2025-09-03" && !(version === "2026-12-01" && method === "PATCH" && route === "/data_sources/" + sourceId)) return [400, {}];
          if (route === "/users/me") return [200, { id: "fixture-bot", name: "Fixture", bot: { workspace_name: "Sandbox", workspace_id: "fixture-workspace" } }];
          if (route === "/search") return [200, paginated([...parents].map(([id, name]) => parentPage(id, name)), body.start_cursor)];
          const parent = route.startsWith("/pages/") ? route.slice(7) : "";
          if (method === "GET" && parents.has(parent)) return [200, parentPage(parent, parents.get(parent))];
          if (route === "/databases/" + databaseId && database) return [200, database];
          if (route === "/data_sources/" + sourceId && database) {
            if (method === "PATCH") {
              for (const [name, property] of Object.entries(body.properties)) {
                database.properties[name] = { id: name, type: "rich_text", description: property.description };
              }
            }
            return [200, { id: sourceId, properties: database.properties }];
          }
          if (route === "/databases" && method === "POST") {
            database = { id: databaseId, parent: body.parent, description: body.description, url: "https://www.notion.so/" + databaseId, data_sources: [{ id: sourceId }],
              properties: Object.fromEntries(Object.entries(body.initial_data_source.properties)
                .map(([name, v], index) => [name, { id: "p" + index, type: Object.keys(v)[0] }])) };
            return [200, database];
          }
          if (route === "/data_sources/" + sourceId + "/query") {
            const key = body.filter?.rich_text?.equals;
            return [200, paginated([...pages.values()].filter(page => !page.in_trash
              && (!key || page.properties["Loop Key"]?.rich_text[0]?.text?.content === key)), body.start_cursor)];
          }
          if (route === "/pages" && method === "POST") {
            const row = freshPage(body.properties);
            pages.set(row.id, row);
            return [200, row];
          }
          const block = /^\/blocks\/([^/]+)\/children$/.exec(route);
          if (block) {
            const id = block[1];
            if (parents.has(id)) return [200, paginated(database?.parent?.page_id === id
              ? [{ type: "child_database", id: databaseId, child_database: { title: "Loop 同步" } }] : [], url.searchParams.get("start_cursor"))];
            if (!pages.has(id)) return [404, {}];
            const children = blocks.get(id) || [];
            if (method === "PATCH") {
              if (pages.get(id).in_trash) return [400, {}];
              children.push(...body.children.map(item => ({ ...item, id: randomUUID() })));
              blocks.set(id, children);
              return [200, { results: children }];
            }
            return [200, paginated(children, url.searchParams.get("start_cursor"))];
          }
          const id = route.split("/").at(-1);
          if (route.startsWith("/pages/") && pages.has(id)) {
            if (method === "PATCH") {
              if (body.in_trash !== undefined) fixtures.trash(id, body.in_trash);
              if (body.properties) fixtures.update(id, body.properties);
            }
            return [200, pages.get(id)];
          }
          return [404, {}];
        };
        const result = await (hook?.({ route, method, body, handle, url, authorization: req.headers.authorization }) ?? handle());
        if (result === "drop") return res.destroy();
        send(...result);
      } catch {
        res.writeHead(500).end();
      }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    return { base: "http://127.0.0.1:" + server.address().port + "/v1",
      close: () => new Promise(resolve => server.close(resolve)) };
  };
  return fixtures;
}

module.exports = { notionFixture };
