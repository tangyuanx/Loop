const fs = require("node:fs/promises");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { createNotionApi, pageId, title } = require("./api.cjs");
const { createOAuth } = require("./oauth.cjs");
const { createRemote, keyFor } = require("./remote.cjs");
const { collect, digest } = require("./model.cjs");
const { synchronize } = require("./engine.cjs");
const { createVault, readJson, writeJson, syncError } = require("./persistence.cjs");

const intervals = [0, 1, 6, 12, 24];
const defaults = { hours: 12, startup: true, quit: true };
const transient = new Set(["NOTION_NETWORK", "NOTION_RATE_LIMITED", "NOTION_CREATE_RETRY", "NOTION_REMOTE_CHANGED"]);

function normalizePreferences(value) {
  return { hours: intervals.includes(value?.hours) ? value.hours : defaults.hours,
    startup: value?.startup !== false, quit: value?.quit !== false };
}

function pageSummary(result) {
  const name = Object.values(result.properties || {}).find(property => property.type === "title");
  return { id: result.id, title: title(name?.title) || "未命名页面" };
}

function createNotionController({
  directory, safeStorage, oauthOrigin, openExternal, store, normalize, notify, apiOptions = {},
  canWrite = () => true, onPull = () => {}, now = Date.now, onTimer = setTimeout, offTimer = clearTimeout,
}) {
  const vault = createVault(directory, safeStorage);
  const oauth = createOAuth(oauthOrigin, { fetch: apiOptions.fetch, openExternal });
  const preferencesPath = path.join(directory, "preferences.json");
  let preferences = defaults;
  let connection = null;
  let credentialNeedsPersist = false;
  let connectionReadError = "";
  let draft = null;
  let authorizing = null;
  let running = null;
  let timer;
  let due = null;
  let retry = 0;
  let status = "disconnected";
  let problem = "";
  let receipt = null;
  let conflictCount = 0;
  let started = false;
  let quitting = false;
  let changing = false;

  function ledgerPath() { return path.join(directory, connection.parent.id, "ledger.json"); }
  function conflictsPath(parent = connection?.parent.id) { return path.join(directory, parent || "local", "conflicts"); }
  function api(credential, signal) { return createNotionApi(credential.accessToken, { ...apiOptions, signal }); }
  function snapshot() {
    return { preferences, status, problem, receipt, due, conflictCount, busy: changing || Boolean(running),
      encryption: vault.available(), oauth: Boolean(oauthOrigin), protected: !canWrite(),
      authorization: draft ? { method: draft.method, workspace: draft.workspace, pages: draft.pages } : null,
      authorizing: Boolean(authorizing),
      connection: connection ? { method: connection.method, workspace: connection.workspace,
        account: connection.account, parent: connection.parent } : null };
  }
  function emit() { notify(snapshot()); }
  function commandError(error) {
    return typeof error?.code === "string" && error.code.startsWith("NOTION_") ? error.code : "NOTION_LOCAL_ERROR";
  }
  function setStatus(next, error = "") {
    status = next;
    problem = error;
    emit();
  }
  function schedule() {
    offTimer(timer);
    timer = undefined;
    if (!started || quitting || !preferences.hours || !connection || !canWrite() || status === "expired") due = null;
    else if (status === "error" && transient.has(problem) && retry > 0) {
      due = now() + Math.min(60_000 * 2 ** (retry - 1), 30 * 60_000);
    } else {
      const steady = preferences.hours * 60 * 60_000;
      due = Math.max(now() + 1000, (Date.parse(receipt?.at) || now()) + steady);
      if (status === "error" || status === "syncing") due = Math.max(due, now() + steady);
    }
    if (due !== null) {
      timer = onTimer(() => void run("timer"), Math.max(0, due - now()));
      timer?.unref?.();
    }
    emit();
  }

  async function listConflicts() {
    const locations = [conflictsPath()];
    const conflicts = new Map();
    for (const location of new Set(locations)) {
      const files = await fs.readdir(location).catch(error => {
        if (error.code !== "ENOENT") throw error;
        return [];
      });
      for (const file of files.filter(name => /^[a-f0-9]{64}\.json$/.test(name))) {
        const record = await readJson(path.join(location, file), null);
        if (record) conflicts.set(record.id, record);
      }
    }
    return [...conflicts.values()];
  }

  async function preserveConflict(record) {
    const file = path.join(conflictsPath(), record.id + ".json");
    await writeJson(file, record);
    conflictCount = (await listConflicts()).length;
  }

  async function init() {
    try {
      preferences = normalizePreferences(await readJson(preferencesPath, defaults));
      connection = await vault.read();
      if (connection && !pageId(connection.parent?.id)) throw syncError("NOTION_CREDENTIAL_UNREADABLE");
      if (connection) {
        const ledger = await readJson(ledgerPath(), {});
        receipt = ledger.receipt || null;
        const data = collect(await store.read());
        const pending = [...data.values()].filter(record => ledger.entries?.[keyFor(record)]?.localHash !== digest(record)).length
          + Object.values(ledger.entries || {}).filter(entry => entry.localHash && entry.base && !data.has(entry.base.kind + ":" + entry.base.id)).length;
        status = receipt && !pending ? "synced" : "pending";
        if (receipt) receipt = { ...receipt, pending };
      }
      conflictCount = (await listConflicts()).length;
    } catch (error) {
      connection = null;
      connectionReadError = commandError(error);
      setStatus("error", connectionReadError);
    }
    return snapshot();
  }
  async function verifyParent(credential, input, signal) {
    const id = pageId(input);
    if (!id) throw syncError("NOTION_PAGE_INVALID");
    const target = await api(credential, signal).request("/pages/" + id);
    if (target.object !== "page" || target.in_trash || target.archived || target.id !== id) throw syncError("NOTION_PAGE_INVALID");
    return pageSummary(target);
  }

  async function refresh(current, signal) {
    if (current.method !== "oauth" || !current.refreshToken) throw syncError("NOTION_UNAUTHORIZED");
    const next = await oauth.refresh(current.refreshToken, signal);
    if (!next?.accessToken || !next?.refreshToken || current.workspaceId !== next.workspaceId || current.botId !== next.botId) {
      throw syncError("NOTION_UNAUTHORIZED");
    }
    connection = { ...current, ...next };
    credentialNeedsPersist = true;
    await vault.write(connection);
    credentialNeedsPersist = false;
  }

  async function run(source = "manual") {
    if (running) return running.promise;
    if (!connection || !canWrite() || changing || (source !== "manual" && !preferences.hours)
        || status === "expired" || (quitting && source !== "quit")) return snapshot();
    offTimer(timer);
    due = null;
    const abort = new AbortController();
    const job = { abort, source };
    running = job;
    setStatus("syncing");
    job.promise = (async () => {
      try {
        if (credentialNeedsPersist) {
          await vault.write(connection);
          credentialNeedsPersist = false;
        }
        const file = ledgerPath();
        const ledger = await readJson(file, { version: 1 });
        if (ledger.version !== 1) throw syncError("NOTION_STORAGE_INVALID");
        const execute = () => synchronize({
          read: store.read,
          apply: plan => store.applyCloud(async current => {
            const next = await plan(current);
            if (next) abort.signal.throwIfAborted();
            return next;
          }, onPull),
          normalize, remote: createRemote(api(connection, abort.signal)), parent: connection.parent.id,
          ledger, persist: () => writeJson(file, ledger), preserveConflict, listConflicts, signal: abort.signal, canWrite,
        });
        try {
          receipt = await execute();
        } catch (error) {
          if (error.code !== "NOTION_UNAUTHORIZED") throw error;
          await refresh(connection, abort.signal);
          receipt = await execute();
        }
        retry = 0;
        setStatus(receipt.pending ? "pending" : "synced");
      } catch (error) {
        const code = abort.signal.aborted ? "NOTION_INTERRUPTED" : commandError(error);
        retry = transient.has(code) ? retry + 1 : 0;
        setStatus(["NOTION_UNAUTHORIZED", "NOTION_FORBIDDEN"].includes(code) ? "expired" : code === "NOTION_INTERRUPTED" ? "pending" : "error",
          code === "NOTION_INTERRUPTED" ? "" : code);
      } finally {
        running = null;
        schedule();
      }
      return snapshot();
    })();
    return job.promise;
  }

  function checkChange(concurrent = false) {
    if (!canWrite()) throw syncError("NOTION_WORKSPACE_PROTECTED");
    if (changing || (running && !concurrent) || quitting) throw syncError("NOTION_BUSY");
  }
  async function transaction(fn, concurrent = false) {
    checkChange(concurrent);
    changing = true;
    emit();
    try {
      await fn();
      problem = "";
    } finally {
      changing = false;
      emit();
    }
  }

  async function beginOAuth() {
    return transaction(async () => {
      await vault.requireEncryption();
      authorizing?.abort();
      if (draft) draft = null;
      const abort = new AbortController();
      authorizing = abort;
      try {
        const session = await oauth.begin(abort.signal);
        void pollOAuth(session, abort);
      } catch (error) {
        authorizing = null;
        throw error;
      }
    });
  }
  async function pollOAuth(session, abort) {
    try {
      const deadline = now() + 10 * 60_000;
      while (now() < deadline) {
        await delay(2500, undefined, { signal: abort.signal });
        const result = await oauth.result(session, abort.signal);
        if (!result) continue;
        const credential = { ...result, method: "oauth" };
        if (!credential.accessToken || !credential.refreshToken || !credential.workspaceId || !credential.botId) {
          throw syncError("NOTION_INVALID_RESPONSE");
        }
        const pages = await api(credential, abort.signal).list("/search", {
          filter: { value: "page", property: "object" },
        });
        abort.signal.throwIfAborted();
        draft = { ...credential, pages: pages.filter(item => item.object === "page" && !item.in_trash).map(pageSummary) };
        return;
      }
      throw syncError("NOTION_OAUTH_EXPIRED");
    } catch (error) {
      if (!abort.signal.aborted) problem = commandError(error);
    } finally {
      if (authorizing === abort) authorizing = null;
      emit();
    }
  }

  async function finishBinding(credential, parentInput, reconnect) {
    await transaction(async () => {
      await vault.requireEncryption();
      const prior = connection;
      const target = await verifyParent(credential, reconnect ? prior?.parent.id : parentInput);
      if (prior && (!reconnect || prior.parent.id !== target.id
        || (prior.workspaceId && credential.workspaceId && prior.workspaceId !== credential.workspaceId))) {
        throw syncError("NOTION_BINDING_MISMATCH");
      }
      const { pages, ...authorized } = credential;
      const next = { ...authorized, parent: target };
      await vault.write(next);
      connection = next;
      credentialNeedsPersist = false;
      connectionReadError = "";
      receipt = (await readJson(ledgerPath(), {})).receipt || null;
      conflictCount = (await listConflicts()).length;
      draft = null;
      setStatus("pending");
    });
    schedule();
    void run("manual");
  }

  return {
    init, snapshot, run,
    start: () => {
      if (started) return;
      started = true;
      schedule();
      if (preferences.startup) void run("startup");
    },
    markDirty: (before, after) => {
      if (!connection || status !== "synced") return;
      if (digest([...collect(before)]) !== digest([...collect(after)])) setStatus("pending");
    },
    preserveConflict,
    async beforeQuit() {
      quitting = true;
      offTimer(timer);
      authorizing?.abort();
      if (!preferences.hours || !preferences.quit || !canWrite()) {
        running?.abort.abort();
        return;
      }
      const task = run("quit");
      const timeout = onTimer(() => running?.abort.abort(), 6500);
      try { await task; } finally { offTimer(timeout); }
    },
    async dispatch(action, payload) {
      try {
        if (action === "ready") this.start();
        else if (action === "status") return snapshot();
        else if (action === "sync") await run();
        else if (action === "beginOAuth") await beginOAuth();
        else if (action === "cancelOAuth") {
          authorizing?.abort();
          authorizing = null;
          draft = null;
          emit();
        } else if (action === "finishOAuth") {
          if (!draft) throw syncError("NOTION_OAUTH_EXPIRED");
          await finishBinding(draft, payload?.parent, payload?.reconnect === true);
        } else if (action === "token") {
          checkChange();
          await vault.requireEncryption();
          const accessToken = typeof payload?.token === "string" ? payload.token.trim() : "";
          if (!accessToken || accessToken.length > 512 || !/^[A-Za-z0-9._-]+$/.test(accessToken)) throw syncError("NOTION_TOKEN_INVALID");
          const info = await api({ accessToken }).request("/users/me");
          const credential = { method: "token", accessToken, botId: info.id,
            workspaceId: info.bot?.workspace_id || "", workspace: info.bot?.workspace_name || info.name || "Notion",
            account: info.name || "内部集成" };
          await finishBinding(credential, payload?.parent, payload?.reconnect === true);
        } else if (action === "preferences") {
          await transaction(async () => {
            const next = normalizePreferences({ ...preferences, ...payload });
            await writeJson(preferencesPath, next);
            preferences = next;
            if (!next.hours && running?.source && running.source !== "manual") running.abort.abort();
          }, true);
          schedule();
        } else if (action === "disconnect") {
          await transaction(async () => {
            await vault.clear();
            connection = null;
            credentialNeedsPersist = false;
            connectionReadError = "";
            authorizing?.abort();
            draft = null;
            receipt = null;
            retry = 0;
            setStatus("disconnected");
          });
          schedule();
        } else if (action === "open") {
          if (connection) {
            const id = pageId(connection.parent.id);
            if (id) await openExternal("https://www.notion.so/" + id.replaceAll("-", ""));
          }
        } else if (action === "conflicts") return { conflicts: await listConflicts() };
        else throw syncError("NOTION_REQUEST_INVALID");
        return snapshot();
      } catch (error) {
        return { ...snapshot(), actionError: commandError(error) || connectionReadError };
      }
    },
  };
}

module.exports = { createNotionController, normalizePreferences };
