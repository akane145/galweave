// workers-client.js — Worker 调度器(主线程侧)
// 为 search/recognize 两个 worker 提供统一调用接口;
// 生产/测试都能用(node 下 useRealWorker=false 走同步 in-process 处理器)。

let searchW = null, recogW = null;
let searchBroken = false, recogBroken = false;
let nextId = 1;
const pending = new Map(); // id -> { which, resolve, reject }
let fallbackShadow = [];

function rejectPending(which, err){
  for (const [id, entry] of pending.entries()){
    if (!which || entry.which === which){
      pending.delete(id);
      entry.reject(err);
    }
  }
}

function attachWorkerHandlers(worker, which){
  worker.addEventListener('message', (e) => {
    const m = e.data;
    const p = m && pending.get(m.id);
    if (p){
      pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error));
      else p.resolve(m.result);
    }
  });
  const onFail = (e) => {
    const msg = (e && e.message) || `${which} worker 加载或通信失败`;
    if (which === 'search'){
      if (searchW === worker){ try { searchW.terminate(); } catch {} searchW = null; }
      searchBroken = true;
    } else {
      if (recogW === worker){ try { recogW.terminate(); } catch {} recogW = null; }
      recogBroken = true;
    }
    rejectPending(which, new Error(msg));
  };
  worker.addEventListener('error', onFail);
  worker.addEventListener('messageerror', onFail);
}

function isFileProtocol(){
  return typeof location !== 'undefined' && location?.protocol === 'file:';
}

function ensureSearch(){
  if (searchBroken || isFileProtocol()) return null;
  if (searchW) return searchW;
  // 浏览器:构造真正的 Worker(vite 支持 new Worker(new URL(...)))
  // 单文件 HTML(file:// 协议)下独立 worker 文件无法加载,直接走 in-process 同步降级。
  if (typeof Worker !== 'undefined' && typeof window !== 'undefined'){
    try {
      searchW = new Worker(new URL('./workers/search.worker.js', import.meta.url), { type: 'module' });
      attachWorkerHandlers(searchW, 'search');
      return searchW;
    } catch (e){
      console.warn('[workers] search worker 创建失败,降级为同步:', e.message);
      searchBroken = true;
      return null;
    }
  }
  return null;
}

function ensureRecog(){
  if (recogBroken || isFileProtocol()) return null;
  if (recogW) return recogW;
  if (typeof Worker !== 'undefined' && typeof window !== 'undefined'){
    try {
      recogW = new Worker(new URL('./workers/recognize.worker.js', import.meta.url), { type: 'module' });
      attachWorkerHandlers(recogW, 'recog');
      return recogW;
    } catch (e){
      console.warn('[workers] recognize worker 创建失败,降级为同步:', e.message);
      recogBroken = true;
      return null;
    }
  }
  return null;
}

async function callInProcess(which, payload){
  const mod = which === 'search'
    ? await import('./workers/search.worker.js')
    : await import('./workers/recognize.worker.js');
  if (which === 'search' && Array.isArray(payload.paras)){
    mod.handleMessage({ type: 'sync', delta: { full: snapshotParas(payload.paras) } });
  } else if (which === 'search' && fallbackShadow.length){
    mod.handleMessage({ type: 'sync', delta: { full: fallbackShadow } });
  }
  return mod.handleMessage(payload);
}

async function callWorker(which, payload){
  const w = which === 'search' ? ensureSearch() : ensureRecog();
  if (!w) return callInProcess(which, payload);
  const id = nextId++;
  try {
    return await new Promise((resolve, reject) => {
      pending.set(id, { which, resolve, reject });
      w.postMessage({ id, payload });
    });
  } catch (err){
    // Worker 构造成功但异步加载失败（如单独分发 dist-single/index.html 缺失伴随脚本）时，首次请求立即无感回退
    if ((which === 'search' && searchBroken) || (which === 'recog' && recogBroken)){
      return callInProcess(which, payload);
    }
    throw err;
  }
}

function snapshotParas(list){
  return (Array.isArray(list) ? list : []).map(p => ({
    content: p.content, translation: p.translation, nameTr: p.nameTr,
    isName: !!p.isName, hasNameSlot: p.hasNameSlot, readOnly: !!p.readOnly, id: p.id || '',
  }));
}

export async function searchComputeMatches(paras, q, scope, cs){
  return callWorker('search', { type: 'computeMatches', paras: Array.isArray(paras) ? paras : undefined, q, scope, cs });
}
export async function searchCountMatches(q, scope, cs){
  return callWorker('search', { type: 'countMatches', q, scope, cs });
}
export async function searchReplaceAll(q, rep, scope, cs){
  return callWorker('search', { type: 'replaceAllInParas', q, rep, scope, cs });
}
export async function searchJumpToIndex(v){
  return callWorker('search', { type: 'jumpToIndex', v });
}
export async function recogDetect(text, file){
  return callWorker('recog', { type: 'detect', text, file });
}
export async function rankFormats(text, userRules = []){
  // Svelte state can contain proxies, which structured clone rejects.
  return callWorker('recog', { type: 'rankFormats', text, userRules: JSON.parse(JSON.stringify(userRules)) });
}
export async function recogCanonicalize(profile){
  return callWorker('recog', { type: 'canonicalize', profile });
}
export async function recogRestore(profile, canonicalText){
  return callWorker('recog', { type: 'restore', profile, canonicalText });
}
export async function recogAnalyzeWithParsers(text, config, label){
  return callWorker('recog', { type: 'analyzeWithParsers', text, config, label });
}

/** 用 paras 影子副本同步给 search worker(打开文件时全量,编辑时发 delta) */
export function syncSearchShadow(delta){
  if (delta?.full){
    const snapshot = snapshotParas(delta.full);
    fallbackShadow = snapshot;
    const w = ensureSearch();
    if (w) w.postMessage({ type: 'sync', delta: { full: snapshot } });
    return;
  }
  const safe = { changes: [] };
  for (const c of (delta?.changes || [])){
    safe.changes.push({ i: c.i, translation: c.translation, nameTr: c.nameTr });
    if (fallbackShadow[c.i]){
      if ('translation' in c) fallbackShadow[c.i].translation = c.translation;
      if ('nameTr' in c) fallbackShadow[c.i].nameTr = c.nameTr;
    }
  }
  const w = ensureSearch();
  if (w) w.postMessage({ type: 'sync', delta: safe });
}

export function _dispose(){
  if (searchW){ searchW.terminate(); searchW = null; }
  if (recogW){ recogW.terminate(); recogW = null; }
  searchBroken = false;
  recogBroken = false;
  fallbackShadow = [];
  rejectPending(null, new Error('Worker 已销毁'));
}
