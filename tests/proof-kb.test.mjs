// tests/proof-kb.test.mjs — 译注库（校对积累知识库）核心逻辑、索引性能、Obsidian 三方对比与快照回归测试
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCaptureDraft,
  buildKbIndex,
  classifyObsidianImport,
  computeSyncDigest,
  evaluatePitfallAlertsForTrans,
  matchKbForLine,
  mergeObsidianFieldsIntoLocal,
  normalizeKbEntry,
  parseObsidianCaseMarkdown,
  resolveUniqueChangeRowIndex,
  searchKbEntries,
  serializeKbEntryToObsidianMd,
  validateKbDraft,
} from '../src/core/proof-kb.js';

test('三类译注模型校验与规范化：case / pattern / pitfall 各自最小契约', () => {
  assert.equal(validateKbDraft({ type: 'case', original: 'おはよう', after: '' }).ok, false);
  assert.equal(validateKbDraft({ type: 'case', original: 'おはよう', after: '早安' }).ok, true);

  assert.equal(validateKbDraft({ type: 'pattern', triggers: [], original: '', after: '不愧是' }).ok, false);
  assert.equal(validateKbDraft({ type: 'pattern', triggers: ['さすがに'], after: '不愧是' }).ok, true);

  assert.equal(validateKbDraft({ type: 'pitfall', triggers: ['大丈夫'], note: '' }).ok, false);
  const pit = validateKbDraft({
    type: 'pitfall',
    triggers: ['大丈夫', '大丈夫'],
    antiPattern: '没关系',
    antiPatternEnabled: true,
    note: '拒绝场景下常译作「不必了/不用了」',
  });
  assert.equal(pit.ok, true);
  assert.deepEqual(pit.entry.triggers, ['大丈夫']);
  assert.equal(pit.entry.antiPatternEnabled, true);
});

test('预建索引匹配：精确 > 字面触发 > 有预算 bigram 模糊，pitfall 仅在字面命中且译文含反例时提醒且不可直接插入', () => {
  const entries = [
    normalizeKbEntry({
      id: '11111111-1111-4111-8111-111111111111',
      type: 'case',
      original: '「さすがにそれは無理だよ」',
      before: '「不愧是那个不可能哦」',
      after: '「那未免太强人所难了吧」',
      note: 'さすがに 在否定语境下表“再怎么说也”',
      triggers: ['さすがに'],
      character: 'アリス',
    }),
    normalizeKbEntry({
      id: '22222222-2222-4222-8222-222222222222',
      type: 'pitfall',
      original: '「いいえ、大丈夫です」',
      triggers: ['大丈夫'],
      antiPattern: '没关系',
      antiPatternEnabled: true,
      note: '婉拒场景优先译「不用了」而非「没关系」',
    }),
    normalizeKbEntry({
      id: '33333333-3333-4333-8333-333333333333',
      type: 'case',
      original: '「夕暮れの校舎を二人で歩いた」',
      after: '「两人并肩走在暮色笼罩的教学楼里」',
      note: '画面感润色',
    }),
  ];
  const idx = buildKbIndex(entries);

  // 1) 字面触发 + pitfall 反例命中（不可直接插入）
  const r1 = matchKbForLine(idx, { orig: '「あ、大丈夫ですよ」', trans: '「啊，没关系哦」' });
  assert.equal(r1.hits.length, 1);
  assert.equal(r1.hits[0].entry.type, 'pitfall');
  assert.equal(r1.hits[0].pitfallTriggered, true);
  assert.equal(r1.hits[0].insertableText, '');
  assert.equal(r1.pitfallAlerts.length, 1);

  // 2) 译文不含反例词时不触发 pitfallAlert
  const r2 = matchKbForLine(idx, { orig: '「あ、大丈夫ですよ」', trans: '「啊，不用客气」' });
  assert.equal(r2.pitfallAlerts.length, 0);

  // 3) 模糊相似召回（不依赖触发词）
  const r3 = matchKbForLine(idx, { orig: '「夕暮れの校舎を一人で歩いた」' });
  assert.equal(r3.hits.length, 1);
  assert.equal(r3.hits[0].matchKind, 'similar');
  assert.equal(r3.hits[0].insertableText, '「两人并肩走在暮色笼罩的教学楼里」');

  // 4) 模糊相似度绝不误触 pitfall 反例提醒
  const r4 = matchKbForLine(idx, { orig: '「いいえ、大丈ぶです」', trans: '「没关系」' });
  assert.equal(r4.pitfallAlerts.length, 0);
});

