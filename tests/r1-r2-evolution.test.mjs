import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeSavedState, mergeSavedStateWithReport, makePara } from '../src/core/parsers.js';
import { collectProofData, applyProofData, collectDiagnostics } from '../src/state/proof-logic.js';
import { buildSnapshot, diffSnapshot, patchFromSnapshot } from '../src/core/history.js';
import { formatOverwriteSummary } from '../src/state/phase5-logic.js';
import { collectFromParas, findConfirmed, addEntry, emptyTm, TM_STATUS } from '../src/core/tm.js';
import { analyzeRowQA, controlMisses, kanaResidueMisses, collectExtendedQA } from '../src/core/qa.js';
import { suggestBreak, visualWidth } from '../src/core/width.js';

const P = (content, translation, extra = {}) => ({
  orig: `☆0001☆☆${content}`,
  content,
  translation,
  name: '',
  nameTr: '',
  isName: false,
  brackets: false,
  done: Boolean(translation && translation.trim()),
  ...extra,
});

/* ---------------- R1.1 三方基准恢复与 R1-01 校验 ---------------- */

test('R1.1: 带基准 B/D/L 恢复已译行二校润色与显式清空', () => {
  const fresh = [
    P('おはよう', '早上好', { orig: '☆1☆☆おはよう', baseTrans: '早上好' }),
    P('おやすみ', '晚安', { orig: '☆2☆☆おやすみ', baseTrans: '晚安' }),
  ];
  const saved = [
    { orig: '☆1☆☆おはよう', translation: '早安呀', nameTr: '', src: 'human', baseTrans: '早上好', baseNameTr: '' },
    { orig: '☆2☆☆おやすみ', translation: '', nameTr: '', src: 'human', baseTrans: '晚安', baseNameTr: '' },
  ];
  const rep = mergeSavedStateWithReport(fresh, saved);
  assert.equal(rep.restored, 2);
  assert.equal(rep.conflicts, 0);
  assert.equal(rep.paras[0].translation, '早安呀');
  assert.equal(rep.paras[1].translation, '');
  assert.equal(rep.paras[1].done, false);
});

test('R1.1: 外部已修改磁盘译文（D !== B）且本地也改过（L !== B）时保磁盘并报冲突', () => {
  const fresh = [P('おはよう', '早安（外部改）', { orig: '☆1☆☆おはよう' })];
  const saved = [
    { orig: '☆1☆☆おはよう', translation: '早安（本地改）', nameTr: '', src: 'human', baseTrans: '早上好', baseNameTr: '' },
  ];
  const rep = mergeSavedStateWithReport(fresh, saved);
  assert.equal(rep.restored, 0);
  assert.equal(rep.conflicts, 1);
  assert.equal(rep.paras[0].translation, '早安（外部改）');
});

test('R1-01 (P0): order 模式换序后命中相同 offlineKey 但 orig 不同，绝不张冠李戴', () => {
  const fresh = [
    P('B', '', { orig: '☆offline:1☆☆B', offlineKey: '1' }),
    P('A', '', { orig: '☆offline:2☆☆A', offlineKey: '2' }),
  ];
  const saved = [
    { orig: '☆offline:1☆☆A', offlineKey: '1', translation: '译文A', nameTr: '', baseTrans: '' },
    { orig: '☆offline:2☆☆B', offlineKey: '2', translation: '译文B', nameTr: '', baseTrans: '' },
  ];
  const out = mergeSavedState(fresh, saved);
  assert.equal(out[0].translation, '');
  assert.equal(out[1].translation, '');
});

/* ---------------- R1.2 批注 v2 / 快照清空摘要 / TM 零污染 ---------------- */

test('R1.2: proof.json v2 精确隔离重复短句批注与状态，且兼容 v1 读取', () => {
  const paras = [
    makePara('☆0001☆☆「……」', '「……」'),
    makePara('☆0002☆☆「……」', '「……」'),
    makePara('☆0003☆☆「……」', '「……」'),
  ];
  // 模拟无唯一编号场景下三条相同 orig
  paras.forEach((p) => { p.orig = '「……」'; });
  paras[1].pr = { status: 'approved', annotations: [] };
  paras[2].pr = { status: 'issue', annotations: [{ id: 'a1', type: 'issue', text: '第三句批注', resolved: false, at: 1 }] };

  const pack = collectProofData(paras, []);
  assert.equal(pack.version, 2);
  assert.equal(pack.byRow.length, 2);

  const fresh = paras.map(() => ({ ...makePara('☆0001☆☆「……」', '「……」'), orig: '「……」', pr: { status: 'pending', annotations: [] } }));
  applyProofData(fresh, pack);
  assert.equal(fresh[0].pr.status, 'pending');
  assert.equal(fresh[1].pr.status, 'approved');
  assert.equal(fresh[2].pr.status, 'issue');
  assert.equal(fresh[2].pr.annotations[0].text, '第三句批注');
});

