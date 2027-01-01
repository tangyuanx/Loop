/**
 * Loop -- Electron main process
 *
 * Responsibilities:
 *   - Create and manage the BrowserWindow
 *   - Register IPC handlers (storage, clipboard, PDF export)
 *   - Handle external URL navigation
 *   - Manage application menu
 */

const { app, BrowserWindow, WebContentsView, Menu, Notification, clipboard, dialog, globalShortcut, ipcMain, nativeImage, net, powerMonitor, safeStorage, screen, session, shell } = require("electron");
const {registerKnowledgeResources}=require('./knowledge-resources.cjs');

// Match the bundled Chinese outlines with grayscale coverage on Windows.
// LCD color fringes make the dense CJK strokes look heavier than on macOS;
// the shared font and coverage policy must be validated together.
// Keep display DPI and GPU acceleration under native control.
if (process.platform === "win32") app.commandLine.appendSwitch("disable-lcd-text");

const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { autoUpdater } = require("electron-updater");
const { BugReportClientError, createBugReportClient } = require("./bug-report-client.cjs");
const { dataFilePath, normalizeTaskData, readTaskData, verifyTaskWorkspace, writeTaskData } = require("./storage.cjs");
const { createNotionController } = require("./notion-sync/controller.cjs");
const { oauthOrigin } = require("./notion-sync/oauth.cjs");
const { authorizeInWindow } = require("./notion-sync/oauth-window.cjs");
const { authorizeInBrowser } = require("./notion-sync/oauth-loopback.cjs");
const { assetSourcePaths, createKnowledgePathGate, deniedPathResult } = require("./knowledge-access.cjs");
const dataMaintenance = require("./data-maintenance.cjs");
const { registerTaskShare } = require("./task-share-service.cjs");
const { taskShareStore } = require("./task-share-store.cjs");
const { recoverAssetImports, managedAsset } = require("./task-share-assets.cjs");
const { importDefaultExampleTask } = require("./default-task-seed.cjs");
const { prepareManagedKnowledgeSave } = require("./task-share-first-save.cjs");
const { atomicOutput, limits: taskShareLimits } = require("./task-share-archive.cjs");
let taskStore;
let notionSync;
const {
  chooseKnowledgeDirectory,
  chooseKnowledgeDocument,
  moveKnowledgeDocument,
  readKnowledgeDocument,
  renameKnowledgeDocument,
  saveKnowledgeDocument,
} = require("./knowledge-file.cjs");
const { createKnowledgeFileWatcher } = require("./knowledge-watcher.cjs");
const { stageKnowledgeAssets } = require("./knowledge-assets.cjs");
const { noteDocumentHtml, readyNoteDocument } = require("./knowledge-export.cjs");
const {
  deleteKnowledgeRecovery,
  readKnowledgeRecovery,
  writeKnowledgeRecovery,
} = require("./recovery.cjs");
const { clearBackupStaging, exportWorkspaceBackup, stageWorkspaceBackup } = require("./workspace-backup.cjs");
const { finishUpgradeRecovery, prepareUpgradeVerification, runUpgradeVerification, upgradeRecoveryPath } = require("./upgrade-verification.cjs");
const { createAutomaticBackupController, workspaceDiskUsage } = require("./automatic-backups.cjs");
const { createRecentlyDeletedRetention } = require("./recently-deleted-retention.cjs");
const { createTodayWidgetController } = require("./today-widget.cjs");
const { createDeadlineReminderController } = require("./deadline-reminders.cjs");
const { createUpdateController } = require("./updater.cjs");
const { acknowledgeMacUpdate, createMacInstallerUpdater } = require("./mac-update.cjs");
const { APP_DISPLAY_NAME, DESKTOP_APP_ID, configureDesktopIdentity } = require("./app-identity.cjs");
const { createPointerContinuity } = require("./pointer-continuity.cjs");
const {
  importBackup,
  recoverInterruptedRestore,
  recoverLegacyUserData,
} = require("./data-continuity.cjs");

const desktopIdentity = configureDesktopIdentity(app);
// Development-only UI acceptance runs use an explicit, disposable profile.
const hiddenUiTest = !app.isPackaged && process.argv.includes("--loop-ui-test-hidden");
if (hiddenUiTest && !path.isAbsolute(process.env.LOOP_USER_DATA_DIR || "")) {
  throw new Error("Hidden UI tests require an absolute LOOP_USER_DATA_DIR.");
}
if (hiddenUiTest && process.env.LOOP_UI_WINDOW_AUDIT) {
  // Record from before the first BrowserWindow, including windows destroyed
  // before the inspector or final checks run.
  const { appendFileSync } = require("node:fs");
  const { openHiddenWindowAudit } = require("./hidden-window-audit.cjs");
  const audit = openHiddenWindowAudit(process.env.LOOP_USER_DATA_DIR,
    process.env.LOOP_UI_WINDOW_AUDIT, process.env.LOOP_UI_WINDOW_AUDIT_IDENTITY);
  app.on("browser-window-created", (_event, window) => {
    const record = type => appendFileSync(audit, JSON.stringify({
      type, id: window.id, visible: window.isVisible(), focused: window.isFocused(),
    }) + "\n");
    record("created");
    window.on("show", () => record("show"));
    window.on("focus", () => record("focus"));
  });
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();
app.on("second-instance", () => {
  if (hiddenUiTest || !mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});
/**
 * Create the main application window.
 * Sets up preload, CSP, and external link handling.
 */

const isMac = process.platform === "darwin";

/**
 * Phase25 -- integrated title bar.
 *
 * The application header is one 48px row that also owns the window controls, so
 * the platform's own controls are kept and only the separate title strip is
 * removed. `titleBarStyle: "hidden"` keeps the native frame capabilities (resize
 * edges, shadow/rounded corners, system menu, Snap and full screen); macOS keeps
 * its traffic lights at a calibrated position and Windows/Linux keep the
 * window-controls overlay at the header's height.
 */
const HEADER_HEIGHT = 48;
const WINDOW_HEADER_THEMES = {
  light: { color: "#f2f3f5", symbolColor: "#15171c" },
  dark: { color: "#121316", symbolColor: "#eceef2" },
};
// Calibrated against the frozen Demo's Mac identity (probe/phase25/
// calibrate-traffic.cjs, measured on the real window image): macOS draws 14px
// controls at its own 23px centre spacing, so only the group origin is ours to
// choose. x=9 puts the close control's centre at 15.5px, exactly the Demo mock's
// centre, and y=17 puts it at 23.5px, the centre of the 47px content row. The
// remaining 2px size and 6px spacing of the last control are macOS's own drawing
// and cannot be changed from Electron (see the phase25 report).
const MAC_TRAFFIC_LIGHT_POSITION = { x: 16, y: 18 };
const WINDOW_STATE_EVENTS = [
  "maximize",
  "unmaximize",
  "enter-full-screen",
  "leave-full-screen",
  "focus",
  "blur",
  "minimize",
  "restore",
];
let updateController = null;
let todayWidgetController = null;
let deadlineReminderController = null;
let mainWindow = null;
let knowledgeResources = null;
let pointerContinuity = null;
let isQuitting = false;
let updateInstallPrepared = false;
let releaseUpgradeWriteLock = null;
let recoveryShutdownWaitingFor = null;
let recoveryShutdownTimer = null;
let recoveryShutdownRequest = 0;
let workspaceProtection = null;
let workspaceUpgradeResult = null;
let automaticBackupController = null;
let automaticBackupEnabled = true;
const RECOVERY_SHUTDOWN_TIMEOUT_MS = 10000;
let updateInstallPreparation = null;
const UPDATE_INSTALL_PREPARATION_TIMEOUT_MS = 10_000;
const knowledgeWatcher = createKnowledgeFileWatcher({
  onChange: (event) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("knowledge-file:changed", event);
  },
});

function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
  const window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 1024,
    minHeight: 680,
    title: APP_DISPLAY_NAME,
    backgroundColor: "#f2f3f5",
    show: false,
    autoHideMenuBar: true,
    ...windowChromeOptions(),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      ...(hiddenUiTest ? { backgroundThrottling: false } : {}),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = window;
  knowledgeResources?.bindWindow(window);
  pointerContinuity?.attach(window);
  // The renderer mirrors real window state (active / maximized / full screen)
  // instead of tracking its own clicks, so every platform event is forwarded.
  for (const eventName of WINDOW_STATE_EVENTS) window.on(eventName, () => publishWindowState(window));
/**
 * Open external URLs (http/https/mailto) in the system browser.
 * @param {string} url - URL to open
 */

  window.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
  window.once("ready-to-show", () => {
    if (hiddenUiTest) return;
    window.show();
    if (isMac) void acknowledgeMacUpdate().catch(error =>
      console.error("Unable to confirm Mac update startup.", error.code));
  });
/**
 * Register all IPC handlers for storage, clipboard, and export.
 */

  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url);
    return { action: "deny" };
  });

  window.webContents.on("will-navigate", (event, url) => {
    if (url !== window.webContents.getURL()) {
      event.preventDefault();
      openExternalUrl(url);
    }
  });
  window.on("closed", () => {
    if (mainWindow !== window) return;
    knowledgeResources?.closeAll();
    mainWindow = null;
    knowledgeWatcher.closeAll();
    if (!isQuitting && !updateInstallPrepared) app.quit();
  });
  window.on("close", (event) => {
    if (isQuitting) return;
    event.preventDefault();
    app.quit();
  });
  return window;
}

