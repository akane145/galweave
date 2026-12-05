import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readProofStateReadOnly, readSavedStateReadOnly } from '../src/core/fs.js';
import { platform } from '../src/platform/adapter.js';
import { listProjectScriptEntries, scanProjectScripts } from '../src/services/project-indexer.js';

const root = 'E:/VN';
const text = '☆0001☆☆原文\n';
const entry = (relPath) => ({ kind: 'file', name: relPath.split('/').at(-1), relPath, path: `${root}/${relPath}` });
const rule = {
  version: 1, name: 'JP/CN', pairing: 'order',
  source: 'JP:{text}', target: 'CN:{text}', ignore: [],
};

function mockWindow(t, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else delete globalThis.window;
  });
}

function mockDesktop(t, files) {
  const calls = [];
  mockWindow(t, {
    __TAURI_INTERNALS__: {
      async invoke(command, { path }) {
        calls.push([command, path]);
        if (command !== 'read_file') throw new Error(`Unexpected command: ${command}`);
        if (!files.has(path)) throw new Error(`Missing file: ${path}`);
        return { content: files.get(path), encoding: 'utf-8', bom: true };
      },
    },
  });
  return calls;
}

test('script candidates preserve route paths and exclude sidecars and sibling prefixes', () => {
  const entries = [
    entry('route_a/scene.JSON'), entry('route_a/part/common.scr'), entry('route_ab/common.ks'),
    entry('route_a/common.galweave.json'), entry('route_a/common.ks.progress.json'),
    entry('route_a/common.ks.proof.json'), entry('route_a/image.png'),
  ];
  assert.deepEqual(listProjectScriptEntries(entries, { subDir: 'route_a\\' }).map((item) => item.relPath),
    ['route_a/scene.JSON', 'route_a/part/common.scr']);
  assert.deepEqual(listProjectScriptEntries(entries, { maxFiles: 1 }), entries.slice(0, 1));
});

test('scanner merges modern and legacy sidecars in memory and keeps a live route authoritative', async (t) => {
  const legacy = entry('route_a/common.ks');
  const modern = entry('route_b/common.ks');
  const open = entry('route_c/common.ks');
  const written = entry('route_d/common.ks');
  const files = new Map([
    [legacy.path, text], [modern.path, text],
    [legacy.path + '.progress.json', JSON.stringify({ paras: [{ orig: '☆0001☆☆原文', translation: '自动保存' }] })],
    [legacy.path + '.proof.json', JSON.stringify({ annotations: { '☆0001☆☆原文': { status: 'issue', annotations: [{ type: 'question', text: '检查' }] } } })],
    [root + '/route_b/.galweave/common.ks.progress.json', JSON.stringify({ paras: [{ orig: '☆0001☆☆原文', translation: '另一条路线' }] })],
    [modern.path + '.progress.json', JSON.stringify({ paras: [{ orig: '☆0001☆☆原文', translation: '旧进度' }] })],
    [root + '/route_b/.galweave/common.ks.proof.json', JSON.stringify({ annotations: { '☆0001☆☆原文': { status: 'approved' } } })],
    [written.path, text + '★0001★★原文\n'],
    [written.path + '.progress.json', JSON.stringify({ paras: [{ orig: '☆0001☆☆原文', translation: '原文' }] })],
  ]);
  const calls = mockDesktop(t, files);
  const doc = {
    ...open, id: 'tab-3', dirty: true, writebackDisabled: true, sourceLossy: true,
    sourceEncoding: 'shift-jis', writeEncoding: 'utf-8',
    paras: [{ orig: '☆0001☆☆原文', translation: '最新译文', pr: { status: 'pending' } }],
  };
  const [a, b, c, d] = await scanProjectScripts({
    entries: [legacy, modern, open, written], openDocs: [doc], activeId: doc.id, folderPath: root,
  });
  assert.equal(a.paras[0].translation, '自动保存');
  assert.equal(a.paras[0].pr.annotations[0].type, 'question');
  assert.equal(a.hasUnsavedAutosave, true);
  assert.equal(a.stats.done, 1);
  assert.equal(a.writeEncoding, 'utf-8-bom');
  assert.equal(b.paras[0].translation, '另一条路线');
  assert.equal(b.paras[0].pr.status, 'approved');
  assert.equal(c.paras[0].translation, '最新译文');
  assert.equal(c.paras[0].pr.status, 'pending');
  assert.equal(c.isOpen && c.isCurrent && c.dirty && c.writebackDisabled && c.sourceLossy, true);
  assert.equal(c.sourceEncoding, 'shift-jis');
  assert.equal(c.tabKey, 'tab-3');
  assert.equal(d.hasUnsavedAutosave, false);
  assert.equal((await readSavedStateReadOnly(legacy.path)).source, 'legacy');
  assert.equal((await readSavedStateReadOnly(modern.path)).source, 'modern');
  assert.ok(calls.every(([command]) => command === 'read_file'));
  assert.ok(!calls.some(([, path]) => path.startsWith(root + '/route_c/')));
  assert.ok(!calls.some(([, path]) => path === modern.path + '.progress.json'));
});

