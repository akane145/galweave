<script>
  import Dialog from './Dialog.svelte';
  import Button from './Button.svelte';
  import { dialogState, resolveDialog, closeDialog } from '../../state/dialogs.svelte.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import { platform } from '../../platform/adapter.js';
  import {
    ENCODINGS,
    effectiveSourceEncoding,
    encodingLabel,
    writeEncodingOptions,
    encodingWarning,
    looksChinese,
    normalizeEncoding,
  } from '../../core/encoding.js';
  import { canExportOriginalCopy } from '../../services/document-codec.js';
  import { EXPORT_FORMATS } from '../../core/exporter.js';
  import { redecodeActiveDocument, exportActiveDocument } from '../../services/document-service.js';
  import { runPreflightChecks } from '../../state/proof.svelte.js';
  import { toast } from '../../state/toast.svelte.js';

  const doc = $derived.by(() => {
    void documentsStore.listVersion;
    void documentsStore.contentVersion;
    return documentsStore.active;
  });
  const isDesktop = $derived(platform.isDesktop());
  const writeOpts = $derived(writeEncodingOptions(isDesktop));
  let selectedExport = $state('original');

  const preflight = $derived.by(() => {
    if (dialogState.mode !== 'export' || !doc) return null;
    return runPreflightChecks(doc);
  });

  $effect(() => {
    if (dialogState.mode === 'export' && !canExportOriginalCopy(doc) && selectedExport === 'original') {
      selectedExport = 'bilingual';
    }
  });

  const docHasChinese = $derived.by(() => {
    void documentsStore.contentVersion;
    if (!doc?.paras?.length) return false;
    const sample = doc.paras
      .slice(0, 80)
      .map((p) => p.translation || '')
      .join('');
    return looksChinese(sample);
  });

  const effectiveSrcEnc = $derived.by(() => {
    void documentsStore.listVersion;
    if (!doc) return 'utf-8';
    return effectiveSourceEncoding(doc.sourceEncoding, doc.sourceBom);
  });

  const currentWriteEnc = $derived.by(() => {
    void documentsStore.listVersion;
    if (!doc) return 'utf-8';
    return normalizeEncoding(doc.writeEncoding || effectiveSrcEnc);
  });

  const encWarn = $derived.by(() => {
    if (!doc) return '';
    if (currentWriteEnc === 'utf-8-bom' && effectiveSrcEnc === 'utf-8-bom') return '';
    return encodingWarning(currentWriteEnc, docHasChinese) || '';
  });

  function setWriteEncoding(enc) {
    if (!doc) return;
    doc.writeEncoding = normalizeEncoding(enc);
    documentsStore.notifyMeta();
    toast.info(`已将写出编码设为 ${doc.writeEncoding.toUpperCase()}`);
  }
</script>

<!-- 确认对话框 -->
<Dialog
  open={dialogState.mode === 'confirm'}
  title={dialogState.title}
  width={440}
  onclose={closeDialog}
