import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { compileModule, parse } from 'svelte/compiler';
import { createCommandRegistry, eventToShortcut } from '../src/state/commands.js';
import { defaultKeymap, resolveKeymap, importKeymap, exportKeymap } from '../src/core/keymap.js';
import { editorKeyAction } from '../src/core/editor-navigation.js';
import { clearSettingsCache, loadSettings } from '../src/core/settings.js';

const source = readFileSync(new URL('../src/state/app-commands.js', import.meta.url), 'utf8');
const registration = parse(`<script>${source}</script>`, { modern: true }).instance.content.body
  .find((node) => node.expression?.callee?.property?.name === 'registerMany');
const definitions = registration.expression.arguments[0].elements.map(({ properties }) =>
  Object.fromEntries(properties.flatMap(({ key, value }) => {
    if (value.type === 'Literal') return [[key.name, value.value]];
    if (key.name === 'shortcuts') return [[key.name, value.elements.map((item) => item.value)]];
    return [];
  })));

test('default app bindings by scope', () => {
  const keymap = resolveKeymap(definitions, defaultKeymap());
  assert.deepEqual(keymap.errors, []);
  assert.deepEqual(Object.fromEntries(Object.entries(keymap.tables)
    .map(([scope, table]) => [scope, Object.fromEntries(table)])), {
    global: {
      'ctrl+1': 'mode.translate', 'ctrl+2': 'mode.review', 'ctrl+3': 'mode.deliver',
      'ctrl+o': 'file.open', 'ctrl+s': 'file.save', 'ctrl+shift+s': 'file.saveAll',
      'ctrl+z': 'edit.undo', 'ctrl+y': 'edit.redo', f2: 'nav.nextUntranslated',
      'shift+f2': 'nav.prevUntranslated', 'ctrl+f': 'nav.find', 'ctrl+h': 'nav.replace',
      'ctrl+shift+f': 'nav.crossSearch', 'ctrl+enter': 'mt.currentRow',
      'alt+enter': 'proof.approveNext', 'ctrl+shift+b': 'edit.togglePin', 'alt+w': 'proof.toggleIssue',
      'ctrl+d': 'dict.open', 'ctrl+b': 'view.projectDrawer', 'ctrl+\\': 'view.inspector',
      'ctrl+j': 'view.workbench', 'ctrl+shift+z': 'view.zen', 'ctrl+k': 'app.commandPalette',
      'ctrl+shift+p': 'app.commandPalette', 'ctrl+,': 'app.settings', 'alt+k': 'kb.capture',
      'alt+1': 'tm.applyFirst', 'alt+2': 'tm.applySecond', 'alt+3': 'tm.applyThird',
    },
    row: {
      'alt+1': 'row.insertTerm1', 'alt+2': 'row.insertTerm2', 'alt+3': 'row.insertTerm3',
      'alt+]': 'row.insertNextControl', 'alt+b': 'row.insertBreak', 'alt+t': 'row.replaceTerms',
      'alt+a': 'row.annotate', 'alt+k': 'row.kbCapture', 'alt+arrowup': 'row.navUp',
      'alt+arrowdown': 'row.navDown',
    },
    name: {
      'alt+t': 'name.replaceTerms', 'alt+k': 'name.kbCapture', 'alt+arrowup': 'name.navUp',
      'alt+arrowdown': 'name.navDown',
    },
    annotation: { 'ctrl+enter': 'annotation.submit' },
  });
});