test('R1-08: 快照后新增的译文会被清空，formatOverwriteSummary(diff, patches) 不漏报清空行', () => {
  const snap = buildSnapshot([makePara('☆1☆☆あ', '啊'), makePara('☆2☆☆い', '')], 1, 's1');
  const cur = [makePara('☆1☆☆あ', '啊'), makePara('☆2☆☆い', '后来补的')];
  const diff = diffSnapshot(snap, cur);
  const patches = patchFromSnapshot(snap, cur);
  assert.equal(diff.changed.length, 0);
  assert.equal(patches.length, 1);
  const summary = formatOverwriteSummary(diff, patches);
  assert.equal(summary.totalImpact, 1);
  assert.match(summary.label, /清空后续新增 1 行/);
});

test('R1.2: TM 开启 preserveConfirmedDst 时草稿不得覆盖已有 CONFIRMED 译文，findConfirmed 支持退回通用已确认记忆', () => {
  let tm = emptyTm();
  tm = addEntry(tm, 'おはよう', '早上好（定稿）', 1000, { name: '真白', status: TM_STATUS.CONFIRMED, src: 'human' });
  tm = addEntry(tm, 'ありがとう', '谢谢（通用定稿）', 1000, { name: '', status: TM_STATUS.CONFIRMED, src: 'human' });
  tm = addEntry(tm, 'ありがとう', '谢谢（真白草稿）', 1001, { name: '真白', status: TM_STATUS.DRAFT, src: 'mt' });

  // 应用层收割遇同句新机翻草稿：绝不覆盖原定稿
  const res = collectFromParas([
    { isName: false, name: '真白', content: 'おはよう', translation: '早安（机翻草稿）', src: 'mt', pr: { status: 'pending' } },
  ], tm, 2000, { preserveConfirmedDst: true });
  assert.equal(res.added, 0);
  assert.equal(findConfirmed(res.tm, 'おはよう', '真白')?.dst, '早上好（定稿）');

  // 指定说话人仅有草稿时，回退命中通用已确认记忆
  assert.equal(findConfirmed(tm, 'ありがとう', '真白')?.dst, '谢谢（通用定稿）');
});

/* ---------------- R2 控制符分级护栏 / 假名残留 / width 断点 ---------------- */

test('R2-01: 默认必检非 line-break 控制符（wait/position/font/command）与全角误输，放行普通断行重排', () => {
  // 缺失 [np] (wait) 或 %p10; (position) 默认必报
  const rWait = analyzeRowQA(P('次へ[np]進む%p10;', '继续前进'), null);
  assert.equal(rWait.issues.filter((x) => x.kind === 'control').length, 2);

  // 全角误输 ［ｒ］ 默认必报
  const rFull = analyzeRowQA(P('そう[r]だね', '是这样［ｒ］啊'), null);
  assert.equal(rFull.issues.filter((x) => x.kind === 'control' && x.fullwidth).length, 1);

  // 仅删去软断行 [r] 默认不报错；开启 checkControls 后报
  const rSoftOff = analyzeRowQA(P('あ[r]い', '啊咦'), null);
  assert.equal(rSoftOff.issues.filter((x) => x.kind === 'control').length, 0);
  const rSoftOn = analyzeRowQA(P('あ[r]い', '啊咦'), null, { checkControls: true });
  assert.equal(rSoftOn.issues.filter((x) => x.kind === 'control').length, 1);

  // 直接调 controlMisses(p) 保持向后兼容全量返回
  assert.equal(controlMisses(P('あ[r]い', '啊咦')).length, 1);
});

test('R2-02: 平假名残留识别与颜文字/白名单负例过滤', () => {
  assert.deepEqual(kanaResidueMisses(P('おはよう', '早上好(*´ω｀*)～')), []);
  assert.deepEqual(kanaResidueMisses(P('おはよう', '早安ありがとう')), [{ value: 'ありがとう' }]);
  assert.deepEqual(kanaResidueMisses(P('おはよう', '早安なの'), ['なの']), []);

  const ext = collectExtendedQA([
    P('次へ[np]', '继续', {}),
    P('長い文', '一二三四五六七八九十十一', {}),
    P('おはよう', '早安ありがとう', {}),
  ], { widthLimit: 10 });
  assert.equal(ext.control.length, 1);
  assert.equal(ext.overflow.length, 1);
  assert.equal(ext.kana.length, 1);

  const diag = collectDiagnostics([P('次へ[np]', '继续')], null, { widthLimit: 30, byteLimit: 120 });
  assert.ok(diag.items.some((it) => it.kind === 'control'));
});

test('R2: width.suggestBreak 标点右移后不得超过上限', () => {
  const b = suggestBreak('一二三四五六七八九十，字', 10);
  assert.ok(b, '超宽时应给出断点');
  assert.ok(visualWidth(b.before) <= 10, `断点前段宽度 ${visualWidth(b.before)} 不得超上限 10`);
});
