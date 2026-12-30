<script>
  import { createEventDispatcher } from 'svelte';
  import { marked } from 'marked';
  import katex from 'katex';
  import { splitFrontmatter } from '../lib/frontmatter.js';

  export let content = '';
  export let resolveImageSrc = (src) => src;
  export let scrollEl = null;

  const dispatch = createEventDispatcher();

  function escapeHtml(text) {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderMath(src) {
    let out = String(src ?? '');
    out = out.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => {
      try {
        return `<div class="math-block my-3">${katex.renderToString(tex.trim(), { displayMode: true, throwOnError: false })}</div>`;
      } catch {
        return `<pre>${escapeHtml(tex)}</pre>`;
      }
    });
    return out.replace(/(^|[^\\$])\$([^\s$][^$\n]*?)\$/g, (_, prefix, tex) => {
      try {
        return `${prefix}${katex.renderToString(tex.trim(), { displayMode: false, throwOnError: false })}`;
      } catch {
        return `${prefix}$${escapeHtml(tex)}$`;
      }
    });
  }

  function renderMarkdown(raw) {
    const body = splitFrontmatter(String(raw ?? '')).body;
    let taskCounter = 0;
    const renderer = new marked.Renderer();
    renderer.html = (token) => escapeHtml(typeof token === 'string' ? token : token.text);
    renderer.image = (token) => {
      const href = typeof token === 'string' ? token : token.href;
      const text = typeof token === 'string' ? '' : (token.text || '');
      const resolved = resolveImageSrc(href);
      return `<img src="${escapeHtml(resolved)}" alt="${escapeHtml(text)}" loading="lazy" class="max-w-full rounded-ui my-3" />`;
    };
    renderer.link = (token) => {
      const href = typeof token === 'string' ? token : token.href;
      const text = typeof token === 'string' ? token : (token.text || href);
      const safe = /^(https?:|mailto:|#|_attachments\/)/i.test(String(href || '').trim()) ? href : '#';
      return `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(text)}</a>`;
    };
    renderer.checkbox = (token) => {
      const checked = typeof token === 'boolean' ? token : Boolean(token.checked);
      const idx = taskCounter++;
      return `<input type="checkbox" data-preview-task="${idx}"${checked ? ' checked' : ''} class="mr-2 align-middle" />`;
    };

    const withWiki = body.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, label) => {
      const shown = label || target;
      return `<a href="#" data-wiki-target="${escapeHtml(target)}" class="wiki-link underline decoration-dotted">${escapeHtml(shown)}</a>`;
    });
    const parsed = marked.parse(withWiki, { renderer, gfm: true, breaks: true });
    return renderMath(parsed);
  }

  $: renderedHtml = renderMarkdown(content);

  function onClick(event) {
    const wiki = event.target?.closest?.('[data-wiki-target]');
    if (wiki) {
      event.preventDefault();
      dispatch('openNote', { target: wiki.dataset.wikiTarget });
      return;
    }
    const cb = event.target?.closest?.('input[data-preview-task]');
    if (cb) {
      dispatch('toggleCheckbox', { index: Number(cb.dataset.previewTask), checked: cb.checked });
    }
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events -->
<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={scrollEl}
  data-testid="split-preview"
  class="prose max-w-none h-full min-h-0 flex-1 overflow-y-auto px-6 py-4 text-[length:var(--editor-font-size,16px)] leading-[var(--line-height,1.625)] text-[var(--text-primary)] lg:px-8 lg:py-8"
  on:click={onClick}
>
  {@html renderedHtml}
</div>