test('Obsidian galnote: 1 双向无损往返与三方对比导回分类', () => {
  const original = normalizeKbEntry({
    id: '01234567-89ab-4def-8123-456789abcdef',
    type: 'pattern',
    status: 'mastered',
    title: 'さすがに 的转折用法',
    project: '测试作品',
    route: '共通线',
    character: 'アリス',
    original: '「さすがに無理」',
    before: '「不愧是不行」',
    after: '「这未免太勉强了」',
    note: '含代码块 ```quote``` 也能安全转义',
    triggers: ['さすがに'],
    antiPattern: '不愧是',
    tags: ['机翻腔', '惯用表达'],
  });
  const md = serializeKbEntryToObsidianMd(original);
  assert.ok(md.startsWith('---\ngalnote: 1\n'));
  const parsed = parseObsidianCaseMarkdown(md, `${original.id}.md`);
  assert.ok(parsed);
  assert.equal(parsed.id, original.id);
  assert.equal(parsed.type, 'pattern');
  assert.equal(parsed.status, 'mastered');
  assert.deepEqual(parsed.triggers, ['さすがに']);
  assert.equal(parsed.antiPattern, '不愧是');
  assert.equal(parsed.note, original.note);

  // 三方对比分类验证
  const local = { ...parsed, obsidianDigest: computeSyncDigest(parsed) };
  assert.equal(classifyObsidianImport(null, parsed).state, 'new');
  assert.equal(classifyObsidianImport(local, parsed).state, 'identical');
  const extEdited = { ...parsed, note: 'Obsidian 里补充的新心得' };
  assert.equal(classifyObsidianImport(local, extEdited).state, 'external_only');
  const localEdited = { ...local, note: 'Galweave 内修改的心得' };
  assert.equal(classifyObsidianImport(localEdited, parsed).state, 'local_only');
  assert.equal(classifyObsidianImport(localEdited, extEdited).state, 'conflict');
  const noBaseLocal = { ...local, obsidianDigest: '' };
  assert.equal(classifyObsidianImport(noBaseLocal, extEdited).state, 'no_baseline_diff');
});

test('buildCaptureDraft 冻结快照优先级与 no-mt 隔离', () => {
  const doc = {
    name: 'ch01.ks',
    path: 'E:/proj/ch01.ks',
    paras: [
      { orig: '☆1☆☆前句', content: '前句', translation: '前句译', name: 'A', nameTr: '甲' },
      {
        orig: '☆2☆☆「さすがに無理」',
        content: '「さすがに無理」',
        translation: '「那未免太勉强了」',
        name: 'A',
        nameTr: '甲',
        pr: { status: 'pending', annotations: [{ id: 'an1', type: 'note', text: '注意口气', resolved: false }] },
      },
    ],
  };

  // 有匹配改动记录时优先取改动记录 before
  const dChange = buildCaptureDraft({
    doc,
    rowIndex: 1,
    changes: [{ id: 'c1', line: 2, paraId: '☆2☆☆「さすがに無理」', field: 'translation', before: '「不愧是勉强」', after: '「那未免太勉强了」' }],
    mtBaselineText: '「机翻初稿」',
    allowMtBaseline: true,
    defaultProject: '记忆作品',
  });
  assert.equal(dChange.before, '「不愧是勉强」');
  assert.equal(dChange.beforeSource, '校对改动');
  assert.equal(dChange.project, '记忆作品');
  assert.equal(dChange.rowAnnotations.length, 1);

  // 无改动记录时取 MT 基线；no-mt (allowMtBaseline=false) 时严格不读 MT 基线
  const dMt = buildCaptureDraft({ doc, rowIndex: 1, mtBaselineText: '「机翻初稿」', allowMtBaseline: true });
  assert.equal(dMt.before, '「机翻初稿」');
  assert.ok(dMt.tags.includes('机翻腔'));

  const dNoMt = buildCaptureDraft({ doc, rowIndex: 1, mtBaselineText: '「机翻初稿」', allowMtBaseline: false });
  assert.equal(dNoMt.before, '');
  assert.equal(dNoMt.beforeSource, '');
});

