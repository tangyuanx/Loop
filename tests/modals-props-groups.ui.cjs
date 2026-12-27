const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { MAGIC } = require('../app/main/backup-encryption.cjs');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');

async function assertNeutral(page, selector) {
  const field = page.locator(selector);
  const styles = () => field.evaluate(input => {
    const green = color => {
      const match = color.match(/rgba?\((\d+)[, ]+(\d+)[, ]+(\d+)(?:[, /]+([\d.]+))?/);
      return match && Number(match[4] ?? 1) > .05 && +match[2] > +match[1] * 1.12 && +match[2] > +match[3] * 1.08;
    };
    return [input, input.parentElement, input.parentElement.parentElement].map(element => {
      const style = getComputedStyle(element);
      return {
        element: element.className || element.id || element.tagName,
        outline: style.outlineStyle,
        width: style.borderWidth,
        background: style.backgroundColor,
        focus: style.boxShadow,
        green: ['Top', 'Right', 'Bottom', 'Left'].some(side => parseFloat(style['border' + side + 'Width']) && green(style['border' + side + 'Color']))
          || (parseFloat(style.outlineWidth) && green(style.outlineColor))
          || [...style.boxShadow.matchAll(/rgba?\([^)]+\)/g)].some(match => green(match[0])),
      };
    });
  });
  const resting = await styles();
  if (selector === '#create-title') {
    await page.locator('#create-description').focus();
    await page.keyboard.press('Shift+Tab');
  } else {
    await field.focus();
  }
  await field.evaluate(input => Promise.allSettled(input.getAnimations().map(animation => animation.finished)));
  const focused = await styles();
  assert.deepEqual([...resting, ...focused].filter(layer => layer.green), [], selector);
  assert.ok(await field.evaluate(input => input === document.activeElement), selector);
  const result = focused[0];
  const inset = focused.some(layer => /inset/.test(layer.focus));
  if (selector === '#create-title') {
    assert.equal(result.width, '0px');
    assert.equal(result.outline, 'none');
    assert.equal(inset, false);
    assert.notEqual(result.background, 'rgba(0, 0, 0, 0)');
  } else if (selector === '#create-description') {
    assert.equal(result.width, '0px');
    assert.equal(result.outline, 'none');
    assert.match(result.focus, /0px 0px 0px 1px inset/);
    assert.notEqual(result.focus, resting[0].focus);
    assert.equal(result.background, resting[0].background);
  } else {
    assert.ok(inset, selector);
  }
}

