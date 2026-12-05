<script>
  import { untrack } from 'svelte';
  import { loadFamily } from '../../core/fontloader.js';
  import { appCommands } from '../../state/app-commands.js';
  import { saveAnkiConfig } from '../../state/dict.svelte.js';
  import { IS_NO_MT } from '../../state/mt.svelte.js';
  import { settingsStore } from '../../state/settings.svelte.js';
  import { workspace } from '../../state/workspace.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Dialog from '../primitives/Dialog.svelte';
  import Icon from '../primitives/Icon.svelte';
  import AppearanceSection from './AppearanceSection.svelte';
  import IntegrationsSection from './IntegrationsSection.svelte';
  import MtConfigSection from './MtConfigSection.svelte';
  import QaRulesSection from './QaRulesSection.svelte';
  import ShortcutsSection from './ShortcutsSection.svelte';
  import TypographySection from './TypographySection.svelte';

  let { formatSection = undefined } = $props();
  let ready = $state(false);
  let sectionBusy = $state(false);
  let saving = $state(false);
  let content = $state(null);
  let initialAnki;

  const categories = [
    { id: 'appearance', label: '外观与背景', icon: 'image' },
    { id: 'typography', label: '字体与配色', icon: 'type' },
    { id: 'qa', label: '质检与标点', icon: 'shield' },
    ...(!IS_NO_MT ? [{ id: 'mt', label: '机器翻译', icon: 'sparkles' }] : []),
    { id: 'format', label: '格式向导', icon: 'wand' },
    { id: 'shortcuts', label: '快捷键', icon: 'command' },
    { id: 'integrations', label: '外部联动', icon: 'link' },
  ];
  const active = $derived(categories.find(({ id }) => id === workspace.settingsSection) || categories[0]);
  const keymapInvalid = $derived(appCommands.resolveKeymap(settingsStore.current.keymap).errors.length > 0);

  $effect(() => {
    if (!workspace.settingsOpen) return;
    let closed = false;
    async function startPreview() {
      if (!settingsStore.hydrated) await settingsStore.hydrateFromDisk();
      if (closed) return;
      untrack(() => {
        settingsStore.beginPreview();
        initialAnki = { ...settingsStore.current.anki };
      });
      ready = true;
    }
    void startPreview();
    return () => {
      closed = true;
      ready = false;
    };
  });

  $effect(() => {
    if (workspace.settingsSection !== active.id) workspace.settingsSection = active.id;
    if (content) content.scrollTop = 0;
  });

  function setSectionBusy(busy) {
    sectionBusy = busy;
  }

  function handleCancel() {
    if (saving || sectionBusy) return;
    settingsStore.revert();
    workspace.settingsOpen = false;
    // 删除预览中的字体族可能已卸载当前使用的自定义字体。
    const { font, fontLibrary } = settingsStore.current;
    for (const family of [font.orig.family, font.trans.family].filter(Boolean)) {
      void loadFamily(family, fontLibrary.files);
    }
  }

  async function handleSave() {
    if (!ready || saving || sectionBusy || keymapInvalid) return;
    saving = true;
    try {
      const committed = await settingsStore.commit();
      if (!committed) return;
      // 词典的制卡入口仍从自己的 Anki 配置读取。
      if (Object.keys(initialAnki).some((key) => initialAnki[key] !== committed.anki[key])) {
        saveAnkiConfig(committed.anki);
      }
      workspace.settingsOpen = false;
    } finally {
      saving = false;
    }
  }
</script>

<Dialog open={workspace.settingsOpen} title="设置中心" width={820} onclose={handleCancel}>
  {#if ready}
    <div class="layout" inert={saving}>
      <nav aria-label="设置分类">
        {#each categories as { id, label, icon } (id)}
          <button type="button" aria-current={active.id === id ? 'true' : undefined} disabled={sectionBusy}
            onclick={() => { workspace.settingsSection = id; }}>
            <Icon name={icon} size={16} />
            <span>{label}</span>
          </button>
        {/each}
      </nav>
      <div class="content" role="region" aria-label={active.label} bind:this={content}>
        {#if active.id === 'appearance'}
          <AppearanceSection onbusychange={setSectionBusy} />
        {:else if active.id === 'typography'}
          <TypographySection onbusychange={setSectionBusy} />
        {:else if active.id === 'qa'}
          <QaRulesSection />
        {:else if active.id === 'format'}
          {@render formatSection?.()}
          {#if !formatSection}<p class="note">格式向导暂不可用。</p>{/if}
        {:else if active.id === 'integrations'}
          <IntegrationsSection />
        {:else if active.id === 'shortcuts'}
          <ShortcutsSection />
        {/if}
        {#if !IS_NO_MT}
          <div hidden={active.id !== 'mt'}>
            <MtConfigSection onbusychange={setSectionBusy} />
          </div>
        {/if}
      </div>
    </div>
  {:else}
    <p class="note" role="status">正在载入设置…</p>
  {/if}

  {#snippet footer()}
    <div class="footer">
      <p class="note" role="status">{keymapInvalid ? '请先在快捷键分区解决绑定错误。' : '外观与快捷键支持实时预览，取消将完整回滚'}</p>
      <div class="actions">
        <Button size="sm" variant="ghost" disabled={saving || sectionBusy} onclick={handleCancel}>取消并回滚</Button>
        <Button size="sm" variant="primary" busy={saving} disabled={!ready || sectionBusy || keymapInvalid} onclick={handleSave}>保存生效</Button>
      </div>
    </div>
  {/snippet}
</Dialog>

<style>
  .layout {
    display: grid;
    grid-template-columns: 176px minmax(0, 1fr);
    height: min(68vh, 560px, calc(84vh - 130px));
    min-height: 0;
  }
  nav {
    display: grid;
    align-content: start;
    gap: var(--sp-1);
    min-height: 0;
    overflow: auto;
    padding: var(--sp-1) var(--sp-3) var(--sp-1) 2px;
    border-inline-end: 1px solid var(--border-soft);
  }
  nav button {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    min-width: 0;
    min-height: var(--hit-visual);
    padding: var(--sp-2);
    border: 1px solid transparent;
    border-radius: var(--r-sm);
    background: transparent;
    color: var(--ink-mid);
    font: inherit;
    text-align: start;
    cursor: pointer;
  }
  nav button:hover:not(:disabled) { background: var(--ov-hover); color: var(--ink-hi); }
  nav button[aria-current='true'] {
    border-color: var(--accent-border);
    background: var(--accent-soft);
    color: var(--ink-hi);
  }
  nav button:disabled { cursor: default; }
  .content {
    min-width: 0;
    min-height: 0;
    overflow: auto;
    padding: var(--sp-1) var(--sp-1) var(--sp-2) var(--sp-4);
    overscroll-behavior: contain;
  }
  .footer, .actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
  .footer { width: 100%; justify-content: space-between; }
  .actions { margin-inline-start: auto; }
  .note { margin: 0; color: var(--ink-mid); font-size: var(--fs-caption); }
  @media (max-width: 640px) {
    .layout { grid-template-columns: minmax(0, 1fr); grid-template-rows: auto minmax(0, 1fr); height: min(68vh, 560px, calc(84vh - 160px)); }
    nav {
      grid-template-columns: repeat(auto-fit, minmax(min(100%, 104px), 1fr));
      max-height: min(30vh, 140px);
      padding: var(--sp-1);
      border-inline-end: 0;
      border-bottom: 1px solid var(--border-soft);
    }
    nav button { gap: var(--sp-1); }
    .content { padding: var(--sp-3) var(--sp-1); }
  }
</style>
