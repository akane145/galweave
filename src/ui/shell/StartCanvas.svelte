<script>
  import Icon from '../primitives/Icon.svelte';
  import Button from '../primitives/Button.svelte';
  import { documentsStore } from '../../state/documents.svelte.js';
  import { describeResumeTarget } from '../../core/session-resume.js';
  import { platform } from '../../platform/adapter.js';
  import { projectState } from '../../state/project.svelte.js';
  import { getLastSession } from '../../state/session-resume.svelte.js';
  import { appCommands, currentCommandContext } from '../../state/app-commands.js';
  import { openDroppedFiles, openScriptPath } from '../../services/document-service.js';
  import { toast } from '../../state/toast.svelte.js';

  let { resumeReady = false, resumeBusy = false, onresume } = $props();
  let dragging = $state(false);
  const resumeTarget = $derived(resumeReady && !documentsStore.list.length
    ? describeResumeTarget(getLastSession())
    : null);
  const isDesktop = platform.isDesktop();

  function loadDemoScript() {
    documentsStore.open({
      name: 'prologue_demo.ks',
      sourceEncoding: 'shift-jis',
      paras: [
        {
          id: '0001',
          name: '桐吾',
          nameTr: '桐吾',
          orig: '「この物語を、もう一度[r]やり直せるなら。」',
          content: '「この物語を、もう一度[r]やり直せるなら。」',
          translation: '如果能把这个故事，重新来过一次的话。',
          brackets: true,
          isName: false,
          src: 'human',
          pr: { status: 'approved', annotations: [] },
        },
        {
          id: '0002',
          name: '真白',
          nameTr: '真白',
          orig: '「ねえ、そんなに難しい顔しないでよ。」',
          content: '「ねえ、そんなに難しい顔しないでよ。」',
          translation: '呐，别露出那么凝重的表情嘛。',
          brackets: true,
          isName: false,
          src: 'mt',
          pr: { status: 'pending', annotations: [] },
        },
        {
          id: '0003',
          name: '',
          nameTr: '',
          orig: '夜風が校舎の窓辺を静かに通り抜けていった。',
          content: '夜風が校舎の窓辺を静かに通り抜けていった。',
          translation: '',
          brackets: false,
          isName: false,
          src: '',
          pr: { status: 'pending', annotations: [] },
        },
      ],
    });
    toast.success('已载入演示台本 prologue_demo.ks');
  }
</script>

<section
  class="start-canvas"
  class:is-dragging={dragging}
  aria-label="欢迎开始页"
  ondragover={(e) => {
    e.preventDefault();
    dragging = true;
  }}
  ondragleave={() => (dragging = false)}
  ondrop={async (e) => {
    e.preventDefault();
    e.stopPropagation();
    dragging = false;
    if (e.dataTransfer?.files?.length) {
      await openDroppedFiles(e.dataTransfer.files);
    }
  }}
