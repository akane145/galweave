import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractSpeakerHabits } from '../src/core/glossary-extract.js';
import { PERSONA_FIELDS, personaText } from '../src/core/glossary.js';
import { buildContextBlock, buildSpeechPrompt } from '../src/core/mt.js';
import { diffRecordPackAgainstParas } from '../src/core/record-pack.js';

/* ---------------- M3.2 离线声纹习惯提取与防误报 ---------------- */

test('M3.2: extractSpeakerHabits 统计第一人称与敬体率，防 私立/私服 复合词误报', () => {
  const paras = [
    { isName: false, name: '桐吾', content: '私立学園に通っています。私服もいいですね。' },
    { isName: false, name: '桐吾', content: '俺はそう思わないぞ。' },
    { isName: false, name: '桐吾', content: 'まあ、俺に任せろよ。' },
    { isName: false, name: '真白', content: '私は大丈夫ですよ。ありがとうございます。' },
    { isName: false, name: '真白', content: 'よろしくお願いします。' },
  ];
  const habits = extractSpeakerHabits(paras);
  assert.equal(habits['桐吾'].topPronoun, '俺');
  assert.equal(habits['桐吾'].pronounCount, 2);
  assert.equal(habits['桐吾'].register, '偏常体');
  assert.equal(habits['真白'].topPronoun, '私');
  assert.equal(habits['真白'].pronounCount, 1);
  assert.equal(habits['真白'].register, '偏敬体'); // 2/2 = 100%
});

test('M3.2: PERSONA_FIELDS 含 addresses，buildContextBlock 支持说话人前缀并兼容旧输入', () => {
  assert.ok(PERSONA_FIELDS.some((f) => f.key === 'addresses'));
  const pText = personaText({ gender: '女', addresses: '称主角为“前辈”' });
  assert.match(pText, /称呼备注：称主角为“前辈”/);

  const prompt = buildSpeechPrompt({
    personaText: pText,
    addressText: '称主角为“前辈”',
    contextBlock: buildContextBlock([
      { speaker: '桐吾', orig: '「待てよ」', translation: '「等一下」', status: 'approved' },
      { speaker: '真白', orig: '「先輩、どうしましたか？」', current: true },
    ]),
  });
  assert.match(prompt, /\[桐吾\] 「待てよ」/);
  assert.match(prompt, /\[真白\] 「先輩、どうしましたか？」/);
  assert.match(prompt, /称主角为“前辈”/);

  // 不传 speaker 时保持无方括号前缀兼容旧测试
  const legacyBlock = buildContextBlock([
    { orig: '「待てよ」', translation: '「等一下」' },
    { orig: '「なに？」', current: true },
  ]);
  assert.equal(legacyBlock.includes('[]'), false);
});

/* ---------------- L1 记录包差异预览与严格原句对齐 ---------------- */

test('L1: diffRecordPackAgainstParas 精确检出差异并阻止错行合并', () => {
  const target = [
    { orig: '☆1☆☆おはよう', content: 'おはよう', translation: '早', nameTr: '桐吾', hasNameSlot: true, pr: { status: 'pending', annotations: [] } },
    { orig: '☆2☆☆おやすみ', content: 'おやすみ', translation: '晚安', nameTr: '真白', hasNameSlot: false, pr: { status: 'approved', annotations: [] } },
  ];
  const pack = {
    document: {
      rows: [
        { orig: '☆1☆☆おはよう', translation: '早上好！', nameTr: '阿桐', src: 'human', pr: { status: 'pending', annotations: [{ id: 'a1', type: 'note', text: '平板批注', resolved: false }] } },
        { orig: '☆2☆☆おやすみ', translation: '晚安', nameTr: '改名应被只读忽略', src: 'human', pr: { status: 'approved', annotations: [] } },
      ],
    },
  };

  const diff = diffRecordPackAgainstParas(pack, target);
  assert.equal(diff.ok, true);
  assert.equal(diff.textDiffs.length, 1);
  assert.equal(diff.textDiffs[0].i, 0);
  assert.equal(diff.textDiffs[0].afterTrans, '早上好！');
  assert.equal(diff.textDiffs[0].afterName, '阿桐');
  assert.equal(diff.annoDiffs.length, 1);
  assert.equal(diff.annoDiffs[0].newAnnos[0].text, '平板批注');

  // 原文不匹配时必须拦截
  const bad = diffRecordPackAgainstParas(pack, [target[1], target[0]]);
  assert.equal(bad.ok, false);
});
