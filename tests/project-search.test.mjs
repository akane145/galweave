import test from 'node:test';
import assert from 'node:assert/strict';
import { searchProjectDocs, findProjectInconsistencies } from '../src/core/project-search.js';

const sampleDocs = [
  {
    name: 'ch01.txt',
    path: '/proj/ch01.txt',
    isCurrent: true,
    paras: [
      { id: '0001', orig: '☆0001☆アリス☆「おはよう、Alice」', content: '「おはよう、Alice」', translation: '「早安，爱丽丝」', name: 'アリス', nameTr: '爱丽丝', isName: false, brackets: true, done: true },
      { id: '0002', orig: '☆0002☆ボブ☆「今日はいい天気だね」', content: '「今日はいい天気だね」', translation: '「今天天气真好啊」', name: 'ボブ', nameTr: '鲍勃', isName: false, brackets: true, done: true },
      { id: 'NAME|0', orig: '☆NAME|0☆アリス', content: 'アリス', translation: '', name: 'アリス', nameTr: '爱丽丝', isName: true, brackets: false, done: true },
    ],
  },
  {
    name: 'ch02.txt',
    path: '/proj/ch02.txt',
    paras: [
      { id: '0010', orig: '☆0010☆アリス☆「おはよう」', content: '「おはよう」', translation: '「早上好」', name: 'アリス', nameTr: '艾莉丝', isName: false, brackets: true, done: true },
      { id: '0011', orig: '☆0011☆「alice in wonderland」', content: '「alice in wonderland」', translation: '', name: '', nameTr: '', isName: false, brackets: true, done: false },
    ],
  },
];

test('searchProjectDocs：空 query 或空文档返回空结果', () => {
  assert.deepEqual(searchProjectDocs(sampleDocs, ''), { total: 0, truncated: false, groups: [] });
  assert.deepEqual(searchProjectDocs(sampleDocs, null), { total: 0, truncated: false, groups: [] });
  assert.deepEqual(searchProjectDocs([], 'おはよう'), { total: 0, truncated: false, groups: [] });
});

test('searchProjectDocs：默认 all 范围与大小写不敏感匹配并按文件分组', () => {
  const res = searchProjectDocs(sampleDocs, 'alice');
  assert.equal(res.total, 2);
  assert.equal(res.truncated, false);
  assert.equal(res.groups.length, 2);
  assert.equal(res.groups[0].name, 'ch01.txt');
  assert.equal(res.groups[0].isCurrent, true);
  assert.equal(res.groups[0].matches[0].rowIndex, 0);
  assert.deepEqual(res.groups[0].matches[0].matchedFields, ['orig']);
  assert.equal(res.groups[1].name, 'ch02.txt');
  assert.equal(res.groups[1].matches[0].rowIndex, 1);
});

test('searchProjectDocs：matchCase 与 scope=orig/trans/name 精确过滤', () => {
  const caseRes = searchProjectDocs(sampleDocs, 'Alice', { matchCase: true });
  assert.equal(caseRes.total, 1);
  assert.equal(caseRes.groups[0].name, 'ch01.txt');

  const transRes = searchProjectDocs(sampleDocs, '早安', { scope: 'trans' });
  assert.equal(transRes.total, 1);
  assert.deepEqual(transRes.groups[0].matches[0].matchedFields, ['trans']);

  const origMiss = searchProjectDocs(sampleDocs, '早安', { scope: 'orig' });
  assert.equal(origMiss.total, 0);

  const nameRes = searchProjectDocs(sampleDocs, '爱丽丝', { scope: 'name' });
  assert.equal(nameRes.total, 2);
  assert.equal(nameRes.groups.length, 1);
  assert.deepEqual(nameRes.groups[0].matches.map(m => m.id), ['0001', 'NAME|0']);

  const origNameRes = searchProjectDocs(sampleDocs, 'アリス', { scope: 'name' });
  assert.equal(origNameRes.total, 3);
});

test('searchProjectDocs：超过 maxResults 时截断并设 truncated=true', () => {
  const exact = searchProjectDocs(sampleDocs, 'おはよう', { maxResults: 2 });
  assert.equal(exact.total, 2);
  assert.equal(exact.truncated, false);

  const capped = searchProjectDocs(sampleDocs, 'おはよう', { maxResults: 1 });
  assert.equal(capped.total, 1);
  assert.equal(capped.truncated, true);
  assert.equal(capped.groups.length, 1);
});

test('findProjectInconsistencies：聚合多文件不同译法并跳过未译与名字行', () => {
  const docs = [
    {
      name: 'a.txt',
      path: '/a.txt',
      paras: [
        { id: '1', content: '「おはよう」', translation: '「早安」', brackets: true, isName: false, done: true },
        { id: '2', content: ' おはよう ', translation: '早安', brackets: false, isName: false, done: true },
        { id: '3', content: '「ありがとう」', translation: '「谢谢」', brackets: true, isName: false, done: true },
        { id: '4', content: '「ありがとう」', translation: '「」', brackets: true, isName: false, done: true },
        { id: '5', content: '「ありがとう」', translation: '「感谢」', brackets: true, isName: false, done: false },
        { id: 'N1', content: 'アリス', translation: '爱丽丝', nameTr: '爱丽丝', isName: true, done: true },
      ],
    },
    {
      name: 'b.txt',
      handle: { kind: 'file' },
      paras: [
        { id: '10', content: '「おはよう」', translation: '「早上好」', brackets: true, isName: false, done: true },
        { id: '11', content: '「ありがとう」', translation: '「多谢」', brackets: true, isName: false, done: true },
        { id: '12', content: '「おはよう」', translation: '「早安」', brackets: true, isName: false, done: true },
        { id: 'N2', content: 'アリス', translation: '艾莉丝', nameTr: '艾莉丝', isName: true, done: true },
      ],
    },
  ];

  const groups = findProjectInconsistencies(docs);
  assert.equal(groups.length, 2);

  // 按 totalCount 降序：おはよう(4次) 在前，ありがとう(2次) 在后
  assert.equal(groups[0].orig, 'おはよう');
  assert.equal(groups[0].totalCount, 4);
  assert.equal(groups[0].variants.length, 2);
  assert.equal(groups[0].variants[0].trans, '早安');
  assert.equal(groups[0].variants[0].count, 3);
  assert.equal(groups[0].variants[0].refs.length, 3);
  assert.equal(groups[0].variants[1].trans, '早上好');
  assert.equal(groups[0].variants[1].count, 1);
  assert.deepEqual(groups[0].variants[1].refs[0], {
    name: 'b.txt',
    path: null,
    handle: { kind: 'file' },
    tabKey: null,
    isCurrent: false,
    rowIndex: 0,
    id: '10',
  });

  assert.equal(groups[1].orig, 'ありがとう');
  assert.equal(groups[1].totalCount, 2);
  assert.deepEqual(groups[1].variants.map(v => v.trans).sort(), ['多谢', '谢谢']);

  // maxGroups 限制
  assert.equal(findProjectInconsistencies(docs, { maxGroups: 1 }).length, 1);
});
