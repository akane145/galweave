import assert from 'node:assert/strict';
import test from 'node:test';
import { createCommandRegistry } from '../src/state/commands.js';
import {
  WORKSPACE_MODES,
  deliveryReturnMode,
  migrateWorkspaceModes,
  partitionWorkspaceTabs,
  restoreWorkspaceLayout,
  saveWorkspaceLayout,
  syncDocumentProof,
  workspaceModeTransition,
  workspaceTabModes,
} from '../src/core/workspace-modes.js';

test('mode presets define layout, proof defaults and primary tab order', () => {
  assert.deepEqual(Object.keys(WORKSPACE_MODES), ['translate', 'review', 'deliver']);
  assert.deepEqual(WORKSPACE_MODES.translate.inspector, ['context', 'dict', 'glossary']);
  assert.deepEqual(WORKSPACE_MODES.translate.workbench, ['search', 'corpus', 'mt']);
  assert.deepEqual(WORKSPACE_MODES.review.inspector, ['proof', 'context']);
  assert.deepEqual(WORKSPACE_MODES.review.workbench, ['replace', 'dup', 'search']);
  assert.deepEqual(WORKSPACE_MODES.deliver.inspector, ['proof', 'context']);
  assert.deepEqual(WORKSPACE_MODES.deliver.workbench, ['replace', 'raw']);
  assert.deepEqual(
    Object.values(WORKSPACE_MODES).map(({ mainView, proofEnabled, proofFilter, proofQueue }) => (
      [mainView, proofEnabled, proofFilter, proofQueue]
    )),
    [['editor', false, undefined, undefined], ['editor', true, 'pending', 'pending'],
      ['delivery', undefined, undefined, undefined]],
  );
  const translate = restoreWorkspaceLayout({}, 'translate', { projectDrawerOpen: true });
  const review = restoreWorkspaceLayout({}, 'review');
  const deliver = restoreWorkspaceLayout({}, 'deliver');
  assert.deepEqual([translate.projectDrawerOpen, translate.inspectorOpen, translate.inspectorTab, translate.workbenchOpen],
    [true, true, 'context', false]);
  assert.deepEqual([review.inspectorOpen, review.inspectorTab, review.workbenchOpen], [true, 'proof', false]);
  assert.deepEqual([deliver.projectDrawerOpen, deliver.inspectorOpen], [true, false]);
});

const customLayout = {
  projectDrawerOpen: true, inspectorOpen: false, inspectorTab: 'dict', inspectorWidth: 480,
  workbenchOpen: true, workbenchTab: 'dup', workbenchHeight: 300, editorLayout: 'split',
};

test('migration captures the existing layout once and preserves saved mode settings', () => {
  const migrated = migrateWorkspaceModes(undefined, { ...customLayout, zenMode: true });
  assert.deepEqual(migrated, { version: 1, last: 'translate', layouts: { translate: customLayout } });
  const saved = { ...migrated, last: 'review' };
  assert.deepEqual(migrateWorkspaceModes(saved, {}), saved);
});

test('mode transitions round-trip all layout fields and leave zen independent', () => {
  const initial = { ...customLayout, mode: 'translate', mainView: 'editor', zenMode: true };
  const review = workspaceModeTransition(initial, {}, 'review');
  assert.equal(review.mainView, 'editor');
  assert.equal(review.layout.inspectorTab, 'proof');
  const reviewState = { ...initial, ...review.layout, mode: 'review', inspectorWidth: 460, workbenchOpen: true };
  const deliver = workspaceModeTransition(reviewState, review.layouts, 'deliver');
  assert.equal(deliver.mainView, 'delivery');
  const deliverState = { ...reviewState, ...deliver.layout, mode: 'deliver', zenMode: false };
  const translate = workspaceModeTransition(deliverState, deliver.layouts, 'translate');
  assert.deepEqual(translate.layout, customLayout);
  assert.equal(translate.layout.zenMode, undefined);
  assert.deepEqual(restoreWorkspaceLayout(translate.layouts, 'review'), saveWorkspaceLayout({}, 'review', reviewState).review);
});

