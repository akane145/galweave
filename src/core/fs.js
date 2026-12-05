// fs.js — 文件读写 / 对话框 / 进度存储
// 在 Tauri 桌面端走 Rust 命令;在普通浏览器里自动降级(读取用 FileReader、保存用下载)。

export const isTauri = () => typeof window !== 'undefined' && !!(window.__TAURI_INTERNALS__);

// 动态引入 Tauri 插件(仅桌面端存在)
async function tauriDialog(){ return import('@tauri-apps/plugin-dialog'); }
async function tauriCore(){ return import('@tauri-apps/api/core'); }

/* 浏览器端字节解码(BOM 优先 → 严格 UTF-8 → 严格 Shift-JIS → 严格 EUC-JP → 有损回退) */
export function decodeBrowserBytes(buf){
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const tryDecode = (label, slice, fatal) => {
    try {
      return new TextDecoder(label, fatal ? { fatal: true } : undefined).decode(slice);
    } catch (e) { return null; }
  };
  // BOM 优先
  if (u8.length >= 3 && u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF){
    const body = u8.subarray(3);
    const strict = tryDecode('utf-8', body, true);
    if (strict !== null) return { content: strict, encoding: 'utf-8', bom: true, lossy: false };
    return { content: new TextDecoder('utf-8').decode(body), encoding: 'utf-8', bom: true, lossy: true };
  }
  if (u8.length >= 2 && u8[0] === 0xFF && u8[1] === 0xFE){
    const body = u8.subarray(2);
    const strict = tryDecode('utf-16le', body, true);
    if (strict !== null) return { content: strict, encoding: 'utf-16le', bom: true, lossy: false };
    return { content: new TextDecoder('utf-16le').decode(body), encoding: 'utf-16le', bom: true, lossy: true };
  }
  if (u8.length >= 2 && u8[0] === 0xFE && u8[1] === 0xFF){
    const body = u8.subarray(2);
    const strict = tryDecode('utf-16be', body, true);
    if (strict !== null) return { content: strict, encoding: 'utf-16be', bom: true, lossy: false };
    return { content: new TextDecoder('utf-16be').decode(body), encoding: 'utf-16be', bom: true, lossy: true };
  }
  // 严格 UTF-8
  const strictUtf8 = tryDecode('utf-8', u8, true);
  if (strictUtf8 !== null) return { content: strictUtf8, encoding: 'utf-8', bom: false, lossy: false };
  // 严格 Shift-JIS
  const strictSjis = tryDecode('shift_jis', u8, true);
  if (strictSjis !== null) return { content: strictSjis, encoding: 'shift-jis', bom: false, lossy: false };
  // 严格 EUC-JP
  const strictEuc = tryDecode('euc-jp', u8, true);
  if (strictEuc !== null) return { content: strictEuc, encoding: 'euc-jp', bom: false, lossy: false };
  // 兜底有损解码（标记 lossy: true 阻止静默原地覆写）
  const lossySjis = tryDecode('shift_jis', u8, false);
  if (lossySjis !== null) return { content: lossySjis, encoding: 'shift-jis', bom: false, lossy: true };
  return { content: new TextDecoder('utf-8').decode(u8), encoding: 'utf-8', bom: false, lossy: true };
}

// 兼容导出占位（不再作为多文档隐式全局回退句柄，防止保存 A 串写 B）
let browserFileHandle = null;
export function setBrowserFileHandle(h){ browserFileHandle = h || null; }
export function getBrowserFileHandle(){ return browserFileHandle; }

function normalizeIpcStat(s){
  if (!s || typeof s !== 'object') return null;
  const mtimeMs = typeof s.mtimeMs === 'number' ? s.mtimeMs : (typeof s.mtime_ms === 'number' ? s.mtime_ms : 0);
  return { ...s, mtimeMs };
}

/**
 * 读取文件 → { content: string, path: string|null, encoding: string, lossy?: boolean, bom?: boolean, stat?: object }
 * Tauri: invoke read_file(自动检测编码转 UTF-8 并带回同源指纹)；浏览器: ArrayBuffer + 严格编码检测。
 *
 * @param {{path:string, encoding?:string}} file encoding 非空时**强制按该编码解码**
 *        （自动检测猜错时由用户手动纠正 —— 检测只能猜，用户知道真相）。
 */