test('registry matches and lists effective shortcuts as the active keymap changes', () => {
  let config = defaultKeymap();
  const registry = createCommandRegistry({ getKeymap: () => config });
  registry.registerMany(definitions);
  config = { ...config, overrides: {
    'proof.approveNext': ['F4'], 'row.insertNextControl': ['Ctrl+]'], 'file.save': [], 'mode.review': ['Ctrl+8'],
  } };
  assert.equal(registry.matchEvent({ key: 'Enter', altKey: true }), null);
  assert.equal(registry.matchEvent({ key: 'F4' })?.id, 'proof.approveNext');
  assert.equal(registry.matchEvent({ key: ']', ctrlKey: true }, { scope: 'row' })?.id, 'row.insertNextControl');
  assert.equal(registry.matchEvent({ key: ']', ctrlKey: true }), null);
  assert.equal(registry.matchEvent({ key: 's', ctrlKey: true }), null);
  assert.deepEqual(registry.list().find(({ id }) => id === 'proof.approveNext').shortcuts, ['F4']);
  assert.equal(registry.shortcutLabel('row.insertNextControl'), 'Ctrl+]');
  assert.equal(registry.matchEvent({ key: '2', ctrlKey: true }), null);
  assert.equal(registry.matchEvent({ key: '8', ctrlKey: true })?.id, 'mode.review');
});

test('mode defaults preserve existing customized bindings and Escape exits zen', () => {
  const config = defaultKeymap();
  const existing = resolveKeymap(definitions, { ...config, overrides: { 'file.save': ['Ctrl+1'] } });
  assert.deepEqual(existing.errors, []);
  assert.equal(existing.tables.global.get('ctrl+1'), 'file.save');
  assert.equal(existing.shortcutLabel('mode.translate'), '');
  assert.equal(existing.tables.global.get('ctrl+2'), 'mode.review');
  const escape = resolveKeymap(definitions, { ...config, overrides: { 'mode.deliver': ['Escape'] } });
  assert.equal(escape.errors[0]?.type, 'reserved');
});

test('same-scope conflicts block validation while local shadowing warns', () => {
  const config = defaultKeymap();
  const shadow = resolveKeymap(definitions, { ...config, overrides: { 'row.insertBreak': ['Ctrl+S'] } });
  assert.deepEqual(shadow.errors, []);
  assert.ok(shadow.warnings.some(({ chord, commandIds }) =>
    chord === 'ctrl+s' && commandIds.join(',') === 'row.insertBreak,file.save'));
  const conflict = resolveKeymap(definitions, { ...config, overrides: { 'row.insertBreak': ['Alt+T'] } });
  assert.deepEqual(conflict.errors.map(({ type }) => type), ['conflict']);
  assert.throws(() => importKeymap(JSON.stringify(conflict.config), definitions));
});

test('reserved editing chords are rejected and function keys are allowed', () => {
  for (const chord of ['Ctrl+C', 'Cmd+V', 'Ctrl+X', 'Ctrl+A', 'a', 'Shift+1', '/', 'Space', 'Enter', 'Tab']) {
    const result = resolveKeymap(definitions, { ...defaultKeymap(), overrides: { 'row.annotate': [chord] } });
    assert.equal(result.errors[0]?.type, 'reserved', chord);
  }
  for (const id of ['name.kbCapture', 'annotation.submit']) {
    assert.equal(resolveKeymap(definitions, { ...defaultKeymap(), overrides: { [id]: ['文'] } }).errors[0]?.type, 'reserved');
  }
  assert.equal(resolveKeymap(definitions, { ...defaultKeymap(), overrides: { 'row.annotate': ['F12'] } }).errors.length, 0);
});

test('navigation scheme preserves Tab and IME editing', () => {
  assert.equal(editorKeyAction({ key: 'Enter' }), 'next');
  assert.equal(editorKeyAction({ key: 'Enter', shiftKey: true }), null);
  assert.equal(editorKeyAction({ key: 'Enter' }, false, 'ctrl-enter'), null);
  assert.equal(editorKeyAction({ key: 'Enter', ctrlKey: true }, false, 'ctrl-enter'), 'next');
  assert.equal(editorKeyAction({ key: 'Enter', ctrlKey: true, isComposing: true }, false, 'ctrl-enter'), null);
  assert.equal(editorKeyAction({ key: 'Tab', shiftKey: true }, false, 'ctrl-enter'), 'previous');
  assert.equal(editorKeyAction({ key: 'Tab' }, true, 'ctrl-enter'), 'suggest');
});

