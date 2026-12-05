import { normalizePath } from './project-root.js';

function memberPath(path) {
  return normalizePath(path).replace(/^(?:\.\/)+/, '');
}

export function makeMemberRefKey(ref) {
  const path = memberPath(ref.relPath || ref.name);
  return JSON.stringify([path, String(ref.rowKey || ''), ref.occ ?? 0]);
}

function compareMembers(a, b) {
  if (a.refKey !== b.refKey) return a.refKey < b.refKey ? -1 : 1;
  if (a.trans === b.trans) return 0;
  return a.trans < b.trans ? -1 : 1;
}

export function snapshotGroupMembers(group) {
  return group.variants.flatMap((variant) => variant.refs.map((ref) => ({
    refKey: makeMemberRefKey(ref),
    relPath: memberPath(ref.relPath || ref.name),
    rowKey: String(ref.rowKey || ''),
    occ: ref.occ ?? 0,
    trans: String(ref.trans ?? variant.trans),
  }))).sort(compareMembers);
}

function validMember(member) {
  return member && typeof member.relPath === 'string' && typeof member.rowKey === 'string'
    && Number.isSafeInteger(member.occ) && member.occ >= 0 && typeof member.trans === 'string';
}

export function normalizeDecisionStore(raw) {
  const store = { version: 1, updatedAt: '', kept: Object.create(null) };
  if (raw?.version !== 1 || !raw.kept || typeof raw.kept !== 'object' || Array.isArray(raw.kept)) return store;
  if (typeof raw.updatedAt === 'string') store.updatedAt = raw.updatedAt;
  for (const [orig, decision] of Object.entries(raw.kept)) {
    if (!orig || decision?.orig !== orig || !Number.isFinite(decision.decidedAt)
      || !Array.isArray(decision.members) || !decision.members.length
      || !Array.from(decision.members).every(validMember)) continue;
    const members = decision.members.map(({ relPath, rowKey, occ, trans }) => ({
      refKey: makeMemberRefKey({ relPath, rowKey, occ }),
      relPath: memberPath(relPath),
      rowKey,
      occ,
      trans,
    })).sort(compareMembers);
    store.kept[orig] = { orig, decidedAt: decision.decidedAt, members };
    if (typeof decision.note === 'string' && decision.note) store.kept[orig].note = decision.note;
  }
  return store;
}

export function recordKeepDecision(store, group, { note = '', now = Date.now() } = {}) {
  const next = normalizeDecisionStore(store);
  next.updatedAt = new Date(now).toISOString();
  next.kept[group.orig] = {
    orig: group.orig,
    ...(note ? { note: String(note) } : {}),
    decidedAt: now,
    members: snapshotGroupMembers(group),
  };
  return next;
}

export function removeKeepDecision(store, origKey) {
  const next = normalizeDecisionStore(store);
  if (Object.hasOwn(next.kept, origKey)) {
    delete next.kept[origKey];
    next.updatedAt = new Date().toISOString();
  }
  return next;
}

export function evaluateGroupDecision(group, store, deferredSet) {
  const orig = group.orig;
  const decision = store?.kept && Object.hasOwn(store.kept, orig) ? store.kept[orig] : null;
  if (!decision) {
    if (deferredSet?.has(orig)) return { status: 'deferred', reason: '本次会话稍后判断', decision: null };
    return { status: 'unreviewed', reason: '', decision: null };
  }

  const current = snapshotGroupMembers(group);
  const kept = decision.members;
  if (current.length === kept.length && current.every((member, i) => compareMembers(member, kept[i]) === 0)) {
    return { status: 'kept', reason: '', decision };
  }
  const keptCounts = new Map();
  for (const { refKey } of kept) keptCounts.set(refKey, (keptCounts.get(refKey) ?? 0) + 1);
  for (const { refKey } of current) {
    const remaining = keptCounts.get(refKey) ?? 0;
    if (remaining === 0) return { status: 'recheck', reason: '出现新的同源台词，建议复核', decision };
    keptCounts.set(refKey, remaining - 1);
  }
  const reason = current.length < kept.length ? '原有同源台词已减少，建议复核' : '已有译文被修改，建议复核';
  return { status: 'recheck', reason, decision };
}

export function annotateInconsistencyGroups(groups, store, deferredSet) {
  const summary = {
    total: groups.length, unreviewed: 0, recheck: 0, kept: 0, deferred: 0, sameSpeaker: 0, crossSpeaker: 0,
  };
  const annotated = groups.map((group) => {
    const { status, reason, decision } = evaluateGroupDecision(group, store, deferredSet);
    summary[status]++;
    summary[group.conflictKind === 'cross-speaker' ? 'crossSpeaker' : 'sameSpeaker']++;
    return { ...group, decisionStatus: status, decisionReason: reason, decision };
  });
  return { groups: annotated, summary };
}