test('searchKbEntries 多维筛选与 3,000 条大库热态切行性能预算', () => {
  const now = new Date().toISOString();
  const old = '2020-01-01T00:00:00.000Z';
  const sample = [
    normalizeKbEntry({ type: 'case', status: 'pending', project: '作品A', tags: ['机翻腔'], original: 'テスト一', after: '测试一', updatedAt: now }),
    normalizeKbEntry({ type: 'pitfall', status: 'mastered', project: '作品B', tags: ['误译纠偏'], triggers: ['大丈夫'], note: '避坑说明', updatedAt: old }),
  ];
  assert.equal(searchKbEntries(sample, { type: 'pitfall', status: 'mastered' }).length, 1);
  assert.equal(searchKbEntries(sample, { project: '作品A', recentHours: 24 }).length, 1);
  assert.equal(searchKbEntries(sample, { query: '避坑' }).length, 1);

  // 3,000 条索引热态查询基准
  const large = Array.from({ length: 3000 }, (_, i) => normalizeKbEntry({
    type: i % 5 === 0 ? 'pattern' : 'case',
    original: `これはテスト用の台詞番号${i}番目でございます`,
    after: `这是测试台词第${i}号`,
    triggers: i % 10 === 0 ? [`固有語${i}`] : [],
  }));
  const idx = buildKbIndex(large);
  const t0 = performance.now();
  for (let k = 0; k < 20; k += 1) {
    matchKbForLine(idx, { orig: `これはテスト用の台詞番号${k * 7}番目でございますね` });
  }
  const avgMs = (performance.now() - t0) / 20;
  assert.ok(avgMs < 25, `单次切行匹配均耗应远低于 25ms，实测 ${avgMs.toFixed(2)}ms`);
});

test('交叉检验回归：kbMeta 无损保留斜杠触发词/空字段/正文原文行，合并导回保留本地专属字段', () => {
  const entry = normalizeKbEntry({
    id: '44444444-4444-4444-8444-444444444444',
    type: 'pitfall',
    project: '',
    original: '',
    after: '',
    triggers: ['a/b', 'c / d'],
    antiPattern: '没关系',
    antiPatternEnabled: true,
    note: '正文里自己写的\n【触发词】不应被吃掉',
    context: '本地完整前后文快照',
  });
  const md = serializeKbEntryToObsidianMd(entry);
  const parsed = parseObsidianCaseMarkdown(md, `${entry.id}.md`);
  assert.ok(parsed);
  assert.equal(parsed.project, '');
  assert.equal(parsed.original, '');
  assert.equal(parsed.after, '');
  assert.deepEqual(parsed.triggers, ['a/b', 'c / d']);
  assert.equal(parsed.note, entry.note);
  // 导出再原样解析不得误判为 external_only
  const localWithDigest = { ...entry, obsidianDigest: computeSyncDigest(entry) };
  assert.equal(classifyObsidianImport(localWithDigest, parsed).state, 'identical');

  // 若用户在 Obsidian 把原本占位为空的「采用译文」改成了真正译文，导回时必须保留外部新译文并判为 external_only
  const editedInObsidian = md.replace('## 采用译文\n\n```text\n正文里自己写的\n【触发词】不应被吃掉\n```', '## 采用译文\n\n```text\n不用了\n```');
  const parsedEdited = parseObsidianCaseMarkdown(editedInObsidian, `${entry.id}.md`);
  assert.equal(parsedEdited.after, '不用了');
  assert.equal(classifyObsidianImport(localWithDigest, parsedEdited).state, 'external_only');

  // 合并导回保留本地 antiPatternEnabled 与 context
  const extUpdated = { ...parsed, note: '外部补充新心得' };
  const merged = mergeObsidianFieldsIntoLocal(localWithDigest, extUpdated);
  assert.equal(merged.note, '外部补充新心得');
  assert.equal(merged.antiPatternEnabled, true);
  assert.equal(merged.context, '本地完整前后文快照');
});

