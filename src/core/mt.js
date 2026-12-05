// mt.js — 机器翻译 Provider 框架(双引擎架构)
//  通用大模型接口(llm): OpenAI 兼容,可自定义地址/Key/模型/提示词/采样参数,支持流式与多轮上下文。
//  Sakura 本地(sakura): 专用离线翻译模型,按模型名自动识别提示词版本(v0.9/v0.10/v1.0/v1.5/GalTransl/Hy-MT2/Index-Translate)。
//  llama.cpp 兼容: 两引擎都直连 llama.cpp 的 OpenAI 兼容端点 /v1/chat/completions(默认 127.0.0.1:8080);
//  Sakura 保留 /completion 回退(旧 llama.cpp server)。
// Provider 接口: { id, name, isConfigured(), translate(text, glossary, onChunk?), translateBatch(texts, glossary?) }

import { loadSettings, saveSettings } from './settings.js';
import { maskProtectedTokens, restoreProtectedTokens, tokenizeInline } from './universal-parser.js';

export async function getMTSettings(){
  const s = await loadSettings();
  return s.mt || {};
}

export async function saveMTSettings(mt){
  const s = await loadSettings();
  s.mt = mt;
  await saveSettings(s);
}

/* ---------------- Provider 注册表 ---------------- */

const providers = [];

export function registerProvider(p){
  providers.push(p);
}
export function getProviders(){ return providers.slice(); }

export function getProvider(id){
  return providers.find(p => p.id === id) || null;
}

/* ---------------- 空 Provider(默认,未配置) ---------------- */

const NotConfiguredProvider = {
  id: 'none',
  name: '未配置',
  isConfigured(){ return false; },
  async translate(){
    throw new Error('尚未配置机器翻译服务。请在「⚙ 机翻配置」中配置。');
  },
  async translateBatch(){
    throw new Error('尚未配置机器翻译服务。请在「⚙ 机翻配置」中配置。');
  }
};

registerProvider(NotConfiguredProvider);

/* ============================================================
   共享 LLM 传输层(OpenAI 兼容 chat/completions + llama.cpp 兼容)
   ============================================================ */

/**
 * 请求超时（毫秒）。**覆盖从发起到正文读完的整个过程**，不只是响应头。
 *
 * 90 秒的由来：本地 Sakura 冷启动要加载模型，7B 模型首次推理常常 30–60 秒；
 * 定太短会把正常的冷启动判成失败。云端接口正常远快于此，这个值相当于兜底。
 * 慢机器/长文本可在机翻配置里调大（存 `mt.providers.*.timeoutMs`）。
 */
export const MT_TIMEOUT_DEFAULT = 90000;
export const MT_TIMEOUT_MIN = 5000;
export const MT_TIMEOUT_MAX = 600000;

/** 归一化超时（毫秒）。非法值回退默认，其余钳到 5–600 秒 */
export function normalizeTimeoutMs(n){
  if (n === null || n === undefined || n === '') return MT_TIMEOUT_DEFAULT;
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return MT_TIMEOUT_DEFAULT;
  return Math.min(MT_TIMEOUT_MAX, Math.max(MT_TIMEOUT_MIN, Math.round(v)));
}

/* ============================================================
   API 类型识别、多 Key 轮询、自定义参数与思考过程剥离（对齐 LunaTranslator）
   ============================================================ */

/**
 * 根据接口地址自动识别协议类型。
 * @returns {'gemini'|'claude'|'azure'|'deepseek'|'aliyuncs'|'openai'}
 */
export function detectApiType(baseUrl){
  const url = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!url) return 'openai';
  if (url.includes('generativelanguage.googleapis.com') || /\/v1beta(?:\/models)?$/i.test(url)) return 'gemini';
  if (url.includes('api.anthropic.com') || /\/v1\/messages$/i.test(url)) return 'claude';
  if (url.includes('openai.azure.com/openai/deployments/')) return 'azure';
  if (url.includes('api.deepseek.com')) return 'deepseek';
  if (url.includes('dashscope.aliyuncs.com/compatible-mode')) return 'aliyuncs';
  return 'openai';
}

/** 归一化 Gemini 模型端点 → {base}/v1beta/models */
export function normalizeGeminiModelsUrl(baseUrl){
  const s = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  const m = s.match(/^(.*)\/v1beta(?:\/models)?$/i);
  if (m) return m[1] + '/v1beta/models';
  return s + '/v1beta/models';
}

/** 接口地址归一化 → {base}/v1/chat/completions(已含版本或 chat/completions 则原样) */
export function normalizeApiUrl(base){
  let s = String(base || '').trim().replace(/\/+$/, '');
  if (!s) return '';
  if (/\/chat\/completions$/.test(s)) return s;
  if (/\/v\d+$/.test(s)) return s + '/chat/completions';
  return s + '/v1/chat/completions';
}

const apiKeyRotation = new Map();

/** 清空多 Key 轮询计数（测试或切换配置用） */
export function resetApiKeyRotation(){
  apiKeyRotation.clear();
}

/** 支持 `|` 分隔多个 API Key，按 bucket 轮询返回下一个 Key */
export function pickApiKey(rawKey, bucket = 'default'){
  const parts = String(rawKey == null ? '' : rawKey)
    .split('|')
    .map(s => s.trim())
    .filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length === 1) return parts[0];
  const key = String(bucket || 'default');
  const idx = apiKeyRotation.get(key) || 0;
  apiKeyRotation.set(key, (idx + 1) % parts.length);
  return parts[idx % parts.length];
}

/** 安全解析自定义 JSON 对象（字符串 JSON 或普通对象，异常时返回空对象） */
export function parseCustomJsonObject(raw){
  if (!raw) return {};
  if (typeof raw === 'object'){
    return Array.isArray(raw) ? {} : { ...raw };
  }
  if (typeof raw !== 'string') return {};
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (e){
    return {};
  }
}

/** 剥离模型输出中的 `<think>...</think>` 思考过程（含 prefill 无开标签仅含 `</think>` 的情况） */
export function stripThinking(text){
  let s = String(text == null ? '' : text);
  s = s.replace(/<think>[\s\S]*?<\/think>\s*/gi, '');
  if (/<\/think>/i.test(s)){
    s = s.replace(/^[\s\S]*?<\/think>\s*/i, '');
  }
  return s;
}

/** 构造请求体(OpenAI chat/completions 参数格式) */
export function buildGptBody(opt){
  const o = opt || {};
  const data = { model: o.model, messages: o.messages || [] };
  if (o.temperature !== undefined && o.temperature !== null) data.temperature = o.temperature;
  if (o.topP !== undefined && o.topP !== null) data.top_p = o.topP;
  const maxKey = o.useMaxCompletionTokens ? 'max_completion_tokens' : 'max_tokens';
  if (o.maxTokens) data[maxKey] = o.maxTokens;
  if (o.stream) data.stream = true;
  if (o.frequencyPenalty) data.frequency_penalty = o.frequencyPenalty;
  if (o.repetitionPenalty) data.repetition_penalty = o.repetitionPenalty;
  if (o.extrabody && typeof o.extrabody === 'object') Object.assign(data, o.extrabody);
  return data;
}

function formatApiError(err){
  if (typeof err === 'string') return err;
  if (err && typeof err === 'object') return err.message || JSON.stringify(err);
  return String(err);
}

/** 解析非流式响应: OpenAI choices[0].message.content 或 llama.cpp data.content */
export function parseGptResponse(data, opts){
  if (data && data.error) throw new Error('翻译服务返回错误: ' + formatApiError(data.error));
  const hideThinking = !opts || opts.hideThinking !== false;
  const finish = text => (hideThinking ? stripThinking(text) : text).trim();
  if (data && data.choices && data.choices[0] && data.choices[0].message && typeof data.choices[0].message.content === 'string'){
    return finish(data.choices[0].message.content);
  }
  if (data && typeof data.content === 'string'){
    return finish(data.content);
  }
  throw new Error('翻译服务返回了无法识别的响应。');
}

function parseGeminiCandidateText(candidate, hideThinking = true){
  const parts = candidate && candidate.content && Array.isArray(candidate.content.parts)
    ? candidate.content.parts : [];
  return parts
    .filter(p => p && typeof p === 'object' && (!hideThinking || !p.thought) && typeof p.text === 'string')
    .map(p => p.text)
    .join('');
}

function parseGeminiResponse(data, opts){
  if (data && data.error) throw new Error('翻译服务返回错误: ' + formatApiError(data.error));
  const hideThinking = !opts || opts.hideThinking !== false;
  const candidates = data && Array.isArray(data.candidates) ? data.candidates : null;
  if (!candidates || candidates.length === 0) throw new Error('翻译服务返回了无法识别的响应。');
  const raw = parseGeminiCandidateText(candidates[0], hideThinking);
  return (hideThinking ? stripThinking(raw) : raw).trim();
}

function parseClaudeResponse(data, opts){
  if (data && data.error) throw new Error('翻译服务返回错误: ' + formatApiError(data.error));
  const hideThinking = !opts || opts.hideThinking !== false;
  const blocks = data && Array.isArray(data.content) ? data.content : null;
  if (!blocks) throw new Error('翻译服务返回了无法识别的响应。');
  const raw = blocks
    .filter(b => b && (b.type === 'text' || b.type === undefined) && typeof b.text === 'string')
    .map(b => b.text)
    .join('');
  return (hideThinking ? stripThinking(raw) : raw).trim();
}

function parseApiResponse(data, opts){
  const apiType = opts && opts.apiType;
  if (apiType === 'gemini') return parseGeminiResponse(data, opts);
  if (apiType === 'claude') return parseClaudeResponse(data, opts);
  return parseGptResponse(data, opts);
}

/* ---- SSE 流式解析 ---- */

/**
 * 解析一行 SSE 事件(形如 `data: {...}` 或 `data: [DONE]`)。
 * 返回 { json } / { done } / null(非 data 行或解析失败)。
 */
export function parseSseLine(line){
  const text = String(line || '').trim();
  if (!text.startsWith('data:')) return null;
  const payload = text.slice(5).trim();
  if (!payload) return null;
  if (payload === '[DONE]') return { done: true };
  try { return { json: JSON.parse(payload) }; } catch (e) { return null; }
}