test('overflow reveals the active hidden tab and filters MT even when previously selected', () => {
  const tabs = ['search', 'corpus', 'dup', 'replace', 'mt', 'normalize', 'raw'].map((id) => (
    { id, modes: workspaceTabModes('workbench', id) }
  ));
  const ids = ({ primary, overflow }) => [primary.map(({ id }) => id), overflow.map(({ id }) => id)];
  assert.deepEqual(ids(partitionWorkspaceTabs(tabs, 'workbench', 'review', 'dup')),
    [['replace', 'dup', 'search'], ['corpus', 'mt', 'normalize', 'raw']]);
  assert.deepEqual(ids(partitionWorkspaceTabs(tabs, 'workbench', 'deliver', 'search')),
    [['replace', 'raw', 'search'], ['corpus', 'dup', 'mt', 'normalize']]);
  assert.deepEqual(ids(partitionWorkspaceTabs(tabs, 'workbench', 'translate', 'mt', { noMt: true })),
    [['search', 'corpus'], ['dup', 'replace', 'normalize', 'raw']]);
  assert.equal(restoreWorkspaceLayout({ translate: { workbenchTab: 'mt' } }, 'translate', {}, { noMt: true }).workbenchTab, 'search');
});

test('proof follows mode on switching and activation, including close-last and open-new', () => {
  const first = { proofEnabled: false, annotations: ['keep'] };
  const second = { proofEnabled: false };
  const update = (enabled, doc) => { doc.proofEnabled = enabled; };
  syncDocumentProof('review', first, update);
  syncDocumentProof('review', second, update);
  assert.equal(first.proofEnabled, true);
  assert.equal(second.proofEnabled, true);
  syncDocumentProof('review', null, () => assert.fail('No active document'));
  const next = { proofEnabled: false };
  syncDocumentProof('review', next, update);
  assert.equal(next.proofEnabled, true);
  syncDocumentProof('deliver', next, () => assert.fail('Delivery leaves proof alone'));
  syncDocumentProof('translate', first, update);
  assert.deepEqual(first, { proofEnabled: false, annotations: ['keep'] });
  assert.equal(next.proofEnabled, true);
});

test('the palette boosts mode matches without removing other commands or including unrelated results', () => {
  const registry = createCommandRegistry();
  registry.registerMany([
    { id: 'translate', title: 'Search', modes: ['translate'] },
    { id: 'review', title: 'Search', modes: ['review'] },
    { id: 'deliver', title: 'Export', modes: ['deliver'] },
  ]);
  const ctx = { mode: 'review' };
  assert.deepEqual(registry.search('', ctx).map(({ id }) => id), ['review', 'translate', 'deliver']);
  assert.deepEqual(registry.search('search', ctx).map(({ id }) => id), ['review', 'translate']);
  assert.deepEqual(registry.search('export', ctx).map(({ id }) => id), ['deliver']);
});

test('closing delivery checklist returns to prior editing mode with its layout intact', () => {
  let layouts = {};
  const reviewState = { mode: 'review', projectDrawerOpen: false, inspectorOpen: true, inspectorTab: 'proof', inspectorWidth: 460, workbenchOpen: false, workbenchTab: 'dup', workbenchHeight: 240, editorLayout: 'manuscript' };
  const toDeliver = workspaceModeTransition(reviewState, layouts, 'deliver');
  layouts = toDeliver.layouts;
  assert.equal(toDeliver.mainView, 'delivery');
  assert.equal(toDeliver.layout.inspectorOpen, false);

  const returnMode = deliveryReturnMode('review');
  const backToReview = workspaceModeTransition({ ...toDeliver.layout, mode: 'deliver' }, layouts, returnMode);
  assert.equal(backToReview.mainView, 'editor');
  assert.equal(backToReview.layout.inspectorOpen, true);
  assert.equal(backToReview.layout.inspectorWidth, 460);
  assert.equal(deliveryReturnMode('deliver'), 'translate');
});
