import assert from 'node:assert/strict';
import test from 'node:test';
import { diffSourcePair } from '../src/core/srcdiff.js';
import { addEntry, emptyTm } from '../src/core/tm.js';
import { buildLineContext } from '../src/ui/inspector/line-context.js';

test('a missing active line produces an empty context', () => {
  assert.deepEqual(buildLineContext({ para: null }), {
    speaker: '', speakerTr: '', persona: null, personaSummary: '',
    tmSuggestions: [], termHits: [], qaIssues: [],
  });
});

test('looks up a persona by original speaker and summarizes nonempty fields', () => {
  const glossary = {
    names: { 凛: '小凛' },
    personas: { 凛: { firstPerson: ' ボク ', tone: '冷静', note: ' ' } },
  };
  const ctx = buildLineContext({ para: { name: ' 凛 ', content: 'おはよう' }, glossary });
  assert.equal(ctx.speaker, '凛');
  assert.equal(ctx.speakerTr, '小凛');
  assert.deepEqual(ctx.persona, { firstPerson: 'ボク', tone: '冷静' });
  assert.equal(ctx.personaSummary, '自称：ボク；语气 / 口吻：冷静');
  assert.equal(buildLineContext({ para: { name: '凛', nameTr: '阿凛' }, glossary }).speakerTr, '阿凛');
});

test('orders exact matches by speaker first, then confirmation, then recency', () => {
  const src = '今日はとてもいい天気ですね';
  let tm = emptyTm();
  tm = addEntry(tm, src, '说话人的草稿', 10, { name: '凛', status: 'draft', src: 'mt' });
  tm = addEntry(tm, src, '较早的已确认译文', 20, { name: '葵', status: 'confirmed' });
  tm = addEntry(tm, src, '较新的已确认译文', 30, { name: '澪', status: 'confirmed' });
  tm = addEntry(tm, src, '最新的通用草稿', 40, { status: 'draft' });
  const { tmSuggestions } = buildLineContext({ para: { content: src, name: '凛' }, tm });
  assert.deepEqual(tmSuggestions.map(({ entry }) => entry.dst), [
    '说话人的草稿', '较新的已确认译文', '较早的已确认译文', '最新的通用草稿',
  ]);
  assert.deepEqual(tmSuggestions.map(({ confirmed }) => confirmed), [false, true, true, false]);
  assert.ok(tmSuggestions.every(({ kind, diff }) => kind === 'exact' && diff === null));
});

test('includes a source diff for similar hits without repeating exact suggestions', () => {
  const src = '今日はとてもいい天気ですね';
  const similarSrc = '今日はとてもいい天気ですよ';
  let tm = addEntry(emptyTm(), `${src}。`, '天气真好呢', 10);
  tm = addEntry(tm, `${src}！`, '确实是个好天气', 20, { name: '凛' });
  tm = addEntry(tm, '今日はとてもいい天気ですか', '天气真好呢', 30);
  tm = addEntry(tm, similarSrc, '天气真好啊', 40);
  const { tmSuggestions } = buildLineContext({ para: { content: src, name: '凛' }, tm });
  assert.deepEqual(tmSuggestions.map(({ kind, entry }) => [kind, entry.dst]), [
    ['exact', '确实是个好天气'], ['exact', '天气真好呢'], ['similar', '天气真好啊'],
  ]);
  const similar = tmSuggestions[2];
  assert.ok(similar.score > 0 && similar.score < 1);
  assert.deepEqual(similar.diff, diffSourcePair(src, similarSrc));
  assert.equal(similar.diff.aMid, 'ね');
  assert.equal(similar.diff.bMid, 'よ');
});

test('deduplicates glossary hits and integrates term QA and optional control QA', () => {
  const para = { content: '魔法、魔法だよ[r]', translation: '这是咒术。' };
  const glossary = { terms: { 魔法: '魔法术' } };
  const ctx = buildLineContext({ para, glossary, checkControls: true });
  assert.deepEqual(ctx.termHits, [{ src: '魔法', dst: '魔法术' }]);
  const issues = ctx.qaIssues.issues ?? ctx.qaIssues;
  assert.deepEqual(issues.filter(({ kind }) => kind === 'term'), [
    { kind: 'term', term: '魔法', expect: '魔法术' },
  ]);
  assert.ok(issues.some(({ kind, ch }) => kind === 'control' && ch === '[r]'));
  const unchecked = buildLineContext({ para, glossary });
  assert.ok(!(unchecked.qaIssues.issues ?? unchecked.qaIssues).some(({ kind }) => kind === 'control'));
});
