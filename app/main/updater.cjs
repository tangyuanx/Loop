const fs = require("node:fs/promises");
const path = require("node:path");
const { CancellationToken } = require("electron-updater");
const { notesFromUpdateInfo, fetchUpdateReleaseNotes } = require("./update-release-notes.cjs");

const UPDATE_CHANNELS = Object.freeze({
  getState: "app-update:get-state",
  setAutomaticChecks: "app-update:set-automatic-checks",
  setActivePrompt: "app-update:set-active-prompt",
  setSkippedVersion: "app-update:set-skipped-version",
  check: "app-update:check",
  download: "app-update:download",
  cancelDownload: "app-update:cancel-download",
  install: "app-update:install",
  openReleasePage: "app-update:open-release-page",
  state: "app-update:state",
});

const DEFAULT_STARTUP_DELAY_MS = 25_000;
const DEFAULT_INTERVAL_MS = 2 * 60 * 60 * 1_000;
const DEFAULT_ACTIVITY_COOLDOWN_MS = 30 * 60 * 1_000;
const PREFERENCES_FILE = "update-preferences.json";
const REPOSITORY_RELEASES_BASE = "https://github.com/tangyuanx/Loop/releases";

function createUpdateController({
  app,
  BrowserWindow,
  ipcMain,
  autoUpdater,
  platform = process.platform,
  installDirectory = "",
  startupDelayMs = DEFAULT_STARTUP_DELAY_MS,
  intervalMs = DEFAULT_INTERVAL_MS,
  activityCooldownMs = DEFAULT_ACTIVITY_COOLDOWN_MS,
  fileSystem = fs,
  prepareInstall = async () => true,
  onInstallFailure = () => {},
  fetchReleaseNotes = null,
  openReleasePage = null,
} = {}) {
  if (!app || !BrowserWindow || !ipcMain || !autoUpdater) {
    throw new TypeError("Updater controller requires Electron app, BrowserWindow, ipcMain, and autoUpdater.");
  }

  const macInstaller = platform === "darwin";
  const supportedPlatform = platform === "win32" || macInstaller;
  const supported = Boolean(app.isPackaged && supportedPlatform);
  const unsupportedReason = app.isPackaged ? "platform-unsupported" : "development";
  let state = {
    status: supported ? "idle" : "unsupported",
    supported,
    macInstaller,
    unsupportedReason: supported ? "" : unsupportedReason,
    automaticChecks: true,
    activePrompt: true,
    skippedVersion: "",
    currentVersion: sanitizeVersion(app.getVersion?.()),
    version: "",
    releaseDate: "",
    releaseNotes: [],
    releaseNotesStatus: "idle",
    size: 0,
    percent: 0,
    transferred: 0,
    total: 0,
    bytesPerSecond: 0,
    lastCheckedAt: "",
    sameVersionOnRecheck: false,
    errorCode: "",
    retryAction: "check",
    preferenceError: "",
  };
  let startupTimer = null;
  let intervalTimer = null;
  let started = false;
  let userApprovedInstall = false;
  let checkInFlight = false;
  let installInFlight = null;
  let preferenceQueue = Promise.resolve();
  let notesRequest = 0;
  let lastCheckAttemptAt = 0;
  let activeCancellationToken = null;

  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.fullChangelog = true;
  autoUpdater.allowPrerelease = state.currentVersion.includes("-");
  if (platform === "win32" && supported && typeof installDirectory === "string" && installDirectory.trim()) {
    autoUpdater.installDirectory = installDirectory;
  }

  const preferencesPath = () => path.join(app.getPath("userData"), PREFERENCES_FILE);

  function getState() {
    return { ...state, releaseNotes: state.releaseNotes.map((entry) => ({ ...entry })) };
  }

  function updateState(patch, { broadcast = true } = {}) {
    state = { ...state, ...patch };
    if (broadcast) broadcastState();
    return getState();
  }

  function broadcastState() {
    const snapshot = getState();
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window?.isDestroyed?.()) window.webContents?.send?.(UPDATE_CHANNELS.state, snapshot);
    }
  }

  async function loadPreferences() {
    try {
      const parsed = JSON.parse(await fileSystem.readFile(preferencesPath(), "utf8"));
      const patch = {};
      if (typeof parsed.automaticChecks === "boolean") patch.automaticChecks = parsed.automaticChecks;
      if (typeof parsed.activePrompt === "boolean") patch.activePrompt = parsed.activePrompt;
      if (typeof parsed.skippedVersion === "string") patch.skippedVersion = sanitizeVersion(parsed.skippedVersion);
      if (Object.keys(patch).length) updateState(patch, { broadcast: false });
    } catch (error) {
      if (error?.code !== "ENOENT") console.warn("Unable to read update preferences.", safeErrorCode(error));
    }
  }

  async function savePreferences({ automaticChecks, activePrompt, skippedVersion }) {
    const temporary = `${preferencesPath()}.tmp`;
    const payload = { automaticChecks };
    if (activePrompt === false) payload.activePrompt = false;
    if (skippedVersion) payload.skippedVersion = skippedVersion;
    try {
      await fileSystem.mkdir(app.getPath("userData"), { recursive: true });
      await fileSystem.writeFile(
        temporary,
        `${JSON.stringify(payload, null, 2)}\n`,
        "utf8",
      );
      await fileSystem.rename(temporary, preferencesPath());
    } catch (error) {
      await fileSystem.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }

  function clearSchedule() {
    if (startupTimer) clearTimeout(startupTimer);
    if (intervalTimer) clearInterval(intervalTimer);
    startupTimer = null;
    intervalTimer = null;
  }

  function scheduleAutomaticChecks(delay = startupDelayMs) {
    clearSchedule();
    if (!supported || !state.automaticChecks) return;
    startupTimer = setTimeout(() => void checkForUpdates("automatic"), Math.max(0, delay));
    startupTimer.unref?.();
    intervalTimer = setInterval(() => void checkForUpdates("automatic"), Math.max(60_000, intervalMs));
    intervalTimer.unref?.();
  }

  function updatePreferences(patchFn) {
    const operation = preferenceQueue.then(async () => {
      const next = patchFn({
        automaticChecks: state.automaticChecks,
        activePrompt: state.activePrompt,
        skippedVersion: state.skippedVersion,
      });
      try {
        await savePreferences(next);
      } catch (error) {
        updateState({ preferenceError: safeErrorCode(error) });
        throw error;
      }
      const automaticChanged = next.automaticChecks !== state.automaticChecks;
      updateState({ ...next, preferenceError: "" });
      if (automaticChanged) {
        if (next.automaticChecks) scheduleAutomaticChecks(1_500);
        else clearSchedule();
      }
      return getState();
    });
    preferenceQueue = operation.catch(() => {});
    return operation;
  }

  function setAutomaticChecks(value) {
    return updatePreferences((current) => ({ ...current, automaticChecks: value === true }));
  }

  function setActivePrompt(value) {
    return updatePreferences((current) => ({ ...current, activePrompt: value === true }));
  }

  function setSkippedVersion(value) {
    return updatePreferences((current) => ({ ...current, skippedVersion: sanitizeVersion(value) }));
  }

  function checkOnActivity() {
    if (!supported || !state.automaticChecks) return Promise.resolve(getState());
    if (Date.now() - lastCheckAttemptAt < Math.max(0, activityCooldownMs)) return Promise.resolve(getState());
    return checkForUpdates("automatic");
  }

  async function checkForUpdates(source = "manual") {
    if (!supported || checkInFlight || ["checking", "downloading", "downloaded", "preparing", "installing"].includes(state.status)) return getState();
    checkInFlight = true;
    lastCheckAttemptAt = Date.now();
    notesRequest += 1;
    updateState({
      status: "checking",
      errorCode: "",
      percent: 0,
      transferred: 0,
      total: 0,
      bytesPerSecond: 0,
      checkSource: source === "automatic" ? "automatic" : "manual",
      sameVersionOnRecheck: false,
      retryAction: "check",
      releaseNotes: [],
      releaseNotesStatus: "idle",
    });
    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      setError(error);
    } finally {
      checkInFlight = false;
    }
    return getState();
  }

  async function downloadUpdate() {
    if (!supported || !(state.status === "available"
      || (state.status === "error" && state.retryAction === "download" && state.version))) return getState();
    userApprovedInstall = false;
    const token = !macInstaller && typeof CancellationToken === "function" ? new CancellationToken() : null;
    activeCancellationToken = token;
    updateState({ status: "downloading", errorCode: "", percent: 0, retryAction: "download" });
    try {
      await (token ? autoUpdater.downloadUpdate(token) : autoUpdater.downloadUpdate());
    } catch (error) {
      userApprovedInstall = false;
      if (token?.cancelled) {
        updateState({ status: "available", percent: 0, transferred: 0, bytesPerSecond: 0, errorCode: "" });
      } else {
        setError(error);
      }
    } finally {
      if (activeCancellationToken === token) activeCancellationToken = null;
    }
    return getState();
  }

  function cancelDownload() {
    if (!supported || state.status !== "downloading") return getState();
    let cancelled = false;
    if (typeof autoUpdater.cancelDownload === "function") {
      cancelled = Boolean(autoUpdater.cancelDownload());
    } else if (activeCancellationToken && typeof activeCancellationToken.cancel === "function") {
      activeCancellationToken.cancel();
      cancelled = true;
    }
    if (!cancelled || !macInstaller) {
      userApprovedInstall = false;
      updateState({ status: "available", percent: 0, transferred: 0, bytesPerSecond: 0, errorCode: "" });
    }
    return getState();
  }

  async function openRelease(version = state.version) {
    if (typeof openReleasePage !== "function") return false;
    const clean = sanitizeVersion(version);
    const url = clean ? `${REPOSITORY_RELEASES_BASE}/tag/v${clean}` : REPOSITORY_RELEASES_BASE;
    await openReleasePage(url);
    return true;
  }

  function installUpdate() {
    if (state.status === "error" && state.retryAction === "install" && state.version) {
      updateState({ status: "downloaded", errorCode: "" });
    }
    if (!supported || state.status !== "downloaded") return getState();
    userApprovedInstall = true;
    return installDownloadedUpdate();
  }

  function installDownloadedUpdate() {
    if (!supported || !userApprovedInstall || state.status !== "downloaded") return Promise.resolve(getState());
    if (installInFlight) return installInFlight;
    installInFlight = (async () => {
      updateState({ status: "preparing", errorCode: "", retryAction: "install" });
      let prepared = false;
      try {
        prepared = await prepareInstall();
      } catch (error) {
        updateState({ status: "downloaded", errorCode: safeErrorCode(error) });
        userApprovedInstall = false;
        return getState();
      }
      if (!prepared) {
        updateState({ status: "downloaded", errorCode: "INSTALL_PREPARATION_FAILED" });
        userApprovedInstall = false;
        return getState();
      }
      updateState({ status: "installing", errorCode: "" });
      try {
        if (macInstaller) {
          await autoUpdater.quitAndInstall();
        } else {
          autoUpdater.quitAndInstall(true, true);
        }
      } catch (error) {
        userApprovedInstall = false;
        onInstallFailure();
        if (error?.code === "UPDATE_MAC_INSTALLER_MISSING") updateState({ retryAction: "download" }, { broadcast: false });
        setError(error);
      }
      return getState();
    })().finally(() => {
      installInFlight = null;
    });
    return installInFlight;
  }

  function setError(error) {
    userApprovedInstall = false;
    updateState({
      status: "error",
      errorCode: classifyUpdateError(error),
      percent: 0,
      bytesPerSecond: 0,
    });
  }

  autoUpdater.on("checking-for-update", () => {
    updateState({ status: "checking", errorCode: "" });
  });
  autoUpdater.on("update-available", (info) => {
    const request = ++notesRequest;
    const releaseNotes = notesFromUpdateInfo(info, state.currentVersion);
    const file = Array.isArray(info?.files) ? info.files[0] : null;
    const version = sanitizeVersion(info?.version);
    updateState({
      status: "available",
      version,
      sameVersionOnRecheck: state.checkSource === "manual" && Boolean(version) && state.version === version,
      releaseDate: sanitizeDate(info?.releaseDate),
      releaseNotes,
      releaseNotesStatus: fetchReleaseNotes ? "loading" : "partial",
      size: safeNumber(file?.size),
      lastCheckedAt: new Date().toISOString(),
      errorCode: "",
    });
    if (fetchReleaseNotes) {
      const targetVersion = state.version;
      void fetchUpdateReleaseNotes({
        fetch: fetchReleaseNotes, currentVersion: state.currentVersion, targetVersion, fallback: releaseNotes,
      }).then((result) => {
        if (request === notesRequest && state.version === targetVersion) updateState(result);
      });
    }
  });
  autoUpdater.on("update-not-available", () => {
    notesRequest += 1;
    userApprovedInstall = false;
    updateState({
      status: "latest",
      version: "",
      sameVersionOnRecheck: false,
      releaseDate: "",
      releaseNotes: [],
      releaseNotesStatus: "idle",
      size: 0,
      lastCheckedAt: new Date().toISOString(),
      errorCode: "",
    });
  });
  autoUpdater.on("download-progress", (progress) => {
    updateState({
      status: "downloading",
      percent: clampPercent(progress?.percent),
      transferred: safeNumber(progress?.transferred),
      total: safeNumber(progress?.total),
      bytesPerSecond: safeNumber(progress?.bytesPerSecond),
    });
  });
  autoUpdater.on("update-downloaded", (info) => {
    updateState({
      status: "downloaded",
      version: sanitizeVersion(info?.version || state.version),
      percent: 100,
      transferred: state.total || state.transferred,
      errorCode: "",
    });
  });
  autoUpdater.on("update-cancelled", () => {
    userApprovedInstall = false;
    updateState({ status: "available", percent: 0, transferred: 0, bytesPerSecond: 0 });
  });
  autoUpdater.on("error", setError);

  function registerIpc() {
    ipcMain.handle(UPDATE_CHANNELS.getState, () => getState());
    ipcMain.handle(UPDATE_CHANNELS.setAutomaticChecks, (_event, value) => setAutomaticChecks(value));
    ipcMain.handle(UPDATE_CHANNELS.setActivePrompt, (_event, value) => setActivePrompt(value));
    ipcMain.handle(UPDATE_CHANNELS.setSkippedVersion, (_event, value) => setSkippedVersion(value));
    ipcMain.handle(UPDATE_CHANNELS.check, () => checkForUpdates("manual"));
    ipcMain.handle(UPDATE_CHANNELS.download, () => downloadUpdate());
    ipcMain.handle(UPDATE_CHANNELS.cancelDownload, () => cancelDownload());
    ipcMain.handle(UPDATE_CHANNELS.install, () => installUpdate());
    ipcMain.handle(UPDATE_CHANNELS.openReleasePage, (_event, version) => openRelease(version));
  }

  async function start({ schedule = true } = {}) {
    if (started) return getState();
    started = true;
    await loadPreferences();
    broadcastState();
    if (schedule) scheduleAutomaticChecks();
    return getState();
  }

  function stop() {
    notesRequest += 1;
    clearSchedule();
  }

  return {
    registerIpc,
    start,
    stop,
    getState,
    setAutomaticChecks,
    setActivePrompt,
    setSkippedVersion,
    checkOnActivity,
    checkForUpdates,
    downloadUpdate,
    cancelDownload,
    installUpdate,
    openRelease,
  };
}

