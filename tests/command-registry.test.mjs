import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createCommandRegistry,
  normalizeShortcut,
  eventToShortcut,
} from '../src/state/commands.js';

test('命令注册中心：模糊排序、条件启用与无机翻构建自动裁剪', () => {
  const reg = createCommandRegistry({ noMt: true });
  let saved = 0;
  reg.registerMany([
    {
      id: 'file.save',
      title: '保存原文件',
      group: '文件',
      shortcut: 'Ctrl+S',
      when: (ctx) => !!ctx.hasDoc,
      run: () => { saved++; },
    },
    {
      id: 'mt.current',
      title: '翻译当前行',
      group: '机翻',
      shortcut: 'Ctrl+Enter',
      noMtHidden: true,
      run: () => {},
    },
  ]);

  // noMt 模式下机翻命令彻底不可见也不可执行
  assert.equal(reg.list({ hasDoc: true }).length, 1);
  assert.equal(reg.execute('mt.current', { hasDoc: true }).ok, false);

  // 无打开文档时保存禁用；有文档时可执行
  assert.equal(reg.execute('file.save', { hasDoc: false }).ok, false);
  assert.equal(reg.execute('file.save', { hasDoc: true }).ok, true);
  assert.equal(saved, 1);

  // 模糊搜索命中
  const hits = reg.search('保存', { hasDoc: true });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, 'file.save');
});

test('快捷键规范化、IME 组合期保护与模态隔离', () => {
  assert.equal(normalizeShortcut('Shift+Ctrl+P'), 'ctrl+shift+p');
  assert.equal(eventToShortcut({ isComposing: true, ctrlKey: true, key: 's' }), '');
  assert.equal(eventToShortcut({ keyCode: 229, ctrlKey: true, key: 's' }), '');
  assert.equal(eventToShortcut({ ctrlKey: true, shiftKey: true, key: 'F' }), 'ctrl+shift+f');

  const reg = createCommandRegistry();
  reg.register({ id: 'file.save', title: '保存', shortcut: 'Ctrl+S', run: () => {} });
  reg.register({ id: 'modal.close', title: '关闭浮层', shortcut: 'Escape', allowInModal: true, run: () => {} });

  // 模态开启期间，背景保存命令被隔离，允许模态内的命令照常匹配
  assert.equal(reg.matchEvent({ ctrlKey: true, key: 's' }, { modalOpen: true }), null);
  assert.equal(reg.matchEvent({ ctrlKey: true, key: 's' }, { modalOpen: false })?.id, 'file.save');
  assert.equal(reg.matchEvent({ key: 'Escape' }, { modalOpen: true })?.id, 'modal.close');
});