/** Native window chrome for the Phase25 integrated header. */
function windowChromeOptions() {
  const options = { titleBarStyle: "hidden" };
  if (isMac) options.trafficLightPosition = { ...MAC_TRAFFIC_LIGHT_POSITION };
  else options.titleBarOverlay = { ...WINDOW_HEADER_THEMES.light, height: HEADER_HEIGHT };
  return options;
}

function windowStateOf(win) {
  return {
    focused: win.isFocused(),
    maximized: win.isMaximized(),
    fullScreen: win.isFullScreen(),
    minimized: win.isMinimized(),
  };
}

function publishWindowState(win) {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  win.webContents.send("window-controls:state", windowStateOf(win));
}

function normalizeHexColor(value) {
  const text = String(value || "").trim();
  return /^#[0-9a-f]{6}$/i.test(text) ? text.toLowerCase() : "";
}

/**
 * Phase25 window chrome bridge: read-only state plus the overlay colours.
 * The window controls themselves stay native, so this exposes no window action;
 * every request is bound to the main window's own webContents.
 */
function registerWindowChromeHandlers() {
  const senderWindow = (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return win && win === mainWindow && !win.isDestroyed() ? win : null;
  };
  ipcMain.handle("window-controls:get-state", (event) => {
    const win = senderWindow(event);
    return win ? windowStateOf(win) : null;
  });
  ipcMain.handle("window-controls:set-chrome-colors", (event, payload) => {
    const win = senderWindow(event);
    if (!win) return { success: false, code: "UNKNOWN_WINDOW" };
    if (isMac) return { success: false, code: "NO_NATIVE_OVERLAY" };
    const color = normalizeHexColor(payload?.background);
    const symbolColor = normalizeHexColor(payload?.symbol);
    const height = Number(payload?.height);
    if (!color || !symbolColor || !Number.isInteger(height) || height < 24 || height > 120) {
      return { success: false, code: "INVALID_CHROME" };
    }
    try {
      win.setTitleBarOverlay({ color, symbolColor, height });
    } catch (error) {
      return { success: false, code: "OVERLAY_UNAVAILABLE" };
    }
    return { success: true };
  });
}

function openExternalUrl(url) {
  if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
}

function workspaceBackupAppDataPath() {
  return desktopIdentity.usesExplicitProfile
    ? path.join(app.getPath("userData"), ".isolated-backups")
    : app.getPath("appData");
}

function workspaceUpgradeOptions() {
  const allowInstaller = process.platform === "win32" && app.isPackaged && !desktopIdentity.usesExplicitProfile;
  return {
    userDataPath: app.getPath("userData"),
    appDataPath: workspaceBackupAppDataPath(),
    version: app.getVersion(),
    installDirectory: allowInstaller ? path.dirname(process.execPath) : "",
    allowInstaller,
  };
}

function openUpgradeReleases() {
  const version = workspaceUpgradeResult?.previousVersion;
  const base = "https://github.com/tangyuanx/Loop/releases";
  return shell.openExternal(version ? base + "/tag/v" + encodeURIComponent(version) : base);
}

function resetRecoveryShutdown() {
  if (recoveryShutdownTimer) clearTimeout(recoveryShutdownTimer);
  recoveryShutdownTimer = null;
  recoveryShutdownWaitingFor = null;
}

async function finishRecoveryShutdown() {
  clearTimeout(recoveryShutdownTimer);
  recoveryShutdownTimer = null;
  try {
    await notionSync?.beforeQuit();
  } finally {
    resetRecoveryShutdown();
    isQuitting = true;
    app.quit();
  }
}

function cancelRecoveryShutdown(window, message = "") {
  resetRecoveryShutdown();
  if (window && !window.isDestroyed()) window.webContents.send("knowledge-recovery:quit-canceled", message);
}

function flushBeforeQuit(window, discardCreateDraft = false) {
  const request = ++recoveryShutdownRequest;
  recoveryShutdownTimer = setTimeout(() => {
    void confirmUnsavedQuit(window, "Loop 还没有收到保存完成的确认。");
  }, RECOVERY_SHUTDOWN_TIMEOUT_MS);
  window.webContents.send("knowledge-recovery:flush-and-quit", discardCreateDraft, request);
}

function requestRecoveryShutdown(event) {
  if (recoveryShutdownWaitingFor === null && (!mainWindow || mainWindow.isDestroyed())) return false;
  event.preventDefault();
  if (recoveryShutdownWaitingFor !== null) return true;
  recoveryShutdownWaitingFor = mainWindow.webContents.id;
  flushBeforeQuit(mainWindow);
  return true;
}

