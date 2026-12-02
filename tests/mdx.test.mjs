// MDX 适配器单元测试 — node:test + node:assert, 纯逻辑不依赖 DOM
// 运行: node --test tests/mdx.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';

import fsShim, { registerBuffer, unregisterBuffer } from '../src/core/node-shims/fs.js';
import zlibShim from '../src/core/node-shims/zlib.js';
import assertShim from '../src/core/node-shims/assert.js';
import { sanitizeMdxHtml, sanitizeCss, extractCssUrls, hydrateCssUrls,
  buildMdxResults, createMdxProvider, createPathMdxProvider,
  createTauriMdxProvider, createTauriMdd, mddPartPaths, createCompositeMdd,
  createDiskResourceMdd, diskResourceKeyCandidates, soundResourceKey,
  extractHtmlHeadword, displayHeadword, cleanGaijiMarkers, unifyCssFontSize,
  htmlToPlainText, decodeHtmlEntities,
  normalizeDictionaryColors, scopeDictionaryCss, normalizeDictionaryCss,
  mimeFromExt, srcToResourceKey, isMddResourceSrc, isEntryLink, isSoundLink, linkTarget } from '../src/core/mdx.js';
import { base64ToArrayBuffer } from '../src/core/fs.js';

/* ---------------- 词条交互纯逻辑 ---------------- */

test('mimeFromExt: 常见图片/音频扩展名 → MIME', () => {
  assert.equal(mimeFromExt('a.png'), 'image/png');
  assert.equal(mimeFromExt('a.jpg'), 'image/jpeg');
  assert.equal(mimeFromExt('a.svg'), 'image/svg+xml');
  assert.equal(mimeFromExt('a.mp3'), 'audio/mpeg');
  assert.equal(mimeFromExt('a.wav'), 'audio/wav');
  assert.equal(mimeFromExt('unknown.xyz'), 'application/octet-stream');
  assert.equal(mimeFromExt(''), 'application/octet-stream');
});

test('mimeFromExt: 附庸资源(css/字体/视频/文档)', () => {
  assert.equal(mimeFromExt('a.css'), 'text/css');
  assert.equal(mimeFromExt('f.woff'), 'font/woff');
  assert.equal(mimeFromExt('f.woff2'), 'font/woff2');
  assert.equal(mimeFromExt('f.ttf'), 'font/ttf');
  assert.equal(mimeFromExt('f.otf'), 'font/otf');
  assert.equal(mimeFromExt('v.mp4'), 'video/mp4');
  assert.equal(mimeFromExt('v.webm'), 'video/webm');
  assert.equal(mimeFromExt('d.pdf'), 'application/pdf');
});

/* ---------------- CSS 附庸资源: 消毒 / url 水化 ---------------- */