export async function readFileSource(file){
  if (isTauri()){
    const { invoke } = await tauriCore();
    try {
      const res = await invoke('read_file', { path: file.path, encoding: file.encoding || null });
      return { ...res, path: file.path, stat: normalizeIpcStat(res.stat) };
    } catch (e){
      throw new Error('读取文件失败: ' + e);
    }
  }
  // 浏览器降级: file 是 File 对象,读字节后检测编码
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const r = decodeBrowserBytes(reader.result);
      resolve({ content: r.content, path: null, encoding: r.encoding, bom: !!r.bom, lossy: !!r.lossy });
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(file);
  });
}

function encodeBrowserUtf8Payload(content, withBom){
  const body = new TextEncoder().encode(String(content ?? ''));
  if (!withBom) return body;
  const out = new Uint8Array(body.length + 3);
  out[0] = 0xEF; out[1] = 0xBB; out[2] = 0xBF;
  out.set(body, 3);
  return out;
}

/**
 * 写出文件(浏览器端): 仅当显式传入 opts.handle 时写回该句柄，绝不回退模块级全局句柄；
 * 否则另存为；都不行则下载。
 * 返回 { saved: boolean, savedAs?: boolean, downloaded?: boolean, cancelled?: boolean }
 */
export async function writeBrowserFile(content, displayName, opts = {}){
  if (isTauri()) throw new Error('桌面端请走 writeFileSource');
  const payload = opts?.bom ? encodeBrowserUtf8Payload(content, true) : String(content ?? '');
  // 1) 仅写回调用方显式传入的文档句柄
  const targetHandle = opts && opts.handle && typeof opts.handle.createWritable === 'function' ? opts.handle : null;
  if (targetHandle){
    const w = await targetHandle.createWritable();
    await w.write(payload);
    await w.close();
    return { saved: true };
  }
  // 2) 另存为
  if (window.showSaveFilePicker){
    try {
      const h = await window.showSaveFilePicker({
        suggestedName: displayName || '译文.txt',
        types: [{ description: '文本文件', accept: { 'text/plain': ['.txt'] } }]
      });
      const w = await h.createWritable();
      await w.write(payload);
      await w.close();
      return { saved: false, savedAs: true, handle: h };
    } catch (e){
      if (e && e.name === 'AbortError') return { saved: false, cancelled: true };
    }
  }
  // 3) 下载
  downloadText(payload, displayName || '译文.txt');
  return { saved: false, downloaded: true };
}

/** 选择并打开文件(浏览器端,Chrome/Edge 优先拿句柄)。返回 { file, name, handle } / { cancelled: true } / null(不支持API)。 */
export async function pickBrowserFile(){
  if (window.showOpenFilePicker){
    try {
      const [h] = await window.showOpenFilePicker({
        types: [{ description: '文本文件', accept: { 'text/plain': ['.txt', '.ks', '.rpy'] } }],
        multiple: false
      });
      const f = await h.getFile();
      return { file: f, name: f.name, handle: h };
    } catch (e){
      if (e && e.name === 'AbortError') return { cancelled: true };
      throw e;
    }
  }
  return null;
}

/** 选择文件夹(浏览器端,showDirectoryPicker)。返回目录句柄或 null(取消)。 */
export async function pickBrowserDir(){
  if (!window.showDirectoryPicker) throw new Error('当前浏览器不支持文件夹浏览,请使用 Chrome 或 Edge。仍可用「导入文本」逐个打开。');
  try {
    return await window.showDirectoryPicker();
  } catch (e){
    if (e && e.name === 'AbortError') return null;
    throw e;
  }
}

/** 递归列出浏览器目录句柄 → 扁平 [{ name, relPath, kind, depth, handle }](目录在前,名称→扩展名排序)。 */
export async function listBrowserDir(dirHandle, depth, out, prefix = ''){
  out = out || [];
  depth = depth || 0;
  if (depth > 40) return out;
  const entries = [];
  for await (const [name, handle] of dirHandle.entries()) entries.push({ name, handle });
  const extOf = n => { const i = n.lastIndexOf('.'); return i >= 0 ? n.slice(i + 1).toLowerCase() : ''; };
  entries.sort((a, b) => {
    const ad = a.handle.kind === 'directory', bd = b.handle.kind === 'directory';
    if (ad !== bd) return ad ? -1 : 1;
    const nc = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    if (nc !== 0) return nc;
    return extOf(a.name).localeCompare(extOf(b.name));
  });
  for (const { name, handle } of entries){
    if (handle.kind === 'directory' && name === '.galweave') continue;
    const relPath = prefix ? `${prefix}/${name}` : name;
    out.push({ name, relPath, kind: handle.kind === 'directory' ? 'directory' : 'file', depth, handle });
    if (handle.kind === 'directory') await listBrowserDir(handle, depth + 1, out, relPath);
  }
  return out;
}

