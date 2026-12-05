<script>
  import { onMount } from 'svelte';
  import { decodeBrowserBytes } from '../../core/fs.js';
  import { extractCorpusEntries } from '../../core/corpus-ref.js';
  import {
    clearCorpus, corpusState, importCorpusTexts, loadCorpus, removeCorpusSource, runCorpusSearch,
  } from '../../state/corpus.svelte.js';
  import { confirmDialog } from '../../state/dialogs.svelte.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import { insertTextIntoActiveRow } from '../../state/editor.svelte.js';
  import { toast } from '../../state/toast.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';

  let fileInput = $state(null);
  let query = $state('');
  let reading = $state(false);
  let importEncoding = $state('auto');
  const activeRow = $derived(documentsStore.active?.paras[documentsStore.activeRowIndex]);
  const activeSource = $derived(activeRow?.content || activeRow?.name || '');
  const busy = $derived(reading || corpusState.importing);

  onMount(() => {
    loadCorpus();
    query = corpusState.query;
  });

  function submitSearch(event) {
    event.preventDefault();
    runCorpusSearch(query);
  }

  function searchActiveRow() {
    query = activeSource;
    runCorpusSearch(query);
  }

  async function importFiles(event) {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (busy || !files.length) return;
    reading = true;
    try {
      const reads = await Promise.allSettled(files.map(async (file) => {
        const buf = await file.arrayBuffer();
        if (importEncoding !== 'auto') {
          const content = new TextDecoder(importEncoding, { fatal: true }).decode(buf);
          return { name: file.name, content, encoding: importEncoding };
        }
        const { content, lossy, encoding } = decodeBrowserBytes(buf);
        if (lossy) throw new Error('无法识别文件编码，请手动选择编码后重试');
        return { name: file.name, content, encoding: encoding || 'auto' };
      }));
      const readable = reads.flatMap((read) => read.status === 'fulfilled' ? [read.value] : []);
      if (readable.length < files.length) toast.warning('无法按所选编码无损读取 ' + (files.length - readable.length) + ' 个脚本');
      if (!readable.length) return;
      const previewPairs = readable.flatMap((f) => extractCorpusEntries(f.content, f.name)).slice(0, 2);
      if (previewPairs.length) {
        const sampleLines = previewPairs
          .map((p, i) => `${i + 1}. 原：${p.src.slice(0, 40)}\n   译：${p.dst.slice(0, 40)}`)
          .join('\n');
        const confirmed = await confirmDialog({
          title: '确认解码预览并导入语料',
          message: `已解码 ${readable.length} 个文件（编码：${importEncoding === 'auto' ? '自动检测' : importEncoding.toUpperCase()}），样例预览：\n\n${sampleLines}\n\n若出现乱码请点击取消并手动切换编码。`,
          confirmLabel: '确认导入',
          cancelLabel: '取消',
        });
        if (!confirmed) return;
      }
      const summary = importCorpusTexts(readable);
      if (!summary) return;
      const { added, skipped, truncated, emptyFiles } = summary;
      const details = [
        '新增 ' + added + ' 条',
        skipped ? '重复 ' + skipped + ' 条' : '',
        truncated ? '超出容量 ' + truncated + ' 条' : '',
        emptyFiles ? emptyFiles + ' 个文件未找到有效译文' : '',
      ].filter(Boolean).join(' · ');
      if (added) toast.success(details);
      else toast.info(details);
    } catch {
      toast.error('无法导入历史语料');
    } finally {
      reading = false;
    }
  }

  async function confirmClear() {
    const confirmed = await confirmDialog({
      title: '清空历史语料？',
      message: '将删除本机历史语料库中的所有来源和条目。',
      confirmLabel: '清空',
      danger: true,
    });
    if (confirmed) clearCorpus();
  }

  function insertReference(text) {
    if (!insertTextIntoActiveRow(text, documentsStore.activeId)) {
      toast.info('请先选中可编辑的译文行');
    }
  }
</script>

