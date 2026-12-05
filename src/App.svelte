<script>
  import { onMount, untrack } from 'svelte';
  import TopBar from './ui/shell/TopBar.svelte';
  import ProjectDrawer from './ui/shell/ProjectDrawer.svelte';
  import StartCanvas from './ui/shell/StartCanvas.svelte';
  import InspectorShell from './ui/shell/InspectorShell.svelte';
  import BottomWorkbench from './ui/shell/BottomWorkbench.svelte';
  import StatusBar from './ui/shell/StatusBar.svelte';
  import CommandPalette from './ui/shell/CommandPalette.svelte';
  import VirtualManuscript from './ui/editor/VirtualManuscript.svelte';
  import DeliveryChecklistView from './ui/views/DeliveryChecklistView.svelte';
  import QuickDictPopover from './ui/inspector/QuickDictPopover.svelte';
  import GlossaryDialogs from './ui/inspector/GlossaryDialogs.svelte';
  import SettingsModal from './ui/settings/SettingsModal.svelte';
  import FormatWizardSection from './ui/settings/FormatWizardSection.svelte';
  import HistoryDrawer from './ui/overlays/HistoryDrawer.svelte';
  import StatsDialog from './ui/overlays/StatsDialog.svelte';
  import ProofKbDialog from './ui/overlays/ProofKbDialog.svelte';
  import ProofKbCaptureDialog from './ui/overlays/ProofKbCaptureDialog.svelte';
  import RecoveryBanner from './ui/shell/RecoveryBanner.svelte';
  import ToastHost from './ui/primitives/ToastHost.svelte';
  import ContextMenu from './ui/primitives/ContextMenu.svelte';
  import SystemDialogs from './ui/primitives/SystemDialogs.svelte';
  import Button from './ui/primitives/Button.svelte';
  import Icon from './ui/primitives/Icon.svelte';
  import { documentsStore } from './state/documents.svelte.js';
  import {
    workspace, restoreWorkspaceModes, syncWorkspaceDocumentProof, toggleZenMode, workspaceModesSnapshot,
  } from './state/workspace.svelte.js';
  import { deliveryChecklistNeedsScan, refreshDeliveryChecklist } from './state/delivery.svelte.js';
  import { settingsStore } from './state/settings.svelte.js';
  import { appCommands, currentCommandContext } from './state/app-commands.js';
  import { isEditableElement } from './core/shortcut-guard.js';
  import { getActiveProjectRoot, loadRecentFiles, projectState } from './state/project.svelte.js';
  import { loadGlossaryForDoc } from './state/glossary.svelte.js';
  import { loadTmForDoc } from './state/tm.svelte.js';
  import { initDictState, closeQuickDictPopover } from './state/dict.svelte.js';
  import { setSpeakerFilter } from './state/editor.svelte.js';
  import { closeContextMenu } from './state/contextmenu.svelte.js';
  import { loadProofForDoc } from './state/proof.svelte.js';
  import { loadProofKb } from './state/proof-kb.svelte.js';
  import { refreshMtConfigState, onMtDocumentSwitch } from './state/mt.svelte.js';
  import { loadOfflineFormatRules } from './state/format-wizard.svelte.js';
  import {
    initRecoverySession,
    updateRecoverySessionDoc,
    sealRecoverySessionSync,
    sealRecoverySessionAsync,
    recordDocProgressToday,
    statsState,
  } from './state/stats.svelte.js';
  import { buildSessionSnapshot } from './core/session-resume.js';
  import {
    flushSessionSnapshot, getLastSession, loadLastSession, queueSessionSnapshot,
  } from './state/session-resume.svelte.js';
  import { toast } from './state/toast.svelte.js';
  import { choiceDialog } from './state/dialogs.svelte.js';
  import { platform } from './platform/adapter.js';
  import {
    openScriptPath,
    openDroppedFiles,
    saveAllDirtyDocuments,
    flushAllDocAutosaves,
    pickAndOpenScript,
    resumeDesktopSession,
  } from './services/document-service.js';

  const doc = $derived(documentsStore.active);
  const hasBg = $derived(!!settingsStore.current.bgDataUrl);
  let lastLoadedDocId = '';
  let workspaceRestored = false;
  let sessionReady = $state(false);
  let resuming = $state(false);

  function captureSession() {
    if (!sessionReady || resuming) return;
    void documentsStore.activeRowIndex;
    const snapshot = buildSessionSnapshot(getActiveProjectRoot(), documentsStore.list, documentsStore.activeId);
    untrack(() => queueSessionSnapshot(snapshot));
  }

  $effect(captureSession);

  function flushSession() {
    captureSession();
    flushSessionSnapshot();
  }

  async function continueLastSession() {
    const snapshot = getLastSession();
    if (!snapshot || resuming || !sessionReady || statsState.recoveryVisible || documentsStore.list.length) return;
    resuming = true;
    try {
      if (!platform.isDesktop() || !snapshot.openDocs.some((entry) => entry.path)) {
        await pickAndOpenScript();
      } else {
        const opened = await resumeDesktopSession(snapshot, () => resuming && !statsState.recoveryVisible && !projectState.loading);
        if (!opened && !documentsStore.list.length) toast.info('找不到上次打开的脚本，请重新选择文件。');
      }
    } finally {
      resuming = false;
    }
  }

  $effect(() => {
    if (!settingsStore.hydrated) return;
    if (!workspaceRestored) {
      untrack(() => restoreWorkspaceModes(settingsStore.savedWorkspaceModes));
      workspaceRestored = true;
    }
    const snapshot = workspaceModesSnapshot();
    untrack(() => settingsStore.syncWorkspaceModes(snapshot));
  });

  $effect(() => {
    if (workspace.mainView === 'delivery' && deliveryChecklistNeedsScan()) {
      untrack(() => { void refreshDeliveryChecklist(); });
    }
  });

  // 启动初始化放在 onMount 中，避免同步读取/写入响应式状态触发 $effect 循环
  onMount(() => {
    let disposed = false;
    loadLastSession();
    loadRecentFiles();
    initDictState();
    void Promise.allSettled([
      settingsStore.hydrateFromDisk(),
      loadOfflineFormatRules(),
      initRecoverySession(),
    ]).then(async () => {
      if (disposed) return;
      try {
        const snapshot = getLastSession();
        if (snapshot && platform.isDesktop() && settingsStore.autoResumeSession
          && !statsState.recoveryVisible && !documentsStore.list.length
          && !projectState.loading && !getActiveProjectRoot()) {
          await resumeDesktopSession(snapshot, () => !disposed && !statsState.recoveryVisible && !projectState.loading);
        }
      } finally {
        if (!disposed) sessionReady = true;
      }
    });
    void refreshMtConfigState();
    void loadProofKb();

    const onBeforeUnload = (e) => {
      flushSession();
      if (documentsStore.anyDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    const onPageHide = () => {
      flushSession();
      void settingsStore.flushWorkspaceModes();
      sealRecoverySessionSync();
    };
    const onWindowDragOver = (e) => {
      if (!platform.isDesktop() && e.dataTransfer?.types?.includes('Files')) {
        e.preventDefault();
      }
    };
    const onWindowDrop = (e) => {
      if (!platform.isDesktop() && e.dataTransfer?.files?.length) {
        e.preventDefault();
        void openDroppedFiles(e.dataTransfer.files);
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('dragover', onWindowDragOver);
    window.addEventListener('drop', onWindowDrop);

    let unlistenDrop = null;
    let unlistenClose = null;
    if (platform.isDesktop()) {
      import('@tauri-apps/api/event')
        .then(({ listen }) =>
          listen('galtrans-drag-drop', async (ev) => {
            const paths = Array.isArray(ev?.payload) ? ev.payload : [];
            for (const p of paths) {
              if (!p) continue;
              await openScriptPath(p);
            }
          }),
        )
        .then((fn) => {
          if (disposed) fn?.();
          else unlistenDrop = fn;
        })
        .catch(() => {});

      import('@tauri-apps/api/window')
        .then(({ getCurrentWindow }) => {
          const win = getCurrentWindow();
          return win.onCloseRequested(async (ev) => {
            ev.preventDefault();
            if (documentsStore.anyDirty) {
              const pick = await choiceDialog({
                title: '还有未保存的翻译改动',
                message: '关闭工作台前，是否先保存所有已修改的脚本？',
                choices: [
                  { id: 'save', label: '保存全部并退出', hint: '写入所有脏文档后安全关闭' },
                  { id: 'discard', label: '直接退出（不保存）', hint: '本地自动保存进度仍会保留', danger: true },
                  { id: 'cancel', label: '返回继续编辑' },
                ],
              });
              if (!pick || pick === 'cancel') return;
              if (pick === 'save') {
                const saved = await saveAllDirtyDocuments();
                if (!saved) return;
              } else {
                // 直接退出前仍刷新全部防抖中的自动保存，兑现「自动保存进度仍会保留」承诺
                await flushAllDocAutosaves();
              }
            } else {
              await flushAllDocAutosaves();
            }
            await settingsStore.flushWorkspaceModes();
            await sealRecoverySessionAsync();
            flushSession();
            await win.destroy();
          });
        })
        .then((fn) => {
          if (disposed) fn?.();
          else unlistenClose = fn;
        })
        .catch(() => {});
    }

    return () => {
      disposed = true;
      resuming = false;
      flushSessionSnapshot();
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('dragover', onWindowDragOver);
      window.removeEventListener('drop', onWindowDrop);
      unlistenDrop?.();
      unlistenClose?.();
    };
  });

  // 仅在真正切换活动文档 ID 时加载所属项目的术语表、翻译记忆与校对数据（绝不因打字或切行重复触发）
  $effect(() => {
    const id = documentsStore.activeId || '';
    if (id === lastLoadedDocId) return;
    const prevId = lastLoadedDocId;
    lastLoadedDocId = id;
    untrack(() => {
      const active = documentsStore.getActiveRaw();
      closeQuickDictPopover();
      closeContextMenu();
      setSpeakerFilter('');
      onMtDocumentSwitch(prevId, id);
      void loadGlossaryForDoc(active);
      void loadTmForDoc(active);
      void loadProofForDoc(active);
      syncWorkspaceDocumentProof(active);
      updateRecoverySessionDoc(active);
      void recordDocProgressToday(active);
    });
  });

  function onGlobalKeydown(e) {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    const ctx = { ...currentCommandContext(), editableTarget: isEditableElement(e.target) };
    if (e.key === 'Escape' && workspace.zenMode && !ctx.modalOpen) {
      e.preventDefault();
      toggleZenMode();
      return;
    }
    const cmd = appCommands.matchEvent(e, ctx);
    if (cmd) {
      e.preventDefault();
      appCommands.execute(cmd.id, ctx);
    }
  }
</script>

<svelte:window onkeydown={onGlobalKeydown} />

<a class="skip-link" href="#stage">{workspace.mainView === 'delivery' ? '跳到交付清单' : '跳到翻译稿'}</a>

<!-- 背景图层与可读性遮罩（AGENTS.md Q7） -->
<div id="bgLayer" class="bg-layer" aria-hidden="true"></div>
<div id="bgVeil" class="bg-veil" aria-hidden="true"></div>

<div class="app-shell" class:zen={workspace.zenMode} class:has-bg={hasBg}>
  {#if !workspace.zenMode}
    <TopBar />
  {/if}

  <div class="workspace-body">
    {#if !workspace.zenMode}
      <ProjectDrawer />
    {/if}

    <main id="stage" class="stage" aria-label={workspace.mainView === 'delivery' ? '交付清单' : '翻译稿舞台'}>
      <RecoveryBanner />
      {#if workspace.mainView === 'delivery'}
        <DeliveryChecklistView />
      {:else}
        {#if doc}
          <VirtualManuscript {doc} />
        {:else}
          <StartCanvas
            resumeReady={sessionReady && !statsState.recoveryVisible}
            resumeBusy={resuming}
            onresume={continueLastSession}
          />
        {/if}
      {/if}
      {#if !workspace.zenMode}
        <BottomWorkbench />
      {/if}
    </main>

    {#if !workspace.zenMode}
      <InspectorShell />
    {/if}
  </div>

  {#if !workspace.zenMode}
    <StatusBar />
  {:else}
    <div class="zen-exit">
      <Button variant="secondary" size="sm" onclick={toggleZenMode}>
        <Icon name="x" size={14} />
        <span>退出专注 (Esc)</span>
      </Button>
    </div>
  {/if}
</div>

<CommandPalette />
<ContextMenu />
<QuickDictPopover />
<GlossaryDialogs />
<HistoryDrawer />
<StatsDialog />
<ProofKbDialog />
<ProofKbCaptureDialog />
<SettingsModal>
  {#snippet formatSection()}
    <FormatWizardSection />
  {/snippet}
</SettingsModal>
<SystemDialogs />
<ToastHost />

<style>
  .skip-link {
    position: fixed;
    left: -9999px;
    top: 8px;
    z-index: 200;
    padding: 8px 14px;
    border-radius: var(--r-sm);
    background: var(--accent-fill);
    color: var(--fg-on-primary);
    text-decoration: none;
  }

  .skip-link:focus {
    left: 8px;
  }

  .bg-layer,
  .bg-veil {
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 0;
  }

  .bg-veil {
    background: var(--bg-veil-color);
  }

  .app-shell {
    position: relative;
    z-index: 1;
    display: flex;
    flex-direction: column;
    height: 100%;
    background: var(--surface-canvas);
  }

  .app-shell.has-bg {
    background: transparent;
  }

  .workspace-body {
    flex: 1;
    min-height: 0;
    display: flex;
    position: relative;
  }

  .stage {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .zen-exit {
    position: fixed;
    top: 12px;
    right: 16px;
    z-index: var(--z-popover);
    opacity: 0.4;
    transition: opacity var(--dur-base) var(--ease-out);
  }

  .zen-exit:hover {
    opacity: 1;
  }
</style>
