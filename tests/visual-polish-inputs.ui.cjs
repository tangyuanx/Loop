const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { launchRepository, resizeRepositoryWindow, task } = require('./electron-ui-helpers.cjs');

process.env.LOOP_UI_TEST_HIDDEN = '1';
const shotDir = process.env.LOOP_VISUAL_SHOT_DIR || '';

function assertNoGreen(text, label) {
  for (const [color, r, g, b, alpha] of String(text || '').matchAll(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)/g)) {
    if (alpha === '0') continue;
    assert.ok(!(+g > +r + 10 && +g > +b + 8), `${label}: unexpected green color ${color}`);
  }
}

function assertUnifiedFocusShadow(shadow, label) {
  assert.match(shadow, /0px 0px 0px 1px inset/, `${label}: expected 1px inset neutral border, got ${shadow}`);
  assert.match(shadow, /0px 0px 0px 3px/, `${label}: expected 3px neutral focus ring, got ${shadow}`);
  assert.doesNotMatch(shadow, /0px -1px 0px 0px inset/, `${label}: legacy bottom-line focus must not remain (${shadow})`);
  assertNoGreen(shadow, label);
}

async function waitAnimations(locator) {
  await locator.evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)));
}

async function capture(app, name, surface = 'index') {
  if (!shotDir) return;
  const png = await app.evaluate(async ({ BrowserWindow }, target) => {
    const win = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/' + target + '.html'));
    if (!win) throw new Error('Window not found for ' + target);
    const image = await win.capturePage(undefined, { stayHidden: true });
    if (image.isEmpty()) throw new Error('Empty capture for ' + target);
    return image.toPNG().toString('base64');
  }, surface);
  await fs.mkdir(shotDir, { recursive: true });
  await fs.writeFile(path.join(shotDir, `${name}.png`), Buffer.from(png, 'base64'));
}

