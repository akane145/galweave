<script>
  import { untrack } from 'svelte';
  import { profileForDictionary, profileNormalizationCss } from '../../core/dictionary-profiles.js';
  import {
    cleanGaijiInHtml,
    extractCssUrls,
    hydrateCssUrls,
    isEntryLink,
    isMddResourceSrc,
    linkTarget,
    mimeFromExt,
    normalizeDictionaryColors,
    normalizeDictionaryCss,
    replaceCssTokens,
    sanitizeMdxHtml,
    soundResourceKey,
    srcToResourceKey,
  } from '../../core/mdx.js';
  import { dictState, getDictionaryAssets } from '../../state/dict.svelte.js';
  import { toast } from '../../state/toast.svelte.js';

  let {
    html = '',
    sourceId = '',
    sourceName = '',
    maxHeight = 0,
    onlookup = undefined,
  } = $props();

  let containerEl = $state(null);
  let hydrateToken = 0;

  const assets = $derived.by(() => {
    void dictState.assetsVersion;
    return getDictionaryAssets(sourceId, sourceName);
  });
  const profile = $derived(assets?.profile || profileForDictionary(sourceName || sourceId || ''));
  const cleanedHtml = $derived(cleanGaijiInHtml(sanitizeMdxHtml(html)));

  function decodeBase64Text(b64) {
    try {
      const bin = atob(b64);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      return new TextDecoder('utf-8').decode(bytes);
    } catch (e) {
      return null;
    }
  }

  function assetCssMatch(assetPack, href) {
    const key = srcToResourceKey(href);
    const base = key.split(/[\\/]/).pop();
    return (assetPack?.css || []).find(
      (x) => x.key === key || x.key === base || x.key.split(/[\\/]/).pop() === base,
    ) || null;
  }

  function normalizeInlineStyles(body, dictProfile) {
    for (const el of body.querySelectorAll('[style]')) {
      const raw = el.getAttribute('style') || '';
      const replaced = replaceCssTokens(raw, dictProfile.tokens || {});
      el.setAttribute('style', normalizeDictionaryColors(replaced));
    }
    for (const el of body.querySelectorAll('[bgcolor]')) {
      const color = el.getAttribute('bgcolor');
      if (color) el.style.backgroundColor = color;
      el.removeAttribute('bgcolor');
    }
    for (const el of body.querySelectorAll('[color]')) {
      const color = el.getAttribute('color');
      if (color) el.style.color = color;
      el.removeAttribute('color');
    }
  }

  function appendProfileCss(body, dictProfile) {
    if (body.querySelector('style[data-dict-normalization]')) return;
    const style = document.createElement('style');
    style.dataset.dictNormalization = dictProfile.id;
    style.textContent = profileNormalizationCss(dictProfile);
    body.appendChild(style);
  }

  async function hydrateBody(body, currentAssets, currentProfile, token) {
    if (!body) return;
    const mdd = currentAssets?.mdd || null;
    const cssScope = `.dc-html[data-dict-profile="${currentProfile.id}"]`;

    // 移除之前注入的资产 <style>，保留纯净重新水合
    body.querySelectorAll('style[data-dict-asset], style[data-dict-normalization]').forEach((el) => el.remove());

    normalizeInlineStyles(body, currentProfile);
    const styleEls = [...body.querySelectorAll('style')];
    const linkEls = [...body.querySelectorAll('link[rel="stylesheet"]')].filter((l) => {
      const h = l.getAttribute('href');
      return h && isMddResourceSrc(h);
    });
    if (!mdd && !(currentAssets?.css?.length)) {
      linkEls.forEach((el) => el.remove());
    }

    if (mdd) {
      for (const el of [...body.querySelectorAll('img[src],audio[src],video[src],source[src],object[data],use[href]')]) {
        const raw = el.getAttribute('src') || el.getAttribute('data') || el.getAttribute('href');
        if (!raw || !isMddResourceSrc(raw)) continue;
        const key = srcToResourceKey(raw);
        mdd.resourceB64(key).then((b64) => {
          if (!b64 || token !== hydrateToken || !el.isConnected) return;
          const mime = mimeFromExt(raw);
          const attr = el.hasAttribute('src') ? 'src' : (el.hasAttribute('data') ? 'data' : 'href');
          el.setAttribute(attr, `data:${mime};base64,${b64}`);
        }).catch(() => {});
      }
    }

    const cssResolver = async (href) => {
      const key = srcToResourceKey(href);
      if (mdd) {
        const b64 = await mdd.resourceB64(key).catch(() => null);
        if (b64) return decodeBase64Text(b64);
      }
      const extra = assetCssMatch(currentAssets, href);
      return extra ? extra.text : null;
    };

    try {
      const linkRes = await Promise.all(
        linkEls.map(async (l) => ({ l, text: await cssResolver(l.getAttribute('href')) })),
      );
      if (token !== hydrateToken || !body.isConnected) return;

      const linkedBaseNames = linkEls.map((l) => srcToResourceKey(l.getAttribute('href') || '').split(/[\\/]/).pop());
      const standalone = (currentAssets?.css || []).filter(
        (x) => !linkedBaseNames.includes(x.key.split(/[\\/]/).pop()),
      );
      const cssTexts = [
        ...linkRes.filter((x) => x.text).map((x) => x.text),
        ...standalone.map((x) => x.text),
        ...styleEls.map((s) => s.textContent || ''),
      ];
      const needed = [];
      for (const t of cssTexts) {
        for (const u of extractCssUrls(t)) {
          if (isMddResourceSrc(u)) {
            const k = srcToResourceKey(u);
            if (!needed.includes(k)) needed.push(k);
          }
        }
      }

      const applyCss = (text, resolver = () => null) =>
        normalizeDictionaryCss(hydrateCssUrls(text, resolver), {
          scope: cssScope,
          tokens: currentProfile.tokens || {},
        });

      if (!needed.length) {
        for (const el of styleEls) {
          if (el.textContent) el.textContent = applyCss(el.textContent);
        }
        for (const x of linkRes) {
          if (!x.text) continue;
          const st = document.createElement('style');
          st.dataset.dictAsset = 'linked';
          st.textContent = applyCss(x.text);
          x.l.replaceWith(st);
        }
        for (const x of standalone) {
          const st = document.createElement('style');
          st.dataset.dictAsset = x.key;
          st.textContent = applyCss(x.text);
          body.appendChild(st);
        }
        appendProfileCss(body, currentProfile);
        return;
      }

      const urls = await Promise.all(
        needed.map((k) => (mdd ? mdd.resourceB64(k).then((b64) => ({ k, b64 })).catch(() => ({ k, b64: null })) : Promise.resolve({ k, b64: null }))),
      );
      if (token !== hydrateToken || !body.isConnected) return;

      const urlMap = Object.create(null);
      for (const item of urls) {
        if (item.b64) urlMap[item.k] = { b64: item.b64, mime: mimeFromExt(item.k) };
      }
      const resolve = (k) => urlMap[k] || null;

      for (const el of styleEls) {
        if (el.textContent) el.textContent = applyCss(el.textContent, resolve);
      }
      for (const x of linkRes) {
        if (!x.text) continue;
        const st = document.createElement('style');
        st.dataset.dictAsset = 'linked';
        st.textContent = applyCss(x.text, resolve);
        x.l.replaceWith(st);
      }
      for (const x of standalone) {
        const st = document.createElement('style');
        st.dataset.dictAsset = x.key;
        st.textContent = applyCss(x.text, resolve);
        body.appendChild(st);
      }
      appendProfileCss(body, currentProfile);
    } catch (e) {
      /* 缺失 CSS/资源时保留已消毒内容 */
    }
  }

  $effect(() => {
    const body = containerEl;
    const htmlContent = cleanedHtml;
    const currentAssets = assets;
    const currentProfile = profile;
    if (!body) return;
    untrack(() => {
      body.innerHTML = htmlContent;
      hydrateToken += 1;
      void hydrateBody(body, currentAssets, currentProfile, hydrateToken);
    });
  });

  function bindInteractions(node) {
    const onClick = async (event) => {
      const soundEl = event.target?.closest?.('a[href^="sound://"], [data-sound]');
      if (soundEl) {
        event.preventDefault();
        const mdd = assets?.mdd;
        if (!mdd) {
          toast.info('当前词典未匹配到 MDD 音频资源包');
          return;
        }
        const rawKey = soundEl.getAttribute('data-sound') || soundEl.getAttribute('href');
        const key = soundResourceKey(rawKey);
        try {
          const b64 = await mdd.resourceB64(key);
          if (!b64) {
            toast.info(`未找到发音文件：${key}`);
            return;
          }
          const mime = mimeFromExt(key);
          const audio = new Audio(`data:${mime};base64,${b64}`);
          await audio.play().catch(() => {});
        } catch (e) { /* 忽略音频播放中断 */ }
        return;
      }

      const linkEl = event.target?.closest?.('a[href]');
      if (linkEl) {
        const href = linkEl.getAttribute('href') || '';
        if (isEntryLink(href)) {
          event.preventDefault();
          const targetWord = linkTarget(href).trim();
          if (targetWord) onlookup?.(targetWord);
        }
      }
    };
    node.addEventListener('click', onClick);
    return {
      destroy() {
        node.removeEventListener('click', onClick);
      },
    };
  }