/**
 * 写出文件。Tauri: 原子写(同目录临时文件+替换)+可选编码; 浏览器: 下载。
 * @param {string} path
 * @param {string} content
 * @param {string} [displayName]
 * @param {{encoding?:string, allowLossy?:boolean, noBackup?:boolean}} [opts]
 * @returns {Promise<object>} Tauri 端返回 Rust WriteResult
 *          { atomic, atomicReason, encoding, backup, backupError }
 */
export async function writeFileSource(path, content, displayName, opts){
  if (isTauri()){
    const { invoke } = await tauriCore();
    try {
      const res = await invoke('write_file', { path, content, opts: opts || {} });
      return res && typeof res === 'object' ? { ...res, stat: normalizeIpcStat(res.stat) } : res;
    } catch (e){
      // 目标编码表示不了的字符或外部冲突会被 Rust 侧拒绝，原样透传给调用方处理
      throw new Error('保存失败: ' + e);
    }
  }
  downloadText(content, displayName || '译文.txt');
  return { saved: false, downloaded: true, path: null };
}

/**
 * 取文件指纹（桌面版；浏览器返回 null）。
 * 用于「保存前检测外部修改」—— 打开时记一份，写盘前再取一份比对。
 * 失败返回 null（拿不到就不阻断保存，只是无从比较）。
 */
export async function fileStat(path){
  if (!isTauri() || !path) return null;
  try {
    const { invoke } = await tauriCore();
    return normalizeIpcStat(await invoke('file_stat', { path }));
  } catch (e) { return null; }
}

/**
 * 轻量只读文件元数据（桌面版不读正文，大文件快速校验用；浏览器返回 null）。
 */
export async function fileMeta(path){
  if (!isTauri() || !path) return null;
  try {
    const { invoke } = await tauriCore();
    return normalizeIpcStat(await invoke('file_meta', { path }));
  } catch (e) { return null; }
}

/** 列出目录 → 扁平文件树数组 [{ name, path, kind, depth }] */
export async function listDirTree(dirPath){
  if (!isTauri()) throw new Error('文件夹浏览需要桌面版(或使用「导入文本」逐个打开)');
  const { invoke } = await tauriCore();
  return invoke('list_dir', { path: dirPath });
}

/** 读取任意路径文本(JSON 导入等用)。 */
export async function readTextFileSource(path){
  const res = await readFileSource({ path });
  return res.content;
}

/** 写任意路径文本(项目术语表等用;走 write_file 命令)。浏览器模式抛错。
 *  opts 可选：{ encoding, allowLossy, noBackup }（内部数据文件一律 UTF-8，无需指定）。 */
export async function writeTextFileSource(path, content, opts){
  if (isTauri()){
    const { invoke } = await tauriCore();
    return await invoke('write_file', { path, content, opts: opts || {} });
  }
  throw new Error('浏览器模式不支持直接写文件');
}

/** 读文件为 base64(Tauri 端;背景图片/MDX 词典等二进制)。浏览器模式抛错。 */
export async function readFileB64(path){
  if (isTauri()){
    const { invoke } = await tauriCore();
    return await invoke('read_file_b64', { path });
  }
  throw new Error('浏览器模式请使用 FileReader 读文件');
}

/** base64 字符串 → ArrayBuffer(纯函数,可单测);用于解码 readFileB64 的结果 */
export function base64ToArrayBuffer(b64){
  const bin = atob(String(b64 || ''));
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf.buffer;
}

/* ---------------- 软件目录数据文件(与 exe 同目录,便携) ---------------- */

/** 读取软件目录(与 exe 同目录)下的数据文件;不存在返回 null;浏览器降级返回 null。 */
export async function readAppFile(name){
  if (isTauri()){
    const { invoke } = await tauriCore();
    const r = await invoke('read_app_file', { name });
    return r === null || r === undefined ? null : r;
  }
  return null;
}