async function confirmCreateDraftQuit(window) {
  clearTimeout(recoveryShutdownTimer);
  recoveryShutdownTimer = null;
  try {
    const { response } = await dialog.showMessageBox(window, {
      type: "warning",
      title: "有未提交的草稿",
      message: "还有未提交的新建草稿。",
      detail: "放弃并退出后，草稿内容将不会保留。",
      buttons: ["返回编辑", "放弃并退出"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (response === 1 && !window.isDestroyed()) {
      flushBeforeQuit(window, true);
      return;
    }
  } catch (error) {
    console.error("Unable to confirm whether to discard the creation draft.", error);
  }
  cancelRecoveryShutdown(window);
}

async function confirmUnsavedQuit(window, message) {
  clearTimeout(recoveryShutdownTimer);
  recoveryShutdownTimer = null;
  let response;
  try {
    ({ response } = await dialog.showMessageBox(window, {
      type: "warning",
      title: "退出 Loop",
      message,
      detail: "放弃并退出会丢失尚未保存的修改。",
      buttons: ["返回编辑", "放弃未保存内容并退出"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    }));
  } catch (error) {
    console.error("Unable to confirm whether to quit without saving.", error);
  }
  if (response !== 1) {
    cancelRecoveryShutdown(window, message);
    return;
  }

  dataMaintenance.begin("quit-without-saving");
  // Skip renderer beforeunload, which would queue another draft save. Let any
  // file write already in progress finish its replacement or rollback.
  if (!window.isDestroyed()) window.destroy();
  await dataMaintenance.waitForWrites();
  finishRecoveryShutdown();
}

function describeWorkspaceProtection(error, { restoreAllowed = true } = {}) {
  const messages = {
    CORRUPT_TASK_DATA: "现有任务数据损坏。原文件已保留，请选择校验过的备份恢复工作区。",
    MISSING_TASK_DATA: "已有工作区的任务文件缺失。请选择备份恢复工作区。",
    UNSUPPORTED_DATA_VERSION: "此工作区由更高版本的 Loop 保存。请使用支持该数据版本的 Loop 打开。",
    TASK_IMAGE_MISSING: "工作区中的图片文件缺失。请从包含图片的备份恢复。",
    TASK_IMAGE_INVALID: "工作区中的图片校验失败。请从包含图片的备份恢复。",
    CORRUPT_KNOWLEDGE_RECOVERY: "笔记的恢复草稿损坏。原文件已保留，请从备份恢复。",
    UNSUPPORTED_KNOWLEDGE_RECOVERY_VERSION: "笔记草稿由更高版本的 Loop 写入。请使用支持该草稿版本的 Loop 打开。",
    RESTORE_RECOVERY_FAILED: "上次恢复在完成前中断，自动恢复暂时无法完成。请保留工作区和安全备份，检查磁盘及权限后重启 Loop。",
  };
  const message = messages[error?.code] || "Loop 无法安全读取现有工作区。请检查磁盘与权限，或选择备份恢复。";
  return {
    message: error?.safetyBackupPath ? `${message} 安全备份位于 ${error.safetyBackupPath}` : message,
    restoreAllowed: restoreAllowed && !["UNSUPPORTED_DATA_VERSION", "UNSUPPORTED_KNOWLEDGE_RECOVERY_VERSION"].includes(error?.code),
  };
}

async function stopRuntimeForUpdateInstall() {
  automaticBackupController?.stop();
  knowledgeWatcher.closeAll();
  updateController?.stop();
  todayWidgetController?.stop();
  await deadlineReminderController?.stop();
}

function resetUpdateInstallPreparation() {
  releaseUpgradeWriteLock?.();
  releaseUpgradeWriteLock = null;
  updateInstallPrepared = false;
}

async function withProfileWriteBarrier(reason, operation) {
  dataMaintenance.assertWritable();
  const release = dataMaintenance.begin(reason);
  try {
    await dataMaintenance.waitForWrites();
    return await operation();
  } finally {
    release();
  }
}

function serializeProfileBackup(operation) {
  return taskStore.serialize(() => withProfileWriteBarrier("workspace-backup", operation));
}

async function finishUpdateInstallPreparation(success) {
  if (!updateInstallPreparation) return;
  if (updateInstallPreparation.finalizing) return;
  updateInstallPreparation.finalizing = true;
  const { resolve, timer } = updateInstallPreparation;
  clearTimeout(timer);
  if (!success) {
    updateInstallPreparation = null;
    resolve(false);
    return;
  }
  try {
    const backup = async () => {
      dataMaintenance.assertWritable();
      releaseUpgradeWriteLock = dataMaintenance.begin("update-install");
      await dataMaintenance.waitForWrites();
      await prepareUpgradeVerification({
        appDataPath: workspaceBackupAppDataPath(),
        userDataPath: app.getPath("userData"),
        currentVersion: app.getVersion(),
        targetVersion: updateController?.getState()?.version,
      });
    };
    if (taskStore) await taskStore.serialize(backup);
    else await backup();
    // Stop auxiliary windows, shortcuts, watchers, and timers before the
    // updater launches NSIS. This shortens the interval in which a Loop child
    // process can keep the previous installation directory locked.
    if (process.platform === "win32") await stopRuntimeForUpdateInstall();
    // `quitAndInstall` closes windows before `before-quit`, so the renderer and
    // the verified byte-level backup are both complete before this flag is set.
    updateInstallPrepared = true;
    resolve(true);
  } catch (error) {
    resetUpdateInstallPreparation();
    console.error("Unable to create a verified pre-upgrade data backup.", error?.code || error);
    resolve(false);
  } finally {
    updateInstallPreparation = null;
  }
}

function requestUpdateInstallPreparation() {
  if (!mainWindow || mainWindow.isDestroyed()) return Promise.resolve(true);
  if (updateInstallPreparation) return updateInstallPreparation.promise;
  const senderId = mainWindow.webContents.id;
  let resolvePreparation;
  const promise = new Promise((resolve) => {
    resolvePreparation = resolve;
  });
  const timer = setTimeout(() => void finishUpdateInstallPreparation(false), UPDATE_INSTALL_PREPARATION_TIMEOUT_MS);
  updateInstallPreparation = { promise, resolve: resolvePreparation, senderId, timer, finalizing: false };
  mainWindow.webContents.send("app-update:prepare-install");
  return promise;
}

function registerRecentlyDeletedRetention(retention) {
  const clean = signature => taskStore.cleanRecentlyDeleted(() =>
    withProfileWriteBarrier("recently-deleted-cleanup", () => retention.clean(signature)));
  const confirm = async (event, message, detail, label) => {
    const { response } = await dialog.showMessageBox(BrowserWindow.fromWebContents(event.sender), {
      type: "warning", title: "最近删除", message, detail,
      buttons: ["取消", label], defaultId: 0, cancelId: 0, noLink: true,
    });
    return response === 1;
  };
  const summary = ({ count, recordBytes }) => count
    ? `当前有 ${count} 项已过期，归档约 ${Math.ceil(recordBytes / 1024)} KiB。`
    : "当前没有过期归档。";
  const previewFor = days => taskStore.serialize(() => {
    dataMaintenance.assertWritable();
    return retention.preview(days);
  });

  ipcMain.handle("recently-deleted:retention", async (event, { action, days } = {}) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow?.webContents.mainFrame) {
      throw new Error("Recently deleted retention requires the workspace window");
    }
    if (action === "status") return taskStore.serialize(retention.status);
    if (action === "automatic") return clean();
    if (action === "set") {
      if (days !== 0) {
        const preview = await previewFor(days);
        if (!await confirm(event, `自动清理超过 ${preview.days} 天的删除记录？`,
          `${summary(preview)} 启用后，符合条件的归档会定期从最近删除移除。`, "启用自动清理")) {
          return { canceled: true };
        }
      }
      return taskStore.serialize(() => {
        dataMaintenance.assertWritable();
        return retention.setDays(days);
      });
    }
    if (action === "clean") {
      const preview = await previewFor();
      if (preview.count && !await confirm(event, `清理 ${preview.count} 项过期归档？`,
        `${summary(preview)} 此后无法从最近删除恢复。业务历史、恢复草稿、原文件和已有备份会保留。`, "清理过期归档")) {
        return { canceled: true };
      }
      return clean(preview.signature);
    }
    throw new Error("Invalid recently deleted retention action");
  });
}

function registerStorageHandlers() {
  taskStore = taskShareStore({ read: () => readTaskData(app.getPath("userData")),
    write: data => writeTaskData(app.getPath("userData"), data), assertWritable: dataMaintenance.assertWritable,
    cloud: {
      normalize: normalizeTaskData,
      preserveConflict: record => notionSync.preserveConflict(record),
      changed: (before, after) => notionSync?.markDirty(before, after),
    },
  });
  const retention = createRecentlyDeletedRetention(app.getPath("userData"));
  registerRecentlyDeletedRetention(retention);
  registerTaskShare({ ipcMain, dialog, shell, app, getWindow: () => mainWindow, store: taskStore, exportDocument: exportTaskDocument });
  ipcMain.handle("task-share:import-default-example", (event, { revision, groupId } = {}) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame) {
      throw new Error("无法从此窗口载入示例任务。");
    }
    return importDefaultExampleTask({
      userDataPath: app.getPath("userData"), appPath: app.getAppPath(), store: taskStore, revision, groupId,
    });
  });
  const knowledgeGate = createKnowledgePathGate({
    userDataPath: app.getPath("userData"),
    dataFilePath: dataFilePath(app.getPath("userData")),
  });
  knowledgeResources=registerKnowledgeResources({ipcMain,WebContentsView,shell,dialog,session,hidden:hiddenUiTest,getWindow:()=>mainWindow,readData:()=>taskStore.read(),gate:knowledgeGate,userData:app.getPath("userData")});
  ipcMain.on("app:version", (event) => {
    event.returnValue = app.getVersion();
  });
  ipcMain.on("app:environment", (event) => {
    event.returnValue = {
      os: `${platformName(process.platform)} ${os.release()}`,
      architecture: process.arch,
    };
  });
  ipcMain.on("app:onboarding-policy", (event) => {
    event.returnValue = {
      autoOpen: !hiddenUiTest || process.env.LOOP_TEST_ONBOARDING === "1",
    };
  });
  ipcMain.handle("task-data:read", () => workspaceProtection
    ? { workspaceProtection }
    : taskStore.readForRenderer());
  ipcMain.handle("task-history:read", (_event, taskId, beforeId) => taskStore.historyFor(taskId, beforeId));
  ipcMain.handle("task-history:event", (_event, taskId, eventId) => taskStore.historyEvent(taskId, eventId));
  ipcMain.handle("task-history:restore", (_event, payload) => taskStore.restoreHistory(payload));
  ipcMain.handle("data-backup:overview", async () => {
    const snapshots = await automaticBackupController?.refresh() || [];
    const usage = await workspaceDiskUsage(app.getPath("userData"),
      path.join(workspaceBackupAppDataPath(), "Personal Task Track Upgrade Backups"));
    const upgrade = workspaceUpgradeResult;
    return { automatic: automaticBackupController ? { ...automaticBackupController.status(), enabled: automaticBackupEnabled } : null,
      snapshots: snapshots.map(snapshot => ({ id: path.basename(snapshot.path), at: snapshot.at, bytes: snapshot.bytes, kind: snapshot.kind })),
      usage, directory: app.getPath("userData"), upgrade: upgrade ? {
      status: upgrade.status,
      message: upgrade.message,
      canRestore: Boolean(upgrade.source),
      canRetry: upgrade.status === "failed",
    } : null };
  });
  ipcMain.handle("data-backup:create-snapshot", async event => {
    if (BrowserWindow.fromWebContents(event.sender) !== mainWindow || !automaticBackupController || dataMaintenance.isActive()) {
      return { success: false, message: "当前工作区无法创建保护快照。" };
    }
    try {
      return { success: true, id: await automaticBackupController.createManual() };
    } catch (error) {
      console.warn("Loop manual backup failed", error?.code || error?.name);
      return { success: false, message: error?.code === "ENOSPC" ? "磁盘空间不足，无法创建保护快照。" : "保护快照创建失败，请检查工作区和磁盘后重试。" };
    }
  });
  ipcMain.handle("data-backup:automatic", async (event, enabled) => {
    if (BrowserWindow.fromWebContents(event.sender) !== mainWindow || workspaceProtection || typeof enabled !== "boolean") return { enabled: automaticBackupEnabled };
    const file = path.join(app.getPath("userData"), "automatic-backup-preferences.json");
    await atomicOutput(file, temporary => fs.writeFile(temporary, JSON.stringify({ enabled }), { mode: 0o600 }));
    automaticBackupEnabled = enabled;
    if (enabled) automaticBackupController?.start();
    else automaticBackupController?.stop();
    return { enabled };
  });
  ipcMain.handle("app:login-startup", (event, enabled) => {
    const supported = app.isPackaged && !desktopIdentity.usesExplicitProfile && (isMac || process.platform === "win32");
    if (!supported || BrowserWindow.fromWebContents(event.sender) !== mainWindow) return { supported: false, enabled: false };
    if (typeof enabled === "boolean") app.setLoginItemSettings({ openAtLogin: enabled });
    return { supported: true, enabled: app.getLoginItemSettings().openAtLogin };
  });
  ipcMain.handle("app:open-logs", async (event) => {
    if (BrowserWindow.fromWebContents(event.sender) !== mainWindow) return false;
    const directory = app.getPath("logs");
    await fs.mkdir(directory, { recursive: true });
    return !(await shell.openPath(directory));
  });
  ipcMain.handle("data-backup:reveal", (event) => {
    if (BrowserWindow.fromWebContents(event.sender) !== mainWindow) return false;
    shell.showItemInFolder(app.getPath("userData"));
    return true;
  });
  ipcMain.handle("data-backup:upgrade-action", (event, action) => {
    if (BrowserWindow.fromWebContents(event.sender) !== mainWindow || !workspaceUpgradeResult) return;
    if (action === "retry" && workspaceProtection?.upgradeCheck && workspaceUpgradeResult.status === "failed") {
      const flag = "--retry-workspace-upgrade";
      app.relaunch({ args: [...process.argv.slice(1).filter(arg => arg !== flag), flag] });
      app.exit(0);
    }
    if (action === "versions" && workspaceUpgradeResult.status === "restored") return openUpgradeReleases();
  });
/**
 * Export a task document as Markdown or PDF.
 * Shows a save dialog, renders PDF with a hidden BrowserWindow if needed.
 * @param {object} payload - { taskTitle, markdown?, html? }
 * @returns {Promise<{ canceled: boolean, filePath?: string }>}
 */
  ipcMain.handle("task-data:write", (_event, data, revision) => taskStore.save(data, revision));
  ipcMain.handle("data-backup:export", async (event, value) => {
    dataMaintenance.assertWritable();
    const parent = BrowserWindow.fromWebContents(event.sender);
    const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "-");
    const selection = await dialog.showSaveDialog(parent, {
      title: "导出 Loop 工作区备份",
      defaultPath: path.join(app.getPath("documents"), `Loop-backup-${stamp}.loopbackup`),
      filters: [{ name: "Loop 工作区备份", extensions: ["loopbackup"] }],
      properties: ["createDirectory", "showOverwriteConfirmation"],
    });
    if (selection.canceled || !selection.filePath) return { canceled: true };
    const confirmation = await dialog.showMessageBox(parent, {
      type: "info",
      title: "工作区备份范围",
      message: "备份包含任务、恢复草稿、历史，以及绑定笔记和其中可迁移的相对文件。",
      detail: "笔记正文中引用的本地文件将复制到你选择的备份位置。缺失或不可迁移的项目会在导出结果中列出数量。使用独立设备上的副本可帮助你在设备损坏后恢复。",
      buttons: ["取消", "导出备份"],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
    });
    if (confirmation.response !== 1) return { canceled: true };
    const result = await exportWorkspaceBackup({
      userDataPath: app.getPath("userData"),
      destinationPath: selection.filePath,
      appVersion: app.getVersion(),
      password: typeof value?.password === "string" ? value.password : "",
      captureSnapshot: serializeProfileBackup,
    });
    return { canceled: false, ...result };
  });
  ipcMain.handle("data-backup:import", async (event, value) => {
    if (typeof workspaceProtection !== "undefined" && workspaceProtection?.restoreAllowed === false) {
      throw new Error(workspaceProtection.message);
    }
    const parent = BrowserWindow.fromWebContents(event.sender);
    const localRestore = value?.selectionType === "recent";
    const upgradeRestore = value?.selectionType === "upgrade";
    const forDowngrade = upgradeRestore && value?.forDowngrade === true;
    if (upgradeRestore && (!parent || parent !== mainWindow)) return { canceled: true };
    const selectionType = upgradeRestore || value?.selectionType === "directory" ? "directory" : "file";
    let recentPath = "";
    if (localRestore) {
      const snapshots = await automaticBackupController?.refresh() || [];
      recentPath = (value.snapshotId
        ? snapshots.find(snapshot => path.basename(snapshot.path) === value.snapshotId) : snapshots.find(snapshot => snapshot.kind === "auto"))?.path || "";
      if (!recentPath) throw new Error("当前没有可用的本机自动备份。");
    }
    if (upgradeRestore) {
      recentPath = await upgradeRecoveryPath(workspaceUpgradeOptions(), workspaceUpgradeResult);
      if (!recentPath) throw new Error("升级前的备份无法通过校验，当前数据已保留。");
    }
    const selection = localRestore || upgradeRestore ? { canceled: false, filePaths: [recentPath] } : await dialog.showOpenDialog(parent, selectionType === "directory" ? {
      title: "选择 Loop 备份目录",
      properties: ["openDirectory"],
    } : {
      title: "选择 Loop 工作区备份文件",
      properties: ["openFile"],
      filters: [{ name: "Loop 工作区备份", extensions: ["loopbackup"] }],
    });
    const selectedPath = selection.filePaths?.[0];
    if (selection.canceled || !selectedPath) return { canceled: true };
    const confirmation = await dialog.showMessageBox(parent, {
      type: "warning",
      buttons: ["取消", forDowngrade ? "备份并准备退回旧版" : "备份当前数据并导入"],
      defaultId: 0,
      cancelId: 0,
      title: "确认恢复数据",
      message: upgradeRestore ? "恢复会将工作区替换为升级前的数据。" : "导入会将当前工作区替换为所选备份。",
      detail: forDowngrade
        ? "Loop 会先备份并校验当前工作区，恢复成功后退出并打开旧版下载页。请安装升级前的版本，再打开工作区。"
        : upgradeRestore
        ? "Loop 会先备份并校验当前工作区，然后恢复数据并重启。"
        : "Loop 会先完整备份并校验当前数据；导入失败时会自动回滚。成功后应用将重新启动。",
      noLink: true,
    });
    if (confirmation.response !== 1) return { canceled: true };
    // From here on the managed data files are replaced in place. Block renderer
    // writes for the whole operation and keep them blocked until the relaunch,
    // so no late autosave can overwrite the restored database.
    dataMaintenance.begin("manual-import");
    let result;
    try {
      await dataMaintenance.waitForWrites();
      result = await taskStore.serialize(() => importBackup({
        selectedPath,
        selectionType,
        appDataPath: workspaceBackupAppDataPath(),
        userDataPath: app.getPath("userData"),
        installDirectory: process.platform === "win32" ? path.dirname(process.execPath) : "",
        stageBackupFile: (file, options) => stageWorkspaceBackup(file, {
          ...options,
          password: typeof value?.password === "string" ? value.password : "",
          localRestore,
        }),
      }));
    } catch (error) {
      // A failed rollback leaves a partial workspace. Keep every writer locked
      // until the user can recover the verified safety copy.
      if (error?.code !== "IMPORT_ROLLBACK_FAILED") dataMaintenance.end();
      throw error;
    }
    if (upgradeRestore || workspaceProtection?.upgradeCheck) {
      await finishUpgradeRecovery(workspaceUpgradeOptions(), workspaceUpgradeResult).catch(error => {
        console.error("Unable to record the completed upgrade recovery.", error?.code || error?.name);
      });
    }
    setTimeout(() => {
      if (forDowngrade) {
        void openUpgradeReleases().catch(() => {}).finally(() => app.exit(0));
      } else {
        app.relaunch();
        app.exit(0);
      }
    }, 350).unref?.();
    return { canceled: false, restartScheduled: !forDowngrade, downgradePrepared: forDowngrade, ...result };
  });
  ipcMain.handle("knowledge-document:save", async (event, payload) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    // A save without a path, or an explicit "save as", is decided by a native
    // dialog unless creating a brand-new note inside a user-approved directory.
    const createInDir = !payload?.filePath && payload?.saveAs !== true && typeof payload?.createInDirectory === "string"
      ? payload.createInDirectory
      : "";
    if (createInDir && !(await knowledgeGate.isDirectoryAllowed(createInDir))) {
      return deniedPathResult(createInDir, "save");
    }
    const usesDialog = (!payload?.filePath && !createInDir) || payload?.saveAs === true;
    if (!usesDialog && !createInDir && !(await knowledgeGate.isAllowed(payload.filePath))) {
      return deniedPathResult(payload?.filePath, "save");
    }
    if (payload?.sourceFilePath && !(await knowledgeGate.isAllowed(payload.sourceFilePath))) {
      return deniedPathResult(payload.sourceFilePath, "asset-source");
    }
    const blockedAsset = assetSourcePaths(payload).find(
      (sourcePath) => !knowledgeGate.isRecoveryAssetPath(sourcePath),
    );
    if (blockedAsset) return deniedPathResult(blockedAsset, "asset");
    let managedAssets = [];
    if (String(payload?.content || '').includes('loop-asset:')) {
      try { managedAssets = await prepareManagedKnowledgeSave(app.getPath('userData'), (await taskStore.read()) || {}, payload.noteId, payload.content); }
      catch (error) { return { success: false, code: error.code, message: error.message }; }
    }
    const result = await dataMaintenance.track(() => saveKnowledgeDocument(payload, { dialog, parent, platform: process.platform, managedAssets }));
    if (result?.success && result.filePath) knowledgeGate.approve(result.filePath);
    if (result?.success && payload?.noteId) knowledgeWatcher.updateBaseline(payload.noteId, result);
    return result;
  });
  ipcMain.handle("knowledge-document:stage-assets", (_event, payload) => dataMaintenance.track(() => stageKnowledgeAssets(
    app.getPath("userData"),
    { ...payload, onStored: retention.rememberStagedImage },
  )));
  ipcMain.handle("knowledge-document:choose-directory", async (event, payload) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    const result = await chooseKnowledgeDirectory({
      dialog,
      parent,
      defaultDirectory: payload?.defaultDirectory,
      title: payload?.title,
    });
    if (result?.success && result.directory) knowledgeGate.approveDirectory(result.directory);
    return result;
  });
  ipcMain.handle("knowledge-document:move", async (event, payload) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    if (!payload?.sourceFilePath || !(await knowledgeGate.isAllowed(payload.sourceFilePath))) {
      return deniedPathResult(payload?.sourceFilePath, "move");
    }
    if (payload?.targetDirectory && !(await knowledgeGate.isDirectoryAllowed(payload.targetDirectory))) {
      return deniedPathResult(payload.targetDirectory, "move");
    }
    const blockedAsset = assetSourcePaths(payload).find(
      (sourcePath) => !knowledgeGate.isRecoveryAssetPath(sourcePath),
    );
    if (blockedAsset) return deniedPathResult(blockedAsset, "asset");
    let managedAssets = [];
    if (String(payload?.content || "").includes("loop-asset:")) {
      try { managedAssets = await prepareManagedKnowledgeSave(app.getPath("userData"), (await taskStore.read()) || {}, payload.noteId, payload.content); }
      catch (error) { return { success: false, code: error.code, message: error.message }; }
    }
    const result = await dataMaintenance.track(() => moveKnowledgeDocument(payload, { dialog, parent, platform: process.platform, managedAssets }));
    if (result?.success) {
      if (result.filePath) knowledgeGate.approve(result.filePath);
      if (result.previousFilePath) knowledgeGate.approve(result.previousFilePath);
      if (payload?.noteId) {
        knowledgeWatcher.updateBaseline(payload.noteId, result, { emitBaseline: false });
      }
    }
    return result;
  });
  ipcMain.handle('task-share:asset', async (event, { href, ownerId, open = false } = {}) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== mainWindow?.webContents.mainFrame) return { success: false };
    const id = /^loop-asset:(asset_[a-f\d-]{36})(?:#.*)?$/.exec(String(href || ''))?.[1];
    if (!id) return { success: false };
    try {
      const asset = await managedAsset(app.getPath('userData'), await taskStore.read(), id, ownerId);
      if (!asset) return { success: false, message: '当前内容的附件不可用。' };
      if (open) {
        if (asset.type.startsWith('image/') || asset.type === 'application/pdf') {
          const message = await shell.openPath(asset.file);
          return { success: !message, message: message ? '附件无法打开。' : '' };
        }
        const destination = await dialog.showSaveDialog(mainWindow, { title: '保存附件副本', defaultPath: asset.name, properties: ['showOverwriteConfirmation'] });
        if (destination.canceled || !destination.filePath) return { success: true, canceled: true };
        await atomicOutput(destination.filePath, temp => fs.copyFile(asset.file, temp));
        return { success: true };
      }
      if (!/^image\/(?:png|jpeg|gif|webp|avif|bmp)$/.test(asset.type) || (await fs.stat(asset.file)).size > taskShareLimits.asset) return { success: false };
      return { success: true, dataUrl: `data:${asset.type};base64,${(await fs.readFile(asset.file)).toString('base64')}` };
    } catch (error) { return { success: false, message: '附件读取失败，请检查文件后重试。' }; }
  });
  ipcMain.handle("knowledge-document:read", async (_event, payload) => {
    if (!(await knowledgeGate.isAllowed(payload?.filePath))) return deniedPathResult(payload?.filePath, "read");
    return readKnowledgeDocument(payload?.filePath);
  });
  ipcMain.handle("knowledge-document:reveal", async (event, filePath) => {
    if (BrowserWindow.fromWebContents(event.sender) !== mainWindow || !(await knowledgeGate.isAllowed(filePath))) return false;
    try {
      if (!(await fs.stat(filePath)).isFile()) return false;
      shell.showItemInFolder(filePath);
      return true;
    } catch { return false; }
  });
  ipcMain.handle("knowledge-document:choose", async (event, payload) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    const result = await chooseKnowledgeDocument({
      dialog,
      parent,
      boundPaths: payload?.boundPaths,
      platform: process.platform,
      purpose: payload?.purpose,
    });
    if (result?.success && result.filePath) knowledgeGate.approve(result.filePath);
    return result;
  });
  ipcMain.handle("knowledge-document:watch", async (_event, payload) => {
    if (!(await knowledgeGate.isAllowed(payload?.filePath))) {
      return {
        success: false,
        code: "PATH_NOT_ALLOWED",
        noteId: payload?.noteId,
        message: "该文件未绑定到任何任务的 Markdown 笔记，已阻止监听。",
      };
    }
    return knowledgeWatcher.watch(payload);
  });
  ipcMain.handle("knowledge-document:unwatch", (_event, payload) => knowledgeWatcher.unwatch(payload?.noteId));
  ipcMain.handle("knowledge-document:update-baseline", (_event, payload) => knowledgeWatcher.updateBaseline(payload?.noteId, payload));
  // #88: renaming a bound note renames its Markdown file. The path gate decides
  // which file may move; the new path is approved and re-baselined before the
  // renderer commits its metadata, so the watcher never reports our own rename
  // as an external change or a missing file.
  ipcMain.handle("knowledge-document:rename", async (_event, payload) => {
    if (!(await knowledgeGate.isAllowed(payload?.filePath))) {
      return deniedPathResult(payload?.filePath, "rename");
    }
    const result = await dataMaintenance.track(() => renameKnowledgeDocument(payload, { platform: process.platform }));
    if (result?.success) {
      // Keep both names allowed: the renderer may have to undo this rename when
      // its own task-data write fails.
      if (result.filePath) knowledgeGate.approve(result.filePath);
      if (result.previousFilePath) knowledgeGate.approve(result.previousFilePath);
      if (payload?.noteId) {
        // No baseline event: the renderer knows the hash it wrote and must not
        // mistake our own rename for an external change or a fresh save.
        const baseline = knowledgeWatcher.updateBaseline(
          payload.noteId,
          {
            filePath: result.filePath,
            lastSavedHash: payload?.lastSavedHash ?? null,
            lastSavedMtime: result.lastSavedMtime ?? payload?.lastSavedMtime ?? null,
          },
          { emitBaseline: false },
        );
        result.watched = baseline === true || baseline?.success === true;
      }
    }
    return result;
  });
  ipcMain.handle("knowledge-recovery:read", () => readKnowledgeRecovery(app.getPath("userData")));
  ipcMain.handle("knowledge-recovery:write", (_event, record) => dataMaintenance.track(() =>
    writeKnowledgeRecovery(app.getPath("userData"), record)));
  ipcMain.handle("knowledge-recovery:delete", (_event, noteId) => dataMaintenance.track(() =>
    deleteKnowledgeRecovery(app.getPath("userData"), noteId)));
  ipcMain.on("knowledge-recovery:flush-complete", (event, outcome, request) => {
    if (event.sender.id !== recoveryShutdownWaitingFor || !recoveryShutdownTimer || request !== recoveryShutdownRequest) return;
    if (outcome === "create-draft") void confirmCreateDraftQuit(mainWindow);
    else if (outcome === "create-saving") resetRecoveryShutdown();
    else if (outcome === "saved") finishRecoveryShutdown();
    else void confirmUnsavedQuit(mainWindow, "有修改未能保存。");
  });
  ipcMain.on("app-update:prepare-install-complete", (event, success) => {
    if (event.sender.id !== updateInstallPreparation?.senderId) return;
    void finishUpdateInstallPreparation(success === true);
  });
  ipcMain.handle("app:reveal-main", () => {
    if (hiddenUiTest || !mainWindow || mainWindow.isDestroyed()) return { success: false };
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return { success: true };
  });

  ipcMain.handle("app:confirm-destructive", async (event, value) => {
    const reloadKnowledge = value?.operation === "reload-knowledge";
    const restoreHistory = value?.operation === "restore-task-history";
    const overwriteKnowledge = value?.operation === "overwrite-knowledge";
    const message = reloadKnowledge
      ? "将放弃当前未保存的修改，并读取磁盘上的最新内容。此操作不会删除笔记或文件。"
      : String(value?.message || "确定删除所选内容？").slice(0, 500);
    const parent = BrowserWindow.fromWebContents(event.sender);
    const options = {
      type: "warning",
      buttons: ["取消", reloadKnowledge ? "放弃修改并重新加载" : restoreHistory ? "恢复版本" : overwriteKnowledge ? "覆盖磁盘版本" : "删除"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      title: reloadKnowledge ? "重新加载笔记" : restoreHistory ? "恢复历史版本" : overwriteKnowledge ? "保留本机笔记" : "确认删除",
      message,
    };
    const result = parent && !parent.isDestroyed()
      ? await dialog.showMessageBox(parent, options)
      : await dialog.showMessageBox(options);
    return result.response === 1;
  });
  ipcMain.handle("clipboard:read-image-data-url", () => {
    const image = clipboard.readImage();
    return image.isEmpty() ? "" : image.toDataURL();
  });
  ipcMain.handle("clipboard:copy-image", async (_event, source) => {
    try {
      const limit=32*1024*1024;
      let bytes;
      if(typeof source!=='string'||source.length>limit*1.4)throw new Error('图片过大或地址无效');
      if(/^data:image\/(?:png|jpeg|gif|webp|avif|bmp);base64,/i.test(source))bytes=Buffer.from(source.slice(source.indexOf(',')+1),'base64');
      else if(/^https?:\/\//i.test(source)){
        const response=await net.fetch(source,{signal:AbortSignal.timeout(15000)});
        if(!response.ok)throw new Error('图片读取失败');
        const reader=response.body.getReader(),chunks=[];let size=0;
        try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>limit)throw new Error('图片超过32MB');chunks.push(Buffer.from(value));}}finally{await reader.cancel();}
        bytes=Buffer.concat(chunks);
      }else throw new Error('无法读取这张图片');
      if(bytes.length>limit)throw new Error('图片超过32MB');
      const image=nativeImage.createFromBuffer(bytes);
      if(image.isEmpty()&&bytes.length<3*1024*1024&&/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(bytes.toString('utf8')))return {success:false,code:'RASTERIZE_SVG',source:'data:image/svg+xml;base64,'+bytes.toString('base64')};
      if(image.isEmpty())throw new Error('图片格式无法复制');
      clipboard.writeImage(image);return {success:true,...image.getSize()};
    }catch(error){return {success:false,message:error.message||'图片复制失败'};}
  });
  ipcMain.on("clipboard:read-image-data-url-sync", (event) => {
    const image = clipboard.readImage();
    event.returnValue = image.isEmpty() ? "" : image.toDataURL();
  });
  ipcMain.handle("node-detail:export-pdf", async (_event, payload) => exportNodeDetailPdf(payload));
  ipcMain.handle("task:export-document", async (_event, payload) => exportTaskDocument(payload));
  ipcMain.handle("bug-report:submit", async (_event, payload) => {
    try {
      const baseUrl = process.env.BUG_REPORT_API_URL || (app.isPackaged ? "" : "http://127.0.0.1:3000");
      return await createBugReportClient({ baseUrl }).submit(payload);
    } catch (error) {
      const safeError = error instanceof BugReportClientError
        ? error
        : new BugReportClientError("REQUEST_FAILED", "反馈提交失败，请稍后重试");
      return { success: false, code: safeError.code, message: safeError.message };
    }
  });
}