<section class="tab" aria-label="历史语料">
  <form class="toolbar" onsubmit={submitSearch}>
    <input type="search" aria-label="搜索历史语料" placeholder="搜索历史语料" bind:value={query} />
    <Button size="sm" variant="primary" type="submit">
      <Icon name="search" size={14} /> 搜索
    </Button>
    <Button size="sm" onclick={searchActiveRow} disabled={!activeSource.trim()}>搜当前行原文</Button>
    <select class="enc-select" aria-label="旧作导入编码" title="旧作导入编码（遇到 EUC-JP/GBK 可手动指定）" bind:value={importEncoding} disabled={busy}>
      <option value="auto">自动编码</option>
      <option value="utf-8">UTF-8</option>
      <option value="shift-jis">Shift-JIS</option>
      <option value="euc-jp">EUC-JP</option>
      <option value="utf-16le">UTF-16 LE</option>
      <option value="gbk">GBK</option>
    </select>
    <Button size="sm" onclick={() => fileInput?.click()} busy={busy}>
      <Icon name="upload" size={14} /> 导入旧作脚本…
    </Button>
    <input type="file" multiple accept=".txt,.ks,.json,.scn,.scr,.dat,.rpy" hidden bind:this={fileInput} onchange={importFiles} />
    <Button size="sm" variant="ghost" onclick={confirmClear} disabled={busy || !corpusState.entries.length}>清空</Button>
  </form>

  {#if corpusState.sources.length}
    <ul class="sources" aria-label="语料来源">
      {#each corpusState.sources as { sourceName, count } (sourceName)}
        <li class="source-chip">
          <span title={sourceName}>{sourceName} · {count} 条</span>
          <Button size="sm" variant="ghost" iconOnly ariaLabel={'移除语料来源 ' + sourceName} title="移除来源"
            disabled={busy} onclick={() => removeCorpusSource(sourceName)}>
            <Icon name="x" size={14} />
          </Button>
        </li>
      {/each}
    </ul>
  {/if}

  <p class="status" role="status">
    共 <strong>{corpusState.entries.length}</strong> 条语料
    {#if busy} · 正在导入…
    {:else if corpusState.query.trim()} · 显示 {corpusState.results.length} 条结果
    {/if}
  </p>

  <div class="results">
    {#if !corpusState.entries.length && !busy}
      <p class="empty">导入含有译文的旧作脚本，即可搜索参考译文。</p>
    {:else if corpusState.query.trim() && !corpusState.results.length}
      <p class="empty">没有找到匹配的语料。</p>
    {/if}
    <ul>
      {#each corpusState.results as item (item)}
        <li class="result">
          <header>
            <strong class="filename" title={item.sourceName}>{item.sourceName}</strong>
            <span class="tag">
              {item.matchType === 'exact' ? '精确' : item.matchType === 'substring' ? '包含' : '相似 ' + Math.round(item.score * 100) + '%'}
            </span>
          </header>
          <div class="pair">
            <span class="orig" lang="ja">{item.speaker ? item.speaker + '　' : ''}{item.src}</span>
            <span class="trans">{item.dst}</span>
            <Button size="sm" onclick={() => insertReference(item.dst)} disabled={!activeRow || activeRow.isName}>插入光标处</Button>
          </div>
        </li>
      {/each}
    </ul>
  </div>
</section>

<style>
  .tab { display: flex; flex-direction: column; height: 100%; min-height: 0; min-width: 0; color: var(--ink-hi); font-size: var(--fs-caption); }
  .toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); flex: none; }
  input[type='search'] { flex: 1 1 12ch; min-width: 12ch; height: var(--sp-8); padding: 0 var(--sp-2); border: 1px solid var(--border-soft); border-radius: var(--r-sm); background: var(--surface-base); color: var(--ink-hi); font: inherit; }
  .enc-select { height: var(--sp-8); padding: 0 var(--sp-2); border: 1px solid var(--border-soft); border-radius: var(--r-sm); background: var(--surface-base); color: var(--ink-hi); font: inherit; }
  input::placeholder { color: var(--ink-dim); }
  ul { margin: 0; padding: 0; list-style: none; }
  .sources { display: flex; flex: none; gap: var(--sp-2); overflow-x: auto; padding: var(--sp-1) 0; }
  .source-chip { display: flex; flex: none; align-items: center; max-width: min(32ch, 100%); padding-inline-start: var(--sp-2); border: 1px solid var(--border-soft); border-radius: var(--r-pill); background: var(--surface-base); color: var(--ink-mid); }
  .source-chip span, .filename { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .status, .empty { margin: 0; padding: var(--sp-2) 0; color: var(--ink-mid); }
  .status strong { color: var(--ink-hi); }
  .results { flex: 1; min-height: 0; overflow: auto; }
  .result + .result { margin-top: var(--sp-2); }
  header { display: flex; align-items: center; gap: var(--sp-2); padding: var(--sp-1) var(--sp-2); background: var(--surface-raised); border-bottom: 1px solid var(--border-soft); }
  .tag { flex: none; padding-inline: var(--sp-1); border-radius: var(--r-xs); background: var(--accent-soft); color: var(--accent); }
  .pair { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; align-items: start; gap: var(--sp-2); min-height: var(--sp-8); padding: var(--sp-1) var(--sp-2); border-bottom: 1px solid var(--border-hair); }
  .orig, .trans { white-space: pre-wrap; overflow-wrap: anywhere; }
  .orig { color: var(--ink-orig); font-family: var(--font-orig); }
  .trans { color: var(--ink-trans); font-family: var(--font-trans); }
</style>
