const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { createNotificationCapabilityReader } = require("./notification-capability.cjs");

const REMINDER_STATE_FILE = "deadline-reminders.json";
const REMINDER_STATE_VERSION = 2;
const REMINDER_SCAN_INTERVAL_MS = 60_000;
const REMINDER_WINDOW_TIMEOUT_MS = 15_000;
const DEADLINE_REMINDER_MINUTES = new Set([0, 5, 15, 30, 60, 120, 1440, 2880, 10080]);
const DEFAULT_DEADLINE_REMINDER_MINUTES = 60;

function reminderStateFilePath(userDataPath) {
  return path.join(userDataPath, REMINDER_STATE_FILE);
}

function normalizeReminderTask(value) {
  const raw = value && typeof value === "object" ? value : {};
  const id = String(raw.id || "").trim().slice(0, 160);
  const deadline = new Date(raw.deadlineAt || "");
  if (!id || !Number.isFinite(deadline.getTime())) return null;
  return {
    id,
    taskId: typeof raw.taskId === "string" && raw.taskId.trim() ? raw.taskId : id,
    title: String(raw.title || "未命名任务").trim().slice(0, 240) || "未命名任务",
    status: raw.status === "done" ? "done" : "active",
    priority: ["high", "medium", "low"].includes(raw.priority) ? raw.priority : "medium",
    deadlineAt: deadline.toISOString(),
    deadlineReminderMinutes: normalizeDeadlineReminderMinutes(raw.deadlineReminderMinutes),
  };
}

function normalizeDeadlineReminderMinutes(value) {
  if (value === null || value === false || value === "none") return null;
  const minutes = Number(value);
  return DEADLINE_REMINDER_MINUTES.has(minutes) ? minutes : DEFAULT_DEADLINE_REMINDER_MINUTES;
}

function normalizeReminderTasks(value) {
  const seen = new Set();
  return (Array.isArray(value) ? value : [])
    .map(normalizeReminderTask)
    .filter((task) => {
      if (!task || seen.has(task.id)) return false;
      seen.add(task.id);
      return true;
    });
}

function normalizeReminderState(value) {
  const raw = value && typeof value === "object" ? value : {};
  const rawTasks = raw.tasks && typeof raw.tasks === "object" ? raw.tasks : {};
  const tasks = {};
  Object.entries(rawTasks).forEach(([taskId, record]) => {
    if (!record || typeof record !== "object") return;
    const deadline = new Date(record.deadlineAt || "");
    if (!taskId || !Number.isFinite(deadline.getTime())) return;
    const legacyStages = Array.isArray(record.stages) ? record.stages : [];
    const notifiedMinutes = Array.isArray(record.notifiedMinutes)
      ? record.notifiedMinutes.map(Number).filter((minutes) => DEADLINE_REMINDER_MINUTES.has(minutes))
      : [];
    if (legacyStages.includes("due-day")) notifiedMinutes.push(1440);
    if (legacyStages.includes("due-soon") || legacyStages.includes("overdue")) notifiedMinutes.push(60, 120);
    tasks[String(taskId).slice(0, 160)] = {
      deadlineAt: deadline.toISOString(),
      notifiedMinutes: Array.from(new Set(notifiedMinutes)),
    };
  });
  return { version: REMINDER_STATE_VERSION, tasks };
}

async function readDeadlineReminderState(userDataPath) {
  try {
    const raw = await fs.readFile(reminderStateFilePath(userDataPath), "utf8");
    return normalizeReminderState(JSON.parse(raw));
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return normalizeReminderState({});
    throw error;
  }
}

