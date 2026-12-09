// The registry describes what each guide teaches and where it can be offered.
const LoopFeatureGuides = (() => {
  const model = LoopFeatureGuideModel;
  const guides = [{
    id: "quick-force-complete",
    // v0.2.116 shipped the shortcuts. The first release of this guide is later.
    introducedIn: "0.2.117",
    priority: 10,
    title: "任务快捷与强制完成",
    summary: "长按完成圆环，或按住 Shift 点击。",
    context: "completion-readiness",
    fallback: () => filteredTasks({ includeQuery: false }).some(task => task.status === "active" && !shellTaskIsNote(task)),
    successEvent: "forced-task-completion",
    replayInHelp: true,
    steps: [
      {
        title: "长按完成圆环",
        instruction: "按住圆环 450 毫秒。蓄力结束后，即使还没写结论，也可以直接完成任务。",
        gesture: "hold",
        task: "给客户发会议纪要链接",
        before: "未填结论",
        after: "任务已完成",
      },
      {
        title: "Shift + 点击",
        instruction: "按住 Shift，再点击完成圆环。任务会完成，未完成节点的原有进度会保留。",
        gesture: "shift",
        task: "排查登录态偶发失效",
        before: "1 个节点未完成",
        after: "任务已完成",
        retained: "复现失效问题 · 未完成",
      },
    ],
  }];

  const idleMs = 1800;
  const inlinePopovers = [
    "#updatePromptHost .upd-prompt", ".task-priority-popover", ".task-deadline-popover",
    ".task-recurrence-popover", ".task-group-select-content", ".repository-group-picker.is-open",
    ".node-record-window", "[data-global-search-panel]", "details[open] [role='menu']",
  ].join(", ");
  let host, status, card, demo;
  let offeredId = "";
  let composingTarget = null;
  let wasBlocked = false;
  let lastActivity = 0;
  let timer;

  function available() {
    return model.availableGuides(guides, APP_VERSION);
  }

  function pending() {
    const ids = state.uiPreferences.pendingFeatureGuides;
    return ids?.length ? available().filter(guide => ids.includes(guide.id))
      .sort((a, b) => b.priority - a.priority) : [];
  }

  function record(guide, reason) {
    if (!guide || Object.hasOwn(state.uiPreferences.seenFeatureGuides || {}, guide.id)) return;
    const version = model.normalizeVersion(APP_VERSION);
    if (!version) return;
    LoopUiPreferences.update({
      seenFeatureGuides: { ...state.uiPreferences.seenFeatureGuides,
        [guide.id]: { version, time: new Date().toISOString(), reason } },
    });
    sync();
  }

  function widgetOverlapsGuide() {
    const bounds = todayWidgetWindowState.visible && todayWidgetWindowState.bounds;
    if (!bounds) return false;
    const right = window.screenX + innerWidth - 18;
    const bottom = window.screenY + innerHeight - 42;
    const width = Math.min(358, innerWidth - 36);
    // Reserve the corner for either step, even before the card is mounted.
    const height = Math.max(320, card?.element.offsetHeight || 0);
    return bounds.x < right && bounds.x + bounds.width > right - width
      && bounds.y < bottom && bounds.y + bounds.height > bottom - height;
  }

  function fallbackBlocked() {
    const route = shellRoute();
    return (route !== "today" && route !== "tasks")
      || document.hidden || composingTarget?.isConnected || isEditableTarget(document.activeElement)
      || state.taskFocus || document.body.classList.contains("wb-focus")
      || state.contextMenu || state.taskMenuOpen || state.knowledgeDraftPrompt
      || state.feedbackOpen || state.focusNodeTitleId || shellOverlayIsOpen()
      || pendingTaskCompletions.size || dataTransferInProgress || taskShareCommitBusy || dataProtectionMessage
      || widgetOverlapsGuide() || document.querySelector(inlinePopovers);
  }

  function sync() {
    if (!host) return;
    clearTimeout(timer);
    const guides = pending();
    if (card && !guides.includes(card.guide)) removeCard();
    if (!card && status.textContent) status.textContent = "";
    if (!guides.length || (offeredId && !card)) return;
    const guide = !fallbackBlocked() && guides.find(guide => (!card || guide.id === offeredId) && guide.fallback?.());
    const blocked = !guide;
    if (card && blocked) {
      card.element.hidden = true;
      clearTimeout(card.advance);
      if (status.textContent) status.textContent = "";
    }
    if (wasBlocked && !blocked) lastActivity = performance.now();
    wasBlocked = blocked;
    if (blocked || (card && !card.element.hidden)) return;
    const remaining = idleMs - (performance.now() - lastActivity);
    if (remaining > 0) {
      timer = window.setTimeout(sync, Math.ceil(remaining));
      return;
    }
    if (card) {
      card.element.hidden = false;
      showStep(card, card.index, true);
      return;
    }
    showCard(guide);
  }

  function playerContents(guide, announce) {
    return `<div class="feature-guide-steps" role="group" aria-label="演示步骤">${guide.steps.map((step, index) =>
      `<button type="button" class="button" data-feature-guide-step="${index}" aria-pressed="false">${index + 1}. ${esc(step.title)}</button>`,
    ).join("")}</div>
    <div data-feature-guide-example ${announce ? 'aria-live="polite"' : ""}></div>
    <footer>
      <button type="button" class="button feature-guide-replay" data-feature-guide-replay>重播本步</button>
      <button type="button" class="button primary" data-feature-guide-acknowledge>知道了</button>
    </footer>`;
  }

  function showCard(guide) {
    offeredId = guide.id;
    const element = document.createElement("aside");
    element.className = "feature-guide-card";
    element.dataset.featureGuideCard = guide.id;
    element.setAttribute("aria-label", `新功能 · ${guide.title}`);
    element.innerHTML = `<header>
      <h2>${esc(guide.title)}</h2>
      <button type="button" class="icon-button" data-feature-guide-dismiss aria-label="关闭新功能提示">${shellIcon("close")}</button>
    </header>${playerContents(guide, false)}`;
    card = { guide, element };
    host.append(element);
    showStep(card, 0, true);
    status.textContent = `新功能，${guide.title}。演示在右下角，也可在帮助与反馈中查看。`;
  }

  function removeCard() {
    if (!card) return;
    clearTimeout(card.advance);
    card.element.remove();
    card = null;
  }

  function contextEntry(context) {
    const guide = pending().find(item => item.context === context && (!offeredId || offeredId === item.id));
    if (!guide) return "";
    offeredId = guide.id;
    // The completion check takes precedence over an existing quiet-time offer.
    removeCard();
    sync();
    return `<button type="button" class="button feature-guide-context" data-feature-guide-open="${guide.id}" aria-haspopup="dialog">看演示</button>`;
  }

  function helpEntries() {
    return available().filter(guide => guide.replayInHelp).map(guide => shellSettingsAction(
      guide.title, guide.summary, "看演示",
      `data-feature-guide-open="${guide.id}" data-feature-guide-help aria-haspopup="dialog"`,
    )).join("");
  }

  function illustration(step, animation) {
    return `<div class="feature-scene${animation ? " feature-scene-animated" : ""}" aria-hidden="true" data-gesture="${step.gesture}">
      <div class="feature-scene-task">
        <span class="feature-scene-ring">
          ${animation && step.gesture === "hold" ? '<svg class="feature-scene-progress" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10.5" pathLength="1"/></svg>' : ""}
          <span class="feature-scene-check">${shellIcon("check")}</span>
          ${animation ? '<svg class="feature-scene-pointer" viewBox="0 0 20 20"><path d="M4 2l12 8.5-5.6.9 2.6 5.6-2.2 1-2.6-5.6L4 15.8Z"/></svg>' : ""}
        </span>
        <span><strong>${esc(step.task)}</strong>
          <span class="feature-scene-state"><span class="feature-scene-before">${esc(step.before)}</span>
            <span class="feature-scene-after">${esc(step.after)}</span></span>
        </span>
        <span class="feature-scene-gesture">${step.gesture === "hold" ? "450 ms" : "<kbd>Shift</kbd> + 点击"}</span>
      </div>
      ${step.retained ? `<div class="feature-scene-node"><span></span>${esc(step.retained)}</div>` : ""}
    </div>`;
  }

  function showStep(player, index, autoAdvance = false) {
    clearTimeout(player.advance);
    const { guide, element } = player;
    const step = guide.steps[index];
    element.querySelectorAll("[data-feature-guide-step]").forEach(button => {
      button.setAttribute("aria-pressed", String(Number(button.dataset.featureGuideStep) === index));
    });
    element.querySelector("[data-feature-guide-example]").innerHTML =
      illustration(step, true) + illustration(step, false)
      + `<p class="feature-guide-instruction">${esc(step.instruction)}</p>`;
    player.index = index;
    if (autoAdvance && index === 0 && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      player.advance = setTimeout(() => {
        if (!matchMedia("(prefers-reduced-motion: reduce)").matches) showStep(player, 1);
      }, 2200);
    }
  }

  function activeTaskControl() {
    return document.querySelector(".task-select[aria-pressed='true']") || document.querySelector(".task-select");
  }

  function open(guide, trigger) {
    const overlay = shellOverlay();
    const fallbackOrigin = activeTaskControl();
    const returnFocus = trigger.closest("[data-return-focus]")?.dataset.returnFocus
      || (trigger.hasAttribute("data-feature-guide-help") && `[data-feature-guide-help][data-feature-guide-open="${guide.id}"]`)
      || (fallbackOrigin && `.task-select[data-task-id="${CSS.escape(fallbackOrigin.dataset.taskId)}"]`)
      || "";
    shellCloseOverlay({ restoreFocus: false });
    if (shellOverlayIsOpen()) return;
    removeCard();
    overlay.innerHTML = `<div class="dialog-backdrop" data-light-dismiss>
      <section class="dialog feature-guide-dialog" role="dialog" aria-modal="true" aria-labelledby="feature-guide-title">
        <header class="dialog-head"><h2 id="feature-guide-title" tabindex="-1">${esc(guide.title)}</h2>
          <button type="button" class="icon-button" data-action="close-dialog" aria-label="关闭演示">${shellIcon("close")}</button>
        </header>
        ${playerContents(guide, true)}
      </section>
    </div>`;
    if (returnFocus) overlay.firstElementChild.dataset.returnFocus = returnFocus;
    const element = overlay.querySelector(".feature-guide-dialog");
    demo = { guide, element };
    showStep(demo, 0, true);
    element.querySelector("h2").focus({ preventScroll: true });
  }

  function overlayClosing(reason = "dismissed") {
    if (!demo) return;
    const { guide } = demo;
    clearTimeout(demo.advance);
    demo = null;
    record(guide, reason);
  }

  function dismissCard(reason) {
    const restoreFocus = card.element.contains(document.activeElement);
    record(card.guide, reason);
    if (restoreFocus) activeTaskControl()?.focus({ preventScroll: true });
  }

  function handleClick(event) {
    const trigger = event.target.closest?.("button");
    if (!trigger) return;
    if (trigger.dataset.featureGuideOpen) {
      const guide = available().find(item => item.id === trigger.dataset.featureGuideOpen);
      if (guide) open(guide, trigger);
      return;
    }
    const player = demo?.element.contains(trigger) ? demo : card?.element.contains(trigger) ? card : null;
    if (!player) return;
    if (trigger.hasAttribute("data-feature-guide-step")) {
      showStep(player, Number(trigger.dataset.featureGuideStep));
    } else if (trigger.hasAttribute("data-feature-guide-replay")) {
      showStep(player, player.index);
    } else if (trigger.hasAttribute("data-feature-guide-acknowledge")) {
      if (player === card) dismissCard("acknowledged");
      else {
        overlayClosing("acknowledged");
        shellCloseOverlay();
      }
    } else if (trigger.hasAttribute("data-feature-guide-dismiss")) {
      dismissCard("dismissed");
    }
  }

  function mount() {
    host = document.querySelector("#featureGuideHost");
    status = host.querySelector("[role='status']");
    const observer = new MutationObserver(() => {
      if (demo && !demo.element.isConnected) overlayClosing();
      sync();
    });
    observer.observe(shellOverlay(), { childList: true });
    observer.observe(document.querySelector("#updatePromptHost"), { childList: true });
    observer.observe(document.body, { attributes: true, attributeFilter: ["class"] });
    const activity = event => {
      lastActivity = performance.now();
      if (event?.type === "pointerdown" || event?.type === "keydown") {
        // Inline popovers may close in the event handler without a render.
        window.setTimeout(sync, 0);
      } else if (!card || card.element.hidden) {
        sync();
      }
    };
    for (const type of ["pointerdown", "pointermove", "keydown", "input", "wheel", "scroll"]) {
      document.addEventListener(type, activity, { capture: true, passive: true });
    }
    for (const type of ["focusin", "focusout", "visibilitychange", "toggle"]) {
      document.addEventListener(type, () => queueMicrotask(sync), true);
    }
    document.addEventListener("compositionstart", event => { composingTarget = event.target; sync(); }, true);
    document.addEventListener("compositionend", () => { composingTarget = null; activity(); sync(); }, true);
    window.addEventListener("resize", sync);
    document.addEventListener("click", handleClick);
    host.addEventListener("keydown", event => {
      if (event.key === "Escape" && !event.isComposing && card) {
        event.preventDefault();
        event.stopPropagation();
        dismissCard("dismissed");
      }
    });
    activity();
  }

  return {
    startSession: (preferences, hasWorkspace) => model.startSession(preferences, { version: APP_VERSION, hasWorkspace, guides }),
    mount, sync, contextEntry, helpEntries, overlayClosing,
    used(event) {
      available().filter(guide => guide.successEvent === event).forEach(guide => record(guide, "used"));
    },
  };
})();
