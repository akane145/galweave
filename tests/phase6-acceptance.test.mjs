import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { parse } from 'svelte/compiler';
import { CONFLICT_ACTIONS, conflictChoices } from '../src/core/fileguard.js';
import { cloneGloss } from '../src/core/glossary.js';
import { migrateMtSettings } from '../src/core/mt.js';
import {
  beginRow, createTask, markDone, markEdited, markFailed, requestStop, retryIndexes, ROW_STATE,
  settleStale, stateOf,
} from '../src/core/mt-task.js';
import { normalizeBaseline } from '../src/core/mtbaseline.js';
import { makePara } from '../src/core/parsers.js';
import { createRecordPack, readRecordPack } from '../src/core/record-pack.js';
import { buildReplacePlan, commitReplaceEntries, planReplaceCommit } from '../src/core/replace-apply.js';
import { normalizeStore } from '../src/core/stats.js';
import { resolveStorageNamespace } from '../src/platform/adapter.js';
import { createCommandRegistry } from '../src/state/commands.js';
import { applyProofData, collectProofData } from '../src/state/proof-logic.js';
import svelteConfig from '../svelte.config.js';

const root = new URL('../', import.meta.url);
const read = (file) => readFileSync(new URL(file, root), 'utf8');
const lineAt = (source, offset) => source.slice(0, offset).split('\n').length;

function* uiFiles(directory = 'src/ui') {
  for (const entry of readdirSync(new URL(`${directory}/`, root), { withFileTypes: true })) {
    const file = `${directory}/${entry.name}`;
    if (entry.isDirectory()) yield* uiFiles(file);
    else if (entry.isFile() && /\.(?:svelte|css)$/.test(file)) yield file;
  }
}

describe('Phase 6 · Design System', () => {
  test('UI 源码遵守字号、样式优先级、提示文案与 Svelte 5 语法约束', () => {
    const files = [...uiFiles()].sort();
    assert.ok(files.length > 0, 'src/ui 下应有可扫描的源码');
    const violations = [];
    for (const file of files) {
      const source = read(file);
      const styleTag = '<style>';
      const reducedMotion = file === 'src/ui/styles/base.css'
        ? parse(`${styleTag}${source}</style>`, { modern: true }).css.children.filter((node) =>
          node.type === 'Atrule' && node.name === 'media' &&
          /^\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)$/.test(node.prelude))
        : [];
      for (const match of source.matchAll(/!\s*important\b|\bfont-size:\s*([0-9]|1[01])px\b|将在\s*Phase\b|\bon:click\b|\bexport\s+let\b/gi)) {
        const offset = match.index + styleTag.length;
        if (/^!/.test(match[0]) && reducedMotion.some(({ start, end }) => offset >= start && offset < end)) {
          continue;
        }
        violations.push(`${file}:${lineAt(source, match.index)} ${match[0]}`);
      }
    }
    assert.deepEqual(violations, []);
  });
});

function entailsMtEnabled(expression) {
  if (expression.type === 'UnaryExpression') {
    return expression.operator === '!' && expression.argument.type === 'Identifier' &&
      expression.argument.name === 'IS_NO_MT';
  }
  return expression.type === 'LogicalExpression' && expression.operator === '&&' &&
    (entailsMtEnabled(expression.left) || entailsMtEnabled(expression.right));
}

function requireMtGuard(file, source, fragment, target) {
  const guarded = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'IfBlock' && entailsMtEnabled(node.test)) {
      const nodes = node.consequent.nodes;
      if (nodes.length) guarded.push([nodes[0].start, nodes.at(-1).end]);
    }
    for (const child of Object.values(node)) visit(child);
  }
  visit(fragment);
  const controls = [...source.matchAll(target)];
  assert.ok(controls.length, `${file}: 缺少预期机翻控件 ${target}`);
  for (const control of controls) {
    assert.ok(guarded.some(([start, end]) => control.index >= start && control.index < end),
      `${file}:${lineAt(source, control.index)} 机翻控件须位于 !IS_NO_MT 分支`);
  }
}

