const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {fileURLToPath,pathToFileURL}=require('node:url');
const markdown=require('../renderer/src/task-share-markdown.js');
const {managedAsset}=require('./task-share-assets.cjs');
const {imageDataUrl,mimeForExtension}=require('./image-store.cjs');
const {readKnowledgeDocument, canonicalFilePath}=require('./knowledge-file.cjs');
const {createWorkbenchFiles, readWorkbenchFile, workbenchFileFilters}=require('./workbench-files.cjs');
const {createKnowledgeFileWatcher}=require('./knowledge-watcher.cjs');

const WEB_PARTITION = "persist:loop-reference-web";
const PDF_PARTITION = "persist:loop-local-pdf";
const PDF_VIEWER = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/";
const PDF_LOAD_TIMEOUT_MS = 20_000;

function isPdfDocument(url, filePath) {
  try {
    const target = fileURLToPath(url);
    return canonicalFilePath(target).normalize("NFC") === canonicalFilePath(filePath).normalize("NFC");
  } catch {
    return false;
  }
}
const MAX_NATIVE_VIEWS = 4;
const NATIVE_VIEW_IDLE_MS = 60_000;

function destinations(content) {
  return markdown.scan(content).filter(ref => ref.kind === 'link' && !ref.image && !ref.definition && ref.destination)
    .map(ref => ref.destination);
}

function localReferences(content) {
  const refs = markdown.scan(content).filter(ref => ref.kind === 'link' && !ref.definition && ref.destination
    && !ref.destination.startsWith('#') && !/^(?:https?:|mailto:|data:)/i.test(ref.destination));
  return [...new Map(refs.map(ref => [JSON.stringify([ref.destination, ref.image]), {
    href: ref.destination, image: ref.image, label: ref.label,
  }])).values()];
}

async function missingReferences(origin, data, userData, { stat = fs.stat, findAsset = managedAsset } = {}) {
  const source = origin.knowledgeNote?.filePath || '';
  const refs = localReferences(origin.notes);
  async function missing(ref) {
    const { href, image } = ref;
    try {
      if (image && href.startsWith('task-image:')) {
        return !Object.hasOwn(data.attachments?.images || {}, href.slice(11));
      }
      if (href.startsWith('loop-asset:')) {
        const assetId = href.slice('loop-asset:'.length).split('#')[0];
        return !await findAsset(userData, data, assetId, origin.id);
      }
      if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !/^file:|^[a-z]:[\\/]/i.test(href)) return false;
      if (!source && !/^(?:file:|[a-z]:[\\/]|[/\\])/i.test(href)) return true;
      const target = resolveResource(href, source);
      return !target.filePath || !(await stat(target.filePath)).isFile();
    } catch (error) {
      return error instanceof URIError || ['ENOENT', 'ENOTDIR', 'EINVAL', 'ERR_INVALID_FILE_URL_PATH'].includes(error.code);
    }
  }
  const unavailable = [];
  for (let i = 0; i < refs.length; i += 12) {
    const batch = refs.slice(i, i + 12);
    const results = await Promise.all(batch.map(missing));
    unavailable.push(...batch.filter((_, index) => results[index]));
  }
  return unavailable;
}
function resolveResource(href,sourcePath='',platform=process.platform){
  const raw=String(href||'').trim();if(!raw||/[\u0000-\u001f\u007f]/.test(raw))throw new Error('链接地址无效');
  if(/^https?:\/\//i.test(raw)){
    const url=new URL(raw);
    if(url.username||url.password)throw new Error('网址不能包含登录凭据');
    return {kind:'web',url:url.href,key:url.href,title:url.hostname};
  }
  if(/^mailto:/i.test(raw))return {kind:'mail',url:raw,key:raw,title:raw};
  if(/^[a-z][a-z0-9+.-]*:/i.test(raw)&&!/^file:/i.test(raw)&&! /^[a-z]:[\\/]/i.test(raw))throw new Error('不支持此链接协议');
  const split=raw.indexOf('#'),encoded=split<0?raw:raw.slice(0,split),anchor=split<0?'':decodeURIComponent(raw.slice(split+1));
  const pathApi=platform==='win32'?path.win32:path;
  let filePath;
  if(/^file:/i.test(encoded))filePath=fileURLToPath(encoded,{windows:platform==='win32'});
  else filePath=decodeURIComponent(encoded);
  if(platform!=='win32'&&/^[a-z]:[\\/]/i.test(filePath))throw new Error('Windows 文件路径无法在当前系统打开');
  if(!pathApi.isAbsolute(filePath)){
    if(!sourcePath)throw new Error('请先保存当前笔记，再打开相对文件链接');
    filePath=pathApi.resolve(pathApi.dirname(sourcePath),filePath);
  }
  filePath=pathApi.normalize(filePath);const ext=pathApi.extname(filePath).toLowerCase();
  const textTypes=new Set(['.txt','.log','.csv','.tsv','.json','.yaml','.yml','.toml','.ini','.conf','.xml','.html','.htm','.css','.scss','.js','.jsx','.ts','.tsx','.mjs','.cjs','.c','.h','.cpp','.hpp','.cc','.rs','.go','.java','.kt','.swift','.py','.rb','.sh','.bash','.zsh','.ps1','.bat','.cmd','.sql','.vue','.svelte','.cmake','.make']);
  const kind=ext==='.md'||ext==='.markdown'?'markdown':ext==='.pdf'?'pdf':textTypes.has(ext)||!ext?'code':'unsupported';
  const externalTypes=new Set(['.pdf','.md','.markdown','.txt','.log','.csv','.tsv','.json','.yaml','.yml','.toml','.ini','.conf','.xml','.css','.scss','.c','.h','.cpp','.hpp','.cc','.rs','.go','.java','.kt','.swift','.sql','.doc','.docx','.xls','.xlsx','.ppt','.pptx','.rtf','.png','.jpg','.jpeg','.gif','.webp']);
  return {kind,filePath,anchor,key:platform==='win32'?filePath.toLowerCase():filePath,title:pathApi.basename(filePath),canExternal:externalTypes.has(ext)};
}

