import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ancestorDirs,
  isPathInsideDir,
  relativeProjectPath,
  resolveProjectRootForPath,
} from '../src/core/project-root.js';
import { createPlatformAdapter, resolveStorageNamespace } from '../src/platform/adapter.js';

test('project paths normalize separators, respect directory boundaries and resolve dot segments', () => {
  const path = 'e:\\VN\\route_a\\common.ks';
  assert.equal(isPathInsideDir(path, 'E:/VN/'), true);
  assert.equal(isPathInsideDir('E:/VN-other/common.ks', 'E:/VN'), false);
  assert.equal(isPathInsideDir('E:/VN/../common.ks', 'E:/VN'), false);
  assert.equal(isPathInsideDir('/VN/common.ks', '/vn'), false);
  assert.equal(relativeProjectPath(path, 'E:/VN'), 'route_a/common.ks');
  assert.equal(relativeProjectPath(path, 'D:/VN'), 'common.ks');
  assert.equal(resolveProjectRootForPath(path, { openFolderPath: 'E:\\VN\\', probedRoot: 'E:/VN/route_a' }), 'E:/VN');
  assert.equal(resolveProjectRootForPath(path, { openFolderPath: 'D:/VN', probedRoot: 'E:/VN' }), 'E:/VN');
  assert.equal(resolveProjectRootForPath(path, { openFolderPath: 'D:/VN' }), 'e:/VN/route_a');
  assert.deepEqual(ancestorDirs('C:/VN/route/chapter', 2), ['C:/VN/route/chapter', 'C:/VN/route']);
  assert.deepEqual(ancestorDirs('C:/VN'), ['C:/VN', 'C:/']);
  assert.deepEqual(ancestorDirs('//server/share/route'), ['//server/share/route', '//server/share']);
});

test('shared project root preserves per-file storage keys and record isolation', () => {
  const options = { projectRoot: 'E:\\VN\\' };
  const a = resolveStorageNamespace({ path: 'E:\\VN\\route_a\\common.ks' }, true, options);
  const b = resolveStorageNamespace({ path: 'E:/VN/route_b/common.ks' }, true, options);
  assert.equal(a.projectDir, 'E:/VN');
  assert.equal(b.projectDir, a.projectDir);
  assert.equal(a.stateKey, 'E:/VN/route_a/common.ks');
  assert.equal(b.stateKey, 'E:/VN/route_b/common.ks');
  const record = resolveStorageNamespace({ path: a.stateKey, recordKey: 'pack' }, true, options);
  assert.equal(record.projectDir, null);
  assert.equal(record.stateKey, 'record:pack');
});

test('adapter follows the active root and probes at most four directories for anchors', async () => {
  const checks = [];
  const adapter = createPlatformAdapter({
    isTauri: () => true,
    fileMeta: async (path) => {
      checks.push(path);
      return { exists: path === 'E:/VN/.galweave/project.json' };
    },
  });
  let active = 'E:/VN/route';
  adapter.setActiveProjectRootGetter(() => active);
  const doc = { path: 'E:/VN/route/chapter/common.ks' };
  assert.equal(adapter.namespaceFor(doc).projectDir, 'E:/VN/route');
  active = '';
  assert.equal(await adapter.probeProjectRoot(doc.path), 'E:/VN');
  assert.equal(adapter.namespaceFor(doc).projectDir, 'E:/VN');
  assert.equal(await adapter.probeProjectRoot('E:/VN/a/b/c/d/common.ks'), null);
  assert.ok(!checks.some((path) => path === 'E:/glossary.json'));
});
