import { Capacitor, CapacitorHttp } from "@capacitor/core";
import { Browser } from "@capacitor/browser";
import { SecureStorage, KeychainAccess } from "@aparajita/capacitor-secure-storage";
import { createNotionApi, checkPageScope, pageId, title } from "../../shared/notion-sync/api.cjs";
import { createRemote } from "../../shared/notion-sync/remote.cjs";
import { createOAuth } from "../../shared/notion-sync/oauth.cjs";
import { resolveConflict } from "../../shared/notion-sync/resolution.cjs";
import { countPending, previewSync, synchronize } from "../../shared/notion-sync/engine.cjs";
import { syncError } from "../../shared/notion-sync/error.cjs";
import { digest } from "../../shared/notion-sync/model.cjs";
import { load, save, saveWorkspace, saveBinding } from "./store";
import { setTimeout as wait } from "./timers";

const origin = LOOP_OAUTH_ORIGIN;
// Older system web views have AbortController but no signal combinators.
if (!AbortSignal.timeout) AbortSignal.timeout = ms => {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
};
if (!AbortSignal.any) AbortSignal.any = signals => {
  const controller = new AbortController();
  function abort() {
    controller.abort();
    for (const signal of signals) signal.removeEventListener("abort", abort);
  }
  for (const signal of signals) {
    if (signal.aborted) { abort(); break; }
    signal.addEventListener("abort", abort, { once: true });
  }
  return controller.signal;
};
export const configured = Boolean(origin && Capacitor.isNativePlatform());
const key = "loop.notion.v1";
let connection, draft, proposal;
async function nativeRequest(url, options) {
  const dest = new URL(url);
  const api = dest.origin === "https://api.notion.com" && dest.pathname.startsWith("/v1/");
  const broker = dest.origin === origin && /^\/oauth\/notion\/(start|result|refresh)$/.test(dest.pathname);
  if (!configured || dest.username || dest.password || (!api && !broker) || broker && options.headers.Authorization) {
    throw syncError("NOTION_BINDING_MISMATCH");
  }
  options.signal?.throwIfAborted();
  const response = await CapacitorHttp.request({
    url, method: options.method, headers: options.headers, disableRedirects: true,
    connectTimeout: 15000, readTimeout: 20000, responseType: "json",
    ...(options.body ? { data: JSON.parse(options.body) } : {}),
  });
  options.signal?.throwIfAborted();
  if (response.status >= 300 && response.status < 400) throw syncError("NOTION_BINDING_MISMATCH");
  return new Response(JSON.stringify(response.data), { status: response.status, headers: response.headers });
}
const oauth = createOAuth(origin, { fetch: nativeRequest, openExternal: url => Browser.open({ url }) });
const publicInfo = account => account ? { parent: account.parent, workspace: account.workspace } : null;
const writeSecret = value => SecureStorage.set(key, value, false, false, KeychainAccess.whenUnlockedThisDeviceOnly);
export async function initialize(data) {
  if (!configured) return null;
  connection = await SecureStorage.get(key, false, false);
  if (connection && (!connection.accessToken || !connection.workspaceId || !pageId(connection.parent?.id))) {
    connection = null;
    throw syncError("NOTION_CREDENTIAL_UNREADABLE");
  }
  if (connection) {
    // A system keychain can outlive application data. Never interpret an
    // erased application profile as an instruction to delete its cloud rows.
    const state = await load(stateKey(connection.parent.id));
    if (!data.localId || connection.localId !== data.localId || state?.localId !== data.localId ||
        state.ledger?.version !== 1 || state.ledger.workspaceId !== connection.workspaceId) {
      connection = null;
      throw syncError("NOTION_STORAGE_INVALID");
    }
  }
  return publicInfo(connection);
}
export async function disconnect() {
  await SecureStorage.remove(key, false);
  connection = draft = proposal = null;
}
function client(credential, signal) {
  return createNotionApi(credential.accessToken, { fetch: nativeRequest, signal });
}
export function cancel() { draft = proposal = null; }
export async function authorize(signal) {
  cancel();
  if (!configured) throw syncError("NOTION_OAUTH_UNAVAILABLE");
  await SecureStorage.get(key, false, false);
  const session = await oauth.begin(signal);
  const expires = Date.now() + 600000;
  const result = await poll(session, expires, signal).finally(() => Browser.close().catch(() => {}));
  if (!result.accessToken || !result.refreshToken || !result.workspaceId || !result.botId) throw syncError("NOTION_INVALID_RESPONSE");
  if (connection && connection.workspaceId !== result.workspaceId) throw syncError("NOTION_BINDING_MISMATCH");
  const pages = await client(result, signal).list("/search", { filter: { value: "page", property: "object" } });
  signal.throwIfAborted();
  draft = { ...result, expires };
  return pages.filter(p => !p.in_trash && !p.archived && pageId(p.id) && (!connection || connection.parent.id === p.id))
    .map(p => ({ id: p.id, title: title(Object.values(p.properties).find(v => v.type === "title")?.title) || "未命名页面" }));
}
async function poll(session, expires, signal) {
  while (Date.now() < expires) {
    await wait(2200, null, { signal });
    const result = await oauth.result(session, signal);
    if (result) return result;
  }
  throw syncError("NOTION_OAUTH_EXPIRED");
}
const stateKey = parent => "notion:" + parent;
async function stateFor(parent, account, localId) {
  const stored = await load(stateKey(parent));
  if (!localId || connection && (connection.localId !== localId || stored?.localId !== localId))
    throw syncError("NOTION_STORAGE_INVALID");
  const state = stored?.localId === localId ? stored :
    { localId, ledger: { version: 1, extended: true, workspaceId: account.workspaceId }, conflicts: {} };
  if (state.ledger?.version !== 1) throw syncError("NOTION_STORAGE_INVALID");
  if (state.ledger.workspaceId !== account.workspaceId) throw syncError("NOTION_BINDING_MISMATCH");
  if (state.ledger.cooldown > Date.now()) throw syncError("NOTION_RATE_LIMITED");
  return state;
}
export async function plan(id, data, signal) {
  if (!draft || draft.expires <= Date.now()) throw syncError("NOTION_OAUTH_EXPIRED");
  if (!pageId(id) || connection && connection.parent.id !== id) throw syncError("NOTION_BINDING_MISMATCH");
  const remote = createRemote(client(draft, signal));
  const page = await remote.page(id);
  if (page.id !== id || page.archived || page.in_trash) throw syncError("NOTION_NOT_FOUND");
  await checkPageScope(client(draft, signal), page);
  const parent = { id, title: title(Object.values(page.properties).find(v => v.type === "title")?.title) };
  const state = await stateFor(id, draft, data.localId);
  const result = await previewSync({ data, extended: true, ledger: state.ledger, remote, parent: id, conflicts: Object.values(state.conflicts) });
  signal.throwIfAborted();
  proposal = { ...result, parent };
  return { ...publicInfo({ ...draft, parent }), summary: result.summary };
}
export async function bind(data, signal) {
  const previous = proposal;
  if (!previous) throw syncError("NOTION_PREVIEW_EXPIRED");
  await plan(previous.parent.id, data, signal);
  if (proposal.fingerprint !== previous.fingerprint || digest(proposal.parent) !== digest(previous.parent)) {
    cancel();
    throw syncError("NOTION_PREVIEW_CHANGED");
  }
  if (proposal.summary.protectedCount) throw syncError("NOTION_LOCAL_LINK");
  const parent = proposal.parent;
  const state = await stateFor(parent.id, draft, data.localId);
  Object.assign(state.ledger, proposal.binding);
  if (proposal.binding.databaseId) {
    delete state.ledger.databaseCreateAt;
    delete state.ledger.databaseMarker;
    delete state.ledger.expectEmpty;
  }
  await saveBinding(stateKey(parent.id), state, data);
  signal.throwIfAborted();
  const next = { ...draft, parent, localId: data.localId };
  await writeSecret(next);
  connection = next;
  cancel();
  return publicInfo(connection);
}

