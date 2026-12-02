<script>
  import { FONT_EXTS, formatBytes, groupFonts } from '../../core/fonts.js';
  import { loadFamily } from '../../core/fontloader.js';
  import { platform } from '../../platform/adapter.js';
  import { settingsStore } from '../../state/settings.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';

  let { onbusychange } = $props();
  let fileInput = $state(null);
  let pending = $state('');
  let themeColors = $state({});
  const prefs = $derived(settingsStore.current);
  const families = $derived(groupFonts(prefs.fontLibrary.files));
  const mode = $derived(prefs.themeMode);
  const colorSlot = $derived({ dark: 'color', light: 'colorLight', bw: 'colorBw' }[mode]);
  const themeNames = { dark: '夜读', light: '昼笺', bw: '墨影' };
  const systemFonts = ['Hiragino Sans', 'Yu Gothic UI', 'Meiryo', 'Noto Sans JP', 'PingFang SC', 'Microsoft YaHei', 'SimSun', 'Noto Sans CJK SC', 'Source Han Sans SC'];
  const scripts = [
    { id: 'orig', label: '原文', lang: 'ja', sample: '窓を開けると、朝の風がそっと頬をなでた。' },
    { id: 'trans', label: '译文', lang: 'zh-Hans', sample: '推开窗，清晨的风轻轻拂过脸颊。' },
  ];
  const accept = FONT_EXTS.map((ext) => `.${ext}`).join(',');

  $effect(() => {
    const { font, fontLibrary } = prefs;
    const styles = getComputedStyle(document.documentElement);
    themeColors = {
      orig: styles.getPropertyValue('--ink-orig').trim(),
      trans: styles.getPropertyValue('--ink-trans').trim(),
    };
    for (const type of scripts) {
      const family = font[type.id].family;
      if (family) void loadFamily(family, fontLibrary.files);
    }
  });

  function updateFont(id, changes) {
    const { font, fontLibrary } = settingsStore.current;
    if (changes.family) void loadFamily(changes.family, fontLibrary.files);
    settingsStore.updateDraft({ font: { ...font, [id]: { ...font[id], ...changes } } });
  }

  function changeSize(event, id) {
    const target = event.currentTarget;
    const size = Number.isFinite(target.valueAsNumber)
      ? Math.max(12, Math.min(32, Math.round(target.valueAsNumber)))
      : 17;
    target.value = String(size);
    updateFont(id, { size });
  }

  async function runFontAction(action, run) {
    if (pending) return;
    pending = action;
    onbusychange?.(true);
    try {
      await run();
    } finally {
      pending = '';
      onbusychange?.(false);
    }
  }

  function openFontPicker() {
    if (platform.isDesktop()) {
      return runFontAction('import', () => settingsStore.importCustomFontFiles());
    }
    fileInput.disabled = false;
    try {
      fileInput.click();
    } finally {
      fileInput.disabled = true;
    }
  }

  function importFonts(event) {
    const input = event.currentTarget;
    const files = Array.from(input.files || []);
    input.value = '';
    if (files.length) return runFontAction('import', () => settingsStore.importCustomFontFiles(files));
  }
</script>

