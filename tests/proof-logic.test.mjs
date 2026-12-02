import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makePara } from '../src/core/parsers.js';
import {
  applyProofData,
  collectDiagnostics,
  collectProofData,
  computeProofStats,
  galweaveProofPath,
  hasUnresolvedIssueAnno,
  mergeProofChanges,
  rowMatchesProofFilter,
  upsertProofChange,
} from '../src/state/proof-logic.js';

test('collectDiagnostics 按行汇总漏翻、照抄、长度比与 QA 诊断', () => {
  const paras = [
    makePara('☆0000☆☆さようなら', ''),
    makePara('☆0001☆☆おやすみ', 'おやすみ'),
    makePara('☆0002☆☆今日はいい天気ですね、一緒に散歩しましょう', '嗯'),
    makePara('☆0003☆アリス☆先輩、おはよう', '早上好'),
    makePara('☆0004☆アリス☆第3話へ進む', '前往下一话'),
    makePara('☆0005☆☆どうするの？', '怎么办?'),
    makePara('☆0006☆☆ありがとう', '谢谢'),
  ];
  paras[3].nameTr = '爱丽丝';
  paras[4].nameTr = '艾丽丝';

  const diag = collectDiagnostics(paras, { terms: { 先輩: '前辈' } });
  assert.equal(diag.total, 7);
  assert.deepEqual(diag.items.map(({ i }) => i), [0, 1, 2, 3, 3, 4, 5]);
  assert.deepEqual(diag.items.map(({ kind }) => kind), [
    'missing', 'placeholder', 'ratio', 'term', 'name-conflict', 'token', 'punct',
  ]);
  assert.deepEqual(diag.items.slice(0, 4).map(({ label }) => label), [
    '未翻译', '译文照抄原文', '长度比 0.05×', '术语「先輩」→「前辈」',
  ]);
  assert.match(diag.items[4].label, /人名「アリス」多译名：(?:爱丽丝 \/ 艾丽丝|艾丽丝 \/ 爱丽丝)/);
  assert.equal(diag.items[5].label, '缺失占位符「3」');
  assert.equal(diag.items[6].label, '半角标点「?」建议「？」');
  assert.equal(diag.items[0].origPreview, 'さようなら');
  assert.equal(diag.items[3].transPreview, '早上好');
  assert.deepEqual(collectDiagnostics([]).items, []);
});

test('computeProofStats 统计三态及所有类型的未解决批注', () => {
  assert.deepEqual(computeProofStats([
    {},
    { pr: { status: 'pending', annotations: [{ type: 'note', resolved: false }] } },
    { pr: { status: 'approved', annotations: [{ type: 'suggestion', resolved: false }] } },
    { pr: { status: 'issue', annotations: [
      { type: 'issue', resolved: false },
      { type: 'question', resolved: true },
    ] } },
  ]), { total: 4, pending: 2, approved: 1, issue: 1, openAnnotations: 3 });
  assert.deepEqual(computeProofStats(), {
    total: 0, pending: 0, approved: 0, issue: 0, openAnnotations: 0,
  });
});

test('upsertProofChange 保留最早文本和记录 ID，最新改动置顶，改回原值时移除', () => {
  const row = { paraId: '原文', line: 1, field: 'translation' };
  const first = upsertProofChange([], { ...row, before: '初稿', after: '二稿', at: 1 });
  const withName = upsertProofChange(first, {
    ...row, field: 'nameTr', before: '亚里沙', after: '有纱', at: 2,
  });
  assert.equal(withName[0].field, 'nameTr');

  const updated = upsertProofChange(withName, {
    ...row, before: '二稿', after: '定稿', at: 3, source: 'batch',
  });
  assert.deepEqual(updated, [
    { ...first[0], after: '定稿', at: 3, source: 'batch' },
    withName[0],
  ]);
  assert.equal(first[0].after, '二稿');
  assert.deepEqual(upsertProofChange(updated, {
    ...row, before: '定稿', after: '初稿', at: 4, source: 'restore',
  }), [withName[0]]);
});

