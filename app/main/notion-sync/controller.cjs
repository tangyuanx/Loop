const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { createNotionApi, checkPageScope, pageId, title } = require("./api.cjs");
const { createOAuth, createDirectOAuth, validateOAuthApp, DEFAULT_REDIRECT_URI } = require("./oauth.cjs");
const { createRemote, keyFor } = require("./remote.cjs");
const { collect, digest } = require("./model.cjs");
const { synchronize, previewSync, countPending, pendingSummary, containsDeviceLink } = require("./engine.cjs");
const { createVault, readJson, writeJson, syncError } = require("./persistence.cjs");
const { createAttemptLog } = require("./attempts.cjs");
const { resolveConflict } = require("./resolution.cjs");
const { openNotionView } = require("./views.cjs");

const intervals = [0, 1, 6, 12, 24];
const defaults = { hours: 12, startup: true, quit: true };
const transient = new Set(["NOTION_NETWORK", "NOTION_RATE_LIMITED", "NOTION_REMOTE_CHANGED"]);
const paused = new Set(["NOTION_REQUEST_BLOCKED", "NOTION_RESUME_REQUIRED", "NOTION_BATCH_STALE", "NOTION_CREATE_RETRY",
  "NOTION_STORAGE_FULL", "NOTION_FORBIDDEN", "NOTION_NOT_FOUND", "NOTION_BINDING_MISMATCH", "NOTION_SCOPE_REQUIRED", "NOTION_LOCAL_LINK", "NOTION_ENCRYPTION_UNAVAILABLE"]);
const needsReauthorization = new Set(["NOTION_UNAUTHORIZED", "NOTION_OAUTH_APP_INVALID", "NOTION_OAUTH_DENIED", "NOTION_OAUTH_UNAVAILABLE"]);
const recoveryActions = new Set(["verify", "receive", "resume", "replan"]);

function normalizePreferences(value) {
  return { hours: intervals.includes(value?.hours) ? value.hours : defaults.hours,
    startup: value?.startup !== false, quit: value?.quit !== false };
}

function pageSummary(result) {
  const name = Object.values(result.properties || {}).find(property => property.type === "title");
  return { id: result.id, title: title(name?.title) || "未命名页面",
    ancestorId: pageId(result.parent?.page_id || result.parent?.database_id) || undefined };
}

