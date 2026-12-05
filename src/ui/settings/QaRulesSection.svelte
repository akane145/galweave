<script>
  import {
    MAX_CUSTOM_NORM_LENGTH,
    MAX_CUSTOM_NORM_RULES,
    NORM_RULES,
    normalizeText,
    validateCustomRules,
  } from '../../core/textnorm.js';
  import { addProjectKanaWhitelist, loadProjectKanaWhitelist, proofState, removeProjectKanaWhitelist } from '../../state/proof.svelte.js';
  import { documentsStore } from '../../state/documents.svelte.js';
  import { settingsStore } from '../../state/settings.svelte.js';
  import { IS_NO_MT } from '../../state/app-commands.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
  import Segmented from '../primitives/Segmented.svelte';

  const encodings = [
    { id: 'utf8', label: 'UTF-8' },
    { id: 'sjis', label: 'Shift-JIS' },
  ];
  const limits = [
    { key: 'byteLimit', label: '每行字节上限', max: 4000 },
    { key: 'widthLimit', label: '每行全角字位上限', max: 200 },
    ...(IS_NO_MT ? [] : [{ key: 'mtAround', label: 'LLM 上下文邻近句数', max: 8 }]),
  ];
  let kanaWord = $state('');
  let from = $state('');
  let to = $state('');
  let ruleError = $state('');
  let sample = $state('等一下...这就走--好吧~');
  $effect(() => {
    void documentsStore.activeId;
    void loadProjectKanaWhitelist();
  });

  const prefs = $derived(settingsStore.current);
  const rules = $derived(prefs.customNormRules);
  const preview = $derived.by(() => {
    try {
      return { text: normalizeText(sample, undefined, rules), error: '' };
    } catch (error) {
      return { text: '', error: error.message };
    }
  });

  function updateLimit(event, key, max) {
    const input = event.currentTarget;
    const value = Math.min(max, Math.max(0, Math.round(input.valueAsNumber || 0)));
    input.value = String(value);
    settingsStore.updateDraft({ [key]: value });
  }

  function updateRules(next) {
    try {
      settingsStore.updateDraft({ customNormRules: validateCustomRules(next) });
      ruleError = '';
      return true;
    } catch (error) {
      ruleError = error.message;
      return false;
    }
  }

  function editRule(index, key, value) {
    return updateRules(rules.map((rule, i) => i === index ? { ...rule, [key]: value } : rule));
  }

  function editRuleText(event, index, key) {
    const input = event.currentTarget;
    if (!editRule(index, key, input.value)) input.value = rules[index][key];
  }

  async function addKanaWord(event) {
    event.preventDefault();
    const word = kanaWord;
    if (await addProjectKanaWhitelist(word) && kanaWord === word) kanaWord = '';
  }

  function addRule(event) {
    event.preventDefault();
    if (updateRules([...rules, { from, to, enabled: true }])) {
      from = '';
      to = '';
    }
  }
</script>