</script>

<div
  bind:this={containerEl}
  use:bindInteractions
  class="dc-html"
  data-dict-profile={profile.id}
  data-dict-source={sourceId || sourceName}
  style:max-height={maxHeight > 0 ? `${maxHeight}px` : undefined}
></div>

<style>
  .dc-html {
    position: relative;
    min-width: 0;
    max-width: 100%;
    overflow: auto;
    overflow-wrap: anywhere;
    word-break: normal;
    line-height: 1.6;
    padding: 2px 0;
    color: var(--ink-hi);
    font-size: var(--fs-orig, 15px);
    font-family: "SimSun-ExtB", "MingLiU-ExtB", var(--font-orig), sans-serif;
  }

  .dc-html :global(img),
  .dc-html :global(svg),
  .dc-html :global(video) {
    max-width: 100%;
    height: auto;
  }

  .dc-html :global(audio) {
    max-width: 100%;
    height: 28px;
    display: block;
    margin: var(--sp-1) 0;
  }

  .dc-html :global(a) {
    color: var(--accent);
    text-decoration: none;
  }

  .dc-html :global(table) {
    border-collapse: collapse;
    max-width: 100%;
  }

  .dc-html :global(td),
  .dc-html :global(th) {
    border: 1px solid var(--border-soft);
    padding: 2px var(--sp-1);
  }

  .dc-html :global(pre) {
    max-width: 100%;
    overflow: auto;
    white-space: pre-wrap;
  }

  /* 跨词典词头字号统一与缩放 */
  .dc-html :global(.headword),
  .dc-html :global(.headline),
  .dc-html :global(.xsjrh-word1),
  .dc-html :global(.xsjrh-word2),
  .dc-html :global(.xmjrh .head) {
    font-size: 1.35em;
  }

  .dc-html :global(.xsjrh-exbox),
  .dc-html :global(.xsjrh-exbox .xsjrh-j + .xsjrh-c) {
    font-size: 1em;
  }

  /* 深色/黑白主题下适配常见词典硬编码暗/浅色类 */
  :global(:root[data-theme="dark"]) .dc-html :global(.xsjrh-entry),
  :global(:root[data-theme="dark"]) .dc-html :global(.xsjrh-entry *),
  :global(:root[data-theme="bw"]) .dc-html :global(.xsjrh-entry),
  :global(:root[data-theme="bw"]) .dc-html :global(.xsjrh-entry *) {
    color: inherit;
  }

  :global(:root[data-theme="dark"]) .dc-html :global(.xsjrh-entry .xsjrh-c),
  :global(:root[data-theme="dark"]) .dc-html :global(.xsjrh-entry .xsjrh-c *),
  :global(:root[data-theme="bw"]) .dc-html :global(.xsjrh-entry .xsjrh-c),
  :global(:root[data-theme="bw"]) .dc-html :global(.xsjrh-entry .xsjrh-c *) {
    color: var(--ink-hi);
    background-color: transparent;
  }

  :global(:root[data-theme="dark"]) .dc-html :global(.xsjrh-entry .xsjrh-exbox),
  :global(:root[data-theme="dark"]) .dc-html :global(.xsjrh-entry .xsjrh-exbox *),
  :global(:root[data-theme="bw"]) .dc-html :global(.xsjrh-entry .xsjrh-exbox),
  :global(:root[data-theme="bw"]) .dc-html :global(.xsjrh-entry .xsjrh-exbox *) {
    color: var(--ink-hi);
  }

  :global(:root[data-theme="dark"]) .dc-html :global(.xsjrh-entry .xsjrh-word1),
  :global(:root[data-theme="dark"]) .dc-html :global(.xsjrh-entry .xsjrh-word2),
  :global(:root[data-theme="bw"]) .dc-html :global(.xsjrh-entry .xsjrh-word1),
  :global(:root[data-theme="bw"]) .dc-html :global(.xsjrh-entry .xsjrh-word2) {
    color: #e0876d;
  }

  :global(:root[data-theme="dark"]) .dc-html :global(.xsjrh-entry .xsjrh-cat),
  :global(:root[data-theme="dark"]) .dc-html :global(.xsjrh-entry .xsjrh-cid),
  :global(:root[data-theme="dark"]) .dc-html :global(.xsjrh-entry .xsjrh-fbox),
  :global(:root[data-theme="bw"]) .dc-html :global(.xsjrh-entry .xsjrh-cat),
  :global(:root[data-theme="bw"]) .dc-html :global(.xsjrh-entry .xsjrh-cid),
  :global(:root[data-theme="bw"]) .dc-html :global(.xsjrh-entry .xsjrh-fbox) {
    color: var(--ink-mid);
  }

  :global(:root[data-theme="dark"]) .dc-html :global(.xsjrh-entry .xsjrh-ptitle),
  :global(:root[data-theme="dark"]) .dc-html :global(.xsjrh-entry .phrase-item),
  :global(:root[data-theme="bw"]) .dc-html :global(.xsjrh-entry .xsjrh-ptitle),
  :global(:root[data-theme="bw"]) .dc-html :global(.xsjrh-entry .phrase-item) {
    color: #5ec2c2;
    background-color: transparent;
  }

  :global(:root[data-theme="dark"]) .dc-html :global(.xsjrh-entry .xsjrh-table th),
  :global(:root[data-theme="dark"]) .dc-html :global(.xsjrh-entry .xsjrh-table-group > .xsjrh-table-label),
  :global(:root[data-theme="bw"]) .dc-html :global(.xsjrh-entry .xsjrh-table th),
  :global(:root[data-theme="bw"]) .dc-html :global(.xsjrh-entry .xsjrh-table-group > .xsjrh-table-label) {
    background: var(--surface-raised);
    border-color: var(--border-soft);
  }

  :global(:root[data-theme="dark"]) .dc-html :global(.xmjrh),
  :global(:root[data-theme="bw"]) .dc-html :global(.xmjrh) {
    --ink: var(--surface-canvas);
    --muted: var(--ink-mid);
    --line: var(--border-soft);
    --soft: var(--surface-raised);
    color: var(--ink-hi);
  }

  :global(:root[data-theme="dark"]) .dc-html :global(.xmjrh *),
  :global(:root[data-theme="bw"]) .dc-html :global(.xmjrh *) {
    color: inherit;
    background-color: transparent;
  }

  :global(:root[data-theme="dark"]) .dc-html :global(.xmjrh .head),
  :global(:root[data-theme="bw"]) .dc-html :global(.xmjrh .head) {
    border-bottom-color: var(--border-strong);
  }

  :global(:root[data-theme="dark"]) .dc-html :global(.xmjrh .orth),
  :global(:root[data-theme="bw"]) .dc-html :global(.xmjrh .orth) {
    color: #e0876d;
  }

  :global(:root[data-theme="dark"]) .dc-html :global(.xmjrh .meta-badge),
  :global(:root[data-theme="dark"]) .dc-html :global(.xmjrh .column-label),
  :global(:root[data-theme="dark"]) .dc-html :global(.xmjrh .column),
  :global(:root[data-theme="dark"]) .dc-html :global(.xmjrh .pitch),
  :global(:root[data-theme="dark"]) .dc-html :global(.xmjrh .sub-label),
  :global(:root[data-theme="dark"]) .dc-html :global(.xmjrh .subentry),
  :global(:root[data-theme="bw"]) .dc-html :global(.xmjrh .meta-badge),
  :global(:root[data-theme="bw"]) .dc-html :global(.xmjrh .column-label),
  :global(:root[data-theme="bw"]) .dc-html :global(.xmjrh .column),
  :global(:root[data-theme="bw"]) .dc-html :global(.xmjrh .pitch),
  :global(:root[data-theme="bw"]) .dc-html :global(.xmjrh .sub-label),
  :global(:root[data-theme="bw"]) .dc-html :global(.xmjrh .subentry) {
    color: var(--ink-hi);
    background: var(--surface-raised);
    border-color: var(--border-soft);
  }

  :global(:root[data-theme="dark"]) .dc-html :global(.xmjrh .label),
  :global(:root[data-theme="bw"]) .dc-html :global(.xmjrh .label) {
    background: var(--ink-dim);
    color: var(--surface-base);
  }

  :global(:root[data-theme="dark"]) .dc-html :global(.xmjrh .major-label),
  :global(:root[data-theme="dark"]) .dc-html :global(.xmjrh .major-ref),
  :global(:root[data-theme="bw"]) .dc-html :global(.xmjrh .major-label),
  :global(:root[data-theme="bw"]) .dc-html :global(.xmjrh .major-ref) {
    background: var(--ink-mid);
    border-color: var(--ink-mid);
    color: var(--surface-base);
  }

  :global(:root[data-theme="dark"]) .dc-html :global(.xmjrh .subject-label),
  :global(:root[data-theme="bw"]) .dc-html :global(.xmjrh .subject-label) {
    color: #5ec2c2;
  }

  :global(:root[data-theme="dark"]) .dc-html :global(.xmjrh .xref),
  :global(:root[data-theme="bw"]) .dc-html :global(.xmjrh .xref) {
    color: var(--accent);
    border-bottom-color: var(--accent);
  }
</style>
