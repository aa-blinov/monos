<script>
  import { createEventDispatcher } from 'svelte';
  import { Marked } from 'marked';
  import { getKatexSync, loadKatex } from '../lib/katex-loader.js';
  import { isE2eeAttachmentPath, plainAttachmentName } from '../lib/cloud/e2ee.js';
  import { splitFrontmatter } from '../lib/frontmatter.js';

  export let content = '';
  export let placeholder = '';
  export let resolveImageSrc = (src) => src;
  export let scrollEl = null;

  const dispatch = createEventDispatcher();
  let katexReady = Boolean(getKatexSync());
  let katexRequested = false;

  function ensureKatexForBody(text) {
    if (katexReady || katexRequested || !text || !text.includes('$')) return;
    katexRequested = true;
    loadKatex()
      .then(() => { katexReady = true; })
      .catch(() => { katexRequested = false; });
  }

  const CALLOUT_TONES = {
    tip: 'green',
    success: 'green',
    check: 'green',
    done: 'green',
    warning: 'yellow',
    caution: 'yellow',
    attention: 'yellow',
    danger: 'red',
    error: 'red',
    bug: 'red',
    note: 'neutral',
    info: 'neutral',
  };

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
        const katex = getKatexSync();
        if (!katex) return `<div class="math-block">$$${escapeHtml(token.text)}$$</div>`;
        try {
          return `<div class="math-block">${katex.renderToString(token.text, { displayMode: true, throwOnError: false })}</div>`;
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
        const katex = getKatexSync();
        if (!katex) return `$${escapeHtml(token.text)}$`;
        try {
          return katex.renderToString(token.text, { displayMode: false, throwOnError: false });
        } catch {
          return `$${escapeHtml(token.text)}$`;
        }
      },
    };

    const highlight = {
      name: 'highlight',
      level: 'inline',
      start(src) { return src.indexOf('=='); },
      tokenizer(src) {
        const match = /^==([^\n=]+?)==/.exec(src);
        if (!match) return undefined;
        return { type: 'highlight', raw: match[0], text: match[1] };
      },
      renderer(token) {
        return `<mark>${escapeHtml(token.text)}</mark>`;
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
        return `<a href="#" data-wiki-target="${escapeHtml(token.target)}" class="wiki-link">${escapeHtml(token.label)}</a>`;
      },
    };

    instance.use({
      extensions: [blockMath, inlineMath, highlight, wikiLink],
      renderer: {
        html(token) {
          return escapeHtml(typeof token === 'string' ? token : token.text);
        },
        blockquote(token) {
          const inner = token.tokens ? this.parser.parse(token.tokens) : String(token.text || '');
          const calloutMatch = /^\s*<p>\s*\[!([a-zA-Z]+)\][ \t]*([^\n<]*)(?:<br\s*\/?>|\n|(?=<\/p>))([\s\S]*?)<\/p>/.exec(inner);
          if (calloutMatch) {
            const rawType = calloutMatch[1].toLowerCase();
            const tone = CALLOUT_TONES[rawType] || 'neutral';
            const title = (calloutMatch[2] || rawType).trim();
            const firstBody = calloutMatch[3].trim();
            const rest = inner.slice(calloutMatch[0].length);
            const toneClass = tone === 'neutral' ? '' : ` callout-${tone}`;
            return `<blockquote class="callout${toneClass}"><p class="callout-title">${escapeHtml(title)}</p>${firstBody ? `<p>${firstBody}</p>` : ''}${rest}</blockquote>\n`;
          }
          return `<blockquote>${inner}</blockquote>\n`;
        },
        image(token) {
          const href = typeof token === 'string' ? token : token.href;
          const rawText = typeof token === 'string' ? '' : (token.text || '');
          const wm = /^(.*?)\|(\d{1,4}(?:%|px)?)\s*$/.exec(rawText);
          const alt = wm ? wm[1].trim() : rawText;
          const width = wm ? (/^\d+$/.test(wm[2]) ? `${wm[2]}px` : wm[2]) : '';
          const resolved = resolveImageSrc(href);
          if (/\.(?:webm|m4a|ogg|mp3|wav|opus|aac|flac)(?:\.e2ee)?(?:[?#]|$)/i.test(String(href || ''))) {
            return `<audio controls preload="metadata" src="${escapeHtml(resolved)}" class="my-2 w-full max-w-md"></audio>`;
          }
          const style = width ? ` style="width:${escapeHtml(width)};max-width:100%"` : '';
          return `<img src="${escapeHtml(resolved)}" alt="${escapeHtml(alt)}" data-lightbox-img="1" loading="lazy"${style} class="cursor-zoom-in" />`;
        },
        link(token) {
          const href = String((typeof token === 'string' ? token : token.href) || '').trim();
          const label = typeof token === 'string'
            ? escapeHtml(token)
            : (token.tokens ? this.parser.parseInline(token.tokens) : escapeHtml(token.text || href));
          if (/^(?:\.\.\/)*_attachments\//i.test(href)) {
            const resolved = resolveImageSrc(href);
            if (isE2eeAttachmentPath(href)) {
              const fileName = plainAttachmentName(href.split('/').pop());
              return resolved ? `<a href="${escapeHtml(resolved)}" download="${escapeHtml(fileName)}">${label}</a>` : `<span>${label}</span>`;
            }
            return `<a href="${escapeHtml(resolved)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
          }
          const safe = /^(https?:|mailto:|#)/i.test(href) ? href : '#';
          return `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
        },
        checkbox(token) {
          const checked = typeof token === 'boolean' ? token : Boolean(token.checked);
          const idx = taskCounter++;
          return `<input type="checkbox" data-preview-task="${idx}"${checked ? ' checked' : ''} />`;
        },
        table(token) {
          const header = token.header.map((cell) => `<th>${this.parser.parseInline(cell.tokens)}</th>`).join('');
          const rows = token.rows.map((row) => `<tr>${row.map((cell) => `<td>${this.parser.parseInline(cell.tokens)}</td>`).join('')}</tr>`).join('');
          return `<div class="tableWrapper"><table><thead><tr>${header}</tr></thead><tbody>${rows}</tbody></table></div>\n`;
        },
      },
    });
    return instance;
  }

  $: body = splitFrontmatter(String(content ?? '')).body;
  $: ensureKatexForBody(body);
  $: renderedHtml = body.trim() ? (katexReady, resolveImageSrc, createPreviewMarked().parse(body)) : '';

  export function scrollToHeadingText(text, occurrence = 0) {
    const target = String(text || '').trim();
    if (!scrollEl || !target) return false;
    const matches = [...scrollEl.querySelectorAll('h1, h2, h3, h4, h5, h6')]
      .filter((el) => (el.textContent || '').trim() === target);
    const el = matches[occurrence] || matches[0];
    if (!el) return false;
    el.scrollIntoView({ block: 'start' });
    return true;
  }

  function onClick(event) {
    const wiki = event.target?.closest?.('[data-wiki-target]');
    if (wiki) {
      event.preventDefault();
      dispatch('openNote', { target: wiki.dataset.wikiTarget });
      return;
    }
    const img = event.target?.closest?.('img[data-lightbox-img]');
    if (img && scrollEl) {
      const els = [...scrollEl.querySelectorAll('img[data-lightbox-img]')];
      const images = els.map((el) => ({ src: el.getAttribute('src') || '', alt: el.getAttribute('alt') || '', caption: el.getAttribute('alt') || '' }));
      const index = Math.max(0, els.indexOf(img));
      dispatch('openImage', { images, index });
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
  class="monos-split-preview font-note-body h-full min-h-0 flex-1 overflow-y-auto px-4 py-4 text-[length:var(--editor-font-size,16px)] leading-[var(--line-height,1.625)] text-[var(--text-primary)] md:px-6 md:py-6 lg:px-8 lg:py-6"
  on:scroll
  on:click={onClick}
>
  {#if renderedHtml}
    {@html renderedHtml}
  {:else if placeholder}
    <p class="m-0 text-[var(--text-tertiary)] opacity-60">{placeholder}</p>
  {/if}
</div>

<style>
  :global(.monos-split-preview > :first-child) { margin-top: 0; }
  :global(.monos-split-preview > :last-child) { margin-bottom: 0; }
  :global(.monos-split-preview h1),
  :global(.monos-split-preview h2),
  :global(.monos-split-preview h3),
  :global(.monos-split-preview h4),
  :global(.monos-split-preview h5),
  :global(.monos-split-preview h6) {
    font-family: var(--font-note-heading, var(--font-heading));
    font-weight: 700;
    line-height: 1.3;
  }
  :global(.monos-split-preview h1) { font-size: 1.5rem; margin: 1rem 0 0.75rem; }
  :global(.monos-split-preview h2) { font-size: 1.25rem; margin: 1rem 0 0.5rem; }
  :global(.monos-split-preview h3) { font-size: 1.125rem; margin: 0.75rem 0 0.5rem; }
  :global(.monos-split-preview h4) { font-size: 1rem; margin: 0.5rem 0 0.25rem; }
  :global(.monos-split-preview h5) { font-size: 0.875rem; margin: 0.5rem 0 0.25rem; }
  :global(.monos-split-preview h6) { font-size: 0.875rem; margin: 0.5rem 0 0.25rem; color: var(--text-secondary); }
  :global(.monos-split-preview p) { margin: 0.5rem 0; }
  :global(.monos-split-preview ul) { list-style: disc; margin: 0.5rem 0; padding-left: 1.5rem; }
  :global(.monos-split-preview ol) { list-style: decimal; margin: 0.5rem 0; padding-left: 1.5rem; }
  :global(.monos-split-preview li) { margin: 0.25rem 0; }
  :global(.monos-split-preview li:has(> input[type='checkbox'])) {
    list-style: none;
    margin-left: -1.5rem;
    display: flex;
    align-items: flex-start;
    gap: var(--ui-space-snug);
  }
  :global(.monos-split-preview input[type='checkbox']) {
    appearance: none;
    -webkit-appearance: none;
    position: relative;
    flex: 0 0 auto;
    width: 1rem;
    height: 1rem;
    margin: 0.25rem 0 0;
    border: 1px solid color-mix(in srgb, var(--text-secondary) 45%, var(--border-subtle));
    border-radius: var(--radius);
    background: var(--note-page-panel, var(--bg-primary));
    cursor: pointer;
    transition: background var(--ui-duration-fast) var(--ui-ease-out), border-color var(--ui-duration-fast) var(--ui-ease-out);
  }
  :global(.monos-split-preview input[type='checkbox']:hover) {
    border-color: var(--note-accent, var(--monos-cta));
  }
  :global(.monos-split-preview input[type='checkbox']:checked) {
    border-color: var(--note-accent, var(--monos-cta));
    background: var(--note-accent, var(--monos-cta));
  }
  :global(.monos-split-preview input[type='checkbox']:checked::after) {
    content: '';
    position: absolute;
    left: 0.31rem;
    top: 0.12rem;
    width: 0.28rem;
    height: 0.55rem;
    border: solid var(--monos-cta-ink);
    border-width: 0 0.12rem 0.12rem 0;
    transform: rotate(45deg);
  }
  :global(.monos-split-preview blockquote) {
    border-left: 2px solid var(--text-primary);
    margin: 1rem 0;
    padding-left: 1rem;
    font-style: italic;
    color: var(--text-secondary);
  }
  :global(.monos-split-preview blockquote.callout) {
    --callout-tone: var(--text-secondary);
    border: 1px solid color-mix(in srgb, var(--callout-tone) 24%, transparent);
    border-left: 3px solid var(--callout-tone);
    background: color-mix(in srgb, var(--callout-tone) 7%, transparent);
    border-radius: var(--radius);
    padding: 0.75rem 1rem;
    margin: 1rem 0;
    font-style: normal;
    color: var(--text-primary);
  }
  :global(.monos-split-preview blockquote.callout .callout-title) {
    font-weight: 700;
    margin: 0 0 0.25rem;
    color: var(--callout-text, var(--callout-tone));
  }
  :global(.monos-split-preview blockquote.callout > :last-child) { margin-bottom: 0; }
  :global(.monos-split-preview blockquote.callout-green) { --callout-tone: var(--green); --callout-text: var(--green-text); }
  :global(.monos-split-preview blockquote.callout-yellow) { --callout-tone: var(--yellow); --callout-text: var(--yellow-text); }
  :global(.monos-split-preview blockquote.callout-red) { --callout-tone: var(--red); --callout-text: var(--red-text); }
  :global(.monos-split-preview code) {
    background: var(--bg-secondary);
    border: 1px solid color-mix(in srgb, var(--border-subtle) 75%, transparent);
    border-radius: var(--radius);
    padding: 0.125rem 0.375rem;
    font-family: var(--font-mono);
    font-size: 0.875em;
  }
  :global(.monos-split-preview pre) {
    background: var(--bg-secondary);
    border-radius: var(--radius);
    padding: 1rem;
    margin: 1rem 0;
    overflow-x: auto;
    font-family: var(--font-mono);
  }
  :global(.monos-split-preview pre code) {
    background: transparent;
    border: 0;
    padding: 0;
    border-radius: 0;
    font-size: var(--editor-font-size, 16px);
  }
  :global(.monos-split-preview mark) {
    background: color-mix(in srgb, var(--yellow) 20%, transparent);
    color: color-mix(in srgb, var(--text-primary) 70%, black);
    border-radius: var(--radius);
    padding: 0 0.125rem;
  }
  :global(:root[data-mode='dark'] .monos-split-preview mark) {
    color: color-mix(in srgb, var(--text-primary) 70%, white);
  }
  :global(.monos-split-preview a) {
    text-decoration: underline;
    text-decoration-color: color-mix(in srgb, var(--text-primary) 40%, transparent);
    text-underline-offset: 3px;
  }
  :global(.monos-split-preview .wiki-link) {
    color: var(--ui-accent-text);
    text-decoration-color: color-mix(in srgb, var(--ui-accent) 65%, transparent);
    text-decoration-thickness: 1.5px;
    border-radius: var(--radius);
  }
  :global(.monos-split-preview hr) {
    border: 0;
    border-top: 1px solid var(--border-subtle);
    margin: 1.5rem 0;
  }
  :global(.monos-split-preview del),
  :global(.monos-split-preview s) { text-decoration: line-through; }
  :global(.monos-split-preview img) {
    max-width: 100%;
    height: auto;
    margin: 1rem 0;
    border-radius: var(--radius);
    border: 1px solid var(--border-subtle);
    background: var(--bg-secondary);
  }
  :global(.monos-split-preview .tableWrapper) {
    overflow-x: auto;
    max-width: 100%;
    margin: 1rem 0;
  }
  :global(.monos-split-preview table) {
    width: 100%;
    border-collapse: separate;
    border-spacing: 0;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius);
    overflow: hidden;
  }
  :global(.monos-split-preview th),
  :global(.monos-split-preview td) {
    padding: 0.5rem 0.75rem;
    text-align: left;
    border-right: 1px solid var(--border-subtle);
    border-bottom: 1px solid var(--border-subtle);
  }
  :global(.monos-split-preview th) {
    font-weight: 600;
    background: var(--bg-secondary);
  }
  :global(.monos-split-preview tr > :last-child) { border-right: 0; }
  :global(.monos-split-preview tbody > tr:last-child > *) { border-bottom: 0; }
  :global(.monos-split-preview .math-block) {
    display: flex;
    justify-content: center;
    margin: 1rem 0;
    padding: 0.5rem 0;
    overflow-x: auto;
  }
  :global(.monos-split-preview .math-block .katex-display) { margin: 0; }
</style>
