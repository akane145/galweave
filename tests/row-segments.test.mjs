import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRowSegments, clampFloatingRect, computeSpeakerColWidth, extractQuickLookupWord, formatTokenLabel } from '../src/ui/editor/row-segments.js';

test('formatTokenLabel 把字面量 \\n 转为 ↵，其余控制符保持原貌', () => {
  assert.equal(formatTokenLabel('\\n'), '↵');
  assert.equal(formatTokenLabel('[r]'), '[r]');
});

test('buildRowSegments 无损切分控制符、术语命中与搜索高亮且字符完整覆盖', () => {
  const src = '「この物語を、もう一度[r]やり直せるなら。」';
  const matches = [{ i: 2, col: 'orig', from: 7, to: 11 }]; // もう一度
  const terms = { 物語: '物语', もう一度: '再一次' };

  const segs = buildRowSegments(2, src, matches, terms);
  // 所有片段拼回必须与原文逐字一致
  assert.equal(segs.map((s) => s.text).join(''), src);
  // 搜索高亮优先级高于同区间术语
  assert.ok(segs.some((s) => s.type === 'mark' && s.text === 'もう一度'));
  // 控制符芯片完整保留
  assert.ok(segs.some((s) => s.type === 'token' && s.text === '[r]' && s.label === '[r]'));
  // 未冲突的术语命中保留译名
  assert.ok(segs.some((s) => s.type === 'term' && s.text === '物語' && s.dst === '物语'));
});

test('buildRowSegments 仅响应本行且原文列（orig）的搜索命中', () => {
  const src = 'こんにちは[r]世界';
  const segs = buildRowSegments(0, src, [
    { i: 1, col: 'orig', from: 0, to: 5 },
    { i: 0, col: 'trans', from: 0, to: 5 },
  ]);
  assert.equal(segs.filter((s) => s.type === 'mark').length, 0);
  assert.equal(segs.filter((s) => s.type === 'token').length, 1);
  assert.equal(segs.map((s) => s.text).join(''), src);
});

test('computeSpeakerColWidth 随最长说话人自适应展宽并封顶，忽略人名定义行', () => {
  assert.equal(computeSpeakerColWidth([]), 108);
  assert.equal(computeSpeakerColWidth([{ name: '七々瀬', nameTr: '七濑' }]), 108);
  const longW = computeSpeakerColWidth([{ name: '神崎・エヴァ・アリス', nameTr: '神崎艾娃爱丽丝' }]);
  assert.ok(longW > 108 && longW < 260, `期望展开至 108~260px，实际 ${longW}`);
  assert.equal(computeSpeakerColWidth([{ name: '这是一个非常非常非常非常长的角色名称测试串' }]), 260);
  // isName 定义行不参与说话人列计算
  assert.equal(computeSpeakerColWidth([{ isName: true, name: '这是一个非常非常非常非常长的角色名称测试串' }]), 108);
});

test('extractQuickLookupWord 接受有效词组，拒绝空串、超长句、换行与纯标点', () => {
  assert.equal(extractQuickLookupWord('  物語 '), '物語');
  assert.equal(extractQuickLookupWord('やり直せる'), 'やり直せる');
  assert.equal(extractQuickLookupWord(''), '');
  assert.equal(extractQuickLookupWord('「」……！？'), '');
  assert.equal(extractQuickLookupWord('あ\nい'), '');
  assert.equal(extractQuickLookupWord('あ'.repeat(25)), '');
});

test('clampFloatingRect 约束最小宽高、超出视口拉回以及极窄视口安全边界', () => {
  const normal = clampFloatingRect({ x: 1000, y: 700, w: 420, h: 360 }, { width: 1280, height: 800 });
  assert.deepEqual(normal, { x: 852, y: 432, w: 420, h: 360 });

  const tooSmall = clampFloatingRect({ x: -20, y: -10, w: 120, h: 90 }, { width: 1280, height: 800 });
  assert.deepEqual(tooSmall, { x: 8, y: 8, w: 280, h: 200 });

  const narrow = clampFloatingRect({ x: 50, y: 50, w: 400, h: 300 }, { width: 220, height: 180 });
  assert.deepEqual(narrow, { x: 8, y: 8, w: 204, h: 164 });
});

test('buildRowSegments 多个相邻术语轮换分配不同 tone，独立术语保持 tone 0', () => {
  const segs = buildRowSegments(0, '魔術協会聖杯と英雄', [], { 魔術: '魔术', 協会: '协会', 聖杯: '圣杯', 英雄: '英雄' });
  const terms = segs.filter((s) => s.type === 'term');
  assert.deepEqual(
    terms.map((t) => [t.text, t.tone]),
    [['魔術', 0], ['協会', 1], ['聖杯', 2], ['英雄', 0]],
  );
  assert.equal(segs.map((s) => s.text).join(''), '魔術協会聖杯と英雄');
});
