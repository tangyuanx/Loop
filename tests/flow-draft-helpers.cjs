// Observe this in the renderer so a synchronous redraw cannot consume the
// Playwright action deadline before the DOM change is observable.
async function observeFlowElement(page, selector, { absent = false, text, host = '#root' } = {}) {
  return page.evaluateHandle(({ selector, absent, text, host }) => {
    const container = document.querySelector(host);
    const matches = () => {
      const element = container.querySelector(selector);
      return absent ? !element : Boolean(element && (text === undefined || element.textContent === text));
    };
    if (matches()) throw new Error(`Expected a pending change for ${selector}`);
    const matched = new Promise(resolve => {
      const observer = new MutationObserver(() => {
        if (!matches()) return;
        clearTimeout(timer);
        observer.disconnect();
        resolve(true);
      });
      observer.observe(container, { childList: true, subtree: true, attributeFilter: ['class'] });
      const timer = setTimeout(() => {
        observer.disconnect();
        resolve(matches());
      }, 10000);
    });
    return { matched };
  }, { selector, absent, text, host });
}

module.exports = { observeFlowElement };
