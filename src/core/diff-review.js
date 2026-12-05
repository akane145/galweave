import { planReplaceCommit } from './replace-apply.js';
import { diffRecordPackAgainstParas, extractRecordPackGlossaryDelta } from './record-pack.js';

function fileGroup({ fileKey, docId, name, relPath, path, handle, projectId, isOpen, writebackDisabled, structRev }) {
  return { fileKey, docId, name, relPath, path, handle, projectId, isOpen, writebackDisabled, structRev };
}

function structureOf(paras) {
  return JSON.stringify(paras.map((p) => [p?.orig, p?.offlineKey, p?.hasNameSlot, p?.isName]));
}

export function buildMultiDocDiffPlan({ kind, docs, title, subtitle, buildDocPlan, scope = 'open' }) {
  const files = [];
  const totals = { filesWithMatches: 0, totalRows: 0, pickedRows: 0, skippedFiles: 0 };
  for (const doc of docs) {
    const skipped = scope !== 'active' && !!doc.writebackDisabled;
    const { field, rows: sourceRows, defaultPicked: picks } = skipped ? { rows: [] } : buildDocPlan(doc);
    const rows = sourceRows.map((row) => ({
      ...row,
      speaker: row.speaker || doc.paras[row.i]?.nameTr || doc.paras[row.i]?.name || '',
      approved: row.approved ?? doc.paras[row.i]?.pr?.status === 'approved',
    }));
    if (!skipped && !rows.length) continue;
    const defaultPicked = skipped ? [] : picks ?? rows.map((row) => row.i);
    files.push({
      ...fileGroup(doc), field, rows, defaultPicked, skipped,
      skipReason: skipped ? '已锁定原格式写回' : '',
      structure: !doc.isOpen && !skipped ? structureOf(doc.paras) : undefined,
    });
    totals.skippedFiles += Number(skipped);
    totals.filesWithMatches += Number(rows.length > 0);
    totals.totalRows += rows.length;
    totals.pickedRows += defaultPicked.length;
  }
  return { ok: true, kind, title, subtitle, scope, files, totals };
}

export function validateDiffFileCommit(file, doc, picked, scope = 'open') {
  if (!doc || (file.isOpen && doc.id !== file.docId)) return { ok: false, reason: 'document-closed' };
  if (file.skipped || (scope !== 'active' && doc.writebackDisabled)) return { ok: false, reason: 'writeback-disabled' };
  if ((doc.structureRevision || 0) !== (file.structRev || 0)
    || (file.structure !== undefined && structureOf(doc.paras) !== file.structure)) {
    return { ok: false, reason: 'structure-changed' };
  }
  return planReplaceCommit({ paras: doc.paras, rows: file.rows, picked, field: file.field });
}

export function recordPackGlossaryItems(delta) {
  return Object.entries(delta).flatMap(([kind, entries]) => entries.map((entry) => ({
    ...entry, kind, key: `${kind}:${entry.src ?? entry.speaker}`,
  })));
}

export function buildRecordPackReviewPlan({ recordDoc, targetDoc, packGlossary, currentGlossary }) {
  const kind = 'record-pack';
  const diff = diffRecordPackAgainstParas({ document: { rows: recordDoc.paras } }, targetDoc.paras);
  if (!diff.ok) return { ...diff, kind };
  const defaultChoices = Object.fromEntries(diff.rows.map((row) => [
    row.i, row.targetApproved || row.conflictKind === 'both-changed' || row.localOnly ? 'keep-local' : 'take-pack',
  ]));
  const glossaryDelta = extractRecordPackGlossaryDelta(packGlossary, currentGlossary);
  return {
    ok: true, kind, title: `合并记录包到「${targetDoc.name}」`,
    targetDocId: targetDoc.id, recordDocId: recordDoc.id,
    targetEditRev: targetDoc.editRevision || 0, targetStructRev: targetDoc.structureRevision || 0,
    recordEditRev: recordDoc.editRevision || 0,
    files: [{
      ...fileGroup({ ...targetDoc, fileKey: targetDoc.id, docId: targetDoc.id, isOpen: true, structRev: targetDoc.structureRevision || 0 }),
      rows: diff.rows,
    }],
    defaultChoices, glossaryDelta, defaultGlossaryPicks: recordPackGlossaryItems(glossaryDelta).map(({ key }) => key),
  };
}

export function resolveRecordPackRowCommit(row, choice) {
  return {
    applyText: choice === 'take-pack' && row.hasTextDiff,
    applyAnno: (choice === 'take-pack' || choice === 'annotations-only') && row.hasAnnoDiff,
  };
}