function resolveDocumentLink(content, sourcePath, href) {
  const target = resolveResource(href, sourcePath);
  if (!target.filePath || !destinations(content).some(destination => {
    try { return resolveResource(destination, sourcePath).key === target.key; }
    catch { return false; }
  })) throw new Error('此文件不是来源笔记中的有效链接');
  return target;
}

function registerKnowledgeResources({ipcMain,WebContentsView,shell,dialog,getWindow,readData,gate,userData,session: electronSession,hidden=false,
  maxNativeViews=MAX_NATIVE_VIEWS,nativeViewIdleMs=NATIVE_VIEW_IDLE_MS}){
  const entries=new Map(),sessions=new WeakSet(),backWindows=new WeakSet();
  const pdfDownloads = new WeakMap();
  let protectedViews = new Set();
  let nativeViewClock = 0;
  let nativeViewTimer;
  const local=createWorkbenchFiles(userData);
  const fileWatcher=createKnowledgeFileWatcher({fileReader:readWorkbenchFile,onChange(change){
    const win=getWindow();
    if(win&&!win.isDestroyed()){
      const {filePath,...result}=change;
      win.webContents.send('knowledge-resource:local-changed',result);
    }
  }});
  const bindWindow=win=>{if(!win||backWindows.has(win))return;backWindows.add(win);win.on('app-command',(event,command)=>{
    if(!['browser-backward','browser-forward'].includes(command))return;
    event.preventDefault();win.webContents.send('knowledge-resource:navigate-back', command==='browser-forward'?1:-1);
  });};
  const owner=event=>{const win=getWindow();if(!win||win.isDestroyed()||event.sender!==win.webContents||event.senderFrame!==win.webContents.mainFrame)throw new Error('资源请求来源无效');
    bindWindow(win);
    return win;};
  const notify=item=>{const win=getWindow();if(win&&!win.isDestroyed())win.webContents.send('knowledge-resource:changed',viewState(item));};
  function releaseView(item) {
    const view = item.view;
    if (!view) return;
    const win = item.window;
    clearTimeout(item.pdfTimeout);
    pdfDownloads.delete(view.webContents);
    item.view = null;
    item.window = null;
    if (win && !win.isDestroyed()) win.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  }
  function close(item) {
    if (!item) return;
    entries.delete(item.id);
    protectedViews.delete(item.id);
    releaseView(item);
  }
  function pruneNativeViews() {
    clearTimeout(nativeViewTimer);
    nativeViewTimer = null;
    const live = [...entries.values()].filter(item => item.view);
    const idle = live.filter(item => !protectedViews.has(item.id)).sort((a, b) => a.lastUsed - b.lastUsed);
    const now = Date.now();
    let count = live.length;
    let nextRelease = Infinity;
    for (const item of idle) {
      const deadline = item.idleSince + nativeViewIdleMs;
      if (count > maxNativeViews || deadline <= now) {
        releaseView(item);
        if (item.status !== 'failed') item.status = 'sleeping';
        notify(item);
        count--;
      } else nextRelease = Math.min(nextRelease, deadline);
    }
    if (Number.isFinite(nextRelease)) {
      nativeViewTimer = setTimeout(pruneNativeViews, Math.max(1, nextRelease - now));
      nativeViewTimer.unref?.();
    }
  }
  const external=async item=>{
    if(hidden)return {success:false,message:'后台测试模式不打开系统应用。'};
    if(item.kind==='web'||item.kind==='mail'){await shell.openExternal(item.url);return {success:true,external:true};}
    if(!item.canExternal)throw new Error('此类文件仅支持只读预览，不能作为程序或脚本运行');
    const error=await shell.openPath(item.filePath);if(error)throw new Error(error);return {success:true,external:true};
  };
  async function openLocal(result, win) {
    if (!result.success) return result;
    const entry = await local.entryFor(result.id);
    if (result.kind === "pdf") {
      const view = await open({ ...result, key: result.id, filePath: entry.filePath, canExternal: true }, win);
      return { ...result, viewId: view.id, status: view.status, message: view.message };
    }
    fileWatcher.watch({ noteId: result.id, filePath: entry.filePath, ...result }, { emitBaseline: false });
    return result;
  }
  function localHandler(action, callback) {
    ipcMain.handle('knowledge-resource:'+action,async(event,payload)=>{
      try { return await callback(owner(event),payload||{}); }
      catch(error) { return {success:false,message:error.message}; }
    });
  }
  const nativeShowOpenDialog = dialog?.showOpenDialog;
  const hiddenNativeDialogBlocked = () => hidden && dialog?.showOpenDialog === nativeShowOpenDialog;
  localHandler('choose-local',async(win)=>{
    if(hiddenNativeDialogBlocked())return {canceled:true};
    const selection=await dialog.showOpenDialog(win,{title:'打开本地文件',properties:['openFile'],
      filters:workbenchFileFilters()});
    if(selection.canceled||!selection.filePaths?.[0])return {canceled:true};
    return openLocal(await local.approve(selection.filePaths[0]),win);
  });
  localHandler('dropped-local',async(win,{paths})=>{
    if(!Array.isArray(paths)||paths.length>16||!paths.every(value=>typeof value==='string'&&path.isAbsolute(value)))
      throw new Error('拖入的文件无效。');
    return Promise.all(paths.map(async filePath=>{
      try{return await openLocal(await local.approve(filePath),win);}
      catch(error){return {success:false,message:error.message};}
    }));
  });
  localHandler('list-local',async()=>({success:true,items:await local.catalog()}));
  localHandler('search-local',async(_win,{query})=>({success:true,ids:await local.search(query)}));
  localHandler('forget-local',async(_win,{id})=>{
    await local.forget(id);
    fileWatcher.unwatch(id);
    return {success:true};
  });
  localHandler('read-local',async(win,{id})=>openLocal(await local.open(id),win));
  localHandler('open-local-link', async (win, { id, href }) => {
    const entry = await local.entryFor(id);
    const source = await local.open(id);
    if (!source.success) return source;
    if (source.kind !== 'markdown') throw new Error('来源文件不是 Markdown 资料。');
    const target = resolveDocumentLink(source.content, entry.filePath, href);
    try { return await openLocal(await local.approve(target.filePath), win); }
    catch (error) {
      if (error.code === 'ENOENT') throw new Error('文件不存在，请检查链接路径');
      throw error;
    }
  });
  localHandler('unlock-local',async(_win,{id})=>local.unlock(id));
  localHandler('lock-local',async(_win,{id})=>{
    local.lock(id);fileWatcher.unwatch(id);return {success:true};
  });
  localHandler('save-local',async(_win,{id,content,expected})=>{
    const result=await local.save(id,content,expected);
    if(result.success)fileWatcher.updateBaseline(id,result,{emitBaseline:false});
    return result;
  });
  localHandler('clear-web-data',async()=>{
    for(const item of [...entries.values()])if(item.kind==='web')close(item);
    const web=electronSession.fromPartition(WEB_PARTITION);
    await web.clearStorageData();
    await web.clearCache();
    await web.closeAllConnections();
    return {success:true};
  });
  async function originFor(event, noteId) {
    const win = owner(event);
    const data = await readData();
    const origin = [...(data?.tasks || []), ...(data?.knowledgeDocuments || [])]
      .find(note => note.id === noteId && !note.knowledgeNote?.isDeleted);
    return { win, data, origin };
  }
  ipcMain.handle('knowledge-resource:check', async (event, { noteId } = {}) => {
    const { data, origin } = await originFor(event, noteId);
    if (!origin) return { success: false };
    return { success: true, missing: await missingReferences(origin, data, userData) };
  });
  ipcMain.handle('knowledge-resource:choose-replacement', async (event, { noteId, href, image } = {}) => {
    const { win, data, origin } = await originFor(event, noteId);
    if (hiddenNativeDialogBlocked()) return { canceled: true };
    if (!origin || !(await missingReferences(origin, data, userData)).some(ref => ref.href === href && ref.image === image)) {
      return { success: false, message: '引用已变更，请重新检查。' };
    }
    const result = await dialog.showOpenDialog(win, {
      title: '为笔记引用选择文件', properties: ['openFile'],
      ...(image ? { filters: [{ name: '图片', extensions: ['png','jpg','jpeg','gif','webp','avif','bmp'] }] } : {}),
    });
    if (result.canceled || !result.filePaths?.[0]) return { canceled: true };
    const file = result.filePaths[0];
    try {
      const stats = await fs.stat(file);
      if (!stats.isFile()) throw new Error('Invalid file');
      if (!image) return { success: true, href: pathToFileURL(file).href };
      const type = mimeForExtension(path.extname(file).slice(1).toLowerCase());
      if (!type.startsWith('image/') || stats.size > 16 * 1024 * 1024) throw new Error('Invalid image');
      const imageData = imageDataUrl(`data:${type};base64,${(await fs.readFile(file)).toString('base64')}`);
      if (!imageData) throw new Error('Invalid image');
      return { success: true, dataUrl: imageData.dataUrl, name: path.basename(file) };
    } catch {
      return { success: false, message: '无法读取所选文件，请重新选择。' };
    }
  });
  ipcMain.handle('knowledge-resource:open',async(event,payload)=>{
    try{
      const win=owner(event),href=String(payload?.href||'');let item=resolveResource(href);
      // Relative paths need their note's saved directory. The authoritative
      // persisted note also proves this exact destination is an actual link.
      if(item.kind!=='web'&&item.kind!=='mail')throw new Error('LOCAL');
      if(item.kind==='mail'||payload?.external)return await external(item);
      if(typeof payload?.workbenchKey==='string'&&payload.workbenchKey.startsWith('web:')){
        const original=resolveResource(payload.workbenchKey.slice(4));
        if(original.kind==='web')item.key='workbench:'+original.key;
      }
      return await open(item,win);
    }catch(error){
      if(error.message!=='LOCAL'&&!/先保存当前笔记/.test(error.message))return {success:false,message:error.message};
      try{
        const win=owner(event),data=await readData(),origin=[...(data.tasks||[]),...(data.knowledgeDocuments||[])].find(note=>note.id===payload?.noteId);
        if(!origin)throw new Error('来源笔记不存在');
        const item=resolveDocumentLink(origin.notes,origin.knowledgeNote?.filePath||'',payload.href);
        const stat=await fs.stat(item.filePath);if(!stat.isFile())throw new Error('目标不是文件');
        if(payload.external&&item.canExternal)return await external(item);
        if(payload.workbench)return await openLocal(await local.approve(item.filePath),win);
        if(item.kind==='markdown'){
          gate.approve(item.filePath);const result=await readKnowledgeDocument(item.filePath);if(!result.success)return result;
          return {...result,kind:'markdown',anchor:item.anchor,title:item.title,key:item.key};
        }
        if(item.kind==='code'){
          if(stat.size>4*1024*1024)throw new Error('文件超过4MB，请使用系统应用打开');
          const bytes=await fs.readFile(item.filePath);if(bytes.includes(0))throw new Error('该文件不是可预览的文本文件');
          item.content=bytes.toString('utf8');if(!Buffer.from(item.content,'utf8').equals(bytes))throw new Error('文件不是UTF-8文本，请使用系统应用打开');
        }
        return await open(item,win);
      }catch(failure){return {success:false,message:failure.code==='ENOENT'?'文件不存在，请检查链接路径':failure.code==='EACCES'?'没有权限读取该文件':failure.message};}
    }
  });
  async function open(resource,win){
    let item=[...entries.values()].find(entry=>entry.key===resource.key);
    if(item)return snapshot(item);
    item={...resource,id:'resource_'+crypto.randomUUID(),status:'ready'};entries.set(item.id,item);
    if(['web','pdf'].includes(item.kind)) {
      try { mountView(item, win); }
      catch (error) { close(item); throw error; }
    }
    return snapshot(item);
  }
  function mountView(item, win) {
    if (item.view || !['web', 'pdf'].includes(item.kind)) return;
    item.lastUsed = ++nativeViewClock;
    item.idleSince = Date.now();
    // Electron 41+ hosts the PDF viewer in an extension frame. On the
    // supported runtime it needs an on-disk session to load the extension.
    // Its local partition has neither reference-web cookies nor network I/O.
    const previewSession = item.kind === 'web' ? electronSession.fromPartition(WEB_PARTITION)
      : electronSession.fromPartition(PDF_PARTITION, { cache: false });
    const view=new WebContentsView({webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,
      session:previewSession,plugins:item.kind==='pdf',webSecurity:true,
      ...(hidden?{backgroundThrottling:false}:{})}});
    item.view=view;item.window=win;item.status='loading';item.message='';
    view.setVisible(false);win.contentView.addChildView(view);
    const contents=view.webContents,session=contents.session;
    const current = () => entries.get(item.id) === item && item.view === view && !contents.isDestroyed();
    const fail = message => {
      if (!current() || item.status === 'failed') return;
      clearTimeout(item.pdfTimeout);
      item.status = 'failed';
      item.message = message;
      view.setVisible(false);
      notify(item);
    };
    if (item.kind === 'pdf') {
      item.pdfTimeout = setTimeout(() => fail('PDF 预览超时，请使用系统应用打开。'), PDF_LOAD_TIMEOUT_MS);
      pdfDownloads.set(contents, () => {
        if (item.status === 'loading') fail('PDF 被识别为下载文件，无法在 Loop 中预览。');
      });
    }
    if(!sessions.has(session)){
      sessions.add(session);
      session.setPermissionRequestHandler((_c,_p,done)=>done(false));
      session.setPermissionCheckHandler(()=>false);
      session.on('will-download',(event, _download, source)=>{
        event.preventDefault();
        pdfDownloads.get(source)?.();
      });
      if(item.kind==='pdf')session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_request,done)=>done({cancel:true}));
    }
    const allowed=url=>{
      if (item.kind==='pdf') return typeof url === 'string' && (url.startsWith(PDF_VIEWER) || isPdfDocument(url, item.filePath));
      try { return resolveResource(url).kind === 'web'; } catch { return false; }
    };
    const guardNavigation = (event, details) => {
      const url = event.url || details?.url || details;
      if (allowed(url) || (item.kind === 'pdf' && event.isMainFrame === false && url === 'about:blank')) return;
      event.preventDefault();
      if (item.kind === 'pdf' && item.status === 'loading') fail('PDF 预览地址无效。');
    };
    contents.on('will-navigate', guardNavigation);
    contents.on('will-frame-navigate', guardNavigation);
    contents.on('will-redirect', guardNavigation);
    contents.setWindowOpenHandler(({url})=>{
      if(current()&&!win.isDestroyed()&&/^https?:\/\//i.test(url)&& (item.kind!=='web'||allowed(url)))
        win.webContents.send('knowledge-resource:new-link',{href:url,resourceId:item.id});
      return {action:'deny'};
    });
    contents.on('page-title-updated',(_event,title)=>{if(current()){item.title=String(title||item.title).slice(0,160);notify(item);}});
    if(item.kind==='web'){
      contents.on('did-start-navigation',(details,url,isInPlace,isMainFrame)=>{
        if(!current()||!(details.isMainFrame??isMainFrame)||(details.isSameDocument??isInPlace)||!allowed(details.url||url))return;
        if(item.status==='failed'){item.status='loading';item.message='';notify(item);}
      });
      contents.on('did-navigate',(_event,url,code)=>{
        if(!current()||!allowed(url))return;
        item.url=url;
        if([401,403,407].includes(code)){
          item.status='failed';item.message='站点限制了访问或登录。';view.setVisible(false);
        }
        notify(item);
      });
      contents.on('did-navigate-in-page',(_event,url,main)=>{if(current()&&main&&allowed(url)){item.url=url;notify(item);}});
      contents.on('login',(event,_details,_authInfo,callback)=>{
        event.preventDefault();callback();
        if(current()){
          item.status='failed';item.message='此站点需要登录。';view.setVisible(false);notify(item);
        }
      });
    }
    contents.on('before-input-event',(event,input)=>{
      if(!current()||win.isDestroyed()||input.type!=='keyDown'||!(input.meta||input.control)||input.shift||input.alt)return;
      const key=input.key.toLowerCase();
      if(['[',']'].includes(key)){
        event.preventDefault();win.webContents.send('knowledge-resource:navigate-back',key===']'?1:-1);
      }else if(['k','o','n'].includes(key)){
        event.preventDefault();win.webContents.send('knowledge-resource:shortcut',key);
      }else if(item.local&&item.kind==='pdf'&&['s','p'].includes(key))event.preventDefault();
    });
    if(item.kind==='web')contents.on('did-finish-load',()=>{if(current()&&item.status!=='failed'){item.status='ready';notify(item);}});
    else contents.on('did-frame-finish-load',()=>{
      if(!current() || item.status !== 'loading')return;
      const frames=contents.mainFrame.framesInSubtree;
      // The main file and the viewer shell finish before the embedded document.
      if(frames.some(frame=>frame.url.startsWith(PDF_VIEWER)) &&
        frames.slice(1).some(frame=>isPdfDocument(frame.url, item.filePath))){
        clearTimeout(item.pdfTimeout);
        item.status='ready';notify(item);
      }
    });
    contents.on('did-fail-load',(_event,code,description,url,isMain)=>{
      if(!current()||code===-3||(!isMain && (item.kind !== 'pdf' || !allowed(url))))return;
      if(item.kind==='web'&&allowed(url))item.url=url;
      fail(item.kind === 'pdf' ? 'PDF 无法载入，请检查文件是否完整。' : description);
    });
    contents.on('render-process-gone',()=>fail('预览已停止，请重新打开或使用系统应用'));
    const target=item.kind==='web'?item.url:pathToFileURL(item.filePath).href+
      (item.local?'#toolbar=0&navpanes=0&view=FitH':item.anchor?'#'+encodeURIComponent(item.anchor):'');
    void contents.loadURL(target).catch(error=>{
      if(error.code!=='ERR_ABORTED') fail(item.kind === 'pdf' ? 'PDF 无法载入，请检查文件是否完整。' : error.message);
    });
    notify(item);
    pruneNativeViews();
  }
  function viewState(item){
    const history=item.view?.webContents.navigationHistory;
    return {id:item.id,title:item.title,url:item.url,status:item.status,message:item.message,
      canBack:Boolean(history?.canGoBack()),canForward:Boolean(history?.canGoForward())};
  }
  function snapshot(item){return {...viewState(item),success:true,key:item.key,kind:item.kind,url:item.url||item.filePath,content:item.content||'',canExternal:item.kind==='web'||item.canExternal};}
  localHandler('web-command',async(win,{id,action,href})=>{
    const item=entries.get(id);
    if(item?.kind!=='web')throw new Error('网页尚未打开。');
    if(!item.view){
      if(action==='go'){
        const target=resolveResource(href);
        if(target.kind!=='web')throw new Error('请输入网页地址。');
        item.url=target.url;
      }
      mountView(item,win);
      return snapshot(item);
    }
    const contents=item.view.webContents;
    if(action==='back'&&contents.navigationHistory.canGoBack())contents.navigationHistory.goBack();
    if(action==='forward'&&contents.navigationHistory.canGoForward())contents.navigationHistory.goForward();
    if(action==='reload'){
      item.status='loading';notify(item);contents.reload();
    }
    if(action==='go'){
      const target=resolveResource(href);
      if(target.kind!=='web')throw new Error('请输入网页地址。');
      item.url=target.url;
      item.status='loading';notify(item);
      await contents.loadURL(target.url);
    }
    return snapshot(item);
  });
  ipcMain.handle('knowledge-resource:show',(event,payload)=>{
    const win=owner(event);
    const placements = new Map((Array.isArray(payload?.views) ? payload.views.slice(0, 2) : [payload])
      .filter(entry => entries.has(entry?.id)).map(({ id, bounds }) => [id, bounds]));
    const previouslyProtected = protectedViews;
    protectedViews = new Set(placements.keys());
    const size = win.getContentBounds();
    for (const item of entries.values()) {
      if (protectedViews.has(item.id)) {
        item.lastUsed = ++nativeViewClock;
        if (item.status === 'sleeping') mountView(item, win);
      } else if (previouslyProtected.has(item.id)) item.idleSince = Date.now();
      if (!item.view) continue;
      const r = placements.get(item.id);
      if (!r || item.status === 'failed') { item.view.setVisible(false); continue; }
      const x=Math.max(0,Math.round(Number(r.x)||0)),y=Math.max(0,Math.round(Number(r.y)||0));
      const width=Math.max(0,Math.min(size.width-x,Math.round(Number(r.width)||0))),height=Math.max(0,Math.min(size.height-y,Math.round(Number(r.height)||0)));
      item.view.setBounds({x,y,width,height});
      item.view.setVisible(width>0&&height>0);
    }
    pruneNativeViews();
    return {success:true};
  });
  ipcMain.handle('knowledge-resource:external',async(event,payload)=>{try{owner(event);const item=entries.get(payload?.id);if(!item)throw new Error('页签已关闭');return await external(item);}catch(error){return {success:false,message:error.message};}});
  ipcMain.handle('knowledge-resource:close',(event,payload)=>{owner(event);close(entries.get(payload?.id));return {success:true};});
  return {bindWindow,closeAll(){clearTimeout(nativeViewTimer);for(const item of [...entries.values()])close(item);fileWatcher.closeAll();local.reset();}};
}
module.exports={destinations,resolveResource,missingReferences,registerKnowledgeResources};
