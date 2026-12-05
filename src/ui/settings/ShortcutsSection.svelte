<script>
  import { tick } from 'svelte';
  import { downloadTextWithDialog } from '../../core/fs.js';
  import {
    defaultKeymap, eventToShortcut, exportKeymap, formatShortcut, importKeymap, KEYMAP_JSON_LIMIT,
    navigationShortcuts,
  } from '../../core/keymap.js';
  import { appCommands, COMMAND_SCOPE_LABELS } from '../../state/app-commands.js';
  import { settingsStore } from '../../state/settings.svelte.js';
  import Button from '../primitives/Button.svelte';

  let query = $state('');
  let recording = $state(null);
  let recorder = $state(null);
  let notice = $state(null);
  let fileInput = $state(null);

  const config = $derived(settingsStore.current.keymap);
  const keymap = $derived(appCommands.resolveKeymap(config));
  const groups = $derived.by(() => {
    const needle = query.trim().toLowerCase();
    const filtered = appCommands.list().filter((cmd) => [
      cmd.title, cmd.id, cmd.group, COMMAND_SCOPE_LABELS[cmd.scope], keymap.shortcutLabel(cmd.id), ...cmd.keywords,
    ].some((value) => value.toLowerCase().includes(needle)) ||
      keymap.errors.some((error) => error.commandIds?.includes(cmd.id)));
    return Map.groupBy(filtered, (cmd) => cmd.group);
  });

  function update(next) {
    settingsStore.updateDraft({ keymap: next });
    notice = null;
  }

  function setBinding(id, chords) {
    const overrides = { ...config.overrides };
    if (chords === undefined) delete overrides[id];
    else overrides[id] = chords;
    const next = { ...config, overrides };
    const reserved = appCommands.resolveKeymap(next).errors.find((error) =>
      error.type === 'reserved' && error.commandIds.includes(id));
    if (reserved) {
      notice = { id, message: reserved.message };
      return;
    }
    update(next);
  }

  async function startRecording(id, append, trigger) {
    notice = null;
    recording = { id, append, trigger };
    await tick();
    recorder?.focus();
  }

  function stopRecording(restoreFocus = false) {
    const trigger = recording?.trigger;
    recording = null;
    if (restoreFocus) trigger?.focus();
  }

  function record(event) {
    event.stopPropagation();
    if (!recording || event.repeat || event.isComposing || event.keyCode === 229 ||
      event.getModifierState?.('AltGraph')) return;
    const chord = eventToShortcut(event);
    if (!chord) return;
    event.preventDefault();
    const { id, append } = recording;
    stopRecording(true);
    if (chord === 'escape') return;
    if (chord === 'backspace') setBinding(id, []);
    else setBinding(id, append ? [...(keymap.bindings.get(id) || []), chord] : [chord]);
  }

  function keepBinding(id, chord) {
    const overrides = { ...config.overrides };
    const scope = appCommands.get(id).scope;
    for (const [other, chords] of keymap.bindings) {
      if (other !== id && appCommands.get(other).scope === scope && chords.includes(chord)) {
        overrides[other] = chords.filter((key) => key !== chord);
      }
    }
    update({ ...config, overrides });
  }

  async function readFile(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    try {
      if (file.size > KEYMAP_JSON_LIMIT) throw new Error('快捷键配置文件过大');
      const imported = importKeymap(await file.text(), appCommands.definitions());
      if (input.isConnected) update(imported);
    } catch (error) {
      notice = { message: `导入失败：${error.message}` };
    }
  }

  async function saveFile() {
    try {
      const json = exportKeymap(config, appCommands.definitions());
      await downloadTextWithDialog(json, 'galweave-keymap.json');
    } catch (error) {
      notice = { message: `导出失败：${error.message}` };
    }
  }
</script>

