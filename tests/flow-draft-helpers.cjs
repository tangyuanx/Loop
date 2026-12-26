// Observe this in the renderer so a synchronous redraw cannot consume the
// Playwright action deadline before the DOM change is observable.
async function observeFlowDraftClosure(page) {
  return page.evaluateHandle(() => {
    const selector = '[data-shell-node-draft]';
    if (!document.querySelector(selector)) throw new Error('Expected an open node draft');
    const closed = new Promise(resolve => {
      const finish = () => {
        if (document.querySelector(selector)) return;
        clearTimeout(timer);
        observer.disconnect();
        resolve(true);
      };
      const observer = new MutationObserver(finish);
      observer.observe(document.querySelector('#root'), { childList: true, subtree: true });
      const timer = setTimeout(() => {
        observer.disconnect();
        resolve(!document.querySelector(selector));
      }, 10000);
    });
    return { closed };
  });
}

module.exports = { observeFlowDraftClosure };