test('交叉检验回归：重复原句不串行、括号口径一致、说话人字段收录、no-mt 过滤 MT 改动与稀有 bigram 优先', () => {
  const dupDoc = {
    name: 'dup.ks',
    paras: [
      { orig: '☆1☆☆「おはよう」', content: '「おはよう」', brackets: true, translation: '「早安」', name: 'アリス', nameTr: '爱丽丝' },
      { orig: '☆1☆☆「おはよう」', content: '「おはよう」', brackets: true, translation: '「早安」', name: 'ボブ', nameTr: '鲍勃' },
    ],
  };
  // 第一行的改动绝不可被第二行借用
  const d2 = buildCaptureDraft({
    doc: dupDoc,
    rowIndex: 1,
    changes: [{ id: 'c1', line: 1, paraId: '☆1☆☆「おはよう」', field: 'translation', before: '「早上好」', after: '「早安」', source: 'edit' }],
  });
  assert.equal(d2.before, '');

  // 第一行带括号译文能精确匹配带括号历史
  const d1 = buildCaptureDraft({
    doc: dupDoc,
    rowIndex: 0,
    changes: [{ id: 'c1', line: 1, paraId: '☆1☆☆「おはよう」', field: 'translation', before: '「早上好」', after: '「早安」', source: 'edit' }],
  });
  assert.equal(d1.before, '早上好');

  // 重复 orig 在旧行号失效时拒绝歧义归属
  assert.equal(resolveUniqueChangeRowIndex({ line: 99, paraId: '☆1☆☆「おはよう」' }, dupDoc.paras), -1);

  // 普通行说话人译名框按 Alt+K 指定 fieldOverride='nameTr'
  const dName = buildCaptureDraft({ doc: dupDoc, rowIndex: 0, fieldOverride: 'nameTr' });
  assert.equal(dName.original, 'アリス');
  assert.equal(dName.after, '爱丽丝');

  // no-mt 模式下过滤 source='mt' 以及人工改机翻留下的 beforeSrc='mt' 历史改动
  const dNoMtChange = buildCaptureDraft({
    doc: dupDoc,
    rowIndex: 0,
    allowMtBaseline: false,
    changes: [{ id: 'c2', line: 1, paraId: '☆1☆☆「おはよう」', field: 'translation', before: '「机翻初稿」', after: '「早安」', source: 'edit', beforeSrc: 'mt' }],
  });
  assert.equal(dNoMtChange.before, '');

  // 高频前缀超过 300 条时，稀有 bigram 优先召回最高相似度目标
  const filler = Array.from({ length: 350 }, (_, i) => normalizeKbEntry({
    original: `これは共通の前置き${i}です`,
    after: `通用前缀${i}`,
  }));
  const target = normalizeKbEntry({
    id: '55555555-5555-4555-8555-555555555555',
    original: 'これは共通の不思議な星屑の物語です',
    after: '这是不可思议的星尘物语',
  });
  const idx = buildKbIndex([...filler, target]);
  const hitRes = matchKbForLine(idx, { orig: 'これは共通の不思議な星屑の物語ですよ', limit: 3 });
  assert.equal(hitRes.hits[0]?.entry.id, target.id);

  // 独立评估 30 条避坑提醒（不受 top-3 或 24 条截断，literalPitfalls 全量无损）
  const thirtyPitfalls = Array.from({ length: 30 }, (_, i) => normalizeKbEntry({
    type: 'pitfall',
    triggers: [`詞${i}X`],
    antiPattern: `错${i}X`,
    antiPatternEnabled: true,
    note: `注意${i}`,
  }));
  const pIdx = buildKbIndex(thirtyPitfalls);
  const orig30 = thirtyPitfalls.map((_, i) => `詞${i}X`).join('');
  const trans30 = thirtyPitfalls.map((_, i) => `错${i}X`).join('');
  const allMatch = matchKbForLine(pIdx, { orig: orig30, limit: 3 });
  assert.equal(allMatch.hits.length, 3);
  assert.equal(allMatch.literalPitfalls.length, 30);
  const alerts = evaluatePitfallAlertsForTrans(allMatch.literalPitfalls, trans30);
  assert.equal(alerts.length, 30);
});
