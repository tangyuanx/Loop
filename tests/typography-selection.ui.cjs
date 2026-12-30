const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { launchRepository, task } = require('./electron-ui-helpers.cjs');

const output = process.env.LOOP_REVIEW_OUTPUT;
const selectionLabels = ['.navigation .nav-button.active > span:not(.count)', '.task-item.selected .task-item-title',
  '.flow-row.selected .node-title'];
const node = { id: 'node', title: '处理节点', status: 'todo', children: [] };
const parent = { id: 'parent', title: '父节点', status: 'todo', children: [{ ...node, id: 'child' }] };
const data = {
  activeTaskId: 'first', zhFont: 'heiti', enFont: 'times', fontScale: 'current',
  tasks: [task('first', { title: '已选任务', order: 0 }), task('second', { title: '版本管理', nodes: [node, parent] })],
};

async function renderAt(page, theme, chinese = 'heiti', english = 'inter') {
  await page.evaluate(({ theme, chinese, english }) => {
    Object.assign(state, { theme, zhFont: chinese, enFont: english });
    render();
  }, { theme, chinese, english });
  await page.evaluate(() => document.fonts.ready);
}

async function screenshot(cdp, name) {
  if (!output) return;
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  await fs.writeFile(path.join(output, `${name}.png`), Buffer.from(data, 'base64'));
}

async function verifySelection(page, dpr, theme) {
  await renderAt(page, theme);
  const first = page.locator('[data-task-row="first"]');
  const secondRow = '[data-task-row="second"]';
  async function titleX(row) {
    // Resolve and measure in the same renderer turn. A task switch can replace
    // even a recently resolved locator while the app restores list focus.
    const position = await page.waitForFunction(row => {
      const rect = document.querySelector(`${row} .task-item-title`)?.getBoundingClientRect();
      return rect?.width > 0 && { x: rect.x };
    }, row);
    return (await position.jsonValue()).x;
  }
  await first.locator('.task-select').click();
  await first.and(page.locator('.selected')).waitFor();
  const x = await titleX(secondRow);
  await page.locator(`${secondRow} .task-select`).click();
  assert.equal(await titleX(`${secondRow}.selected`), x, 'selecting a task keeps its title in place');
  await page.locator('.node-title[data-node-id="node"]').click();
  await page.waitForSelector('.flow-row.selected');
  await page.mouse.move(1, 1);

  for (const selector of selectionLabels) await page.locator(selector).waitFor();
  const styles = await page.evaluate(async (selectionLabels) => {
    const flowRow = document.querySelector('.flow-row.selected');
    const paintedSurfaces = Array.from(document.querySelectorAll(
      '.navigation .nav-button.active, .task-item.selected, .flow-row.selected > .flow-node-main'));
    await Promise.all(paintedSurfaces.flatMap(surface => surface.getAnimations().map(animation => animation.finished)));
    const labels = [...selectionLabels, '.nav-section-heading'];
    return {
      fills: paintedSurfaces.map(surface => getComputedStyle(surface).backgroundColor),
      flowRowFill: getComputedStyle(flowRow).backgroundColor,
      flowMarker: getComputedStyle(flowRow, '::before').content,
      dpr: devicePixelRatio,
      density: document.documentElement.dataset.density,
      labels: labels.map(selector => {
        const style = getComputedStyle(document.querySelector(selector));
        return { selector, font: style.fontFamily, weight: style.fontWeight, size: parseFloat(style.fontSize) };
      }),
    };
  }, selectionLabels);
  assert.equal(styles.dpr, dpr);
  assert.equal(styles.density, dpr >= 1.75 ? 'high' : 'standard');
  for (const fill of styles.fills) assert.notEqual(fill, 'rgba(0, 0, 0, 0)');
  assert.equal(styles.flowRowFill, 'rgba(0, 0, 0, 0)', 'the selected node paints only its content surface');
  assert.equal(styles.flowMarker, 'none', 'selection leaves the flow gutter clear');
  for (const label of styles.labels) {
    assert.match(label.font, /TaskTrack English Inter.*Loop Windows CJK/);
    assert.equal(label.weight, selectionLabels.slice(0, 2).includes(label.selector) ? '600' : '400', label.selector);
    if (label.selector === '.nav-section-heading' && styles.density === 'high') {
      assert.ok(Math.abs(label.size - 12 / 1.08) < .002);
    } else assert.ok(label.size >= 12, `${dpr}x: ${JSON.stringify(label)}`);
  }
  assert.equal(await page.locator('.ws-complete-check').count(), 0);
  assert.equal(await page.locator('.task-item.selected .task-complete').isVisible(), true);
  assert.equal(await page.locator('.flow-row.is-parent .node-title').evaluate(el => getComputedStyle(el).fontWeight), '460');
  assert.equal(await page.locator('.workspace .pane-tab.active').evaluate(el => getComputedStyle(el).fontWeight), '600');
  assert.equal(await page.locator('.ws-task-head .task-title').evaluate(element => getComputedStyle(element).fontWeight), '600');
}