function partialTagPrefixLen(str, tag){
  const lower = str.toLowerCase();
  const maxCheck = Math.min(lower.length, tag.length - 1);
  for (let len = maxCheck; len >= 1; len--){
    if (lower.endsWith(tag.slice(0, len))) return len;
  }
  return 0;
}

/** 创建跨分片 `<think>...</think>` 流式过滤器 */
function createThinkStreamFilter(hideThinking){
  if (!hideThinking){
    return { push: chunk => chunk, flush: () => '' };
  }
  let inThink = false;
  let afterClose = false;
  let pending = '';
  return {
    push(chunk){
      pending += chunk;
      let out = '';
      for (;;){
        if (inThink){
          const endIdx = pending.toLowerCase().indexOf('</think>');
          if (endIdx >= 0){
            pending = pending.slice(endIdx + 8);
            inThink = false;
            afterClose = true;
            continue;
          }
          const keep = partialTagPrefixLen(pending, '</think>');
          pending = keep > 0 ? pending.slice(-keep) : '';
          break;
        }
        if (afterClose){
          pending = pending.replace(/^\s+/, '');
          if (!pending) break;
          afterClose = false;
        }
        const startIdx = pending.toLowerCase().indexOf('<think>');
        if (startIdx >= 0){
          out += pending.slice(0, startIdx);
          pending = pending.slice(startIdx + 7);
          inThink = true;
          continue;
        }
        const keep = partialTagPrefixLen(pending, '<think>');
        if (keep > 0){
          out += pending.slice(0, pending.length - keep);
          pending = pending.slice(pending.length - keep);
        } else {
          out += pending;
          pending = '';
        }
        break;
      }
      return out;
    },
    flush(){
      if (inThink || afterClose){
        pending = '';
        return '';
      }
      const rest = pending;
      pending = '';
      return rest;
    },
  };
}

function extractSseChunk(json, apiType, hideThinking){
  if (!json || typeof json !== 'object') return { text: '', done: false };
  if (apiType === 'gemini'){
    const candidate = json.candidates && json.candidates[0];
    return { text: candidate ? parseGeminiCandidateText(candidate, hideThinking) : '', done: false };
  }
  if (apiType === 'claude'){
    if (json.type === 'message_stop') return { text: '', done: true };
    if (json.type === 'content_block_delta'){
      const d = json.delta;
      if (d && (d.type === 'text_delta' || d.type === undefined) && typeof d.text === 'string'){
        return { text: d.text, done: false };
      }
      return { text: '', done: false };
    }
    if (json.type === 'content_block_start'){
      const cb = json.content_block;
      if (cb && (cb.type === 'text' || cb.type === undefined) && typeof cb.text === 'string'){
        return { text: cb.text, done: false };
      }
      return { text: '', done: false };
    }
    return { text: '', done: false };
  }
  const delta = json.choices && json.choices[0] && json.choices[0].delta;
  if (!delta) return { text: '', done: false };
  const reasoning = (!hideThinking && typeof delta.reasoning_content === 'string') ? delta.reasoning_content : '';
  const content = typeof delta.content === 'string' ? delta.content : '';
  return { text: reasoning + content, done: false };
}

function consumeSseEvents(text, filter, apiType, hideThinking, onEmit){
  for (const event of String(text || '').split(/\r?\n\r?\n/)){
    for (const line of event.split(/\r?\n/)){
      const r = parseSseLine(line);
      if (!r) continue;
      if (r.done){
        const tail = filter.flush();
        if (tail) onEmit(tail);
        return true;
      }
      const { text: chunk, done } = extractSseChunk(r.json, apiType, hideThinking);
      if (done){
        const tail = filter.flush();
        if (tail) onEmit(tail);
        return true;
      }
      if (chunk){
        const filtered = filter.push(chunk);
        if (filtered) onEmit(filtered);
      }
    }
  }
  return false;
}

/** 把一段 SSE 文本解析为增量内容块数组(遇 [DONE] 停止) */
export function sseTextToChunks(text, opt = {}){
  const hideThinking = opt.hideThinking !== false;
  const apiType = opt.apiType || 'openai';
  const filter = createThinkStreamFilter(hideThinking);
  const out = [];
  const finished = consumeSseEvents(text, filter, apiType, hideThinking, c => out.push(c));
  if (!finished){
    const tail = filter.flush();
    if (tail) out.push(tail);
  }
  return out;
}

/** 读取流式 Response,逐块回调 onChunk,返回拼接后的完整文本 */
export async function parseSseStream(res, onChunk, opt = {}){
  const hideThinking = opt.hideThinking !== false;
  const apiType = opt.apiType || 'openai';
  const filter = createThinkStreamFilter(hideThinking);
  let full = '';
  let finished = false;
  const emitChunk = (c) => {
    full += c;
    if (onChunk) onChunk(c, full);
  };
  if (res.body && res.body.getReader){
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;){
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const parts = buf.split(/\r?\n\r?\n/);
      buf = parts.pop() || '';
      if (parts.length && consumeSseEvents(parts.join('\n\n'), filter, apiType, hideThinking, emitChunk)){
        finished = true;
        break;
      }
    }
    if (!finished && buf){
      finished = consumeSseEvents(buf, filter, apiType, hideThinking, emitChunk);
    }
  } else {
    finished = consumeSseEvents(await res.text(), filter, apiType, hideThinking, emitChunk);
  }
  if (!finished){
    const tail = filter.flush();
    if (tail) emitChunk(tail);
  }
  return hideThinking ? stripThinking(full) : full;
}

/** 请求失败(携带 httpStatus 供 404 回退判断) */
class HttpError extends Error {
  constructor(msg, status){
    super(msg);
    this.httpStatus = status;
  }
}

/**
 * 用户主动停止（不是失败）。单独一个类型，因为 UI 对两者的处理完全相反：
 * 停止要静默保留已完成结果，失败要进失败清单等重试。
 * 把它混进普通 Error 会让"我按了停止"被报成一片红色错误。
 */
export class MtAbortError extends Error {
  constructor(msg){
    super(msg || '已停止机翻');
    this.name = 'MtAbortError';
    this.aborted = true;
  }
}

/** 该错误是不是"用户主动停止" */
export function isMtAbort(e){
  return !!(e && (e.aborted === true || e.name === 'MtAbortError'));
}

/** 把一个 AbortSignal 桥接到内部控制器（同时支持外部已中止的情况） */
function linkAbort(internal, external){
  if (!external) return () => {};
  if (external.aborted){ internal.abort(); return () => {}; }
  const onAbort = () => internal.abort();
  external.addEventListener('abort', onAbort);
  return () => external.removeEventListener('abort', onAbort);
}

/**
 * 建一个"中止闸门"：把任意 promise 与截止时间赛跑。
 *
 * ⚠️ **只调 `ctrl.abort()` 是不够的**。`fetch` 自身会因 signal 中止，但**正文读取**
 * （`res.json()` / 流式 reader）返回的 promise 未必响应 signal —— 服务返回了响应头
 * 然后挂住、或某些 polyfill 不转发中止事件，`await` 就会永远挂着：请求不返回、
 * 「停止」按了也没用，用户只能杀进程。所以截止时间必须由这里的 race 强制兑现。
 *
 * @param {AbortSignal} signal 内部控制器
 * @param {{timeoutMs:number, timedOut:()=>boolean, userAborted:()=>boolean}} meta 中止原因
 */
function makeAbortGate(signal, meta){
  let rejectGate = null;
  const gate = new Promise((_, reject) => { rejectGate = reject; });
  gate.catch(() => {});   // 无人订阅时也不产生 unhandled rejection 告警
  const onAbort = () => {
    const err = failureOf(meta);
    if (err) rejectGate(err);
  };
  if (signal.aborted) onAbort();
  else signal.addEventListener('abort', onAbort, { once: true });
  return {
    /**
     * 让 p 受截止时间约束。
     * ⚠️ **gate 必须排在数组第一位**。"两边都已 settle"时 Promise.race 由数组顺序决定胜负：
     * 若把请求 promise 放前面，一个"已经中止"的请求仍会以正常结果胜出 —— 停止就失效了。
     */
    guard: (p) => Promise.race([gate, Promise.resolve(p)]),
    /** 已经中止/超时就立刻抛，用于在发请求**之前**就拦住（别白白发一次） */
    throwIfAborted(){
      const err = failureOf(meta);
      if (err) throw err;
    },
    cleanup: () => signal.removeEventListener('abort', onAbort),
  };
}

/** 由中止原因元信息构造对用户有意义的错误；非中止状态返回 null */
function failureOf(meta){
  if (!meta) return null;
  if (meta.userAborted()) return new MtAbortError();
  if (meta.timedOut()) return new Error('翻译请求超时（超过 ' + Math.round(meta.timeoutMs / 1000) + ' 秒未完成）。'
    + '本地模型首次加载或长文本可能较慢，可在机翻配置里调大超时，或先停止再重试。');
  return null;
}

/** 统一的"带截止时间的 fetch"上下文，postChat 与 postLegacyCompletion 共用 */
function openGuardedRequest(opt){
  const timeoutMs = opt.timeoutMs || 90000;
  const ctrl = new AbortController();
  const unlink = linkAbort(ctrl, opt.signal);
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
  const meta = {
    timeoutMs,
    timedOut: () => timedOut,
    userAborted: () => !!(opt.signal && opt.signal.aborted),
  };
  const gate = makeAbortGate(ctrl.signal, meta);
  return {
    ctrl,
    gate,
    meta,
    /** 把内部原因（停止/超时）翻译成用户能懂的错误；没有特别原因则返回 null */
    known: () => failureOf(meta),
    close(){ clearTimeout(timer); gate.cleanup(); unlink(); },
  };
}

/**
 * 非流式/流式 POST 到 chat/completions。
 * 超时与用户停止**覆盖整个请求生命周期，含正文读取**（见 makeAbortGate 说明）。
 */