function registerNotionSync(userDataPath) {
  const settings = require("../../package.json");
  const fixture = hiddenUiTest && /^http:\/\/127\.0\.0\.1:\d+\/v1$/.test(process.env.LOOP_NOTION_TEST_API || "")
    ? require("../../tests/fixtures/notion-safe-storage.cjs") : null;
  const fixtureOrigin = fixture && process.env.LOOP_NOTION_TEST_OAUTH === "1" ? "https://notion-fixture.invalid" : "";
  const origin = fixture ? fixtureOrigin : oauthOrigin(app.isPackaged ? settings.notionOAuthOrigin
    : process.env.LOOP_NOTION_OAUTH_ORIGIN || settings.notionOAuthOrigin);
  // Never send inherited production credentials to the hidden loopback fixture.
  const clientId = process.env.LOOP_NOTION_OAUTH_CLIENT_ID || settings.notionOAuthClientId;
  const clientSecret = process.env.LOOP_NOTION_OAUTH_CLIENT_SECRET || settings.notionOAuthClientSecret;
  const redirectUri = process.env.LOOP_NOTION_OAUTH_REDIRECT_URI || settings.notionOAuthRedirectUri;
  const openExternal = url => hiddenUiTest ? Promise.resolve() : shell.openExternal(url);
  const fetchNotion = (url, options) => net.fetch(fixtureOrigin && url.startsWith(fixtureOrigin + "/oauth/notion/")
    ? process.env.LOOP_NOTION_TEST_API + new URL(url).pathname : url, options);
  const send = (channel, payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
  };
  notionSync = createNotionController({
    directory: path.join(userDataPath, "notion-sync"),
    safeStorage: fixture || safeStorage,
    oauthOrigin: origin,
    openExternal,
    oauthApp: !fixture && clientId && clientSecret ? { clientId, clientSecret, redirectUri } : null,
    authorizeInWindow: options => authorizeInWindow({ ...options, BrowserWindow, parent: mainWindow, hidden: hiddenUiTest }),
    authorizeInBrowser: options => authorizeInBrowser({ ...options, openExternal, focus: () => {
      if (hiddenUiTest || !mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    } }),
    store: taskStore,
    createSnapshot: () => automaticBackupController.createManual(),
    normalize: normalizeTaskData,
    // Snapshot creation already holds taskStore.serialize. Cloud applies
    // queue behind it. Import, restore and update locks still stop the run.
    canWrite: () => !workspaceProtection && (!dataMaintenance.isActive() || dataMaintenance.reason() === "workspace-backup"),
    notify: value => send("notion-sync:status", value),
    onPull: () => send("notion-sync:workspace"),
    apiOptions: { fetch: fetchNotion,
      ...(fixture ? { base: process.env.LOOP_NOTION_TEST_API, spacing: 0 } : {}) },
  });
  const initialized = workspaceProtection ? Promise.resolve() : notionSync.init();
  ipcMain.handle("notion-sync:command", async (event, action, payload) => {
    if (event.sender !== mainWindow?.webContents || event.senderFrame !== event.sender.mainFrame) {
      return { actionError: "NOTION_REQUEST_INVALID" };
    }
    await initialized;
    return notionSync.dispatch(action, payload);
  });
}

function platformName(platform) {
  if (platform === "win32") return "Windows";
  if (platform === "darwin") return "macOS";
  if (platform === "linux") return "Linux";
  return "Unknown OS";
}

async function exportTaskDocument(payload) {
  const safePayload = payload && typeof payload === "object" ? payload : {};
  const taskTitle = String(safePayload.taskTitle || "未命名任务").trim() || "未命名任务";
  const format = ["md", "html", "pdf", "png"].includes(safePayload.format) ? safePayload.format : "";
  const formats = {
    md: { name: "Markdown", extensions: ["md"] },
    html: { name: "HTML", extensions: ["html"] },
    pdf: { name: "PDF", extensions: ["pdf"] },
    png: { name: "PNG 图片", extensions: ["png"] },
  };
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: safePayload.documentKind === "review" ? "导出复盘摘要" : safePayload.documentKind === "note" ? "导出笔记" : "导出任务",
    defaultPath: `${sanitizeFileName(taskTitle)}.${format || "md"}`,
    filters: format ? [formats[format]] : [formats.md, formats.pdf],
  });
  if (canceled || !filePath) return { canceled: true };
  const exportPath = format && !filePath.toLowerCase().endsWith(`.${format}`) ? `${filePath}.${format}` : filePath;