async function verifySearchFocus(page) {
  await require('./workbench-helpers.cjs').openListSearch(page);
  const input = page.locator('.list-search input');
  const surface = input.locator('..');
  const background = await input.evaluate(element => getComputedStyle(element).backgroundColor);
  await input.focus();
  await surface.evaluate(async element => {
    await Promise.all(element.getAnimations().map(animation => animation.finished));
  });
  const focus = await surface.evaluate(element => {
    const style = getComputedStyle(element);
    return { shadow: style.boxShadow, color: style.getPropertyValue('--focus-line').trim() };
  });
  assert.equal(await input.evaluate(element => getComputedStyle(element).backgroundColor), background, 'search input stays transparent on focus');
  assert.match(focus.color, /^#(6e6e6e|969696|8e8f95|8c8d94|72737a)$/i);
  assert.match(focus.shadow, /inset/);
}

async function verifyWindowsFonts(page, cdp) {
  await cdp.send('DOM.enable');
  await cdp.send('CSS.enable');
  for (const selector of selectionLabels) {
    let fonts;
    for (let attempt = 1; attempt <= 3; attempt++) {
      await page.locator(selector).waitFor();
      try {
        const { root } = await cdp.send('DOM.getDocument');
        const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
        ({ fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId }));
        break;
      } catch (error) {
        // The renderer may replace a row between the two CDP calls.
        if (attempt === 3 || !error.message.includes('Could not find node with given id')) throw error;
      }
    }
    assert.ok(fonts.length > 0 && fonts.every(font => font.isCustomFont && font.familyName === 'Source Han Sans CN VF'),
      `${selector} must use the bundled variable CJK face: ${JSON.stringify(fonts)}`);
  }
}

async function verifyDesktop(dpr) {
  const windows = process.platform === 'win32';
  const args = windows ? [`--force-device-scale-factor=${dpr}`] : [];
  const fixture = await launchRepository(data, 'typography-selection', '', args);
  const { app, page } = fixture;
  try {
    if (windows) {
      await app.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith('/app/renderer/index.html'));
        window.setContentSize(1240, 820);
      });
    }
    await page.waitForFunction(() => Boolean(document.documentElement.dataset.os));
    const cdp = await page.context().newCDPSession(page);
    async function emulate(scale) {
      await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1240, height: 820, deviceScaleFactor: scale, mobile: false });
      await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    }
    if (process.platform === 'darwin') {
      await emulate(2);
      await renderAt(page, 'light', 'heiti', 'times');
      const baseline = await page.evaluate(() => ({ os: document.documentElement.dataset.os,
        density: document.documentElement.dataset.density, font: getComputedStyle(document.body).fontFamily,
        marker: getComputedStyle(document.querySelector('.navigation .nav-button.active'), '::before').display }));
      assert.equal(baseline.os, 'mac');
      assert.equal(baseline.density, 'high');
      assert.match(baseline.font, /TaskTrack English Times.*TaskTrack Chinese Heiti/);
      assert.equal(baseline.marker, 'none');
      assert.equal(await page.locator('.ws-complete-check').count(), 0);
      await screenshot(cdp, 'mac-retina');
    }
    if (!windows) await page.evaluate(() => { document.documentElement.dataset.os = 'windows'; });
    for (const scale of windows ? [dpr] : [1, 1.25, 1.5, 2]) {
      for (const theme of ['light', 'dark']) {
        if (!windows) await emulate(scale);
        await page.waitForFunction(expected => devicePixelRatio === expected &&
          document.documentElement.dataset.density === (expected >= 1.75 ? 'high' : 'standard'), scale);
        await verifySelection(page, scale, theme);
        await verifyWindowsFonts(page, cdp);
        await verifySearchFocus(page);
        await page.locator('.list-search input').blur();
        await screenshot(cdp, `${windows ? 'windows' : 'windows-styles'}-${scale}x-${theme}`);
      }
    }
    await page.evaluate(() => { state.fontScale = 'larger'; render(); });
    const metrics = await page.evaluate(() => {
      const box = selector => document.querySelector(selector).getBoundingClientRect();
      const type = selector => {
        const style = getComputedStyle(document.querySelector(selector));
        return [style.fontSize, style.lineHeight];
      };
      return {
        // The completion button starts the heading on the same axis as the brief and tabs.
        offsets: ['.ws-title-row .ws-title-complete', '.brief', '.pane-tabs'].map(q => box(q).left - box('.workspace').left),
        titleGap: box('.ws-title-row .task-title').left - box('.ws-title-row .ws-title-complete').right,
        title: type('.ws-title-row .title-edit'), list: type('.task-item-title'), flow: type('.node-title'),
      };
    });
    assert.deepEqual(metrics, { offsets: [32, 32, 32], titleGap: 9, title: ['20px', '28px'], list: ['13px', '20px'], flow: ['14px', '22px'] });
    await renderAt(page, 'light', 'noto', 'arial');
    const customFont = () => page.locator('body').evaluate(element => getComputedStyle(element).fontFamily);
    assert.match(await customFont(), /TaskTrack English Arial.*TaskTrack Chinese Noto/);
    await renderAt(page, 'light', 'heiti', 'arial');
    assert.match(await customFont(), /TaskTrack English Arial.*Loop Windows CJK/);
    await renderAt(page, 'light', 'heiti', 'times');
    assert.match(await customFont(), /TaskTrack English Inter.*Loop Windows CJK/);
    assert.deepEqual(fixture.errors, []);
  } finally {
    await fixture.close();
  }
}

(async () => {
  if (output) await fs.mkdir(output, { recursive: true });
  for (const dpr of process.platform === 'win32' ? [1, 1.25, 1.5, 2] : [undefined]) await verifyDesktop(dpr);
  console.log('Typography and selection passed at 1x, 1.25x, 1.5x and 2x in light and dark mode.');
})().catch(error => { console.error(error); process.exitCode = 1; });
