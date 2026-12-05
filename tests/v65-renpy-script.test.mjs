import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRenpyScript, serializeRenpyScript } from '../src/core/renpy-script.js';
import { parseScriptText, serializeDocument } from '../src/services/document-codec.js';
import { maskProtectedTokens, tokenizeInline } from '../src/core/universal-parser.js';
import { controlMisses } from '../src/core/qa.js';
import { buildBatchExportPlan } from '../src/core/batch-export.js';
import { evaluateScriptDelivery } from '../src/core/delivery-checklist.js';
import { extractCorpusEntries } from '../src/core/corpus-ref.js';
import { parseScriptProgress } from '../src/core/project-progress.js';
import { createDocumentRegistry } from '../src/state/document-registry.js';
import { scanProjectScripts } from '../src/services/project-indexer.js';
import { platform } from '../src/platform/adapter.js';
import { recoverProtectedTokens } from '../src/core/mt.js';
import { normalizeText } from '../src/core/textnorm.js';
import { visualWidth } from '../src/core/width.js';

const raw = [
  '# game/script.rpy:12',
  'translate chinese intro:',
  '',
  '    # e happy "Hello [player]{w}"',
  '    voice "hello.ogg"',
  '    e happy "Hello [player]{w}" # keep',
  '    nvl clear',
  '    # extend " again"',
  '    extend " 再次"',
  '    # "Narration"',
  '    "Narration"',
  '    pass',
  '',
  'translate chinese strings:',
  '    # game/screens.rpy:50',
  '    old "Start %s"',
  '    new ""',
  '',
].join('\r\n');

test('Ren’Py pairs SDK dialogue and strings and round-trips unchanged bytes', () => {
  const parsed = parseScriptText(raw, [], { fileName: 'script.rpy' });
  assert.equal(parsed.codecMeta.kind, 'renpy');
  assert.equal(parsed.jsonMeta, null);
  assert.equal(parsed.tokenProfile, 'renpy');
  assert.equal(parsed.writebackDisabled, false);
  assert.deepEqual(parsed.paras.map(p => [p.name, p.content, p.translation, p.done]), [
    ['e', 'Hello [player]{w}', 'Hello [player]{w}', false],
    ['extend', ' again', ' 再次', true],
    ['', 'Narration', 'Narration', false],
    ['', 'Start %s', '', false],
  ]);
  assert.match(parsed.paras[3].id, /^strings:/);
  assert.equal(serializeDocument({ ...parsed, rawText: raw }), raw);
});

test('Ren’Py edits only target literal spans and verifies the reparsed rows', () => {
  const parsed = parseRenpyScript(raw);
  parsed.paras[0].translation = '说 "好" \\ 路径\n[player]{w}';
  parsed.paras[3].translation = '开始 %s';
  const out = serializeRenpyScript(raw, parsed.paras, parsed.codecMeta);
  assert.equal(out, raw
    .replace('e happy "Hello [player]{w}" # keep', String.raw`e happy "说 \"好\" \\ 路径\n[player]{w}" # keep`)
    .replace('new ""', 'new "开始 %s"'));
  const reparsed = parseRenpyScript(out);
  assert.deepEqual(reparsed.paras.map(p => p.id), parsed.paras.map(p => p.id));
  assert.equal(reparsed.paras[0].translation, parsed.paras[0].translation);
  assert.equal(reparsed.paras[2].translation, 'Narration');
  assert.throws(() => serializeRenpyScript(raw, parsed.paras.toReversed(), parsed.codecMeta));
});

