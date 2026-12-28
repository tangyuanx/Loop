const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { launchRepository, task } = require('./electron-ui-helpers.cjs');
const { readKnowledgeDocument } = require('../app/main/knowledge-file.cjs');
const core = require('../app/renderer/src/knowledge-core.js');
const share = require('../app/renderer/src/task-share-markdown.js');

const plain = [
  '# 合并表格',
  '',
  '| H1 | H2 | H3 |',
  '| :--- | :---: | ---: |',
  '| **A** | <ul><li>B</li></ul> | Other |',
  '| <pre><code class="language-js">C&#124; x&#10;&#10;&lt;y&gt;</code></pre> | [D](https://example.com/) ![图](./assets/demo.png) | End |',
  '| Fifth | Sixth | Seventh |',
  '',
  '| 保留 | 普通表格 |',
  '| -------- | --- |',
  '| legacy | **bold** |',
  '',
].join('\r\n');
const untouched = plain.slice(plain.indexOf('| 保留'));
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jC1sAAAAASUVORK5CYII=', 'base64');

async function main() {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'loop-merge-files-'));
  const file = path.join(folder, 'Merged.md');
  await fs.writeFile(file, plain);
  await fs.mkdir(path.join(folder, 'assets'));
  await fs.writeFile(path.join(folder, 'assets', 'demo.png'), png);
  let run;
  async function open() {
    const disk = await readKnowledgeDocument(file);
    assert.ok(disk.success);
    run = await launchRepository({ activeTaskId:'merged', taskPane:'notes', tasks:[task('merged', {
      title:'合并表格', notes:disk.content, knowledgeNote:{ ...disk, title:'合并表格', documentState:'SAVED', dirty:false },
    })] }, 'table-merge');
    await require('./workbench-helpers.cjs').openLegacyTaskNotes(run.page);
    await run.page.locator('.kn-tiptap-content table').first().waitFor();
    return run.page;
  }
  try {
    let page = await open();
    let t = require('./knowledge-table-driver.cjs')(page);
    const table = () => t.table();
    const bodyCell = (row,column) => t.cell(row+1,column);
    const markdown = () => t.markdown();
    const save = async()=>{await t.save();assert.equal(await fs.readFile(file,'utf8'),await markdown());};
    const header = table().locator('th');
    await t.range(header.nth(0),header.nth(1));
    await t.command(header.first(),'合并单元格');
    const joined=table().locator('th[colspan="2"]');
    assert.match(await joined.innerText(),/H1\s*H2/);
    await t.command(joined,'拆分单元格');
    assert.equal(await header.count(),3);
    assert.match(await header.first().innerText(),/H1\s*H2/);
    await t.history();assert.equal(await joined.count(),1);
    await t.history();assert.equal(await markdown(),plain);
    await t.range(bodyCell(0,2),bodyCell(1,2));
    assert.equal(await t.selected.count(),2);
    await t.command(bodyCell(0,2),'合并单元格');
    await table().locator('td[rowspan="2"]:not([colspan])').waitFor();
    await t.range(bodyCell(0,0),bodyCell(1,1),true);
    assert.equal(await t.selected.count(),4);
    await t.command(bodyCell(0,0),'合并单元格');
    const rectangle = () => table().locator('td[rowspan="2"][colspan="2"]');
    await rectangle().waitFor();
    assert.equal(await rectangle().locator('strong').innerText(),'A');
    assert.equal(await rectangle().locator('li').innerText(),'B');
    assert.equal(await rectangle().locator('pre code').textContent(),'C| x\n\n<y>');
    assert.equal(await rectangle().locator('a').innerText(),'D');
    await rectangle().locator('img[data-loop-src]').waitFor();
    await page.waitForFunction(()=>document.querySelector('.kn-tiptap-content table td[rowspan][colspan] img')?.naturalWidth>0);
    assert.equal(await rectangle().evaluate(cell=>cell.innerText.match(/A[\s\S]*B[\s\S]*C[\s\S]*D/)!==null),true);
    assert.match(await markdown(),/\| 保留 \| 普通表格 \|[\s\S]*\| legacy \| \*\*bold\*\* \|/);
    assert.equal((await markdown()).replaceAll('\r\n','').includes('\n'),false);
    assert.deepEqual(core.imageReferences(await markdown()).map(ref=>ref.url),['./assets/demo.png']);
    const shared = share.scan(await markdown());
    assert.equal(shared.find(ref=>ref.image)?.destination,'./assets/demo.png');
    const rewritten = share.rewrite(await markdown(),shared,ref=>ref.image?{destination:'./assets/demo.png?q=x&y=z'}:undefined);
    assert.match(rewritten,/src="\.\/assets\/demo\.png\?q=x&amp;y=z"/);
    await save();
    if(process.env.LOOP_MERGE_TEST_EVIDENCE)await fs.cp(folder,process.env.LOOP_MERGE_TEST_EVIDENCE,{recursive:true});

    const previous = await markdown();
    await t.range(t.cell(0),rectangle());
    await t.openMenu(rectangle());
    await page.keyboard.press('Escape');assert.equal(await markdown(),previous);
    assert.deepEqual(run.errors,[]);await run.close();run=null;
    page=await open();t=require('./knowledge-table-driver.cjs')(page);
    await rectangle().waitFor();
    assert.equal(await rectangle().locator('img[data-loop-src]').count(),1);
    assert.equal(await markdown(),previous);
    const wb=require('./workbench-helpers.cjs');
    await wb.mode(page,'preview');
    await page.locator('.kn-reading td[rowspan="2"][colspan="2"]').waitFor();
    assert.equal(await page.locator('.kn-reading table').count(),2);
    await wb.mode(page,'edit');
    await t.range(rectangle(),bodyCell(0,1));
    const copied=await t.body.evaluate(el=>{
      const clipboardData=new DataTransfer();
      el.dispatchEvent(new ClipboardEvent('copy',{bubbles:true,cancelable:true,clipboardData}));
      return clipboardData.getData('text/plain');
    });
    assert.match(copied,/A[\s\S]*B[\s\S]*D[\s\S]*\t\t"?Other/);
    assert.equal(await markdown(),previous);
    await t.paste('甲\t乙\t丙\n丁\t戊\t己');
    assert.match(await markdown(),/甲/);await t.history();assert.equal(await markdown(),previous);
    await t.click(rectangle());await page.keyboard.press('Tab');
    assert.match(await page.evaluate(()=>knowledgeCurrentEntry().tiptap.state.selection.$from.parent.textContent),/Other|End/);
    assert.ok((await rectangle().boundingBox()).height>20);
    const widths=await table().locator('th').evaluateAll(cells=>cells.map(c=>c.offsetWidth));
    assert.equal(widths.length,3);assert.ok(widths.every(w=>w>=32));
    await t.command(rectangle(),'拆分单元格');
    assert.equal(await table().locator('td[colspan]').count(),0);
    assert.equal(await bodyCell(0,0).locator('strong').count(),1);
    for(const pair of [[0,1],[1,0],[1,1]])assert.equal((await bodyCell(...pair).innerText()).trim(),'');
    await t.history();assert.equal(await markdown(),previous);
    await t.range(rectangle(),bodyCell(2,2));
    await t.command(rectangle(),'合并单元格');
    const wholeBody=table().locator('td[colspan="3"][rowspan="3"]');
    await wholeBody.waitFor();await t.command(wholeBody,'下方插入行');
    assert.equal(await wholeBody.count(),1);
    assert.equal(await t.row(4).locator('td').count(),3);
    assert.deepEqual(run.errors,[]);
    console.log('Merged-table Electron UI, Markdown preservation, resources, undo, disk reopen and reading mode passed.');
  } finally {
    await run?.close();
    await fs.rm(folder,{recursive:true,force:true});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
