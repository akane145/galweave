<script>
  import { ICON_PATHS } from './icons.js';

  let { name, size = 16, class: className = '' } = $props();
  const markup = $derived(ICON_PATHS[name] || '');
</script>

<svg
  class="gw-icon {className}"
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.6"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  <!-- eslint-disable-next-line svelte/no-at-html-tags -->
  {@html markup}
</svg>

<style>
  .gw-icon {
    display: inline-block;
    flex-shrink: 0;
    vertical-align: middle;
  }
</style>
