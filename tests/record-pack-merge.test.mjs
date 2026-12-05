import test from 'node:test';
import assert from 'node:assert/strict';
import { createRecordPack, diffRecordPackAgainstParas, extractRecordPackGlossaryDelta } from '../src/core/record-pack.js';
import { buildRecordPackReviewPlan, resolveRecordPackRowCommit } from '../src/core/diff-review.js';

test('record pack preserves optional bases and identifies both-sided edits', () => {
  const paras = [
    { orig: 'a', translation: 'pack', baseTrans: '', baseNameTr: '' },
    { orig: 'b', translation: 'pack', baseTrans: 'base' },
    { orig: 'c', translation: 'pack' },
    { orig: 'd', translation: 'base', baseTrans: 'base' },
  ];
  const pack = createRecordPack({ document: { paras } });
  assert.equal(pack.version, 1);
  assert.equal(pack.document.rows[0].baseTrans, '');
  assert.equal(pack.document.rows[0].baseNameTr, '');
  const target = paras.map(({ orig }, i) => ({ orig, translation: i === 0 ? '' : 'local' }));
  const diff = diffRecordPackAgainstParas(pack, target);
  assert.deepEqual(diff.rows.map((row) => row.conflictKind), ['pack-only', 'both-changed', 'no-base', 'pack-only']);
  const review = buildRecordPackReviewPlan({ recordDoc: { paras }, targetDoc: { paras: target } });
  assert.deepEqual(review.defaultChoices, { 0: 'take-pack', 1: 'keep-local', 2: 'take-pack', 3: 'keep-local' });
});

test('approved rows default to keep-local and support annotations-only', () => {
  const anno = { id: 'a', text: 'note' };
  const targetDoc = { paras: [{ orig: 'a', translation: 'local', pr: { status: 'approved' } }] };
  const recordDoc = { paras: [{ orig: 'a', translation: 'pack', pr: { annotations: [anno] } }] };
  const plan = buildRecordPackReviewPlan({ recordDoc, targetDoc });
  assert.equal(plan.defaultChoices[0], 'keep-local');
  const [row] = plan.files[0].rows;
  assert.deepEqual(resolveRecordPackRowCommit(row, 'keep-local'), { applyText: false, applyAnno: false });
  assert.deepEqual(resolveRecordPackRowCommit(row, 'take-pack'), { applyText: true, applyAnno: true });
  assert.deepEqual(resolveRecordPackRowCommit(row, 'annotations-only'), { applyText: false, applyAnno: true });
  assert.equal(resolveRecordPackRowCommit({ ...row, hasAnnoDiff: false }, 'annotations-only').applyAnno, false);
});

test('glossary delta includes only new keys and preserves existing entries and personas', () => {
  const current = { names: { a: 'local' }, terms: { old: '' }, personas: { a: { notes: 'local' } } };
  const incoming = {
    names: { a: 'pack', b: 'new' }, terms: { old: 'pack', fresh: 'new' },
    personas: { a: { notes: 'pack' }, b: { notes: 'new' } },
  };
  assert.deepEqual(extractRecordPackGlossaryDelta(incoming, current), {
    names: [{ src: 'b', dst: 'new' }], terms: [{ src: 'fresh', dst: 'new' }],
    personas: [{ speaker: 'b', fields: { notes: 'new' } }],
  });
  assert.equal(current.personas.a.notes, 'local');
});