/** 写入软件目录下的数据文件;浏览器降级抛错(由调用方回退 localStorage)。 */
export async function writeAppFile(name, content){
  if (isTauri()){
    const { invoke } = await tauriCore();
    await invoke('write_app_file', { name, content });
    return;
  }
  throw new Error('浏览器模式不支持写入软件目录');
}

/** 选择要打开的文件。返回 { path, name } 或 null(取消)。filters 可选: [{name, extensions}] */
export async function openFileDialog(filters){
  if (isTauri()){
    const { open } = await tauriDialog();
    const res = await open({ multiple: false, filters: filters || [{ name: '文本文件', extensions: ['txt', 'ks', 'rpy'] }] });
    if (res === null) return null;
    return { path: res, name: res.split(/[\\/]/).pop() || res };
  }
  return null; // 浏览器走 <input type=file>
}

/**
 * 选择多个文件。返回 [{ path, name }](取消或浏览器端返回 [])。
 * 浏览器端没有等价的一次多选原生对话框,调用方走 <input type=file multiple>。
 */
export async function openFilesDialog(filters){
  if (isTauri()){
    const { open } = await tauriDialog();
    const res = await open({ multiple: true, filters: filters || [{ name: '文本文件', extensions: ['txt', 'ks', 'rpy'] }] });
    if (!res) return [];
    const list = Array.isArray(res) ? res : [res];
    return list
      .filter(Boolean)
      .map(p => ({ path: String(p), name: String(p).split(/[\\/]/).pop() || String(p) }));
  }
  return [];
}

/** 选择文件夹。返回路径或 null(取消)。 */
export async function pickDirDialog(){  if (isTauri()){
    const { open } = await tauriDialog();
    const res = await open({ directory: true });
    return res || null;
  }
  return null;
}

/** 程序(exe)所在目录。Tauri 端返回真实路径;浏览器端返回 null。 */
export async function getAppDir(){
  if (!isTauri()) return null;
  try {
    const { invoke } = await tauriCore();
    return await invoke('app_dir');
  } catch (e) { return null; }
}

/** 另存为对话框。返回 { path, name } 或 null(取消)。defaultDir 指定默认目录;
 *  filters 可选,形如 [{ name, extensions }],默认 txt/json/rpy。 */
export async function saveFileDialog(suggestedName, defaultDir, filters){
  if (isTauri()){
    const { save } = await tauriDialog();
    const name = suggestedName || '译文.txt';
    const def = defaultDir ? String(defaultDir).replace(/[\\/]+$/, '') + '\\' + name : name;
    const res = await save({ defaultPath: def, filters: filters || [{ name: '文本文件', extensions: ['txt', 'json', 'rpy'] }] });
    if (res === null) return null;
    return { path: res, name: res.split(/[\\/]/).pop() || res };
  }
  return null;
}

/** 保存文本并让用户选择路径。
 *  Tauri: 原生另存为对话框(默认目录 defaultDir,通常是 exe 所在文件夹);
 *  浏览器: 优先 File System Access API 的保存选择器,不支持时降级为直接下载。
 *  writeOpts 可选透传编码选项：{ encoding, allowLossy, bom }。 */
export async function downloadTextWithDialog(content, name, defaultDir, writeOpts){
  if (isTauri()){
    const res = await saveFileDialog(name, defaultDir);
    if (!res) return { saved: false, cancelled: true };
    await writeTextFileSource(res.path, content, writeOpts);
    return { saved: true, path: res.path };
  }
  const bomWanted = !!(writeOpts?.bom || writeOpts?.encoding === 'utf-8-bom');
  const payload = bomWanted ? encodeBrowserUtf8Payload(content, true) : String(content ?? '');
  if (window.showSaveFilePicker && !writeOpts?.forceDownload){
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: name,
        types: [{ description: '文本文件', accept: { 'text/plain': ['.txt', '.json', '.rpy'] } }],
      });
      if (writeOpts?.forbidHandle && typeof handle.isSameEntry === 'function') {
        if (await handle.isSameEntry(writeOpts.forbidHandle)) {
          throw new Error('FORBID_SAME_HANDLE: 导出副本不能直接覆盖当前原文件，请另选文件名');
        }
      }
      const w = await handle.createWritable();
      await w.write(payload);
      await w.close();
      return { saved: true };
    } catch (e){
      if (e && e.name === 'AbortError') return { saved: false, cancelled: true };
      if (String(e?.message || '').includes('FORBID_SAME_HANDLE')) {
        throw new Error('导出副本不能直接覆盖当前原文件，请另选文件名');
      }
      // 其他异常(如环境不支持)降级为普通下载
    }
  }
  downloadText(payload, name);
  return { saved: false, downloaded: true };
}

