const assert=require('node:assert/strict');
module.exports=async({page,choose,mode,markdown})=>{
 console.log('Contextual table: row/column menus, reorder, drag width, cancellation, keyboard and undo.');
 await choose('c');await mode('edit');
 const source='# 简洁表格\n\n| 项目 | 状态 |\n| --- | ---: |\n| A | 1 |\n| B | 2 |\n| C | 3 |\n\n正文';
 const t=require('./knowledge-table-driver.cjs')(page);
 const {cell,table,history,click,select,resize}=t;
 await t.reset(source);
 const widths=()=>table().locator('th').evaluateAll(cells=>cells.map(cell=>Math.round(cell.getBoundingClientRect().width)));
 await t.openMenu(cell(1));assert.equal(await t.menu.getByText('上方插入行').isEnabled(),true);
 await page.keyboard.press('Escape');assert.equal(await t.menu.isVisible(),false);
 const move=async(op,from,to)=>{
  await click(cell(1));
  assert.ok(await page.evaluate(args=>knowledgeCurrentEntry().table(...args),[op,from,to]));
 };
 await move('row-move',1,3);
 assert.deepEqual(await table().locator('td:first-child').allInnerTexts(),['B','C','A']);
 await history();assert.equal(await markdown(),source);
 await move('column-move',0,1);assert.equal(await cell(1).innerText(),'1');
 await history();assert.equal(await markdown(),source);
 await click(cell(1));
 const initial=await widths();
 const natural=async()=>{
  const measured=await widths();
  assert.ok(Math.abs(measured[0]-measured[1])<=1);
  assert.equal(await table().evaluate(el=>el.querySelector('col[style*="width:"]')?.style.width||''),'');
  assert.ok(await table().evaluate(el=>el.offsetWidth<=el.parentElement.clientWidth+1));
 };
 await resize(cell(0),42,true);assert.deepEqual(await widths(),initial);assert.equal(await markdown(),source);
 await resize(cell(0),36);const custom=await widths();
 assert.ok(custom[0]>initial[0]+30);assert.ok(Math.abs(custom[1]-initial[1])<=1);
 await history();await natural();assert.equal(await markdown(),source);
 await history(true);assert.deepEqual(await widths(),custom);
 await history();await natural();
 await select(cell(1),'A',true);
 assert.ok(await page.evaluate(()=>knowledgeCurrentEntry().resizeTableColumn(0,150)));
 assert.equal((await widths())[0],150);
 assert.equal(await page.evaluate(()=>knowledgeCurrentEntry().selectedText()),'A');
 await history();assert.equal(await markdown(),source);
 assert.ok(await table().evaluate(el=>el.scrollWidth<=el.parentElement.clientWidth+1));
 await t.range(cell(0),cell(3,1));
 const copied=await t.body.evaluate(el=>{
  const clipboardData=new DataTransfer();
  el.dispatchEvent(new ClipboardEvent('copy',{bubbles:true,cancelable:true,clipboardData}));
  return clipboardData.getData('text/plain');
 });
 assert.equal(copied.trim().replaceAll('\r',''),'项目\t状态\nA\t1\nB\t2\nC\t3');
 for(const action of ['bold','italic','strike','highlight','inlineCode']){
  await select(cell(1),'A',true);
  const toggle=()=>page.evaluate(action=>knowledgeCurrentEntry().format(action),action);
  await toggle();const formatted=await markdown();assert.notEqual(formatted,source,action);
  assert.equal(await page.evaluate(()=>knowledgeCurrentEntry().selectedText()),'A');
  assert.ok(await page.evaluate(()=>{const s=knowledgeCurrentEntry().tiptap.state.selection;return s.anchor>s.head;}));
  await history();assert.equal(await markdown(),source,action+' undoes independently');
  await history(true);assert.equal(await markdown(),formatted,action+' redoes');
  await select(cell(1),'A',true);await toggle();assert.equal(await markdown(),source,action+' toggles off');
 }
 for(const key of ['ControlOrMeta+Enter','Shift+Enter']){
  await select(cell(1),'A');
  await page.evaluate(()=>{const e=knowledgeCurrentEntry().tiptap;e.commands.setTextSelection(e.state.selection.to);e.view.focus();});
  await page.keyboard.press(key);
  await page.keyboard.type('second line');assert.match(await cell(1).innerText(),/A\nsecond line/);
  assert.equal(await cell(1).locator('br').count(),1);
  await page.keyboard.press('Enter');assert.match(await markdown(),/second line/);
  await history();
  if(await cell(1).locator('br').count())await history();
  assert.equal(await markdown(),source);
 }
};
