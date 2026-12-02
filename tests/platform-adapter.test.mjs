import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizePath,
  dirnameOf,
  isRecordNamespace,
  resolveStorageNamespace,
  createPlatformAdapter,
} from '../src/platform/adapter.js';

test('normalizePath 与 dirnameOf 统一分隔符并正确提取项目目录', () => {
  assert.equal(normalizePath('E:\\Games\\VN\\script.ks\\'), 'E:/Games/VN/script.ks');
  assert.equal(dirnameOf('E:\\Games\\VN\\script.ks'), 'E:/Games/VN');
  assert.equal(dirnameOf('script.ks'), null);
});

test('resolveStorageNamespace: 记录包永远隔离且不指向真实项目目录', () => {
  const ns = resolveStorageNamespace(
    { path: 'E:/Games/VN/script.ks', name: 'script.ks', recordKey: 'uuid-123' },
    true,
  );
  assert.equal(ns.mode, 'record');
  assert.equal(ns.stateKey, 'record:uuid-123');
  assert.equal(ns.portableKey, 'record:uuid-123');
  assert.equal(ns.projectDir, null);
  assert.equal(isRecordNamespace(ns.stateKey), true);
});

test('resolveStorageNamespace: 桌面路径与规范化后缀、浏览器降级区分正确', () => {
  const desktop = resolveStorageNamespace(
    { path: 'E:\\VN\\ch01.txt', name: 'ch01.txt', canonicalDoc: true },
    true,
  );
  assert.equal(desktop.mode, 'desktop');
  assert.equal(desktop.stateKey, 'E:/VN/ch01.txt.canonical');
  assert.equal(desktop.projectDir, 'E:/VN');

  const browser = resolveStorageNamespace({ path: null, name: 'ch01.txt' }, false);
  assert.equal(browser.mode, 'browser');
  assert.equal(browser.stateKey, 'ch01.txt');
  assert.equal(browser.projectDir, null);
});

test('createPlatformAdapter 支持依赖注入并按命名空间分流进度存取', async () => {
  const calls = [];
  const adapter = createPlatformAdapter({
    isTauri: () => true,
    saveState: async (key, paras) => {
      calls.push({ op: 'save', key, len: paras.length });
    },
    loadState: async (key) => ({ key, rows: [] }),
  });

  const doc = { path: 'E:/VN/ch02.txt', name: 'ch02.txt' };
  assert.equal(adapter.isDesktop(), true);
  await adapter.saveProgress(doc, [{ orig: 'a' }]);
  const loaded = await adapter.loadProgress(doc);
  assert.deepEqual(calls, [{ op: 'save', key: 'E:/VN/ch02.txt', len: 1 }]);
  assert.equal(loaded.key, 'E:/VN/ch02.txt');
});
