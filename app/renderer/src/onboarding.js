/* ============================================================
   Loop 首次启动设置向导（正式应用实现 · onboarding.js）
   3 步实景校准：外观 · 关键功能 · 开始使用
   - 全新安装首次启动自动打开（老用户已有工作区不打扰）
   - 随时可在「设置 → 帮助与反馈」重新打开
   - 严格遵守零绿色输入外框与工作台标题无前置完成按钮
   ============================================================ */
(() => {
  "use strict";

  const STEP_META = [
    { id: "look", num: "01", label: "外观", title: "先把界面调顺眼", desc: "点击即实时预览，之后随时可在设置修改。" },
    { id: "features", num: "02", label: "关键功能", title: "开启核心功能", desc: "先定好常用项，其余保持默认。" },
    { id: "start", num: "03", label: "开始使用", title: "选择起步方式", desc: "数据默认存在本机，无需登录即可开始。" },
  ];

  const THEME_LABEL = { light: "浅色", dark: "深色", system: "跟随系统" };
  const SCALE_LABEL = { current: "小", larger: "标准", large: "大" };
  const WIDTH_LABEL = { narrow: "窄 · 640px 专注读", default: "标准 · 760px 平衡", wide: "宽 · 920px 宽表格" };
  const LEAD_LABEL = { 15: "提前 15 分钟", 30: "提前 30 分钟", 60: "提前 1 小时" };

  const ob = {
    open: false,
    replay: false,
    busy: false,
    step: 0,
    visited: new Set([0]),
    prevSnapshot: null,
    draft: null,
  };

  function getHost() {
    let host = document.getElementById("onboardingHost");
    if (!host) {
      host = document.createElement("div");
      host.id = "onboardingHost";
      document.body.appendChild(host);
    }
    host.classList.add("ob-host");
    host.setAttribute("role", "dialog");
    host.setAttribute("aria-modal", "true");
    host.setAttribute("aria-label", "Loop 首次启动设置");
    host.setAttribute("tabindex", "-1");
    return host;
  }

  function normScale(value) {
    if (value === "current") return "current";
    if (value === "large" || value === "largest") return "large";
    return "larger";
  }

  function normWidth(value) {
    if (value === "narrow") return "narrow";
    if (value === "wide" || value === "full") return "wide";
    return "default";
  }

  function buildInitialDraft(isReplay) {
    const prefs = state.uiPreferences || {};
    const wg = typeof todayWidgetWindowState === "object" && todayWidgetWindowState ? todayWidgetWindowState : {};
    const widgetMode = wg.docked ? "docked" : (wg.fadeMode === "soft" || wg.fadeMode === "ultra" ? "soft" : (isReplay ? "solid" : "soft"));
    const loginSupported = loginStartupStatus?.supported !== false && Boolean(window.personalTaskTrack?.loginStartup);
    const loginEnabled = isReplay ? loginStartupStatus?.enabled === true : (loginStartupStatus?.enabled === true);
    const autoSnapEnabled = typeof dataBackupOverview?.automatic?.enabled === "boolean"
      ? dataBackupOverview.automatic.enabled
      : true;
    const hasExistingTasks = Array.isArray(state.tasks) && state.tasks.length > 0;
    return {
      themeMode: ["light", "dark", "system"].includes(state.theme) ? state.theme : "light",
      fontScale: normScale(state.fontScale),
      briefSerif: prefs.briefSerif === true,
      knowledgeWidth: normWidth(state.knowledgeWidth),
      widgetOn: isReplay ? Boolean(wg.visible) : true,
      widgetMode,
      noteLocMode: prefs.knowledgeDefaultSaveDir ? "local" : "managed",
      noteDir: prefs.knowledgeDefaultSaveDir || "",
      loginStartup: loginEnabled,
      loginSupported,
      reminders: prefs.deadlineReminders !== false,
      reminderLead: [15, 30, 60].includes(prefs.deadlineReminderLead) ? prefs.deadlineReminderLead : 30,
      startMode: isReplay && hasExistingTasks ? "keep" : "example",
      firstTitle: "",
      firstKind: "complex",
      autoSnapshots: autoSnapEnabled,
      autoSnapshotsInitial: autoSnapEnabled,
      openNotionAfter: false,
    };
  }

  function applyLiveAppearance() {
    if (!ob.draft) return;
    state.theme = ob.draft.themeMode;
    state.fontScale = ob.draft.fontScale;
    state.knowledgeWidth = ob.draft.knowledgeWidth;
    state.uiPreferences = normalizeUiPreferences({
      ...state.uiPreferences,
      briefSerif: ob.draft.briefSerif,
    });
    if (typeof applyDocumentAppearance === "function") applyDocumentAppearance();
    window.LoopWindow25?.publishChromeColors?.();
    if (typeof publishTodayWidgetSnapshot === "function") publishTodayWidgetSnapshot();
  }

  async function hydrateDesktopCapabilities() {
    const tasks = [];
    if (window.personalTaskTrack?.loginStartup && !loginStartupStatus) {
      tasks.push(
        window.personalTaskTrack.loginStartup().then((status) => {
          loginStartupStatus = status;
          if (ob.open && ob.draft && status) {
            ob.draft.loginSupported = status.supported !== false;
            ob.draft.loginStartup = status.enabled === true;
          }
        }).catch(() => {})
      );
    }
    if (typeof desktopDataBackup !== "undefined" && desktopDataBackup?.overview && !dataBackupOverview) {
      tasks.push(
        desktopDataBackup.overview().then((overview) => {
          dataBackupOverview = overview;
          if (ob.open && ob.draft && typeof overview?.automatic?.enabled === "boolean") {
            ob.draft.autoSnapshots = overview.automatic.enabled;
            ob.draft.autoSnapshotsInitial = overview.automatic.enabled;
          }
        }).catch(() => {})
      );
    }
    if (tasks.length) {
      await Promise.all(tasks);
      if (ob.open) renderOnboarding(true);
    }
  }

  function openOnboarding(options = {}) {
    if (ob.open) return;
    const isReplay = options.replay === true;
    ob.replay = isReplay;
    ob.busy = false;
    ob.prevSnapshot = {
      theme: state.theme,
      fontScale: state.fontScale,
      knowledgeWidth: state.knowledgeWidth,
      briefSerif: state.uiPreferences?.briefSerif === true,
    };
    ob.draft = buildInitialDraft(isReplay);
    const startStep = Number.isInteger(options.step) ? options.step : 0;
    ob.step = Math.max(0, Math.min(STEP_META.length - 1, startStep));
    ob.visited = new Set();
    for (let i = 0; i <= ob.step; i++) ob.visited.add(i);
    ob.open = true;

    const host = getHost();
    host.classList.remove("is-closing");
    host.hidden = false;
    document.body.classList.add("is-onboarding-open");
    applyLiveAppearance();
    renderOnboarding(false);
    host.focus({ preventScroll: true });
    void hydrateDesktopCapabilities();
  }

  function closeOnboarding({ restoreAppearance = false, markDone = false, onClosed = null } = {}) {
    if (!ob.open) return;
    if (restoreAppearance && ob.prevSnapshot) {
      state.theme = ob.prevSnapshot.theme;
      state.fontScale = ob.prevSnapshot.fontScale;
      state.knowledgeWidth = ob.prevSnapshot.knowledgeWidth;
      state.uiPreferences = normalizeUiPreferences({
        ...state.uiPreferences,
        briefSerif: ob.prevSnapshot.briefSerif,
      });
      if (typeof applyDocumentAppearance === "function") applyDocumentAppearance();
      window.LoopWindow25?.publishChromeColors?.();
      if (typeof publishTodayWidgetSnapshot === "function") publishTodayWidgetSnapshot();
    }
    if (markDone) {
      LoopUiPreferences.update({ firstLaunchSetupDone: true });
      if (typeof flushSave === "function") void flushSave();
    }
    ob.open = false;
    ob.busy = false;
    const host = getHost();
    document.body.classList.remove("is-onboarding-open");
    host.classList.add("is-closing");
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    window.setTimeout(() => {
      if (!ob.open) {
        host.hidden = true;
        host.classList.remove("is-closing");
      }
      if (typeof onClosed === "function") onClosed();
    }, reduced ? 10 : 180);
  }

  function createFirstTaskFromOnboarding(titleText, kind) {
    const cleanTitle = (titleText || "").trim() || "整理本周需要推进的第一件事";
    const task = makeTask(cleanTitle);
    const isLight = kind === "light";
    task.kind = isLight ? "light" : "complex";
    const today = typeof localDateKey === "function" ? localDateKey(loopNow()) : new Date().toISOString().slice(0, 10);
    task.todayDate = today;
    task.todayScheduledDate = today;
    if (!isLight) {
      task.nodes = normalizeNodes([{ id: id("node"), title: "明确第一步要确认的事情", status: "todo", children: [], note: "" }], task.id);
    }
    state.tasks.unshift(task);
    state.settingsOpen = false;
    state.calendarOpen = false;
    state.reviewOpen = false;
    state.trashOpen = false;
    state.knowledgeOpen = false;
    state.taskFilter = "active";
    state.activeGroupId = ALL_TASKS_GROUP_ID;
    state.activeTaskId = task.id;
    state.taskPane = "flow";
    save();
    return task;
  }

  async function commitOnboarding(action = "finish") {
    if (!ob.draft || ob.busy) return;
    ob.busy = true;
    renderOnboarding(true);
    const d = ob.draft;

    try {
      // 1. 外观与核心 UI 偏好
      state.theme = d.themeMode;
      state.fontScale = d.fontScale;
      state.knowledgeWidth = d.knowledgeWidth;
      const cleanNoteDir = d.noteLocMode === "local" ? (d.noteDir || "").trim() : "";
      state.uiPreferences = normalizeUiPreferences({
        ...state.uiPreferences,
        briefSerif: d.briefSerif,
        knowledgeDefaultSaveDir: cleanNoteDir,
        deadlineReminders: d.reminders,
        deadlineReminderLead: d.reminderLead,
        firstLaunchSetupDone: true,
      });
      if (typeof applyDocumentAppearance === "function") applyDocumentAppearance();
      window.LoopWindow25?.publishChromeColors?.();
      save();
      if (typeof publishDeadlineReminderSnapshot === "function") publishDeadlineReminderSnapshot();

      // 2. 今日浮窗设置
      if (typeof desktopTodayWidget !== "undefined" && desktopTodayWidget?.setPreferences) {
        const widgetPrefs = {
          visible: d.widgetOn,
          launchWithApp: d.widgetOn,
          alwaysOnTop: true,
          clickThrough: false,
          docked: d.widgetOn && d.widgetMode === "docked",
          fadeMode: d.widgetOn && d.widgetMode === "soft" ? "soft" : "off",
        };
        await desktopTodayWidget.setPreferences(widgetPrefs).catch(() => {});
        if (d.widgetOn && desktopTodayWidget.show) {
          await desktopTodayWidget.show().catch(() => {});
        } else if (!d.widgetOn && desktopTodayWidget.hide) {
          await desktopTodayWidget.hide().catch(() => {});
        }
      }

      // 3. 开机启动（仅当环境支持且发生变更或显式启用）
      if (window.personalTaskTrack?.loginStartup && d.loginSupported) {
        if (loginStartupStatus?.enabled !== d.loginStartup) {
          loginStartupStatus = await window.personalTaskTrack.loginStartup(d.loginStartup).catch(() => loginStartupStatus);
        }
      }

      // 4. 自动快照开关
      if (typeof desktopDataBackup !== "undefined" && desktopDataBackup?.setAutomatic && d.autoSnapshots !== d.autoSnapshotsInitial) {
        const snapRes = await desktopDataBackup.setAutomatic(d.autoSnapshots).catch(() => null);
        if (snapRes && dataBackupOverview?.automatic) {
          dataBackupOverview.automatic.enabled = snapRes.enabled;
        }
      }

      if (typeof flushSave === "function") await flushSave();

      closeOnboarding({
        restoreAppearance: false,
        markDone: false,
        onClosed: async () => {
          if (action === "restore") {
            render();
            if (typeof shellOpenBackupRestore === "function") shellOpenBackupRestore();
            return;
          }

          if (d.startMode === "example") {
            if (window.personalTaskTrack?.taskShare?.importDefaultExample && typeof importDefaultExampleTaskFromApp === "function") {
              await importDefaultExampleTaskFromApp();
            } else if (typeof shellLoadClassicExample === "function") {
              await shellLoadClassicExample();
            }
          } else if (d.startMode === "first-task") {
            createFirstTaskFromOnboarding(d.firstTitle, d.firstKind);
          }

          if (d.openNotionAfter) {
            state.settingsOpen = true;
            state.calendarOpen = false;
            state.reviewOpen = false;
            state.trashOpen = false;
            state.knowledgeOpen = false;
            activeSettingsPage = "data";
            render();
            if (typeof shellToast === "function") shellToast("设置已生效，已为你打开 Notion 同步配置");
            return;
          }

          render();
          if (typeof shellToast === "function") {
            shellToast(`工作台已就绪（${THEME_LABEL[d.themeMode]} · ${d.widgetOn ? "今日浮窗开" : "浮窗关"}）`);
          }
        },
      });
    } catch (error) {
      console.error("Failed to apply onboarding preferences.", error);
      ob.busy = false;
      renderOnboarding(true);
      if (typeof showWorkspaceError === "function") showWorkspaceError("部分设置未能保存，请重试");
    }
  }

  function renderStep1(d) {
    const themes = [
      ["light", "浅色", "is-light"],
      ["dark", "深色", "is-dark"],
      ["system", "跟随系统", "sys"],
    ];
    return `
      <div class="ob-stack">
        <div>
          <div class="ob-sec-lbl"><span>界面主题</span></div>
          <div class="ob-theme-grid" role="radiogroup" aria-label="界面主题">
            ${themes.map(([k, lbl, cls]) => `
              <button class="ob-tcard ${d.themeMode === k ? "on" : ""}" type="button" role="radio" aria-checked="${d.themeMode === k}" data-ob="theme" data-v="${k}">
                <div class="ob-tcard-pv ${cls}">
                  ${k === "system"
                    ? `<i class="p1"><span class="dot-bar"><b></b><b></b><b></b></span><span class="mini-line l1"></span><span class="mini-line l2"></span></i><i class="p2"><span class="mini-line l1"></span><span class="mini-line l2"></span><span class="mini-line l3"></span></i>`
                    : `<i class="p1"><span class="dot-bar"><b></b><b></b><b></b></span></i><i class="p2"><span class="mini-line l1"></span><span class="mini-line l2"></span></i><i class="p3"><span class="mini-line l1"></span><span class="mini-line l2"></span><span class="mini-line l3"></span></i>`}
                </div>
                <div class="ob-tcard-meta">
                  <span>${lbl}</span>
                  <span class="ob-tcard-chk">${d.themeMode === k ? shellIcon("check") : ""}</span>
                </div>
              </button>
            `).join("")}
          </div>
        </div>

        <div>
          <div class="ob-sec-lbl"><span>阅读与排版</span></div>
          <div class="ob-card">
            <div class="ob-row">
              <div class="ob-row-l"><b>界面字号</b></div>
              <div class="ob-seg" role="radiogroup" aria-label="界面字号">
                ${[["current", "小"], ["larger", "标准"], ["large", "大"]].map(([v, l]) =>
                  `<button type="button" role="radio" aria-checked="${d.fontScale === v}" class="${d.fontScale === v ? "on" : ""}" data-ob="fontScale" data-v="${v}">${l}</button>`
                ).join("")}
              </div>
            </div>
            <div class="ob-row">
              <div class="ob-row-l">
                <b>简报正文用宋体</b>
                <span>区分思考正文与界面文字</span>
              </div>
              <button class="ob-switch ${d.briefSerif ? "on" : ""}" type="button" role="switch" aria-checked="${d.briefSerif}" aria-label="简报正文用宋体" data-ob="toggle" data-k="briefSerif"></button>
            </div>
            <div class="ob-row">
              <div class="ob-row-l"><b>知识笔记页宽</b></div>
              <div class="ob-seg" role="radiogroup" aria-label="知识笔记页宽">
                ${[["narrow", "窄"], ["default", "标准"], ["wide", "宽"]].map(([v, l]) =>
                  `<button type="button" role="radio" aria-checked="${d.knowledgeWidth === v}" class="${d.knowledgeWidth === v ? "on" : ""}" data-ob="knowledgeWidth" data-v="${v}">${l}</button>`
                ).join("")}
              </div>
            </div>
          </div>
        </div>
      </div>`;
  }

  function renderStep2(d) {
    const canChooseDir = Boolean(typeof desktopKnowledgeFile !== "undefined" && desktopKnowledgeFile?.chooseDirectory);
    return `
      <div class="ob-stack">
        <div>
          <div class="ob-sec-lbl"><span>今日浮窗</span></div>
          <div class="ob-card">
            <div class="ob-row">
              <div class="ob-row-l">
                <b>启动时打开今日浮窗</b>
                <span>在桌面保留今日清单与速记</span>
              </div>
              <button class="ob-switch ${d.widgetOn ? "on" : ""}" type="button" role="switch" aria-checked="${d.widgetOn}" aria-label="启动时打开今日浮窗" data-ob="toggle" data-k="widgetOn"></button>
            </div>
            ${d.widgetOn ? `
              <div class="ob-subrow">
                <span class="ob-subrow-lbl">防遮挡</span>
                <div class="ob-seg" role="radiogroup" aria-label="防遮挡方式">
                  ${[["soft", "自动淡化"], ["docked", "贴边耳片"], ["solid", "始终置顶"]].map(([v, l]) =>
                    `<button type="button" role="radio" aria-checked="${d.widgetMode === v}" class="${d.widgetMode === v ? "on" : ""}" data-ob="widgetMode" data-v="${v}">${l}</button>`
                  ).join("")}
                </div>
              </div>
            ` : ""}
          </div>
        </div>

        <div>
          <div class="ob-sec-lbl"><span>知识笔记保存位置</span></div>
          <div class="ob-opt-list" role="radiogroup" aria-label="知识笔记保存位置">
            <div class="ob-opt ${d.noteLocMode === "managed" ? "on" : ""}" role="radio" tabindex="0" aria-checked="${d.noteLocMode === "managed"}" data-ob="noteLocMode" data-v="managed">
              <div class="ob-opt-top">
                <span class="ob-radio" aria-hidden="true"></span>
                <div class="ob-opt-copy">
                  <div class="ob-opt-title"><span>Loop 托管</span><span class="ob-badge">推荐</span></div>
                  <div class="ob-opt-desc">自动保存与快照，无需管理文件。</div>
                </div>
              </div>
            </div>
            <div class="ob-opt ${d.noteLocMode === "local" ? "on" : ""}" role="radio" tabindex="0" aria-checked="${d.noteLocMode === "local"}" data-ob="noteLocMode" data-v="local">
              <div class="ob-opt-top">
                <span class="ob-radio" aria-hidden="true"></span>
                <div class="ob-opt-copy">
                  <div class="ob-opt-title"><span>指定本机文件夹</span><span class="ob-badge neutral">Markdown</span></div>
                  <div class="ob-opt-desc">直接读写本地 .md 文件。</div>
                </div>
              </div>
              ${d.noteLocMode === "local" ? `
                <div class="ob-inline-box" data-ob-stop="1">
                  <div class="ob-dir-row">
                    <label class="ob-input-wrap">
                      ${shellIcon("folderOutline")}
                      <input id="obNoteDirIn" class="mono" type="text" value="${escAttr(d.noteDir)}" placeholder="${canChooseDir ? "点击右侧选择本机文件夹…" : "~/Notes/Work"}" aria-label="知识笔记默认文件夹路径">
                    </label>
                    ${canChooseDir ? `<button type="button" class="ob-dir-pick" data-ob="pick-dir">选择文件夹…</button>` : ""}
                  </div>
                </div>
              ` : ""}
            </div>
          </div>
        </div>

        <div>
          <div class="ob-sec-lbl"><span>启动与提醒</span></div>
          <div class="ob-card">
            <div class="ob-row ${d.loginSupported ? "" : "is-dim"}">
              <div class="ob-row-l">
                <b>开机自动启动</b>
                ${d.loginSupported ? "" : "<span>当前运行环境不可用</span>"}
              </div>
              <button class="ob-switch ${d.loginStartup && d.loginSupported ? "on" : ""}" type="button" role="switch" aria-checked="${d.loginStartup && d.loginSupported}" aria-label="开机自动启动" data-ob="toggle" data-k="loginStartup" ${d.loginSupported ? "" : "disabled"}></button>
            </div>
            <div class="ob-row">
              <div class="ob-row-l"><b>桌面截止提醒</b></div>
              <button class="ob-switch ${d.reminders ? "on" : ""}" type="button" role="switch" aria-checked="${d.reminders}" aria-label="桌面截止提醒" data-ob="toggle" data-k="reminders"></button>
            </div>
            ${d.reminders ? `
              <div class="ob-subrow">
                <span class="ob-subrow-lbl">提前提醒</span>
                <div class="ob-seg" role="radiogroup" aria-label="提前提醒时间">
                  ${[[15, "15 分钟"], [30, "30 分钟"], [60, "1 小时"]].map(([v, l]) =>
                    `<button type="button" role="radio" aria-checked="${d.reminderLead === v}" class="${d.reminderLead === v ? "on" : ""}" data-ob="reminderLead" data-v="${v}">${l}</button>`
                  ).join("")}
                </div>
              </div>
            ` : ""}
          </div>
        </div>
      </div>`;
  }

  function renderStep3(d) {
    const hasExisting = ob.replay && Array.isArray(state.tasks) && state.tasks.length > 0;
    const canRestore = Boolean(typeof desktopDataBackup !== "undefined" && desktopDataBackup);
    return `
      <div class="ob-stack">
        <div>
          <div class="ob-sec-lbl"><span>${hasExisting ? "工作区内容" : "初始工作区"}</span></div>
          <div class="ob-opt-list" role="radiogroup" aria-label="初始工作区">
            ${hasExisting ? `
              <div class="ob-opt ${d.startMode === "keep" ? "on" : ""}" role="radio" tabindex="0" aria-checked="${d.startMode === "keep"}" data-ob="startMode" data-v="keep">
                <div class="ob-opt-top">
                  <span class="ob-radio" aria-hidden="true"></span>
                  <div class="ob-opt-copy">
                    <div class="ob-opt-title"><span>保留当前工作区</span><span class="ob-badge">推荐</span></div>
                    <div class="ob-opt-desc">仅应用本次调整的外观与功能设置。</div>
                  </div>
                </div>
              </div>
            ` : ""}

            <div class="ob-opt ${d.startMode === "example" ? "on" : ""}" role="radio" tabindex="0" aria-checked="${d.startMode === "example"}" data-ob="startMode" data-v="example">
              <div class="ob-opt-top">
                <span class="ob-radio" aria-hidden="true"></span>
                <div class="ob-opt-copy">
                  <div class="ob-opt-title"><span>带一份经典示例任务</span>${hasExisting ? "" : `<span class="ob-badge">推荐</span>`}</div>
                  <div class="ob-opt-desc">含处理流与知识笔记，随时可删。</div>
                </div>
              </div>
            </div>

            <div class="ob-opt ${d.startMode === "first-task" ? "on" : ""}" role="radio" tabindex="0" aria-checked="${d.startMode === "first-task"}" data-ob="startMode" data-v="first-task">
              <div class="ob-opt-top">
                <span class="ob-radio" aria-hidden="true"></span>
                <div class="ob-opt-copy">
                  <div class="ob-opt-title"><span>${hasExisting ? "新建一件事并打开" : "先记下第一件事"}</span></div>
                  <div class="ob-opt-desc">进入工作台后立即打开。</div>
                </div>
              </div>
              ${d.startMode === "first-task" ? `
                <div class="ob-inline-box" data-ob-stop="1">
                  <label class="ob-input-wrap">
                    ${shellIcon("edit")}
                    <input id="obFirstTitleIn" type="text" value="${escAttr(d.firstTitle)}" placeholder="输入任务标题，例如：整理本周发布清单" aria-label="第一件事的标题">
                  </label>
                  <div class="ob-chips">
                    <button type="button" class="ob-chip ${d.firstKind === "complex" ? "on" : ""}" data-ob="firstKind" data-v="complex">复杂事项</button>
                    <button type="button" class="ob-chip ${d.firstKind === "light" ? "on" : ""}" data-ob="firstKind" data-v="light">轻事项</button>
                  </div>
                </div>
              ` : ""}
            </div>

            ${hasExisting ? "" : `
              <div class="ob-opt ${d.startMode === "blank" ? "on" : ""}" role="radio" tabindex="0" aria-checked="${d.startMode === "blank"}" data-ob="startMode" data-v="blank">
                <div class="ob-opt-top">
                  <span class="ob-radio" aria-hidden="true"></span>
                  <div class="ob-opt-copy">
                    <div class="ob-opt-title"><span>空白工作区</span></div>
                    <div class="ob-opt-desc">从 0 开始，需要时可在帮助载入示例。</div>
                  </div>
                </div>
              </div>
            `}
          </div>
        </div>

        <div>
          <div class="ob-sec-lbl"><span>保护与已有数据</span></div>
          <div class="ob-card" style="margin-bottom:8px">
            <div class="ob-row">
              <div class="ob-row-l">
                <b>本机自动快照</b>
                <span>每日本地留底保护</span>
              </div>
              <button class="ob-switch ${d.autoSnapshots ? "on" : ""}" type="button" role="switch" aria-checked="${d.autoSnapshots}" aria-label="本机自动快照" data-ob="toggle" data-k="autoSnapshots"></button>
            </div>
          </div>
          <div class="ob-aux-grid">
            <button type="button" class="ob-aux-btn" data-ob="restore-backup" ${canRestore ? "" : "disabled"}>
              ${shellIcon("upload")}
              <div><b>从备份恢复</b><span>导入 .loopbak</span></div>
            </button>
            <button type="button" class="ob-aux-btn ${d.openNotionAfter ? "on" : ""}" data-ob="toggle" data-k="openNotionAfter" aria-pressed="${d.openNotionAfter}">
              ${shellIcon("notionCloud")}
              <div><b>${d.openNotionAfter ? "进入后配置 Notion" : "连接 Notion 同步"}</b><span>${d.openNotionAfter ? "已勾选" : "可选"}</span></div>
            </button>
          </div>
        </div>
      </div>`;
  }

  function renderStagePreview(d) {
    const locText = d.noteLocMode === "local" ? (d.noteDir.trim() || "本机文件夹") : "Loop 托管";
    const isStep1 = ob.step === 0;
    const isStep2 = ob.step === 1;
    const isStep3 = ob.step === 2;

    const pillLabel = isStep1
      ? `实景工作台 · ${THEME_LABEL[d.themeMode]} · 字号${SCALE_LABEL[d.fontScale]}`
      : isStep2
        ? `桌面协作实景 · ${d.widgetOn ? "今日浮窗已开启" : "仅主窗口"}`
        : `工作台就绪预览 · ${d.startMode === "example" ? "经典示例任务" : d.startMode === "first-task" ? "自定义首条任务" : d.startMode === "keep" ? "保留当前工作区" : "空白工作区"}`;

    const stageMeta = isStep1
      ? (d.briefSerif ? "简报宋体 · " : "无衬线 · ") + WIDTH_LABEL[d.knowledgeWidth]
      : isStep2
        ? (d.reminders ? LEAD_LABEL[d.reminderLead] : "提醒已关闭")
        : (d.autoSnapshots ? "本地自动快照" : "手动备份");

    let workHtml = "";
    if (isStep3 && d.startMode === "blank") {
      workHtml = `
        <div class="ob-mini-empty">
          <b>干净的工作台已就绪</b>
          <span>从左侧「+ 新建任务」或按 ⌘K 开始记录第一件事，处理流与知识笔记会按需展开。</span>
          <div class="ob-mini-kbd"><span>+ 新建任务</span><span>·</span><span class="mono">⌘K</span></div>
        </div>`;
    } else if (isStep3 && d.startMode === "first-task") {
      const titlePreview = (d.firstTitle || "").trim() || "整理本周版本发布清单";
      const isLight = d.firstKind === "light";
      workHtml = `
        <div class="ob-mini-title">${esc(titlePreview)}</div>
        <div class="ob-mini-meta"><span>默认分组</span><span>·</span><span>今天</span><span>·</span><span>${isLight ? "轻事项" : "复杂事项"}</span></div>
        ${isLight
          ? `<div class="ob-mini-brief ${d.briefSerif ? "is-serif" : ""}">
              <div class="ob-mini-brief-lbl"><span>轻事项备注</span><span>随时可升级为复杂事项</span></div>
              直接写下要点即可推进；后续需要拆解子节点或挂载笔记时可一键升级。
            </div>`
          : `<div class="ob-mini-brief ${d.briefSerif ? "is-serif" : ""}">
              <div class="ob-mini-brief-lbl"><span>任务简报</span><span>${d.briefSerif ? "宋体正文" : "无衬线正文"}</span></div>
              记录背景、当前判断与最终结论，每次回到这件事都能迅速接上思路。
            </div>
            <div class="ob-mini-nodes">
              <div class="ob-mini-node"><i class="st"></i><div class="ntxt">明确第一步要确认的事情<span class="nsnip">按 Enter 连续拆分下一步，Tab 缩进为子步骤</span></div></div>
            </div>`}
      `;
    } else {
      const taskTitle = isStep3 && d.startMode === "example" ? "示例：排查搜索结果为什么跳回旧查询" : "排查 Windows 升级后今日浮窗不再置顶";
      const briefText = isStep3 && d.startMode === "example"
        ? "完整可编辑示例：演示如何用处理流拆解排查路径、在节点留存验证依据，并用知识笔记沉淀方案。"
        : "更像是升级重启时浮窗先于主窗口创建，setAlwaysOnTop 在 ready-to-show 之前调用被系统忽略。";
      workHtml = `
        <div class="ob-mini-title">${esc(taskTitle)}</div>
        <div class="ob-mini-meta"><span>${isStep3 && d.startMode === "example" ? "默认" : "线上问题"}</span><span>·</span><span>今天</span><span>·</span><span>3 项节点</span></div>
        <div class="ob-mini-brief ${d.briefSerif ? "is-serif" : ""}">
          <div class="ob-mini-brief-lbl"><span>简报 · 进展</span><span>${d.briefSerif ? "宋体" : "默认无衬线"}</span></div>
          ${esc(briefText)}
        </div>
        <div class="ob-mini-nodes">
          <div class="ob-mini-node is-done"><i class="st done"></i><div class="ntxt">复现并采集窗口层级日志<span class="nsnip">已确认 Win11 DWM 焦点切换触发 Z-order 重置</span></div></div>
          <div class="ob-mini-node"><i class="st review"></i><div class="ntxt">在 ready-to-show 后二次应用置顶<span class="nsnip">待确认 · 需补充升级回归测试</span></div></div>
          <div class="ob-mini-node sub"><i class="st"></i><div class="ntxt">核对 macOS floating 与 Win11 差异</div></div>
        </div>`;
    }

    const listRows = isStep3 && d.startMode === "blank"
      ? `<div style="padding:18px 8px;font-size:10.5px;color:var(--workspace-faint);text-align:center">0 项任务</div>`
      : isStep3 && d.startMode === "first-task"
        ? `<div class="ob-mini-item on"><i class="ob-mini-ring"></i><span>${esc((d.firstTitle || "").trim() || "整理本周版本发布清单")}</span></div>`
        : `
          <div class="ob-mini-item on"><i class="ob-mini-ring"></i><span>${isStep3 && d.startMode === "example" ? "排查搜索结果跳回旧查询" : "排查升级后浮窗不置顶"}</span></div>
          <div class="ob-mini-item"><i class="ob-mini-ring"></i><span>知识笔记保存位置设计</span></div>
          <div class="ob-mini-item is-done"><i class="ob-mini-ring"></i><span>统一中性输入焦点边线</span></div>
        `;

    const floatHtml = isStep2 && d.widgetOn ? `
      <div class="ob-float-preview ${d.widgetMode === "soft" ? "is-soft" : d.widgetMode === "docked" ? "is-docked" : ""}">
        <div class="ob-fp-ear">今日浮窗</div>
        <div class="ob-fp-full">
          <div class="ob-fp-h"><span>今日浮窗</span><span class="ob-fp-tag">${d.widgetMode === "soft" ? "自动淡化" : "置顶"}</span></div>
          <div class="ob-fp-row"><i class="r"></i><span>排查升级后浮窗不置顶</span></div>
          <div class="ob-fp-row"><i class="r"></i><span>复核发布验收清单</span></div>
        </div>
      </div>` : "";

    const notifHtml = isStep2 && d.reminders ? `
      <div class="ob-notif-preview">
        <div class="ob-notif-ic">${shellIcon("clock")}</div>
        <div class="ob-notif-copy">
          <b>截止提醒 · ${LEAD_LABEL[d.reminderLead]}</b>
          <span>「版本发布清单」将于 18:00 截止</span>
        </div>
      </div>` : "";

    const bottomDeck = isStep1 ? `
      <div class="ob-note-width-card">
        <div class="ob-nwc-head"><strong>知识笔记阅读栏宽实景</strong><span class="mono">${WIDTH_LABEL[d.knowledgeWidth]}</span></div>
        <div class="ob-nwc-stage">
          <div class="ob-nwc-col w-${d.knowledgeWidth}">
            <b>Windows 浮窗置顶排查笔记.md</b>
            升级重启后，若浮窗在主窗口就绪前应用置顶，系统会重置 Z-order；统一在 ready-to-show 后二次校准，并补齐双平台回归用例。
          </div>
        </div>
      </div>` : isStep2 ? `
      <div class="ob-desk-strip">
        <div class="ob-desk-chip"><span class="k">今日浮窗</span><span class="v">${d.widgetOn ? (d.widgetMode === "soft" ? "开启 · 自动淡化" : d.widgetMode === "docked" ? "开启 · 贴边耳片" : "开启 · 始终置顶") : "关闭"}</span></div>
        <div class="ob-desk-chip"><span class="k">笔记保存位置</span><span class="v mono">${esc(locText)}</span></div>
        <div class="ob-desk-chip"><span class="k">开机自启</span><span class="v">${d.loginStartup && d.loginSupported ? "已启用" : "手动启动"}</span></div>
      </div>` : `
      <div class="ob-summary-grid">
        <button type="button" class="ob-sum-item" data-ob="jump" data-v="0">
          <div><span class="k">01 外观与排版</span><span class="v">${THEME_LABEL[d.themeMode]} · 字号${SCALE_LABEL[d.fontScale]}${d.briefSerif ? " · 宋体简报" : ""}</span></div>
          <span class="edit">修改</span>
        </button>
        <button type="button" class="ob-sum-item" data-ob="jump" data-v="1">
          <div><span class="k">02 关键功能</span><span class="v">${d.widgetOn ? "今日浮窗开" : "浮窗关"} · ${d.noteLocMode === "local" ? "本机目录" : "Loop 托管"}</span></div>
          <span class="edit">修改</span>
        </button>
      </div>`;

    return `
      <div class="ob-stage-bar">
        <div class="ob-stage-pill"><span class="ob-live-dot"></span><span>${esc(pillLabel)}</span></div>
        <div class="ob-stage-meta">${esc(stageMeta)}</div>
      </div>
      <div class="ob-stage-canvas">
        <div class="ob-mock-desk">
          <div class="ob-mini-win ${isStep2 ? "is-backdrop" : ""}">
            <div class="ob-mini-tb">
              <div class="ob-mini-dots"><i></i><i></i><i></i></div>
              <div class="ob-mini-tabs">
                <span class="ob-mini-tab on">处理流</span>
                <span class="ob-mini-tab">知识笔记</span>
              </div>
              <div class="ob-mini-loc" title="${escAttr(locText)}">${shellIcon(d.noteLocMode === "local" ? "folderOutline" : "lock")}<span>${esc(locText)}</span></div>
            </div>
            <div class="ob-mini-grid">
              <div class="ob-mini-side">
                <div class="ob-mini-nav on"><i class="dot"></i><span>今日</span></div>
                <div class="ob-mini-nav"><i class="dot"></i><span>全部任务</span></div>
                <div class="ob-mini-nav"><i class="dot"></i><span>知识笔记</span></div>
                <div class="ob-mini-nav"><i class="dot"></i><span>日历</span></div>
                <div class="ob-mini-side-foot"><i class="sdot"></i><span>${d.autoSnapshots ? "本机已保护" : "本机已保存"}</span></div>
              </div>
              <div class="ob-mini-list">
                <div class="ob-mini-lh"><span>进行中</span><span class="mono">${isStep3 && d.startMode === "blank" ? "0" : isStep3 && d.startMode === "first-task" ? "1" : "3"}</span></div>
                ${listRows}
              </div>
              <div class="ob-mini-work" data-scale="${d.fontScale}">
                ${workHtml}
              </div>
            </div>
          </div>
          ${floatHtml}
          ${notifHtml}
          ${bottomDeck}
        </div>
      </div>`;
  }

  function renderOnboarding(preserveScroll = true) {
    if (!ob.draft) return;
    const host = getHost();
    const prevScroll = preserveScroll ? (host.querySelector(".ob-body")?.scrollTop || 0) : 0;
    const d = ob.draft;
    const meta = STEP_META[ob.step];
    const bodyHtml = ob.step === 0 ? renderStep1(d) : ob.step === 1 ? renderStep2(d) : renderStep3(d);
    const nextLabel = ob.step === 0 ? "下一步 · 关键功能" : ob.step === 1 ? "下一步 · 开始使用" : (ob.busy ? "正在应用…" : "进入工作台");

    host.innerHTML = `
      <div class="ob-shell">
        <div class="ob-left">
          <div class="ob-top">
            <div class="ob-brand">
              <span class="ob-mark" aria-hidden="true">${shellIcon("loop")}</span>
              <span>Loop</span>
            </div>
            <span class="ob-top-tag">${ob.replay ? "快速设置向导" : "首次启动设置"}</span>
            <button type="button" class="ob-skip" data-ob="skip" ${ob.busy ? "disabled" : ""}>${ob.replay ? "关闭" : "跳过设置"}</button>
          </div>

          <div class="ob-steps" role="tablist" aria-label="设置步骤">
            ${STEP_META.map((s, idx) => {
              const isCur = idx === ob.step;
              const isDone = idx < ob.step || (!isCur && ob.visited.has(idx) && idx < Math.max(...ob.visited));
              return `
                <button type="button" role="tab" aria-selected="${isCur}" class="ob-step-btn ${isCur ? "on" : ""} ${isDone ? "done" : ""}" data-ob="jump" data-v="${idx}" ${ob.busy ? "disabled" : ""}>
                  <span class="ob-step-num">${isDone ? shellIcon("check") : s.num}</span>
                  <span>${s.label}</span>
                </button>`;
            }).join("")}
          </div>

          <div class="ob-body">
            <div class="ob-head">
              <div class="ob-eyebrow"><span>步骤 ${ob.step + 1} / ${STEP_META.length}</span><span>·</span><span>约 30 秒</span></div>
              <h1>${meta.title}</h1>
              <p>${meta.desc}</p>
            </div>
            ${bodyHtml}
          </div>

          <div class="ob-foot">
            ${ob.step > 0
              ? `<button type="button" class="ob-btn ghost" data-ob="prev" ${ob.busy ? "disabled" : ""}>${shellIcon("backChevron")}<span>上一步</span></button>`
              : `<span class="ob-foot-note">所有选项之后均可随时更改</span>`}
            <div class="ob-foot-acts">
              <button type="button" class="ob-btn primary" data-ob="${ob.step < STEP_META.length - 1 ? "next" : "finish"}" ${ob.busy ? "disabled" : ""}>
                <span>${nextLabel}</span>
                ${ob.step < STEP_META.length - 1 ? shellIcon("chevron") : shellIcon("check")}
              </button>
            </div>
          </div>
        </div>

        <aside class="ob-right" aria-label="实时工作台预览">
          ${renderStagePreview(d)}
        </aside>
      </div>`;

    if (prevScroll > 0) {
      const nextBody = host.querySelector(".ob-body");
      if (nextBody) nextBody.scrollTop = prevScroll;
    }
  }

  function updatePreviewOnly() {
    const host = getHost();
    const right = host.querySelector(".ob-right");
    if (right && ob.draft) right.innerHTML = renderStagePreview(ob.draft);
  }

  async function pickLocalNoteDirectory() {
    if (!ob.draft || typeof desktopKnowledgeFile === "undefined" || !desktopKnowledgeFile?.chooseDirectory) return;
    try {
      const result = await desktopKnowledgeFile.chooseDirectory({
        title: "选择知识笔记默认保存文件夹",
        defaultDirectory: ob.draft.noteDir || "",
      });
      if (result?.success && result.directory) {
        ob.draft.noteDir = result.directory;
        ob.draft.noteLocMode = "local";
        renderOnboarding(true);
      }
    } catch {
      if (typeof showWorkspaceError === "function") showWorkspaceError("无法选择文件夹，请重试");
    }
  }

  function bindHostEvents() {
    const host = getHost();
    if (host.dataset.obBound === "1") return;
    host.dataset.obBound = "1";

    host.addEventListener("click", (event) => {
      if (!ob.open || !ob.draft || ob.busy) return;
      if (event.target.closest('[data-ob-stop="1"]') && !event.target.closest("[data-ob]")) return;
      const el = event.target.closest("[data-ob]");
      if (!el) return;
      const act = el.dataset.ob;
      const val = el.dataset.v;
      const key = el.dataset.k;

      if (act === "theme") {
        ob.draft.themeMode = val;
        applyLiveAppearance();
        renderOnboarding(true);
      } else if (act === "fontScale") {
        ob.draft.fontScale = val;
        applyLiveAppearance();
        renderOnboarding(true);
      } else if (act === "knowledgeWidth") {
        ob.draft.knowledgeWidth = val;
        applyLiveAppearance();
        renderOnboarding(true);
      } else if (act === "widgetMode") {
        ob.draft.widgetMode = val;
        renderOnboarding(true);
      } else if (act === "reminderLead") {
        ob.draft.reminderLead = Number(val);
        renderOnboarding(true);
      } else if (act === "noteLocMode") {
        ob.draft.noteLocMode = val;
        renderOnboarding(true);
        if (val === "local") requestAnimationFrame(() => host.querySelector("#obNoteDirIn")?.focus({ preventScroll: true }));
      } else if (act === "pick-dir") {
        void pickLocalNoteDirectory();
      } else if (act === "startMode") {
        ob.draft.startMode = val;
        renderOnboarding(true);
        if (val === "first-task") requestAnimationFrame(() => host.querySelector("#obFirstTitleIn")?.focus({ preventScroll: true }));
      } else if (act === "firstKind") {
        ob.draft.firstKind = val;
        renderOnboarding(true);
      } else if (act === "toggle") {
        ob.draft[key] = !ob.draft[key];
        if (key === "briefSerif") applyLiveAppearance();
        renderOnboarding(true);
      } else if (act === "jump") {
        const idx = Number(val);
        if (!Number.isNaN(idx) && idx >= 0 && idx < STEP_META.length) {
          const changed = idx !== ob.step;
          ob.step = idx;
          ob.visited.add(idx);
          renderOnboarding(!changed);
        }
      } else if (act === "prev") {
        if (ob.step > 0) {
          ob.step--;
          renderOnboarding(false);
        }
      } else if (act === "next") {
        if (ob.step < STEP_META.length - 1) {
          ob.step++;
          ob.visited.add(ob.step);
          renderOnboarding(false);
        }
      } else if (act === "finish") {
        void commitOnboarding("finish");
      } else if (act === "restore-backup") {
        void commitOnboarding("restore");
      } else if (act === "skip") {
        closeOnboarding({
          restoreAppearance: ob.replay,
          markDone: !ob.replay,
          onClosed: () => {
            render();
            if (!ob.replay && typeof shellToast === "function") {
              shellToast("已跳过首次启动设置，可随时在「设置」修改");
            }
          },
        });
      }
    });

    host.addEventListener("keydown", (event) => {
      if (!ob.open || ob.busy) return;
      const radioCard = event.target.closest('.ob-opt[role="radio"]');
      if (radioCard && (event.key === "Enter" || event.key === " ") && event.target === radioCard) {
        event.preventDefault();
        radioCard.click();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeOnboarding({
          restoreAppearance: ob.replay,
          markDone: !ob.replay,
          onClosed: () => render(),
        });
      }
    });

    host.addEventListener("input", (event) => {
      if (!ob.draft) return;
      if (event.target.id === "obNoteDirIn") {
        ob.draft.noteDir = event.target.value;
        updatePreviewOnly();
      } else if (event.target.id === "obFirstTitleIn") {
        ob.draft.firstTitle = event.target.value;
        updatePreviewOnly();
      }
    });
  }

  function shouldAutoOpen(hasWorkspace) {
    if (hasWorkspace) return false;
    if (typeof dataProtectionMessage !== "undefined" && dataProtectionMessage) return false;
    if (state.onboardingSeeded === true) return false;
    if (state.uiPreferences?.firstLaunchSetupDone === true) return false;
    if (Array.isArray(state.tasks) && state.tasks.length > 0) return false;
    if (window.personalTaskTrack?.onboardingPolicy?.autoOpen === false) return false;
    return true;
  }

  function maybeAutoOpen(hasWorkspace) {
    bindHostEvents();
    const q = new URLSearchParams(window.location.search).get("onboarding");
    if (q) {
      const step = q === "2" ? 1 : q === "3" ? 2 : 0;
      openOnboarding({ step, replay: hasWorkspace });
      return true;
    }
    if (!shouldAutoOpen(hasWorkspace)) return false;
    openOnboarding({ step: 0, replay: false });
    return true;
  }

  bindHostEvents();

  window.LoopOnboarding = {
    open: (options = {}) => {
      bindHostEvents();
      openOnboarding(options);
    },
    close: (options = {}) => closeOnboarding(options),
    isOpen: () => ob.open,
    shouldAutoOpen,
    maybeAutoOpen,
  };
})();