async function postChat(url, body, headers, opt){
  const req = openGuardedRequest(opt);
  const { gate } = req;
  try {
    // 已经停止/超时 → 直接抛，不必白发一次请求（本地模型也会白算一轮）
    gate.throwIfAborted();
    let res;
    try {
      res = await gate.guard(fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: req.ctrl.signal }));
    } catch (e){
      const known = req.known();
      if (known) throw known;
      throw new Error('无法连接翻译服务(' + (opt.base || '') + ')。请确认服务已启动并检查地址。');
    }
    if (!res.ok){
      if (res.status === 404 && opt.legacyCompletion) throw new HttpError('端点不存在', 404);
      let detail = '';
      try { detail = (await gate.guard(res.text())).slice(0, 200); } catch (e) {
        // 读正文时被停止/超时 → 那个原因比"读不到正文"更该报给用户
        const known = req.known();
        if (known) throw known;
      }
      throw new Error('翻译请求失败 (HTTP ' + res.status + ')' + (detail ? ': ' + detail : ''));
    }
    // 正文读取同样受截止时间约束 —— 响应模式以最终请求体与 Content-Type 为准，onChunk 仅决定是否发进度回调
    const contentType = String(res.headers && typeof res.headers.get === 'function' ? (res.headers.get('content-type') || '') : '').toLowerCase();
    const isSseResponse = contentType.includes('text/event-stream')
      ? true
      : contentType.includes('application/json')
        ? false
        : !!opt.streaming;
    if (isSseResponse){
      return await gate.guard(parseSseStream(res, opt.onChunk || null, {
        apiType: opt.apiType || 'openai',
        hideThinking: opt.hideThinking !== false,
      }));
    }
    return parseApiResponse(await gate.guard(res.json()), {
      apiType: opt.apiType || 'openai',
      hideThinking: opt.hideThinking !== false,
    });
  } catch (e){
    // 中止/超时的语义错误优先于底层异常（裸 AbortError 对用户没有意义）
    const known = req.known();
    if (known && !isMtAbort(e)) throw known;
    throw e;
  } finally {
    req.close();
  }
}

/** 回退到 llama.cpp /completion 端点(旧式,不识别 chat/completions 的 server) */
async function postLegacyCompletion(opt){
  const base = String(opt.base || '').replace(/\/+$/, '');
  const p = opt.params || {};
  const req = openGuardedRequest(opt);
  const { gate } = req;
  try {
    // 已经停止/超时 → 直接抛，不必白发一次请求
    gate.throwIfAborted();
    let res;
    try {
      res = await gate.guard(fetch(base + '/completion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: opt.legacyPrompt,
          temperature: p.temperature !== undefined ? p.temperature : 0.1,
          top_p: p.topP !== undefined ? p.topP : 0.3,
          n_predict: p.maxTokens || 512,
          repeat_penalty: 1.0,
          stop: ['<|im_end|>']
        }),
        signal: req.ctrl.signal,
      }));
    } catch (e){
      const known = req.known();
      if (known) throw known;
      throw new Error('无法连接翻译服务(' + base + ')。请确认服务已启动并检查地址。');
    }
    if (!res.ok){
      let detail = '';
      try { detail = (await gate.guard(res.text())).slice(0, 200); } catch (e) { /* 只报状态码 */ }
      throw new Error('翻译请求失败 (HTTP ' + res.status + ')' + (detail ? ': ' + detail : ''));
    }
    // 同样：正文读取受截止时间保护
    return parseGptResponse(await gate.guard(res.json()), { hideThinking: opt.hideThinking !== false });
  } catch (e){
    const known = req.known();
    if (known && !isMtAbort(e)) throw known;
    throw e;
  } finally {
    req.close();
  }
}

const GEMINI_SAFETY_SETTINGS = [
  { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_CIVIC_INTEGRITY', threshold: 'BLOCK_NONE' },
  { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
];

function normalizeClaudeMessagesUrl(base){
  const s = String(base || '').trim().replace(/\/+$/, '');
  if (!s) return 'https://api.anthropic.com/v1/messages';
  if (/\/v1\/messages$/i.test(s)) return s;
  if (/\/v1$/i.test(s)) return s + '/messages';
  return s + '/v1/messages';
}

function buildGeminiRequest(opt, apiKey, extraHeaders, extraBody){
  const modelsUrl = normalizeGeminiModelsUrl(opt.base);
  const model = String(opt.model || '').trim().replace(/^models\//, '');
  const msgs = Array.isArray(opt.messages) ? opt.messages : [];
  const sysText = msgs.filter(m => m && m.role === 'system').map(m => String(m.content ?? '')).filter(Boolean).join('\n');
  const contents = msgs
    .filter(m => m && m.role !== 'system')
    .map(m => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: String(m.content ?? '') }],
    }));
  const p = opt.params || {};
  const generationConfig = {};
  if (p.maxTokens) generationConfig.maxOutputTokens = p.maxTokens;
  if (p.topP !== undefined && p.topP !== null) generationConfig.topP = p.topP;
  if (p.temperature !== undefined && p.temperature !== null) generationConfig.temperature = p.temperature;
  if (p.frequencyPenalty) generationConfig.frequencyPenalty = p.frequencyPenalty;
  const body = { contents, safetySettings: GEMINI_SAFETY_SETTINGS };
  if (sysText && !model.toLowerCase().startsWith('gemma-3')){
    body.systemInstruction = { parts: [{ text: sysText }] };
  }
  if (Object.keys(generationConfig).length > 0){
    body.generationConfig = generationConfig;
  }
  const effectiveStream = typeof extraBody.stream === 'boolean' ? extraBody.stream : !!opt.streaming;
  const geminiExtra = { ...extraBody };
  delete geminiExtra.stream;
  Object.assign(body, geminiExtra);
  const endpoint = effectiveStream ? 'streamGenerateContent' : 'generateContent';
  const queryParts = [];
  if (effectiveStream) queryParts.push('alt=sse');
  if (apiKey) queryParts.push('key=' + encodeURIComponent(apiKey));
  const url = `${modelsUrl}/${model}:${endpoint}` + (queryParts.length ? '?' + queryParts.join('&') : '');
  const headers = { 'Content-Type': 'application/json', ...extraHeaders };
  return { url, body, headers, effectiveStream };
}

function buildClaudeRequest(opt, apiKey, extraHeaders, extraBody){
  const url = normalizeClaudeMessagesUrl(opt.base);
  const msgs = Array.isArray(opt.messages) ? opt.messages : [];
  const sysText = msgs.filter(m => m && m.role === 'system').map(m => String(m.content ?? '')).filter(Boolean).join('\n');
  const messages = msgs
    .filter(m => m && m.role !== 'system')
    .map(m => ({ role: m.role, content: m.content }));
  const p = opt.params || {};
  const body = {
    model: opt.model,
    messages,
    max_tokens: p.maxTokens || 1024,
  };
  if (sysText) body.system = sysText;
  if (p.temperature !== undefined && p.temperature !== null) body.temperature = p.temperature;
  if (p.topP !== undefined && p.topP !== null) body.top_p = p.topP;
  if (opt.streaming) body.stream = true;
  Object.assign(body, extraBody);
  const headers = {
    'Content-Type': 'application/json',
    'anthropic-version': '2023-06-01',
    ...(apiKey ? { 'X-Api-Key': apiKey } : {}),
    ...extraHeaders,
  };
  return { url, body, headers, effectiveStream: body.stream === true };
}

/**
 * 多协议统一调用入口(自动识别 OpenAI / Gemini / Claude / Azure / DeepSeek / Aliyuncs)。
 * opt: { base, apiKey?, model, messages, params:{temperature,topP,maxTokens,frequencyPenalty?},
 *        streaming?, onChunk?, timeoutMs?, legacyCompletion?, legacyPrompt?, signal?,
 *        hideThinking?, extraHeaders?, extraBody?, keyBucket? }
 */
export async function chatCompletions(opt){
  const apiType = detectApiType(opt.base);
  const apiKey = pickApiKey(opt.apiKey, opt.keyBucket || 'default');
  const extraHeaders = parseCustomJsonObject(opt.extraHeaders ?? opt.extraheaders);
  const extraBody = parseCustomJsonObject(opt.extraBody ?? opt.extrabody ?? opt.params?.extrabody);
  const hideThinking = opt.hideThinking !== false;

  let url;
  let headers;
  let body;
  let effectiveStream = false;
  if (apiType === 'gemini'){
    ({ url, body, headers, effectiveStream } = buildGeminiRequest(opt, apiKey, extraHeaders, extraBody));
  } else if (apiType === 'claude'){
    ({ url, body, headers, effectiveStream } = buildClaudeRequest(opt, apiKey, extraHeaders, extraBody));
  } else {
    url = apiType === 'azure' ? String(opt.base || '').trim() : normalizeApiUrl(opt.base);
    headers = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = 'Bearer ' + apiKey;
    if (apiType === 'azure' && apiKey) headers['api-key'] = apiKey;
    Object.assign(headers, extraHeaders);
    let messages = Array.isArray(opt.messages) ? opt.messages : [];
    if (apiType === 'aliyuncs' && String(opt.model || '').startsWith('qwen-mt-')){
      messages = messages.filter(m => m && m.role !== 'system');
    }
    const mergedExtra = apiType === 'deepseek' && !Object.prototype.hasOwnProperty.call(extraBody, 'thinking')
      ? { thinking: { type: 'disabled' }, ...extraBody }
      : extraBody;
    body = buildGptBody({
      model: opt.model,
      messages,
      stream: !!opt.streaming,
      ...(opt.params || {}),
      extrabody: mergedExtra,
    });
    effectiveStream = body.stream === true;
  }

  const reqOpt = { ...opt, streaming: effectiveStream, apiType, hideThinking };
  try {
    return await postChat(url, body, headers, reqOpt);
  } catch (e){
    if (isMtAbort(e)) throw e;   // 用户停止不做 404 回退（那会再发一次请求）
    if (opt.legacyCompletion && apiType === 'openai' && e instanceof HttpError && e.httpStatus === 404){
      return postLegacyCompletion(reqOpt);
    }
    throw e;
  }
}

