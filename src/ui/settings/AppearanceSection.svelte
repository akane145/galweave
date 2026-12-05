<script>
  import { settingsStore } from '../../state/settings.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
  import Segmented from '../primitives/Segmented.svelte';

  let { onbusychange } = $props();
  let fileInput = $state(null);
  let uploading = $state(false);
  const prefs = $derived(settingsStore.current);

  const themes = [
    { id: 'dark', label: '夜读', icon: 'moon' },
    { id: 'light', label: '昼笺', icon: 'sun' },
    { id: 'bw', label: '墨影', icon: 'contrast' },
  ];
  const densities = [
    { id: 'compact', label: '紧凑' },
    { id: 'cozy', label: '标准' },
    { id: 'loose', label: '宽松' },
  ];
  const fits = [
    { id: 'cover', label: '铺满' },
    { id: 'contain', label: '完整显示' },
  ];

  async function upload(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file || uploading) return;
    uploading = true;
    onbusychange?.(true);
    try {
      await settingsStore.uploadBackgroundFile(file);
    } finally {
      uploading = false;
      onbusychange?.(false);
    }
  }
</script>

<div class="section">
  <div class="group">
    <h4>工作台外观</h4>
    <div class="row">
      <span>工作台主题</span>
      <Segmented options={themes} value={prefs.themeMode} ariaLabel="工作台主题"
        onchange={(themeMode) => settingsStore.updateDraft({ themeMode })} />
    </div>
    <div class="row">
      <span>阅读密度</span>
      <Segmented options={densities} value={prefs.density} ariaLabel="阅读密度"
        onchange={(density) => settingsStore.updateDraft({ density })} />
    </div>
    <label class="row">
      <span>启动时继续上次工作（桌面版）</span>
      <input type="checkbox" checked={prefs.autoResumeSession}
        onchange={(event) => settingsStore.updateDraft({ autoResumeSession: event.currentTarget.checked })} />
    </label>
  </div>

  <div class="group">
    <h4>背景图</h4>
    {#if prefs.bgDataUrl}
      <img class="preview" src={prefs.bgDataUrl} alt="当前背景图缩略图" style:object-fit={prefs.bgFit} />
    {/if}
    <div class="actions">
      <input type="file" accept="image/*" aria-label="选择背景图文件" hidden disabled bind:this={fileInput} onchange={upload} />
      <Button size="sm" busy={uploading} onclick={() => {
        // Dialog 的通用焦点查询会包含隐藏但启用的输入框。
        fileInput.disabled = false;
        try {
          fileInput.click();
        } finally {
          fileInput.disabled = true;
        }
      }}>
        <Icon name="upload" size={14} />选择背景图
      </Button>
      <Button size="sm" variant="ghost" disabled={!prefs.bgDataUrl || uploading}
        onclick={() => settingsStore.clearBackgroundDraft()}>
        <Icon name="trash" size={14} />清除背景
      </Button>
      <small>图片大小 ≤ 4 MB</small>
    </div>
    <div class="row">
      <span>适应方式</span>
      <Segmented options={fits} value={prefs.bgFit} ariaLabel="背景图适应方式"
        onchange={(bgFit) => settingsStore.updateDraft({ bgFit })} />
    </div>
    <label class="row">
      <span>可读性遮罩不透明度</span>
      <span class="slider">
        <input type="range" min="0.50" max="0.98" step="0.01" value={prefs.bgOpacity}
          aria-valuetext={`${Math.round(prefs.bgOpacity * 100)}%`}
          oninput={(event) => settingsStore.updateDraft({ bgOpacity: event.currentTarget.valueAsNumber })} />
        <span aria-hidden="true">{Math.round(prefs.bgOpacity * 100)}%</span>
      </span>
    </label>
    <label class="row">
      <span>文本区透明度</span>
      <span class="slider">
        <input type="range" min="0" max="100" step="1" value={prefs.textAreaOpacity}
          aria-valuetext={`${prefs.textAreaOpacity}%`}
          oninput={(event) => settingsStore.updateDraft({ textAreaOpacity: event.currentTarget.valueAsNumber })} />
        <span aria-hidden="true">{prefs.textAreaOpacity}%</span>
      </span>
    </label>
    <small>0% 为实色，100% 完全透出背景。</small>
  </div>
</div>

<style>
  .section, .group { display: grid; gap: var(--sp-3); }
  .group + .group { border-top: 1px solid var(--border-soft); padding-top: var(--sp-4); }
  h4 { margin: 0; color: var(--ink-hi); font-size: var(--fs-body); }
  .row, .actions { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
  .row { justify-content: space-between; min-height: var(--hit-visual); }
  .slider { display: flex; align-items: center; gap: var(--sp-2); }
  .slider span { min-width: 4ch; text-align: end; font-variant-numeric: tabular-nums; }
  input[type='range'] { width: clamp(100px, 20vw, 180px); accent-color: var(--accent); }
  .preview {
    width: min(100%, 220px);
    height: 112px;
    border: 1px solid var(--border-soft);
    border-radius: var(--r-sm);
    background: var(--surface-base);
  }
  small { color: var(--ink-mid); font-size: var(--fs-caption); }
</style>
