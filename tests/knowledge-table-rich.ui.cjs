const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { launchRepository, task } = require('./electron-ui-helpers.cjs');
const { readKnowledgeDocument } = require('../app/main/knowledge-file.cjs');

const initial = [
  '# 富文本表格', '',
  '| 格式 | 内容 | 备注 |', '| :--- | :--- | ---: |',
  '| 文本 | 强调 倾斜 删除 代码 外部链接 | 原有内容 |',
  '| 列表 | 第一项 | 旧格式<br/>换行 |',
  '| 代码 |  | 保留 `\u003cbr>` |',
  '| 图片 |  |  |', '',
  '| 普通表格 | 不改写 |', '| -------- | --- |', '| legacy | **bold** |', '',
].join('\r\n');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jC1sAAAAASUVORK5CYII=', 'base64');

async function waitForFile(file, predicate) {
  const deadline = Date.now() + 10000;
  do {
    if(predicate(await fs.readFile(file,'utf8')))return;
    await new Promise(resolve=>setTimeout(resolve,100));
  } while(Date.now()<deadline);
  assert.fail('The bound Markdown file did not reach the expected state');
}
function visibleGreen(color) {
  for(const rgb of color.matchAll(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/g)){
    if(rgb[4]==='0')continue;
    if(Number(rgb[2])>Number(rgb[1])+12&&Number(rgb[2])>Number(rgb[3])+8)return true;
  }
  return false;
}
function focusStyles(el) {
  const styles=[];
  for(let node=el;node&&node.closest('.knowledge-pane');node=node.parentElement){
    const css=getComputedStyle(node);
    const outline=css.outlineStyle==='none'||css.outlineWidth==='0px'?'':css.outlineColor;
    const borders=['Top','Right','Bottom','Left'].flatMap(side=>css['border'+side+'Style']!=='none'&&css['border'+side+'Width']!=='0px'?[css['border'+side+'Color']]:[]);
    styles.push({target:String(node.className),outline,borders,shadow:css.boxShadow,background:css.backgroundColor,width:node.clientWidth});
  }
  return styles;
}
function assertNeutralFocus(styles) {
  for(const style of styles){
    for(const color of [style.outline,style.shadow,...style.borders]){
      assert.equal(visibleGreen(color),false,style.target+' '+color);
    }
  }
}

