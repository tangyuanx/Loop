const { syncError } = require("./error.cjs");
const { OAUTH_TIMEOUT } = require("./oauth.cjs");

function allowedNavigation(raw) {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password && !url.port
      && (/(^|\.)notion\.(so|com)$/.test(url.hostname)
        || ["accounts.google.com", "appleid.apple.com", "account.apple.com", "login.microsoftonline.com"].includes(url.hostname));
  } catch { return false; }
}

function authorizeInWindow({ BrowserWindow, parent, hidden = false, url, callback, signal }) {
  return new Promise((resolve, reject) => {
    const cancelled = () => finish(syncError("NOTION_OAUTH_CANCELLED"));
    if (signal?.aborted || !parent || parent.isDestroyed()) return reject(syncError("NOTION_OAUTH_CANCELLED"));
    if (!allowedNavigation(url) && !(hidden && /^http:\/\/127\.0\.0\.1:\d+\/v1\/oauth\/authorize\?/.test(url))) {
      return reject(syncError("NOTION_REQUEST_INVALID"));
    }
    const window = new BrowserWindow({
      parent, width: 540, height: 720, title: "登录 Notion", autoHideMenuBar: true, show: !hidden,
      webPreferences: {
        partition: "persist:notion-oauth", nodeIntegration: false, contextIsolation: true, sandbox: true,
        disableDialogs: true, devTools: false, ...(hidden ? { backgroundThrottling: false } : {}),
      },
    });
    const contents = window.webContents;
    const timer = setTimeout(() => finish(syncError("NOTION_OAUTH_EXPIRED")), OAUTH_TIMEOUT);
    let done = false;
    let closing = false;
    function finish(error, code) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancelled);
      parent.removeListener("closed", cancelled);
      if (!window.isDestroyed()) window.destroy();
      if (error) reject(error);
      else resolve(code);
    }
    function intercept(event) {
      if (event.isMainFrame === false) {
        if (callback.matches(event.url)) event.preventDefault();
        return;
      }
      if (callback.matches(event.url)) {
        event.preventDefault();
        try { finish(null, callback.consume(event.url)); }
        catch (error) { finish(error); }
      } else if (!allowedNavigation(event.url)) {
        event.preventDefault();
        finish(syncError("NOTION_OAUTH_BROWSER_REQUIRED"));
      }
    }
    // A close during load can reject loadURL before the native "closed" event.
    window.once("close", () => { closing = true; });
    window.once("closed", cancelled);
    parent.once("closed", cancelled);
    signal?.addEventListener("abort", cancelled, { once: true });
    const contentsSession = contents.session;
    contentsSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    contentsSession.setPermissionCheckHandler(() => false);
    contentsSession.on("will-download", preventDownload);
    window.once("closed", () => contentsSession.removeListener("will-download", preventDownload));
    function preventDownload(event) { event.preventDefault(); }
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-redirect", intercept);
    contents.on("will-navigate", intercept);
    contents.on("will-prevent-unload", event => event.preventDefault());
    contents.on("did-navigate", (_event, destination, status) => {
      if (destination === url && [400, 401].includes(status)) finish(syncError("NOTION_OAUTH_APP_INVALID"));
    });
    const networkFailure = () => {
      if (!closing && !window.isDestroyed()) finish(syncError("NOTION_NETWORK"));
    };
    contents.on("render-process-gone", networkFailure);
    contents.on("did-fail-load", (_event, code, _description, _url, main) => {
      if (main && code !== -3) networkFailure();
    });
    window.loadURL(url).catch(error => {
      if (error.code !== "ERR_ABORTED") networkFailure();
    });
  });
}

module.exports = { authorizeInWindow };
