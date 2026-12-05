import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSessionSnapshot,
  describeResumeTarget,
  findResumeRowForDoc,
  normalizeSessionSnapshot,
  restoreSessionSnapshot,
} from '../src/core/session-resume.js';

test('normalizes session JSON, discards invalid entries and deduplicates by path or name', () => {
  const snapshot = normalizeSessionSnapshot(JSON.stringify({
    version: 1,
    projectRoot: 'C:\\project\\',
    openDocs: [
      null,
      {},
      { path: 'C:\\project\\scene.ks', activeRowIndex: -9, extra: 'ignored' },
      { path: 'c:/Project/scene.ks', name: 'duplicate.ks', activeRowIndex: 8 },
      { name: 'scene.ks', activeRowIndex: 3.8 },
      { name: 'scene.ks' },
    ],
    activeKey: 'C:\\project\\scene.ks',
    updatedAt: 'invalid',
  }));

  assert.deepEqual(snapshot, {
    version: 1,
    projectRoot: 'C:/project',
    openDocs: [
      { path: 'C:/project/scene.ks', name: 'scene.ks', activeRowIndex: 0 },
      { path: '', name: 'scene.ks', activeRowIndex: 3 },
    ],
    activeKey: 'C:/project/scene.ks',
    updatedAt: 0,
  });
  for (const invalid of [null, 1, '{', [], { version: 2, openDocs: [] }, { version: 1 }]) {
    assert.equal(normalizeSessionSnapshot(invalid), null);
  }
});

test('builds a snapshot from backed documents without copying runtime keys or content', () => {
  const snapshot = buildSessionSnapshot(null, [
    null,
    { id: 'demo', name: 'demo.ks' },
    { id: 'record', name: 'record.ks', recordKey: 'record:temp' },
    { id: 'desktop', path: '/project/scene.ks', activeRowIndex: -2 },
    { id: 'browser', fileBacked: true, name: 'local.ks', key: 'temporary', activeRowIndex: 418 },
  ], 'browser');

  assert.deepEqual(snapshot.openDocs, [
    { path: '/project/scene.ks', name: 'scene.ks', activeRowIndex: 0 },
    { path: '', name: 'local.ks', activeRowIndex: 418 },
  ]);
  assert.equal(snapshot.activeKey, 'local.ks');
  assert.equal(snapshot.projectRoot, '');
  assert.ok(snapshot.updatedAt > 0);
  assert.deepEqual(buildSessionSnapshot({}, null).openDocs, []);
});

test('finds a desktop path before a same-name entry and supports browser filename fallback', () => {
  const snapshot = normalizeSessionSnapshot({
    version: 1,
    openDocs: [
      { name: 'scene.ks', activeRowIndex: 12 },
      { path: 'D:/scripts/scene.ks', name: 'scene.ks', activeRowIndex: 23 },
    ],
  });
  assert.equal(findResumeRowForDoc(snapshot, { path: 'd:\\scripts\\scene.ks', name: 'scene.ks' }), 23);
  assert.equal(findResumeRowForDoc(snapshot, { name: 'scene.ks' }), 12);
  assert.equal(findResumeRowForDoc(snapshot, { name: 'new.ks' }), -1);
  assert.equal(findResumeRowForDoc(null, null), -1);
});

test('describes the active document with a one-based line and total file count', () => {
  const openDocs = [{ name: 'first.ks' }, { name: 'common_03.ks', activeRowIndex: 418 }];
  assert.deepEqual(describeResumeTarget({ version: 1, openDocs, activeKey: 'common_03.ks' }), {
    title: 'common_03.ks · 第 419 行',
    subtitle: '共 2 个文件',
    targetDoc: { path: '', name: 'common_03.ks', activeRowIndex: 418 },
  });
  assert.equal(describeResumeTarget({ version: 1, openDocs: [] }), null);
});

test('restore skips an inaccessible root and missing files, then selects the first available tab', async () => {
  const opened = [];
  let selected;
  const result = await restoreSessionSnapshot({
    version: 1,
    projectRoot: '/missing-project',
    openDocs: [
      { path: '/missing.ks', activeRowIndex: 20 },
      { path: '/first.ks', activeRowIndex: 9 },
      { path: '/second.ks', activeRowIndex: 1 },
      { name: 'browser.ks' },
    ],
    activeKey: '/missing.ks',
  }, {
    openProject: async () => { throw new Error('Missing directory'); },
    openDocument: async (entry) => {
      if (entry.path === '/missing.ks') throw new Error('Missing file');
      opened.push(entry.path);
      return { id: entry.path, paras: [{}, {}] };
    },
    activateDocument: (doc, row) => { selected = [doc.id, row]; },
  });

  assert.equal(result, true);
  assert.deepEqual(opened, ['/first.ks', '/second.ks']);
  assert.deepEqual(selected, ['/first.ks', 1]);
});

test('restore honors the saved active file and stops when superseded', async () => {
  const snapshot = {
    version: 1,
    openDocs: [{ path: '/first.ks' }, { path: '/second.ks', activeRowIndex: 1 }],
    activeKey: '/second.ks',
  };
  const selected = [];
  let cancelled = false;
  const options = {
    shouldContinue: () => !cancelled,
    openDocument: async ({ path }) => ({ id: path, paras: [{}, {}] }),
    activateDocument: (doc, row) => selected.push([doc.id, row]),
  };
  assert.equal(await restoreSessionSnapshot(snapshot, options), true);
  assert.equal(await restoreSessionSnapshot(snapshot, {
    ...options,
    openDocument: async () => { cancelled = true; return null; },
  }), false);
  assert.deepEqual(selected, [['/second.ks', 1]]);
});