/**
 * Export a single node detail as PDF.
 * Opens a hidden BrowserWindow, renders HTML, prints to PDF.
 * @param {object} payload - { nodeTitle, taskTitle, status, updatedAt, html }
 * @returns {Promise<{ canceled: boolean, filePath?: string }>}
 */
  if (format === "png" || format === "pdf" || (!format && exportPath.toLowerCase().endsWith(".pdf"))) {
    const window = new BrowserWindow({
      width: 900,
      height: 1200,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: format !== "png",
      },
    });

    try {
      const html = await (safePayload.documentKind === "note" ? noteDocumentHtml : taskDocumentPdfHtml)({
        taskTitle,
        bodyHtml: String(safePayload.html || ""),
      });
      await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
      if (safePayload.documentKind === "note") {
        await window.webContents.executeJavaScript(`(${readyNoteDocument.toString()})()`);
      }
      if (format === "png") {
        const height = await window.webContents.executeJavaScript("document.fonts.ready.then(() => document.documentElement.scrollHeight)");
        if (!Number.isFinite(height) || height > 9000) throw new Error("内容太长，请缩小分享范围后导出图片。");
        window.setContentSize(900, Math.ceil(height));
        await window.webContents.executeJavaScript("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
        const image = await window.capturePage({ x: 0, y: 0, width: 900, height: Math.ceil(height) }, { stayHidden: true });
        if (image.isEmpty()) throw new Error("未能生成图片，请重试。");
        await fs.writeFile(exportPath, image.toPNG());
        return { canceled: false, filePath: exportPath };
      }
      const pdf = await window.webContents.printToPDF({
        printBackground: true,
        pageSize: "A4",
        ...(safePayload.documentKind === "note" ? { preferCSSPageSize: true, margins: {top:0,bottom:0,left:0,right:0} } : { margins: { marginType: "custom", top: 0.48, bottom: 0.48, left: 0.52, right: 0.52 } }),
      });
      await fs.writeFile(exportPath, pdf);
      return { canceled: false, filePath: exportPath };
    } finally {
      window.destroy();
    }
  }

  if (format === "html") {
    const html = await (safePayload.documentKind === "note" ? noteDocumentHtml : taskDocumentPdfHtml)({ taskTitle, bodyHtml: String(safePayload.html || "") });
    if (safePayload.documentKind === "note") {
      const preview = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
      try {
        await preview.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
        await preview.webContents.executeJavaScript(`(${readyNoteDocument.toString()})({print:false})`);
      } finally { preview.destroy(); }
    }
    await fs.writeFile(exportPath, html, "utf8");
    return { canceled: false, filePath: exportPath };
  }
  const markdownPath = exportPath.toLowerCase().endsWith(".md") ? exportPath : `${exportPath}.md`;
  await fs.writeFile(markdownPath, String(safePayload.markdown || ""), "utf8");
  return { canceled: false, filePath: markdownPath };
}

