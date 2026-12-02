<script>
  import { onMount } from 'svelte';
  import TopBar from './ui/shell/TopBar.svelte';
  import ProjectDrawer from './ui/shell/ProjectDrawer.svelte';
  import StartCanvas from './ui/shell/StartCanvas.svelte';
  import InspectorShell from './ui/shell/InspectorShell.svelte';
  import BottomWorkbench from './ui/shell/BottomWorkbench.svelte';
  import StatusBar from './ui/shell/StatusBar.svelte';
  import CommandPalette from './ui/shell/CommandPalette.svelte';
  import VirtualManuscript from './ui/editor/VirtualManuscript.svelte';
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
  import { workspace, toggleZenMode } from './state/workspace.svelte.js';
  import { settingsStore } from './state/settings.svelte.js';
  import { appCommands, currentCommandContext } from './state/app-commands.js';
  import { loadRecentFiles } from './state/project.svelte.js';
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
  } from './state/stats.svelte.js';
  import { choiceDialog } from './state/dialogs.svelte.js';
  import { platform } from './platform/adapter.js';
  import {
    openScriptPath,
    openDroppedFiles,
    saveAllDirtyDocuments,
    flushAllDocAutosaves,
  } from './services/document-service.js';

  const doc = $derived(documentsStore.active);
  const hasBg = $derived(!!settingsStore.current.bgDataUrl);
  let lastLoadedDocId = '';

  // 启动初始化放在 onMount 中，避免同步读取/写入响应式状态触发 $effect 循环
  onMount(() => {
    let disposed = false;
    loadRecentFiles();
    initDictState();
    void settingsStore.hydrateFromDisk();
    void loadOfflineFormatRules();
    void initRecoverySession();
    void refreshMtConfigState();
    void loadProofKb();

    const onBeforeUnload = (e) => {
      if (documentsStore.anyDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    const onPageHide = () => {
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
            await sealRecoverySessionAsync();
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
    const active = documentsStore.getActiveRaw();
    closeQuickDictPopover();
    closeContextMenu();
    setSpeakerFilter('');
    onMtDocumentSwitch(prevId, id);
    void loadGlossaryForDoc(active);
    void loadTmForDoc(active);
    void loadProofForDoc(active);
    updateRecoverySessionDoc(active);
    void recordDocProgressToday(active);
  });

  function onGlobalKeydown(e) {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape' && workspace.zenMode) {
      e.preventDefault();
      toggleZenMode();
      return;
    }
    const ctx = currentCommandContext();
    const cmd = appCommands.matchEvent(e, ctx);
    if (cmd) {
      e.preventDefault();
      appCommands.execute(cmd.id, ctx);
    }
  }
</script>

<svelte:window onkeydown={onGlobalKeydown} />

<a class="skip-link" href="#stage">跳到翻译稿</a>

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

    <main id="stage" class="stage" aria-label="翻译稿舞台">
      <RecoveryBanner />
      {#if !doc}
        <StartCanvas />
      {:else}
        <VirtualManuscript {doc} />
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
