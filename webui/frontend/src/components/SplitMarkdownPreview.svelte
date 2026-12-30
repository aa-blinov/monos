<script>
  import { createEventDispatcher } from 'svelte';
  import { Marked } from 'marked';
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

  function createPreviewMarked() {
    let taskCounter = 0;
    const instance = new Marked({ gfm: true, breaks: true });

    const blockMath = {
      name: 'blockMath',
      level: 'block',
      start(src) { return src.indexOf('$$'); },
      tokenizer(src) {
        const match = /^\$\$([\s\S]+?)\$\$(?:\r?\n|$)/.exec(src);
        if (!match) return undefined;
        return { type: 'blockMath', raw: match[0], text: match[1].trim() };
      },
      renderer(token) {
        try {
          return `<div class="math-block my-3">${katex.renderToString(token.text, { displayMode: true, throwOnError: false })}</div>`;
        } catch {
          return `<pre>${escapeHtml(token.text)}</pre>`;
        }
      },
    };

    const inlineMath = {
      name: 'inlineMath',
      level: 'inline',
      start(src) { return src.indexOf('$'); },
      tokenizer(src) {
        if (src.startsWith('$$')) return undefined;
        const match = /^\$(?!\s)([^\n$]+?)(?<!\s)\$(?!\$)/.exec(src);
        if (!match) return undefined;
        return { type: 'inlineMath', raw: match[0], text: match[1].trim() };
      },
      renderer(token) {
        try {
          return katex.renderToString(token.text, { displayMode: false, throwOnError: false });
        } catch {
          return `$${escapeHtml(token.text)}$`;
        }
      },
    };

    const wikiLink = {
      name: 'wikiLink',
      level: 'inline',
      start(src) { return src.indexOf('[['); },
      tokenizer(src) {
        const match = /^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/.exec(src);
        if (!match) return undefined;
        return { type: 'wikiLink', raw: match[0], target: match[1].trim(), label: (match[2] || match[1]).trim() };
      },
      renderer(token) {
        return `<a href="#" data-wiki-target="${escapeHtml(token.target)}" class="wiki-link underline decoration-dotted">${escapeHtml(token.label)}</a>`;
      },
    };

    instance.use({
      extensions: [blockMath, inlineMath, wikiLink],
      renderer: {
        html(token) {
          return escapeHtml(typeof token === 'string' ? token : token.text);
        },
        image(token) {
          const href = typeof token === 'string' ? token : token.href;
          const text = typeof token === 'string' ? '' : (token.text || '');
          const resolved = resolveImageSrc(href);
          return `<img src="${escapeHtml(resolved)}" alt="${escapeHtml(text)}" loading="lazy" class="max-w-full rounded-ui my-3" />`;
        },
        link(token) {
          const href = String((typeof token === 'string' ? token : token.href) || '').trim();
          const label = typeof token === 'string'
            ? escapeHtml(token)
            : (token.tokens ? this.parser.parseInline(token.tokens) : escapeHtml(token.text || href));
          if (/^(?:\.\.\/)*_attachments\//i.test(href)) {
            const resolved = resolveImageSrc(href);
            return `<a href="${escapeHtml(resolved)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
          }
          const safe = /^(https?:|mailto:|#)/i.test(href) ? href : '#';
          return `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
        },
        checkbox(token) {
          const checked = typeof token === 'boolean' ? token : Boolean(token.checked);
          const idx = taskCounter++;
          return `<input type="checkbox" data-preview-task="${idx}"${checked ? ' checked' : ''} class="mr-2 align-middle" />`;
        },
      },
    });
    return instance;
  }

  function renderMarkdown(raw) {
    const body = splitFrontmatter(String(raw ?? '')).body;
    return createPreviewMarked().parse(body);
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
