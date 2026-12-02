import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDocumentRegistry, UNDO_LIMIT } from '../src/state/document-registry.js';

function makePara(content, translation = '', extra = {}) {
  return {
    orig: content,
    content,
    translation,
    name: '',
    nameTr: '',
    isName: false,
    brackets: false,
    src: '',
    ...extra,
  };
}

test('多文档打开去重、独立撤销栈与关闭后自动切相邻标签', () => {
  const reg = createDocumentRegistry();
  const a = reg.openSession({ path: 'E:\\VN\\ch01.txt', paras: [makePara('おはよう')] });
  const b = reg.openSession({ path: 'E:/VN/ch02.txt', paras: [makePara('こんばんは')] });
  assert.equal(a.reused, false);
  assert.equal(b.reused, false);
  assert.equal(reg.list().length, 2);
  assert.equal(reg.activeId(), b.session.id);

  // 同路径不同斜杠重复打开 → 复用并聚焦原会话
  const again = reg.openSession({ path: 'E:/VN/ch01.txt', paras: [] });
  assert.equal(again.reused, true);
  assert.equal(again.session.id, a.session.id);
  assert.equal(reg.activeId(), a.session.id);

  // 文档 A 编辑不影响文档 B 的脏状态与撤销栈
  reg.editRow(a.session.id, 0, { translation: '早安', src: 'human' }, { recordUndo: true });
  assert.equal(a.session.dirty, true);
  assert.equal(b.session.dirty, false);
  assert.equal(reg.canUndo(a.session.id), true);
  assert.equal(reg.canUndo(b.session.id), false);

  // 关闭当前文档 A → 自动切到右邻 B
  reg.closeSession(a.session.id);
  assert.equal(reg.activeId(), b.session.id);
});

test('记录包文档每次导入都生成独立会话，不覆盖既有文档', () => {
  const reg = createDocumentRegistry();
  const r1 = reg.openSession({ name: 'ch01.txt', recordKey: 'record:1', paras: [makePara('a')] });
  const r2 = reg.openSession({ name: 'ch01.txt', recordKey: 'record:1', paras: [makePara('a')] });
  assert.equal(r1.reused, false);
  assert.equal(r2.reused, false);
  assert.notEqual(r1.session.id, r2.session.id);
  assert.equal(reg.list().length, 2);
});

test('撤销/重做连同译文来源归因 src 一起恢复，且受 UNDO_LIMIT 约束', () => {
  const reg = createDocumentRegistry();
  const { session } = reg.openSession({
    name: 's.txt',
    paras: [makePara('ありがとう', '谢谢', { src: 'mt' })],
  });

  reg.editRow(session.id, 0, { translation: '多谢啦', src: 'human' }, { recordUndo: true });
  assert.equal(session.paras[0].src, 'human');
  assert.equal(session.paras[0].done, true);

  assert.equal(reg.undo(session.id), true);
  assert.equal(session.paras[0].translation, '谢谢');
  assert.equal(session.paras[0].src, 'mt');

  assert.equal(reg.redo(session.id), true);
  assert.equal(session.paras[0].translation, '多谢啦');
  assert.equal(session.paras[0].src, 'human');

  for (let k = 0; k < UNDO_LIMIT + 15; k++) {
    reg.editRow(session.id, 0, { translation: `v${k}` }, { recordUndo: true });
  }
  assert.equal(session.undoStack.length, UNDO_LIMIT);
});

test('reorderSession 与 sortSessions: 手动重排及按名自然序重排不改变活动文档与脏态', () => {
  const reg = createDocumentRegistry();
  reg.openSession({ name: 'ch10.txt', paras: [makePara('10')] });
  const c02 = reg.openSession({ name: 'ch02.txt', paras: [makePara('2')] }).session;
  const c01 = reg.openSession({ name: 'ch01.txt', paras: [makePara('1')] }).session;
  reg.editRow(c02.id, 0, { translation: '第二章' }, { recordUndo: true });
  assert.equal(reg.activeId(), c01.id);

  // 把末尾 c01 拖到索引 0
  assert.equal(reg.reorderSession(c01.id, 0), true);
  assert.deepEqual(reg.list().map((d) => d.name), ['ch01.txt', 'ch10.txt', 'ch02.txt']);
  assert.equal(reg.activeId(), c01.id);
  assert.equal(c02.dirty, true);

  // 同位或越界边界
  assert.equal(reg.reorderSession(c01.id, 0), false);
  assert.equal(reg.reorderSession('nonexistent', 1), false);
  assert.equal(reg.reorderSession(c01.id, 99), true);
  assert.deepEqual(reg.list().map((d) => d.name), ['ch10.txt', 'ch02.txt', 'ch01.txt']);

  // 按文件名自然排序
  assert.equal(reg.sortSessions(), true);
  assert.deepEqual(reg.list().map((d) => d.name), ['ch01.txt', 'ch02.txt', 'ch10.txt']);
  assert.equal(reg.sortSessions(), false);
});
