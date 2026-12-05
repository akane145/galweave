<script>
  import { untrack } from 'svelte';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
  import Segmented from '../primitives/Segmented.svelte';
  import { parseFormatAny } from '../../core/offline-formats.js';
  import { BUILTIN_FORMAT_PRESETS, BUILTIN_PARSER_CATALOG } from '../../core/format-presets.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import { choiceDialog } from '../../state/dialogs.svelte.js';
  import { projectFormatRulesPath } from '../../state/project.svelte.js';
  import {
    FIELD_LABEL,
    FIELD_NAMES,
    copyPresetToMyRules,
    deleteOfflineFormatRule,
    editOfflineFormatRule,
    exportOfflineFormatRule,
    exportOfflineFormatPack,
    formatWizardState,
    importOfflineFormatRulesFromText,
    loadOfflineFormatRules,
    runWizardBuildAndTest,
    saveWizardFormatRule,
    detectFormatPreviewOnly,
    seedWizardFromActiveDoc,
    setWizardMeta,
    startNewFormatRule,
    wizardAddLayout,
    wizardAddMark,
    wizardAddSample,
    wizardRemoveLayout,
    wizardRemoveMark,
    wizardRemoveSample,
    wizardSetLayoutKind,
    wizardSetLayoutTitle,
    wizardSetSampleText,
  } from '../../state/format-wizard.svelte.js';
  import { reparseActiveDocumentWithRules } from '../../services/document-service.js';
  import { toast } from '../../state/toast.svelte.js';

  const uid = $props.id();
  const steps = [
    { id: 1, label: '1. 准备样例' },
    { id: 2, label: '2. 框选标注' },
    { id: 3, label: '3. 验证保存' },
  ];
  const pairingOptions = [
    { id: 'order', label: '按顺序' },
    { id: 'id', label: '按编号' },
  ];
  const sideLabels = { source: '原文', target: '译文' };
  const sides = ['source', 'target'];
  const editor = $derived(formatWizardState.editor);
  const probeText = $derived(formatWizardState.testText || documentsStore.active?.rawText || '');
  let tested = $state.raw(null);
  let saving = $state(false);
  let deleting = $state(false);
  let importing = $state(false);
  let reparsing = $state(false);
  let detecting = $state(false);
  let detectSummary = $state(null);
  let importInputEl = $state(null);
  let importedMeta = $state(null);
  let packSelection = $state([]);
  let packMeta = $state({ name: '', author: '', tool: '', notes: '' });
  let includeSamples = $state(false);
  let exporting = $state(false);
  const selectedRules = $derived(formatWizardState.rules.filter(rule => packSelection.includes(rule)));
  const preview = $derived(tested?.editor === editor && tested.probe === probeText ? tested : null);
  const canReparseActive = $derived(
    !!documentsStore.active?.rawText && !documentsStore.active.recordKey && !documentsStore.active.codecMeta,
  );

  async function applyToCurrentDoc() {
    if (reparsing || !canReparseActive) return;
    reparsing = true;
    try {
      await reparseActiveDocumentWithRules();
    } finally {
      reparsing = false;
    }
  }

  async function runAutoDetectPreview() {
    const targetText = probeText || documentsStore.active?.rawText || '';
    if (!targetText.trim() || detecting) return;
    detecting = true;
    try {
      detectSummary = await detectFormatPreviewOnly(targetText, documentsStore.active?.name || '');
      if (!detectSummary) toast.info('未能从样本中自动识别出标准双行标记');
    } finally {
      detecting = false;
    }
  }

  $effect(() => {
    if (formatWizardState.loaded) return;
    untrack(() => {
      const layout = editor.layouts[0];
      if (formatWizardState.editingIndex === -1 && editor.layouts.length === 1 &&
        !editor.name && !editor.ignore.length && !editor.allowSourceNameWriteback && editor.pairing === 'order' &&
        layout.title === '对话' && layout.kind === 'dialogue' &&
        layout.source.samples.length === 1 && !layout.source.samples[0].text && !layout.target.samples[0].text) {
        wizardAddSample(layout.id);
      }
      void loadOfflineFormatRules();
    });
  });

  function annotate(inputId, layoutId, side, index, field) {
    const input = document.getElementById(inputId);
    if (!input) return;
    wizardAddMark(layoutId, side, index, { start: input.selectionStart, end: input.selectionEnd, field });
  }

  function showPreview(result, currentEditor, probe) {
    const parsed = result.ok && probe.trim() ? parseFormatAny(probe, result.rule) : null;
    const records = parsed?.records ?? [];
    const lines = (hit) => probe.slice(hit.start, hit.end).split('\n').length;
    const recognized = records.reduce((count, record) => count + lines(record.source) + lines(record.target), 0);
    tested = { editor: currentEditor, probe, result, parsed, recognized };
  }

  async function saveRule() {
    if (saving || deleting) return;
    saving = true;
    const currentEditor = editor;
    const probe = probeText;
    const previousRules = formatWizardState.rules;
    try {
      const saved = saveWizardFormatRule();
      showPreview(formatWizardState.previewResult, currentEditor, probe);
      if (await saved) {
        if (formatWizardState.editingIndex === -1) {
          formatWizardState.editingIndex = formatWizardState.rules.length - 1;
        }
      } else {
        formatWizardState.rules = previousRules;
      }
    } finally {
      saving = false;
    }
  }

  async function deleteRule(index) {
    if (saving || deleting) return;
    deleting = true;
    const { rules, editingIndex, editor: draft, step, previewResult } = formatWizardState;
    try {
      if (await deleteOfflineFormatRule(index)) {
        if (editingIndex > index) formatWizardState.editingIndex = editingIndex - 1;
      } else {
        Object.assign(formatWizardState, { rules, editingIndex, editor: draft, step, previewResult });
      }
    } finally {
      deleting = false;
    }
  }

  function triggerImportRule() {
    if (saving || deleting || importing) return;
    importInputEl?.click();
  }

  async function handleImportRuleFile(event) {
    const input = event.currentTarget;
    const file = input?.files?.[0];
    if (input) input.value = '';
    if (!file || importing) return;
    importing = true;
    try {
      const text = await file.text();
      const path = projectFormatRulesPath();
      const scope = path ? await choiceDialog({
        title: '导入规则的位置',
        choices: [
          { id: 'global', label: '全局' },
          { id: 'project', label: '当前项目', hint: '.galweave/formats.json' },
        ],
      }) : 'global';
      if (!scope) return;
      const result = await importOfflineFormatRulesFromText(text, { projectPath: scope === 'project' ? path : '' });
      if (result.ok) importedMeta = result.meta || null;
    } catch (e) {
      toast.error(`无法读取规则文件：${e?.message || e}`);
    } finally {
      importing = false;
    }
  }

  function togglePackRule(rule) {
    packSelection = packSelection.includes(rule) ? packSelection.filter(item => item !== rule) : [...packSelection, rule];
  }

  async function exportPack() {
    if (!selectedRules.length || exporting) return;
    exporting = true;
    try {
      await exportOfflineFormatPack(selectedRules, { meta: packMeta, includeSamples });
    } finally {
      exporting = false;
    }
  }