async function writeDeadlineReminderState(userDataPath, value) {
  const normalized = normalizeReminderState(value);
  await fs.mkdir(userDataPath, { recursive: true });
  const targetPath = reminderStateFilePath(userDataPath);
  const tempPath = `${targetPath}.tmp-${process.pid}-${crypto.randomUUID()}`;
  let handle = null;
  try {
    handle = await fs.open(tempPath, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify(normalized, null, 2)}\n`, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.rename(tempPath, targetPath);
    return normalized;
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

function deadlineReminderStage(task, at = new Date()) {
  if (!task || task.status === "done" || task.deadlineReminderMinutes === null) return "";
  const now = at instanceof Date ? at : new Date(at);
  const deadline = new Date(task.deadlineAt || "");
  if (!Number.isFinite(now.getTime()) || !Number.isFinite(deadline.getTime())) return "";
  const reminderMinutes = normalizeDeadlineReminderMinutes(task.deadlineReminderMinutes);
  if (reminderMinutes === null) return "";
  const remaining = deadline.getTime() - now.getTime();
  if (remaining > reminderMinutes * 60 * 1000) return "";
  return remaining <= 0 ? "overdue" : "upcoming";
}

function reminderOffsetLabel(minutes) {
  if (minutes === 0) return "截止时";
  if (minutes < 60) return `${minutes} 分钟`;
  if (minutes < 1440) return `${minutes / 60} 小时`;
  if (minutes < 10080) return `${minutes / 1440} 天`;
  return `${minutes / 10080} 周`;
}

function reminderCopy(stage, tasks, reminderMinutes) {
  const titles = tasks.slice(0, 3).map((task) => `「${task.title}」`);
  const more = tasks.length > 3 ? `等 ${tasks.length} 项任务` : tasks.length > 1 ? `${tasks.length} 项任务` : "";
  const subject = more || titles.join("、");
  if (stage === "overdue") return { title: "任务已到截止时间", body: `${subject}尚未完成，请尽快处理。` };
  return { title: "任务截止提醒", body: `${subject}将在 ${reminderOffsetLabel(reminderMinutes)}内截止。` };
}

/** Stable identity of one reminder: id + deadline + reminder offset. */
function deadlineReminderKey(task) {
  return `${task.id}|${task.deadlineAt}|${normalizeDeadlineReminderMinutes(task.deadlineReminderMinutes)}`;
}

/**
 * Phase19 (frozen Demo loop-desktop-model19.js): pending reminders grouped by
 * stage and offset. Completed tasks, tasks without a reminder and offsets that
 * were already delivered for this deadline are skipped — a 60-minute reminder
 * that fired before the deadline is not re-sent once the task is overdue.
 */
function deadlineReminderGroups(tasks, at = new Date(), state = normalizeReminderState({})) {
  const groups = new Map();
  (Array.isArray(tasks) ? tasks : []).forEach((task) => {
    const stage = deadlineReminderStage(task, at);
    if (!stage) return;
    const reminderMinutes = normalizeDeadlineReminderMinutes(task.deadlineReminderMinutes);
    if (reminderMinutes === null) return;
    const record = state.tasks?.[task.id];
    if (record?.deadlineAt === task.deadlineAt && record.notifiedMinutes.includes(reminderMinutes)) return;
    const groupKey = `${stage}:${reminderMinutes}`;
    if (!groups.has(groupKey)) groups.set(groupKey, { id: groupKey, stage, reminderMinutes, tasks: [] });
    groups.get(groupKey).tasks.push(task);
  });
  return Array.from(groups.values());
}

/** Drop records whose task is gone, done or whose deadline/reminder changed. */
function reconcileDeadlineReminderState(tasks, state) {
  const active = new Map((Array.isArray(tasks) ? tasks : [])
    .filter((task) => task.status !== "done" && task.deadlineReminderMinutes !== null)
    .map((task) => [task.id, task]));
  const next = normalizeReminderState(state);
  let changed = false;
  Object.keys(next.tasks).forEach((taskId) => {
    const task = active.get(taskId);
    if (!task || next.tasks[taskId].deadlineAt !== task.deadlineAt) {
      delete next.tasks[taskId];
      changed = true;
    }
  });
  return { state: next, changed };
}

function createDeadlineReminderController({
  app,
  Notification,
  ipcMain,
  getMainWindow,
  ensureMainWindow,
  hiddenUiTest = false,
  windowTimeoutMs = REMINDER_WINDOW_TIMEOUT_MS,
  now = () => new Date(),
  appId = "",
  // Phase19: the real notification-permission probe (Electron exposes none).
  capabilityReader = createNotificationCapabilityReader({ platform: process.platform, appId, bundleId: appId }),
} = {}) {
  let tasks = [];
  let state = normalizeReminderState({});
  let timer = null;
  let runQueue = Promise.resolve();
  const liveNotifications = new Set();
  const readyContents = new WeakSet();
  const loadedContents = new WeakSet();
  const trackedContents = new WeakSet();
  const readyWaiters = new Map();
  const opening = new Set();
  // Phase19 surfaces: what was delivered (for the labelled content preview and
  // the reminder-status row) and the last failure (so a retry can be offered
  // without ever marking the offset as notified).
  let delivered = [];
  let permission = { state: "unknown", source: "none", detail: "" };
  let lastError = null;
  let lastRunAt = "";
  const DELIVERED_LIMIT = 20;
  const userDataPath = () => app.getPath("userData");
  const isSupported = () => Boolean(Notification?.isSupported?.());

  function currentMainWindow() {
    const window = getMainWindow?.();
    return window && !window.isDestroyed?.() && !window.webContents?.isDestroyed?.() ? window : null;
  }

  function trackRenderer(contents) {
    if (trackedContents.has(contents)) return;
    trackedContents.add(contents);
    if (!contents.isLoadingMainFrame?.()) loadedContents.add(contents);
    contents.on("did-start-navigation", ({ isMainFrame, isSameDocument }) => {
      if (isMainFrame && !isSameDocument) {
        readyContents.delete(contents);
        loadedContents.delete(contents);
      }
    });
    contents.on("did-finish-load", () => {
      loadedContents.add(contents);
      readyWaiters.get(contents)?.forEach((check) => check());
    });
    contents.on("render-process-gone", () => readyContents.delete(contents));
  }

  function rendererCanReceive(contents) {
    return readyContents.has(contents) && loadedContents.has(contents) && !contents.isDestroyed?.();
  }

  function waitForRenderer(contents) {
    trackRenderer(contents);
    // The renderer subscribes after loading the actual task data. A loaded
    // document alone can still be waiting for workspace and recovery IPC.
    if (rendererCanReceive(contents)) return Promise.resolve(true);
    return new Promise((resolve) => {
      const fail = () => finish(false);
      const check = (cancel = false) => {
        if (cancel || rendererCanReceive(contents)) finish(!cancel);
      };
      const failedLoad = (_event, code, _description, _url, mainFrame) => {
        if (mainFrame && code !== -3) fail(); // A superseding navigation aborts the previous load.
      };
      function finish(ready) {
        clearTimeout(timeout);
        contents.removeListener("did-fail-load", failedLoad);
        contents.removeListener("destroyed", fail);
        contents.removeListener("render-process-gone", fail);
        const waiters = readyWaiters.get(contents);
        waiters?.delete(check);
        if (!waiters?.size) readyWaiters.delete(contents);
        resolve(ready);
      }
      const timeout = setTimeout(fail, windowTimeoutMs);
      const waiters = readyWaiters.get(contents) || new Set();
      waiters.add(check);
      readyWaiters.set(contents, waiters);
      contents.on("did-fail-load", failedLoad);
      contents.once("destroyed", fail);
      contents.once("render-process-gone", fail);
      if (contents.isDestroyed?.()) fail();
      else check();
    });
  }

  async function focusMainWindow(reminder) {
    if (opening.has(reminder.notificationId)) return;
    opening.add(reminder.notificationId);
    try {
      let window = currentMainWindow() || ensureMainWindow?.();
      // A destroyed window can be replaced while a notification is waiting.
      for (let attempt = 0; attempt < 2 && window && !window.isDestroyed?.(); attempt++) {
        const contents = window.webContents;
        if (!contents) break;
        const ready = await waitForRenderer(contents);
        if (ready && currentMainWindow() === window && rendererCanReceive(contents)) {
          if (!hiddenUiTest) {
            if (window.isMinimized?.()) window.restore?.();
            window.show?.();
            window.focus?.();
          }
          contents.send("deadline-reminders:open-task", reminder);
          return;
        }
        const replacement = currentMainWindow();
        if (replacement === window && !ready) break;
        window = replacement || (window.isDestroyed?.() ? ensureMainWindow?.() : null);
      }
    } catch (error) {
      console.error("Failed to open task deadline reminder.", error);
    } finally {
      opening.delete(reminder.notificationId);
    }
  }

  async function persist() {
    state = await writeDeadlineReminderState(userDataPath(), state);
  }

  function broadcastState() {
    const window = currentMainWindow();
    if (!window?.webContents) return;
    window.webContents.send("deadline-reminders:state", getState());
  }

  async function evaluate() {
    lastRunAt = now().toISOString();
    if (!isSupported()) return { supported: false, notified: 0, delivered: [], error: null, permission };
    permission = await capabilityReader.read().catch(() => ({ state: "unknown", source: "none", detail: "" }));
    if (permission.state === "blocked") {
      // The system holds a record that allows no notification style for Loop.
      // Reminders stay pending — nothing is marked as notified.
      return { supported: true, notified: 0, delivered: [], error: null, permission };
    }
    const at = now();
    const groups = deadlineReminderGroups(tasks, at, state);

    let notified = 0;
    const batch = [];
    let error = null;
    for (const group of groups) {
      const { stage, reminderMinutes, tasks: dueTasks } = group;
      const targets = [...new Map(dueTasks.map(({ taskId, id, title }) => {
        const targetId = taskId || id;
        return [targetId, { id: targetId, title }];
      })).values()];
      const copy = reminderCopy(stage, targets, reminderMinutes);
      const reminder = {
        notificationId: crypto.randomUUID(), stage, reminderMinutes, ...copy,
        at: now().toISOString(), taskIds: targets.map((task) => task.id), tasks: targets,
      };
      let notification;
      try {
        notification = new Notification({ title: copy.title, body: copy.body, silent: false });
        liveNotifications.add(notification);
        notification.on?.("click", () => void focusMainWindow(reminder));
        notification.on?.("close", () => liveNotifications.delete(notification));
        notification.show();
      } catch (failure) {
        console.error("Failed to show task deadline reminder.", failure);
        liveNotifications.delete(notification);
        // A failed attempt must not mark the offset as notified; remember it so
        // the interface can offer a calm retry.
        error = { code: String(failure?.code || failure?.name || "NOTIFICATION_FAILED").slice(0, 64), at: now().toISOString(), stage, reminderMinutes };
        continue;
      }
      dueTasks.forEach((task) => {
        const existing = state.tasks[task.id]?.deadlineAt === task.deadlineAt ? state.tasks[task.id].notifiedMinutes : [];
        state.tasks[task.id] = { deadlineAt: task.deadlineAt, notifiedMinutes: Array.from(new Set([...existing, reminderMinutes])) };
      });
      notified += dueTasks.length;
      batch.push(reminder);
    }
    if (notified) {
      delivered = [...batch, ...delivered].slice(0, DELIVERED_LIMIT);
      await persist();
    }
    lastError = error;
    // Phase19: a background delivery or failure must be visible to the scoped
    // reminder surfaces without the user re-opening them.
    if (notified || error) broadcastState();
    return { supported: true, notified, delivered: batch, error, permission };
  }

  function run() {
    runQueue = runQueue.then(evaluate, evaluate);
    return runQueue;
  }

  function sync(value) {
    const nextTasks = normalizeReminderTasks(value);
    const apply = async () => {
      tasks = nextTasks;
      const reconciled = reconcileDeadlineReminderState(tasks, state);
      state = reconciled.state;
      if (reconciled.changed) await persist();
      return evaluate();
    };
    runQueue = runQueue.then(apply, apply);
    return runQueue;
  }

  /** Phase19: everything the reminder surfaces render from. */
  function getState() {
    // Phase19 vocabulary: blocked comes from a real platform probe, not a guess.
    const capability = !isSupported() ? "unsupported" : permission.state === "blocked" ? "blocked" : "supported";
    return {
      supported: isSupported(),
      capability,
      permission: { ...permission },
      pending: deadlineReminderGroups(tasks, now(), state).length,
      delivered: structuredClone(delivered),
      error: lastError ? { ...lastError } : null,
      lastRunAt,
    };
  }

  async function check() {
    // `state` is the cumulative picture the surfaces render; `outcome` is what
    // this particular scan did, which is what a content preview may show.
    if (isSupported()) permission = await capabilityReader.read({ force: true }).catch(() => permission);
    const outcome = await run();
    return { state: getState(), outcome };
  }

  function registerIpc() {
    ipcMain.handle("deadline-reminders:sync", (_event, value) => sync(value));
    ipcMain.handle("deadline-reminders:get-state", () => getState());
    ipcMain.handle("deadline-reminders:check", () => check());
    ipcMain.handle("deadline-reminders:renderer-ready", (event) => {
      const contents = currentMainWindow()?.webContents;
      if (!contents || event.sender !== contents || event.senderFrame !== contents.mainFrame) return false;
      trackRenderer(contents);
      readyContents.add(contents);
      readyWaiters.get(contents)?.forEach((check) => check());
      return true;
    });
  }

  async function start({ schedule = true } = {}) {
    state = await readDeadlineReminderState(userDataPath());
    if (schedule) {
      timer = setInterval(run, REMINDER_SCAN_INTERVAL_MS);
      timer.unref?.();
    }
    return { supported: isSupported() };
  }

  async function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    for (const waiters of readyWaiters.values()) waiters.forEach((check) => check(true));
    await runQueue.catch(() => {});
    liveNotifications.clear();
    delivered = [];
    lastError = null;
  }

  return { registerIpc, start, stop, sync, run, check, getState, broadcastState };
}

module.exports = {
  createDeadlineReminderController,
  deadlineReminderGroups,
  deadlineReminderKey,
  deadlineReminderStage,
  reconcileDeadlineReminderState,
  normalizeDeadlineReminderMinutes,
  normalizeReminderState,
  normalizeReminderTasks,
  readDeadlineReminderState,
  reminderCopy,
  reminderOffsetLabel,
  reminderStateFilePath,
  writeDeadlineReminderState,
};