async function main() {
  const review = path.join(process.cwd(), '.local-review');
  await fs.mkdir(review,{recursive:true});
  const evidence = await fs.mkdtemp(path.join(review, 'table-rich-'));
  const file = path.join(evidence, '表格验收.md');
  const image = path.join(evidence, 'fixture.png');
  await fs.writeFile(file, initial);
  await fs.writeFile(image, png);
  const disk = await readKnowledgeDocument(file);
  assert.equal(disk.success, true);
  const run = await launchRepository({ activeTaskId:'rich-table', taskPane:'notes', tasks:[task('rich-table', {
    title:'富文本表格', notes:initial, knowledgeNote:{ ...disk, title:'富文本表格', documentState:'SAVED', dirty:false },
  })] }, 'table-rich');
  const { app, page, profile, errors } = run;
  const identity = await app.evaluate(({ app }) => ({ version:app.getVersion(), appPath:app.getAppPath(), profile:app.getPath('userData'), pid:process.pid }));
  assert.equal(identity.appPath, process.cwd());
  assert.equal(identity.profile, profile);
  const wb=require('./workbench-helpers.cjs');
  const t=require('./knowledge-table-driver.cjs')(page);
  const {markdown,select,click,paint,history}=t;
  const cell=(row,col=1)=>t.cell(row+1,col);
  const firstTable=t.table();
  const editor=t.body;
  const format=async(action,arg)=>assert.ok(await page.evaluate(([action,value])=>knowledgeCurrentEntry().format(action,value),[action,arg]),action);
  const finish=async()=>{await page.keyboard.press('Enter');await page.waitForFunction(()=>!knowledgeCurrentEntry().tableSave);};
  const pass=message=>console.log('PASS '+message);
  try {
    await wb.openLegacyTaskNotes(page);await firstTable.waitFor();
    assert.equal(await markdown(),initial);assert.equal(await fs.readFile(file,'utf8'),initial);
    assert.match(await cell(1,2).innerText(),/旧格式\n换行/);
    assert.equal(await cell(2,2).locator('code').innerText(),'<br>');
    pass('entire untouched note, legacy line endings and literal inline HTML');
    await t.openMenu(cell(0));await page.keyboard.press('Escape');
    for(const [action,tag,value] of [['bold','strong','强调'],['italic','em','倾斜'],['strike','s','删除'],['inlineCode','code','代码']]){
      await select(cell(0),value,true);await format(action);
      assert.equal(await cell(0).locator(tag).innerText(),value);
      assert.equal(await page.evaluate(()=>knowledgeCurrentEntry().selectedText()),value);
      await format(action);assert.equal(await cell(0).locator(tag).count(),0);await format(action);
    }
    const href='https://example.com/loop-cell';
    await select(cell(0),'外部链接');await format('link',href);
    assert.equal(await cell(0).locator('a').getAttribute('href'),href);
    await format('unlink');assert.equal(await cell(0).locator('a').count(),0);
    await select(cell(0),'外部链接');await format('link',href);
    await cell(0).locator('a').click({button:'right'});
    await page.locator('[data-resource-open-external]').waitFor();await page.keyboard.press('Escape');
    pass('cell selection, right-click commands, mark toggling, link add/remove/open');
    await click(cell(1));await format('bulletList');
    await page.keyboard.press('End');
    const listCommand=async(name)=>assert.ok(await page.evaluate(name=>knowledgeCurrentEntry().tiptap.commands[name]('listItem'),name));
    await listCommand('splitListItem');await page.keyboard.insertText('nested item');
    await format('indent');assert.equal(await cell(1).locator('ul ul li').innerText(),'nested item');
    await format('outdent');assert.equal(await cell(1).locator('ul ul li').count(),0);
    await format('indent');await listCommand('splitListItem');await format('outdent');await page.keyboard.insertText('third');
    assert.equal(await cell(1).locator('ul ul li').innerText(),'nested item');
    assert.match(await cell(1).locator('ul > li').last().innerText(),/third/);
    await click(cell(1,2));await format('orderedList');await page.keyboard.press('End');
    await listCommand('splitListItem');await page.keyboard.insertText('two');
    assert.equal(await cell(1,2).locator('ol li').count(),2);
    pass('list creation, same-level continuation, indentation, empty item exit, numbered list');
    const beforeCode=await markdown();
    await click(cell(2));await format('codeBlock');
    const expectedCode='const a = "a|b";\n\nif (a < b && x > y) return "&lt;";';
    await page.evaluate(value=>knowledgeCurrentEntry().insertText(value),expectedCode);
    assert.equal(await cell(2).locator('pre code').textContent(),expectedCode);
    const afterCode=await markdown();await history();
    assert.notEqual(await markdown(),afterCode);
    await history(true);assert.equal(await markdown(),afterCode);assert.notEqual(afterCode,beforeCode);
    await t.openMenu(cell(2));await page.keyboard.press('Escape');assert.equal(await markdown(),afterCode);
    pass('multiline code, literal pipes/entities, document undo/redo and menu cancellation');
    await click(cell(3));
    await wb.context(page);await page.locator('[data-wb-sub=insert]').click();
    const chooserPromise=page.waitForEvent('filechooser');
    await page.locator('.wb-submenu [data-kn-action=upload]').click();
    const chooser=await chooserPromise;await chooser.setFiles(image);
    const images=cell(3).locator('img[data-loop-src]');
    await images.first().waitFor();
    await click(cell(3));await page.keyboard.press('End');await page.keyboard.press('ControlOrMeta+Enter');
    await editor.evaluate((input,bytes)=>{
      const clipboardData=new DataTransfer();
      clipboardData.items.add(new File([Uint8Array.from(bytes)],'pasted.png',{type:'image/png'}));
      input.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData}));
    },[...png]);
    await images.nth(1).waitFor();assert.equal(await images.count(),2);
    await t.save();await waitForFile(file,body=>!body.includes('task-image:')&&body.includes('pasted.png'));
    const saved=await fs.readFile(file,'utf8');
    assert.match(saved,/fixture\.png/);assert.match(saved,/pasted\.png/);
    assert.doesNotMatch(saved,/task-image:/);
    assert.match(saved,/普通表格[\s\S]*legacy[\s\S]*bold/);
    assert.equal(saved.replace(/\r\n/g,'').includes('\n'),false);
    pass('file chooser and pasted image, attachment migration, CRLF and second table');
    await page.reload();await page.locator('.navigation').waitFor();await wb.openLegacyTaskNotes(page);
    await firstTable.waitFor();assert.equal(await markdown(),saved);
    assert.equal(await cell(2).locator('pre code').textContent(),expectedCode);
    assert.equal(await images.count(),2);
    await images.first().click({button:'right'});await page.locator('[data-remove-table-image]').click();
    assert.equal(await images.count(),1);await history();assert.equal(await images.count(),2);
    await wb.mode(page,'source');assert.equal(await markdown(),saved);
    await wb.mode(page,'preview');assert.equal(await page.locator('.kn-reading table pre code').textContent(),expectedCode);
    await page.locator('.knowledge-pane [data-wb-action=more]').click();
    await page.locator('[data-action=export-knowledge-note]').click();
    const preview=page.locator('#knowledge-export-preview');
    await preview.locator('pre code').waitFor();
    assert.equal(await preview.locator('pre code').textContent(),expectedCode);
    assert.equal(await preview.locator('img[src^="data:image/"]').count(),2);
    assert.equal(await preview.locator('ul ul li').innerText(),'nested item');
    await page.getByRole('dialog',{name:'导出笔记'}).getByRole('button',{name:'取消'}).click();
    assert.equal(await markdown(),saved);
    assert.deepEqual(await page.evaluate(()=>{
      const references=LoopShareMarkdown.scan(knowledgeCurrentEntry().getMarkdown());
      return references.filter(ref=>ref.destination.includes('/attachments/')).map(ref=>ref.image);
    }),[true,true]);
    await wb.mode(page,'edit');
    for(const theme of ['light','dark']){
      await app.evaluate(({BrowserWindow},size)=>{
        BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().endsWith('/app/renderer/index.html')).setSize(...size);
      },theme==='light'?[1280,850]:[1024,768]);
      await page.evaluate(theme=>{state.theme=theme;render();},theme);
      await cell(0,2).click({position:{x:15,y:14}});
      const styles = await editor.evaluate(focusStyles);
      assertNeutralFocus(styles);
      const focus = styles[0];
      assert.ok(await editor.evaluate(el=>el===document.activeElement));
      assert.equal(focus.background,'rgba(0, 0, 0, 0)');
      assert.ok(focus.width >= 80);
      await finish();
      const exited=await firstTable.evaluate(focusStyles);
      assertNeutralFocus(exited);
      assert.ok(await firstTable.evaluate(el=>el.closest('.tableWrapper')===document.activeElement));
      await page.screenshot({ path:path.join(evidence,theme+'.png') });
    }
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(evidence,'result.json'),JSON.stringify({ identity, file, checks:'passed' },null,2));
    pass('reload and source/reading, remove and restore images, export and real resource scanning, light/dark focus');
    console.log(JSON.stringify({ evidence, identity, file }));
  } finally { await run.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