<div class="section">
  <div class="group">
    <h4>字节口径与容量阈值</h4>
    <div class="row">
      <span>字节编码</span>
      <Segmented options={encodings} value={prefs.byteEncoding} ariaLabel="字节编码"
        onchange={(byteEncoding) => settingsStore.updateDraft({ byteEncoding })} />
    </div>
    <div class="limits">
      {#each limits as { key, label, max } (key)}
        <label>
          {label}
          <input type="number" min="0" {max} step="1" value={prefs[key]}
            onchange={(event) => updateLimit(event, key, max)} />
        </label>
      {/each}
    </div>
    <small>
      {IS_NO_MT ? '字节与字位上限填 0 可关闭对应提示。' : '字节与字位上限填 0 可关闭对应提示。邻近句数范围为 0–8。'}
    </small>
    <label class="check">
      <input type="checkbox" checked={prefs.checkControls}
        onchange={(event) => settingsStore.updateDraft({ checkControls: event.currentTarget.checked })} />
      额外核对软断行控制符（[r] / &lt;r&gt; / \n；引擎指令与全角误输已默认保护）
    </label>
  </div>

  <div class="group">
    <h4>项目平假名白名单</h4>
    {#if proofState.kanaWhitelist.length}
      <ul class="kana-list">
        {#each proofState.kanaWhitelist as word (word)}
          <li><span lang="ja">{word}</span>
            <Button size="sm" variant="ghost" iconOnly ariaLabel={'删除白名单词 ' + word}
              onclick={() => removeProjectKanaWhitelist(word)}><Icon name="x" size={13} /></Button>
          </li>
        {/each}
      </ul>
    {/if}
    <form class="kana-form" onsubmit={addKanaWord}>
      <input bind:value={kanaWord} aria-label="平假名白名单词" placeholder="例如 っ、ぁ" lang="ja" />
      <Button size="sm" type="submit" disabled={!kanaWord.trim()}>添加</Button>
    </form>
  </div>

  <div class="group">
    <h4>内建标点规则</h4>
    <label class="check">
      <input type="checkbox" checked={prefs.autoBrackets}
        onchange={(event) => settingsStore.updateDraft({ autoBrackets: event.currentTarget.checked })} />
      自动补全对话外括号与输入时的成对括号
    </label>
    <ul class="builtins">
      {#each NORM_RULES as { id, label } (id)}
        <li>{label}</li>
      {/each}
    </ul>
    <div class="row">
      <h4>自定义标点规则</h4>
      <small>{rules.length} / {MAX_CUSTOM_NORM_RULES} 条</small>
    </div>
    {#if rules.length}
      <ol class="rules">
        {#each rules as rule, index (index)}
          <li class="rule">
            <label class="check">
              <input type="checkbox" checked={rule.enabled} aria-label={`启用规则 ${index + 1}`}
                onchange={(event) => editRule(index, 'enabled', event.currentTarget.checked)} />
              启用
            </label>
            <label>匹配文本
              <input value={rule.from} aria-label={`规则 ${index + 1} 匹配文本`} maxlength={MAX_CUSTOM_NORM_LENGTH}
                onchange={(event) => editRuleText(event, index, 'from')} />
            </label>
            <label>替换文本
              <input value={rule.to} aria-label={`规则 ${index + 1} 替换文本`} maxlength={MAX_CUSTOM_NORM_LENGTH}
                onchange={(event) => editRuleText(event, index, 'to')} />
            </label>
            <Button size="sm" variant="ghost" iconOnly ariaLabel={`删除规则 ${index + 1}`}
              onclick={() => updateRules(rules.filter((_, i) => i !== index))}>
              <Icon name="trash" size={14} />
            </Button>
          </li>
        {/each}
      </ol>
    {/if}
    <form class="rule add" onsubmit={addRule}>
      <label>新增匹配文本
        <input bind:value={from} maxlength={MAX_CUSTOM_NORM_LENGTH} disabled={rules.length >= MAX_CUSTOM_NORM_RULES} />
      </label>
      <label>新增替换文本
        <input bind:value={to} maxlength={MAX_CUSTOM_NORM_LENGTH} disabled={rules.length >= MAX_CUSTOM_NORM_RULES} />
      </label>
      <Button type="submit" size="sm" disabled={rules.length >= MAX_CUSTOM_NORM_RULES}>
        <Icon name="plus" size={14} />新增规则
      </Button>
    </form>
    {#if ruleError}<p class="error" role="alert">{ruleError}</p>{/if}
  </div>

  <div class="group">
    <h4>实时标点测试</h4>
    <label>测试译文<textarea rows="2" bind:value={sample}></textarea></label>
    <div>
      <small>规范化输出</small>
      <div class="output" class:error={preview.error} role="status">{preview.error || preview.text || '输入译文后显示结果。'}</div>
    </div>
  </div>
</div>

<style>
  .kana-list { display: flex; flex-wrap: wrap; gap: var(--sp-2); margin: 0; padding: 0; list-style: none; }
  .kana-list li {
    display: inline-flex;
    align-items: center;
    gap: var(--sp-1);
    padding-inline-start: var(--sp-2);
    border: 1px solid var(--border-soft);
    border-radius: var(--r-sm);
    overflow-wrap: anywhere;
  }
  .kana-form { display: flex; align-items: center; gap: var(--sp-2); }
  .kana-form input { min-width: 0; }
  .section, .group { display: grid; gap: var(--sp-3); }
  .group + .group { border-top: 1px solid var(--border-soft); padding-top: var(--sp-4); }
  h4, p { margin: 0; }
  h4 { color: var(--ink-hi); font-size: var(--fs-body); }
  .row, .check { display: flex; align-items: center; gap: var(--sp-2); }
  .row { justify-content: space-between; flex-wrap: wrap; }
  .limits, .rule {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    align-items: end;
    gap: var(--sp-2);
  }
  .rule { grid-template-columns: auto minmax(0, 1fr) minmax(0, 1fr) auto; }
  .rule .check { align-self: end; min-height: var(--hit-visual); }
  .add { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; align-items: end; }
  label { display: grid; gap: var(--sp-1); min-width: 0; }
  input:not([type='checkbox']), textarea {
    width: 100%;
    min-height: var(--hit-visual);
    padding: var(--sp-1) var(--sp-2);
    border: 1px solid var(--border-soft);
    border-radius: var(--r-sm);
    background: var(--surface-base);
    color: var(--ink-hi);
    font: inherit;
  }
  input[type='checkbox'] { accent-color: var(--accent); }
  textarea { resize: vertical; }
  .output { padding: var(--sp-2); background: var(--surface-base); white-space: pre-wrap; overflow-wrap: anywhere; }
  .builtins { color: var(--ink-mid); margin: 0; padding-inline-start: var(--sp-5); }
  .rules { display: grid; gap: var(--sp-2); margin: 0; padding: 0; list-style: none; }
  small { color: var(--ink-mid); font-size: var(--fs-caption); }
  .error { color: var(--st-issue); }
  @media (max-width: 560px) {
    .limits { grid-template-columns: 1fr; }
    .rule { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
</style>