/**
 * Generate HTML template for node detail PDF.
 * @param {object} params - { taskTitle, nodeTitle, status, updatedAt, bodyHtml }
 * @returns {string} Complete HTML document
 */
async function exportNodeDetailPdf(payload) {
  const safePayload = payload && typeof payload === "object" ? payload : {};
  const nodeTitle = String(safePayload.nodeTitle || "未命名节点").trim() || "未命名节点";
  const taskTitle = String(safePayload.taskTitle || "未命名任务").trim() || "未命名任务";
  const { canceled, filePath } = await dialog.showSaveDialog({
    title: "导出节点详情",
    defaultPath: `${sanitizeFileName(nodeTitle)}.pdf`,
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  });
  if (canceled || !filePath) return { canceled: true };

  const window = new BrowserWindow({
    width: 900,
    height: 1200,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  try {
    const html = nodeDetailPdfHtml({
      taskTitle,
      nodeTitle,
      status: String(safePayload.status || ""),
      updatedAt: String(safePayload.updatedAt || ""),
      bodyHtml: String(safePayload.html || ""),
    });
    await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    const pdf = await window.webContents.printToPDF({
      printBackground: true,
      pageSize: "A4",
      margins: { marginType: "custom", top: 0.48, bottom: 0.48, left: 0.52, right: 0.52 },
    });
    await fs.writeFile(filePath, pdf);
    return { canceled: false, filePath };
  } finally {
    window.destroy();
  }
}

/**
 * Generate HTML template for task document PDF.
 * @param {object} params - { taskTitle, bodyHtml }
 * @returns {string} Complete HTML document
 */
function nodeDetailPdfHtml({ taskTitle, nodeTitle, status, updatedAt, bodyHtml }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https:; style-src 'unsafe-inline'; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'" />
  <style>
    :root { color: #24221f; font-family: Inter, "Microsoft YaHei", "PingFang SC", Arial, sans-serif; }
    body { margin: 0; padding: 34px 38px; background: #ffffff; }
    header { margin-bottom: 24px; padding-bottom: 16px; border-bottom: 1px solid #ddd8cf; }
    .kicker { margin: 0 0 7px; color: #83796c; font-size: 12px; letter-spacing: 0; }
    h1 { margin: 0; color: #171512; font-size: 25px; line-height: 1.25; }
    .meta { display: flex; gap: 12px; margin-top: 10px; color: #6f665b; font-size: 12px; }
    main { font-size: 14px; line-height: 1.7; }
    h1, h2, h3, h4, h5, h6 { color: #171512; page-break-after: avoid; }
    h2 { margin-top: 22px; font-size: 20px; }
    h3 { margin-top: 18px; font-size: 17px; }
    p, ul, ol, blockquote, pre, table, img { margin: 0 0 13px; }
    a { color: #b4232f; text-decoration: none; }
    blockquote { padding: 10px 13px; border-left: 3px solid #b4232f; color: #62594f; background: #faf7f2; }
    code { padding: 1px 5px; border: 1px solid #e4ded4; border-radius: 5px; background: #f7f4ee; font-family: "SFMono-Regular", Consolas, monospace; font-size: 0.92em; }
    pre { overflow-wrap: anywhere; padding: 12px; border: 1px solid #e4ded4; border-radius: 8px; background: #f7f4ee; white-space: pre-wrap; }
    pre code { padding: 0; border: 0; background: transparent; }
    img { display: block; max-width: 100%; border: 1px solid #e4ded4; border-radius: 6px; page-break-inside: avoid; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { padding: 7px 8px; border: 1px solid #e4ded4; text-align: left; vertical-align: top; }
    th { background: #f8f5ef; }
    hr { border: 0; border-top: 1px solid #e4ded4; margin: 18px 0; }
    .md-task { display: inline-flex; gap: 8px; align-items: flex-start; }
    .markdown-empty { color: #83796c; }
  </style>
</head>
<body>
  <header>
    <p class="kicker">${escapeHtml(taskTitle)}</p>
    <h1>${escapeHtml(nodeTitle)}</h1>
    <div class="meta"><span>${escapeHtml(status)}</span><span>${escapeHtml(updatedAt)}</span></div>
  </header>
  <main>${bodyHtml}</main>
</body>
</html>`;
}

/**
 * Sanitize a filename by removing invalid characters.
 * @param {string} value - Raw filename
 * @returns {string} Safe filename (max 90 chars)
 */
function taskDocumentPdfHtml({ taskTitle, bodyHtml }) {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https:; style-src 'unsafe-inline'; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'" />
  <style>
/**
 * Escape HTML special characters for safe rendering in PDF templates.
 * @param {string} value - Raw text
 * @returns {string} HTML-escaped text
 */
    :root { color: #17211c; font-family: Inter, "Microsoft YaHei", "PingFang SC", Arial, sans-serif; }
    body { margin: 0; padding: 36px 42px; background: #ffffff; }
    header { margin-bottom: 24px; padding-bottom: 16px; border-bottom: 1px solid #d9e2dc; }
    .kicker { margin: 0 0 7px; color: #5f756b; font-size: 12px; letter-spacing: 0; }
    h1 { margin: 0; color: #10251d; font-size: 26px; line-height: 1.25; }
    main { font-size: 14.5px; line-height: 1.72; }
    h1, h2, h3, h4, h5, h6 { color: #10251d; page-break-after: avoid; }
    h2 { margin-top: 24px; font-size: 20px; border-bottom: 1px solid #edf2ef; padding-bottom: 5px; }
/**
 * Create the application menu (currently set to null, hiding the default menu bar).
 */
    h3 { margin-top: 18px; font-size: 17px; }
    p, ul, ol, blockquote, pre, table, img { margin: 0 0 13px; }
    a { color: #2f7d68; text-decoration: none; }
    blockquote { padding: 10px 13px; border-left: 3px solid #2f7d68; color: #52665d; background: #f5faf7; }
/**
 * Application ready handler: registers IPC, sets up menu, creates window.
 */
    code { padding: 1px 5px; border: 1px solid #dfe9e4; border-radius: 5px; background: #f6faf8; font-family: "SFMono-Regular", Consolas, monospace; font-size: 0.92em; }
    pre { overflow-wrap: anywhere; padding: 12px; border: 1px solid #dfe9e4; border-radius: 8px; background: #f6faf8; white-space: pre-wrap; }
    pre code { padding: 0; border: 0; background: transparent; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { padding: 7px 8px; border: 1px solid #dfe9e4; text-align: left; vertical-align: top; }
    th { background: #f3f8f5; }
    .markdown-empty { color: #7d8e86; }
  </style>
</head>
<body>
  <header>
    <p class="kicker">Loop</p>
    <h1>${escapeHtml(taskTitle)}</h1>
  </header>
  <main>${bodyHtml}</main>
</body>
</html>`;
}

function sanitizeFileName(value) {
  return String(value || "node-detail")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 90) || "node-detail";
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function createMenu() {
  Menu.setApplicationMenu(null);
}

app.whenReady().then(async () => {
  if (!hasSingleInstanceLock) return;
  // Verification hook: `--phase26-lock-writes` holds the data-maintenance lock
  // for the whole session, exactly like a backup import does, so a probe can
  // prove that a refused write loses nothing. It is never passed by the app
  // itself, releases itself, and changes no product behaviour.
  if (process.argv.includes("--phase26-lock-writes")) {
    dataMaintenance.begin("phase26-lock-writes");
    setTimeout(() => dataMaintenance.end(), 30000).unref?.();
    console.log("[loop] task-data writes are locked for this session (verification hook)");
  }
  const userDataPath = app.getPath("userData");
  await clearBackupStaging(userDataPath).catch(error =>
    console.error("Unable to remove interrupted backup staging.", error?.code || error));
  try {
    await recoverInterruptedRestore({ userDataPath });
  } catch (error) {
    console.error("Unable to finish the interrupted workspace restore.", error?.code || error);
    workspaceProtection = describeWorkspaceProtection(error, { restoreAllowed: false });
  }
  try {
    // A caller-provided profile is isolated on purpose: never pull the machine's
    // real task database into it (and never write backups next to it).
    if (!workspaceProtection && !desktopIdentity.usesExplicitProfile) {
      await recoverLegacyUserData({
        appDataPath: app.getPath("appData"),
        canonicalUserDataPath: userDataPath,
      });
    }
    if (!workspaceProtection) {
      workspaceUpgradeResult = await runUpgradeVerification(workspaceUpgradeOptions(), {
        retry: process.argv.includes("--retry-workspace-upgrade"),
      });
      if (workspaceUpgradeResult?.status === "failed") {
        workspaceProtection = { message: workspaceUpgradeResult.message, restoreAllowed: true, upgradeCheck: true };
      } else {
        await verifyTaskWorkspace(userDataPath);
        await readKnowledgeRecovery(userDataPath, { validateOnly: true });
        await recoverAssetImports(userDataPath);
      }
    }
  } catch (error) {
    console.error("Unable to verify the workspace.", error?.code || error);
    workspaceProtection = describeWorkspaceProtection(error);
  }
  if (workspaceProtection) dataMaintenance.begin("workspace-protection");
  if (isMac) {
    if (hiddenUiTest) app.setActivationPolicy("accessory");
    else {
      app.setActivationPolicy("regular");
      await app.dock.show();
    }
  }
  registerStorageHandlers();
  registerNotionSync(userDataPath);
  automaticBackupController = createAutomaticBackupController({
    userDataPath,
    appVersion: app.getVersion(),
    runExclusive: serializeProfileBackup,
  });
  try {
    const file = path.join(userDataPath, "automatic-backup-preferences.json");
    automaticBackupEnabled = JSON.parse(await fs.readFile(file, "utf8")).enabled !== false;
  } catch (error) {
    if (error.code !== "ENOENT") {
      automaticBackupEnabled = false;
      console.warn("Could not read the automatic backup preference.", error.code || error.name);
    }
  }
  if (!workspaceProtection && automaticBackupEnabled) automaticBackupController.start();
  registerWindowChromeHandlers();
  pointerContinuity = createPointerContinuity({ app, ipcMain, screen, getMainWindow: () => mainWindow });
  pointerContinuity.register();
  if (!hiddenUiTest) await pointerContinuity.start();
  todayWidgetController = createTodayWidgetController({
    app,
    BrowserWindow,
    globalShortcut,
    ipcMain,
    screen,
    getMainWindow: () => mainWindow,
    ensureMainWindow: createWindow,
    hiddenUiTest,
  });
  todayWidgetController.registerIpc();
  deadlineReminderController = createDeadlineReminderController({
    app,
    Notification: hiddenUiTest ? undefined : Notification,
    ipcMain,
    appId: desktopIdentity?.appId || DESKTOP_APP_ID,
    getMainWindow: () => mainWindow,
    ensureMainWindow: createWindow,
    hiddenUiTest,
  });
  deadlineReminderController.registerIpc();
  const fetch = (url, options) => net.fetch(url, options);
  const platformUpdater = isMac ? createMacInstallerUpdater({
    app, fetch, request: (options) => net.request(options),
    profile: desktopIdentity.usesExplicitProfile ? userDataPath : "",
  }) : autoUpdater;
  updateController = createUpdateController({
    app,
    BrowserWindow,
    ipcMain,
    autoUpdater: platformUpdater,
    fetchReleaseNotes: fetch,
    installDirectory: process.platform === "win32" ? path.dirname(process.execPath) : "",
    prepareInstall: requestUpdateInstallPreparation,
    onInstallFailure: resetUpdateInstallPreparation,
    openReleasePage: (url) => {
      if (typeof url === "string" && url.startsWith("https://github.com/tangyuanx/Loop/releases")) {
        return shell.openExternal(url);
      }
      return undefined;
    },
  });
  platformUpdater.on("error", resetUpdateInstallPreparation);
  updateController.registerIpc();
  app.on("browser-window-focus", () => void updateController?.checkOnActivity());
  powerMonitor?.on?.("resume", () => void updateController?.checkOnActivity());
  createMenu();
  createWindow();
  if (!hiddenUiTest && !workspaceProtection && workspaceUpgradeResult?.status === "warning" && workspaceUpgradeResult.fresh) {
    void dialog.showMessageBox(mainWindow, {
      type: "warning",
      title: "升级自检",
      message: workspaceUpgradeResult.message,
      detail: "可以继续使用 Loop。请在设置的「数据」页查看自检结果和可用的恢复方式。",
      buttons: ["保留备份并继续"],
      noLink: true,
    }).catch(() => {});
  }
  const startup = [todayWidgetController.start()];
  if (!hiddenUiTest) startup.push(updateController.start(), deadlineReminderController.start());
  await Promise.all(startup);

  app.on("activate", () => {
    if (hiddenUiTest) return;
    if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    else mainWindow.show();
    todayWidgetController?.applyAlwaysOnTop();
  });
  if (isMac) {
    app.on("did-become-active", () => todayWidgetController?.applyAlwaysOnTop());
    app.on("did-resign-active", () => {
      todayWidgetController?.restoreAlwaysOnTopAfterAppDeactivation();
      const fullscreenTransitionRefresh = setTimeout(() => todayWidgetController?.applyAlwaysOnTop(), 1200);
      fullscreenTransitionRefresh.unref();
    });
  }
});

app.on("before-quit", (event) => {
  // Only the isolated quit-recovery suite installs a dialog fixture and
  // explicitly requests the production flush path for a hidden test window.
  const checkRecovery = !hiddenUiTest || process.env.LOOP_UI_TEST_QUIT_RECOVERY === "1";
  if (checkRecovery && !isQuitting && !updateInstallPrepared && requestRecoveryShutdown(event)) return;
  // Stop filesystem watchers as soon as shutdown begins. The window `closed`
  // event is a secondary cleanup path, not the lifecycle guarantee.
  knowledgeWatcher.closeAll();
  isQuitting = true;
  automaticBackupController?.stop();
  pointerContinuity?.stop();
  updateController?.stop();
  todayWidgetController?.stop();
  void deadlineReminderController?.stop();
});

app.on("window-all-closed", () => {
  if (!isMac) app.quit();
});
