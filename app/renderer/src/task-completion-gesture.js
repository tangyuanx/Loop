// Shared by the main renderer and the Today widget. Buttons keep their native
// click and keyboard behavior until a mouse hold actually completes.
function bindTaskCompletionHold(onComplete) {
  const selector = "button[data-complete-source]";
  let press = null;
  let trailingClick = null;

  function cancel() {
    if (!press) return;
    clearTimeout(press.showTimer);
    clearTimeout(press.completeTimer);
    press.progress?.remove();
    press = null;
  }

  function buttonFor(event) {
    return event.target.closest?.(selector);
  }

  function taskKey(button) {
    return button.dataset.taskId || button.dataset.completeTask;
  }

  window.addEventListener("pointerdown", (event) => {
    cancel();
    trailingClick = null;
    const button = buttonFor(event);
    if (event.pointerType !== "mouse" || event.button !== 0 || event.shiftKey ||
        !button?.dataset.completeKind || button.disabled) return;

    const holding = { button, x: event.clientX, y: event.clientY, pointerId: event.pointerId };
    press = holding;
    holding.showTimer = setTimeout(() => {
      if (!button.isConnected) { cancel(); return; }
      button.insertAdjacentHTML("beforeend", '<svg class="task-completion-progress" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="8.5" pathLength="1"/></svg>');
      holding.progress = button.lastElementChild;
    }, 120);
    holding.completeTimer = setTimeout(() => {
      cancel();
      if (!button.isConnected || button.disabled || !button.dataset.completeKind) return;
      trailingClick = { source: button.dataset.completeSource, taskId: taskKey(button), pointerId: holding.pointerId };
      onComplete(button);
    }, 450);
  }, true);

  window.addEventListener("pointermove", (event) => {
    if (press?.pointerId === event.pointerId &&
        (!(event.buttons & 1) || Math.hypot(event.clientX - press.x, event.clientY - press.y) > 6)) cancel();
  }, true);
  for (const type of ["pointerup", "pointercancel", "lostpointercapture", "contextmenu", "dragstart", "pagehide"]) {
    window.addEventListener(type, cancel, true);
  }
  window.addEventListener("blur", cancel);
  document.addEventListener("visibilitychange", cancel);
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape" || event.key === "Shift") cancel();
  }, true);
  window.addEventListener("click", (event) => {
    if (!trailingClick || event.detail === 0) return;
    const button = buttonFor(event);
    const matches = button?.dataset.completeSource === trailingClick.source && taskKey(button) === trailingClick.taskId
      && (event.pointerId === undefined || event.pointerId === trailingClick.pointerId);
    trailingClick = null;
    if (!matches) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
}

function taskCompletionMessage({ missingConclusion, pendingCount }) {
  if (pendingCount) return `已强制完成（${missingConclusion ? "未填结论 · " : ""}含 ${pendingCount} 个未完成节点）`;
  return missingConclusion ? "已完成（未填结论）" : "已完成";
}