/** 拉取服务可用模型列表（按 detectApiType 分发 Gemini / Claude / OpenAI 兼容） */
export async function listModels(baseUrl, apiKey, opts = {}){
  const rawBase = String(baseUrl || '').trim();
  const apiType = detectApiType(rawBase);
  if (!rawBase && apiType !== 'claude') throw new Error('请先填写接口地址。');
  const key = String(apiKey || '').split('|').map(s => s.trim()).find(Boolean) || '';
  const extraHeaders = parseCustomJsonObject(opts && (opts.extraHeaders ?? opts.extraheaders));

  let url;
  let headers;
  if (apiType === 'gemini'){
    const modelsUrl = normalizeGeminiModelsUrl(rawBase);
    url = key ? `${modelsUrl}?key=${encodeURIComponent(key)}` : modelsUrl;
    headers = { ...extraHeaders };
  } else if (apiType === 'claude'){
    const s = rawBase.replace(/\/+$/, '');
    if (!s) url = 'https://api.anthropic.com/v1/models';
    else if (/\/v1\/messages$/i.test(s)) url = s.replace(/\/v1\/messages$/i, '/v1/models');
    else if (/\/v1$/i.test(s)) url = s + '/models';
    else url = s + '/v1/models';
    headers = {
      'anthropic-version': '2023-06-01',
      ...(key ? { 'X-Api-Key': key } : {}),
      ...extraHeaders,
    };
  } else {
    url = normalizeApiUrl(rawBase).replace(/\/chat\/completions$/, '/models');
    headers = {
      ...(key ? { Authorization: 'Bearer ' + key } : {}),
      ...extraHeaders,
    };
  }

  const req = openGuardedRequest({
    timeoutMs: (opts && opts.timeoutMs) ? normalizeTimeoutMs(opts.timeoutMs) : 15000,
    signal: opts && opts.signal,
  });
  const { gate } = req;
  try {
    gate.throwIfAborted();
    let res;
    try {
      res = await gate.guard(fetch(url, { method: 'GET', headers, signal: req.ctrl.signal }));
    } catch (e){
      const known = req.known();
      if (known) throw known;
      throw new Error('无法连接翻译服务(' + rawBase + ')。请确认服务已启动并检查地址。');
    }
    if (!res.ok){
      let detail = '';
      try { detail = (await gate.guard(res.text())).slice(0, 200); } catch (e) { /* 仅报状态码 */ }
      throw new Error('获取模型列表失败 (HTTP ' + res.status + ')' + (detail ? ': ' + detail : ''));
    }
    const data = await gate.guard(res.json());
    if (apiType === 'gemini'){
      const models = Array.isArray(data && data.models) ? data.models : null;
      if (!models) throw new Error('模型列表响应格式无法识别。');
      return models
        .filter(m => m && Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
        .map(m => String(m.name || '').replace(/^models\//, ''))
        .filter(Boolean)
        .sort();
    }
    const items = Array.isArray(data && data.data) ? data.data : null;
    if (!items) throw new Error('模型列表响应格式无法识别。');
    return items.map(m => String(m && m.id || '')).filter(Boolean).sort();
  } catch (e){
    const known = req.known();
    if (known && !isMtAbort(e)) throw known;
    throw e;
  } finally {
    req.close();
  }
}

/* ============================================================
   通用大模型 Provider(OpenAI 兼容)
   ============================================================ */

export const DEFAULT_LLM_SYSTEM = 'You are a translator. Please help me translate the following {srclang} text into {tgtlang}. You should only tell me the translation result without any additional explanations.';

const LLM_DEFAULTS = {
  baseUrl: '',
  apiKey: '',
  model: '',
  systemPrompt: '',           // 空 = 使用默认模板
  temperature: 0.3,
  topP: 0.3,
  maxTokens: 1024,
  frequencyPenalty: 0,
  streaming: false,           // SSE 流式输出(翻译当前行时逐字显示)
  contextTurns: 3,            // 多轮上下文: 附最近 N 句原文/译文历史(0=关),批量/单句连贯
  useGlossary: true,
  useFullGlossary: false,
  hideThinking: true,
  autoNormalize: true,
  extraHeaders: '',
  extraBody: '',
  timeoutMs: MT_TIMEOUT_DEFAULT,
};

/** 系统提示词: 自定义原样使用;否则默认模板并替换语言占位符 */
export function buildLlmSystemPrompt(custom){
  const c = String(custom || '').trim();
  if (c) return c;
  return DEFAULT_LLM_SYSTEM
    .replace('{srclang}', 'Japanese')
    .replace('{tgtlang}', 'Chinese');
}

/** 按原文窗口筛词，跨人名与术语共享同一个条数上限。 */
export function filterGlossaryForTexts(glossary, texts, { maxEntries = 80 } = {}){
  const result = { names: {}, terms: {} };
  const sources = Array.isArray(texts) ? texts.filter(text => typeof text === 'string' && text) : [];
  if (!glossary || !sources.length || maxEntries <= 0) return result;

  const hits = [];
  for (const group of ['names', 'terms']){
    for (const [source, target] of Object.entries(glossary[group] || {})){
      if (source && sources.some(text => text.includes(source))) hits.push({ group, source, target });
    }
  }
  if (hits.length > maxEntries) hits.sort((a, b) => b.source.length - a.source.length);
  const selected = hits.slice(0, maxEntries);
  for (const group of ['names', 'terms']){
    result[group] = Object.fromEntries(selected.filter(hit => hit.group === group).map(hit => [hit.source, hit.target]));
  }
  return result;
}

/** 已确认的相似译文仅用于参考风格，不替换本次待翻译内容。 */
export function buildTmExamplesBlock(examples){
  if (!Array.isArray(examples)) return '';
  const inline = text => String(text ?? '').replace(/\s+/g, ' ').trim();
  const rows = [];
  for (const entry of examples){
    const src = inline(entry?.src);
    const dst = inline(entry?.dst);
    if (!src || !dst) continue;
    const name = inline(entry.name);
    rows.push(`· 原文：${name ? `[${name}] ` : ''}${src} → 译文：${dst}`);
    if (rows.length === 2) break;
  }
  return rows.length
    ? '以下是本项目已确认的相似译文参考（仅供保持用词与口吻一致，不要照抄）：\n' + rows.join('\n')
    : '';
}

/** 构造 LLM 的角色、邻句和相似译文参考段，自动省略空段。 */
export function buildSpeechPrompt({ personaText, contextBlock, addressText, tmExamplesBlock } = {}){
  const parts = [];
  const per = String(personaText == null ? '' : personaText).trim();
  if (per){
    parts.push('本次台词的角色设定（请在译文中保持该角色的说话风格与用词习惯）：\n' + per);
  }
  const addresses = String(addressText || '').trim();
  if (addresses) parts.push('当前说话人的称呼参考（仅在台词确实称呼相应对象时使用，不要额外添加称呼）：\n' + addresses);
  const ctx = String(contextBlock == null ? '' : contextBlock).trim();
  if (ctx) parts.push(ctx);
  const examples = String(tmExamplesBlock ?? '').trim();
  if (examples) parts.push(examples);
  return parts.join('\n\n');
}

// 镜像格式的 #0x 地址和普通脚本的 #NOTTRANS 是行级元数据。
const ROW_METADATA = /^#(?:0x[\da-f]+$|NOTTRANS\b)/i;
const SCENE_MARKER = /^(?:\/\/|[#;%]|\*[\p{L}\p{N}_][\p{L}\p{N}_-]*(?:[|\s]|$)|(?:={3,}|-{3,}|\*{3,})$)/u;

function isSceneMarker(text){
  const line = String(text ?? '').trim();
  return !ROW_METADATA.test(line) && SCENE_MARKER.test(line);
}

function hasSceneGap(gap){
  const text = Array.isArray(gap) ? gap.join('\n') : gap;
  if (typeof text !== 'string') return false;
  return /\n[^\S\r\n]*\r?\n[^\S\r\n]*\r?\n/.test(text) || text.split(/\r?\n/).some(isSceneMarker);
}

function hasSceneBreakBefore(paras, index){
  const prev = paras[index - 1];
  const row = paras[index];
  if (!prev || !row || isSceneMarker(prev.content ?? prev.orig) || isSceneMarker(row.content ?? row.orig)) return true;
  if (Array.isArray(row.comments) && row.comments.some(comment => {
    const line = String(comment ?? '').trim();
    return line && !ROW_METADATA.test(line);
  })) return true;
  if (hasSceneGap(row.rawBefore) || hasSceneGap(row.beforeLines)) return true;

  // 自定义格式保留完整原文和布局偏移，可检查原译文记录之间的原始间隔。
  const offline = paras[0]?.offlineDocument;
  const prevRecord = offline?.records?.[index - 1];
  const nextSource = offline?.records?.[index]?.source;
  if (!prevRecord || !nextSource || typeof offline.text !== 'string') return false;
  const previousEnd = prevRecord.target?.start < nextSource.start && prevRecord.target.end > prevRecord.source?.end
    ? prevRecord.target.end
    : prevRecord.source?.end;
  return Number.isInteger(previousEnd) && previousEnd < nextSource.start
    && hasSceneGap(offline.text.slice(previousEnd, nextSource.start));
}

/** 返回包含目标行的连续窗口，在场景分隔处停止。 */
export function sliceSceneWindow(paras, rowIndex, around){
  if (!Array.isArray(paras) || !Number.isInteger(rowIndex) || !paras[rowIndex]) return [];
  const radius = Math.max(0, Math.floor(Number(around) || 0));
  let start = rowIndex;
  let end = rowIndex;
  while (start > Math.max(0, rowIndex - radius) && !hasSceneBreakBefore(paras, start)) start--;
  while (end < Math.min(paras.length - 1, rowIndex + radius) && !hasSceneBreakBefore(paras, end + 1)) end++;
  return paras.slice(start, end + 1);
}

/** 用户消息正文: 角色/语境段 + 术语表段 + 原文 */
export function buildLlmUserPrompt(text, glossaryText, contextBlock){
  const ctx = contextBlock ? (contextBlock + '\n\n') : '';
  const gloss = glossaryText ? '翻译时请将以下术语按要求翻译：\n' + glossaryText + '\n\n' : '';
  return ctx + gloss + String(text);
}

/* ---------------- 语境参考块（前后文注入） ----------------
   与「多轮历史」(llmContext) 是**两种不同的注入语义**，刻意分开：
     · 多轮历史：把上一轮的原文/译文作为对话轮次喂回，模型看到的是"我们刚才聊过什么"；
     · 语境参考块：把眼前这几句的邻居**同一批**发给模型，让它知道"这句处在什么上下文里"。
   合并成一个机制会丢掉两者各自的语义（尤其批量翻译时历史轮次是错位的）。 */

/** 单条语境行的状态标注：让模型知道哪些邻居已经定稿、哪些还没定 */
const CTX_STATUS = { approved: '已定稿', pending: '待校对', todo: '未翻译', issue: '有问题' };

/**
 * 构造语境参考块。
 *
 * @param {Array<{orig:string, translation?:string, status?:string, current?:boolean}>} items
 *        按**文档顺序**排列的邻居行（含当前行时给它 current: true）
 * @returns {string} 可直接拼进提示词的文本；无可注入内容时返回 ''
 */
export function buildContextBlock(items){
  const list = Array.isArray(items) ? items : [];
  const rows = [];
  let hasNeighbor = false;
  for (const it of list){
    if (!it) continue;
    const orig = String(it.orig == null ? '' : it.orig).trim();
    if (!orig) continue;
    const sp = String(it.speaker == null ? '' : it.speaker).trim();
    const spPrefix = sp ? `[${sp}] ` : '';
    if (it.current){
      rows.push('【本次要翻译的是这一句】\n' + spPrefix + orig);
      continue;
    }
    hasNeighbor = true;
    const tr = String(it.translation == null ? '' : it.translation).trim();
    const st = CTX_STATUS[it.status] || '';
    const note = tr ? ('译文：' + tr + (st ? '（' + st + '）' : ''))
                    : (st ? '（' + st + '）' : '');
    rows.push('· ' + spPrefix + orig + (note ? '\n  ' + note : ''));
  }
  if (!hasNeighbor) return '';   // 只有当前句 = 没有语境可参考，不要平白发一段
  return '以下是上下文的参考，**只用于理解语境**（人物关系、称谓、语气、前后呼应）。\n'
    + '请只输出【本次要翻译的是这一句】那一条的译文，不要翻译或复述其余内容：\n\n'
    + rows.join('\n');
}

/** 构造 messages: system + 多轮历史 + 当前 user(带语境与术语) */
export function buildLlmMessages(text, glossaryText, systemPrompt, history, contextBlock){
  const messages = [{ role: 'system', content: systemPrompt }];
  for (const t of history || []){
    messages.push({ role: 'user', content: t.user });
    messages.push({ role: 'assistant', content: t.assistant });
  }
  messages.push({ role: 'user', content: buildLlmUserPrompt(text, glossaryText, contextBlock) });
  return messages;
}

/* ============================================================
   Sakura 本地 Provider(专用离线翻译模型,提示词版本化)
   ============================================================ */

export const SAKURA_SYSTEM = '你是一个轻小说翻译模型，可以流畅通顺地以日本轻小说的风格将日文翻译成简体中文，并联系上下文正确使用人称代词，不擅自添加原文中没有的代词。';
export const SAKURA_USER_PLAIN = '将下面的日文文本翻译成中文：';
export const SAKURA_USER_GLOSS = '根据以下术语表（可以为空）：\n{glossary}\n将下面的日文文本根据对应关系和备注翻译成中文：';
const IM_START = '<|im_start|>';
const IM_END = '<|im_end|>';

export const SAKURA_PROMPT_VERSIONS = ['auto', 'v0.9', 'v0.10', 'v1.0', 'v1.5', 'GalTransl', 'Hy-MT2', 'Index-Translate'];

// 各版本 system 提示(SakuraLLM 官方模板)
const SAKURA_SYSTEM_V10 = '你是一个轻小说翻译模型，可以流畅通顺地使用给定的术语表以日本轻小说的风格将日文翻译成简体中文，并联系上下文正确使用人称代词，注意不要混淆使役态和被动态的主语和宾语，不要擅自添加原文中没有的代词，也不要擅自增加或减少换行。';
const SAKURA_SYSTEM_V15 = '你是一个日本二次元领域的日语翻译模型，可以流畅通顺地以日本轻小说/漫画/Galgame的风格将日文翻译成简体中文，并联系上下文正确使用人称代词，不擅自添加原文中没有的代词。';
const SAKURA_SYSTEM_GALTRANSL = '你是一个视觉小说翻译模型，可以通顺地使用给定的术语表以指定的风格将日文翻译成简体中文，并联系上下文正确使用人称代词，注意不要混淆使役态和被动态的主语和宾语，不要擅自添加原文中没有的特殊符号，也不要擅自增加或减少换行。';

const SAKURA_DEFAULTS = {
  host: 'http://127.0.0.1:8080',  // llama.cpp / Sakura_Launcher_GUI 默认端口
  model: '',                      // 模型名(用于提示词版本自动识别;留空用 'sakura')
  promptVersion: 'auto',          // auto/v0.9/v0.10/v1.0/v1.5/GalTransl/Hy-MT2/Index-Translate
  useGlossary: true,
  streaming: false,
  hideThinking: true,
  autoNormalize: true,
  extraHeaders: '',
  extraBody: '',
  temperature: 0.1,
  topP: 0.3,
  maxTokens: 512,
  // 本地模型冷启动慢,默认给足时间;用户可在配置里调
  timeoutMs: MT_TIMEOUT_DEFAULT,
};

/** 按模型名自动识别提示词版本;未知回退 v1.0 */
export function detectSakuraPromptVersion(model){
  const m = String(model || '').toLowerCase();
  if (m.includes('hy-mt2')) return 'Hy-MT2';
  if (m.includes('index-translate')) return 'Index-Translate';
  if (m.includes('galtransl')) return 'GalTransl';
  if (m.includes('v1.5') || m.includes('qwen3-v1.5')) return 'v1.5';
  if (m.includes('v1.0') || m.includes('qwen2.5-v1.0')) return 'v1.0';
  if (m.includes('v0.10')) return 'v0.10';
  if (m.includes('v0.9')) return 'v0.9';
  return 'v1.0';
}

function resolveSakuraVersion(promptVersion, model){
  if (!promptVersion || promptVersion === 'auto') return detectSakuraPromptVersion(model);
  return SAKURA_PROMPT_VERSIONS.includes(promptVersion) ? promptVersion : 'v1.0';
}

/** 术语表 → Sakura 术语文本(按版本格式;v0.9 无术语表支持) */
export function buildGlossaryText(names, terms, version){
  const v = version || 'v1.0';
  if (v === 'v0.9') return '';
  let sep = '->';
  let joiner = '\n';
  if (v === 'v1.0') sep = '<|sep|>';
  else if (v === 'Hy-MT2') sep = '翻译成';
  else if (v === 'Index-Translate'){ sep = '→'; joiner = '、'; }
  const lines = [];
  const seen = new Set();
  const push = (src, dst) => {
    if (!src || !dst || dst === src || seen.has(src)) return;
    seen.add(src);
    lines.push(src + sep + dst);
  };
  for (const k of Object.keys(names || {})) push(k, names[k]);
  for (const k of Object.keys(terms || {})) push(k, terms[k]);
  return lines.join(joiner);
}

function sakuraSystemForVersion(version){
  switch (version){
    case 'v0.10': return SAKURA_SYSTEM_V10;
    case 'v1.5': return SAKURA_SYSTEM_V15;
    case 'GalTransl': return SAKURA_SYSTEM_GALTRANSL;
    default: return SAKURA_SYSTEM;
  }
}

function formatSakuraHistoryText(history){
  if (typeof history === 'string') return history.trim();
  if (!Array.isArray(history)) return '';
  return history
    .map(item => (typeof item === 'string' ? item : String(item && item.assistant || '')))
    .map(s => s.trim())
    .filter(Boolean)
    .join('\n');
}

function normalizeGlossaryLines(glossaryText, sep){
  return String(glossaryText || '')
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean)
    .map(line => line.replace(/\s*(?:<\|sep\|>|->|→|翻译成)\s*/, sep));
}

/** user 消息正文(按版本) */
export function buildSakuraUserTextV(text, glossaryText, version, history){
  const v = version || 'v1.0';
  if (v === 'v0.9'){
    return SAKURA_USER_PLAIN + text;
  }
  if (v === 'v0.10'){
    return '根据以下术语表（可以为空）：\n' + (glossaryText || '') + '\n\n将下面的日文文本根据上述术语表的对应关系和备注翻译成中文：' + text;
  }
  if (v === 'v1.5' || v === 'GalTransl'){
    const hist = Array.isArray(history) ? formatSakuraHistoryText(history) : '';
    const histBlock = hist ? '历史翻译：' + hist + '\n\n' : '';
    const g = glossaryText ? '参考以下术语表（可为空，格式为src->dst #备注）\n' + glossaryText + '\n\n' : '';
    return histBlock
      + g
      + (glossaryText ? '根据以上术语表的对应关系和备注，' : '')
      + (hist ? '结合历史剧情和上下文，' : '')
      + '将下面的文本从日文翻译成简体中文：\n' + text;
  }
  if (v === 'Hy-MT2'){
    if (!glossaryText){
      return '将以下文本翻译成Simplified Chinese,注意只需要输出翻译后的结果,不要额外解释:\n\n' + text;
    }
    const gloss = normalizeGlossaryLines(glossaryText, '翻译成').join('\n');
    return '参考下面的翻译：\n' + gloss + '\n将以下文本翻译为简体中文，注意只需要输出翻译后的结果，不要额外解释：\n\n' + text;
  }
  if (v === 'Index-Translate'){
    const pairs = glossaryText
      ? String(glossaryText).split(/[、\r\n]+/).map(s => s.trim()).filter(Boolean)
        .map(line => line.replace(/\s*(?:<\|sep\|>|->|→|翻译成)\s*/, '→')).join('、')
      : '';
    if (!pairs){
      return '请将以下日语文本翻译为简体中文，直接输出翻译结果，不要进行任何解释。\n\n' + text;
    }
    const constraints = [
      '1. 【硬性要求】专名/术语对照: ' + pairs,
      ' 2. 【注意】保持流畅通顺的日本轻小说的风格',
    ];
    return '请将以下日语文本翻译成简体中文，并且严格遵循所有约束要求。\n\n'
      + '【源文】\n' + text + '\n\n'
      + '【约束要求】\n' + constraints.join('\n') + '\n\n'
      + '只输出译文，不要有任何额外说明。';
  }
  // v1.0
  return buildSakuraUserText(text, glossaryText);
}

/** OpenAI 兼容消息数组(按版本)。Sakura 专用模板不注入通用语境块。 */
export function buildSakuraMessagesV(text, glossaryText, version, history){
  const v = version || 'v1.0';
  if (v === 'Index-Translate'){
    return [{ role: 'user', content: buildSakuraUserTextV(text, glossaryText, v) }];
  }
  if (v === 'Hy-MT2'){
    const messages = [];
    if (Array.isArray(history)){
      for (const h of history){
        if (h && typeof h === 'object' && h.user !== undefined && h.assistant !== undefined){
          messages.push({ role: 'user', content: String(h.user) });
          messages.push({ role: 'assistant', content: String(h.assistant) });
        }
      }
    }
    messages.push({ role: 'user', content: buildSakuraUserTextV(text, glossaryText, v) });
    return messages;
  }
  return [
    { role: 'system', content: sakuraSystemForVersion(v) },
    { role: 'user', content: buildSakuraUserTextV(text, glossaryText, v, history) }
  ];
}

// ---- 以下保持 v5.0 签名与行为(v1.0 默认),供既有调用方与测试使用 ----

// 构造 user 消息正文(带/不带术语表,v1.0)
export function buildSakuraUserText(text, glossaryText){
  const plain = SAKURA_USER_PLAIN + text;
  if (!glossaryText) return plain;
  return SAKURA_USER_GLOSS.replace('{glossary}', glossaryText) + text;
}

// OpenAI 兼容消息数组(用于 /v1/chat/completions,v1.0)
export function buildSakuraMessages(text, glossaryText){
  return [
    { role: 'system', content: SAKURA_SYSTEM },
    { role: 'user', content: buildSakuraUserText(text, glossaryText) }
  ];
}

// 完整 ChatML prompt(用于 llama.cpp /completion)
export function buildSakuraPrompt(text, glossaryText){
  const user = buildSakuraUserText(text, glossaryText);
  return IM_START + 'system\n' + SAKURA_SYSTEM + IM_END + '\n' +
         IM_START + 'user\n' + user + IM_END + '\n' +
         IM_START + 'assistant\n';
}

/** 把版本化消息序列化为旧 llama.cpp /completion 使用的 ChatML。 */
function messagesToChatMl(messages){
  return messages.map(message => IM_START + message.role + '\n' + message.content + IM_END + '\n').join('')
    + IM_START + 'assistant\n';
}

const SAKURA_INSTRUCTION_MARKERS = [
  '根据以下术语表（可以为空）：',
  '参考以下术语表（可为空，格式为src->dst #备注）',
  '将下面的日文文本翻译成中文：',
  '将下面的日文文本根据对应关系和备注翻译成中文：',
  '将下面的日文文本根据上述术语表的对应关系和备注翻译成中文：',
  '将下面的文本从日文翻译成简体中文：',
  '以下是上下文的参考，**只用于理解语境**（人物关系、称谓、语气、前后呼应）。',
  '请只输出【本次要翻译的是这一句】那一条的译文，不要翻译或复述其余内容：',
  '【本次要翻译的是这一句】',
];

/** 检查结果是否把应用生成的指令模板复述成译文。 */
function validateSakuraTranslation(result, source){
  const repeated = SAKURA_INSTRUCTION_MARKERS.find(marker => result.includes(marker) && !source.includes(marker));
  if (repeated){
    throw new Error('Sakura 返回内容包含提示词指令，已拒绝作为译文写入。');
  }
  return result;
}

// 解析两种响应的 content(Sakura 版错误文案)
export function parseSakuraResponse(data){
  if (data && data.error) throw new Error('Sakura 返回错误: ' + data.error);
  if (data && data.choices && data.choices[0] && data.choices[0].message && typeof data.choices[0].message.content === 'string'){
    return data.choices[0].message.content.trim();
  }
  if (data && typeof data.content === 'string'){
    return data.content.trim();
  }
  throw new Error('Sakura 返回了无法识别的响应。');
}

/* ---- 端口探测 ---- */

export const SAKURA_COMMON_PORTS = [8080, 5000, 8000, 8888, 11434, 18080];

/** 探测本机常见端口,返回有 HTTP 服务响应的端口列表 */
export async function probeSakuraPorts(ports){
  const list = ports || SAKURA_COMMON_PORTS;
  const results = [];
  for (const port of list){
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1200);
      const r = await fetch('http://127.0.0.1:' + port + '/', { signal: ctrl.signal });
      clearTimeout(t);
      if (r.status >= 200 && r.status < 600) results.push(port);
    } catch (e){
      // 连接拒绝/超时 → 该端口无服务
    }
  }
  return results;
}

/* ---- 配置(providers 结构 + 旧结构迁移) ---- */

const configs = { llm: null, sakura: null };

function normalizeProviderConfig(id, cfg){
  const d = id === 'llm' ? LLM_DEFAULTS : SAKURA_DEFAULTS;
  const c = { ...d, ...(cfg || {}) };
  if (id === 'llm'){
    c.baseUrl = String(c.baseUrl || '').trim();
    c.model = String(c.model || '').trim();
    c.apiKey = String(c.apiKey || '');
    c.temperature = Number.isFinite(Number(c.temperature)) ? Number(c.temperature) : d.temperature;
    c.topP = Number.isFinite(Number(c.topP)) ? Number(c.topP) : d.topP;
    c.maxTokens = Number.isFinite(Number(c.maxTokens)) && c.maxTokens > 0 ? Number(c.maxTokens) : d.maxTokens;
    c.frequencyPenalty = Number.isFinite(Number(c.frequencyPenalty)) ? Number(c.frequencyPenalty) : d.frequencyPenalty;
    c.contextTurns = Number.isFinite(Number(c.contextTurns)) ? Math.max(0, Math.min(20, Number(c.contextTurns))) : 0;
    c.streaming = !!c.streaming;
    c.useGlossary = c.useGlossary !== false;
    c.useFullGlossary = c.useFullGlossary === true;
  } else {
    c.host = String(c.host || '').trim() || d.host;
    c.model = String(c.model || '').trim();
    c.promptVersion = SAKURA_PROMPT_VERSIONS.includes(c.promptVersion) ? c.promptVersion : 'auto';
    c.useGlossary = c.useGlossary !== false;
    c.streaming = !!c.streaming;
    c.temperature = Number.isFinite(Number(c.temperature)) ? Number(c.temperature) : d.temperature;
    c.topP = Number.isFinite(Number(c.topP)) ? Number(c.topP) : d.topP;
    c.maxTokens = Number.isFinite(Number(c.maxTokens)) && c.maxTokens > 0 ? Number(c.maxTokens) : d.maxTokens;
  }
  c.hideThinking = c.hideThinking !== false;
  c.autoNormalize = c.autoNormalize !== false;
  c.extraHeaders = typeof c.extraHeaders === 'string'
    ? c.extraHeaders
    : (c.extraHeaders && typeof c.extraHeaders === 'object' ? JSON.stringify(c.extraHeaders) : '');
  c.extraBody = typeof c.extraBody === 'string'
    ? c.extraBody
    : (c.extraBody && typeof c.extraBody === 'object' ? JSON.stringify(c.extraBody) : '');
  // 批量策略与超时与 Provider 无关，两个引擎都要归一化（Q6）
  c.batchMode = normalizeBatchMode(c.batchMode);
  c.batchSize = normalizeBatchSize(c.batchSize);
  c.timeoutMs = normalizeTimeoutMs(c.timeoutMs);
  return c;
}

/**
 * 旧设置结构 → 新结构(纯函数,可单测)。
 * 旧: { provider?, sakura?: {host,useGlossary} } → 新: { provider, providers:{llm,sakura} }
 */
export function migrateMtSettings(mt){
  const src = (mt && typeof mt === 'object') ? mt : {};
  const providers = { ...(src.providers || {}) };
  if (!providers.sakura && src.sakura){
    providers.sakura = {
      host: src.sakura.host,
      useGlossary: src.sakura.useGlossary !== false,
    };
  }
  if (!providers.llm) providers.llm = {};
  return {
    provider: (src.provider === 'llm' || src.provider === 'sakura') ? src.provider : 'sakura',
    providers,
  };
}

/** 加载所有 Provider 配置(含旧结构一次性迁移),刷新内存缓存。initMT 时调用。 */
export async function ensureProviderConfigs(){
  const mt = await getMTSettings();
  if (!mt.providers){
    const migrated = migrateMtSettings(mt);
    mt.provider = migrated.provider;
    mt.providers = migrated.providers;
    await saveMTSettings(mt);
  }
  configs.sakura = normalizeProviderConfig('sakura', mt.providers.sakura);
  configs.llm = normalizeProviderConfig('llm', mt.providers.llm);
  resetLlmContext();
  return configs;
}

/** 读取某 Provider 配置(副本) */
export async function getProviderConfig(id){
  if (!configs[id]) await ensureProviderConfigs();
  return { ...configs[id] };
}

/** 保存某 Provider 配置(内存 + settings.mt.providers[id]) */
export async function setProviderConfig(id, cfg){
  await ensureProviderConfigs();
  configs[id] = normalizeProviderConfig(id, cfg);
  if (id === 'llm') resetLlmContext();
  const mt = await getMTSettings();
  mt.providers[id] = configs[id];
  await saveMTSettings(mt);
  return { ...configs[id] };
}

// 兼容旧调用方
export async function getSakuraConfig(){ return getProviderConfig('sakura'); }
export async function setSakuraConfig(cfg){ return setProviderConfig('sakura', cfg); }

function currentSakuraConf(){
  return configs.sakura || SAKURA_DEFAULTS;
}

/* ---- 实际调用 ---- */

// 翻译发送给模型的原文: 对话(首尾带「」)只发括号内的内容,旁白直接发原文
export function extractQuoteContent(text){
  const s = String(text);
  if (s.startsWith('「') && s.endsWith('」')) return s.slice(1, -1);
  return s;
}

/** 单次调用的超时：显式给出就用它（测试与临时放宽用），否则取配置值 */
function resolveTimeout(opts, conf){
  if (opts && opts.timeoutMs !== undefined && opts.timeoutMs !== null && opts.timeoutMs !== ''){
    const v = Number(opts.timeoutMs);
    if (Number.isFinite(v) && v > 0) return v;
  }
  return conf && conf.timeoutMs ? conf.timeoutMs : MT_TIMEOUT_DEFAULT;
}

/** Sakura 核心调用(按配置版本构造提示词;流式时 onChunk 逐块回调) */
async function sakuraTranslateCore(text, glossary, onChunk, context, opts){
  const conf = currentSakuraConf();
  if (!conf.host) throw new Error('尚未配置 Sakura 本地服务。请先打开「⚙ 机翻配置」。');
  const version = resolveSakuraVersion(conf.promptVersion, conf.model);
  const gt = (conf.useGlossary && glossary && version !== 'v0.9')
    ? buildGlossaryText(glossary.names, glossary.terms, version) : '';
  const content = extractQuoteContent(text);
  const messages = buildSakuraMessagesV(content, gt, version);
  const result = await chatCompletions({
    base: conf.host,
    apiKey: '',
    model: conf.model || 'sakura',
    messages,
    params: { temperature: conf.temperature, topP: conf.topP, maxTokens: conf.maxTokens },
    streaming: !!(conf.streaming && onChunk),
    onChunk,
    hideThinking: conf.hideThinking !== false,
    extraHeaders: conf.extraHeaders,
    extraBody: conf.extraBody,
    legacyCompletion: true,
    legacyPrompt: messagesToChatMl(messages),
    timeoutMs: resolveTimeout(opts, conf),
    signal: opts && opts.signal,
  });
  return validateSakuraTranslation(result, content);
}

/** 翻译入口(供 UI 调用): 携带当前项目术语表;对话只发「」内原文 */
export async function sakuraTranslate(text, glossary, context){
  return sakuraTranslateCore(text, glossary, null, context);
}

const SakuraProvider = {
  id: 'sakura',
  name: 'Sakura 本地',
  isConfigured(){ const c = configs.sakura; return !!(c && c.host); },
  async translate(text, glossary, onChunk, context, opts){ return sakuraTranslateCore(text, glossary, onChunk, context, opts); },
  async translateBatch(texts, glossary, context, opts){
    const out = [];
    for (const t of texts){
      // 已停止就别再对后面的行发请求（省下的是本地算力和等待）
      if (opts && opts.signal && opts.signal.aborted) throw new MtAbortError();
      out.push(await sakuraTranslateCore(t, glossary, null, context, opts)); // 串行
    }
    return out;
  }
};

registerProvider(SakuraProvider);

/* ============================================================
   通用大模型 Provider 实例
   ============================================================ */

/**
 * 清空多轮上下文。
 *
 * 按会话桶隔离，并支持按 sessionKey 单独清空或全量清空；递增代次阻止在途旧请求回写。
 */
const DEFAULT_LLM_SESSION = '__default__';
const llmContextBuckets = new Map();
const llmContextGens = new Map();

function llmSessionKey(sessionKey){
  return sessionKey ? String(sessionKey) : DEFAULT_LLM_SESSION;
}

function bumpLlmContextGen(key){
  llmContextGens.set(key, (llmContextGens.get(key) || 0) + 1);
}

export function resetLlmContext(sessionKey){
  if (sessionKey !== undefined && sessionKey !== null && sessionKey !== ''){
    const key = llmSessionKey(sessionKey);
    llmContextBuckets.delete(key);
    bumpLlmContextGen(key);
    return;
  }
  for (const key of llmContextBuckets.keys()) bumpLlmContextGen(key);
  bumpLlmContextGen(DEFAULT_LLM_SESSION);
  llmContextBuckets.clear();
}

/** 当前多轮上下文快照（副本）。供 UI 观察与单测断言，避免直接暴露可变内部数组。 */
export function getLlmContext(sessionKey){
  const list = llmContextBuckets.get(llmSessionKey(sessionKey)) || [];
  return list.map(t => ({ ...t }));
}

const LlmProvider = {
  id: 'llm',
  name: '通用大模型',
  isConfigured(){
    const c = configs.llm;
    return !!(c && c.baseUrl && c.model);
  },
  async translate(text, glossary, onChunk, context, opts){
    const conf = configs.llm || LLM_DEFAULTS;
    if (!conf.baseUrl || !conf.model) throw new Error('尚未配置通用大模型接口。请在「⚙ 机翻配置」中填写接口地址与模型。');
    const system = buildLlmSystemPrompt(conf.systemPrompt);
    const gt = conf.useGlossary && glossary ? buildGlossaryText(glossary.names, glossary.terms) : '';
    const content = extractQuoteContent(text);
    const turns = Math.max(0, Number(conf.contextTurns) || 0);
    const sKey = llmSessionKey(opts && opts.sessionKey);
    const genBefore = llmContextGens.get(sKey) || 0;
    const bucket = llmContextBuckets.get(sKey) || [];
    const history = turns > 0 ? bucket.slice(-turns) : [];
    const streaming = !!(conf.streaming && onChunk);
    const out = await chatCompletions({
      base: conf.baseUrl,
      apiKey: pickApiKey(conf.apiKey, 'llm'),
      model: conf.model,
      messages: buildLlmMessages(content, gt, system, history, context || ''),
      params: {
        temperature: conf.temperature,
        topP: conf.topP,
        maxTokens: conf.maxTokens,
        frequencyPenalty: conf.frequencyPenalty,
      },
      streaming,
      onChunk,
      hideThinking: conf.hideThinking !== false,
      extraHeaders: conf.extraHeaders,
      extraBody: conf.extraBody,
      timeoutMs: resolveTimeout(opts, conf),
      signal: opts && opts.signal,
    });
    if (turns > 0 && !(opts && opts.signal && opts.signal.aborted) && (llmContextGens.get(sKey) || 0) === genBefore){
      const target = llmContextBuckets.get(sKey) || [];
      target.push({ user: content, assistant: out });
      if (target.length > turns) target.splice(0, target.length - turns);
      llmContextBuckets.set(sKey, target);
    }
    return out;
  },
  async translateBatch(texts, glossary, context, opts){
    const out = [];
    for (const t of texts){
      if (opts && opts.signal && opts.signal.aborted) throw new MtAbortError();
      out.push(await this.translate(t, glossary, null, context, opts)); // 串行,批量复用上下文
    }
    return out;
  }
};

registerProvider(LlmProvider);

/** 翻译一段文本。未配置时抛错,由调用方提示用户。onChunk 可选(流式逐块)。
 *  opts.signal 可选：用户停止时中断在途请求（AbortSignal）。 */
export async function translateText(providerId, text, glossary, onChunk, context, opts){
  const p = getProvider(providerId) || NotConfiguredProvider;
  if (!p.isConfigured()) throw new Error('尚未配置机器翻译服务。请在「⚙ 机翻配置」中配置。');
  return p.translate(text, glossary, onChunk, context, opts);
}

/** 受保护 token 出错时的中文说法（换行类丢失已在 restoreProtectedTokens 内回填，不在错误里）。 */
const TOKEN_ERROR_LABELS = {
  missing: '丢失', duplicate: '重复', reordered: '顺序改变',
  unknown: '出现未知占位符', 'invalid-mask': '保护信息无效',
};
const TOKEN_ROLE_LABELS = {
  'line-break': '换行标签', wait: '等待标签', position: '定位命令',
  font: '字体命令', command: '控制命令', ruby: '注音标签',
};

/** 把 token 级错误说成人话：哪个控制符、什么毛病（只报 code 的话用户看不出是哪个标签）。 */
function describeTokenError(error){
  if (!error) return '';
  const kind = TOKEN_ERROR_LABELS[error.code] || error.code;
  if (!error.value) return kind;
  return kind + '：' + (TOKEN_ROLE_LABELS[error.role] || '控制符') + ' ' + error.value;
}

/* ---------------- 边缘控制符剥离与缺失非换行控制符修补（内置纯函数） ---------------- */

const isNonBreakControl = token => token.protected && token.role !== 'line-break';
const isEdgeControl = token => isNonBreakControl(token) && token.role !== 'ruby';
const hasQuote = (text, [open, close]) => text.length >= open.length + close.length
  && text.startsWith(open) && text.endsWith(close);
const sameTokenValues = (left, right) => left.length === right.length && left.every((t, i) => t.value === right[i].value);

/** 剥离字符串首尾连续的非换行、非注音受保护控制符（保留普通空白与全角缩进） */
function splitEdgeControls(text, profile){
  const source = String(text ?? '');
  const tokens = tokenizeInline(source, profile);
  let first = 0;
  let last = tokens.length;
  while (first < last && isEdgeControl(tokens[first])) first++;
  while (last > first && isEdgeControl(tokens[last - 1])) last--;
  const start = first ? tokens[first - 1].end : 0;
  const end = last < tokens.length ? tokens[last].start : source.length;
  return {
    leading: source.slice(0, start),
    core: source.slice(start, end),
    trailing: source.slice(end),
  };
}

/** 拆解首尾边缘控制符与外层引号；按序拼接恒等于原串 */
function parseEnvelope(rawText, { quotePair = null, tokenProfile } = {}){
  const edge = splitEdgeControls(rawText, tokenProfile);
  const matched = quotePair && hasQuote(edge.core, quotePair);
  const [quoteOpen, quoteClose] = matched ? quotePair : ['', ''];
  const inner = matched
    ? splitEdgeControls(edge.core.slice(quoteOpen.length, edge.core.length - quoteClose.length), tokenProfile)
    : { leading: '', core: edge.core, trailing: '' };
  return {
    outerLeading: edge.leading,
    quoteOpen,
    innerLeading: inner.leading,
    focusBody: inner.core,
    innerTrailing: inner.trailing,
    quoteClose,
    outerTrailing: edge.trailing,
    structureBody: edge.core,
  };
}

/* ---------------- 控制字符清洗（传输边界，双向） ---------------- */

/**
 * 控制字符与不可见字符：C0/C1 控制符、DEL、格式符（零宽空格/BOM/软连字符/双向控制）、
 * 行/段分隔符 U+2028/2029、替换符 U+FFFD。
 * **不含** `<r>` / `[n]` / 字面量 `\n` 这类引擎标签 —— 它们是普通可见字符，由
 * mask/restore 体系保护，这里不能碰；字面量 `\n` 也刻意不删（会误伤路径等正文）。
 */
const CONTROL_CHARS_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\uFFFD\u200B-\u200F\u2060-\u2064\uFEFF\u00AD]/gu;

/** 删除全部控制字符与不可见字符。传输前清洗输入、采纳前清洗输出，共用这一个定义。 */
export function stripControlChars(text){
  return String(text == null ? '' : text).replace(CONTROL_CHARS_RE, '');
}

/**
 * 严格恢复并校对译文中的受保护控制符。
 *
 * 契约：
 * - 换行类（line-break）缺失允许由 `restoreProtectedTokens` 按源顺序回填；
 * - 控制命令（非换行）缺失、擅自新增裸命令、重复、乱序或残损/未知占位符，一律抛出 `MT_CONTROL_TOKEN_ERROR` 阻止自动写入。
 * 返回 `{ text, repaired, warnings }`。
 */
export function recoverProtectedTokens(translatedText, mask, originalBody, profile){
  const rawTranslated = String(translatedText == null ? '' : translatedText);
  const sourceBody = originalBody === undefined ? String((mask && mask.source) || '') : String(originalBody ?? '');
  const restored = restoreProtectedTokens(rawTranslated, mask);
  if (!restored.ok){
    const warnings = [...new Set((restored.errors || []).map(describeTokenError).filter(Boolean))];
    const err = new Error('机翻结果破坏了控制标记，已阻止写入：' + (warnings.join('；') || '控制符校验失败'));
    err.code = 'MT_CONTROL_TOKEN_ERROR';
    err.errors = restored.errors || [];
    err.warnings = warnings;
    throw err;
  }
  const expectedControls = tokenizeInline(sourceBody, profile).filter(isNonBreakControl);
  const actualControls = tokenizeInline(restored.text, profile).filter(isNonBreakControl);
  if (!sameTokenValues(expectedControls, actualControls)){
    const err = new Error('机翻结果擅自新增、遗漏或重排了控制命令，已阻止写入');
    err.code = 'MT_CONTROL_TOKEN_ERROR';
    err.expectedControls = expectedControls.map(t => t.value);
    err.actualControls = actualControls.map(t => t.value);
    err.warnings = ['控制命令不一致'];
    throw err;
  }
  return { text: restored.text, repaired: false, warnings: [] };
}

/** 翻译正文并保护 Galgame 行内控制标签；先剥离边缘纯控制符，句中非换行控制符严格校对并阻断非法写入。 */
export async function translateTextProtected(providerId, text, glossary, context, opts){
  const rawText = String(text ?? '');
  const env = parseEnvelope(rawText, opts);
  if (!env.structureBody.trim()){
    return rawText;
  }
  const mask = maskProtectedTokens(env.structureBody, opts?.tokenProfile);
  // 双向清洗：控制字符（含换行）不进模型，也不进译文。
  // 此时引擎标签已被遮蔽成占位符（占位符本身不含控制字符），清洗不伤保护体系；
  // 批量协议的换行在逐行清洗**之后**才拼装，所以也不会被误删。
  const translated = await translateText(providerId, stripControlChars(mask.text), glossary, null, context, opts);
  const recovered = recoverProtectedTokens(stripControlChars(String(translated)), mask, env.structureBody, opts?.tokenProfile);
  if (recovered.repaired && typeof opts?.onTokenWarning === 'function'){
    opts.onTokenWarning(recovered.warnings);
  }
  return env.outerLeading + recovered.text + env.outerTrailing;
}

/** 批量翻译。未配置时抛错。 */
export async function translateBatch(providerId, texts, glossary, context, opts){
  const p = getProvider(providerId) || NotConfiguredProvider;
  if (!p.isConfigured()) throw new Error('尚未配置机器翻译服务。请在「⚙ 机翻配置」中配置。');
  return p.translateBatch(texts, glossary, context, opts);
}

/* ============================================================
   批量策略（阻塞项 Q6）
   ------------------------------------------------------------
   'perLine'  —— 逐行串行（默认，最稳：每行单独一次请求，失败只影响那一行）
   'batched'  —— 每 N 行合并成**一次**请求，减少往返、省 token 与时间
   批次模式的对齐完全依赖返回里的行号，因此**任何对不上就整批放弃并回退逐行**，
   绝不猜对齐关系 —— 猜错等于把 A 的译文写到 B 行上，比慢一点严重得多。
   ============================================================ */

export const BATCH_MODES = ['perLine', 'batched'];
export const BATCH_SIZE_MIN = 2;
export const BATCH_SIZE_MAX = 20;
export const BATCH_SIZE_DEFAULT = 5;

/** 归一化批量策略，非法值回退逐行 */
export function normalizeBatchMode(mode){
  return BATCH_MODES.includes(mode) ? mode : 'perLine';
}

/** 归一化批次大小（未设置回退默认；非法值回退默认；其余钳到 2–20） */
export function normalizeBatchSize(n){
  if (n === null || n === undefined || n === '') return BATCH_SIZE_DEFAULT;
  const v = Number(n);
  if (!Number.isFinite(v)) return BATCH_SIZE_DEFAULT;
  return Math.min(BATCH_SIZE_MAX, Math.max(BATCH_SIZE_MIN, Math.round(v)));
}

/**
 * 批次请求的用户文本：带序号的原文清单 + 明确的格式要求。
 * 序号是**对齐的唯一依据**，所以格式要求必须写死、写明确。
 */
export function buildBatchUserText(lines){
  const list = Array.isArray(lines) ? lines : [];
  const head = '将下面 ' + list.length + ' 行日文逐行翻译成简体中文。'
    + '必须严格按「序号. 译文」的格式返回恰好 ' + list.length + ' 行；'
    + '不要合并行、不要增删行、不要输出原文、不要添加任何说明。';
  const body = list.map((t, i) => (i + 1) + '. ' + String(t == null ? '' : t)).join('\n');
  return head + '\n\n' + body;
}

/**
 * 解析「序号. 译文」清单。
 * 要求 1..n 全部命中且不重复，否则返回 null。
 * 容忍行首空白 / 项目符号 / 多种序号分隔写法。
 */
export function parseNumberedLines(text, n){
  const count = Math.floor(Number(n));
  if (!Number.isFinite(count) || count <= 0) return null;
  const out = new Array(count).fill(null);
  const seen = new Set();
  for (const raw of String(text == null ? '' : text).split(/\r?\n/)){
    const m = raw.match(/^\s*(?:[-*]\s*)?(\d{1,3})\s*[.、．:：)]\s*(.*)$/);
    if (!m) continue;
    const idx = Number(m[1]);
    if (!Number.isInteger(idx) || idx < 1 || idx > count) continue;
    if (seen.has(idx)) return null;
    seen.add(idx);
    out[idx - 1] = m[2].trim();
  }
  if (seen.size !== count) return null;
  if (out.some(v => v === null)) return null;
  return out;
}

