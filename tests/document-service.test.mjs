import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseScriptText, serializeDocument } from '../src/services/document-codec.js';

test('parseScriptText 与 serializeDocument 正确解析并无损回写标准 ☆/★ 脚本', () => {
  const raw = [
    '☆0001☆桐吾☆「おはよう」',
    '★0001★桐吾★「早安」',
    '',
    '☆0002☆静かな朝だった。',
    '',
  ].join('\n');

  const parsed = parseScriptText(raw);
  assert.equal(parsed.paras.length, 2);
  assert.equal(parsed.paras[0].name, '桐吾');
  assert.equal(parsed.paras[0].brackets, true);
  assert.equal(parsed.paras[0].done, true);
  assert.equal(parsed.paras[1].done, false);

  parsed.paras[1].translation = '那是一个宁静的早晨。';
  const exported = serializeDocument({
    rawText: raw,
    paras: parsed.paras,
    nl: parsed.nl,
    trailingBlank: parsed.trailingBlank,
    offlineRule: parsed.offlineRule,
  });

  assert.match(exported, /★0001★桐吾★「早安」/);
  assert.match(exported, /★0002★那是一个宁静的早晨。/);
});
