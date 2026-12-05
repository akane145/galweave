import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMultiDocDiffPlan, validateDiffFileCommit } from '../src/core/diff-review.js';
import { buildReplacePlan, buildInconsistencyUnifyPlan, buildGlossaryMigrationPlan } from '../src/core/replace-apply.js';

const builders = {
  replace: (doc) => buildReplacePlan(doc.paras, '旧', '新', 'trans', true),
  inconsistency: (doc) => buildInconsistencyUnifyPlan(doc.paras, '原', '新'),
  'glossary-migration': (doc) => buildGlossaryMigrationPlan(doc.paras, { src: '原', oldDst: '旧', newDst: '新' }),
};

for (const [kind, buildDocPlan] of Object.entries(builders)) {
  test(`${kind} groups files and excludes locked files from selectable totals`, () => {
    const doc = { id: 'a', fileKey: 'a', structRev: 2, paras: [
      { orig: '原', content: '原', translation: '旧' },
      { orig: '原', content: '原', translation: '旧', pr: { status: 'approved' } },
    ] };
    const plan = buildMultiDocDiffPlan({
      kind, buildDocPlan, docs: [doc, { ...doc, fileKey: 'b', writebackDisabled: true }, { ...doc, fileKey: 'c' }],
    });
    const picked = kind === 'replace' ? [0, 1] : [0];
    assert.deepEqual(plan.files[0].defaultPicked, picked);
    assert.equal(plan.files[1].skipped, true);
    assert.deepEqual(plan.files[1].defaultPicked, []);
    assert.deepEqual(plan.totals, { filesWithMatches: 2, totalRows: 4, pickedRows: 2 * picked.length, skippedFiles: 1 });
    assert.equal(validateDiffFileCommit(plan.files[0], { ...doc, structureRevision: 2 }, picked).ok, true);
    assert.equal(validateDiffFileCommit(plan.files[0], { ...doc, structureRevision: 3 }, picked).ok, false);
    const changed = [{ ...doc.paras[0], translation: '并发编辑' }, doc.paras[1]];
    assert.equal(validateDiffFileCommit(plan.files[0], { ...doc, structureRevision: 2, paras: changed }, picked).ok, false);
  });
}

test('a newly opened session must match the previewed file structure', () => {
  const paras = [{ orig: '原', content: '原', translation: '旧' }, { orig: '後' }];
  const plan = buildMultiDocDiffPlan({
    kind: 'replace', docs: [{ fileKey: 'a', isOpen: false, paras }], buildDocPlan: builders.replace,
  });
  const [file] = plan.files;
  assert.equal(validateDiffFileCommit(file, { paras }, [0]).ok, true);
  assert.equal(validateDiffFileCommit(file, { paras: [paras[0], { orig: '追加' }] }, [0]).reason, 'structure-changed');
});