test('mergeProofChanges 按原文、行和字段合并旧记录，保留最新顺序并剔除零变化', () => {
  const row = { paraId: '重复原文', line: 1, field: 'translation' };
  const latest = { ...row, id: 'new', at: 6, before: '二稿', after: '定稿', source: 'batch' };
  const otherLine = { ...row, id: 'other', line: 2, at: 5, before: '', after: '另一行' };
  const name = { ...row, id: 'name', field: 'nameTr', at: 4, before: '', after: '有纱' };
  const reverted = { ...row, id: 'restore', line: 3, at: 3, before: '过渡', after: '原值' };
  const oldest = { ...row, id: 'old', at: 2, before: '初稿', after: '二稿' };
  const history = [latest, otherLine, name, reverted, oldest,
    { ...reverted, id: 'older', at: 1, before: '原值', after: '过渡' }];

  assert.deepEqual(mergeProofChanges(history), [
    { ...latest, before: '初稿' }, otherLine, name,
  ]);
  assert.equal(latest.before, '二稿');
});

test('collectProofData 和 applyProofData 往返兼容 schema v1', () => {
  const annotation = { id: 'a1', type: 'question', text: '这里指谁？', created: 1, resolved: false, resolvedAt: null };
  const approved = { status: 'approved', annotations: [] };
  const pendingWithNote = { status: 'pending', annotations: [annotation] };
  const rows = [
    { orig: '第一行', pr: approved },
    { orig: '第二行', pr: pendingWithNote },
    { orig: '第三行', pr: { status: 'pending', annotations: [] } },
    { orig: '第四行' },
  ];
  const changes = [{
    id: 'c1', paraId: '第一行', line: 1, field: 'translation', before: '原译', after: '修订', at: 2, source: 'edit',
  }];
  const data = JSON.parse(JSON.stringify(collectProofData(rows, changes)));
  assert.deepEqual(data, {
    version: 1, annotations: { 第一行: approved, 第二行: pendingWithNote }, changes,
  });
  const reopened = [{ orig: '第二行' }, { orig: '第一行' }, { orig: '新行' }];
  const restoredChanges = applyProofData(reopened, data);
  assert.deepEqual(reopened, [
    { orig: '第二行', pr: pendingWithNote }, { orig: '第一行', pr: approved }, { orig: '新行' },
  ]);
  assert.notStrictEqual(reopened[0].pr.annotations[0], data.annotations.第二行.annotations[0]);
  assert.deepEqual(collectProofData(reopened, restoredChanges), data);
});

test('hasUnresolvedIssueAnno 仅匹配未解决的问题或疑问', () => {
  for (const type of ['issue', 'question', 'note', 'suggestion']) {
    assert.equal(hasUnresolvedIssueAnno([{ type, resolved: false }]), ['issue', 'question'].includes(type), type);
    assert.equal(hasUnresolvedIssueAnno([{ type, resolved: true }]), false, type);
  }
  assert.equal(hasUnresolvedIssueAnno([null, { type: 'note' }, { type: 'question' }]), true);
  assert.equal(hasUnresolvedIssueAnno([]), false);
  assert.equal(hasUnresolvedIssueAnno(null), false);
});

test('galweaveProofPath 为不同路径样式生成校对文件路径', () => {
  assert.equal(galweaveProofPath('/scripts/一章.txt'), '/scripts/.galweave/一章.txt.proof.json');
  assert.equal(galweaveProofPath(String.raw`E:\scripts\一章.txt`), String.raw`E:\scripts/.galweave/一章.txt.proof.json`);
  assert.equal(galweaveProofPath('一章.txt'), '/.galweave/一章.txt.proof.json');
});

test('rowMatchesProofFilter 在开启校对时按三态筛选，空状态视为待校对', () => {
  const rows = [{}, { pr: { status: 'approved' } }, { pr: { status: 'issue' } }];
  for (const [index, filter] of ['pending', 'approved', 'issue'].entries()) {
    assert.deepEqual(rows.filter((row) => rowMatchesProofFilter(row, true, filter)), [rows[index]]);
    assert.ok(rows.every((row) => rowMatchesProofFilter(row, false, filter)));
  }
  assert.ok(rows.every((row) => rowMatchesProofFilter(row, true, 'all')));
  assert.ok(rows.every((row) => rowMatchesProofFilter(row, true, '')));
});
