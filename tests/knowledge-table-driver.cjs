// Shared gestures for the production ProseMirror table, including its header row.
const assert = require('node:assert/strict');

module.exports = function tableDriver(page) {
  const body = page.locator('.kn-tiptap-content:visible');
  const tables = body.locator('.tableWrapper > table');
  const table = (i=0) => tables.nth(i);
  const row = (r,i) => table(i).locator('tr').nth(r);
  const cell = (r,c=0,i) => row(r,i).locator(':scope > th, :scope > td').nth(c);
  const menu = page.locator('.kn-tiptap-cell-menu');
  const selected = body.locator('.selectedCell');
  const markdown = () => page.evaluate(()=>knowledgeCurrentEntry().getMarkdown());
  const paint = () => page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const reset = async text => {
    await page.evaluate(text=>{
      const entry=knowledgeCurrentEntry();
      entry.replaceMarkdown(text);
      entry.setSelection({start:1,end:1});
      entry.view.focus();
    },text);
    await paint();
  };
  const click = target => target.click({position:{x:9,y:10}});
  const range = async (a,b,drag=false) => {
    await click(a);
    if(drag){
      await b.scrollIntoViewIfNeeded();
      const [p,q]=await Promise.all([a.boundingBox(),b.boundingBox()]);
      await page.mouse.move(p.x+14,p.y+p.height/2);await page.mouse.down();
      try{await page.mouse.move(q.x+14,q.y+q.height/2,{steps:12});}
      finally{await page.mouse.up();}
    }else await b.click({modifiers:['Shift'],position:{x:10,y:10}});
    await selected.first().waitFor();
  };
  const openMenu = async target => {
    await target.click({button:'right',position:{x:9,y:8}});
    await menu.waitFor();
    assert.equal(await page.locator('.wb-context-menu:visible').count(),0);
  };
  const command = async (target,name) => {
    await openMenu(target);
    const button=menu.getByText(name,{exact:true});
    assert.ok(await button.isEnabled(),name);
    await button.click();await menu.waitFor({state:'detached'});await paint();
  };
  const apply = async (operation,value) => {
    assert.equal(await page.evaluate(([op,arg])=>knowledgeCurrentEntry().table(op,arg),[operation,value]),true,operation);
    await paint();
  };
  const select = async (target,text,reverse=false) => {
    await click(target);
    await target.evaluate((el,{text,reverse})=>{
      const editor=knowledgeCurrentEntry().tiptap, walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
      let node;
      while(node=walker.nextNode()){
        const at=node.data.indexOf(text);
        if(at<0)continue;
        const from=editor.view.posAtDOM(node,at),to=from+text.length;
        editor.commands.setTextSelection(reverse?{from:to,to:from}:{from,to});
        editor.view.focus();return;
      }
      throw Error('Missing visible text '+text);
    },{text,reverse});
  };
  const paste = text=>body.evaluate((el,text)=>{
    const clipboardData=new DataTransfer();clipboardData.setData('text/plain',text);
    el.dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
  },text);
  const history = async redo=>{
    await page.evaluate(()=>knowledgeCurrentEntry().view.focus());
    await page.keyboard.press(redo?'ControlOrMeta+Shift+z':'ControlOrMeta+z');
    await paint();
  };
  const resize = async (target,amount,cancel=false) => {
    await target.scrollIntoViewIfNeeded();
    const box=await target.boundingBox(),x=box.x+box.width-2,y=box.y+box.height/2;
    await page.mouse.move(x-10,y);await page.mouse.move(x,y);
    await target.locator('.column-resize-handle').waitFor({state:'attached'});
    await page.mouse.down();
    try{
      await page.mouse.move(x+amount,y,{steps:8});
      if(cancel)await page.keyboard.press('Escape');
    } finally {await page.mouse.up();}
    await paint();
  };
  const save=async()=>{
    const result=await page.evaluate(()=>saveKnowledgeTask(knowledgeActiveDocument().id));
    assert.equal(result.success,true,JSON.stringify(result));
  };
  return {body,tables,table,row,cell,menu,selected,markdown,paint,reset,click,range,openMenu,command,apply,select,paste,history,resize,save};
};
