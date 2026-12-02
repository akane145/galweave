<script>
  import { acceptRecoveryBanner, dismissRecoveryBanner, statsState } from '../../state/stats.svelte.js';
  import Button from '../primitives/Button.svelte';
  import Icon from '../primitives/Icon.svelte';
</script>

{#if statsState.recoveryVisible && statsState.recoveryInfo}
  <div class="banner" role="status">
    <span class="indicator"><Icon name="alert-triangle" size={18} /></span>
    <div class="message">
      <strong>{statsState.recoveryInfo.title}</strong>
      <p>{statsState.recoveryInfo.message.split('\n\n')[0]} 可恢复上次自动保存的翻译进度。</p>
    </div>
    <div class="actions">
      <Button size="sm" variant="primary" onclick={acceptRecoveryBanner}>恢复进度</Button>
      <Button size="sm" variant="ghost" onclick={dismissRecoveryBanner}>忽略</Button>
    </div>
  </div>
{/if}

<style>
  .banner {
    display: flex;
    align-items: flex-start;
    flex-wrap: wrap;
    gap: var(--sp-3);
    padding: var(--sp-3) var(--sp-4);
    border-block-end: 1px solid var(--st-pending-bd);
    background: var(--st-pending-bg);
    color: var(--ink-hi);
  }
  .indicator { color: var(--st-pending); }
  .message { flex: 1 1 200px; overflow-wrap: anywhere; }
  p { margin: var(--sp-1) 0 0; color: var(--ink-mid); font-size: var(--fs-caption); }
  .actions { display: flex; flex-wrap: wrap; gap: var(--sp-2); }
</style>
