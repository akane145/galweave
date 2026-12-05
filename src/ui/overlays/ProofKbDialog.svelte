<script>
  import { shortcutLabel } from '../../state/app-commands.js';
  import Dialog from '../primitives/Dialog.svelte';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
  import Segmented from '../primitives/Segmented.svelte';
  import {
    KB_PRESET_TAGS,
    KB_STATUS_LABELS,
    KB_TYPE_LABELS,
    cleanStringList,
    searchKbEntries,
  } from '../../core/proof-kb.js';
  import { platform } from '../../platform/adapter.js';
  import { workspace } from '../../state/workspace.svelte.js';
  import { confirmDialog } from '../../state/dialogs.svelte.js';
  import { toast } from '../../state/toast.svelte.js';
  import {
    closeKbManager,
    commitObsidianImportDecisions,
    deleteKbEntry,
    exportKbBackupJson,
    exportKbEntryToObsidian,
    importKbBackupJson,
    loadProofKb,
    openKbCaptureManual,
    promoteKbEntryToGlossary,
    proofKbState,
    reloadProofKb,
    saveKbDraft,
    scanObsidianCasesForImport,
    toggleKbMastered,
    updateKbEntry,
  } from '../../state/proof-kb.svelte.js';

  const isDesktop = platform.isDesktop();

  const typeTabs = [
    { id: 'all', label: '全部' },
    { id: 'case', label: KB_TYPE_LABELS.case },
    { id: 'pattern', label: KB_TYPE_LABELS.pattern },
    { id: 'pitfall', label: KB_TYPE_LABELS.pitfall },
  ];

  let query = $state('');
  let typeFilter = $state('all');
  let statusFilter = $state('all');
  let projectFilter = $state('');
  let tagFilter = $state('');
  let recentOnly = $state(false);
  let selectedId = $state('');

  // 编辑态草稿（选中条目变化时同步）
  let editTitle = $state('');
  let editType = $state('case');
  let editProject = $state('');
  let editRoute = $state('');
  let editCharacter = $state('');
  let editOriginal = $state('');
  let editBefore = $state('');
  let editAfter = $state('');
  let editNote = $state('');
  let editTriggers = $state('');
  let editAntiPattern = $state('');
  let editAntiEnabled = $state(false);
  let editTags = $state('');
  let editDirty = $state(false);
  let draftEntryId = $state('');
  let draftBaseRev = $state(0);
  let externalConflict = $state(''); // '' | 'updated' | 'deleted'
  let syncedSig = '';

  // Obsidian 三方导回预览状态
  let importPreview = $state(null); // { items, ignored, totalFiles }
  let scanningObsidian = $state(false);
  let committingImport = $state(false);
  let jsonFileInput = $state(null);
  let mdFileInput = $state(null);

  $effect(() => {
    if (workspace.kbOpen) {
      void loadProofKb();
      if (proofKbState.dialogInitialQuery) {
        query = proofKbState.dialogInitialQuery;
        proofKbState.dialogInitialQuery = '';
      }
      if (proofKbState.dialogSelectedId) {
        selectedId = proofKbState.dialogSelectedId;
        proofKbState.dialogSelectedId = '';
      }
    }
  });

  const allProjects = $derived.by(() => {
    const seen = Object.create(null);
    const out = [];
    for (const e of proofKbState.entries) {
      if (e.project && !seen[e.project]) {
        seen[e.project] = true;
        out.push(e.project);
      }
    }
    return out.sort();
  });

  const allTags = $derived.by(() => {
    const seen = Object.create(null);
    const out = [];
    for (const t of KB_PRESET_TAGS) {
      seen[t] = true;
      out.push(t);
    }
    for (const e of proofKbState.entries) {
      for (const t of e.tags || []) {
        if (t && !seen[t]) {
          seen[t] = true;
          out.push(t);
        }
      }
    }
    return out;
  });

  const filtered = $derived(
    searchKbEntries(proofKbState.entries, {
      query,
      type: typeFilter,
      status: statusFilter,
      project: projectFilter,
      tag: tagFilter,
      recentHours: recentOnly ? 24 : 0,
    }),
  );

  const selectedEntry = $derived(
    filtered.find((e) => e.id === selectedId)
    || proofKbState.entries.find((e) => e.id === selectedId)
    || filtered[0]
    || null,
  );

  function loadFormFromEntry(e) {
    if (!e) {
      draftEntryId = '';
      draftBaseRev = 0;
      editDirty = false;
      externalConflict = false;
      syncedSig = '';
      return;
    }
    draftEntryId = e.id;
    draftBaseRev = e.revision || 1;
    selectedId = e.id;
    editTitle = e.title || '';
    editType = e.type || 'case';
    editProject = e.project || '';
    editRoute = e.route || '';
    editCharacter = e.character || '';
    editOriginal = e.original || '';
    editBefore = e.before || '';
    editAfter = e.after || '';
    editNote = e.note || '';
    editTriggers = (e.triggers || []).join(', ');
    editAntiPattern = e.antiPattern || '';
    editAntiEnabled = !!e.antiPatternEnabled;
    editTags = (e.tags || []).join(', ');
    editDirty = false;
    externalConflict = '';
    syncedSig = `${e.id}:${e.revision}:${e.updatedAt}`;
  }

  $effect(() => {
    const e = selectedEntry;
    const sig = e ? `${e.id}:${e.revision}:${e.updatedAt}` : '';
    if (sig === syncedSig) return;
    // 若用户当前有未保存编辑草稿，绝不静默覆盖表单，且精确区分「被修改」与「已被删除」
    if (editDirty && draftEntryId) {
      const liveDraftTarget = proofKbState.entries.find((item) => item.id === draftEntryId);
      if (!liveDraftTarget) {
        externalConflict = 'deleted';
      } else if (liveDraftTarget.revision !== draftBaseRev) {
        externalConflict = 'updated';
      }
      return;
    }
    loadFormFromEntry(e);
  });

  async function selectEntry(nextId) {
    if (nextId === selectedId) return;
    if (editDirty) {
      const ok = await confirmDialog({
        title: '放弃未保存的译注修改？',
        message: '当前右侧表单有尚未保存的编辑，切换条目将丢弃这些改动。确定放弃吗？',
        confirmLabel: '放弃并切换',
        cancelLabel: '继续编辑',
        danger: true,
      });
      if (!ok) return;
      editDirty = false;
      externalConflict = '';
    }
    selectedId = nextId;
  }

  async function requestCloseDialog() {
    if (editDirty) {
      const ok = await confirmDialog({
        title: '关闭译注库并放弃未保存修改？',
        message: '当前条目有未保存的编辑草稿，关闭后将丢弃。确定关闭吗？',
        confirmLabel: '放弃并关闭',
        cancelLabel: '继续编辑',
        danger: true,
      });
      if (!ok) return;
      editDirty = false;
      externalConflict = '';
    }
    closeKbManager();
  }

  async function saveEdits(mode = 'normal') {
    if (!editDirty) return;
    const fields = {
      type: editType,
      title: editTitle,
      project: editProject,
      route: editRoute,
      character: editCharacter,
      original: editOriginal,
      before: editBefore,
      after: editAfter,
      note: editNote,
      triggers: cleanStringList(editTriggers, { maxItems: 12, maxLen: 60 }),
      antiPattern: editAntiPattern,
      antiPatternEnabled: Boolean(editAntiPattern.trim() && editAntiEnabled),
      tags: cleanStringList(editTags, { maxItems: 20, maxLen: 40 }),
    };
    if (mode === 'save_new') {
      const saved = await saveKbDraft({ ...fields, status: 'pending' }, { expectedRevision: null });
      if (saved) loadFormFromEntry(saved);
      return;
    }
    // 严格按 draftEntryId 查找，绝不回落到 selectedEntry 防止覆盖另一条记录
    const target = proofKbState.entries.find((e) => e.id === draftEntryId);
    if (!target) {
      externalConflict = 'deleted';
      toast.warning('原条目已被其他窗口删除，请点击「另存为新译注」保留你的草稿');
      return;
    }
    const saved = await updateKbEntry({
      ...target,
      revision: mode === 'overwrite' ? target.revision : draftBaseRev,
      ...fields,
    });
    if (saved) loadFormFromEntry(saved);
  }

  async function handleToggleMastered() {
    const target = selectedEntry;
    if (!target) return;
    if (editDirty) {
      toast.info('请先保存或放弃当前表单修改后再切换掌握状态');
      return;
    }
    const updated = await toggleKbMastered(target);
    if (updated) loadFormFromEntry(updated);
  }

  async function handleExportSingleObsidian() {
    const target = selectedEntry;
    if (!target) return;
    try {
      await exportKbEntryToObsidian(target, { downloadOnly: !isDesktop });
    } catch (e) {
      toast.error(e?.message || '导出 Obsidian 笔记失败');
    }
  }

  async function handleDelete() {
    // 确认弹窗前冻结待删除条目的 ID 与 revision，防止确认期间后台变动误删下一条
    const target = selectedEntry ? { id: selectedEntry.id, revision: selectedEntry.revision, title: selectedEntry.title } : null;
    if (!target) return;
    const ok = await confirmDialog({
      title: '删除该条译注？',
      message: `确定从本地译注库中永久删除「${target.title}」吗？（不会删除已导出到 Obsidian 的外部笔记）`,
      confirmLabel: '删除',
      cancelLabel: '取消',
      danger: true,
    });
    if (ok) {
      const deleted = await deleteKbEntry(target);
      if (deleted && draftEntryId === target.id) {
        editDirty = false;
        externalConflict = '';
      }
    }
  }

  async function handleJsonImport(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    await importKbBackupJson(await file.text());
  }

  async function handleScanDesktopObsidian() {
    scanningObsidian = true;
    try {
      const preview = await scanObsidianCasesForImport();
      if (!preview) return;
      if (!preview.items.length) {
        toast.info(
          preview.truncated
            ? `已扫描 ${preview.totalFiles} 份（已达体积/数量上限，其余未扫描），当前已扫部分暂无差异`
            : `已扫描 ${preview.totalFiles} 份笔记，本地译注库已是最新（无新增或外部改动）`,
        );
        return;
      }
      importPreview = preview;
    } catch (e) {
      toast.error(e?.message || '扫描 Obsidian 案例目录失败');
    } finally {
      scanningObsidian = false;
    }
  }

  async function handlePickMdFiles(event) {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []).filter((f) => /\.md$/i.test(f.name));
    input.value = '';
    if (!files.length) return;
    scanningObsidian = true;
    try {
      const loaded = await Promise.all(files.map(async (f) => ({ filename: f.name, content: await f.text() })));
      const preview = await scanObsidianCasesForImport(loaded);
      if (!preview?.items.length) {
        toast.info('所选 Markdown 中没有可导入的新增或变动 `galnote: 1` 经验卡');
        return;
      }
      importPreview = preview;
    } finally {
      scanningObsidian = false;
    }
  }

  async function commitObsidianPreview() {
    if (!importPreview || committingImport) return;
    committingImport = true;
    try {
      const res = await commitObsidianImportDecisions(importPreview.items);
      if (res?.ok) importPreview = null;
    } finally {
      committingImport = false;
    }
  }

  function stateLabel(state) {
    if (state === 'new') return '新增案例';
    if (state === 'external_only') return '外部已更新';
    if (state === 'conflict') return '两端均改动（冲突）';
    return '同 ID 无基线差异';
  }