(async () => {
  const today = new Date();
  const fmtDate = (daysAgo) => {
    const d = new Date(today);
    d.setDate(d.getDate() - daysAgo);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const isoAgo = (daysAgo) => {
    const d = new Date(today);
    d.setDate(d.getDate() - daysAgo);
    d.setHours(10, 30, 0, 0);
    return d.toISOString();
  };

  const noteContent = [
    '# 知识笔记视觉与单层轻表格验收文档标题',
    '',
    '> 引用块统一为现代无衬线字体，阅读节奏保持克制清晰。',
    '',
    '## 跨平台发布验证矩阵',
    '',
    '| 平台 | 安装包资产 | 校验状态 | 备注 |',
    '| --- | --- | --- | --- |',
    '| macOS arm64 | Loop-0.2.133-arm64.dmg | 通过 | 公证与签名一致 |',
    '| macOS x64 | Loop-0.2.133-x64.dmg | 通过 | 兼容 Intel 机型 |',
    '| Windows x64 | Loop-0.2.133-x64-setup.exe | 通过 | 历史升级链已核验 |',
    '',
    '正文段落用于验证页内查找高亮与窄视口不遮挡标题。',
  ].join('\n');

  const run = await launchRepository({
    theme: 'light',
    activeTaskId: 'main-task',
    uiPreferences: { lastSeenAppVersion: '0.2.133', autoBackupEnabled: false },
    taskGroups: [
      { id: 'grp_core', title: '核心研发与发布专项长名称分组测试', order: 1 },
      { id: 'grp_design', title: '视觉系统', order: 2 },
    ],
    tasks: [
      task('main-task', {
        title: '统一全站输入框与 7 项视觉精修落地',
        groupId: 'grp_core',
        priority: 'high',
        deadlineAt: `${fmtDate(1)}T18:00:00.000Z`,
        tags: { today: true, blocked: false, later: false },
        description: '对齐 Loop 原型 9d34fc2 的两层中性输入框规范与七项视觉美化。',
        hypothesis: '双主题弱文字对比度与窄屏布局同步收口。',
        conclusion: '',
        notes: noteContent,
        nodes: [
          { id: 'n1', title: '核对两层统一输入框令牌与双主题聚焦态', status: 'done', completedAt: isoAgo(0), conclusion: '已覆盖表单、搜索、下拉、原位编辑与浮窗。', children: [] },
          { id: 'n2', title: '处理流待确认行降噪与微胶囊样式', status: 'review', conclusion: '整行采用极轻柔雾暖底与 2px 左侧竖线。\n\n| 检查项 | 状态 |\n| --- | --- |\n| 行内编辑不压圆环 | 已核验 |', children: [
            { id: 'n2-1', title: '验证子节点编号 10.5px 等宽对齐', status: 'todo', children: [] },
          ] },
          { id: 'n3', title: '知识笔记单层 8px 圆角轻表格与查找防遮挡', status: 'todo', children: [] },
        ],
      }),
      task('done-task-1', {
        title: '完成今日浮窗草稿连续性回归验证',
        groupId: 'grp_design',
        status: 'done',
        resolvedAt: isoAgo(1),
        conclusion: '所有 FIFO 广播和重载恢复路径均已通过真实 Electron 验证。',
        nodes: [
          { id: 'd1', title: '验证草稿持久化', status: 'done', completedAt: isoAgo(1), children: [] },
          { id: 'd2', title: '验证浮窗重启恢复', status: 'done', completedAt: isoAgo(2), children: [] },
        ],
      }),
      task('done-task-2', {
        title: '完成三合一极简去噪与快捷键文案清理',
        groupId: 'grp_core',
        status: 'done',
        resolvedAt: isoAgo(3),
        conclusion: '常规界面零快捷键提示，手册速查与学习卡片保留完整。',
        nodes: [
          { id: 'd3', title: '核对常规界面无快捷键字样', status: 'done', completedAt: isoAgo(3), children: [] },
        ],
      }),
      task('open-loop-1', {
        title: '排查窄屏下长分组名与进度数截断',
        groupId: 'grp_core',
        priority: 'medium',
        tags: { today: true, blocked: true, later: false },
        nodes: [
          { id: 'o1', title: '补充 1024px 视口自动化断言', status: 'review', children: [] },
        ],
      }),
    ],
    recentlyDeleted: [
      {
        id: 'rd-1',
        kind: 'task',
        objectId: 'deleted-task-1',
        title: '已归档的历史原型对照任务',
        groupId: 'grp_design',
        sourceLabel: '视觉系统',
        deletedAt: isoAgo(0),
        record: {
          id: 'deleted-task-1',
          title: '已归档的历史原型对照任务',
          description: '验证最近删除详情将恢复到分组整合进底部操作栏。',
          nodes: [],
        },
      },
    ],
  }, 'visual-polish-inputs');

  const { app, page } = run;
  const setTheme = async (theme) => {
    await page.evaluate(t => { state.theme = t; save(); render(); }, theme);
    await page.waitForFunction(t => document.documentElement.dataset.theme === t, theme);
  };

  try {
    // 1. Default sans-serif brief check
    assert.equal(await page.evaluate(() => state.uiPreferences.briefSerif), false);
    assert.equal(await page.evaluate(() => document.documentElement.hasAttribute('data-brief-sans')), true);

    for (const theme of ['light', 'dark']) {
      await setTheme(theme);
      await resizeRepositoryWindow(app, page, 1280, 820);

      // Select main task on flow pane
      await page.locator('.navigation [data-value="active"]').click();
      await page.locator('.task-select[data-task-id="main-task"]').click();
      await page.locator('[data-action="switch-task-pane"][data-pane="flow"]').click();

      // Sidebar group dots: custom circular, ungrouped dashed
      const grpCheck = await page.evaluate(() => {
        const custom = document.querySelector('[data-group-row] .grp-dot:not(.none)');
        const none = document.querySelector('.grp-dot.none');
        return {
          customRadius: getComputedStyle(custom).borderRadius,
          noneStyle: getComputedStyle(none).borderTopStyle,
          noneRadius: getComputedStyle(none).borderRadius,
        };
      });
      assert.equal(grpCheck.customRadius, '50%');
      assert.equal(grpCheck.noneStyle, 'dashed');
      assert.equal(grpCheck.noneRadius, '50%');

      // Topbar search capsule & date contrast
      const topbarCheck = await page.evaluate(() => {
        const cmdk = getComputedStyle(document.querySelector('.tb-cmdk'));
        return { cmdkRadius: cmdk.borderRadius, cmdkShadow: cmdk.boxShadow };
      });
      assert.equal(topbarCheck.cmdkRadius, '6px');
      assert.equal(topbarCheck.cmdkShadow, 'none');

      // Property dock color restraint (high priority keeps neutral text + red icon, overdue keeps soft danger pill)
      const pdCheck = await page.evaluate(() => {
        const high = document.querySelector('.brief-h .pd.high');
        const over = document.querySelector('.brief-h .pd.over');
        return {
          highColor: getComputedStyle(high).color,
          highIcon: getComputedStyle(high.querySelector('svg')).color,
          overBg: getComputedStyle(over).backgroundColor,
        };
      });
      assert.notEqual(pdCheck.highColor, pdCheck.highIcon, 'high priority label stays neutral graphite while icon is tinted');
      assert.notEqual(pdCheck.overBg, 'rgba(0, 0, 0, 0)', 'overdue pill retains soft danger fill');

      // Review row noise reduction + gutter 10.5px + review pill 99px
      const flowCheck = await page.evaluate(() => {
        const revMain = getComputedStyle(document.querySelector('.flow-row.review > .flow-node-main'));
        const revTag = getComputedStyle(document.querySelector('.node-status-tag.is-review'));
        const gutter = getComputedStyle(document.querySelector('.node-gutter'));
        return {
          revShadow: revMain.boxShadow,
          tagRadius: revTag.borderRadius,
          gutterSize: gutter.fontSize,
        };
      });
      assert.equal(flowCheck.revShadow, 'none');
      assert.equal(flowCheck.tagRadius, '4px');
      assert.equal(flowCheck.gutterSize, '10.5px');

      // Inline editing uses a neutral parent background and no focus ring.
      await page.locator('.node-title[data-node-id="n3"]').dblclick();
      const nodeRename = page.locator('[data-shell-node-rename]');
      await nodeRename.waitFor();
      await waitAnimations(nodeRename);
      const renameGeom = await nodeRename.evaluate(el => {
        const r = el.getBoundingClientRect();
        const dot = el.closest('.flow-node-main').querySelector('.node-status-slot .st-dot').getBoundingClientRect();
        const s = getComputedStyle(el);
        return {
          gap: r.left - dot.right,
          surface: getComputedStyle(el.closest('.flow-title-column, .flow-title-edit')).backgroundColor,
          shadow: s.boxShadow,
          outline: s.outlineStyle,
          resize: s.resize,
          caret: s.caretColor,
          accent: getComputedStyle(document.documentElement).getPropertyValue('--accent-position').trim(),
        };
      });
      assert.ok(renameGeom.gap >= 3, `${theme}: inline node rename must not overlap status ring (gap=${renameGeom.gap})`);
      assert.equal(renameGeom.outline, 'none');
      assert.equal(renameGeom.resize, 'none');
      assert.equal(renameGeom.shadow, 'none');
      assert.notEqual(renameGeom.surface, 'rgba(0, 0, 0, 0)');
      assertNoGreen(renameGeom.surface, theme + ' node rename');
      await capture(app, `01-flow-and-inline-edit-${theme}`);
      await nodeRename.press('Escape');
      await nodeRename.waitFor({ state: 'detached' });

      // Node conclusion uses the same editing surface.
      await page.locator('.flow-row[data-node-id="n2"] .node-conclusion-text').dblclick();
      const conclEd = page.locator('[data-shell-node-conclusion]');
      await conclEd.waitFor();
      await waitAnimations(conclEd);
      const conclStyle = await conclEd.evaluate(el => {
        const s = getComputedStyle(el);
        const parent = getComputedStyle(el.closest('.flow-conclusion.editing'));
        return { radius: parent.borderRadius, surface: parent.backgroundColor, shadow: s.boxShadow, resize: s.resize, outline: s.outlineStyle };
      });
      assert.equal(conclStyle.radius, '4px');
      assert.equal(conclStyle.resize, 'none');
      assert.equal(conclStyle.outline, 'none');
      assert.equal(conclStyle.shadow, 'none');
      assert.notEqual(conclStyle.surface, 'rgba(0, 0, 0, 0)');
      assertNoGreen(conclStyle.surface, theme + ' node conclusion editor');
      await capture(app, `02-flow-conclusion-edit-${theme}`);
      await conclEd.press('Escape');
      await conclEd.waitFor({ state: 'detached' });

      // Task list narrow 1024px check: the task title truncates and progress is never clipped
      await resizeRepositoryWindow(app, page, 1024, 720);
      await page.locator('[data-task-row="main-task"] .task-item-title').hover();
      const listNarrow = await page.evaluate(() => {
        const sub = document.querySelector('[data-task-row="main-task"]');
        const grp = sub.querySelector('.task-item-title');
        const prog = sub.querySelector('.task-row-hover-prog');
        return {
          titleOverflow: getComputedStyle(grp).textOverflow,
          progFlexShrink: getComputedStyle(prog.closest('.task-row-inline-meta')).flexShrink,
          progFits: prog.getBoundingClientRect().right <= sub.getBoundingClientRect().right + 1,
        };
      });
      assert.equal(listNarrow.titleOverflow, 'ellipsis');
      assert.equal(listNarrow.progFlexShrink, '0');
      assert.equal(listNarrow.progFits, true, `${theme}: task progress must not clip at 1024px`);

      // Knowledge notes at 1024px: H1 sans, single-layer 8px rounded table, find NEVER overlaps H1
      await require('./workbench-helpers.cjs').openLegacyTaskNotes(page);
      await page.locator('.kn-tiptap-content table').waitFor();
      await page.locator('[data-kn-action="find"]').click();
      const knFind = page.locator('.knowledge-note-actions .kn-find');
      await knFind.waitFor();
      const knFindInput = knFind.locator('input').first();
      await knFindInput.fill('通过');
      await waitAnimations(knFind);
      await page.waitForTimeout(220);
      const knCheck = await page.evaluate(() => {
        const h1 = document.querySelector('.kn-tiptap-content h1');
        const bq = document.querySelector('.kn-tiptap-content blockquote');
        const wrap = document.querySelector('.kn-tiptap-content .tableWrapper');
        const tbl = wrap.querySelector('table');
        const find = document.querySelector('.knowledge-note-actions .kn-find');
        const findField = find.querySelector('.kn-find-field');
        const h1Rect = h1.getBoundingClientRect();
        const findRect = find.getBoundingClientRect();
        return {
          h1Font: getComputedStyle(h1).fontFamily,
          bqFont: getComputedStyle(bq).fontFamily,
          wrapBorder: getComputedStyle(wrap).borderTopWidth,
          wrapShadow: getComputedStyle(wrap).boxShadow,
          tblCollapse: getComputedStyle(tbl).borderCollapse,
          tblRadius: getComputedStyle(tbl).borderRadius,
          tblBorder: getComputedStyle(tbl).borderTopWidth,
          tblBorderLeft: getComputedStyle(tbl).borderLeftWidth,
          tblBorderRight: getComputedStyle(tbl).borderRightWidth,
          findShadow: getComputedStyle(find).boxShadow,
          fieldShadow: getComputedStyle(findField).boxShadow,
          noOverlap: h1Rect.top >= findRect.bottom - 1,
          h1Top: h1Rect.top,
          findBottom: findRect.bottom,
        };
      });
      assert.doesNotMatch(knCheck.h1Font, /Songti|SimSun|(?<!sans-)serif/i, `${theme}: H1 should be sans-serif`);
      assert.doesNotMatch(knCheck.bqFont, /Songti|SimSun|(?<!sans-)serif/i, `${theme}: blockquote should be sans-serif`);
      assert.equal(knCheck.wrapBorder, '0px', 'no double border on tableWrapper');
      assert.equal(knCheck.wrapShadow, 'none', 'no double box-shadow on tableWrapper');
      assert.equal(knCheck.tblCollapse, 'separate', `${theme}: knowledge table must use border-collapse: separate for 8px radius`);
      assert.equal(knCheck.tblRadius, '8px');
      assert.equal(knCheck.tblBorder, '1px');
      assert.equal(knCheck.tblBorderLeft, '1px');
      assert.equal(knCheck.tblBorderRight, '1px');
      assertUnifiedFocusShadow(knCheck.findShadow, `${theme} knowledge find`);
      assert.equal(knCheck.fieldShadow, 'none', 'no inner bottom underline inside kn-find');
      assert.equal(knCheck.noOverlap, true, `${theme}: find bar must not cover H1 (h1Top=${knCheck.h1Top}, findBottom=${knCheck.findBottom})`);
      await capture(app, `03-knowledge-table-find-${theme}`);
      await knFindInput.press('Escape');

      // Restore 1280x820 for modals, review, settings, trash
      await resizeRepositoryWindow(app, page, 1280, 820);

      // Create task modal: clean paper, no divider under title, blur backdrop, resize: none
      await page.locator('[data-action="add-task"]').first().click();
      const createForm = page.locator('#create-form');
      await createForm.waitFor();
      const createTitle = createForm.locator('#create-title');
      const description = createForm.locator('#create-description');
      const transparent = 'rgba(0, 0, 0, 0)';
      for (const mode of ['auto', 'hover', 'click', 'keyboard']) {
        if (mode === 'hover') {
          await createTitle.blur();
          await createTitle.hover();
        }
        if (mode === 'click') await createTitle.click();
        if (mode === 'keyboard') {
          await page.keyboard.press('Tab');
          await page.keyboard.press('Shift+Tab');
        }
        await waitAnimations(createTitle);
        const title = await createTitle.evaluate(el => {
          const css = getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          const below = document.querySelector('#create-description').getBoundingClientRect();
          return { focused: el === document.activeElement, visible: el.matches(':focus-visible'),
            background: css.backgroundColor, border: css.borderWidth, shadow: css.boxShadow,
            outline: css.outlineStyle, padding: css.padding, aligned: rect.left === below.left && rect.right === below.right
              && rect.left === document.querySelector('[data-composer-type="task"]').getBoundingClientRect().left
              && rect.left === document.querySelector('.entry16-attribute').getBoundingClientRect().left };
        });
        assert.equal(title.focused, mode !== 'hover', mode);
        assert.equal(title.border, '0px');
        assert.equal(title.shadow, 'none');
        assert.equal(title.outline, 'none');
        assert.equal(title.padding, '3px 0px');
        assert.ok(title.aligned);
        if (mode === 'keyboard') {
          assert.ok(title.visible);
          assert.notEqual(title.background, transparent);
          assertNoGreen(title.background, theme + ' create title');
        } else {
          assert.equal(title.background, transparent);
        }
      }
      await page.mouse.move(0, 0);
      await waitAnimations(description);
      const checkPaper = async (field, token) => {
        await waitAnimations(field);
        const paper = await field.evaluate((el, token) => {
          const style = getComputedStyle(el);
          const sample = document.createElement('span');
          sample.style.background = 'var(--in-bg)';
          sample.style.boxShadow = 'inset 0 0 0 1px var(' + token + '), var(--in-shadow)';
          el.parentElement.append(sample);
          const expected = getComputedStyle(sample);
          const result = {
            shadow: style.boxShadow, background: style.backgroundColor, width: style.borderWidth,
            outline: style.outlineStyle, resize: style.resize,
            matches: style.boxShadow === expected.boxShadow && style.backgroundColor === expected.backgroundColor,
          };
          sample.remove();
          return result;
        }, token);
        assert.ok(paper.matches, JSON.stringify(paper));
        assert.equal(paper.width, '0px');
        assert.equal(paper.outline, 'none');
        assert.equal(paper.resize, 'none');
        assert.notEqual(paper.background, transparent);
        assert.match(paper.shadow, /0px 0px 0px 1px inset/);
        assertNoGreen(paper.shadow, theme + ' ' + token);
        return paper.shadow;
      };
      const resting = await checkPaper(description, '--in-border');
      await description.hover();
      const hovered = await checkPaper(description, '--in-border-hover');
      await description.focus();
      const focused = await checkPaper(description, '--in-border-focus');
      assert.equal(new Set([resting, hovered, focused]).size, 3);
      const pills = createForm.locator('.entry16-attribute');
      await pills.first().hover();
      await waitAnimations(pills.first());
      const styles = await pills.evaluateAll(buttons => buttons.map(button => {
        const css = getComputedStyle(button);
        return [css.height, css.padding, css.borderRadius, css.borderWidth, css.borderStyle, css.borderColor, css.backgroundColor];
      }));
      assert.equal(styles.length, 5);
      for (const pill of styles) {
        assert.deepEqual(pill.slice(0, 5), ['27px', '0px 9px', '7px', '1px', 'solid']);
        assert.notEqual(pill[5], transparent);
        assert.notEqual(pill[6], transparent);
      }
      assert.notEqual(styles[0][5], styles[1][5]);
      assert.notEqual(styles[0][6], styles[1][6]);
      const createCheck = await page.evaluate(() => {
        const backdrop = getComputedStyle(document.querySelector('.dialog-backdrop'));
        const titleField = getComputedStyle(document.querySelector('.entry16-title-field'));
        return { blur: backdrop.backdropFilter, titleBorderBottom: titleField.borderBottomWidth };
      });
      assert.match(createCheck.blur, /blur\(2px\)/);
      assert.equal(createCheck.titleBorderBottom, '0px');
      await capture(app, `04-create-modal-${theme}`);
      await createForm.locator('[data-composer-type="quick"]').click();
      const quick = createForm.locator('textarea#create-title');
      await quick.blur();
      await page.mouse.move(0, 0);
      await checkPaper(quick, '--in-border');
      await quick.hover();
      await checkPaper(quick, '--in-border-hover');
      await quick.focus();
      await checkPaper(quick, '--in-border-focus');
      await page.keyboard.press('Escape');
      await createForm.waitFor({ state: 'detached' });

      // Command palette: blur backdrop, preview meta + clickable action button, zero shortcut text
      await page.locator('.tb-cmdk').click();
      const pal = page.locator('.command-palette');
      await pal.waitFor();
      const palCheck = await pal.evaluate(el => ({
        goCount: el.querySelectorAll('.pal-pv-go').length,
        text: el.innerText,
      }));
      assert.equal(palCheck.goCount, 1);
      assert.doesNotMatch(palCheck.text, /回车|\bEnter\b|⌘/);
      await capture(app, `05-command-palette-${theme}`);
      await page.keyboard.press('Escape');
      await pal.waitFor({ state: 'detached' });

      // Review view: emerald heatmap, weekday ticks, aside stats, emerald coverage badge, de-weighted open loops
      await page.locator('.navigation [data-value="today"]').click();
      await page.locator('.heading-list-actions [data-action="toggle-review"]').click();
      await page.locator('.heat-card').waitFor();
      const reviewCheck = await page.evaluate(() => {
        const l2 = document.querySelector('.heat-cell.l2') || document.querySelector('.heat-cell.l1');
        const days = document.querySelectorAll('.heat-days span').length;
        const badge = document.querySelector('.review-kpi em');
        const olBtn = document.querySelector('.openloop .ol-act:not(.on)');
        const olOn = document.querySelector('.openloop .ol-act.on');
        return {
          heatColor: l2 ? getComputedStyle(l2).backgroundColor : '',
          days,
          badgeBg: getComputedStyle(badge).backgroundColor,
          olBtnBg: olBtn ? getComputedStyle(olBtn).backgroundColor : 'rgba(0, 0, 0, 0)',
          olOnBg: olOn ? getComputedStyle(olOn).backgroundColor : '',
        };
      });
      assert.equal(reviewCheck.days, 7);
      assert.match(reviewCheck.heatColor, theme === 'light' ? /59, 122, 96/ : /111, 179, 147/);
      assert.notEqual(reviewCheck.badgeBg, 'rgba(0, 0, 0, 0)');
      assert.equal(reviewCheck.olBtnBg, 'rgba(0, 0, 0, 0)');
      assert.notEqual(reviewCheck.olOnBg, 'rgba(0, 0, 0, 0)');
      await capture(app, `06-review-heatmap-${theme}`);

      // Settings feedback form: unified inputs + choice controls
      await page.locator('.navigation [data-action="toggle-settings"]').click();
      await page.locator('[data-action="set-settings-page"][data-page="help"]').click();
      const fbTitle = page.locator('.set .fb input').first();
      await fbTitle.focus();
      await waitAnimations(fbTitle.locator('..'));
      const setFieldShadow = await fbTitle.evaluate(el => getComputedStyle(el.closest('.field')).boxShadow);
      assertUnifiedFocusShadow(setFieldShadow, `${theme} settings feedback input`);
      const fbSelectStyle = await page.evaluate(() => {
        const s = getComputedStyle(document.querySelector('#fbCat'));
        return { bgImg: s.backgroundImage, bgRep: s.backgroundRepeat };
      });
      assert.notEqual(fbSelectStyle.bgImg, 'none', `${theme}: settings select must display chevron`);
      assert.equal(fbSelectStyle.bgRep, 'no-repeat', `${theme}: settings select chevron must not tile`);
      await capture(app, `07-settings-form-${theme}`);

      // Recently deleted: recovery target inside .tr-detail-foot
      await require('./workbench-helpers.cjs').openTrash(page);
      await page.locator('.tr-detail-foot').waitFor();
      const trashInFoot = await page.locator('.tr-detail-foot [data-key="recovery-target"]').count();
      assert.equal(trashInFoot, 1, 'recovery-target choice must be integrated into .tr-detail-foot');
      await capture(app, `08-trash-detail-${theme}`);
    }

    // Today widget light & dark checks + captures
    const findWidget = async () => app.windows().find(w => w.url().endsWith('/today-widget.html'))
      || app.waitForEvent('window', { predicate: w => w.url().endsWith('/today-widget.html') });
    await page.evaluate(() => personalTaskTrack.todayWidget.show());
    const widget = await findWidget();
    await widget.locator('.today-widget').waitFor();
    for (const theme of ['light', 'dark']) {
      await setTheme(theme);
      await widget.waitForFunction(t => document.documentElement.dataset.theme === t, theme);
      const wgCapture = widget.locator('#widget-capture');
      await wgCapture.focus();
      await waitAnimations(widget.locator('.wg-capture'));
      const wgCheck = await widget.evaluate(() => {
        const panel = getComputedStyle(document.querySelector('.today-widget'));
        const cap = getComputedStyle(document.querySelector('.wg-capture'));
        return { panelBorder: panel.borderTopWidth, panelShadow: panel.boxShadow, capShadow: cap.boxShadow };
      });
      assert.equal(wgCheck.panelBorder, '0px');
      assert.match(wgCheck.panelShadow, /0px 0px 0px 1px/);
      assertUnifiedFocusShadow(wgCheck.capShadow, `${theme} widget capture`);
      await capture(app, `09-today-widget-${theme}`, 'today-widget');
    }

    assert.deepEqual(run.errors, []);
    console.log('PASS visual-polish-inputs: all unified input states, 7 visual refinements, narrow 1024px guards, and light/dark captures passed.');
  } finally {
    await run.close();
  }
})().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