describe('Phase 6 · no-mt 构建隔离', () => {
  test('实际注册的机翻命令从列表、搜索、执行和快捷键中隔离', () => {
    const source = read('src/state/app-commands.js');
    assert.match(source, /createCommandRegistry\(\{\s*noMt:\s*IS_NO_MT\b/);
    // 读取生产声明的元数据，避免执行依赖 Svelte runes 的处理器。
    const { body } = parse(`<script>${source}</script>`, { modern: true }).instance.content;
    const registration = body.find((node) => node.expression?.callee?.object?.name === 'appCommands' &&
      node.expression.callee.property?.name === 'registerMany');
    assert.ok(registration, '找不到 appCommands.registerMany');
    const commands = registration.expression.arguments[0].elements.map(({ properties }) =>
      Object.fromEntries(properties.map(({ key, value }) => [key.name, value])));
    const hiddenIds = commands.filter(({ noMtHidden }) => noMtHidden?.value === true)
      .map(({ id }) => id.value);
    for (const id of ['mt.currentRow', 'mt.batch', 'mt.stopBatch', 'mt.settings']) {
      assert.ok(hiddenIds.includes(id), `${id} 必须声明 noMtHidden: true`);
    }
    assert.ok(commands.filter(({ id }) => id.value.startsWith('mt.'))
      .every(({ id }) => hiddenIds.includes(id.value)), '所有 mt.* 命令都须标为 noMtHidden');

    const normal = createCommandRegistry();
    const noMt = createCommandRegistry({ noMt: true });
    const handlers = [];
    for (const { id, title, noMtHidden, shortcut, shortcuts } of commands) {
      if (noMtHidden?.value !== true && id.value !== 'file.save') continue;
      const entry = {
        id: id.value,
        title: title.value,
        noMtHidden: noMtHidden?.value === true,
        shortcut: shortcut?.value,
        shortcuts: shortcuts?.elements.map((item) => item.value),
        run: () => handlers.push(id.value),
      };
      normal.register(entry);
      noMt.register(entry);
    }
    assert.deepEqual(noMt.list().map(({ id }) => id), ['file.save']);
    assert.ok(normal.get('mt.currentRow').normalizedShortcuts.includes('ctrl+enter'));
    for (const id of hiddenIds) {
      const { title, normalizedShortcuts } = normal.get(id);
      assert.ok(normal.search(title).some((entry) => entry.id === id));
      assert.ok(!noMt.search(title).some((entry) => entry.id === id));
      assert.equal(noMt.shortcutLabel(id), '');
      assert.equal(noMt.execute(id).ok, false, id);
      for (const shortcut of normalizedShortcuts) {
        const parts = shortcut.split('+');
        const key = parts.pop();
        const event = {
          key: key === 'space' ? ' ' : key,
          ctrlKey: parts.includes('ctrl'),
          altKey: parts.includes('alt'),
          shiftKey: parts.includes('shift'),
        };
        assert.equal(normal.matchEvent(event)?.id, id, shortcut);
        assert.equal(noMt.matchEvent(event), null, shortcut);
      }
    }
    assert.equal(noMt.matchEvent({ key: 's', ctrlKey: true })?.id, 'file.save');
    assert.deepEqual(handlers, []);
  });

  const surfaces = [
    ['shell/TopBar.svelte', /onclick=\{\(\)\s*=>\s*appCommands\.execute\('mt\.batch'/g],
    ['shell/BottomWorkbench.svelte', /<MtTaskTab\b/g, /IS_NO_MT\s*\?\s*\[\]\s*:\s*\[\{\s*id:\s*'mt'/],
    ['editor/RowCard.svelte', null, /IS_NO_MT\s*\?\s*\[\]\s*:\s*\[\{\s*id:\s*'mtRow'/],
    ['inspector/LineContextFeed.svelte', /onclick=\{\(\)\s*=>\s*void translateSingleRow\(/g],
    ['settings/SettingsModal.svelte', /<MtConfigSection\b/g, /!IS_NO_MT\s*\?\s*\[\{\s*id:\s*'mt'/],
    ['settings/MtConfigSection.svelte', /(?:options=\{providers\}|onclick=\{(?:loadConfigs|probePorts|fetchModels|save|testTranslation)\})/g],
    ['workbench/MtTaskTab.svelte', /(?:options=\{engines\}|onclick=\{(?:stopBatchMt|openSettings)\}|launch\((?:startBatchMt|retryFailedMt)\))/g],
  ];
  for (const [relativeFile, targets, conditionalEntry] of surfaces) {
    test(`${relativeFile} 条件裁剪机翻入口`, () => {
      const file = `src/ui/${relativeFile}`;
      const source = read(file);
      const { instance, fragment } = parse(source, { modern: true });
      assert.ok(instance.content.body.some((node) => node.type === 'ImportDeclaration' &&
        node.specifiers.some((specifier) => specifier.imported?.name === 'IS_NO_MT' &&
          specifier.local.name === 'IS_NO_MT') &&
        /\/state\/(?:app-commands\.js|mt\.svelte\.js)$/.test(node.source.value)), `${file}: 缺少 IS_NO_MT 导入`);
      if (targets) requireMtGuard(file, source, fragment, targets);
      if (conditionalEntry) assert.match(source, conditionalEntry, `${file}: 机翻菜单或快捷键入口须按构建模式裁剪`);
    });
  }

  test('快捷键设置使用过滤后的命令列表，外部联动跳转到快捷键设置', () => {
    assert.match(read('src/ui/settings/ShortcutsSection.svelte'), /appCommands\.list\(\)/);
    assert.match(read('src/ui/settings/IntegrationsSection.svelte'), /workspace\.settingsSection = 'shortcuts'/);
  });
});

describe('Phase 6 · 旧版数据兼容', () => {
  test('glossary.json 保留旧人名与词条，并补全空 personas', () => {
    const legacy = { names: { '花': '小花' }, terms: { '晴れ': '晴天' } };
    assert.deepEqual(cloneGloss(legacy), { ...legacy, personas: {} });
    assert.equal(Object.hasOwn(legacy, 'personas'), false);
  });

  test('settings.mt 保留 Sakura 地址和关闭术语表的设置', () => {
    const sakura = { host: 'http://127.0.0.1:8080', useGlossary: false };
    const migrated = migrateMtSettings({ provider: 'sakura', sakura });
    assert.equal(migrated.provider, 'sakura');
    assert.deepEqual(migrated.providers.sakura, sakura);
  });

  test('.proof.json 合并同段同字段的逐次修改，并保留批注和独立字段', () => {
    const orig = '☆001☆花☆こんにちは';
    const row = makePara(orig, '您好', '小花');
    const change = { paraId: orig, line: 1, source: 'edit' };
    const latest = { ...change, id: 'new', field: 'translation', before: '你好', after: '您好', at: 30 };
    const name = { ...change, id: 'name', field: 'nameTr', before: '花', after: '小花', at: 20 };
    const earliest = { ...change, id: 'old', field: 'translation', before: '', after: '你好', at: 10 };
    const annotations = { [orig]: { status: 'issue', annotations: [{ id: 'a', type: 'issue', text: '语气', resolved: false }] } };
    const legacy = { version: 1, annotations, changes: [latest, name, earliest] };
    const changes = applyProofData([row], legacy);
    assert.deepEqual(collectProofData([row], changes), {
      version: 1, annotations, changes: [{ ...latest, before: '' }, name],
    });
    assert.equal(legacy.changes[0].before, '你好');
  });

  test('.galweave.json v1 往返保留数据，记录包隔离优先于真实路径', () => {
    const orig = '☆001☆花☆こんにちは';
    const rawText = `${orig}\r\n★001☆花☆你好\r\n`;
    const rows = [{
      orig, translation: '您好', nameTr: '小花', src: 'mt',
      pr: { status: 'issue', annotations: [{ id: 'a', type: 'issue', text: '语气', resolved: false, created: 1, updated: 2, resolvedAt: null }] },
    }];
    const legacy = {
      type: 'galweave-record-pack', version: 1, exportedAt: 123,
      document: { name: 'chapter.txt', rawText, encoding: 'shift-jis', rows },
      glossary: { names: { '花': '小花' }, terms: {} },
      tm: { version: 1, entries: [{ src: 'こんにちは', dst: '您好', name: '花', at: 3, hits: 2 }] },
      snippets: { '挨拶': '您好' },
      baseline: { version: 1, at: 1, total: 1, rows: [[orig, '你好', '']] },
      history: [{ version: 1, at: 2, reason: 'manual', total: 1, rows: [[orig, '你好', '小花']] }],
      changes: [{ id: 'c', paraId: orig, line: 1, field: 'translation', before: '你好', after: '您好', at: 3, source: 'edit' }],
      normRules: { ids: ['ellipsis'], customRules: [{ from: '﹖', to: '？', enabled: true }] },
      statistics: { name: 'chapter.txt', total: 1, days: { '2025-01-01': { done: 1, byMt: 1, byTm: 0, byHuman: 0 } } },
      editor: { index: 0 },
    };
    const first = readRecordPack(JSON.stringify(legacy));
    const restored = readRecordPack(JSON.stringify(createRecordPack(first.pack)));
    assert.deepEqual(restored, first);
    assert.deepEqual(restored.pack.document.rows, rows);
    assert.equal(restored.pack.document.rawText, rawText);
    assert.equal(restored.pack.document.encoding, legacy.document.encoding);
    assert.deepEqual(restored.pack.glossary, { ...legacy.glossary, personas: {} });
    for (const field of ['exportedAt', 'snippets', 'baseline', 'history', 'changes', 'normRules', 'statistics', 'editor']) {
      assert.deepEqual(restored.pack[field], legacy[field], field);
    }
    assert.deepEqual(restored.pack.tm, {
      version: 2,
      entries: [{ ...legacy.tm.entries[0], key: 'こんにちは', status: 'confirmed', origin: '' }],
    });
    assert.equal(restored.parsed.paras[0].translation, rows[0].translation);

    const { name } = restored.pack.document;
    const path = `C:/project/${name}`;
    for (const desktop of [true, false]) {
      for (const recordKey of ['legacy-id', 'record:other-id']) {
        const key = `record:${recordKey.replace(/^record:/, '')}`;
        const ns = resolveStorageNamespace({ name, path, recordKey, canonicalDoc: true }, desktop);
        assert.deepEqual(ns, { mode: 'record', stateKey: key, portableKey: key, projectDir: null });
        assert.notEqual(ns.stateKey, resolveStorageNamespace({ name, path }, desktop).stateKey);
      }
    }
  });

  test('旧版 mtbaseline 保留有效译文，补全短行并容忍损坏数据', () => {
    assert.deepEqual(normalizeBaseline({
      version: 1, at: '25', rows: [['原文', '旧译'], '损坏行'],
    }, 3), { version: 1, at: 25, total: 3, rows: [['原文', '旧译', ''], ['', '', ''], ['', '', '']] });
    assert.deepEqual(normalizeBaseline(null, 3), { version: 1, at: 0, total: 0, rows: [] });
  });

  test('旧版 stats 修复缺失计数并跳过损坏条目', () => {
    assert.deepEqual(normalizeStore({
      docs: {
        chapter: { name: 'chapter.txt', total: '7', days: { '2025-01-01': { done: '3', byMt: -1 }, bad: null } },
        broken: null,
      },
    }), {
      version: 1, docs: { chapter: { name: 'chapter.txt', total: 7, days: {
        '2025-01-01': { done: 3, byMt: 0, byTm: 0, byHuman: 0 },
      } } },
    });
    assert.deepEqual(normalizeStore(null), { version: 1, docs: {} });
  });
});

describe('Phase 6 · 核心不变式', () => {
  test('外部冲突的第一选择始终是安全的另存为', () => {
    const [first] = conflictChoices();
    assert.equal(first.id, CONFLICT_ACTIONS.SAVE_AS);
    assert.ok(!first.danger);
  });

  test('替换译名保留机翻归因，替换译文才标记为人工', () => {
    const orig = '☆001☆花☆こんにちは';
    const row = Object.assign(makePara(orig, '你好', '小花'), { src: 'mt' });
    const paras = [row];
    for (const [scope, find, replacement, expected] of [
      ['name', '小花', '花子', { nameTr: '花子', translation: '你好', src: 'mt' }],
      ['trans', '你好', '您好', { nameTr: '花子', translation: '您好', src: 'human' }],
    ]) {
      const plan = buildReplacePlan(paras, find, replacement, scope, true);
      assert.equal(plan.field, scope === 'name' ? 'nameTr' : 'translation');
      const commit = planReplaceCommit({ paras, rows: plan.rows, picked: [0], field: plan.field });
      assert.equal(commit.ok, true);
      assert.deepEqual(commitReplaceEntries(paras, commit.entries, commit.field), [0]);
      const { nameTr, translation, src } = row;
      assert.deepEqual({ nameTr, translation, src }, expected);
      assert.equal(row.orig, orig);
    }
  });

  test('批量机翻停止保留已完成和人工修改状态，只重试失败行', () => {
    const task = createTask([0, 1, 2, 3, 4]);
    beginRow(task, 0, 1);
    markDone(task, 0);
    beginRow(task, 1, 1);
    markFailed(task, 1, '连接超时');
    beginRow(task, 2, 1);
    assert.equal(settleStale(task, 2, 1), true);
    assert.equal(settleStale(task, 2, 2), false);
    markEdited(task, 2);
    beginRow(task, 3, 1);
    requestStop(task);
    assert.deepEqual([0, 1, 2, 3, 4].map((i) => stateOf(task, i)), [
      ROW_STATE.DONE, ROW_STATE.FAILED, ROW_STATE.EDITED, ROW_STATE.STOPPED, ROW_STATE.STOPPED,
    ]);
    assert.deepEqual(retryIndexes(task), [1]);
  });
});

describe('Phase 6 · 构建配置', () => {
  test('保留五个构建与检查脚本，开启 no-mt 模式与 Svelte runes', () => {
    const { scripts } = JSON.parse(read('package.json'));
    for (const name of ['build', 'build:no-mt', 'build:html', 'test', 'lint']) {
      assert.ok(typeof scripts?.[name] === 'string' && scripts[name].trim(), `package.json 缺少脚本 ${name}`);
    }
    assert.match(scripts['build:no-mt'], /\bvite\s+build\b.*--mode(?:\s+|=)no-mt\b/);
    assert.match(read('vite.config.js'), /__GALWEAVE_NO_MT__:\s*JSON\.stringify\(mode\s*===\s*['"]no-mt['"]\)/);
    assert.equal(svelteConfig.compilerOptions?.runes, true);
  });
});