test('Option uses physical keys and ignores IME, dead keys without a mapping, and AltGraph', () => {
  assert.equal(eventToShortcut({ key: '‘', code: 'BracketRight', altKey: true }), 'alt+]');
  assert.equal(eventToShortcut({ key: 'Dead', code: 'KeyB', altKey: true }), 'alt+b');
  assert.equal(eventToShortcut({ key: 'Dead', altKey: true }), '');
  assert.equal(eventToShortcut({ key: 'z', code: 'KeyY', altKey: true }), 'alt+z');
  assert.equal(eventToShortcut({ key: ']', code: 'BracketRight', altKey: true, isComposing: true }), '');
  assert.equal(eventToShortcut({ key: 'k', altKey: true, ctrlKey: true, getModifierState: () => true }), '');
});

test('settings preview, revert, commit, and disk hydration update live dispatch', async (t) => {
  const storage = new Map();
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const channel = Object.getOwnPropertyDescriptor(globalThis, 'BroadcastChannel');
  Object.defineProperty(globalThis, 'BroadcastChannel', { configurable: true, value: undefined });
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
  });
  const hook = registerHooks({
    load(url, context, nextLoad) {
      if (!url.endsWith('.svelte.js')) return nextLoad(url, context);
      return { format: 'module', shortCircuit: true, source: compileModule(readFileSync(new URL(url), 'utf8'), {
        filename: new URL(url).pathname,
      }).js.code };
    },
  });
  clearSettingsCache();
  t.after(() => {
    hook.deregister();
    clearSettingsCache();
    if (saved) Object.defineProperty(globalThis, 'localStorage', saved);
    else delete globalThis.localStorage;
    if (channel) Object.defineProperty(globalThis, 'BroadcastChannel', channel);
    else delete globalThis.BroadcastChannel;
  });
  const { settingsStore } = await import('../src/state/settings.svelte.js');
  const { appCommands } = await import('../src/state/app-commands.js');
  const { documentsStore } = await import('../src/state/documents.svelte.js');
  const { openWorkbenchTarget } = await import('../src/state/workbench.svelte.js');
  const { workspace, restoreWorkspaceModes, syncWorkspaceDocumentProof, workspaceModesSnapshot } =
    await import('../src/state/workspace.svelte.js');
  const { proofState } = await import('../src/state/proof.svelte.js');
  const config = { ...defaultKeymap(), overrides: { 'file.open': ['F4'] }, navScheme: 'ctrl-enter' };
  const match = (e) => appCommands.matchEvent(e)?.id;

  await settingsStore.hydrateFromDisk();
  assert.deepEqual((await loadSettings()).keymap, defaultKeymap());
  assert.equal(settingsStore.current.autoBrackets, true);
  settingsStore.beginPreview();
  settingsStore.updateDraft({ keymap: config, autoBrackets: false });
  assert.equal(settingsStore.current.autoBrackets, false);
  assert.equal(match({ key: 'F4' }), 'file.open');
  assert.equal(match({ key: 'o', ctrlKey: true }), undefined);
  assert.deepEqual((await loadSettings()).keymap, defaultKeymap());
  settingsStore.revert();
  assert.equal(match({ key: 'o', ctrlKey: true }), 'file.open');
  assert.equal(settingsStore.current.autoBrackets, true);

  settingsStore.beginPreview();
  settingsStore.updateDraft({ keymap: config, autoBrackets: false });
  await settingsStore.commit();
  clearSettingsCache();
  await settingsStore.hydrateFromDisk();
  assert.equal(match({ key: 'F4' }), 'file.open');
  assert.equal(settingsStore.current.keymap.navScheme, 'ctrl-enter');
  assert.equal(settingsStore.current.autoBrackets, false);
  const slots = [];
  const rowCtx = {
    scope: 'row', rowMatchedTerms: ['一', '二', '三'], insertRowTerm: (slot) => slots.push(slot),
  };
  for (let i = 1; i <= 3; i++) {
    const command = appCommands.matchEvent({ key: String(i), altKey: true }, rowCtx);
    assert.equal(command?.id, `row.insertTerm${i}`);
    appCommands.execute(command.id, rowCtx);
  }
  assert.deepEqual(slots, [0, 1, 2]);
  assert.equal(appCommands.matchEvent({ key: '1', altKey: true }, { ...rowCtx, rowMatchedTerms: [] }), null);

  const first = documentsStore.open({ name: 'first.txt' }).session;
  appCommands.execute(match({ key: '2', ctrlKey: true }));
  assert.equal(workspace.mode, 'review');
  assert.equal(first.proofEnabled, true);
  assert.equal(proofState.filter, 'pending');
  const second = documentsStore.open({ name: 'second.txt' }).session;
  syncWorkspaceDocumentProof(documentsStore.getActiveRaw());
  assert.equal(second.proofEnabled, true);
  workspace.zenMode = true;
  workspace.inspectorWidth = 480;
  appCommands.execute(match({ key: '3', ctrlKey: true }));
  assert.equal(workspace.mainView, 'delivery');
  assert.equal(workspace.zenMode, true);
  assert.equal(second.proofEnabled, true);
  appCommands.execute('nav.crossSearch');
  assert.equal(workspace.workbenchTab, 'search');
  assert.equal(workspace.mode, 'deliver');
  await openWorkbenchTarget({ tabKey: second.id, rowIndex: 0 });
  assert.equal(workspace.mainView, 'editor');
  assert.equal(workspace.mode, 'deliver');
  appCommands.execute('proof.toggle', { hasDoc: true });
  assert.equal(second.proofEnabled, false);
  assert.equal(workspace.mode, 'deliver');
  settingsStore.beginPreview();
  settingsStore.updateDraft({ themeMode: 'light' });
  settingsStore.syncWorkspaceModes(workspaceModesSnapshot());
  await settingsStore.flushWorkspaceModes();
  settingsStore.revert();
  assert.equal(settingsStore.current.themeMode, 'dark');
  clearSettingsCache();
  await settingsStore.hydrateFromDisk();
  restoreWorkspaceModes(settingsStore.savedWorkspaceModes);
  assert.equal(workspace.mode, 'deliver');
  assert.equal(workspace.workbenchOpen, true);
  appCommands.execute('mode.review');
  assert.equal(workspace.inspectorWidth, 480);
  appCommands.execute('mode.translate');
  assert.equal(second.proofEnabled, false);
  documentsStore.close(second.id);
  documentsStore.close(first.id);

  settingsStore.beginPreview();
  settingsStore.updateDraft({ keymap: { ...config, overrides: { ...config.overrides, 'file.save': ['F4'] } } });
  assert.equal(match({ key: 'F4' }), 'file.open');
  assert.equal(appCommands.resolveKeymap(settingsStore.current.keymap).errors[0].type, 'conflict');
  t.mock.method(globalThis, 'setTimeout', () => {});
  assert.equal(await settingsStore.commit(), null);
  settingsStore.revert();
});

test('versioned JSON round trips normalized bindings and safely rejects invalid input', () => {
  const config = { version: 1, navScheme: 'ctrl-enter', overrides: { 'row.annotate': ['Shift+Control+8'], 'file.save': [] } };
  assert.deepEqual(importKeymap(exportKeymap(config, definitions), definitions), {
    ...config, overrides: { 'row.annotate': ['ctrl+shift+8'], 'file.save': [] },
  });
  for (const json of ['null', '[1]', '{', '{"version":2,"navScheme":"enter","overrides":{}}',
    '{"version":1,"navScheme":"enter","overrides":{"__proto__":[]}}',
    '{"version":1,"navScheme":"enter","overrides":{"file.save":["Ctrl+foo+s"]}}',
    '{"version":1,"navScheme":"enter","overrides":{"file.save":"Ctrl+S"}}',
    '{"version":1,"navScheme":"enter","overrides":{"missing":[]}}']) {
    assert.throws(() => importKeymap(json, definitions), Error, json);
  }
});