>
  <div class="start-inner">
    <header class="hero">
      <div class="hero-eyebrow">
        <span class="speaker-bar" aria-hidden="true"></span>
        <span>Galweave · 视觉小说翻译工作台</span>
      </div>
      <h1>从一句对白开始，安静进入故事。</h1>
      <p>
        格式识别、编码守卫与引擎控制符保护均在底层静默完成；这里只留给台本、语境与译文推敲。
      </p>
    </header>

    <div class="grid">
      <div class="actions-col">
        {#if resumeTarget}
          <div class="resume-card">
            <div class="entry-copy">
              <strong>继续上次工作</strong>
              <span>{resumeTarget.title}</span>
              {#if isDesktop && resumeTarget.subtitle}
                <small>{resumeTarget.subtitle}</small>
              {:else if !isDesktop}
                <small>请选择同名脚本以回到上次的停笔行</small>
              {/if}
            </div>
            <Button size="sm" busy={resumeBusy} onclick={onresume}>继续</Button>
          </div>
        {/if}
        <button
          type="button"
          class="entry-card primary"
          onclick={() => appCommands.execute('file.open', currentCommandContext())}
        >
          <span class="entry-icon"><Icon name="file-text" size={20} /></span>
          <span class="entry-copy">
            <strong>打开脚本文件</strong>
            <small>支持 .txt / .ks，或直接将脚本拖进窗口</small>
          </span>
          <Icon name="arrow-right" size={16} />
        </button>

        <button
          type="button"
          class="entry-card"
          onclick={() => appCommands.execute('file.openFolder', currentCommandContext())}
        >
          <span class="entry-icon"><Icon name="folder" size={20} /></span>
          <span class="entry-copy">
            <strong>打开项目文件夹</strong>
            <small>共享项目术语表、翻译记忆与跨文件查重</small>
          </span>
          <Icon name="arrow-right" size={16} />
        </button>

        <button
          type="button"
          class="entry-card"
          onclick={() => appCommands.execute('file.importRecordPack', currentCommandContext())}
        >
          <span class="entry-icon"><Icon name="package" size={20} /></span>
          <span class="entry-copy">
            <strong>导入跨设备记录包</strong>
            <small>载入 .galweave.json 在独立隔离空间继续翻译</small>
          </span>
          <Icon name="arrow-right" size={16} />
        </button>
      </div>

      <aside class="recent-col">
        <div class="recent-head">
          <span>最近与演示</span>
          <kbd class="tabular">Ctrl K</kbd>
        </div>
        <div class="recent-empty">
          {#if projectState.recentFiles.length > 0}
            <ul class="recent-list">
              {#each projectState.recentFiles.slice(0, 5) as rf (rf.path || rf.name)}
                <li>
                  <button
                    type="button"
                    class="recent-item"
                    disabled={!rf.path}
                    title={rf.path || '浏览器端需重新选择文件'}
                    onclick={() => rf.path && openScriptPath(rf.path)}
                  >
                    <Icon name="file-text" size={14} />
                    <span>{rf.name}</span>
                  </button>
                </li>
              {/each}
            </ul>
          {:else}
            <p>暂无最近打开的脚本记录。</p>
            <p class="sub">可以先载入内置演示台本，体验虚拟滚动、控制符芯片、双口径容量表与三主题。</p>
          {/if}
          <Button variant="secondary" size="sm" onclick={loadDemoScript}>
            <Icon name="book-open" size={14} />
            <span>载入演示台本</span>
          </Button>
        </div>
      </aside>
    </div>
  </div>
</section>

<style>
  .start-canvas {
    flex: 1;
    min-height: 0;
    overflow: auto;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--sp-8);
    transition: background var(--dur-base) var(--ease-out);
  }

  .start-canvas.is-dragging {
    background: var(--accent-soft);
    box-shadow: inset 0 0 0 2px var(--accent-border);
  }

  .start-inner {
    width: 100%;
    max-width: 780px;
    display: flex;
    flex-direction: column;
    gap: var(--sp-6);
  }

  .hero-eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: var(--fs-caption);
    color: var(--ink-speaker);
    font-weight: 500;
    margin-bottom: var(--sp-2);
  }

  .speaker-bar {
    width: 14px;
    height: 2px;
    border-radius: 2px;
    background: var(--ink-speaker);
  }

  .hero h1 {
    margin: 0;
    font-size: var(--fs-h1);
    font-weight: 600;
    line-height: 1.25;
    color: var(--ink-hi);
    letter-spacing: -0.01em;
  }

  .hero p {
    margin: var(--sp-2) 0 0;
    max-width: 580px;
    font-size: var(--fs-lead);
    color: var(--ink-mid);
    line-height: 1.6;
  }

  .grid {
    display: grid;
    grid-template-columns: 1.35fr 1fr;
    gap: var(--sp-5);
    align-items: start;
  }

  @media (max-width: 860px) {
    .grid {
      grid-template-columns: 1fr;
    }
  }

  .actions-col {
    display: flex;
    flex-direction: column;
    gap: var(--sp-2);
  }

  .entry-card {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    width: 100%;
    padding: 14px 16px;
    border-radius: var(--r-md);
    border: 1px solid var(--border-soft);
    background: var(--surface-panel);
    color: var(--ink);
    text-align: left;
    cursor: pointer;
    font-family: var(--font-ui);
    transition: border-color var(--dur-fast) var(--ease-out),
      background var(--dur-fast) var(--ease-out);
  }

  .entry-card:hover {
    border-color: var(--border-strong);
    background: var(--surface-raised);
  }

  .entry-card.primary {
    border-color: var(--accent-border);
  }

  .entry-card.primary:hover {
    border-color: var(--accent);
  }

  .resume-card {
    display: flex;
    align-items: center;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--sp-4);
    border: 1px solid var(--accent-border);
    border-radius: var(--r-md);
    background: var(--surface-panel);
  }

  .resume-card .entry-copy {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .resume-card .entry-copy > span {
    color: var(--ink);
    font-size: var(--fs-body);
  }

  .entry-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 36px;
    height: 36px;
    border-radius: var(--r-sm);
    background: var(--surface-raised);
    color: var(--accent);
    flex-shrink: 0;
  }

  .entry-copy {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .entry-copy strong {
    font-size: var(--fs-body);
    font-weight: 600;
    color: var(--ink-hi);
  }

  .entry-copy small {
    font-size: var(--fs-caption);
    color: var(--ink-mid);
  }

  .recent-col {
    padding: var(--sp-4);
    border-radius: var(--r-md);
    border: 1px solid var(--border-hair);
    background: var(--surface-base);
  }

  .recent-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: var(--fs-caption);
    font-weight: 600;
    color: var(--ink-mid);
    margin-bottom: var(--sp-3);
  }

  .recent-head kbd {
    padding: 1px 6px;
    border-radius: var(--r-xs);
    background: var(--surface-raised);
    border: 1px solid var(--border-hair);
    color: var(--ink-mid);
  }

  .recent-empty p {
    margin: 0 0 var(--sp-2);
    font-size: var(--fs-caption);
    color: var(--ink-mid);
  }

  .recent-empty .sub {
    color: var(--ink-dim);
    margin-bottom: var(--sp-3);
  }

  .recent-list {
    list-style: none;
    margin: 0 0 var(--sp-3);
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .recent-item {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 7px;
    padding: 6px 8px;
    border: 0;
    border-radius: var(--r-xs);
    background: transparent;
    color: var(--ink);
    font-family: var(--font-ui);
    font-size: var(--fs-caption);
    text-align: left;
    cursor: pointer;
  }

  .recent-item:hover:not(:disabled) {
    background: var(--ov-hover);
    color: var(--ink-hi);
  }

  .recent-item:disabled {
    opacity: 0.55;
    cursor: default;
  }
</style>