>
  <p class="msg">{dialogState.message}</p>
  {#snippet footer()}
    <Button
      variant="ghost"
      size="sm"
      onclick={() => resolveDialog(false)}
    >
      {dialogState.cancelLabel}
    </Button>
    <Button
      variant={dialogState.danger ? 'danger' : 'primary'}
      size="sm"
      onclick={() => resolveDialog(true)}
    >
      {dialogState.confirmLabel}
    </Button>
  {/snippet}
</Dialog>

<!-- 三选一安全决策对话框（choices[0] 永远获得初始焦点，如 SAVE_AS） -->
<Dialog
  open={dialogState.mode === 'choice'}
  title={dialogState.title}
  width={500}
  closeOnScrim={false}
  onclose={closeDialog}
>
  <p class="msg">{dialogState.message}</p>
  <div class="choice-list">
    {#each dialogState.choices as c, idx (c.id)}
      <button
        type="button"
        class="choice-card"
        class:danger={c.danger}
        data-autofocus={idx === 0 ? 'true' : undefined}
        onclick={() => resolveDialog(c.id)}
      >
        <strong>{c.label}</strong>
        {#if c.hint}
          <small>{c.hint}</small>
        {/if}
      </button>
    {/each}
  </div>
</Dialog>

<!-- 编码切换与重新解码 -->
<Dialog
  open={dialogState.mode === 'encoding'}
  title="文件编码与重新解码"
  description="保存默认沿用读入编码；若译文出现乱码，可选择正确编码重新解码原文件。"
  width={500}
  onclose={closeDialog}
>
  {#if doc}
    <div class="enc-block">
      <div class="enc-sec-title">原文件读入编码：{encodingLabel(effectiveSrcEnc)}</div>
      <div class="enc-sec-title">保存写出编码</div>
      <div class="enc-grid">
        {#each writeOpts as opt (opt.id)}
          <button
            type="button"
            class="enc-chip"
            class:active={currentWriteEnc === opt.id}
            disabled={!!opt.disabled}
            title={opt.disabledReason || ''}
            onclick={() => setWriteEncoding(opt.id)}
          >
            <span>{opt.label}</span>
          </button>
        {/each}
      </div>
      {#if encWarn}
        <p class="warn-box">{encWarn}</p>
      {/if}

      {#if isDesktop && doc.path}
        <div class="enc-sec-title" style="margin-top: 16px;">按指定编码重新解码原文件</div>
        <div class="enc-grid">
          {#each ENCODINGS as opt (opt.id)}
            <button
              type="button"
              class="enc-chip"
              onclick={async () => {
                closeDialog();
                await redecodeActiveDocument(opt.id);
              }}
            >
              <span>按 {opt.label} 重读</span>
            </button>
          {/each}
        </div>
      {:else}
        <p class="msg" style="margin-top: 12px; color: var(--ink-mid); font-size: var(--fs-caption);">
          浏览器模式无法直接按新编码重读原始磁盘字节；若遇到乱码，请使用桌面版重新解码。
        </p>
      {/if}
    </div>
  {:else}
    <p class="msg">请先打开一个脚本文件。</p>
  {/if}
  {#snippet footer()}
    <Button variant="ghost" size="sm" onclick={closeDialog}>关闭</Button>
  {/snippet}
</Dialog>

<!-- 5 格式导出对话框 -->
<Dialog
  open={dialogState.mode === 'export'}
  title="导出译文副本"
  description="选择导出格式；单向格式（双语/纯译文/CSV/Markdown）会自动附加后缀，不会覆盖原脚本。"
  width={480}
  onclose={closeDialog}
>
  {#if preflight}
    {#if preflight.control + preflight.overflow + preflight.kana > 0}
      <p class="warn-box">
        交付前体检：发现 {preflight.control} 处控制符异常、{preflight.overflow} 行超容量上限、{preflight.kana} 处疑似假名残留。可在「校对 → 问题」定位。
      </p>
    {:else if preflight.total > 0}
      <p class="msg" style="font-size: var(--fs-caption); color: var(--ink-mid);">
        交付前体检：硬控制符与容量均合规（另有 {preflight.total} 项未译/术语/标点提示可在校对面板查看）。
      </p>
    {:else}
      <p class="msg" style="font-size: var(--fs-caption); color: var(--st-approved);">
        交付前体检：全部检查均已通过。
      </p>
    {/if}
  {/if}
  <div class="choice-list">
    {#each EXPORT_FORMATS as fmt (fmt.id)}
      {@const disabledOriginal = fmt.id === 'original' && !canExportOriginalCopy(doc)}
      <button
        type="button"
        class="choice-card"
        class:selected={selectedExport === fmt.id}
        disabled={disabledOriginal}
        title={disabledOriginal ? '当前文档存在格式歧义或未完整识别，已禁止导出原格式写回' : ''}
        onclick={() => { if (!disabledOriginal) selectedExport = fmt.id; }}
      >
        <strong>{fmt.id === 'original' && doc?.codecMeta?.kind === 'renpy' ? 'Ren’Py 译文副本（.rpy）' : fmt.label}{disabledOriginal ? '（当前不可用）' : ''}</strong>
      </button>
    {/each}
  </div>
  {#snippet footer()}
    <Button variant="ghost" size="sm" onclick={closeDialog}>取消</Button>
    <Button
      variant="primary"
      size="sm"
      onclick={async () => {
        const fmt = selectedExport;
        closeDialog();
        await exportActiveDocument(fmt);
      }}
    >
      导出
    </Button>
  {/snippet}
</Dialog>

<style>
  .msg {
    margin: 0;
    font-size: var(--fs-body);
    color: var(--ink);
    line-height: 1.65;
    white-space: pre-wrap;
  }

  .choice-list {
    margin-top: var(--sp-4);
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .choice-card {
    display: flex;
    flex-direction: column;
    gap: 3px;
    width: 100%;
    padding: 11px 14px;
    border-radius: var(--r-md);
    border: 1px solid var(--border-soft);
    background: var(--surface-panel);
    color: var(--ink-hi);
    text-align: left;
    font-family: var(--font-ui);
    cursor: pointer;
  }

  .choice-card:hover {
    background: var(--surface-raised);
    border-color: var(--border-strong);
  }

  .choice-card.selected {
    border-color: var(--accent);
    background: var(--accent-soft);
  }

  .choice-card.danger strong {
    color: var(--st-issue);
  }

  .choice-card strong {
    font-size: var(--fs-body);
    font-weight: 600;
  }

  .choice-card small {
    font-size: var(--fs-caption);
    color: var(--ink-mid);
  }

  .enc-sec-title {
    font-size: var(--fs-caption);
    font-weight: 600;
    color: var(--ink-mid);
    margin-bottom: 8px;
  }

  .enc-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .enc-chip {
    height: 30px;
    padding: 0 12px;
    border-radius: var(--r-sm);
    border: 1px solid var(--border-soft);
    background: var(--surface-panel);
    color: var(--ink);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    cursor: pointer;
  }

  .enc-chip:hover:not(:disabled) {
    background: var(--surface-raised);
    color: var(--ink-hi);
  }

  .enc-chip.active {
    background: var(--accent-soft);
    border-color: var(--accent-border);
    color: var(--accent);
    font-weight: 600;
  }

  .enc-chip:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .warn-box {
    margin: 10px 0 0;
    padding: 8px 10px;
    border-radius: var(--r-sm);
    border: 1px solid var(--st-pending-bd);
    background: var(--st-pending-bg);
    color: var(--st-pending);
    font-size: var(--fs-caption);
    line-height: 1.5;
  }
</style>