<section aria-label="快捷键设置">
  <div class="toolbar">
    <label class="field">搜索命令
      <input type="search" bind:value={query} placeholder="命令、作用域或组合键" />
    </label>
    <label class="field">行间导航
      <select value={config.navScheme} onchange={(event) => update({ ...config, navScheme: event.currentTarget.value })}>
        {#each ['enter', 'ctrl-enter'] as scheme (scheme)}
          {@const keys = navigationShortcuts(scheme)}
          <option value={scheme}>{keys.next} 下一行 · {keys.newline} 换行</option>
        {/each}
      </select>
    </label>
    <div class="actions">
      <Button size="sm" onclick={() => fileInput?.click()}>导入 JSON</Button>
      <Button size="sm" disabled={keymap.errors.length > 0} onclick={saveFile}>导出 JSON</Button>
      <Button size="sm" variant="ghost" onclick={() => update(defaultKeymap())}>全部恢复默认</Button>
      <input type="file" accept=".json,application/json" bind:this={fileInput} onchange={readFile} hidden />
    </div>
  </div>

  {#if notice && !notice.id}<p role="alert" class="error">{notice.message}</p>{/if}
  {#each keymap.errors.filter((error) => error.type !== 'conflict') as error (error.message)}
    <p role="alert" class="error">{error.message}</p>
  {/each}

  {#each groups as [group, commands] (group)}
    <div class="group">
      <h3>{group}</h3>
      <ul>
        {#each commands as cmd (cmd.id)}
          {@const bindings = keymap.bindings.get(cmd.id) || []}
          {@const conflicts = keymap.errors.filter((error) => error.type === 'conflict' && error.commandIds.includes(cmd.id))}
          {@const warnings = keymap.warnings.filter((warning) => warning.commandIds.includes(cmd.id))}
          <li>
            <div class="command">
              <span>{cmd.title}</span>
              <small class="scope">{COMMAND_SCOPE_LABELS[cmd.scope]}</small>
            </div>
            <div class="bindings">
              {#each bindings as chord (chord)}
                <kbd>{formatShortcut(chord)}</kbd>
              {:else}
                <span class="muted">未绑定</span>
              {/each}
            </div>
            <div class="actions">
              <Button size="sm" ariaLabel={`录制${cmd.title}的快捷键`}
                onclick={(event) => startRecording(cmd.id, false, event.currentTarget)}>改键</Button>
              {#if bindings.length && bindings.length < 16}
                <Button size="sm" ariaLabel={`为${cmd.title}增加快捷键`}
                  onclick={(event) => startRecording(cmd.id, true, event.currentTarget)}>加键</Button>
              {/if}
              <Button size="sm" variant="ghost" disabled={!bindings.length} onclick={() => setBinding(cmd.id, [])}>清空</Button>
              <Button size="sm" variant="ghost" disabled={!Object.hasOwn(config.overrides, cmd.id)}
                onclick={() => setBinding(cmd.id)}>恢复默认</Button>
            </div>
            {#if recording?.id === cmd.id}
              <input class="recorder" readonly bind:this={recorder} onkeydown={record} onblur={() => stopRecording()}
                aria-label={`录制${cmd.title}的快捷键`} value="按下组合键 · Esc 取消 · Backspace 清空" />
            {/if}
            {#if notice?.id === cmd.id}<p role="alert" class="error">{notice.message}</p>{/if}
            {#each conflicts as conflict (`${conflict.chord}:${conflict.commandIds.join(',')}`)}
              {@const other = conflict.commandIds.find((id) => id !== cmd.id)}
              <div class="actions">
                <p role="alert" class="error">{formatShortcut(conflict.chord)} 与「{appCommands.get(other)?.title}」冲突。</p>
                <Button size="sm" onclick={() => keepBinding(cmd.id, conflict.chord)}>保留此绑定并解绑冲突命令</Button>
              </div>
            {/each}
            {#each warnings as warning (`${warning.scope}:${warning.chord}`)}
              <p class="muted">{formatShortcut(warning.chord)} 在{COMMAND_SCOPE_LABELS[warning.scope]}框中{warning.type === 'navigation'
                ? '由行间导航或换行使用。'
                : `优先触发「${appCommands.get(warning.commandIds[0])?.title}」。`}</p>
            {/each}
          </li>
        {/each}
      </ul>
    </div>
  {:else}
    <p class="muted">没有匹配的命令。</p>
  {/each}
</section>

<style>
  section, .toolbar, .group, .field, ul { display: grid; gap: var(--sp-2); }
  section { gap: var(--sp-4); }
  .toolbar { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .toolbar > .actions { grid-column: 1 / -1; }
  ul { list-style: none; padding: 0; margin: 0; }
  li { display: grid; gap: var(--sp-1); padding: var(--sp-2) 0; border-bottom: 1px solid var(--border-soft); }
  h3, p { margin: 0; }
  h3 { color: var(--ink-hi); font-size: var(--fs-body); }
  .actions, .bindings, .command { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-1) var(--sp-2); }
  .muted, .error, .scope { font-size: var(--fs-caption); }
  .muted { color: var(--ink-mid); }
  .error { color: var(--st-issue); }
  .scope, kbd { border: 1px solid var(--border-soft); border-radius: var(--r-sm); padding: 0 var(--sp-1); }
  .scope { color: var(--ink-mid); }
  kbd { background: var(--surface-raised); }
  input:not([type='file']), select {
    min-width: 0;
    min-height: var(--hit-visual);
    padding: var(--sp-1) var(--sp-2);
    border: 1px solid var(--border-soft);
    border-radius: var(--r-sm);
    background: var(--surface-base);
    color: var(--ink-hi);
    font: inherit;
  }
  @media (max-width: 600px) {
    .toolbar { grid-template-columns: minmax(0, 1fr); }
  }
</style>