test('scanner recognizes JSON and offline formats, skips other JSON and reports ambiguity and read errors', async (t) => {
  const entries = ['story.json', 'story.galweave.json', 'renamed.scn', 'settings.json', 'custom.dat', 'missing.ks'].map(entry);
  const files = new Map([
    [entries[0].path, '[{"original":"原文","translation":"译文"}]'],
    [entries[2].path, '{"type":"galweave-record-pack"}'],
    [entries[3].path, '{"setting":true}'],
    [entries[4].path, 'JP:おはよう\nCN:早安\n\nJP:おやすみ\nCN:\n'],
  ]);
  const calls = mockDesktop(t, files);
  const options = { entries, includeProgressOverlay: false, includeProof: false };
  const records = await scanProjectScripts({ ...options, offlineRules: [rule] });
  assert.deepEqual(records.map(({ name }) => name), ['story.json', 'custom.dat', 'missing.ks']);
  assert.equal(records[0].jsonMeta.mode, 'bilingual');
  assert.equal(records[1].offlineRule.name, rule.name);
  assert.equal(records[1].stats.percent, 50);
  assert.match(records[2].parseError, /Missing file/);
  const [ambiguous] = await scanProjectScripts({ ...options, entries: [entries[4]], offlineRules: [rule, { ...rule, name: 'Other rule' }] });
  assert.equal(ambiguous.ambiguous, true);
  assert.equal(ambiguous.writebackDisabled, true);
  assert.ok(calls.every(([, path]) => !path.endsWith('.galweave.json') && !path.includes('/.galweave/')));
});

test('browser reads progress and proof from existing IndexedDB via readonly transactions', async (t) => {
  const key = 'browser-dir:vn/route_a/common.ks';
  const progress = { paras: [{ orig: '☆0001☆☆原文', translation: '译文' }] };
  const proof = { annotations: { '☆0001☆☆原文': { status: 'approved' } } };
  const values = new Map([[key, progress], [`proof:${key}`, proof]]);
  const modes = [];
  mockWindow(t, {
    indexedDB: {
      open() {
        const req = { result: {
          close() {},
          transaction(store, mode) {
            modes.push([store, mode]);
            return { objectStore: () => ({ get(id) {
              const result = { result: values.get(id) };
              queueMicrotask(() => result.onsuccess());
              return result;
            } }) };
          },
        } };
        queueMicrotask(() => req.onsuccess());
        return req;
      },
    },
  });
  assert.deepEqual(await readSavedStateReadOnly(key), { data: progress, source: 'idb' });
  assert.deepEqual(await readProofStateReadOnly(key), proof);
  t.mock.method(platform, 'readFile', async () => ({ content: text }));
  const browserEntry = {
    kind: 'file', projectId: 'vn', name: 'common.ks', relPath: 'route_a/common.ks',
    handle: { getFile: async () => ({}) },
  };
  const [record] = await scanProjectScripts({
    entries: [browserEntry],
    openDocs: [{ key: 'browser-dir:another-vn/route_a/common.ks', relPath: browserEntry.relPath }],
  });
  assert.equal(record.isOpen, false);
  assert.equal(record.key, key);
  assert.equal(record.paras[0].translation, '译文');
  assert.equal(record.paras[0].pr.status, 'approved');
  assert.deepEqual(modes, Array.from({ length: 4 }, () => ['states', 'readonly']));
});

test('scanner stops after cancellation during a progress callback', async (t) => {
  const entries = [entry('a.txt'), entry('b.txt')];
  const calls = mockDesktop(t, new Map(entries.map(({ path }) => [path, text])));
  const controller = new AbortController();
  const records = await scanProjectScripts({
    entries, includeProgressOverlay: false, includeProof: false, signal: controller.signal,
    onProgress({ done, total }) {
      assert.deepEqual([done, total], [1, 2]);
      controller.abort();
    },
  });
  assert.equal(records.length, 1);
  assert.equal(calls.length, 1);
});