async function main() {
  const run = await launchRepository({
    activeTaskId: 'task',
    taskGroups: [{ id: 'work', title: '工作组', order: 1 }],
    tasks: [task('task', {
      title: '验证核心弹窗', description: '保留的简报正文', notes: '# 关联笔记\n\n| 项目 | 状态 |\n| --- | --- |\n| 备份 | 待测试 |',
      groupId: 'work', nodes: [{ id: 'node', title: '测试步骤', status: 'todo', children: [] }],
    })],
  }, 'modals-v2');
  const { app, page, profile, errors } = run;
  const evidence = process.env.LOOP_MODALS_QA_DIR;
  const screenshot = async name => {
    if (evidence) await page.screenshot({ path: path.join(evidence, name + '.png'), animations: 'disabled' });
  };
  const close = () => page.keyboard.press('Escape');
  const settings = async section => {
    if (!await page.locator('.set[data-current-settings]').count()) await page.locator('[data-action="toggle-settings"]').click();
    await page.locator(`[data-action="set-settings-page"][data-page="${section}"]`).click();
  };
  try {
    if (evidence) await fs.mkdir(evidence, { recursive: true });
    await resizeRepositoryWindow(app, page, 1180, 800);
    const output = path.join(profile, 'encrypted.loopbackup');
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
      dialog.showMessageBox = (window, options) => options.title === '工作区备份范围'
        ? Promise.resolve({ response: 1 }) : Promise.reject(new Error('Unexpected native dialog: ' + options.title));
    }, output);

    for (const theme of ['light', 'dark']) {
      await page.evaluate(value => { state.theme = value; render(); }, theme);
      await page.locator('[data-action="add-task"]').click();
      const create = page.locator('#create-form');
      await assertNeutral(page, '#create-title');
      await assertNeutral(page, '#create-description');
      await create.locator('[data-entry16="date"]').click();
      await assertNeutral(page, '#create-deadline');
      await screenshot(theme + '-create');
      await close();

      await page.locator('[data-action="open-dock-schedule"]').click();
      await page.locator('.prop-pop [data-p="date"]').first().click();
      await page.locator('.prop-pop [data-p="reminder"][data-value="15"]').click();
      await page.locator('.prop-pop [data-p="custom"]').click();
      for (const field of ['date', 'time', 'interval', 'unit']) await assertNeutral(page, `.prop-pop [data-pi="${field}"]`);
      await screenshot(theme + '-schedule');
      await page.locator('.prop-pop [data-p="close"]').click();

      await page.locator('.group-nav-menu[data-group-id="work"]').focus();
      await page.keyboard.press('Enter');
      await page.getByRole('menuitem', { name: '重命名', exact: true }).click();
      await assertNeutral(page, '#group-title');
      await screenshot(theme + '-group');
      await close();

      await page.evaluate(() => {
        Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: async content => { window.__copiedShareText = content; } });
      });
      await page.locator('.task-menu-action[data-task-id="task"]').click();
      await page.getByRole('menuitem', { name: '分享／导出任务…', exact: true }).click();
      await page.locator('#task-share-rendered h1').first().waitFor();
      assert.equal(await page.locator('.sh-body').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length), 2);
      await page.locator('#task-share-copy').click();
      assert.match(await page.evaluate(() => window.__copiedShareText), /验证核心弹窗.*保留的简报正文/s);
      await screenshot(theme + '-share');
      await close();

      await settings('data');
      await page.locator('[data-action="open-encrypted-backup"]').click();
      const form = page.locator('#encrypted-backup-fields');
      const exportBackup = page.locator('[form="encrypted-backup-fields"]');
      assert.match(await form.locator('.bak-scope').innerText(), /加密备份包含任务/);
      await assertNeutral(page, '#backup-export-password');
      await assertNeutral(page, '#backup-export-confirmation');
      assert.equal(await exportBackup.isDisabled(), true);
      await form.locator('[name=password]').fill('12345');
      assert.match(await form.locator('[data-backup-validation]').textContent(), /不少于 6 位/);
      await form.locator('[name=password]').fill('示例密码123');
      await form.locator('[name=confirmation]').fill('不同密码123');
      assert.equal(await exportBackup.isDisabled(), true);
      assert.match(await form.locator('[data-backup-validation]').textContent(), /不一致/);
      await form.locator('[data-password-visibility]').click();
      assert.equal(await form.locator('[name=password]').getAttribute('type'), 'text');
      await form.locator('[data-password-visibility]').click();
      await form.locator('[name=confirmation]').fill('示例密码123');
      await screenshot(theme + '-backup');
      if (theme === 'dark') {
        await exportBackup.click();
        await form.locator('[data-backup-status]').getByText(/已保存/).waitFor();
        assert.deepEqual((await fs.readFile(output)).subarray(0, MAGIC.length), MAGIC);
      }
      await close();

      await settings('tasks');
      await page.locator('[data-action="manage-node-states"]').click();
      const states = page.getByRole('dialog', { name: '节点状态管理' });
      await assertNeutral(page, '.node-state-add input');
      assert.equal(await states.locator('[data-state-color]').count(), 8);
      const label = theme === 'light' ? '等待评审' : '等待反馈';
      const name = states.getByRole('textbox', { name: '状态名称' });
      await name.fill(label);
      await states.getByRole('button', { name: '蓝色' }).click();
      await name.dispatchEvent('compositionstart');
      await name.press('Enter');
      assert.equal(await states.getByText(label, { exact: true }).count(), 0);
      await name.dispatchEvent('compositionend');
      await name.press('Enter');
      await states.getByText(label, { exact: true }).waitFor();
      await name.fill(label + '二');
      await name.press('Enter');
      await states.getByText(label + '二', { exact: true }).waitFor();
      assert.equal(await states.getByText(label, { exact: true }).count(), 1);
      await screenshot(theme + '-states');
      await close();
      await page.locator('.topbar-back-btn').click();
      await page.locator('.node-status[data-node-id="node"]').click({ modifiers: ['Shift'] });
      await page.getByRole('menuitemradio').getByText(label, { exact: true }).waitFor();
      await close();
      await settings('tasks');
      await page.locator('[data-action="manage-node-states"]').click();
      await states.locator('.node-state-row').filter({ hasText: label + '二' }).getByRole('button', { name: '删除' }).click();
      await states.locator('[data-confirm-state-delete]').click();
      await states.getByText(label + '二', { exact: true }).waitFor({ state: 'detached' });
      await close();
      await page.locator('.topbar-back-btn').click();
    }
    assert.deepEqual(errors, []);
    console.log('PASS light and dark neutral fields, share preview/copy wiring, encrypted backup, node state add/edit menu synchronization and removal.');
  } finally {
    await run.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
