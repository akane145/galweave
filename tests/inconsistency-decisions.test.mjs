import test from 'node:test';
import assert from 'node:assert/strict';
import { findProjectInconsistencies } from '../src/core/project-search.js';
import {
  annotateInconsistencyGroups,
  evaluateGroupDecision,
  makeMemberRefKey,
  normalizeDecisionStore,
  recordKeepDecision,
  removeKeepDecision,
  snapshotGroupMembers,
} from '../src/core/inconsistency-decisions.js';

const orig = 'そうですか';
const line = (translation, name, extra = {}) => ({
  id: '1', content: `「${orig}」`, translation, name, done: true, ...extra,
});
const files = () => [
  {
    name: 'common.ks', relPath: 'school/common.ks', paras: [
      { content: '本当ですか', name: '桐吾' },
      { content: '小夜', isName: true },
      line('原来如此', '小夜', { nameTr: ' 学妹 ', offlineKey: 'sayo' }),
      { content: '彼女はうなずいた。', done: false },
      line('', '小夜', { done: false }),
      line('原来如此', '小夜', { nameTr: '学妹', offlineKey: 'sayo' }),
    ],
  },
  { name: 'common.ks', relPath: 'detective/common.ks', paras: [line('是这样吗', ' 侦探 ')] },
];
const scan = (docs) => findProjectInconsistencies(docs)[0];

test('scan includes neighbors, speaker split and per-file occurrences even when an earlier row is untranslated', () => {
  const group = scan(files());
  assert.equal(group.orig, orig);
  assert.equal(group.conflictKind, 'cross-speaker');
  assert.equal(group.hasSameSpeakerConflict, false);
  assert.equal(group.speakerCount, 2);
  const [first, second] = group.variants[0].refs;
  assert.equal(first.speaker, '学妹');
  assert.equal(first.rawSpeaker, '小夜');
  assert.equal(first.prevOrig, '桐吾：本当ですか');
  assert.equal(first.nextOrig, '彼女はうなずいた。');
  assert.equal(first.relPath, 'school/common.ks');
  assert.match(first.rowKey, /sayo/);
  assert.notEqual(first.rowKey, second.rowKey);
  assert.deepEqual([first.occ, second.occ, group.variants[1].refs[0].occ], [0, 2, 0]);
  assert.equal(group.variants[1].refs[0].speaker, '侦探');
});

test('same-speaker conflicts rank first, including narration and mixed-speaker groups', () => {
  const docs = files();
  docs[1].paras.push(
    { ...line('好', ''), content: 'はい' },
    { ...line('是的', ''), content: 'はい' },
  );
  assert.equal(scan(docs).orig, 'はい');
  assert.equal(scan(docs).speakerCount, 1);
  docs[0].paras[5].translation = '是这样吗';
  const mixed = findProjectInconsistencies(docs).find((group) => group.orig === orig);
  assert.equal(mixed.conflictKind, 'same-speaker');
  assert.equal(mixed.hasSameSpeakerConflict, true);
  assert.equal(mixed.speakerCount, 2);
});

test('keep snapshots are immutable, survive JSON, and ignore document or variant order', () => {
  const docs = files();
  const group = scan(docs);
  const empty = normalizeDecisionStore(null);
  const store = recordKeepDecision(empty, group, { note: '角色语气', now: 1234 });
  const restored = normalizeDecisionStore(JSON.parse(JSON.stringify(store)));
  assert.deepEqual(restored, store);
  assert.equal(empty.kept[orig], undefined);
  assert.equal(restored.kept[orig].decidedAt, 1234);
  assert.equal(restored.kept[orig].note, '角色语气');
  assert.deepEqual(snapshotGroupMembers(scan(docs.reverse())), restored.kept[orig].members);
  assert.equal(evaluateGroupDecision(group, restored, new Set([orig])).status, 'kept');
});

test('changed, added and removed occurrences each require recheck', () => {
  const group = scan(files());
  const store = recordKeepDecision(null, group);
  const changed = files();
  changed[1].paras[0].translation = '是吗？';
  const reformatted = files();
  reformatted[1].paras[0].translation = ' 是这样吗 ';
  const added = [...files(), { relPath: 'route3/common.ks', paras: [line('是这样吗', '侦探')] }];
  const removed = files();
  removed[0].paras.pop();
  for (const [docs, reason] of [
    [changed, '已有译文被修改'],
    [reformatted, '已有译文被修改'],
    [added, '出现新的同源台词'],
    [removed, '原有同源台词已减少'],
  ]) {
    const review = evaluateGroupDecision(scan(docs), store);
    assert.equal(review.status, 'recheck');
    assert.ok(review.reason.includes(reason));
  }
});

test('restore, session deferral and annotation counts', () => {
  const group = scan(files());
  const store = recordKeepDecision(null, group);
  const restored = removeKeepDecision(store, orig);
  const deferred = new Set([orig]);
  assert.equal(evaluateGroupDecision(group, store).status, 'kept');
  assert.equal(evaluateGroupDecision(group, restored).status, 'unreviewed');
  const result = annotateInconsistencyGroups([group], restored, deferred);
  assert.equal(result.groups[0].decisionStatus, 'deferred');
  assert.deepEqual(result.summary, {
    total: 1, unreviewed: 0, recheck: 0, kept: 0, deferred: 1, sameSpeaker: 0, crossSpeaker: 1,
  });
});

test('member keys normalize path separators and support missing row IDs', () => {
  assert.equal(makeMemberRefKey({ relPath: 'route\\a.ks', occ: 0 }),
    makeMemberRefKey({ relPath: './route/a.ks', rowKey: '', occ: 0 }));
  assert.notEqual(makeMemberRefKey({ relPath: 'route/a.ks', occ: 0 }),
    makeMemberRefKey({ relPath: 'route/a.ks', occ: 1 }));
});