/**
 * 批次翻译：把 N 行合成一次请求。
 * 逐行剥离边缘控制符后再遮蔽行内受保护标签并拼接；返回时仅在序号对齐失败时返回 null 回退逐行，
 * 序号对齐后对每行使用 recoverProtectedTokens 宽容恢复并无损拼回边缘控制符。
 * @param {object} [opts] { signal, onTokenWarning } —— 用户停止时中断在途请求
 * @returns {Promise<string[]|null>} 成功返回与 texts 等长的译文数组；序号对齐失败返回 null（调用方回退逐行）
 */
export async function translateLinesBatched(providerId, texts, glossary, context, opts){
  const lines = Array.isArray(texts) ? texts : [];
  if (!lines.length) return [];
  if (opts && opts.signal && opts.signal.aborted) throw new MtAbortError();
  const envs = lines.map(t => parseEnvelope(String(t == null ? '' : t), opts));
  const masks = envs.map(env => maskProtectedTokens(env.structureBody, opts?.tokenProfile));
  // 逐行清洗后再拼装：行内混入换行/控制符会直接破坏「序号. 译文」的对齐，
  // 是批次整批作废的常见原因，所以在拼包之前就掐掉。
  const payload = buildBatchUserText(masks.map(m => stripControlChars(m.text)));
  const raw = await translateText(providerId, payload, glossary, null, context, opts);
  const parsed = parseNumberedLines(raw, lines.length);
  if (!parsed) return null;                 // 行数/序号对不上 → 整批放弃
  const out = [];
  const warnings = [];
  for (let i = 0; i < lines.length; i++){
    if (!envs[i].structureBody.trim()){
      out.push(String(lines[i] == null ? '' : lines[i]));
      continue;
    }
    const cleanedLine = stripControlChars(parsed[i]);
    if (!cleanedLine.trim()) return null;
    // 输出侧同样逐行清洗（清洗整个 raw 会把序号行的分隔换行也删掉，破坏解析）
    const recovered = recoverProtectedTokens(cleanedLine, masks[i], envs[i].structureBody, opts?.tokenProfile);
    if (recovered.repaired) warnings.push(...recovered.warnings);
    out.push(envs[i].outerLeading + recovered.text + envs[i].outerTrailing);
  }
  if (warnings.length && typeof opts?.onTokenWarning === 'function'){
    opts.onTokenWarning([...new Set(warnings)]);
  }
  return out;
}