function createNotionController({
  directory, safeStorage, oauthOrigin, openExternal, store, normalize, notify, createSnapshot, apiOptions = {},
  oauthApp, authorizeInWindow, authorizeInBrowser,
  canWrite = () => true, onPull = () => {}, now = Date.now, onTimer = setTimeout, offTimer = clearTimeout,
}) {
  const vault = createVault(directory, safeStorage);
  const relay = createOAuth(oauthOrigin, { fetch: apiOptions.fetch, openExternal });
  let directApp = null;
  let oauthAppError = "";
  let authorizationError = "";
  function directOAuth() {
    if (!directApp) throw syncError(oauthAppError || "NOTION_OAUTH_APP_INVALID");
    return createDirectOAuth({ ...directApp, fetch: apiOptions.fetch, base: apiOptions.base, authorizeInWindow, authorizeInBrowser });
  }
  function useRelay() {
    return !directApp && !oauthAppError && Boolean(oauthOrigin);
  }
  const preferencesPath = path.join(directory, "preferences.json");
  const attempts = createAttemptLog(directory);
  let preferences = defaults;
  let connection = null;
  let credentialNeedsPersist = false;
  let connectionReadError = "";
  let draft = null;
  let proposal = null;
  let authGeneration = 0;
  let authorizing = null;
  let previewRequest = null;
  let running = null;
  let timer;
  let due = null;
  let retryAt = null;
  let waitingUntil = null;
  let pendingCount = null;
  let stageLedger;
  let countTimer;
  let countGeneration = 0;
  let latestAttempt = null;
  let retry = 0;
  let status = "disconnected";
  let problem = "";
  let receipt = null;
  let conflictCount = 0;
  let hasConflicts = false;
  let started = false;
  let quitting = false;
  let changing = false;

  function ledgerPath(parent = connection.parent.id) { return path.join(directory, parent, "ledger.json"); }
  function conflictsPath(parent = connection?.parent.id) { return path.join(directory, parent || "local", "conflicts"); }
  function api(credential, signal, onWait) {
    const client = () => createNotionApi(credential.accessToken, { ...apiOptions, signal, onWait });
    let current = client();
    // Bound sync retries the operation through its ledger. A draft can expire
    // during selection or preview too, but must stay entirely in memory.
    if (credential.method !== "oauth" || credential === connection) return current;
    const generation = authGeneration;
    const withRefresh = method => async (...args) => {
      try { return await current[method](...args); }
      catch (error) {
        if (error.code !== "NOTION_UNAUTHORIZED") throw error;
        const next = await refreshCredential(credential, signal);
        if (generation !== authGeneration || signal?.aborted) throw syncError("NOTION_INTERRUPTED");
        Object.assign(credential, next);
        current = client();
        return current[method](...args);
      }
    };
    return { request: withRefresh("request"), list: withRefresh("list") };
  }
  function snapshot() {
    return { preferences, status, problem, receipt, due, retryAt, waitingUntil, pendingCount, latestAttempt, conflictCount, hasConflicts,
      recovery: connection ? { operations: Object.keys(stageLedger?.operations || {}).length + Number(Boolean(stageLedger?.databaseCreateAt)),
        receiving: Boolean(stageLedger?.pendingApply), batch: stageLedger?.batch?.count || 0 } : null,
      busy: changing || Boolean(running),
      encryption: vault.available(), oauth: true, protected: !canWrite(),
      oauthConfigured: Boolean(directApp || useRelay()), oauthMode: useRelay() ? "relay" : "direct",
      oauthApp: { clientId: directApp?.clientId || "", redirectUri: directApp?.redirectUri || DEFAULT_REDIRECT_URI,
        managed: Boolean(oauthApp), error: oauthAppError },
      authorizationError, authorizationTransport: authorizing?.transport,
      authorization: draft ? { method: draft.method, workspace: draft.workspace, pages: draft.pages } : null,
      preview: proposal?.public || null,
      authorizing: Boolean(authorizing),
      connection: connection ? { method: connection.method, workspace: connection.workspace,
        extended: stageLedger?.extended === true, account: connection.account, parent: connection.parent } : null };
  }
  function emit() { notify(snapshot()); }
  function commandError(error) {
    if (["ENOSPC", "EDQUOT", "SQLITE_FULL"].includes(error?.code)) return "NOTION_STORAGE_FULL";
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
    if (!started || quitting || !preferences.hours || !connection || !canWrite() || status === "expired"
      || paused.has(problem)) due = null;
    else if (status === "error" && transient.has(problem) && retryAt !== null) {
      due = retryAt;
    } else {
      const steady = preferences.hours * 60 * 60_000;
      due = Math.max(now() + 1000, (Date.parse(receipt?.at) || now()) + steady);
      if (status === "error" || status === "syncing") due = Math.max(due, now() + steady);
    }
    if (due !== null) {
      timer = onTimer(() => {
        if (due > now()) schedule();
        else void run(retryAt === due ? "retry" : "timer");
      }, Math.max(0, Math.min(2 ** 31 - 1, due - now())));
      timer?.unref?.();
    }
    emit();
  }

  async function listConflicts(parent) {
    const locations = [conflictsPath(parent)];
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
    if (!/^[a-f0-9]{64}$/.test(record?.id || "") || record.kind !== "conflict" || !record.value) return;
    const file = path.join(conflictsPath(), record.id + ".json");
    const previous = await readJson(file, null);
    if (previous && (!record.value.resolution || digest(previous) === digest(record))) return;
    await writeJson(file, record);
    hasConflicts = true;
    if (!previous && !record.value.resolution) conflictCount++;
    if (previous && !previous.value?.resolution && record.value.resolution) conflictCount = Math.max(0, conflictCount - 1);
  }

  async function init() {
    // A damaged OAuth app must not disable an unrelated internal-token connection.
    try {
      const config = oauthApp || await vault.oauthApp.read();
      if (config) directApp = validateOAuthApp(config);
    } catch (error) {
      oauthAppError = commandError(error);
    }
    try {
      preferences = normalizePreferences(await readJson(preferencesPath, defaults));
      connection = await vault.read();
      if (connection && !pageId(connection.parent?.id)) throw syncError("NOTION_CREDENTIAL_UNREADABLE");
      if (connection) {
        const ledger = await readJson(ledgerPath(), {});
        stageLedger = ledger;
        receipt = ledger.receipt || null;
        pendingCount = countPending(await store.read(), ledger);
        status = receipt && !pendingCount ? "synced" : "pending";
        if (receipt) receipt = { ...receipt, pending: pendingCount };
        latestAttempt = (await attempts.read(connection.parent.id).catch(() => []))[0] || null;
        if (["error", "expired"].includes(latestAttempt?.outcome)) {
          status = latestAttempt.outcome;
          problem = latestAttempt.code;
          retryAt = latestAttempt.retryAt;
          retry = retryAt ? 1 : 0;
        }
      }
      const conflicts = await listConflicts();
      hasConflicts = conflicts.length > 0;
      conflictCount = conflicts.filter(record => !record.value.resolution).length;
    } catch (error) {
      connection = null;
      connectionReadError = commandError(error);
      setStatus("error", connectionReadError);
    }
    return snapshot();
  }
  async function verifyParent(credential, input, signal, checkScope = false) {
    const id = pageId(input);
    if (!id) throw syncError("NOTION_PAGE_INVALID");
    const target = await api(credential, signal).request("/pages/" + id);
    if (target.object !== "page" || target.in_trash || target.archived || target.id !== id) throw syncError("NOTION_PAGE_INVALID");
    if (checkScope) await checkPageScope(api(credential, signal), target);
    const summary = pageSummary(target);
    const ancestorTitle = credential.pages?.find(page => page.id === summary.ancestorId)?.title;
    return ancestorTitle ? { ...summary, ancestorTitle } : summary;
  }

  async function refreshCredential(current, signal) {
    if (current.method !== "oauth" || !current.refreshToken) throw syncError("NOTION_UNAUTHORIZED");
    // Legacy credentials have no mode. Keep their refresh tokens on the relay,
    // even if a direct application was subsequently configured on this device.
    const direct = current.oauthMode === "direct";
    if (direct && (!directApp || current.clientId !== directApp.clientId)) throw syncError("NOTION_OAUTH_APP_INVALID");
    const next = await (direct ? directOAuth() : relay).refresh(current.refreshToken, signal);
    if (!next?.accessToken || !next?.refreshToken || current.workspaceId !== next.workspaceId || current.botId !== next.botId) {
      throw syncError("NOTION_UNAUTHORIZED");
    }
    return { ...current, ...next };
  }

  async function refresh(current, signal) {
    connection = await refreshCredential(current, signal);
    credentialNeedsPersist = true;
    await vault.write(connection);
    credentialNeedsPersist = false;
  }

  async function run(source = "manual") {
    if (running) return running.promise;
    // A failed receive or verification must not turn into an upload when
    // its timer fires, even across a restart. Manual sync stays explicit.
    const readOnlyRetry = ["retry", "startup", "timer", "quit"].includes(source)
      && latestAttempt?.outcome === "error" && ["receive", "verify"].includes(latestAttempt.trigger);
    if (readOnlyRetry) {
      if (source === "quit" || !preferences.hours || paused.has(problem)) return snapshot();
      source = latestAttempt.trigger;
    }
    const recovery = recoveryActions.has(source);
    if (!recovery && source !== "manual" && paused.has(problem)) return snapshot();
    if (!connection || !canWrite() || changing || (!recovery && !["manual", "binding", "reconnect"].includes(source) && !preferences.hours)
        || status === "expired" || (quitting && source !== "quit")) return snapshot();
    if (retryAt > now() && (problem === "NOTION_RATE_LIMITED" || source !== "manual")) { schedule(); return snapshot(); }
    offTimer(timer);
    due = null;
    retryAt = null;
    const abort = new AbortController();
    const job = { abort, source };
    const attempt = { trigger: source, startedAt: new Date(now()).toISOString() };
    const parent = connection.parent.id;
    running = job;
    setStatus("syncing");
    job.promise = (async () => {
      try {
        await vault.requireEncryption();
        if (credentialNeedsPersist) {
          await vault.write(connection);
          credentialNeedsPersist = false;
        }
        const file = ledgerPath();
        const ledger = await readJson(file, { version: 1 });
        stageLedger = ledger;
        if (ledger.version !== 1) throw syncError("NOTION_STORAGE_INVALID");
        if (ledger.workspaceId && ledger.workspaceId !== connection.workspaceId) throw syncError("NOTION_BINDING_MISMATCH");
        const execute = async () => {
          await verifyParent(connection, parent, abort.signal);
          const hasUnconfirmed = ledger.databaseCreateAt || Object.keys(ledger.operations || {}).length;
          const mode = recovery ? source : hasUnconfirmed ? "verify" : ledger.pendingApply ? "receive" : "sync";
          return synchronize({
            extended: ledger.extended === true, mode,
            read: store.read,
            apply: plan => store.applyCloud(async current => {
              const next = await plan(current);
              if (next) abort.signal.throwIfAborted();
              return next;
            }, onPull),
            normalize, remote: createRemote(api(connection, abort.signal, until => { waitingUntil = until; emit(); })), parent,
            ledger, persist: () => writeJson(file, ledger), preserveConflict, listConflicts, signal: abort.signal, canWrite,
            progress: (current, record) => Object.assign(attempt, current, { record }),
          });
        };
        let result;
        try {
          result = await execute();
        } catch (error) {
          if (error.code !== "NOTION_UNAUTHORIZED") throw error;
          await refresh(connection, abort.signal);
          result = await execute();
        }
        if (result.at) receipt = result;
        retry = 0;
        pendingCount = countPending(await store.read(), ledger);
        setStatus(pendingCount || result.verified ? "pending" : "synced");
      } catch (error) {
        const code = abort.signal.aborted ? "NOTION_INTERRUPTED" : commandError(error);
        attempt.code = code;
        retry = transient.has(code) ? retry + 1 : 0;
        retryAt = retry ? now() + Math.max(error.retryAfterMs || 0, Math.min(60_000 * 2 ** (retry - 1), 30 * 60_000)) : null;
        const current = await store.read().catch(() => null);
        pendingCount = current ? countPending(current, stageLedger) : null;
        setStatus(needsReauthorization.has(code) ? "expired" : code === "NOTION_INTERRUPTED" ? "pending" : "error",
          code === "NOTION_INTERRUPTED" ? "" : code);
      } finally {
        waitingUntil = null;
        attempt.outcome = attempt.code === "NOTION_INTERRUPTED" ? "interrupted" : status;
        attempt.finishedAt = new Date(now()).toISOString();
        attempt.pending = pendingCount;
        attempt.retryAt = retryAt;
        latestAttempt = await attempts.append(parent, attempt).catch(() => attempt);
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
    } finally {
      changing = false;
      if (!running && due !== null && due <= now()) schedule();
      else emit();
    }
  }

  async function saveOAuthApp(payload) {
    await transaction(async () => {
      if (oauthApp || authorizing || draft) throw syncError("NOTION_REQUEST_INVALID");
      const next = validateOAuthApp(payload);
      await vault.oauthApp.write(next);
      directApp = next;
      oauthAppError = "";
      authorizationError = "";
    });
  }

  function beginOAuth(payload) {
    checkChange();
    const transport = useRelay() ? "browser" : payload?.transport ?? "window";
    if (!["browser", "window"].includes(transport)) throw syncError("NOTION_REQUEST_INVALID");
    if (authorizing?.transport === transport) return;
    cancelAuthorization();
    const request = { transport, controller: new AbortController() };
    authorizing = request;
    emit();
    void completeOAuth(request);
  }

  async function pollRelay(signal) {
    const session = await relay.begin(signal);
    const deadline = now() + 10 * 60_000;
    while (now() < deadline) {
      await delay(2500, undefined, { signal });
      const result = await relay.result(session, signal);
      if (result) return { ...result, oauthMode: "relay" };
    }
    throw syncError("NOTION_OAUTH_EXPIRED");
  }

  async function completeOAuth(request) {
    const { signal } = request.controller;
    try {
      await vault.requireEncryption();
      signal.throwIfAborted();
      const result = useRelay() ? await pollRelay(signal) : await directOAuth().begin(signal, request.transport);
      signal.throwIfAborted();
      const credential = { ...result, method: "oauth" };
      if (!credential.accessToken || !credential.refreshToken || !credential.workspaceId || !credential.botId) {
        throw syncError("NOTION_INVALID_RESPONSE");
      }
      const pages = await api(credential, signal).list("/search", { filter: { value: "page", property: "object" } });
      signal.throwIfAborted();
      draft = { ...credential, pages: pages.filter(item => item.object === "page" && !item.in_trash && !item.archived).map(pageSummary) };
    } catch (error) {
      if (!signal.aborted) authorizationError = commandError(error);
    } finally {
      if (authorizing === request) {
        authorizing = null;
        emit();
      }
    }
  }

  function cancelAuthorization() {
    authGeneration++;
    authorizing?.controller.abort();
    authorizationError = "";
    previewRequest?.abort();
    authorizing = null;
    draft = null;
    proposal = null;
  }

  async function bindingPreview(credential, target) {
    const ledger = await readJson(ledgerPath(target.id), {});
    const request = new AbortController();
    previewRequest = request;
    let result;
    try {
      result = await previewSync({ extended: true, data: await store.read(), ledger,
        remote: createRemote(api(credential, request.signal)), parent: target.id, conflicts: await listConflicts(target.id) });
    } finally {
      previewRequest = null;
    }
    const { summary, fingerprint } = result;
    return {
      public: { id: randomUUID(), method: credential.method, workspace: credential.workspace, parent: target, ...summary },
      fingerprint, binding: result.binding,
      expires: now() + 10 * 60_000, credential,
    };
  }

  async function activate(credential, target, binding) {
    const ledger = await readJson(ledgerPath(target.id), {});
    const conflicts = await listConflicts(target.id);
    const { pages, ...authorized } = credential;
    if (ledger.workspaceId && ledger.workspaceId !== credential.workspaceId) throw syncError("NOTION_BINDING_MISMATCH");
    if (binding) {
      Object.assign(ledger, binding, { version: 1, extended: true, workspaceId: credential.workspaceId });
      if (binding.databaseId) {
        delete ledger.databaseCreateAt;
        delete ledger.databaseMarker;
        delete ledger.expectEmpty;
      }
      await writeJson(ledgerPath(target.id), ledger);
    }
    const next = { ...authorized, parent: target };
    await vault.write(next);
    connection = next;
    stageLedger = ledger;
    credentialNeedsPersist = false;
    connectionReadError = "";
    receipt = ledger.receipt || null;
    latestAttempt = (await attempts.read(target.id).catch(() => []))[0] || null;
    pendingCount = null;
    hasConflicts = conflicts.length > 0;
    conflictCount = conflicts.filter(record => !record.value.resolution).length;
    cancelAuthorization();
    setStatus("pending");
  }

  async function selectTarget(method, payload) {
    const reconnect = payload?.reconnect === true;
    await transaction(async () => {
      const generation = authGeneration;
      proposal = null;
      const prior = connection;
      if (Boolean(prior) !== reconnect) throw syncError("NOTION_BINDING_MISMATCH");
      await vault.requireEncryption();
      let credential = draft?.method === method ? draft : null;
      if (method === "token" && (payload?.token || !credential)) {
        const accessToken = typeof payload?.token === "string" ? payload.token.trim() : "";
        if (!accessToken || accessToken.length > 512 || !/^[A-Za-z0-9._-]+$/.test(accessToken)) throw syncError("NOTION_TOKEN_INVALID");
        const info = await api({ accessToken }).request("/users/me");
        credential = { method: "token", accessToken, botId: info.id,
          workspaceId: info.bot?.workspace_id || "", workspace: info.bot?.workspace_name || info.name || "Notion",
          account: info.name || "内部集成" };
      }
      if (!credential) throw syncError("NOTION_OAUTH_EXPIRED");
      const target = await verifyParent(credential, reconnect ? prior.parent.id : payload?.parent, undefined, true);
      if (reconnect && (prior.parent.id !== target.id
        || (prior.workspaceId && prior.workspaceId !== credential.workspaceId))) {
        throw syncError("NOTION_BINDING_MISMATCH");
      }
      if (reconnect) await api(credential).request("/blocks/" + target.id + "/children?page_size=1");
      const next = reconnect ? null : await bindingPreview(credential, target);
      if (generation !== authGeneration) throw syncError("NOTION_INTERRUPTED");
      if (reconnect) await activate(credential, target);
      else {
        draft = credential;
        proposal = next;
      }
    });
    if (reconnect) startBindingSync("reconnect");
  }

  function startBindingSync(source = "binding") {
    schedule();
    void run(source);
  }

  async function confirmBinding(id, backup) {
    let changed = false;
    await transaction(async () => {
      const confirmed = proposal;
      if (connection || !confirmed || confirmed.public.id !== id || confirmed.expires <= now()) {
        throw syncError("NOTION_PREVIEW_EXPIRED");
      }
      const target = await verifyParent(confirmed.credential, confirmed.public.parent.id, undefined, true);
      const fresh = await bindingPreview(confirmed.credential, target);
      if (proposal !== confirmed) throw syncError("NOTION_PREVIEW_EXPIRED");
      if (confirmed.fingerprint !== fresh.fingerprint || digest(target) !== digest(confirmed.public.parent)) {
        proposal = fresh;
        changed = true;
        return;
      }
      if (fresh.public.protectedCount) throw syncError("NOTION_LOCAL_LINK");
      if (backup) {
        try { await createSnapshot(); }
        catch { throw syncError("NOTION_SNAPSHOT_FAILED"); }
      }
      if (proposal !== confirmed || !canWrite()) throw syncError("NOTION_PREVIEW_EXPIRED");
      await activate(confirmed.credential, confirmed.public.parent, confirmed.binding);
    });
    if (changed) throw syncError("NOTION_PREVIEW_CHANGED");
    startBindingSync();
  }

  async function currentCloudAction(operation) {
    let result;
    await transaction(async () => {
      if (!connection) throw syncError("NOTION_REQUEST_INVALID");
      await vault.requireEncryption();
      const file = ledgerPath();
      const ledger = await readJson(file, { version: 1 });
      // Cloud actions use the synced database, never create one from a preview.
      if (ledger.workspaceId && ledger.workspaceId !== connection.workspaceId) throw syncError("NOTION_BINDING_MISMATCH");
      if (ledger.batch || Object.keys(ledger.operations || {}).length) throw syncError("NOTION_RESUME_REQUIRED");
      if (retryAt > now() && problem === "NOTION_RATE_LIMITED") throw syncError(problem);
      if (!pageId(ledger.databaseId)) throw syncError("NOTION_VIEW_UNAVAILABLE");
      await verifyParent(connection, connection.parent.id);
      const client = api(connection);
      const remote = createRemote(client);
      const persist = () => writeJson(file, ledger);
      const source = await remote.database(connection.parent.id, ledger, persist);
      stageLedger = ledger;
      result = await operation({ api: client, remote, ledger, source, persist });
    });
    return result;
  }

  return {
    init, snapshot, run,
    start: () => {
      if (started) return;
      started = true;
      schedule();
      if (preferences.startup) void run("startup");
    },
    markDirty: () => {
      if (!connection) return;
      const generation = ++countGeneration;
      const wasKnown = pendingCount !== null;
      pendingCount = null;
      if (status === "synced") setStatus("pending");
      else if (wasKnown) emit();
      clearTimeout(countTimer);
      countTimer = setTimeout(async () => {
        if (generation !== countGeneration || !connection || running) return;
        const data = await store.read().catch(() => undefined);
        if (generation !== countGeneration || !data || !connection || running) return;
        pendingCount = countPending(data, stageLedger);
        if (status === "pending" && !pendingCount && receipt) setStatus("synced");
        else if (status === "synced" && pendingCount) setStatus("pending");
        else emit();
      }, 900);
      countTimer.unref?.();
    },
    preserveConflict,
    async beforeQuit() {
      quitting = true;
      offTimer(timer);
      clearTimeout(countTimer);
      cancelAuthorization();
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
        else if (action === "status") {
          // A startup autosave can invalidate the debounced count right after
          // a recovered failure. Explicit reads use the committed store.
          if (connection && !running && pendingCount === null) {
            const generation = countGeneration;
            const data = await store.read();
            if (generation === countGeneration && connection && !running) pendingCount = countPending(data, stageLedger);
          }
          return snapshot();
        }
        else if (action === "sync") await run();
        else if (recoveryActions.has(action)) await run(action);
        else if (action === "pause") running?.abort.abort();
        else if (action === "extend") {
          await transaction(async () => {
            if (!connection || !payload?.parent || payload.parent !== connection.parent.id) throw syncError("NOTION_BINDING_MISMATCH");
            const ledger = await readJson(ledgerPath(), { version: 1 });
            await verifyParent(connection, connection.parent.id, undefined, true);
            try { await createSnapshot(); } catch { throw syncError("NOTION_SNAPSHOT_FAILED"); }
            Object.assign(ledger, { extended: true, workspaceId: connection.workspaceId });
            await writeJson(ledgerPath(), ledger);
            stageLedger = ledger;
            pendingCount = countPending(await store.read(), ledger);
            setStatus("pending");
          });
        }
        else if (action === "saveOAuthApp") await saveOAuthApp(payload);
        else if (action === "beginOAuth") beginOAuth(payload);
        else if (action === "cancelAuthorization") {
          cancelAuthorization();
          emit();
        } else if (action === "changeTarget") {
          await transaction(() => { proposal = null; });
        } else if (action === "confirmBinding") {
          await confirmBinding(payload?.id, payload?.backup === true);
        } else if (action === "finishOAuth" || action === "token") {
          await selectTarget(action === "token" ? "token" : "oauth", payload);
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
            cancelAuthorization();
            receipt = null;
            stageLedger = undefined;
            latestAttempt = null;
            pendingCount = null;
            conflictCount = 0;
            hasConflicts = false;
            retryAt = null;
            countGeneration++;
            retry = 0;
            setStatus("disconnected");
          });
          schedule();
        } else if (action === "open") {
          if (connection) {
            const id = pageId(connection.parent.id);
            if (id) await openExternal("https://www.notion.so/" + id.replaceAll("-", ""));
          }
        } else if (action === "view") {
          const result = await currentCloudAction(options => openNotionView({ mode: payload?.mode, ...options, openExternal }));
          return { ...snapshot(), actionError: result.warning };
        } else if (action === "openDatabase") {
          const ledger = connection ? await readJson(ledgerPath(), {}) : {};
          const id = pageId(ledger.databaseId);
          if (id) await openExternal("https://www.notion.so/" + id.replaceAll("-", ""));
          else throw syncError("NOTION_VIEW_UNAVAILABLE");
        } else if (action === "resolve") {
          if (!/^[a-f0-9]{64}$/.test(payload?.id || "") || ![0, 1].includes(payload?.choice)) throw syncError("NOTION_REQUEST_INVALID");
          const result = await currentCloudAction(async options => {
            await options.remote.scan(options.source, options.ledger.entries || {}, {});
            const conflict = await readJson(path.join(conflictsPath(), payload.id + ".json"), null);
            return resolveConflict({ ...options, conflict, choice: payload.choice, fields: payload.fields, version: payload.version,
              store, normalize, preserveConflict, onPull, now });
          });
          pendingCount = countPending(await store.read(), stageLedger);
          emit();
          return { ...snapshot(), resolution: result };
        } else if (action === "history") return { attempts: connection ? await attempts.read(connection.parent.id) : [] };
        else if (action === "pending") {
          if (!connection || running || changing) throw syncError("NOTION_BUSY");
          const generation = countGeneration;
          const current = connection;
          const data = await store.read();
          if (current !== connection || generation !== countGeneration || running || changing) throw syncError("NOTION_BUSY");
          const pending = pendingSummary(data, stageLedger);
          pendingCount = pending.total;
          return { ...snapshot(), pending };
        }
        else if (action === "locate") {
          const key = payload?.key;
          if (!/^[a-f0-9]{64}$/.test(key || "")) throw syncError("NOTION_REQUEST_INVALID");
          const data = await store.read();
          if (payload.pending && (!connection || running || changing ||
              !pendingSummary(data, stageLedger).groups.some(group => group.key === key))) {
            throw syncError("NOTION_PREVIEW_CHANGED");
          }
          const found = [...collect(data, { extended: true }).values()].find(record =>
            ["task", "note"].includes(record.kind) && keyFor(record) === key);
          if (payload.previewId && (proposal?.public.id !== payload.previewId || proposal.expires <= now()
            || !proposal.public.protectedGroups.some(item => item.key === key) || !found || !containsDeviceLink(found))) {
            throw syncError("NOTION_PREVIEW_CHANGED");
          }
          return found?.kind === "note" ? { noteId: found.id } : { taskId: found?.id || null };
        } else if (action === "conflicts") {
          return { conflicts: (await listConflicts()).map(record => ({
            ...record, version: digest(record.value),
            remoteIndex: record.value.variants.findIndex(item => digest(item) === record.value.observed?.remote),
          })) };
        }
        else throw syncError("NOTION_REQUEST_INVALID");
        return snapshot();
      } catch (error) {
        return { ...snapshot(), actionError: commandError(error) || connectionReadError };
      }
    },
  };
}

module.exports = { createNotionController, normalizePreferences };