function sanitizeVersion(value) {
  return String(value || "").replace(/[^0-9A-Za-z.+-]/g, "").slice(0, 64);
}

function sanitizeDate(value) {
  const date = new Date(value || "");
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}

function safeNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

function clampPercent(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(100, Math.round(number * 10) / 10));
}

function safeErrorCode(error) {
  const code = String(error?.code || "UPDATE_FAILED").replace(/[^0-9A-Z_.-]/gi, "").slice(0, 64);
  return code || "UPDATE_FAILED";
}

function classifyUpdateError(error) {
  const code = safeErrorCode(error).toUpperCase();
  const message = `${error?.message || ""} ${error?.stack || ""}`.toLowerCase();

  if (
    code === "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" ||
    /cannot find (?:channel )?["']?latest(?:-[a-z0-9-]+)?\.yml/.test(message) ||
    (/latest(?:-[a-z0-9-]+)?\.yml/.test(message) && /\b404\b|not found/.test(message))
  ) {
    return "UPDATE_METADATA_MISSING";
  }
  if (code === "ERR_UPDATER_INVALID_UPDATE_INFO" || /cannot parse update info|invalid update info/.test(message)) {
    return "UPDATE_METADATA_INVALID";
  }
  if (code === "ERR_UPDATER_NO_PUBLISHED_VERSIONS" || /no published versions|unable to find latest version/.test(message)) {
    return "UPDATE_RELEASE_NOT_FOUND";
  }
  if (code === "ETIMEDOUT" || code === "ERR_TIMED_OUT" || /timed?\s*out|timeout/.test(message)) {
    return "UPDATE_TIMEOUT";
  }
  if (
    ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ECONNRESET", "ENETUNREACH", "EHOSTUNREACH", "ERR_NETWORK", "ERR_INTERNET_DISCONNECTED"].includes(code) ||
    /net::err_(?:name_not_resolved|internet_disconnected|connection_refused|connection_reset|network_changed)/.test(message)
  ) {
    return "UPDATE_NETWORK_UNAVAILABLE";
  }
  if (/certificate|cert_|ssl|tls/.test(`${code.toLowerCase()} ${message}`)) return "UPDATE_TLS_FAILED";
  if (/\b429\b|rate.?limit/.test(message)) return "UPDATE_RATE_LIMITED";
  if (/\b403\b|forbidden/.test(message)) return "UPDATE_ACCESS_DENIED";
  if (/sha512|checksum|signature/.test(message)) return "UPDATE_INTEGRITY_FAILED";
  return code;
}

module.exports = {
  UPDATE_CHANNELS,
  classifyUpdateError,
  createUpdateController,
  sanitizeVersion,
};
