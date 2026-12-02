<script>
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
  import DictHtmlBody from './DictHtmlBody.svelte';
  import { favoriteKey, isFavorite } from '../../core/dict.js';
  import { platform } from '../../platform/adapter.js';
  import {
    addDictFilesBatch, addHttpDictSource, clearDictLookupHistory, describeHistorySource,
    dictState, entryPlainMeaning, groupDictResults, importDictDirectory, importDictFilesFromList,
    lookupInPanel, removeDictSource, sendDictEntryToAnki, setFloatingLookup,
    toggleDictFavorite, toggleDictSource,
  } from '../../state/dict.svelte.js';
  import { openQuickAddTerm } from '../../state/glossary.svelte.js';
  import { insertTextIntoActiveRow } from '../../state/editor.svelte.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import { workspace } from '../../state/workspace.svelte.js';
  import { toast } from '../../state/toast.svelte.js';

  let jsonInput = $state();
  let mdxInput = $state();
  let batchInput = $state();
  let dirInput = $state();
  let importing = $state('');

  const groupedResults = $derived(groupDictResults(dictState.results));

  function search(event) {
    event.preventDefault();
    if (!dictState.loading) void lookupInPanel();
  }

  async function importFiles(kind, files = []) {
    if (importing) return;
    importing = kind;
    try {
      if (platform.isDesktop()) {
        const filters = kind === 'mdx'
          ? [{ name: 'MDX 词典', extensions: ['mdx'] }]
          : kind === 'json'
            ? [{ name: 'JSON 词典', extensions: ['json'] }]
            : [{ name: '词典文件 (MDX / JSON)', extensions: ['mdx', 'json'] }];
        const picked = await platform.openFilesDialog(filters);
        if (picked?.length) await addDictFilesBatch(picked);
      } else if (files.length) {
        await addDictFilesBatch(files);
      }
    } catch (error) {
      toast.error(`无法读取词典：${error?.message || error}`);
    } finally {
      importing = '';
    }
  }

  function selectFiles(event, kind) {
    const input = event.currentTarget;
    const files = Array.from(input.files || []);
    input.value = '';
    if (files.length) void importFiles(kind, files);
  }

  async function importDirectory() {
    if (importing) return;
    importing = 'dir';
    try {
      const res = await importDictDirectory();
      if (res?.unsupported) {
        dirInput?.click();
      }
    } catch (error) {
      toast.error(`无法读取词典文件夹：${error?.message || error}`);
    } finally {
      importing = '';
    }
  }

  async function selectDirectoryFiles(event) {
    const input = event.currentTarget;
    const files = Array.from(input.files || []);
    input.value = '';
    if (!files.length || importing) return;
    importing = 'dir';
    try {
      await importDictFilesFromList(files);
    } catch (error) {
      toast.error(`无法读取词典文件夹：${error?.message || error}`);
    } finally {
      importing = '';
    }
  }

  function addHttp(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const name = String(data.get('name')).trim();
    const url = String(data.get('url')).trim();
    if (!name || !/^https?:\/\//i.test(url) || !url.includes('{word}')) {
      toast.error('请填写词典名称和含 {word} 的 HTTP(S) 地址。');
      return;
    }
    if (!addHttpDictSource({ name, url })) return;
    form.reset();
  }
</script>