/** 下载(浏览器降级)。 */
export function downloadText(content, name){
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ---------------- 翻译进度持久化 ----------------
 * 桌面端: 优先写 <源目录>/.galweave/<文件名>.progress.json —— 源文件目录下的 .galweave 子文件夹,
 *         避免在项目目录里堆一堆辅助文件;随时可备份/查看/手动恢复。
 *         旧版本(同目录 <源文件>.progress.json)自动迁移: 读到旧文件后搬到新位置。
 *         源文件目录只读/写失败时自动降级 IndexedDB;浏览器端直接走 IndexedDB。
 * 数据结构: { version: 1, updatedAt, paras: [{ orig, translation, nameTr }] }
 */

const LS_KEY = 'galtrans_progress_v1';
const DB_NAME = 'galtrans_progress';
const STORE = 'states';
const PROGRESS_SUFFIX = '.progress.json';

/** 是否绝对路径(桌面端按完整路径存进度文件;浏览器端只有文件名)。 */
export function isAbsPath(p){
  return typeof p === 'string' && (/^[A-Za-z]:[\\/]/.test(p) || /^[\\/]/.test(p));
}

/** 绝对路径的源文件目录(纯字符串切分,兼容 / 与 \) */
function dirOf(path){
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return i > 0 ? path.slice(0, i) : '';
}
function basenameOf(path){
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  return i >= 0 ? path.slice(i + 1) : path;
}

/** 新位置: <源目录>/.galweave/<文件名>.progress.json */
function progressFilePath(key){ return dirOf(key) + '/.galweave/' + basenameOf(key) + PROGRESS_SUFFIX; }
/** 旧位置(同目录,迁移用) */
function legacyProgressFilePath(key){ return key + PROGRESS_SUFFIX; }
/** 进度文件路径(供 UI 显示;纯拼接,不含 I/O) */
export function progressPathDisplay(sourcePath){ return dirOf(sourcePath) + '/.galweave/' + basenameOf(sourcePath) + PROGRESS_SUFFIX; }

function normalizeParas(paras){
  // src 是"译文来源"归因（mt/tm/human），供进度统计面板估算机翻占比。
  // v2 可选保留稳定行身份与磁盘基准（offlineKey / id / occ / srcName / offlineKind / baseTrans / baseNameTr），缺失时保持 v1 兼容。
  return paras.map(p => {
    const out = { orig: p.orig, translation: p.translation || '', nameTr: p.nameTr || '', src: p.src || '' };
    if (p.offlineKey !== undefined && p.offlineKey !== ''){
      out.offlineKey = p.offlineKey;
      out.srcName = String(p.name || '');
      if (p.offlineKind) out.offlineKind = String(p.offlineKind);
    } else if (p.name) {
      out.srcName = String(p.name);
    }
    if (p.id !== undefined && p.id !== '') out.id = p.id;
    if (Number.isInteger(p.occ)) out.occ = p.occ;
    if (typeof p.baseTrans === 'string') out.baseTrans = p.baseTrans;
    if (typeof p.baseNameTr === 'string') out.baseNameTr = p.baseNameTr;
    return out;
  });
}

// 桌面端: 读 .galweave/<name>.progress.json;旧位置回退 + 自动迁移;不存在/损坏返回 undefined
async function readJsonObject(path){
  try {
    const data = JSON.parse(await readTextFileSource(path));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch { return null; }
}

async function readProgressFile(path){
  const data = await readJsonObject(path);
  return Array.isArray(data?.paras) ? data : undefined;
}

async function fileSavedState(key){
  if (!isTauri() || !isAbsPath(key)) return undefined;
  // 新位置
  let data = await readProgressFile(progressFilePath(key));
  if (data) return data;
  // 旧位置回退: 仅当新位置写入成功且可读回验证后，才删除旧副本（防止迁移写失败丢唯一副本）
  const legacy = legacyProgressFilePath(key);
  data = await readProgressFile(legacy);
  if (data){
    let migrated = false;
    try {
      await writeTextFileSource(progressFilePath(key), JSON.stringify({ version: 1, updatedAt: data.updatedAt, paras: data.paras }, null, 2));
      const verify = await readProgressFile(progressFilePath(key));
      if (verify && Array.isArray(verify.paras) && verify.paras.length === data.paras.length){
        migrated = true;
      }
    } catch (e) { migrated = false; }
    if (migrated){
      try {
        const { invoke } = await tauriCore();
        await invoke('remove_file', { path: legacy });
      } catch (e) { /* 删除旧副本失败不丢数据 */ }
    }
    return data;
  }
  return undefined;
}

// 桌面端: 写 .galweave/<name>.progress.json;写失败返回 false(调用方降级 IndexedDB)
async function fileSaveState(key, paras){
  if (!isTauri() || !isAbsPath(key)) return false;
  try {
    const norm = normalizeParas(paras);
    const hasV2 = norm.some(p => p.baseTrans !== undefined || p.baseNameTr !== undefined);
    const now = Date.now();
    await writeTextFileSource(progressFilePath(key), JSON.stringify({
      version: hasV2 ? 2 : 1,
      updatedAt: new Date(now).toISOString(),
      updatedMs: now,
      paras: norm
    }, null, 2));
    return true;
  } catch (e) { return false; }
}

// 桌面端: 删除新位置 + 旧位置;失败返回 false
async function fileRemoveState(key){
  if (!isTauri() || !isAbsPath(key)) return false;
  try {
    const { invoke } = await tauriCore();
    await invoke('remove_file', { path: progressFilePath(key) });
    await invoke('remove_file', { path: legacyProgressFilePath(key) });
    return true;
  } catch (e) { return false; }
}

function idbOpen(readOnly = false){
  return new Promise((resolve, reject) => {
    const indexedDB = globalThis.indexedDB ?? globalThis.window?.indexedDB;
    if (!indexedDB){ reject(new Error('no indexedDB')); return; }
    const req = readOnly ? indexedDB.open(DB_NAME) : indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (readOnly){
        req.transaction.abort();
        return;
      }
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key, readOnly = false){
  let db;
  try {
    db = await idbOpen(readOnly);
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch (e) { return undefined; }
  finally { if (readOnly) db?.close(); }
}

async function idbPut(key, val){
  try {
    const db = await idbOpen();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(val, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch (e) { return false; }
}

async function idbDel(key){
  try {
    const db = await idbOpen();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    return true;
  } catch (e) { return false; }
}

function removeLegacyLocalProgress(name){
  try {
    if (typeof localStorage === 'undefined') return true;
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return true;
    const o = JSON.parse(raw);
    if (o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, name)){
      delete o[name];
      localStorage.setItem(LS_KEY, JSON.stringify(o));
    }
    return true;
  } catch (e) { return false; }
}

function savedStateTimestamp(s){
  if (!s || typeof s !== 'object') return 0;
  if (Number.isFinite(s.updatedMs)) return s.updatedMs;
  if (typeof s.updatedAt === 'string'){
    const parsed = Date.parse(s.updatedAt);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

/** Read progress for scanning without migrating sidecars or creating an IndexedDB store. */
export async function readSavedStateReadOnly(key){
  if (!key) return null;
  let file = null;
  if (isTauri() && isAbsPath(key)){
    const modern = await readProgressFile(progressFilePath(key));
    if (modern) file = { data: modern, source: 'modern' };
    else {
      const legacy = await readProgressFile(legacyProgressFilePath(key));
      if (legacy) file = { data: legacy, source: 'legacy' };
    }
  }
  // The desktop writer also falls back to IndexedDB when the source directory is read-only.
  const data = await idbGet(key, true);
  if (Array.isArray(data?.paras) && (!file || savedStateTimestamp(data) > savedStateTimestamp(file.data))){
    return { data, source: 'idb' };
  }
  return file;
}

/** Read proof state without migrating a legacy desktop sidecar. */
export async function readProofStateReadOnly(key){
  if (!key) return null;
  if (isTauri() && isAbsPath(key)){
    const modern = galweavePath(key, basenameOf(key) + '.proof.json');
    return await readJsonObject(modern) || await readJsonObject(key + '.proof.json');
  }
  const prefix = key.startsWith('record:') ? 'record-proof:' : 'proof:';
  const data = await idbGet(prefix + key, true);
  return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
}

export async function savedState(name){
  // 桌面端同时检查磁盘进度文件与 IndexedDB（目录只读时自动保存会降级到 IndexedDB），两份并存时择新返回
  const [f, v] = await Promise.all([fileSavedState(name), idbGet(name)]);
  const fileValid = !!(f && Array.isArray(f.paras));
  const idbValid = !!(v && Array.isArray(v.paras));
  if (fileValid && idbValid){
    return savedStateTimestamp(v) > savedStateTimestamp(f) ? v : f;
  }
  if (fileValid) return f;
  if (idbValid) return v;
  // 兼容旧版 localStorage 进度：**只读**兜底，当前版本已不再写入此键。
  try {
    const o = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
    return o[name];
  } catch (e) { return undefined; }
}
export async function saveState(name, paras){
  const ok = await fileSaveState(name, paras);
  if (ok) return { ok: true, storage: 'file' };
  const norm = normalizeParas(paras);
  const hasV2 = norm.some(p => p.baseTrans !== undefined || p.baseNameTr !== undefined);
  const now = Date.now();
  const idbOk = await idbPut(name, {
    version: hasV2 ? 2 : 1,
    updatedAt: new Date(now).toISOString(),
    updatedMs: now,
    paras: norm,
  });
  return { ok: idbOk, storage: idbOk ? 'idb' : 'none' };
}
export async function removeSavedState(name){
  let ok = true;
  if (isTauri() && isAbsPath(name)){
    const fileOk = await fileRemoveState(name);
    if (!fileOk) ok = false;
  }
  // 同步清理可能残留的 IndexedDB 与旧版 localStorage 副本，避免删完又从回退槽复活
  const idbOk = await idbDel(name);
  if (!isTauri() && !idbOk && typeof window !== 'undefined' && window.indexedDB) ok = false;
  const lsOk = removeLegacyLocalProgress(name);
  if (!lsOk) ok = false;
  return ok;
}

/* 校对数据(浏览器版): IndexedDB,键 'proof:<文件名>' */
export async function proofState(name){
  return await idbGet('proof:' + name);
}
export async function saveProofState(name, data){
  await idbPut('proof:' + name, data);
}
export async function removeProofState(name){
  await idbDel('proof:' + name);
}

/* ---------------- 通用键值 + 文件删除（翻译记忆 / 历史快照用） ---------------- */

/** 通用读（浏览器版 IndexedDB；桌面版走文件接口，不用这个） */
export async function kvGet(key){ return await idbGet(key); }
/** 通用写（返回真实写入结果） */
export async function kvPut(key, val){ return await idbPut(key, val); }
/** 通用删 */
export async function kvDel(key){ await idbDel(key); }

/**
 * 删除任意路径的文件（桌面版走 Rust remove_file 命令）。
 * 浏览器版返回 false —— 调用方据此降级（如历史快照改用 IndexedDB）。
 */
export async function removeFile(path){
  if (!isTauri() || !path) return false;
  try {
    const { invoke } = await tauriCore();
    await invoke('remove_file', { path });
    return true;
  } catch (e) { return false; }
}

/**
 * 读取某源文件所在目录下 `.galweave/` 里的数据文件。
 * 例：tmPathDisplay('C:/game/story.ks') → 'C:/game/.galweave/tm.json'
 * 纯字符串拼接，不做 I/O；供 UI 显示与调用方拼路径。
 */
export function galweavePath(sourcePath, fileName, { directory = false } = {}){
  if (!isAbsPath(sourcePath)) return '';
  const dir = directory ? sourcePath.replace(/[\\/]+$/, '') : dirOf(sourcePath);
  return dir + '/.galweave/' + fileName;
}

/** 读 `.galweave/<fileName>`（桌面版）；失败/不存在返回 null */
export async function readGalweaveFile(sourcePath, fileName, opts){
  const p = galweavePath(sourcePath, fileName, opts);
  if (!p) return null;
  try { return await readTextFileSource(p); } catch (e) { return null; }
}

/** 写 `.galweave/<fileName>`（桌面版）；失败返回 false。
 *  一律 noBackup：这些文件本身就在 `.galweave/` 下，再备份会套出
 *  `.galweave/.galweave/*.bak`；历史快照与进度文件本身已是它们的备份。 */
export async function writeGalweaveFile(sourcePath, fileName, content, opts){
  const p = galweavePath(sourcePath, fileName, opts);
  if (!p) return false;
  try { await writeTextFileSource(p, content, { noBackup: true }); return true; } catch (e) { return false; }
}