export async function status(data) {
  if (!connection) return {};
  const { ledger, conflicts } = await load(stateKey(connection.parent.id)) || { ledger: {}, conflicts: {} };
  return { pending: countPending(data, ledger), recovery: Object.keys(ledger.operations || {}).length + Number(Boolean(ledger.databaseCreateAt)),
    cooldown: ledger.cooldown || 0, error: ledger.problem, receiving: Boolean(ledger.pendingApply),
    conflicts: Object.values(conflicts).filter(record => !record.value.resolution)
      .map(record => ({ id: record.id, version: digest(record.value), variants: record.value.variants })) };
}

export async function runSync(workspace, mode, signal, decision) {
  if (!connection) throw syncError("NOTION_UNAUTHORIZED");
  const parent = connection.parent.id;
  const state = await stateFor(parent, connection, workspace.data.localId);
  const { ledger, conflicts } = state;
  const persist = () => save(stateKey(parent), state);
  // Recheck secure storage before a new request, including after resume.
  const credential = await SecureStorage.get(key, false, false);
  if (!credential || credential.accessToken !== connection.accessToken ||
    credential.parent?.id !== parent || credential.localId !== workspace.data.localId || credential.workspaceId !== connection.workspaceId) throw syncError("NOTION_CREDENTIAL_UNREADABLE");
  const read = async () => workspace.data;
  const apply = async prepare => {
    const updated = await prepare(workspace.data);
    signal.throwIfAborted();
    if (updated) {
      await saveWorkspace(workspace.data, updated);
      workspace.data = updated;
    }
  };
  const preserveConflict = async record => { conflicts[record.id] = record; await persist(); };
  const execute = async () => {
    const remote = createRemote(client(connection, signal));
    const target = await remote.page(parent);
    if (target.object !== "page" || target.id !== parent || target.archived || target.in_trash) throw syncError("NOTION_NOT_FOUND");
    if (decision) {
      const conflict = conflicts[decision.id];
      if (!ledger.databaseId || !conflict || ledger.batch || Object.keys(ledger.operations || {}).length)
        throw syncError("NOTION_CONFLICT_STALE");
      const source = await remote.database(parent, ledger, persist, true);
      await remote.scan(source, ledger.entries, ledger.operations || {});
      await save("snapshot", workspace.data);
      await resolveConflict({ conflict, version: decision.version, choice: decision.choice,
        store: { read, applyCloud: apply }, normalize: data => data, ledger, persist, remote, source, preserveConflict, now: Date.now });
      return { resolved: true };
    }
    return synchronize({ read, apply, normalize: data => data, remote, signal, parent,
      mode: mode === "sync" && (ledger.databaseCreateAt || Object.keys(ledger.operations || {}).length) ? "verify" : mode,
      extended: true, ledger, persist, listConflicts: async () => Object.values(conflicts), preserveConflict });
  };
  try {
    let result;
    try { result = await execute(); }
    catch (error) {
      if (error.code !== "NOTION_UNAUTHORIZED") throw error;
      const fresh = await oauth.refresh(connection.refreshToken, signal);
      if (!fresh?.accessToken || !fresh.refreshToken || fresh.workspaceId !== connection.workspaceId ||
        fresh.botId !== connection.botId) throw syncError("NOTION_UNAUTHORIZED");
      const replacement = { ...connection, ...fresh };
      await writeSecret(replacement);
      connection = replacement;
      result = await execute();
    }
    delete ledger.problem;
    delete ledger.cooldown;
    await persist();
    return { ...result, conflicts: Object.values(conflicts).filter(item => !item.value.resolution).length };
  } catch (error) {
    if (error.name === "QuotaExceededError") error = syncError("NOTION_STORAGE_FULL");
    if (error.retryAfterMs) ledger.cooldown = Date.now() + error.retryAfterMs;
    if (/^NOTION_[A-Z_]+$/.test(error.code || "")) ledger.problem = error.code;
    await persist().catch(() => {});
    throw error;
  }
}