<div class="section">
  {#each scripts as { id, label } (id)}
    {@const font = prefs.font[id]}
    {@const color = font[colorSlot]}
    {@const swatch = color || themeColors[id]}
    {@const knownFamily = systemFonts.includes(font.family) || families.some((group) => group.family === font.family)}
    <fieldset>
      <legend>{label}排印</legend>
      <label class="row">
        <span>字体</span>
        <select aria-label={`${label}字体`} value={font.family}
          onchange={(event) => updateFont(id, { family: event.currentTarget.value })}>
          <option value="">默认跟随主题</option>
          {#if font.family && !knownFamily}
            <option value={font.family}>{font.family}</option>
          {/if}
          <optgroup label="常见系统字体">
            {#each systemFonts as family (family)}
              {#if !families.some((group) => group.family === family)}
                <option value={family}>{family}</option>
              {/if}
            {/each}
          </optgroup>
          {#if families.length}
            <optgroup label="自定义字体库">
              {#each families as { family } (family)}
                <option value={family}>{family}</option>
              {/each}
            </optgroup>
          {/if}
        </select>
      </label>
      <div class="row">
        <span>字号</span>
        <div class="controls">
          <input type="range" min="12" max="32" step="1" value={font.size} aria-label={`${label}字号滑块`}
            oninput={(event) => changeSize(event, id)} />
          <input type="number" min="12" max="32" step="1" value={font.size} aria-label={`${label}字号（像素）`}
            onchange={(event) => changeSize(event, id)} />
          <span aria-hidden="true">px</span>
        </div>
      </div>
      <div class="row">
        <span>文字颜色 <small>当前为{themeNames[mode]}独立色槽</small></span>
        <div class="controls">
          <input type="color" aria-label={`${label}文字颜色`}
            value={/^#[\da-f]{6}$/i.test(swatch) ? swatch : undefined}
            oninput={(event) => updateFont(id, { [colorSlot]: event.currentTarget.value })} />
          <Button size="sm" variant="ghost" ariaLabel={`清空${label}当前主题颜色`} disabled={!color}
            onclick={() => updateFont(id, { [colorSlot]: '' })}>
            <Icon name="rotate-ccw" size={14} />清空
          </Button>
        </div>
      </div>
    </fieldset>
  {/each}

  <div class="preview" aria-label="实时排印预览">
    {#each scripts as { id, label, lang, sample } (id)}
      <div>
        <small>{label}</small>
        <p class={id} {lang} style:font-size={`${Math.max(12, prefs.font[id].size)}px`}>{sample}</p>
      </div>
    {/each}
  </div>

  <div class="library">
    <h4>自定义字体库</h4>
    <div class="controls">
      <input type="file" {accept} multiple hidden disabled aria-label="选择字体文件"
        bind:this={fileInput} onchange={importFonts} />
      <Button size="sm" busy={pending === 'import'} disabled={!!pending} onclick={openFontPicker}>
        <Icon name="upload" size={14} />导入字体文件
      </Button>
      <Button size="sm" busy={pending === 'scan'} disabled={!!pending}
        onclick={() => runFontAction('scan', () => settingsStore.pickCustomFontFolder())}>
        <Icon name="folder" size={14} />扫描字体目录
      </Button>
    </div>
    {#if prefs.fontLibrary.folderName}
      <small>字体目录：{prefs.fontLibrary.folderName}</small>
    {/if}
    {#if families.length}
      <ul>
        {#each families as { family, faces, totalSize, weightText } (family)}
          <li class="row">
            <span class="family"><strong>{family}</strong>
              <small title={weightText}>{faces.map((face) => face.weight).filter((weight, i, all) => all.indexOf(weight) === i).length} 个字重{totalSize ? ` · ${formatBytes(totalSize)}` : ''}</small>
            </span>
            <Button size="sm" variant="ghost" iconOnly ariaLabel={`删除字体族 ${family}`} disabled={!!pending}
              onclick={() => settingsStore.removeCustomFontFamily(family)}>
              <Icon name="trash" size={14} />
            </Button>
          </li>
        {/each}
      </ul>
    {:else}
      <small>尚未导入字体。</small>
    {/if}
  </div>
</div>

<style>
  .section, .library { display: grid; gap: var(--sp-3); }
  fieldset {
    display: grid;
    gap: var(--sp-2);
    min-width: 0;
    margin: 0;
    padding: 0 0 var(--sp-2);
    border: 0;
    border-bottom: 1px solid var(--border-soft);
  }
  legend { padding: 0 0 var(--sp-2); font-weight: 600; }
  h4, legend { margin: 0; color: var(--ink-hi); font-size: var(--fs-body); }
  .row, .controls { display: flex; align-items: center; flex-wrap: wrap; gap: var(--sp-2); }
  .row { justify-content: space-between; min-height: var(--hit-visual); }
  select, input[type='number'], input[type='color'] {
    min-height: var(--hit-visual);
    padding: 0 var(--sp-2);
    border: 1px solid var(--border-soft);
    border-radius: var(--r-sm);
    background: var(--surface-base);
    color: var(--ink-hi);
    font: inherit;
  }
  select { width: min(100%, 230px); }
  input[type='number'] { width: 7ch; }
  input[type='color'] { width: 42px; padding: var(--sp-1); }
  input[type='range'] { width: clamp(80px, 17vw, 140px); accent-color: var(--accent); }
  .preview {
    display: grid;
    gap: var(--sp-2);
    padding: var(--sp-3);
    background: var(--surface-base);
    border-inline-start: 2px solid var(--spine-orig);
    overflow-wrap: anywhere;
  }
  .preview p { margin: 0; }
  .orig { font-family: var(--font-orig); color: var(--ink-orig); }
  .trans { font-family: var(--font-trans); color: var(--ink-trans); }
  .family { display: grid; min-width: 0; overflow-wrap: anywhere; }
  ul { margin: 0; padding: 0; list-style: none; }
  li { padding: var(--sp-1) 0; border-top: 1px solid var(--border-hair); }
  small { color: var(--ink-mid); font-size: var(--fs-caption); }
</style>