</script>

<div class="wizard">
  <section class="saved" aria-label="已保存的离线格式规则">
    <div class="toolbar">
      <h3><Icon name="layers" /> 已保存的规则</h3>
      <div class="actions">
        <Button size="sm" disabled={saving || deleting || importing} onclick={startNewFormatRule}>
          <Icon name="plus" size={14} /> 新建规则
        </Button>
        <Button size="sm" variant="ghost" disabled={saving || deleting || importing} onclick={triggerImportRule}>
          <Icon name="download" size={14} /> 导入规则
        </Button>
        <Button size="sm" variant="ghost" disabled={saving || deleting || importing || !documentsStore.active?.rawText} onclick={seedWizardFromActiveDoc}>
          <Icon name="copy" size={14} /> 从当前脚本带入样本
        </Button>
        <Button size="sm" variant="ghost" busy={detecting} disabled={saving || deleting || importing || !probeText.trim()} onclick={runAutoDetectPreview}>
          <Icon name="sparkles" size={14} /> 自动侦测预览
        </Button>
        {#if canReparseActive}
          <Button size="sm" variant="ghost" busy={reparsing} disabled={saving || deleting || importing} onclick={applyToCurrentDoc}>
            <Icon name="check-circle" size={14} /> 应用到当前文档
          </Button>
        {/if}
        <input
          type="file"
          accept=".json,application/json"
          hidden
          bind:this={importInputEl}
          onchange={handleImportRuleFile}
        />
      </div>
    </div>
    {#if detectSummary}
      <p class="muted" role="status">
        自动侦测预览（只读）：原文标记 <code>{detectSummary.openMark || '未检出'}</code> · 译文标记 <code>{detectSummary.closeMark || '未检出'}</code> · 配对 {detectSummary.pairs} 组（置信度 {Math.round(detectSummary.confidence * 100)}%）
      </p>
    {/if}
    {#if importedMeta}
      <p class="muted" role="status">
        规则包：{importedMeta.name || '未命名'}
        {#if importedMeta.author} · 作者 {importedMeta.author}{/if}
        {#if importedMeta.tool} · 工具 {importedMeta.tool}{/if}
        {#if importedMeta.notes} · {importedMeta.notes}{/if}
      </p>
    {/if}
    {#if !formatWizardState.loaded}
      <p class="muted" role="status">正在加载规则…</p>
    {:else if formatWizardState.rules.length}
      <ul class="saved-list">
        {#each formatWizardState.rules as rule, index (index)}
          <li class="toolbar" class:current={formatWizardState.editingIndex === index}>
            <div>
              <label>
                <input type="checkbox" checked={packSelection.includes(rule)} onchange={() => togglePackRule(rule)} aria-label={'选入规则包：' + rule.name} />
                <strong>{rule.name}</strong>
              </label>
              <div class="muted">{rule.sourcePatterns.length} 个布局 · {rule.pairing === 'id' ? '按编号' : '按顺序'}</div>
            </div>
            <div class="actions">
              <Button size="sm" variant="ghost" ariaLabel={'编辑 ' + rule.name} disabled={saving || deleting || importing} onclick={() => editOfflineFormatRule(index)}>编辑</Button>
              <Button size="sm" variant="ghost" ariaLabel={'导出 ' + rule.name} disabled={saving || deleting || importing} onclick={() => exportOfflineFormatRule(index)}>
                <Icon name="upload" size={14} /> 导出
              </Button>
              <Button size="sm" variant="ghost" ariaLabel={'删除 ' + rule.name} disabled={saving || deleting || importing} onclick={() => deleteRule(index)}>
                <Icon name="trash" size={14} /> 删除
              </Button>
            </div>
          </li>
        {/each}
      </ul>
      {#if selectedRules.length}
        <div class="fields">
          <label>规则包名称 <input bind:value={packMeta.name} /></label>
          <label>作者 <input bind:value={packMeta.author} /></label>
          <label>工具 <input bind:value={packMeta.tool} /></label>
          <label>备注 <input bind:value={packMeta.notes} /></label>
          <label>
            <input type="checkbox" bind:checked={includeSamples} disabled={!documentsStore.active?.rawText} />
            附上当前脚本中匹配所选规则的样本。样本包含剧本原文和译文，分享前请确认。
          </label>
          <Button size="sm" busy={exporting} onclick={exportPack}>导出规则包（{selectedRules.length} 条）</Button>
        </div>
      {/if}
    {:else}
      <p class="muted">暂无已保存的规则。</p>
    {/if}
  </section>

  <details class="saved">
    <summary>内置格式预设与解析器</summary>
    <ul class="saved-list">
      {#each BUILTIN_FORMAT_PRESETS as preset (preset.presetId)}
        <li>
          <div class="toolbar">
            <div><strong>{preset.title}</strong><div class="muted">{preset.tool} · {preset.description}</div></div>
            <Button size="sm" variant="ghost" disabled={saving || deleting || importing} onclick={() => copyPresetToMyRules(preset)}>
              复制为我的规则
            </Button>
          </div>
          <pre>{preset.sampleLines.join('\n')}</pre>
        </li>
      {/each}
      {#each BUILTIN_PARSER_CATALOG as parser (parser.title)}
        <li><strong>{parser.title}</strong><div class="muted">{parser.description} 无需添加规则。</div></li>
      {/each}
    </ul>
  </details>

  <div class="step-nav">
    <Segmented options={steps} value={formatWizardState.step} ariaLabel="格式向导步骤" onchange={(step) => (formatWizardState.step = step)} />
  </div>

  {#if formatWizardState.step === 1}
    <div class="fields">
      <label>
        规则名
        <input value={editor.name} oninput={(event) => setWizardMeta({ name: event.currentTarget.value })} />
      </label>
      <div class="field">
        配对方式
        <div><Segmented options={pairingOptions} value={editor.pairing} ariaLabel="配对方式" onchange={(pairing) => setWizardMeta({ pairing })} /></div>
      </div>
    </div>
    <label>
      忽略行前缀
      <textarea rows="2" placeholder="逗号或换行分隔" value={editor.ignore.join('\n')} onchange={(event) => {
        const ignore = event.currentTarget.value.split(/[,，\n]/).map((prefix) => prefix.trim()).filter(Boolean);
        setWizardMeta({ ignore });
      }}></textarea>
    </label>
    <label class="check-option">
      <input
        type="checkbox"
        checked={!!editor.allowSourceNameWriteback}
        onchange={(event) => setWizardMeta({ allowSourceNameWriteback: event.currentTarget.checked })}
      />
      <span>允许原地覆盖原文角色名（适用于仅有一行共用角色名、译文侧无角色名槽位的格式）</span>
    </label>
    {#if editor.allowSourceNameWriteback}
      <p class="muted">已启用原地覆盖：编辑器将开放角色名修改，保存或导出时会直接替换脚本中的共用角色名（会覆盖原日文角色名，原文正文与编号仍保持只读；建议保留原稿备份）。</p>
    {/if}
    <div class="toolbar">
      <h3>原译文样例</h3>
      <div class="actions">
        <Button size="sm" onclick={() => wizardAddLayout('dialogue')}><Icon name="plus" size={14} /> 添加对话布局</Button>
        <Button size="sm" onclick={() => wizardAddLayout('narration')}><Icon name="plus" size={14} /> 添加旁白布局</Button>
      </div>
    </div>
    <p class="muted">每个布局至少准备 2 组内容不同的原译文样例。修改样例文字会清除该样例的标注。</p>
  {:else if formatWizardState.step === 2}
    <p class="muted">在样例中拖选文字，或用 Shift 与方向键选中，再点击对应字段。每组样例都需要标注正文。</p>
  {/if}

  {#if formatWizardState.step < 3}
    {#each editor.layouts as layout, layoutIndex (layout.id)}
      <section class="layout" aria-label={'布局 ' + (layoutIndex + 1)}>
        {#if formatWizardState.step === 1}
          <div class="toolbar">
            <div class="fields">
              <label>
                布局标题
                <input maxlength="60" value={layout.title} oninput={(event) => wizardSetLayoutTitle(layout.id, event.currentTarget.value)} />
              </label>
              <label>
                类型
                <select value={layout.kind} onchange={(event) => wizardSetLayoutKind(layout.id, event.currentTarget.value)}>
                  <option value="dialogue">对话</option>
                  <option value="narration">旁白</option>
                </select>
              </label>
            </div>
            <Button size="sm" variant="ghost" onclick={() => wizardRemoveLayout(layout.id)}><Icon name="trash" size={14} /> 删除布局</Button>
          </div>
        {:else}
          <h3>{layout.title || '布局 ' + (layoutIndex + 1)}</h3>
        {/if}

        {#each layout.source.samples as _, index (index)}
          <div class="sample">
            <div class="toolbar">
              <h4>样例 {index + 1}</h4>
              {#if formatWizardState.step === 1}
                <Button size="sm" variant="ghost" onclick={() => wizardRemoveSample(layout.id, index)}>
                  <Icon name="trash" size={14} /> 删除样例
                </Button>
              {/if}
            </div>
            <div class="fields">
              {#each sides as side (side)}
                {@const sample = layout[side].samples[index]}
                {@const inputId = uid + '-' + layout.id + '-' + side + '-' + index}
                <div class="sample-side">
                  <label for={inputId}>{sideLabels[side]}样例</label>
                  {#if formatWizardState.step === 1}
                    <textarea id={inputId} rows="2" value={sample.text} oninput={(event) => wizardSetSampleText(layout.id, side, index, event.currentTarget.value)}></textarea>
                  {:else}
                    <textarea id={inputId} rows="2" readonly value={sample.text}></textarea>
                    <div class="actions">
                      {#each FIELD_NAMES as field (field)}
                        <Button size="sm" disabled={!sample.text || sample.marks.some((mark) => mark.field === field)} onclick={() => annotate(inputId, layout.id, side, index, field)}>
                          {FIELD_LABEL[field]}
                        </Button>
                      {/each}
                    </div>
                    {#if sample.marks.length}
                      <ul class="marks" aria-label={sideLabels[side] + '标注'}>
                        {#each sample.marks as mark (mark.field)}
                          <li>
                            <span>{FIELD_LABEL[mark.field]} <q>{sample.text.slice(mark.start, mark.end)}</q></span>
                            <Button size="sm" variant="ghost" iconOnly ariaLabel={'删除' + FIELD_LABEL[mark.field] + '标注'} onclick={() => wizardRemoveMark(layout.id, side, index, mark.field)}>
                              <Icon name="x" size={14} />
                            </Button>
                          </li>
                        {/each}
                      </ul>
                    {/if}
                  {/if}
                </div>
              {/each}
            </div>
          </div>
        {:else}
          <p class="muted">此布局暂无样例。</p>
        {/each}
        {#if formatWizardState.step === 1}
          <div><Button size="sm" onclick={() => wizardAddSample(layout.id)}><Icon name="plus" size={14} /> 添加样例组</Button></div>
        {/if}
      </section>
    {:else}
      <p class="muted">请在准备样例中添加布局。</p>
    {/each}
  {:else}
    <label>
      测试脚本文本（可选）
      <textarea rows="5" placeholder="留空时使用当前脚本文本" bind:value={formatWizardState.testText}></textarea>
    </label>
    <div class="actions">
      <Button onclick={() => showPreview(runWizardBuildAndTest(), editor, probeText)}>
        <Icon name="wand" /> 生成并测试规则
      </Button>
      <Button variant="primary" busy={saving} disabled={deleting || !formatWizardState.loaded} onclick={saveRule}>
        <Icon name="check" /> 保存离线格式规则
      </Button>
    </div>
    {#if preview}
      {#if !preview.result.ok}
        <div class="errors" role="status">
          <strong><Icon name="alert-triangle" size={14} /> 规则生成失败</strong>
          <ul>
            {#each preview.result.errors as error, index (index)}
              <li>{[error.layout, sideLabels[error.side], error.message].filter(Boolean).join(' · ')}</li>
            {/each}
          </ul>
        </div>
      {:else if preview.parsed}
        <p role="status">识别 {preview.recognized} 行（{preview.parsed.records.length} 组原译文） · 未识别 {preview.parsed.unmatched.length} 行</p>
        {#if preview.parsed.errors.length}
          <ul class="errors" aria-label="测试脚本解析提示">
            {#each preview.parsed.errors as error, index (index)}
              <li>{error}</li>
            {/each}
          </ul>
        {/if}
        {#if preview.parsed.records.length}
          <div class="table-scroll">
            <table>
              <caption>解析预览（最多 6 条）</caption>
              <thead><tr><th scope="col">编号</th><th scope="col">角色名</th><th scope="col">原文</th><th scope="col">译文</th></tr></thead>
              <tbody>
                {#each preview.parsed.records.slice(0, 6) as record (record.source.start)}
                  <tr>
                    <td>{record.source.values.id || record.key}</td>
                    <td>{record.source.values.name || record.target.values.name || '—'}</td>
                    <td>{record.source.values.text}</td>
                    <td>{record.target.values.text}</td>
                  </tr>
                {/each}
              </tbody>
            </table>
          </div>
        {/if}
      {:else}
        <p role="status"><Icon name="check-circle" size={14} /> 规则已通过校验。加入测试文本即可查看解析预览。</p>
      {/if}
    {/if}
  {/if}
</div>

<style>
  .wizard, .saved, .layout, .sample, .sample-side, label, .field {
    display: grid;
    gap: var(--sp-2);
    min-width: 0;
  }
  .wizard, .layout { gap: var(--sp-3); }
  .saved, .layout {
    padding: var(--sp-3);
    background: var(--surface-panel);
    border: 1px solid var(--border-soft);
    border-radius: var(--r-md);
  }
  .toolbar, .actions, .marks { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
  .toolbar { justify-content: space-between; }
  .fields {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 200px), 1fr));
    gap: var(--sp-3);
    flex: 1 1 300px;
    min-width: 0;
  }
  .saved-list, .marks { list-style: none; margin: 0; padding: 0; }
  .saved-list li { padding: var(--sp-2); border-top: 1px solid var(--border-hair); }
  .saved-list .current { background: var(--accent-soft); }
  .sample { border-top: 1px solid var(--border-hair); padding-top: var(--sp-2); }
  .step-nav, .table-scroll { overflow-x: auto; }
  h3, h4, p { margin: 0; }
  h3 { font-size: var(--fs-body); color: var(--ink-hi); }
  h4, .muted, label, .field, .marks { font-size: var(--fs-caption); color: var(--ink-mid); }
  .check-option {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    cursor: pointer;
    color: var(--ink-hi);
  }
  .check-option input[type='checkbox'] {
    flex: none;
    width: auto;
    margin: 0;
    accent-color: var(--accent);
  }
  input:not([type='checkbox']), select, textarea {
    box-sizing: border-box;
    width: 100%;
    padding: var(--sp-2);
    border: 1px solid var(--border-soft);
    border-radius: var(--r-sm);
    background: var(--surface-base);
    color: var(--ink-hi);
    font: inherit;
    font-size: var(--fs-body);
  }
  textarea { resize: vertical; }
  textarea[readonly] { font-family: var(--font-mono); user-select: text; }
  .marks li {
    display: flex;
    align-items: center;
    padding-inline-start: var(--sp-2);
    border-radius: var(--r-pill);
    background: var(--accent-soft);
    color: var(--ink);
    overflow-wrap: anywhere;
    max-width: 100%;
  }
  .marks q { white-space: pre-wrap; }
  .errors {
    padding: var(--sp-2) var(--sp-3);
    border-inline-start: 2px solid var(--st-issue);
    background: var(--st-issue-bg);
    color: var(--ink-hi);
  }
  .errors ul { margin: var(--sp-1) 0 0; padding-inline-start: var(--sp-5); }
  ul.errors { margin: 0; padding-inline-start: var(--sp-6); }
  table { width: 100%; border-collapse: collapse; font-size: var(--fs-caption); }
  caption, th, td { padding: var(--sp-2); text-align: start; }
  caption { color: var(--ink-mid); }
  th, td { border-bottom: 1px solid var(--border-hair); vertical-align: top; overflow-wrap: anywhere; }
  td { white-space: pre-wrap; }
</style>
