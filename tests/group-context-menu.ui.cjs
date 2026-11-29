const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { launchRepository, task } = require('./electron-ui-helpers.cjs');

(async () => {
  const run = await launchRepository({ taskGroups: [{ id: 'work', title: '默认', order: 1 }, { id: 'other', title: '另一组', order: 2 }],
    tasks: [task('seed', { groupId: 'work' })] }, 'group-menu');
  const { page, profile } = run;
  try {
    const menu = page.getByRole('dialog', { name: '分组设置' });
    const work = page.getByRole('button', { name: '分组：默认', exact: true });
    const trigger = page.getByRole('button', { name: '默认 分组操作', exact: true });
    const count = work.locator('.count');
    const ungrouped = page.getByRole('button', { name: '未分组', exact: true });
    const addGroup = page.getByRole('button', { name: '新建分组', exact: true });
    const groupTitle = page.locator('#group-title');
    const dotStyle = row => row.locator('.grp-dot').evaluate(dot => {
      const { backgroundColor, borderTopColor } = getComputedStyle(dot);
      return { backgroundColor, borderTopColor };
    });

    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { state.theme = theme; render(); }, theme);
      await ungrouped.click();
      await page.mouse.move(900, 700);
      assert.equal((await dotStyle(work)).backgroundColor, 'rgba(0, 0, 0, 0)');
      const selectedUngrouped = await dotStyle(ungrouped);
      assert.equal(selectedUngrouped.backgroundColor, selectedUngrouped.borderTopColor);
      assert.notEqual(selectedUngrouped.backgroundColor, 'rgba(0, 0, 0, 0)');

      await work.click();
      await page.mouse.move(900, 700);
      const selectedWork = await dotStyle(work);
      assert.equal(selectedWork.backgroundColor, selectedWork.borderTopColor);
      assert.notEqual(selectedWork.backgroundColor, 'rgba(0, 0, 0, 0)');
      assert.equal((await dotStyle(ungrouped)).backgroundColor, 'rgba(0, 0, 0, 0)');
      const countBounds = await count.boundingBox();
      assert.equal(await count.innerText(), '1');
      assert.equal(await count.isVisible(), true);
      assert.equal(await trigger.evaluate(button => getComputedStyle(button).opacity), '0');

      const slot = work.locator('.grp-slot');
      const slotBounds = await slot.boundingBox();
      await work.hover();
      assert.deepEqual(await slot.boundingBox(), slotBounds);
      await page.waitForFunction(() => {
        const slot = document.querySelector('.group-nav-row[data-group-row="work"] .grp-slot');
        return getComputedStyle(slot.querySelector('.grp-grip')).opacity === '1'
          && getComputedStyle(slot.querySelector('.grp-dot')).opacity === '0';
      });
      assert.equal(await count.isVisible(), false);
      const triggerBounds = await trigger.boundingBox();
      assert.equal(triggerBounds.x, countBounds.x);
      assert.equal(triggerBounds.width, countBounds.width);
      assert.ok(await trigger.locator('svg').evaluate(icon => icon.getBBox().width > 0));

      await ungrouped.hover();
      assert.equal(await count.isVisible(), true);
      assert.equal(await ungrouped.locator('.count').isVisible(), true);
    }

    await page.mouse.move(900, 700);
    assert.equal(await count.isVisible(), true);
    await work.hover();
    await trigger.click();
    await menu.waitFor();
    assert.equal(await work.getAttribute('aria-current'), 'page');
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'hidden' });
    await page.mouse.move(900, 700);
    await work.focus();
    await page.keyboard.press('Tab');
    assert.equal(await trigger.evaluate(button => button === document.activeElement), true);
    assert.equal(await count.isVisible(), false);
    await page.keyboard.press('Enter');
    await menu.waitFor();
    await page.keyboard.press('Escape');

    await addGroup.click();
    await groupTitle.waitFor();
    await page.mouse.click(900, 700);
    await groupTitle.waitFor({ state: 'detached' });
    assert.equal(await work.getAttribute('aria-current'), 'page');
    assert.equal(await page.evaluate(() => state.taskGroups.length), 2);
    await addGroup.click();
    await groupTitle.fill('   ');
    await ungrouped.click();
    await groupTitle.waitFor({ state: 'detached' });
    assert.equal(await ungrouped.getAttribute('aria-current'), 'page');
    assert.equal(await page.evaluate(() => state.taskGroups.length), 2);

    await addGroup.click();
    await groupTitle.fill('取消时不创建');
    await page.mouse.click(900, 700);
    assert.equal(await groupTitle.inputValue(), '取消时不创建');
    await groupTitle.focus();
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => state.taskGroups.length), 2);
    await addGroup.click();
    await page.locator('#group-title').fill('另一组'); await page.keyboard.press('Enter');
    assert.match(await page.locator('#manage24-group-error').textContent(), /名称已存在/);
    await page.locator('#group-title').fill('右键验收分组'); await page.keyboard.press('Enter');
    await page.locator('#group-title').waitFor({ state: 'detached' });
    const id = await page.evaluate(() => state.taskGroups.find(g => g.title === '右键验收分组').id);
    const row = () => page.locator(`.navigation [data-action="select-nav-group"][data-group-id="${id}"]`);
    await row().click({ button: 'right' });
    await menu.waitFor(); await menu.getByRole('button', { name: '上移', exact: true }).click();
    await page.waitForFunction(id => sort(state.taskGroups)[1].id === id, id);
    await page.keyboard.press('Escape');
    await row().focus(); await page.keyboard.press('Shift+F10');
    const name = menu.getByRole('textbox', { name: '分组名称' });
    await name.fill('另一组');
    await name.press('Enter');
    assert.match(await menu.locator('#manage24-settings-error').textContent(), /名称已存在/);
    await name.fill('重新命名的分组');
    await name.press('Enter');
    await page.waitForFunction(id => document.querySelector('.navigation [data-action="select-nav-group"][data-group-id="' + id + '"]')?.title === '重新命名的分组', id);
    await menu.getByRole('button', { name: '在此分组新建任务' }).click();
    assert.equal(await page.locator('#create-form [data-entry16="group"]').innerText(), '重新命名的分组');
    await page.keyboard.press('Escape');

    const from = await row().boundingBox();
    const to = await work.boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.waitForFunction(() => document.body.classList.contains('grp-dragging'));
    await page.mouse.move(to.x + to.width / 2, to.y + 3, { steps: 4 });
    await page.mouse.up();
    await page.waitForFunction(id => sort(state.taskGroups)[0].id === id, id);
    await page.locator('[data-manage24="undo-group-order"]').click();
    await page.waitForFunction(id => sort(state.taskGroups)[1].id === id, id);
    await row().click({ button: 'right' }); await menu.waitFor();
    await page.mouse.click(900, 700); assert.equal(await menu.count(), 0);
    await row().click({ button: 'right' }); await menu.waitFor(); await page.keyboard.press('Escape');
    await page.evaluate(() => new Promise(r => requestAnimationFrame(r)));
    await page.waitForFunction(id => document.activeElement?.matches(`.navigation [data-group-id="${id}"]`), id)
      .catch(async error => { throw new Error(`${error.message}; actual focus: ${await page.evaluate(() => document.activeElement.outerHTML.slice(0, 800))}`); });
    await row().click({ button: 'right' });
    await menu.getByRole('button', { name: '删除分组…' }).click();
    await row().waitFor({ state: 'detached' });
    assert.equal(await page.getByRole('dialog', { name: '删除分组' }).count(), 0);
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await row().waitFor();

    for (const policy of ['keep', 'delete']) {
      await work.click({ button: 'right' });
      await menu.getByRole('button', { name: '删除分组…' }).click();
      const remove = page.getByRole('dialog', { name: '删除分组' });
      await remove.locator(`[name="groupPolicy"][value="${policy}"]`).check();
      await remove.locator('button[type="submit"]').click();
      await work.waitFor({ state: 'detached' });
      assert.deepEqual(await page.evaluate(() => state.tasks.filter(t => t.id === 'seed').map(t => t.groupId)), policy === 'keep' ? [''] : []);
      await page.getByRole('button', { name: '撤销', exact: true }).click();
      await work.waitFor();
      assert.deepEqual(await page.evaluate(() => state.tasks.filter(t => t.id === 'seed').map(t => t.groupId)), ['work']);
    }

    await page.evaluate(async () => { save(); await flushSave(); });
    const stored = JSON.parse(await fs.readFile(path.join(profile, 'task-data.json'), 'utf8'));
    assert.ok(stored.taskGroups.some(g => g.title === '重新命名的分组'));
    assert.deepEqual(run.errors, []);
    console.log('PASS: real shell group count/menu slot in both themes, mouse and keyboard menus, group management and isolated persistence.');
  } finally { await run.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