<div class="panel">
  <form class="search" role="search" onsubmit={search}>
    <input type="search" aria-label="查词" placeholder="输入原词或活用形" bind:value={dictState.query} />
    <Button type="submit" variant="primary" size="sm" busy={dictState.loading}>
      <Icon name="search" size={14} /> 查词
    </Button>
  </form>
  <div class="toolbar">
    <div class="toolbar-checks">
      <label class="fuzzy"><input type="checkbox" bind:checked={dictState.fuzzy} /> 模糊匹配</label>
      <label class="fuzzy" title="关闭时划词和右键查词统一在当前右侧栏显示；开启后弹出可拖拽调整大小的悬浮窗">
        <input
          type="checkbox"
          checked={dictState.floatingLookup}
          onchange={(event) => setFloatingLookup(event.currentTarget.checked)}
        />
        悬浮窗查词
      </label>
    </div>
    <button type="button" class="pill" aria-pressed={dictState.showFavoritesOnly} onclick={() => { dictState.showFavoritesOnly = !dictState.showFavoritesOnly; }}>
      <Icon name="bookmark" size={14} /> 收藏 ({dictState.favorites.length})
    </button>
  </div>

  {#if dictState.history.length}
    <div class="recent">
      <span class="muted">最近查询</span>
      {#each dictState.history.slice(0, 10) as item (item.word)}
        <button
          type="button"
          class="pill"
          lang="ja"
          title={`${describeHistorySource(item.source)}查询 · 点击重查`}
          disabled={dictState.loading}
          onclick={() => lookupInPanel(item.word, 'history')}
        >
          {item.word}
        </button>
      {/each}
      <button type="button" class="clear-hist" title="清空查词历史（不影响收藏）" onclick={clearDictLookupHistory}>清空</button>
    </div>
  {/if}

  {#if dictState.showFavoritesOnly}
    {#each dictState.favorites as favorite (favoriteKey(favorite))}
      <article class="entry favorite">
        <button type="button" class="favorite-word" disabled={dictState.loading} onclick={() => lookupInPanel(favorite.word, 'history')}>
          <strong lang="ja">{favorite.word}</strong>
          {#if favorite.reading}<span class="muted" lang="ja">{favorite.reading}</span>{/if}
          {#if favorite.source}<span class="muted">{favorite.source}</span>{/if}
        </button>
        <Button variant="ghost" size="sm" iconOnly ariaLabel={`移除收藏：${favorite.word}`} onclick={() => toggleDictFavorite(favorite)}>
          <Icon name="x" size={14} />
        </Button>
      </article>
    {:else}
      <p class="empty">暂无收藏。查词后可在结果中收藏词条。</p>
    {/each}
  {:else if dictState.loading}
    <p class="empty" role="status">正在查词…</p>
  {:else}
    {#if dictState.deinflectInfo}
      {@const { original, baseForm, pathText } = dictState.deinflectInfo}
      <p class="notice">未直接命中「{original}」→ 已按原形「{baseForm}」显示（{pathText}）</p>
    {/if}
    {#each groupedResults as group (group.headword + '\u0000' + group.reading)}
      {@const word = group.headword || ''}
      {@const plain = entryPlainMeaning(group)}
      {@const mainSrc = group.sources[0]?.source || ''}
      {@const saved = isFavorite(dictState.favorites, { word, reading: group.reading, source: mainSrc })}
      <article class="entry">
        <header>
          <h3 lang="ja">{word}</h3>
          {#if group.reading}<span class="muted" lang="ja">{group.reading}</span>{/if}
          {#if dictState.fuzzy}<span class="fuzzy-tag">包含</span>{/if}
          {#if group.sources.length > 1}<span class="badge">{group.sources.length} 部词典</span>{/if}
        </header>
        {#each group.sources as seg, segIdx (seg.sourceId + ':' + segIdx)}
          <div class="source-seg">
            <div class="source-name">{seg.source}</div>
            {#each seg.senses as sense, sIdx (sIdx)}
              {#if sense.html}
                <DictHtmlBody
                  html={sense.html}
                  sourceId={seg.sourceId}
                  sourceName={seg.source}
                  maxHeight={320}
                  onlookup={(targetWord) => void lookupInPanel(targetWord, 'manual')}
                />
              {:else}
                <div class="plain-sense">
                  {#if sense.pos}<span class="sense-pos">{sense.pos}</span>{/if}
                  <span>{sense.gloss || sense.translation || ''}</span>
                  {#if sense.examples?.length}
                    {#each sense.examples as ex, exIdx (exIdx)}
                      <div class="sense-ex">例：{ex.src}{ex.dst ? ` → ${ex.dst}` : ''}</div>
                    {/each}
                  {/if}
                </div>
              {/if}
            {/each}
          </div>
        {/each}
        <div class="actions">
          <Button variant="ghost" size="sm" disabled={!plain || !documentsStore.active} onclick={() => {
            const snippet = String(plain || '').split(/[；;。，,\n/]/)[0]?.trim();
            if (snippet) insertTextIntoActiveRow(snippet);
          }}>插入译文</Button>
          <Button variant="ghost" size="sm" active={saved} ariaPressed={saved} onclick={() => toggleDictFavorite(group)}>
            <Icon name="bookmark" size={14} /> 收藏
          </Button>
          <Button variant="ghost" size="sm" onclick={() => openQuickAddTerm(word, plain)}>加入术语</Button>
          <Button variant="ghost" size="sm" onclick={() => sendDictEntryToAnki(group)}>Anki</Button>
        </div>
      </article>
    {:else}
      <p class="empty" role="status">{!dictState.sources.some((source) => source.enabled)
        ? '尚无启用的词典源。可在下方添加或启用。'
        : dictState.lastError
          ? dictState.lastError
          : dictState.query.trim() ? '暂无结果。试试原形或开启模糊匹配。' : '输入词语后开始查询。'}</p>
    {/each}
  {/if}

  <details class="settings">
    <summary>词典源与 Anki 设置</summary>
    <div class="settings-body">
      <section>
        <h3>词典源</h3>
        {#if dictState.sources.length}
          <ul class="sources">
            {#each dictState.sources as source (source.id)}
              <li>
                <label class="source-toggle">
                  <input type="checkbox" checked={source.enabled} onchange={() => toggleDictSource(source.id)} />
                  <span title={source.path || source.url || source.name}>{source.name}</span>
                </label>
                <div class="source-ops">
                  <span class="badge">{source.type.toUpperCase()}{source.enabled ? '' : ' · 停用'}</span>
                  <Button size="sm" variant="ghost" iconOnly ariaLabel={`移除词典：${source.name}`} onclick={() => removeDictSource(source.id)}>
                    <Icon name="x" size={14} />
                  </Button>
                </div>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="muted">还没有添加词典源。</p>
        {/if}
        <div class="actions">
          <input type="file" accept=".json,application/json" multiple hidden bind:this={jsonInput} onchange={(event) => selectFiles(event, 'json')} />
          <input type="file" accept=".mdx" multiple hidden bind:this={mdxInput} onchange={(event) => selectFiles(event, 'mdx')} />
          <input type="file" accept=".mdx,.json,application/json" multiple hidden bind:this={batchInput} onchange={(event) => selectFiles(event, 'batch')} />
          <input type="file" webkitdirectory multiple hidden bind:this={dirInput} onchange={selectDirectoryFiles} />
          <Button size="sm" busy={importing === 'dir'} disabled={!!importing} onclick={importDirectory} title="选择一个文件夹，自动扫描其中及子目录的全部 MDX / JSON 词典并配对同目录 MDD 与 CSS">
            <Icon name="folder" size={14} /> 导入文件夹
          </Button>
          <Button size="sm" variant="ghost" busy={importing === 'batch'} disabled={!!importing} onclick={() => platform.isDesktop() ? importFiles('batch') : batchInput?.click()}>批量选文件</Button>
          <Button size="sm" variant="ghost" busy={importing === 'json'} disabled={!!importing} onclick={() => platform.isDesktop() ? importFiles('json') : jsonInput?.click()}>添加 JSON</Button>
          <Button size="sm" variant="ghost" busy={importing === 'mdx'} disabled={!!importing} onclick={() => platform.isDesktop() ? importFiles('mdx') : mdxInput?.click()}>添加 MDX</Button>
        </div>
        <form class="settings-form" onsubmit={addHttp}>
          <label>HTTP 词典名称<input name="name" required /></label>
          <label>查询地址 <code>{'{word}'}</code><input name="url" type="url" placeholder={'https://example.com/?q={word}'} required /></label>
          <Button type="submit" size="sm">添加 HTTP</Button>
        </form>
      </section>
      <section>
        <h3>AnkiConnect 制卡目标</h3>
        <p class="muted">牌组：{dictState.anki.deck || '未设置'} · 模板：{dictState.anki.model || 'Basic'}</p>
        <div class="actions">
          <Button size="sm" variant="ghost" onclick={() => {
            workspace.settingsSection = 'integrations';
            workspace.settingsOpen = true;
          }}>
            <Icon name="sliders" size={14} /> 前往外部联动配置与探测
          </Button>
        </div>
      </section>
    </div>
  </details>
</div>

<style>
  .panel, .entry, .settings-body, section, .sources { display: grid; gap: var(--sp-2); min-width: 0; }
  .panel { gap: var(--sp-3); color: var(--ink); font-size: var(--fs-body); }
  .search { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: var(--sp-2); }
  input:not([type='checkbox'], [type='file']) { box-sizing: border-box; min-width: 0; width: 100%; padding: var(--sp-1) var(--sp-2); color: var(--ink-hi); background: var(--surface-base); border: 1px solid var(--border-strong); border-radius: var(--r-sm); font: inherit; }
  input::placeholder { color: var(--ink-dim); }
  input[type='checkbox'] { accent-color: var(--accent); margin: 0; }
  .toolbar, .toolbar-checks, .recent, .actions, header, .fuzzy, .pill, .sources li { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); }
  .toolbar, .sources li { justify-content: space-between; }
  .fuzzy, .muted, .notice, .empty, .badge, summary, .settings-form label { font-size: var(--fs-caption); }
  .muted, .empty, .fuzzy, .settings-form label { color: var(--ink-mid); }
  .pill, .badge { max-width: 100%; overflow-wrap: anywhere; padding: var(--sp-1) var(--sp-2); background: var(--surface-raised); border: 1px solid var(--border-soft); border-radius: var(--r-pill); color: var(--ink-mid); }
  .pill { gap: var(--sp-1); font-size: var(--fs-caption); cursor: pointer; }
  .pill[aria-pressed='true'], .pill:hover:not(:disabled), .notice { color: var(--accent); background: var(--accent-soft); border-color: var(--accent-border); }
  .pill:disabled, .favorite-word:disabled { cursor: default; }
  .notice, .entry, .empty, .settings { padding: var(--sp-3); border: 1px solid var(--border-soft); border-radius: var(--r-md); }
  .entry, .settings { background: var(--surface-panel); }
  .empty { background: var(--surface-base); }
  .notice { border-color: var(--accent-border); }
  .favorite { grid-template-columns: minmax(0, 1fr) auto; align-items: start; }
  .favorite-word { display: flex; flex-wrap: wrap; align-items: baseline; text-align: start; gap: var(--sp-1) var(--sp-2); padding: var(--sp-1); background: none; border: 0; color: var(--ink-hi); font: inherit; cursor: pointer; overflow-wrap: anywhere; }
  .favorite-word:hover:not(:disabled) { color: var(--accent); }
  h3, p, .sources { margin: 0; overflow-wrap: anywhere; }
  h3 { color: var(--ink-hi); font-size: var(--fs-body); }
  .meaning { color: var(--ink); overflow-wrap: anywhere; overflow: auto; }
  .source-seg { display: grid; gap: var(--sp-1); padding-block-start: var(--sp-1); border-block-start: 1px solid var(--border-hair); min-width: 0; }
  .source-name { font-size: var(--fs-caption); color: var(--ink-dim); font-weight: 600; }
  .plain-sense { font-size: var(--fs-body); line-height: 1.55; color: var(--ink); overflow-wrap: anywhere; }
  .sense-pos { color: var(--accent); font-size: var(--fs-caption); margin-inline-end: var(--sp-1); font-weight: 600; }
  .sense-ex { color: var(--ink-mid); font-size: var(--fs-caption); margin-inline-start: var(--sp-2); }
  .fuzzy-tag { color: var(--accent); font-size: var(--fs-caption); }
  .clear-hist { border: 0; background: transparent; color: var(--ink-dim); font-size: var(--fs-caption); cursor: pointer; padding: 0 var(--sp-1); }
  .clear-hist:hover { color: var(--st-issue); }
  summary { color: var(--ink-hi); font-weight: 600; cursor: pointer; }
  .settings-body { gap: var(--sp-4); margin-block-start: var(--sp-3); }
  .sources { list-style: none; padding: 0; }
  .sources li { padding-block: var(--sp-1); border-block-end: 1px solid var(--border-hair); }
  .source-toggle, .source-ops { display: flex; align-items: center; gap: var(--sp-2); min-width: 0; }
  .source-toggle { flex: 1 1 auto; cursor: pointer; }
  .source-toggle span { overflow-wrap: anywhere; }
  .settings-form { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: var(--sp-2); align-items: end; }
  .settings-form label { display: grid; gap: var(--sp-1); }
  .settings-form .wide { grid-column: 1 / -1; }
  .settings-form :global(button) { grid-column: 1 / -1; justify-self: end; }
  input:focus-visible, button:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
</style>