</script>

<Dialog
  open={workspace.kbOpen}
  title="校对译注库"
  description={`共 ${proofKbState.entries.length} 条积累 · ${proofKbState.dbPath || '本地存储'}`}
  width={900}
  onclose={() => void requestCloseDialog()}
>
  <div class="kb-shell">
    <div class="kb-toolbar">
      <div class="search-wrap">
        <Icon name="search" size={14} />
        <input type="search" aria-label="搜索译注库" placeholder="搜索原文、译文、触发词、心得、标签…" bind:value={query} />
      </div>
      <Button size="sm" variant="primary" onclick={() => openKbCaptureManual('pattern')}>
        <Icon name="plus" size={14} /> 新建
      </Button>
      <Button size="sm" variant="ghost" busy={scanningObsidian} onclick={() => (isDesktop ? handleScanDesktopObsidian() : mdFileInput?.click())}>
        <Icon name="folder" size={14} /> {isDesktop ? '从 Obsidian 导回' : '导入 MD'}
      </Button>
      <Button size="sm" variant="ghost" onclick={() => jsonFileInput?.click()}>
        <Icon name="upload" size={14} /> 导入备份
      </Button>
      <Button size="sm" variant="ghost" disabled={!proofKbState.entries.length} onclick={() => void exportKbBackupJson()}>
        <Icon name="download" size={14} /> 备份 JSON
      </Button>
      <Button size="sm" variant="ghost" iconOnly ariaLabel="刷新译注库" title="刷新" onclick={() => void reloadProofKb()}>
        <Icon name="refresh-cw" size={14} />
      </Button>
      <input type="file" accept=".json" hidden bind:this={jsonFileInput} onchange={handleJsonImport} />
      <input type="file" accept=".md" multiple hidden bind:this={mdFileInput} onchange={handlePickMdFiles} />
    </div>

    <div class="kb-filters">
      <Segmented options={typeTabs} value={typeFilter} ariaLabel="译注类型筛选" onchange={(id) => (typeFilter = id)} />
      <select aria-label="按掌握状态筛选" bind:value={statusFilter}>
        <option value="all">全部状态</option>
        <option value="pending">{KB_STATUS_LABELS.pending}</option>
        <option value="mastered">{KB_STATUS_LABELS.mastered}</option>
      </select>
      {#if allProjects.length}
        <select aria-label="按作品筛选" bind:value={projectFilter}>
          <option value="">全部作品</option>
          {#each allProjects as p (p)}
            <option value={p}>{p}</option>
          {/each}
        </select>
      {/if}
      <select aria-label="按标签筛选" bind:value={tagFilter}>
        <option value="">全部标签</option>
        {#each allTags as t (t)}
          <option value={t}>{t}</option>
        {/each}
      </select>
      <button type="button" class="pill-toggle" aria-pressed={recentOnly} onclick={() => (recentOnly = !recentOnly)}>
        <Icon name="clock" size={13} /> 24h 复盘
      </button>
    </div>

    {#if importPreview}
      <section class="import-box" aria-label="Obsidian 三方对比导回预览">
        <header class="import-head">
          <strong>
            Obsidian 三方对比导回（发现 {importPreview.items.length} 条差异，跳过 {importPreview.ignored} 条
            {#if importPreview.duplicateFiles} · 含重复 UUID {importPreview.duplicateFiles} 份{/if}
            {#if importPreview.truncated} · 已达扫描体积上限{/if}）
          </strong>
          <div class="row-actions">
            <Button size="sm" variant="ghost" onclick={() => (importPreview = null)}>取消</Button>
            <Button size="sm" variant="primary" busy={committingImport} onclick={commitObsidianPreview}>应用所选决策</Button>
          </div>
        </header>
        <ul class="import-list">
          {#each importPreview.items as item (item.id)}
            <li class="import-item">
              <div class="import-meta">
                <span class="badge" class:warn={item.state === 'conflict' || item.state === 'no_baseline_diff'}>{stateLabel(item.state)}</span>
                <strong>{item.external.title}</strong>
                <select aria-label="导回策略" bind:value={item.decision}>
                  <option value="use_external">{item.local ? '采用 Obsidian 版本' : '导入本地库'}</option>
                  <option value="keep_local">跳过（保留本地）</option>
                  {#if item.local}
                    <option value="save_copy">另存为新译注卡</option>
                  {/if}
                </select>
              </div>
              <div class="import-diff">
                {#each (item.diffs || []) as d (d.key)}
                  <div>
                    <small>{d.label}</small>
                    {#if item.local}<p class="diff-old">本地：{d.local || '（空）'}</p>{/if}
                    <p>外部：{d.external || '（空）'}</p>
                  </div>
                {/each}
              </div>
            </li>
          {/each}
        </ul>
      </section>
    {/if}

    <div class="kb-body">
      <div class="kb-list-pane">
        {#if proofKbState.loading && !proofKbState.entries.length}
          <p class="empty">正在读取译注库…</p>
        {:else if !filtered.length}
          <p class="empty">
            {proofKbState.entries.length
              ? '当前筛选条件下没有匹配的译注。'
              : `译注库还是空的。${shortcutLabel('row.kbCapture') ? `在译文框按 ${shortcutLabel('row.kbCapture')}、` : ''}右键「收入译注库」，或点上方「新建」开始积累。`}
          </p>
        {:else}
          <ul class="kb-list">
            {#each filtered as item (item.id)}
              <li>
                <button
                  type="button"
                  class="kb-card"
                  aria-current={selectedEntry?.id === item.id ? 'true' : undefined}
                  onclick={() => void selectEntry(item.id)}
                >
                  <div class="card-head">
                    <span class="type-badge" data-type={item.type}>{KB_TYPE_LABELS[item.type]}</span>
                    {#if item.status === 'mastered'}
                      <span class="status-done">已掌握</span>
                    {/if}
                    {#if item.project}
                      <span class="proj">{item.project}</span>
                    {/if}
                  </div>
                  <div class="card-title">{item.title}</div>
                  {#if item.triggers?.length}
                    <div class="card-triggers" lang="ja">触发：{item.triggers.join(' / ')}</div>
                  {/if}
                  {#if item.note || item.after}
                    <div class="card-snippet">{item.note || item.after}</div>
                  {/if}
                </button>
              </li>
            {/each}
          </ul>
        {/if}
      </div>

      <div class="kb-detail-pane">
        {#if selectedEntry || (editDirty && draftEntryId)}
          {#if selectedEntry}
            <div class="detail-head">
              <div class="detail-meta">
                <span class="type-badge" data-type={selectedEntry.type}>{KB_TYPE_LABELS[selectedEntry.type]}</span>
                <span class="muted">rev.{selectedEntry.revision}</span>
                {#if selectedEntry.location}<span class="muted">{selectedEntry.location}</span>{/if}
              </div>
              <div class="row-actions">
                <Button size="sm" variant="ghost" onclick={() => void handleToggleMastered()}>
                  <Icon name="check-circle" size={14} /> {selectedEntry.status === 'mastered' ? '标为待复盘' : '标为已掌握'}
                </Button>
                <Button size="sm" variant="ghost" onclick={() => void handleExportSingleObsidian()}>
                  <Icon name="external-link" size={14} /> 导出 Obsidian
                </Button>
                <Button size="sm" variant="ghost" iconOnly ariaLabel="删除译注" title="删除译注" onclick={() => void handleDelete()}>
                  <Icon name="trash" size={14} />
                </Button>
              </div>
            </div>
          {/if}

          {#if externalConflict === 'deleted'}
            <div class="conflict-bar" role="status">
              <span>原条目已被其他窗口删除，已保留你的未保存草稿（绝不覆盖其他条目）。</span>
              <div class="row-actions">
                <Button size="sm" variant="ghost" onclick={() => loadFormFromEntry(selectedEntry)}>放弃草稿</Button>
                <Button size="sm" variant="primary" onclick={() => void saveEdits('save_new')}>另存为新译注</Button>
              </div>
            </div>
          {:else if externalConflict === 'updated'}
            <div class="conflict-bar" role="status">
              <span>该条目已在其他窗口更新，当前已保留你的未保存草稿。</span>
              <div class="row-actions">
                <Button size="sm" variant="ghost" onclick={() => loadFormFromEntry(proofKbState.entries.find((x) => x.id === draftEntryId) || selectedEntry)}>放弃草稿加载最新</Button>
                <Button size="sm" variant="primary" onclick={() => void saveEdits('overwrite')}>用当前草稿覆盖</Button>
              </div>
            </div>
          {/if}

          <div class="edit-fields" oninput={() => (editDirty = true)}>
            <div class="grid-2">
              <label>
                <span>标题</span>
                <input type="text" bind:value={editTitle} />
              </label>
              <label>
                <span>类型</span>
                <select bind:value={editType} onchange={() => (editDirty = true)}>
                  <option value="case">{KB_TYPE_LABELS.case}</option>
                  <option value="pattern">{KB_TYPE_LABELS.pattern}</option>
                  <option value="pitfall">{KB_TYPE_LABELS.pitfall}</option>
                </select>
              </label>
            </div>

            <div class="grid-3">
              <label><span>作品</span><input type="text" bind:value={editProject} /></label>
              <label><span>路线</span><input type="text" bind:value={editRoute} /></label>
              <label><span>角色</span><input type="text" bind:value={editCharacter} /></label>
            </div>

            <label>
              <span>日文原文</span>
              <textarea rows="2" lang="ja" bind:value={editOriginal}></textarea>
            </label>

            <div class="grid-2">
              <label><span>改前译文</span><textarea rows="2" bind:value={editBefore}></textarea></label>
              <label><span>采用译文 / 参考译法</span><textarea rows="2" bind:value={editAfter}></textarea></label>
            </div>

            <label>
              <span>心得与处理原则</span>
              <textarea rows="3" bind:value={editNote}></textarea>
            </label>

            <div class="grid-2">
              <label>
                <span>触发词（逗号分隔）</span>
                <input type="text" lang="ja" bind:value={editTriggers} placeholder="命中原文自动在语境页弹出" />
              </label>
              <label>
                <span>标签（逗号分隔）</span>
                <input type="text" bind:value={editTags} />
              </label>
            </div>

            {#if editType === 'pitfall'}
              <div class="anti-box">
                <label>
                  <span>易错反例词（译文出现时温和提醒）</span>
                  <input type="text" bind:value={editAntiPattern} />
                </label>
                <label class="inline-check">
                  <input type="checkbox" bind:checked={editAntiEnabled} onchange={() => (editDirty = true)} disabled={!editAntiPattern.trim()} />
                  <span>启用当前行反例提醒</span>
                </label>
              </div>
            {/if}

            {#if selectedEntry?.context}
              <details class="ctx-box">
                <summary>查看收藏时的前后文快照</summary>
                <pre>{selectedEntry.context}</pre>
              </details>
            {/if}
          </div>

          <div class="detail-foot">
            <div class="row-actions">
              {#if selectedEntry}
                <Button size="sm" variant="ghost" onclick={() => void promoteKbEntryToGlossary(selectedEntry, 'term')}>
                  <Icon name="plus" size={14} /> 转为项目术语
                </Button>
                <Button size="sm" variant="ghost" onclick={() => void promoteKbEntryToGlossary(selectedEntry, 'snippet')}>
                  <Icon name="sparkles" size={14} /> 转为快捷片段
                </Button>
              {/if}
            </div>
            {#if externalConflict === 'deleted'}
              <Button size="sm" variant="primary" disabled={!editDirty} busy={proofKbState.saving} onclick={() => void saveEdits('save_new')}>
                <Icon name="plus" size={14} /> 另存为新译注
              </Button>
            {:else}
              <Button size="sm" variant="primary" disabled={!editDirty} busy={proofKbState.saving} onclick={() => void saveEdits()}>
                <Icon name="check" size={14} /> 保存修改
              </Button>
            {/if}
          </div>
        {:else}
          <p class="empty">选择左侧一条译注即可查看与就地编辑。</p>
        {/if}
      </div>
    </div>
  </div>
</Dialog>

<style>
  .kb-shell {
    display: grid;
    gap: var(--sp-3);
    min-height: 520px;
    max-height: 76vh;
    grid-template-rows: auto auto auto minmax(0, 1fr);
    font-size: var(--fs-body);
    color: var(--ink);
  }
  .kb-toolbar,
  .kb-filters,
  .row-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--sp-2);
  }
  .search-wrap {
    flex: 1 1 200px;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 8px;
    height: var(--sp-8);
    border: 1px solid var(--border-strong);
    border-radius: var(--r-sm);
    background: var(--surface-canvas);
    color: var(--ink-dim);
  }
  .search-wrap input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: transparent;
    color: var(--ink-hi);
    font: inherit;
    outline: none;
  }
  .kb-filters select {
    height: var(--sp-7);
    padding: 0 8px;
    border: 1px solid var(--border-soft);
    border-radius: var(--r-sm);
    background: var(--surface-base);
    color: var(--ink-hi);
    font-size: var(--fs-caption);
  }
  .pill-toggle {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: var(--sp-7);
    padding: 0 10px;
    border: 1px solid var(--border-soft);
    border-radius: var(--r-pill);
    background: var(--surface-base);
    color: var(--ink-mid);
    font-size: var(--fs-caption);
    cursor: pointer;
  }
  .pill-toggle[aria-pressed='true'] {
    border-color: var(--accent-border);
    background: var(--accent-soft);
    color: var(--accent);
  }
  .import-box {
    display: grid;
    gap: var(--sp-2);
    padding: var(--sp-2) var(--sp-3);
    border: 1px solid var(--accent-border);
    border-radius: var(--r-md);
    background: var(--surface-base);
    max-height: 210px;
    overflow: auto;
  }
  .import-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: var(--sp-2);
    font-size: var(--fs-caption);
  }
  .import-list {
    margin: 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: var(--sp-2);
  }
  .import-item {
    display: grid;
    gap: 4px;
    padding-top: var(--sp-1);
    border-top: 1px solid var(--border-hair);
    font-size: var(--fs-caption);
  }
  .import-meta {
    display: flex;
    align-items: center;
    gap: var(--sp-2);
    flex-wrap: wrap;
  }
  .import-meta strong {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .import-diff {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
    gap: var(--sp-2);
  }
  .import-diff p {
    margin: 2px 0 0;
    white-space: pre-wrap;
    color: var(--ink-hi);
  }
  .import-diff .diff-old {
    color: var(--ink-dim);
  }
  .conflict-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
    padding: 6px 10px;
    border: 1px solid var(--st-issue-bd);
    border-radius: var(--r-sm);
    background: var(--st-issue-bg);
    color: var(--st-issue);
    font-size: var(--fs-caption);
  }
  .badge {
    padding: 1px 6px;
    border-radius: var(--r-xs);
    background: var(--accent-soft);
    color: var(--accent);
  }
  .badge.warn {
    background: color-mix(in srgb, var(--st-issue) 16%, transparent);
    color: var(--st-issue);
  }
  .kb-body {
    display: grid;
    grid-template-columns: minmax(240px, 310px) minmax(0, 1fr);
    gap: var(--sp-3);
    min-height: 0;
    overflow: hidden;
  }
  .kb-list-pane,
  .kb-detail-pane {
    min-height: 0;
    overflow: auto;
    border: 1px solid var(--border-hair);
    border-radius: var(--r-md);
    background: var(--surface-base);
    padding: var(--sp-2);
  }
  .kb-list {
    margin: 0;
    padding: 0;
    list-style: none;
    display: grid;
    gap: 6px;
  }
  .kb-card {
    width: 100%;
    text-align: left;
    display: grid;
    gap: 4px;
    padding: 8px 10px;
    border: 1px solid var(--border-hair);
    border-radius: var(--r-sm);
    background: var(--surface-canvas);
    color: var(--ink);
    cursor: pointer;
    font: inherit;
  }
  .kb-card[aria-current='true'] {
    border-color: var(--accent-border);
    background: var(--accent-soft);
  }
  .card-head {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-caption);
  }
  .type-badge {
    padding: 1px 6px;
    border-radius: var(--r-xs);
    font-size: var(--fs-caption);
    background: var(--surface-raised);
    color: var(--ink-mid);
  }
  .type-badge[data-type='case'] { color: var(--accent); background: var(--accent-soft); }
  .type-badge[data-type='pattern'] { color: var(--st-approved); background: color-mix(in srgb, var(--st-approved) 14%, transparent); }
  .type-badge[data-type='pitfall'] { color: var(--st-issue); background: color-mix(in srgb, var(--st-issue) 14%, transparent); }
  .status-done {
    font-size: var(--fs-caption);
    color: var(--st-approved);
  }
  .proj {
    margin-left: auto;
    color: var(--ink-dim);
    max-width: 110px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .card-title {
    font-weight: 500;
    color: var(--ink-hi);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .card-triggers {
    font-size: var(--fs-caption);
    color: var(--accent);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .card-snippet {
    font-size: var(--fs-caption);
    color: var(--ink-mid);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .kb-detail-pane {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
    padding: var(--sp-3);
  }
  .detail-head,
  .detail-foot {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--sp-2);
  }
  .detail-head {
    padding-bottom: var(--sp-2);
    border-bottom: 1px solid var(--border-hair);
  }
  .detail-foot {
    padding-top: var(--sp-2);
    border-top: 1px solid var(--border-hair);
    margin-top: auto;
  }
  .detail-meta {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-caption);
  }
  .muted {
    color: var(--ink-dim);
  }
  .edit-fields {
    display: grid;
    gap: var(--sp-2);
  }
  .edit-fields label {
    display: grid;
    gap: 3px;
    min-width: 0;
  }
  .edit-fields label > span {
    font-size: var(--fs-caption);
    color: var(--ink-mid);
  }
  .edit-fields input[type='text'],
  .edit-fields textarea,
  .edit-fields select {
    box-sizing: border-box;
    width: 100%;
    min-width: 0;
    padding: 5px 8px;
    border: 1px solid var(--border-strong);
    border-radius: var(--r-sm);
    background: var(--surface-canvas);
    color: var(--ink-hi);
    font: inherit;
    resize: vertical;
  }
  .grid-2 {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--sp-2);
  }
  .grid-3 {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--sp-2);
  }
  .anti-box {
    display: flex;
    flex-wrap: wrap;
    align-items: end;
    gap: var(--sp-3);
  }
  .anti-box > label:first-child {
    flex: 1 1 200px;
  }
  .inline-check {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--fs-caption);
    color: var(--ink-mid);
    cursor: pointer;
    height: var(--sp-8);
  }
  .inline-check input {
    margin: 0;
    accent-color: var(--accent);
  }
  .ctx-box {
    font-size: var(--fs-caption);
    color: var(--ink-mid);
  }
  .ctx-box summary {
    cursor: pointer;
  }
  .ctx-box pre {
    margin: 6px 0 0;
    padding: 8px;
    border-radius: var(--r-sm);
    background: var(--surface-canvas);
    white-space: pre-wrap;
    font-family: inherit;
    max-height: 140px;
    overflow: auto;
  }
  .empty {
    margin: 0;
    padding: var(--sp-4);
    color: var(--ink-dim);
    font-size: var(--fs-caption);
    line-height: 1.6;
  }
  @media (max-width: 720px) {
    .kb-body {
      grid-template-columns: 1fr;
    }
  }
</style>