test('unsafe blocks lock writeback and remain byte-identical in a translated copy', () => {
  for (const bad of [
    '    # e "extra"\n    pass',
    '    # e "extra"\n    e """multiple\nlines"""',
    '    # e "extra"\n    $ statements()',
    '    # e "extra"\n    f "wrong speaker"',
  ]) {
    const source = raw + '\ntranslate chinese broken:\n' + bad + '\n';
    const doc = { ...parseScriptText(source, [], { fileName: 'x.rpy' }), rawText: source, name: 'x.rpy' };
    assert.equal(doc.writebackDisabled, true);
    assert.equal(doc.codecMeta.issues[0].id, 'broken');
    assert.ok(doc.paras.find(p => p.id === 'broken')?.readOnly);
    assert.throws(() => serializeDocument(doc));
    const registry = createDocumentRegistry();
    const { session } = registry.openSession(doc);
    const broken = doc.paras.findIndex(p => p.id === 'broken');
    assert.equal(registry.editRow(session.id, broken, { translation: 'unsafe' }), false);
    const delivery = evaluateScriptDelivery(doc);
    assert.equal(delivery.canExportOriginal, true);
    assert.equal(delivery.ready, false);
    assert.equal(delivery.codecIssues[0].id, 'broken');
    doc.paras[0].translation = '你好 [player]{w}';
    const item = buildBatchExportPlan([doc], { format: 'original' }).items[0];
    assert.equal(item.outName, 'x.rpy');
    assert.equal(item.skipped, false);
    assert.ok(item.text.endsWith(bad + '\n'));
    assert.match(item.text, /e happy "你好 \[player\]\{w\}" # keep/);
  }
});

test('Ren’Py token profile protects engine controls while default tokenization stays isolated', () => {
  const text = String.raw`{{w} [[player] [player!t] {i}hi{/i}{w}{w=0.2}{p}{nw}{fast}\n%s %(name)s`;
  const controls = (input, profile) => tokenizeInline(input, profile).filter(t => t.protected).map(t => [t.value, t.role]);
  assert.deepEqual(controls(text, 'renpy'), [
    ['[player!t]', 'command'], ['{i}', 'font'], ['{/i}', 'font'], ['{w}', 'wait'],
    ['{w=0.2}', 'wait'], ['{p}', 'wait'], ['{nw}', 'wait'], ['{fast}', 'wait'],
    ['\\n', 'line-break'], ['%s', 'command'], ['%(name)s', 'command'],
  ]);
  assert.deepEqual(controls(text, 'default'), [['\\n', 'line-break']]);
  assert.deepEqual(controls('[l][p][n][np][player]', 'default'), [['[n]', 'line-break'], ['[np]', 'wait']]);
  assert.equal(tokenizeInline(text, 'renpy').map(t => t.value).join(''), text);
  const row = { content: '[Player] {b}{i}Hello{/i}{/b}', translation: '[player] {b}{i}你好{/b}{/i}', tokenProfile: 'renpy' };
  assert.ok(controlMisses(row, { onlyHard: true }).some(m => m.ch === '[Player]'));
  assert.ok(controlMisses(row, { onlyHard: true }).some(m => m.unbalanced));
});

test('SDK dialogue escapes and Python old/new escapes round-trip independently', () => {
  const source = [
    'translate chinese scene:',
    String.raw`    # e "No   collapse\ \ \[name] \u3042"`,
    String.raw`    e "No   collapse\ \ \[name] \u3042"`,
    'translate chinese strings:',
    String.raw`    old "A  \x42 \u3042"`,
    '    new ""',
    '',
  ].join('\n');
  const { paras, codecMeta } = parseRenpyScript(source);
  assert.equal(paras[0].content, 'No collapse  [[name] あ');
  assert.equal(paras[1].content, 'A  B あ');
  assert.equal(serializeRenpyScript(source, paras, codecMeta), source);
  paras[0].translation = '双  空格\t\r\n[[name]';
  paras[1].translation = '双  空格\t\r\n';
  assert.deepEqual(parseRenpyScript(serializeRenpyScript(source, paras, codecMeta)).paras.map(p => p.translation),
    paras.map(p => p.translation));
});

test('quoted fake headers stay outside the codec and malformed inline blocks lock writes', () => {
  const fake = 'define example = """\n' + raw + '\n"""\n';
  assert.equal(parseRenpyScript(fake), null);
  const doc = parseScriptText(fake, [], { fileName: 'fake.rpy' });
  assert.equal(doc.writebackDisabled, true);
  assert.deepEqual(doc.paras, []);
  assert.equal(parseRenpyScript(raw + '\ntranslate chinese bad: pass\n').codecMeta.issues[0].id, 'bad');
});

test('Ren’Py edits retain placeholders and reject missing interpolation or format arguments', () => {
  const doc = parseRenpyScript(raw);
  doc.paras[0].translation = '你好{w}';
  assert.throws(() => serializeRenpyScript(raw, doc.paras, doc.codecMeta), /\[player\]/);
  doc.paras[0].translation = '';
  doc.paras[3].translation = '开始';
  assert.throws(() => serializeRenpyScript(raw, doc.paras, doc.codecMeta), /%s/);
  doc.paras[3].translation = '';
  assert.equal(serializeRenpyScript(raw, doc.paras, doc.codecMeta), raw);
});

test('Ren’Py profile reaches MT restoration, punctuation normalization, and width', () => {
  const source = 'A [player]…{w}\nB';
  const mask = maskProtectedTokens(source, 'renpy');
  assert.deepEqual(mask.tokens.map(token => token.value), ['[player]', '{w}', '\n']);
  assert.equal(recoverProtectedTokens(mask.text, mask, source, 'renpy').text, source);
  assert.throws(() => recoverProtectedTokens(mask.text + ' [other]', mask, source, 'renpy'),
    { code: 'MT_CONTROL_TOKEN_ERROR' });
  assert.equal(normalizeText('话...{color=#f00}[player]{/color}', undefined, [], 'renpy'),
    '话……{color=#f00}[player]{/color}');
  assert.equal(visualWidth('甲{b}[player]{/b}\n乙乙', 'renpy'), 2);
});

test('project scanning, progress and corpus recognize translation .rpy files only', async (t) => {
  const files = {
    'game/script.rpy': 'label start:\n    e "Hello"\n',
    'game/tl/chinese/script.rpy': raw,
  };
  t.mock.method(platform, 'readFile', async ({ path }) => ({ content: files[path], encoding: 'utf-8' }));
  const entries = Object.keys(files).map(path => ({ kind: 'file', path, relPath: path }));
  const [record, ...rest] = await scanProjectScripts({ entries, includeProgressOverlay: false, includeProof: false });
  assert.deepEqual(rest, []);
  assert.equal(record.relPath, 'game/tl/chinese/script.rpy');
  assert.equal(record.codecMeta.kind, 'renpy');
  assert.equal(record.tokenProfile, 'renpy');
  assert.deepEqual(record.stats, { total: 4, done: 1, untranslated: 3, percent: 25 });
  assert.deepEqual(parseScriptProgress(raw, record.relPath), record.stats);
  assert.equal(parseScriptProgress(files['game/script.rpy'], 'game/script.rpy'), null);
  assert.deepEqual(extractCorpusEntries(raw, record.relPath).map(row => row.dst), ['再次']);
});

test('JSON exposes codec metadata and retains the legacy parse and serialize alias', () => {
  const rawText = '[{"src":"Hello","dst":"你好"}]';
  const parsed = parseScriptText(rawText, [], { fileName: 'script.json' });
  assert.equal(parsed.codecMeta.kind, 'json');
  assert.equal(parsed.jsonMeta, parsed.codecMeta);
  const { session } = createDocumentRegistry().openSession({ ...parsed, rawText, name: 'script.json' });
  assert.equal(session.jsonMeta, session.codecMeta);
  assert.equal(serializeDocument({ ...parsed, rawText }), rawText);
  assert.equal(serializeDocument({ paras: parsed.paras, jsonMeta: parsed.jsonMeta, rawText }), rawText);
});