test('sanitizeCss: 去掉 @import/expression/javascript url,保留普通规则', () => {
  const dirty = [
    '@import url("http://evil/x.css");',
    'a { expression(alert(1)) }',
    '.x { background: url(javascript:evil()) }',
    '.y { color: red; }',
    '@font-face { font-family: F; src: url("f.woff2"); }',
  ].join('\n');
  const clean = sanitizeCss(dirty);
  assert.ok(!/@import/i.test(clean), '去 @import');
  assert.ok(!/expression/i.test(clean), '去 expression()');
  assert.ok(!/url\(javascript:/i.test(clean), '去可执行 url');
  assert.ok(clean.includes('color: red'), '保留普通规则');
  assert.ok(clean.includes('f.woff2'), '保留普通字体 url');
});





test('normalizeDictionaryColors: 黑白硬编码转为可随主题切换的变量', () => {
  const out = normalizeDictionaryColors('body{color:#000;background:#fff} table{border-color:#d4d4d4} .x{background:radial-gradient(white, silver)}');
  assert.ok(out.includes('color:var(--dict-ink)'));
  assert.ok(out.includes('background:var(--dict-surface)'));
  assert.ok(out.includes('border-color:#d4d4d4') || out.includes('border-color:var(--dict-border)'));
  assert.ok(out.includes('radial-gradient(var(--dict-surface), var(--dict-border))'));
});

test('normalizeDictionaryColors: 黑底白字反白块成对翻转,两主题都保持对比', () => {
  // 旧实现把白字映到 --dict-paper(深色主题下是深色),与黑底(翻成深色)叠在一起不可读
  const out = normalizeDictionaryColors('.inv{background:#000;color:#fff}');
  assert.ok(out.includes('background:var(--dict-surface-strong)'));
  assert.ok(out.includes('color:var(--dict-ink)'));
  assert.ok(!out.includes('var(--dict-paper)'));
});

test('normalizeDictionaryColors: !important 保留', () => {
  const out = normalizeDictionaryColors('.x{color: black !important;background:#fff !important}');
  assert.ok(out.includes('color: var(--dict-ink) !important'));
  assert.ok(out.includes('background:var(--dict-surface) !important'));
});

test('normalizeDictionaryColors: 命名颜色按语义映射', () => {
  const out = normalizeDictionaryColors('.a{color:navy}.b{color:blue}.c{background: antiquewhite}.d{color:steelblue}.e{color:gray}');
  // 极暗命名色 → ink
  assert.ok(out.includes('.a{color:var(--dict-ink)}'));
  // 中暗色相保留:混 --dict-lift(深色主题提亮,浅色主题原色)
  assert.ok(out.includes('color-mix(in srgb, blue, var(--dict-lift) var(--dict-lift-amt))'));
  assert.ok(out.includes('color-mix(in srgb, steelblue, var(--dict-lift) var(--dict-lift-amt))'));
  // 很浅的背景 → surface-soft
  assert.ok(out.includes('.c{background: var(--dict-surface-soft)}'));
  // 中间调灰字 → lift mix
  assert.ok(out.includes('color-mix(in srgb, gray, var(--dict-lift) var(--dict-lift-amt))'));
});

test('normalizeDictionaryColors: 深色下过暗字色 lift、过浅字色 drop(色相保留)', () => {
  const out = normalizeDictionaryColors('.a{color:#374151}.b{color:#d4d4d4}.c{color:#0B4CE5}');
  assert.ok(out.includes('color-mix(in srgb, #374151, var(--dict-lift) var(--dict-lift-amt))'));
  assert.ok(out.includes('color-mix(in srgb, #d4d4d4, var(--dict-drop) var(--dict-drop-amt))'));
  assert.ok(out.includes('color-mix(in srgb, #0B4CE5, var(--dict-lift) var(--dict-lift-amt))'));
});

test('normalizeDictionaryColors: border 简写里的颜色 token 也被映射', () => {
  const out = normalizeDictionaryColors('.a{border: 0.08em solid #000}.b{border-top:1px solid}');
  assert.ok(out.includes('border: 0.08em solid var(--dict-border)'));
  assert.ok(out.includes('border-top:1px solid')); // 无色 token 不动
});

test('normalizeDictionaryColors: 低透明度 rgba/未知值原样保留', () => {
  const out = normalizeDictionaryColors('.a{background-color: rgba(176, 127, 57, 0.1)}.b{color: rgba(0,0,0,0.6)}.c{color: text}');
  assert.ok(out.includes('rgba(176, 127, 57, 0.1)'));
  assert.ok(out.includes('rgba(0,0,0,0.6)'));
  assert.ok(out.includes('color: text')); // 无效值留给浏览器处理
});

test('normalizeDictionaryColors: 中间调背景保留,混色背景配 ink 字仍可读', () => {
  const out = normalizeDictionaryColors('.a{background-color: #606060;color:white}');
  assert.ok(out.includes('background-color: #606060'));
  assert.ok(out.includes('color:var(--dict-ink)'));
});

test('normalizeDictionaryColors: 渐变中的命名色按背景语义映射', () => {
  const out = normalizeDictionaryColors('.x{background: radial-gradient(blue 50%, white 100%)}');
  assert.ok(out.includes('radial-gradient(var(--dict-surface-strong) 50%, var(--dict-surface) 100%)'));
});

test('normalizeDictionaryColors: 多段 background 值只动颜色 token', () => {
  const out = normalizeDictionaryColors('.a{background:#000 url(bg.png) no-repeat}');
  assert.ok(out.includes('background:var(--dict-surface-strong) url(bg.png) no-repeat'));
});

test('scopeDictionaryCss: 将词典规则限制在独立词条容器内', () => {
  const css = 'body{font-size:16px}table, th{border:1px solid} @media screen { .headline { color:red } } @font-face{font-family:X;src:url(x.woff2)}';
  const out = scopeDictionaryCss(css, '.dc-html[data-dict-profile="demo"]');
  assert.ok(out.includes('.dc-html[data-dict-profile="demo"]{font-size:16px}'));
  assert.ok(out.includes('.dc-html[data-dict-profile="demo"] table, .dc-html[data-dict-profile="demo"] th'));
  assert.ok(out.includes('@media screen { .dc-html[data-dict-profile="demo"] .headline'));
  assert.ok(out.includes('@font-face{font-family:X;src:url(x.woff2)}'));
  assert.ok(!out.includes('body{font-size'));
});

test('normalizeDictionaryCss: 模板变量替换并统一字号', () => {
  const out = normalizeDictionaryCss('.midashi{font-size:$size$;color:$color$}', {
    tokens: { '$size$': '12px', '$color$': 'red' },
    scope: '.dc-html[data-dict-profile="kojien7"]',
  });
  assert.ok(out.includes('.dc-html[data-dict-profile="kojien7"] .midashi'));
  assert.ok(out.includes('font-size:0.75em'));
  assert.ok(out.includes('color:var(--dict-accent)'));
  assert.ok(!out.includes('$size$'));
});

test('extractCssUrls: 提取 url(…) 内联资源(去引号)', () => {
  const css = '.a{background:url(/img/a.png)}.b{font:url( "f.woff2" )}.c{src:url(\'x.ttf\')}';
  assert.deepEqual(extractCssUrls(css), ['/img/a.png', 'f.woff2', 'x.ttf']);
  assert.deepEqual(extractCssUrls('no url here'), []);
});

test('hydrateCssUrls: 本地 url → data URL,http/data 外部与缺失不动', () => {
  const css = '.a{background:url(/img/a.png)}.b{background:url(https://x/b.png)}.c{background:url(a.png)}';
  const resolve = (k) => k === 'img/a.png' ? { b64: 'QUJD', mime: 'image/png' } : null;
  const out = hydrateCssUrls(css, resolve);
  assert.ok(out.includes('url(data:image/png;base64,QUJD)'), '本地已水化');
  assert.ok(out.includes('url(https://x/b.png)'), 'http 外部保留');
  assert.ok(out.includes('url(a.png)'), '缺失资源保留');
});

test('srcToResourceKey: 去前导 / 或 \\ (MDD key 保留内部反斜杠)', () => {
  assert.equal(srcToResourceKey('/svg/accent.svg'), 'svg/accent.svg');
  assert.equal(srcToResourceKey('\\svg\\accent.svg'), 'svg\\accent.svg');
  assert.equal(srcToResourceKey('img/a.png'), 'img/a.png');
  assert.equal(srcToResourceKey(''), '');
});

test('isMddResourceSrc: 本地资源需要 MDD,外部协议不处理', () => {
  assert.equal(isMddResourceSrc('/svg/a.svg'), true);
  assert.equal(isMddResourceSrc('img/a.png'), true);
  assert.equal(isMddResourceSrc('https://x.com/a.png'), false);
  assert.equal(isMddResourceSrc('data:image/png;base64,xx'), false);
  assert.equal(isMddResourceSrc(''), false);
});

test('entry/sound 链接判断与目标提取', () => {
  assert.equal(isEntryLink('entry://食べる'), true);
  assert.equal(isEntryLink('entry://flower'), true);
  assert.equal(isEntryLink('sound://foo.mp3'), false);
  assert.equal(isSoundLink('sound://foo.mp3'), true);
  assert.equal(linkTarget('entry://食べる'), '食べる');
  assert.equal(linkTarget('sound://a/b.mp3'), 'a/b.mp3');
});

/* ---------------- fs shim(js-mdict 依赖的 openSync/readSync/closeSync) ---------------- */

test('fs shim: 注册 ArrayBuffer 后按 fd/position 读取(Uint8Array 与 DataView)', () => {
  const data = new Uint8Array(64);
  for (let i = 0; i < 64; i++) data[i] = i;
  registerBuffer('t://a', data.buffer.slice(0)); // 独立副本
  const fd = fsShim.openSync('t://a');
  assert.equal(typeof fd, 'number');

  const out = new Uint8Array(8);
  const n = fsShim.readSync(fd, out, { offset: 0, length: 8, position: 4 });
  assert.equal(n, 8);
  assert.deepEqual([...out], [4, 5, 6, 7, 8, 9, 10, 11]);

  // DataView 路径(readNumber 用法)
  const dv = new DataView(new ArrayBuffer(4));
  const n2 = fsShim.readSync(fd, dv, { length: 4, position: 10, offset: 0 });
  assert.equal(n2, 4);
  assert.equal(dv.getUint32(0), (10 << 24) | (11 << 16) | (12 << 8) | 13);

  // 越界只读可用部分
  const tail = new Uint8Array(8);
  assert.equal(fsShim.readSync(fd, tail, { length: 8, position: 60 }), 4);

  // BigInt position 也能读
  const b = new Uint8Array(2);
  fsShim.readSync(fd, b, { length: 2, position: BigInt(8) });
  assert.deepEqual([...b], [8, 9]);

  fsShim.closeSync(fd);
  assert.throws(() => fsShim.readSync(fd, new Uint8Array(1), { length: 1, position: 0 }), /无效 fd/);
  unregisterBuffer('t://a');
  assert.throws(() => fsShim.openSync('t://a'), /未注册/);
});

test('zlib shim: inflateSync 与 node:zlib deflate 往返', () => {
  const raw = Buffer.from('芍药不是药,牡丹才是丹。'.repeat(40), 'utf8');
  const packed = new Uint8Array(deflateSync(raw));
  const restored = zlibShim.inflateSync(packed);
  assert.equal(Buffer.from(restored).toString('utf8'), raw.toString('utf8'));
});

test('assert shim: 条件为假抛错', () => {
  assert.doesNotThrow(() => assertShim(1 === 1, 'ok'));
  assert.throws(() => assertShim(false, '坏格式'), /坏格式/);
});

/* ---------------- MDX 结果映射(注入桩实例) ---------------- */

test('buildMdxResults: 精确命中返回消毒后的 HTML 释义', async () => {
  const inst = {
    lookup: (w) => w === 'honda' ? { keyText: 'HONDA', definition: '<b>本</b>田<script>alert(1)</script>' } : { keyText: '', definition: null },
    prefix: () => [],
  };
  const rs = await buildMdxResults(inst, 'HONDA', 'D');
  assert.equal(rs.length, 1);
  assert.equal(rs[0].headword, 'HONDA');
  assert.equal(rs[0].source, 'D');
  // Node 无 DOMParser → sanitize 原样返回;浏览器冒烟再验消毒
  assert.ok(rs[0].senses[0].html.includes('<b>本</b>田'));
});

test('buildMdxResults: 无精确命中走小写兜底,再不行走前缀补全', async () => {
  const calls = [];
  const inst = {
    lookup: (w) => {
      calls.push(w);
      return w === 'apple' ? { keyText: 'apple', definition: '<p>苹果</p>' } : { keyText: '', definition: null };
    },
    prefix: (w) => w === 'app' ? [
      { keyText: 'apple' }, { keyText: 'application' }, { keyText: 'appstore' },
    ] : [],
    fetch: (item) => ({ keyText: item.keyText, definition: '<i>' + item.keyText + '</i>' }),
  };
  // 大小写兜底: APPLE → apple 命中
  const rs = await buildMdxResults(inst, 'APPLE', 'D');
  assert.equal(rs.length, 1);
  assert.equal(rs[0].headword, 'apple');
  // 前缀补全: appl 无命中 → prefix('appl') 空则空(此桩只在 'app' 有前缀)
  const rs2 = await buildMdxResults(inst, 'appl', 'D');
  assert.equal(rs2.length, 0);
  // 前缀补全: app → 3 条
  const rs3 = await buildMdxResults(inst, 'APP', 'D');
  assert.equal(rs3.length, 3);
  assert.deepEqual(rs3.map(r => r.headword), ['apple', 'application', 'appstore']);
  // 空词安全
  assert.deepEqual(await buildMdxResults(inst, '', 'D'), []);
});

test('buildMdxResults: 查询抛异常按未命中处理,不炸整个查询', async () => {
  const inst = {
    lookup: () => { throw new Error('corrupt'); },
    prefix: () => [{ keyText: 'x' }],
    fetch: () => { throw new Error('corrupt too'); },
  };
  const rs = await buildMdxResults(inst, '任意', 'D');
  assert.deepEqual(rs, []);
});

test('sanitizeMdxHtml: Node 无 DOMParser 时原样返回(浏览器行为由冒烟验证)', () => {
  if (typeof DOMParser === 'undefined'){
    assert.equal(sanitizeMdxHtml('<b>x</b>'), '<b>x</b>');
  }
});

test('buildMdxResults: @@@LINK 变体词跟随到主词条(含循环保护)', async () => {
  const dict = {
    花火: { keyText: '花火', definition: '@@@LINK=はなび' },
    はなび: { keyText: 'はなび', definition: '<div>烟花本义</div>' },
    a: { keyText: 'a', definition: '@@@LINK=b' },
    b: { keyText: 'b', definition: '@@@LINK=a' }, // 循环引用
    c: { keyText: 'c', definition: '@@@LINK=不存在' },
  };
  const inst = {
    lookup: (w) => dict[w] || { keyText: '', definition: null },
    prefix: () => [],
  };
  // 变体 → 主词条
  const rs = await buildMdxResults(inst, '花火', 'D');
  assert.equal(rs.length, 1);
  assert.equal(rs[0].headword, '花火 → はなび');
  assert.ok(rs[0].senses[0].html.includes('烟花本义'));
  // 目标词头是内部 ID(Jitendex 风格)时标题直接显示查询词
  const inst2 = {
    lookup: (w) => w === '食べる' ? { keyText: '食べる', definition: '@@@LINK=@jitendex-1358280' }
      : { keyText: '@jitendex-1358280', definition: '<div>食</div>' }, // 目标键的 keyText 就是内部 ID
    prefix: () => [],
  };
  const rsInt = await buildMdxResults(inst2, '食べる', 'D');
  assert.equal(rsInt[0].headword, '食べる', '内部 ID 目标不显示 @…');
  // 循环引用: 跟随失败 → 按无命中处理(前缀空 → 空结果)
  const rs2 = await buildMdxResults(inst, 'a', 'D');
  assert.deepEqual(rs2, []);
  // 目标不存在 → 空结果
  const rs3 = await buildMdxResults(inst, 'c', 'D');
  assert.deepEqual(rs3, []);
});

test('buildMdxResults: 纯数字内部 ID 目标(明镜)用 HTML 真实词头', async () => {
  // 明镜: 食べる → @@@LINK=38658,数字 key 的释义里含 <headword> 真实词头
  const dict = {
    食べる: { keyText: '食べる', definition: '@@@LINK=38658' },
    38658: {
      keyText: '38658',
      definition: '<html><body><div class="head"><head2><headword class="カナ">た・べる</headword><headword class="表記"><red>【</red>食べる<red>】</red></headword></head2></div><div class="body"><meaning>固形物をかんで飲み込む。</meaning></div></body></html>',
    },
  };
  const inst = { lookup: (w) => dict[w] || { keyText: '', definition: null }, prefix: () => [] };
  const rs = await buildMdxResults(inst, '食べる', '明鏡');
  assert.equal(rs.length, 1);
  assert.equal(rs[0].headword, 'た・べる【食べる】', '应显示 HTML 内真实词头而非数字 ID');
  assert.ok(rs[0].senses[0].html.includes('固形物'));
  // 数字 ID 目标但 HTML 无 headword → 回退查询词
  const inst2 = { lookup: (w) => w === 'x' ? { keyText: 'x', definition: '@@@LINK=123' } : { keyText: '123', definition: '<div>无词头</div>' }, prefix: () => [] };
  const rs2 = await buildMdxResults(inst2, 'x', 'D');
  assert.equal(rs2[0].headword, 'x', '无 headword 时回退查询词');
});

test('extractHtmlHeadword / displayHeadword: 纯逻辑', () => {
  assert.equal(extractHtmlHeadword('<div class="head"><headword class="カナ">た・べる</headword><headword>【食べる】</headword></div>'), 'た・べる【食べる】');
  // <red> 装饰标签直接剔除不留空格
  assert.equal(extractHtmlHeadword('<headword><red>【</red>食べる<red>】</red></headword>'), '【食べる】');
  // 只取前两个 headword,跳过子見出し(惯用句)
  assert.equal(
    extractHtmlHeadword('<headword class="カナ">みる</headword><headword class="表記">【見る】</headword><headword class="子見出し">⦿見ぬが花</headword>'),
    'みる【見る】',
  );
  assert.equal(extractHtmlHeadword('<div>没有词头标签</div>'), '');
  assert.equal(extractHtmlHeadword(''), '');
  // displayHeadword: 内部 ID → HTML 词头;无词头 → 查询词;普通词头原样
  assert.equal(displayHeadword('38658', '<headword>たべる</headword>', '食べる'), 'たべる');
  assert.equal(displayHeadword('@jitendex-123', '<div>x</div>', '食べる'), '食べる');
  assert.equal(displayHeadword('食べる', '<div>x</div>', '食べる'), '食べる');
});

test('cleanGaijiMarkers: 清除 〓XXXX 外字占位标记', () => {
  // XSJRH 外字标记: 〓 + 4位十六进制 + ASCII 描述
  assert.equal(cleanGaijiMarkers('ベアルック【〓F18D bare+look】'), 'ベアルック【bare+look】');
  assert.equal(cleanGaijiMarkers('ブックカバー【〓F18D book+cover】'), 'ブックカバー【book+cover】');
  assert.equal(cleanGaijiMarkers('〓F18D bare+look'), 'bare+look');
  // 无标记原样
  assert.equal(cleanGaijiMarkers('た・べる【食べる】'), 'た・べる【食べる】');
  assert.equal(cleanGaijiMarkers(''), '');
  assert.equal(cleanGaijiMarkers(null), '');
  // 通过 displayHeadword 生效(普通词头也净化)
  assert.equal(displayHeadword('ベアルック【〓F18D bare+look】', '<div>x</div>', 'ベアルック'), 'ベアルック【bare+look】');
});

test('unifyCssFontSize: 固定 px/rem 字号转 em,随容器缩放', () => {
  // XSJRH 的 12px/14px 固定字号 → em(基准 16px)
  assert.equal(unifyCssFontSize('.xsjrh-fbox{font-size:12px}'), '.xsjrh-fbox{font-size:0.75em}');
  assert.equal(unifyCssFontSize('.xsjrh-exbox{font-size:14px}'), '.xsjrh-exbox{font-size:0.875em}');
  // jitendex 的 rem → em(相对根元素 → 相对容器)
  assert.equal(unifyCssFontSize('.word{font-size:0.7rem}'), '.word{font-size:0.7em}');
  assert.equal(unifyCssFontSize('.word{font-size:1.3rem}'), '.word{font-size:1.3em}');
  // 不碰 padding/margin 等其他 px
  assert.equal(unifyCssFontSize('.a{font-size:12px;padding:4px 8px;margin-top:2px}'), '.a{font-size:0.75em;padding:4px 8px;margin-top:2px}');
  // em/相对值原样
  assert.equal(unifyCssFontSize('.b{font-size:1.4em;line-height:1.7}'), '.b{font-size:1.4em;line-height:1.7}');
  // 空/无字号
  assert.equal(unifyCssFontSize(''), '');
  assert.equal(unifyCssFontSize(null), '');
  // 小数 px
  assert.equal(unifyCssFontSize('.c{font-size:13.5px}'), '.c{font-size:0.844em}');
});

test('createMdxProvider: 非 ArrayBuffer 直接拒绝', async () => {
  await assert.rejects(() => createMdxProvider({ name: 'x', buffer: '不是buffer' }), /ArrayBuffer/);
});

/* ---------------- 懒加载 Provider(浏览器版 fetch 路径) ---------------- */

test('createPathMdxProvider: loadBuffer 失败时查询报错且可重试', async () => {
  let calls = 0;
  const p = createPathMdxProvider({
    name: 'X',
    loadBuffer: async () => { calls++; throw new Error('文件不见了'); },
  });
  assert.equal(p.isConfigured(), true, '路径已知即视为已配置');
  assert.equal(p.isLoaded(), false);
  await assert.rejects(() => p.lookup('词'), /文件不见了/);
  await assert.rejects(() => p.lookup('词'), /文件不见了/); // 失败不粘住,下次查询重试
  assert.equal(calls, 2);
});

test('createPathMdxProvider: 并发查询只触发一次 loadBuffer', async () => {
  let calls = 0;
  const p = createPathMdxProvider({
    name: 'X',
    loadBuffer: () => new Promise((_, reject) => setTimeout(() => { calls++; reject(new Error('读不了')); }, 50)),
  });
  await Promise.allSettled([p.lookup('a'), p.lookup('b'), p.lookup('c')]);
  assert.equal(calls, 1, '加载中并发去重');
});

/* ---------------- 桌面版 Tauri Provider(注入 invoke 桩) ---------------- */

/** 构造 Tauri 命令桩:记录调用,按 (cmd, args) 返回配置的结果。 */
function fakeInvoke(handlers, log){
  const calls = log || [];
  return async function invoke(cmd, args){
    calls.push({ cmd, args });
    const h = handlers[cmd];
    if (typeof h === 'function') return h(args);
    if (h !== undefined) return h;
    throw new Error('未处理的命令 ' + cmd);
  };
}

test('createTauriMdxProvider: 惰性 open——首次查询才 mdx_open,并发查询只开一次', async () => {
  let opens = 0;
  const log = [];
  const invoke = fakeInvoke({
    mdx_open: () => { opens++; return 7; },
    mdx_lookup: () => ({ key_text: 'honda', definition: '<b>本</b>田' }),
    mdx_prefix: () => [],
  }, log);
  const p = createTauriMdxProvider({ name: 'D', path: 'C:\\a.mdx', invokeImpl: invoke });
  assert.equal(p.isLoaded(), false, '未查询前不 open');
  // 并发 3 次查询: 只 open 一次
  const rs = await Promise.all([p.lookup('honda'), p.lookup('honda'), p.lookup('honda')]);
  assert.equal(opens, 1);
  assert.equal(rs[0][0].headword, 'honda');
  assert.ok(rs[0][0].senses[0].html.includes('<b>本</b>田'));
  assert.equal(rs[0][0].source, 'D');
  assert.equal(log[0].cmd, 'mdx_open');
  assert.equal(log[0].args.path, 'C:\\a.mdx');
});

test('createTauriMdxProvider: open 失败报错并缓存,不重复尝试', async () => {
  let opens = 0;
  const invoke = fakeInvoke({ mdx_open: () => { opens++; throw new Error('解析失败'); } });
  const p = createTauriMdxProvider({ name: 'D', path: 'C:\\bad.mdx', invokeImpl: invoke });
  await assert.rejects(() => p.lookup('词'), /MDX 文件解析失败\(D\)/);
  await assert.rejects(() => p.lookup('词'), /MDX 文件解析失败\(D\)/);
  assert.equal(opens, 1, 'open 失败后缓存,不再重试');
  assert.equal(p.isLoaded(), false);
});

test('createTauriMdxProvider: 未命中走 mdx_prefix 前缀补全(与浏览器版一致)', async () => {
  const log = [];
  const dict = {
    apple: '<p>苹果</p>', application: '<i>应用</i>', appstore: '<b>商店</b>',
  };
  const invoke = fakeInvoke({
    mdx_open: () => 1,
    mdx_lookup: (a) => dict[a.word] ? { key_text: a.word, definition: dict[a.word] } : null,
    mdx_prefix: (a) => a.word === 'app' ? ['apple', 'application', 'appstore'] : [],
  }, log);
  const p = createTauriMdxProvider({ name: 'D', path: 'C:\\x.mdx', invokeImpl: invoke });
  // 精确命中
  const hit = await p.lookup('apple');
  assert.equal(hit.length, 1);
  assert.equal(hit[0].headword, 'apple');
  // 未命中 → prefix('app') → 逐词 lookup
  const rs = await p.lookup('app');
  assert.deepEqual(rs.map(r => r.headword), ['apple', 'application', 'appstore']);
  const cmds = log.filter(c => c.cmd === 'mdx_prefix');
  assert.equal(cmds.length, 1);
  assert.equal(cmds[0].args.limit, 6);
  // 前缀为空 → 空结果
  const empty = await p.lookup('zzz');
  assert.deepEqual(empty, []);
});

test('createTauriMdxProvider: dispose 释放句柄,之后可重新 open', async () => {
  const log = [];
  let opens = 0;
  const invoke = fakeInvoke({
    mdx_open: () => { opens++; return 5; },
    mdx_lookup: () => null,
    mdx_prefix: () => [],
    mdx_close: () => {},
  }, log);
  const p = createTauriMdxProvider({ name: 'D', path: 'C:\\x.mdx', invokeImpl: invoke });
  await p.lookup('a');
  p.dispose();
  assert.equal(p.isLoaded(), false);
  // dispose 的 mdx_close 是异步 fire-and-forget,等一个宏任务
  await new Promise(r => setTimeout(r, 0));
  assert.ok(log.some(c => c.cmd === 'mdx_close' && c.args.handle === 5));
  // dispose 后再查询 → 重新 open
  await p.lookup('b');
  assert.equal(opens, 2);
});

test('createTauriMdd: 惰性 open,resourceB64 返回 base64,resource 转 ArrayBuffer', async () => {
  const log = [];
  const b64 = Buffer.from([1, 2, 3]).toString('base64');
  const invoke = fakeInvoke({
    mdd_open: () => 3,
    mdd_resource: (a) => a.key === 'svg/a.svg' ? b64 : null,
    mdd_close: () => {},
  }, log);
  const mdd = createTauriMdd({ name: 'D 资源', path: 'C:\\x.mdd', invokeImpl: invoke });
  assert.equal(await mdd.resourceB64('svg/a.svg'), b64);
  const ab = await mdd.resource('svg/a.svg');
  assert.deepEqual([...new Uint8Array(ab)], [1, 2, 3]);
  assert.equal(await mdd.resource('缺的'), null);
  mdd.dispose();
  await new Promise(r => setTimeout(r, 0));
  assert.ok(log.some(c => c.cmd === 'mdd_close' && c.args.handle === 3));
  assert.equal(log[0].cmd, 'mdd_open');
  assert.equal(log[0].args.path, 'C:\\x.mdd');
});

/* ---------------- base64 → ArrayBuffer(桌面版 MDX 读文件解码) ---------------- */

test('base64ToArrayBuffer: 字节往返', () => {
  const src = new Uint8Array([0, 1, 2, 127, 200, 250, 255]);
  const b64 = Buffer.from(src).toString('base64');
  const back = new Uint8Array(base64ToArrayBuffer(b64));
  assert.deepEqual([...back], [...src]);
  assert.equal(base64ToArrayBuffer('').byteLength, 0);
});

/* ================= 分卷 MDD 与磁盘资源兜底 ================= */

test('mddPartPaths: 主卷 + 分卷候选;非 .mdx 返回空', () => {
  assert.deepEqual(mddPartPaths('D:/dict/大词泉/DJS.mdx'), [
    'D:/dict/大词泉/DJS.mdd',
    'D:/dict/大词泉/DJS.1.mdd',
    'D:/dict/大词泉/DJS.2.mdd',
    'D:/dict/大词泉/DJS.3.mdd',
    'D:/dict/大词泉/DJS.4.mdd',
    'D:/dict/大词泉/DJS.5.mdd',
    'D:/dict/大词泉/DJS.6.mdd',
    'D:/dict/大词泉/DJS.7.mdd',
    'D:/dict/大词泉/DJS.8.mdd',
    'D:/dict/大词泉/DJS.9.mdd',
  ]);
  assert.deepEqual(mddPartPaths('D:/dict/a.txt'), []);
  assert.deepEqual(mddPartPaths(''), []);
  assert.deepEqual(mddPartPaths(null), []);
});

function fakePart(name, hits){
  const missing = [];
  return {
    name, missing,
    async resourceB64(key){ if (hits[key]) return 'b64:' + name + ':' + key; missing.push(key); return null; },
    async resource(key){ return await this.resourceB64(key) ? 'buf' : null; },
    disposed: false,
    dispose(){ this.disposed = true; },
  };
}

test('createCompositeMdd: 按顺序取第一个命中,空值与抛错都继续向后', async () => {
  const a = fakePart('A', { 'k1': 1 });
  const b = {
    name: 'B',
    async resourceB64(key){ if (key === 'k1') throw new Error('boom'); return key === 'k2' ? 'b64:B:k2' : null; },
    async resource(key){ return key === 'k2' ? 'buf' : null; },
    dispose(){},
  };
  const c = fakePart('C', {});
  const m = createCompositeMdd([a, b, c]);
  assert.equal(await m.resourceB64('k1'), 'b64:A:k1');   // 第一源命中
  assert.equal(await m.resourceB64('k2'), 'b64:B:k2');   // 第一源未命中且第二源抛错 → 第三源
  assert.equal(await m.resourceB64('nope'), null);       // 全部未命中
  m.dispose();
  assert.equal(a.disposed, true);
  assert.equal(c.disposed, true);   // b 的 dispose 是空操作桩,不在此断言
  // 空数组/非数组也不炸
  assert.equal(await createCompositeMdd([]).resourceB64('k'), null);
  assert.equal(await createCompositeMdd(null).resource('k'), null);
});

test('diskResourceKeyCandidates: 完整相对路径 + 文件名兜底;拒绝穿越', () => {
  const BS = String.fromCharCode(92); // 反斜杠(Windows 路径分隔)
  assert.deepEqual(diskResourceKeyCandidates(BS + 'image' + BS + 'dictionary' + BS + 'a.png'),
    ['image/dictionary/a.png', 'a.png']);
  assert.deepEqual(diskResourceKeyCandidates('KogoGaiji.ttf'), ['KogoGaiji.ttf']);
  assert.deepEqual(diskResourceKeyCandidates('/a/b/c.ttf'), ['a/b/c.ttf', 'c.ttf']);
  assert.deepEqual(diskResourceKeyCandidates('../secret'), []);
  assert.deepEqual(diskResourceKeyCandidates('a/../../b'), []);
  assert.deepEqual(diskResourceKeyCandidates(''), []);
  assert.deepEqual(diskResourceKeyCandidates(null), []);
});

test('createDiskResourceMdd: 子目录 key 与文件名兜底都能命中,未命中返回 null', async () => {
  const BS = String.fromCharCode(92);
  const reads = [];
  const resolver = createDiskResourceMdd({
    name: '磁盘资源',
    dir: 'D:/dict/古語大辞典',
    readB64: async (p) => {
      reads.push(p);
      if (p === 'D:/dict/古語大辞典/KogoGaiji.ttf') return 'b64:font';
      if (p === 'D:/dict/古語大辞典/image/dictionary/a.png') return 'b64:img';
      return null;
    },
  });
  assert.equal(await resolver.resourceB64('KogoGaiji.ttf'), 'b64:font');
  assert.equal(await resolver.resourceB64(BS + 'image' + BS + 'dictionary' + BS + 'a.png'), 'b64:img');   // 子目录 key
  assert.equal(await resolver.resourceB64(BS + 'nothing' + BS + 'here.wav'), null);
  // 未命中时尝试过完整路径与文件名两个候选
  assert.ok(reads.includes('D:/dict/古語大辞典/nothing/here.wav'));
  assert.ok(reads.includes('D:/dict/古語大辞典/here.wav'));
  // 穿越路径不会产生任何读取
  reads.length = 0;
  assert.equal(await resolver.resourceB64('../secret'), null);
  assert.deepEqual(reads, []);
});

/* ================= 发音 key(sound:// 协议头剥离) ================= */

test('soundResourceKey: 剥掉 sound:// 协议头与斜杠,data-sound 裸 key 兼容', () => {
  // 大词泉词条的真实形态: <a href="sound://s00013366.aac">
  assert.equal(soundResourceKey('sound://s00013366.aac'), 's00013366.aac');
  assert.equal(soundResourceKey('SOUND://s00013366.aac'), 's00013366.aac');   // 大小写不敏感
  assert.equal(soundResourceKey('sound:///audio/s00013366.aac'), 'audio/s00013366.aac');
  // data-sound 里已存裸 key → 原样保留
  assert.equal(soundResourceKey('s00013366.aac'), 's00013366.aac');
  assert.equal(soundResourceKey('/audio/s00013366.aac'), 'audio/s00013366.aac');
  assert.equal(soundResourceKey(''), '');
  assert.equal(soundResourceKey(null), '');
  // mime 覆盖 .aac(发音文件的真实扩展名)
  assert.equal(mimeFromExt('s00013366.aac'), 'audio/aac');
});

/* ---------------- htmlToPlainText：释义 HTML → 纯文本（供 Anki/术语用） ---------------- */

test('htmlToPlainText: 去标签保留文本', () => {
  assert.equal(htmlToPlainText('<b>太い</b>'), '太い');
  assert.equal(htmlToPlainText('<span class="x">あ</span><span>い</span>'), 'あい');
  assert.equal(htmlToPlainText('素のテキスト'), '素のテキスト');
});

test('htmlToPlainText: 块级标签与 <br> 变成换行（保留可读分行）', () => {
  assert.equal(htmlToPlainText('① 甲<br>② 乙'), '① 甲\n② 乙');
  assert.equal(htmlToPlainText('<div>甲</div><div>乙</div>'), '甲\n乙');
  assert.equal(htmlToPlainText('<p>甲</p><p>乙</p>'), '甲\n乙');
  assert.equal(htmlToPlainText('<li>甲</li><li>乙</li>'), '甲\n乙');
});

test('htmlToPlainText: 剔除 style 与 script 整块（否则 CSS 会被当释义）', () => {
  assert.equal(htmlToPlainText('<style>.x{color:red}</style>本体'), '本体');
  assert.equal(htmlToPlainText('前<script>var a=1;</script>后'), '前后');
});

test('htmlToPlainText: 去掉注音 rt/rp（混进释义会读不通）', () => {
  assert.equal(htmlToPlainText('<ruby>食<rt>た</rt></ruby>べる'), '食べる');
  assert.equal(htmlToPlainText('<ruby>食<rp>(</rp><rt>た</rt><rp>)</rp></ruby>'), '食');
});

test('htmlToPlainText: 解 HTML 实体', () => {
  assert.equal(htmlToPlainText('A&amp;B'), 'A&B');
  assert.equal(htmlToPlainText('&lt;tag&gt;'), '<tag>');
  assert.equal(htmlToPlainText('&quot;q&quot;'), '"q"');
  assert.equal(htmlToPlainText('&#12354;'), 'あ', '十进制实体');
  assert.equal(htmlToPlainText('&#x3042;'), 'あ', '十六进制实体');
  assert.equal(htmlToPlainText('a&nbsp;b'), 'a b');
});

test('htmlToPlainText: 压平多余空白与空行', () => {
  assert.equal(htmlToPlainText('  甲   乙  '), '甲 乙');
  assert.equal(htmlToPlainText('甲<br><br><br>乙'), '甲\n乙');
  assert.equal(htmlToPlainText('<div>甲</div>\n\n\n<div>乙</div>'), '甲\n乙');
});

test('htmlToPlainText: 空/非法输入安全', () => {
  assert.equal(htmlToPlainText(''), '');
  assert.equal(htmlToPlainText(null), '');
  assert.equal(htmlToPlainText(undefined), '');
});

test('htmlToPlainText: 不依赖 DOMParser（node --test 可跑，这是刻意的实现选择）', () => {
  // 若实现改用 DOMParser，本测试在 Node 下会失败 —— 借此钉住"必须保持可测"
  assert.ok(typeof htmlToPlainText('<b>x</b>') === 'string');
});

test('decodeHtmlEntities: 非法码点原样返回（不产出乱码）', () => {
  assert.equal(decodeHtmlEntities('&#0;'), '&#0;');
  assert.equal(decodeHtmlEntities('&#xFFFFFF;'), '&#xFFFFFF;');
  assert.equal(decodeHtmlEntities('&unknownent;'), '&unknownent;');
  assert.equal(decodeHtmlEntities(''), '');
  assert.equal(decodeHtmlEntities(null), '');
});
