import { parseFrontmatter, parseNoteExtras, splitFrontmatter } from '../../../../webui/frontend/src/lib/frontmatter.js';

// Safe, self-contained HTML printer and public-share renderer for Cloud notes.
// Escapes all raw HTML from note bodies so scripts or event handlers can never
// execute inside a printed document, export bundle, or public `/s/:token` page.

export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeHref(url) {
  const s = String(url ?? '').trim();
  if (/^(https?:|mailto:|#)/i.test(s)) return s;
  if (s.startsWith('/s/') || s.startsWith('/p/') || s.startsWith('/asset/') || s.startsWith('_attachments/')) return s;
  return '';
}

function safeImageSrc(url, resolveImage) {
  const s = String(url ?? '').trim();
  if (typeof resolveImage === 'function') {
    const resolved = resolveImage(s);
    if (resolved) return resolved;
  }
  if (/^(https?:|data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,)/i.test(s)) return s;
  if (s.startsWith('/s/') || s.startsWith('/asset/') || s.startsWith('/api/cloud/attachments/')) return s;
  return '';
}

export function extractPlainExcerpt(markdown, maxLen = 180) {
  const body = splitFrontmatter(String(markdown ?? '')).body;
  const cleaned = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^[-*]\s+\[[ xX]\]\s+/gm, '')
    .replace(/^[-*]\s+/gm, '')
    .replace(/[*_~==]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|avif|svg)$/i;
const IMAGE_WIDTH_RE = /^(.*)\|(\d{1,4}(?:%|px))$/i;

function parseImageWidth(raw) {
  const match = IMAGE_WIDTH_RE.exec(String(raw ?? ''));
  if (!match) return { label: String(raw ?? ''), width: '' };
  return { label: match[1].trim(), width: match[2].toLowerCase() };
}

function footnoteSlug(id) {
  return String(id ?? '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'note';
}

function inlineFormat(text, { resolveImage, resolveLink, resolveWikiLink, footnotes } = {}) {
  const tokens = [];
  const stash = (html) => {
    const key = `\u0000I${tokens.length}\u0000`;
    tokens.push(html);
    return key;
  };

  let src = String(text ?? '').replace(/\u0000/g, '');
  src = src.replace(/`([^`]+)`/g, (_, code) => stash(`<code>${escapeHtml(code)}</code>`));
  src = src.replace(/!\[\[([^\]\r\n]+)\]\]/g, (_, rawTarget) => {
    const { label: target, width } = parseImageWidth(rawTarget);
    const cleanTarget = target.trim();
    const imgSrc = safeImageSrc(cleanTarget, resolveImage);
    const looksLikeImage = IMAGE_EXT_RE.test(cleanTarget) || Boolean(imgSrc && /^data:image\//i.test(imgSrc));
    if (imgSrc && looksLikeImage) {
      const style = width ? ` style="width: ${escapeHtml(width)}; max-width: 100%; height: auto;"` : '';
      return stash(`<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(cleanTarget)}" loading="lazy"${style}>`);
    }
    const rawHref = typeof resolveLink === 'function' ? (resolveLink(cleanTarget) || imgSrc || cleanTarget) : (imgSrc || cleanTarget);
    const href = safeHref(rawHref);
    if (href) return stash(`<a class="embed-file" href="${escapeHtml(href)}">${escapeHtml(cleanTarget)}</a>`);
    return stash(`<span class="embed-file">${escapeHtml(cleanTarget)}</span>`);
  });
  src = src.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, rawAlt, target) => {
    const { label: alt, width } = parseImageWidth(rawAlt);
    const imgSrc = safeImageSrc(target, resolveImage);
    if (!imgSrc) return stash(escapeHtml(alt));
    const style = width ? ` style="width: ${escapeHtml(width)}; max-width: 100%; height: auto;"` : '';
    return stash(`<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(alt)}" loading="lazy"${style}>`);
  });
  src = src.replace(/\[\^([^\]\s]+)\]/g, (_, id) => {
    if (!footnotes) return stash(escapeHtml(`[^${id}]`));
    if (!footnotes.order.includes(id)) footnotes.order.push(id);
    const num = footnotes.order.indexOf(id) + 1;
    const slug = footnoteSlug(id);
    return stash(`<sup><a class="fn-ref" id="fnref-${escapeHtml(slug)}" href="#fn-${escapeHtml(slug)}">${num}</a></sup>`);
  });
  src = src.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, label, target) => {
    const rawHref = typeof resolveLink === 'function' ? (resolveLink(target) || target) : target;
    const href = safeHref(rawHref);
    if (!href) return stash(escapeHtml(label));
    const isExt = /^https?:/i.test(href);
    const rel = isExt ? ' target="_blank" rel="noopener noreferrer"' : '';
    return stash(`<a href="${escapeHtml(href)}"${rel}>${escapeHtml(label)}</a>`);
  });
  src = src.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, (_, target, label) => {
    if (typeof resolveWikiLink === 'function') {
      const resolved = resolveWikiLink(target, label);
      if (resolved) {
        const href = typeof resolved === 'string' ? resolved : resolved.href;
        const text = typeof resolved === 'string' ? label : (resolved.label || label);
        const safe = safeHref(href);
        if (safe) return stash(`<a class="wiki-link" href="${escapeHtml(safe)}">${escapeHtml(text)}</a>`);
      }
    }
    return stash(`<span class="wiki">${escapeHtml(label)}</span>`);
  });
  src = src.replace(/\[\[([^\]]+)\]\]/g, (_, target) => {
    if (typeof resolveWikiLink === 'function') {
      const resolved = resolveWikiLink(target, target);
      if (resolved) {
        const href = typeof resolved === 'string' ? resolved : resolved.href;
        const text = typeof resolved === 'string' ? target : (resolved.label || target);
        const safe = safeHref(href);
        if (safe) return stash(`<a class="wiki-link" href="${escapeHtml(safe)}">${escapeHtml(text)}</a>`);
      }
    }
    return stash(`<span class="wiki">${escapeHtml(target)}</span>`);
  });

  let out = escapeHtml(src);
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  out = out.replace(/==([^=]+)==/g, '<mark>$1</mark>');
  out = out.replace(/\*([^*\n]+)\*/g, '<em>$1</em>');
  for (let pass = 0; pass < 4 && out.includes('\u0000I'); pass += 1) {
    out = out.replace(/\u0000I(\d+)\u0000/g, (_, idx) => tokens[Number(idx)] || '');
  }
  return out;
}

function splitTableCells(line) {
  return String(line).trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

function plainHeadingText(raw) {
  return String(raw ?? '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/[`*_~==]+/g, '')
    .trim();
}

export function resolveNoteTitle(content, notePath = '') {
  const fm = parseFrontmatter(content ?? '');
  if (fm.title) return String(fm.title).trim();
  const body = splitFrontmatter(String(content ?? '')).body;
  const firstNonEmpty = body.split(/\r?\n/).find((line) => line.trim() !== '');
  const h1 = firstNonEmpty ? /^#\s+(.+)$/.exec(firstNonEmpty.trim()) : null;
  if (h1) {
    const heading = plainHeadingText(h1[1]);
    if (heading) return heading;
  }
  return String(notePath ?? '').split('/').pop().replace(/\.md$/i, '') || 'Monos';
}

export function stripLeadingH1(content, title = '') {
  const body = splitFrontmatter(String(content ?? '')).body;
  const lines = body.split(/\r?\n/);
  const firstIdx = lines.findIndex((line) => line.trim() !== '');
  if (firstIdx === -1) return body;
  const h1 = /^#\s+(.+)$/.exec(lines[firstIdx].trim());
  if (!h1) return body;
  const heading = plainHeadingText(h1[1]).toLowerCase();
  const wanted = String(title ?? '').trim().toLowerCase();
  if (wanted && heading !== wanted) return body;
  return lines.slice(firstIdx + 1).join('\n');
}

export function renderMetaBar(content) {
  const fm = parseFrontmatter(content ?? '');
  const extras = parseNoteExtras(content ?? '');
  const parts = [];
  if (fm.category) {
    parts.push(`<span class="meta-pill">${escapeHtml(fm.category)}</span>`);
  }
  if (Array.isArray(fm.tags) && fm.tags.length > 0) {
    for (const tag of fm.tags) {
      parts.push(`<span class="meta-pill meta-tag">#${escapeHtml(tag)}</span>`);
    }
  }
  if (extras.sourceUrl) {
    try {
      const u = new URL(String(extras.sourceUrl));
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        parts.push(`<a class="meta-pill meta-link" href="${escapeHtml(u.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(u.hostname)}</a>`);
      }
    } catch { /* ignore invalid source URL */ }
  }
  return parts.length ? `<div class="meta">${parts.join('')}</div>` : '';
}

const CALLOUT_TONES = {
  tip: 'tip',
  hint: 'tip',
  important: 'tip',
  success: 'tip',
  warning: 'warning',
  caution: 'warning',
  attention: 'warning',
  danger: 'danger',
  error: 'danger',
  bug: 'danger',
  failure: 'danger',
  note: 'note',
  info: 'note',
  todo: 'note',
  abstract: 'note',
  summary: 'note',
  example: 'note',
  question: 'note',
  faq: 'note',
  quote: 'note',
};

export function markdownToSafeHtml(content, options = {}) {
  const isTopLevel = !options.footnotes;
  const footnotes = options.footnotes || { defs: new Map(), order: [] };
  const fmtOptions = { ...options, footnotes };
  const withoutFm = splitFrontmatter(String(content ?? '')).body;
  const rawLines = withoutFm.split(/\r?\n/);
  const lines = [];
  let scanningCode = false;
  for (const rawLine of rawLines) {
    if (/^```/.test(rawLine.trim())) scanningCode = !scanningCode;
    if (!scanningCode && isTopLevel) {
      const fnDef = /^\[\^([^\]\s]+)\]:\s*(.*)$/.exec(rawLine);
      if (fnDef) {
        footnotes.defs.set(fnDef[1], fnDef[2]);
        continue;
      }
    }
    lines.push(rawLine);
  }
  const html = [];
  let inCode = false;
  let codeLines = [];
  let listTag = '';
  let quoteLines = [];

  const closeList = () => {
    if (!listTag) return;
    html.push(listTag === 'ol' ? '</ol>' : '</ul>');
    listTag = '';
  };
  const closeQuote = () => {
    if (quoteLines.length === 0) return;
    const block = quoteLines;
    quoteLines = [];
    const callout = /^\[!([a-zA-Z]+)\]([+-])?(?:\s+(.*))?$/.exec(block[0].trim());
    if (callout) {
      const rawKind = callout[1].toLowerCase();
      const tone = CALLOUT_TONES[rawKind] || 'note';
      const fold = callout[2] || '';
      const heading = callout[3]?.trim() || `${callout[1].charAt(0).toUpperCase()}${callout[1].slice(1)}`;
      const innerMd = block.slice(1).join('\n');
      const innerHtml = innerMd.trim() ? markdownToSafeHtml(innerMd, fmtOptions) : '';
      if (fold === '+' || fold === '-') {
        const openAttr = fold === '+' ? ' open' : '';
        html.push(`<details class="callout callout-${tone}"${openAttr}><summary class="callout-title">${escapeHtml(heading)}</summary>${innerHtml ? `<div class="callout-body">${innerHtml}</div>` : ''}</details>`);
      } else {
        html.push(`<div class="callout callout-${tone}"><div class="callout-title">${escapeHtml(heading)}</div>${innerHtml ? `<div class="callout-body">${innerHtml}</div>` : ''}</div>`);
      }
      return;
    }
    const nonEmpty = block.filter((l) => l.trim().length > 0);
    if (nonEmpty.length === 0) return;
    html.push(`<blockquote>${nonEmpty.map((l) => `<p>${inlineFormat(l, fmtOptions)}</p>`).join('\n')}</blockquote>`);
  };
  let codeLang = '';
  const closeCode = () => {
    if (!inCode) return;
    const langClass = codeLang ? ` class="language-${escapeHtml(codeLang)}" data-lang="${escapeHtml(codeLang)}"` : '';
    html.push(`<pre><code${langClass}>${codeLines.join('\n')}</code></pre>`);
    codeLines = [];
    codeLang = '';
    inCode = false;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fence = /^```([a-zA-Z0-9_+#.-]*)/.exec(line.trim());
    if (fence) {
      closeList();
      closeQuote();
      if (!inCode) {
        inCode = true;
        codeLines = [];
        codeLang = fence[1] || '';
      } else {
        closeCode();
      }
      continue;
    }
    if (inCode) {
      codeLines.push(escapeHtml(line));
      continue;
    }

    // Markdown table block.
    if (line.includes('|') && i + 1 < lines.length && /^\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1].trim()) && lines[i + 1].includes('-')) {
      closeList();
      closeQuote();
      const header = splitTableCells(line);
      html.push('<div class="table-wrap"><table><thead><tr>');
      for (const cell of header) html.push(`<th>${inlineFormat(cell, fmtOptions)}</th>`);
      html.push('</tr></thead><tbody>');
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const cells = splitTableCells(lines[i]);
        html.push('<tr>');
        for (const cell of cells) html.push(`<td>${inlineFormat(cell, fmtOptions)}</td>`);
        html.push('</tr>');
        i += 1;
      }
      i -= 1;
      html.push('</tbody></table></div>');
      continue;
    }

    if (/^(?:---|\*\*\*|___)\s*$/.test(line.trim())) {
      closeList();
      closeQuote();
      html.push('<hr>');
      continue;
    }

    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      closeList();
      closeQuote();
      const level = heading[1].length;
      html.push(`<h${level}>${inlineFormat(heading[2], fmtOptions)}</h${level}>`);
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      closeList();
      quoteLines.push(quote[1]);
      continue;
    }
    closeQuote();

    const task = /^[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line);
    if (task) {
      if (listTag !== 'tasks') { closeList(); html.push('<ul class="tasks">'); listTag = 'tasks'; }
      const checked = task[1].toLowerCase() === 'x';
      html.push(`<li class="task"><input type="checkbox" disabled${checked ? ' checked' : ''}><span>${inlineFormat(task[2], fmtOptions)}</span></li>`);
      continue;
    }

    const ulItem = /^[-*]\s+(.+)$/.exec(line);
    if (ulItem) {
      if (listTag !== 'ul') { closeList(); html.push('<ul>'); listTag = 'ul'; }
      html.push(`<li>${inlineFormat(ulItem[1], fmtOptions)}</li>`);
      continue;
    }

    const olItem = /^\d+[.)]\s+(.+)$/.exec(line);
    if (olItem) {
      if (listTag !== 'ol') { closeList(); html.push('<ol>'); listTag = 'ol'; }
      html.push(`<li>${inlineFormat(olItem[1], fmtOptions)}</li>`);
      continue;
    }

    if (!line.trim()) {
      closeList();
      continue;
    }
    closeList();
    html.push(`<p>${inlineFormat(line, fmtOptions)}</p>`);
  }
  closeList();
  closeQuote();
  closeCode();
  if (isTopLevel && (footnotes.order.length > 0 || footnotes.defs.size > 0)) {
    const ids = [...footnotes.order];
    for (const id of footnotes.defs.keys()) {
      if (!ids.includes(id)) ids.push(id);
    }
    const items = ids
      .filter((id) => footnotes.defs.has(id))
      .map((id) => {
        const slug = footnoteSlug(id);
        const body = inlineFormat(footnotes.defs.get(id), { ...options, footnotes: null });
        return `<li id="fn-${escapeHtml(slug)}">${body} <a class="fn-back" href="#fnref-${escapeHtml(slug)}">↩</a></li>`;
      });
    if (items.length > 0) {
      html.push(`<section class="footnotes"><hr><ol>${items.join('\n')}</ol></section>`);
    }
  }
  return html.join('\n');
}

function renderMetaTags(meta) {
  if (!meta || typeof meta !== 'object') return '';
  const tags = [];
  if (meta.description) tags.push(`<meta name="description" content="${escapeHtml(meta.description)}">`);
  if (meta.title) tags.push(`<meta property="og:title" content="${escapeHtml(meta.title)}">`);
  if (meta.description) tags.push(`<meta property="og:description" content="${escapeHtml(meta.description)}">`);
  if (meta.type) tags.push(`<meta property="og:type" content="${escapeHtml(meta.type)}">`);
  if (meta.url) {
    tags.push(`<meta property="og:url" content="${escapeHtml(meta.url)}">`);
    tags.push(`<link rel="canonical" href="${escapeHtml(meta.url)}">`);
  }
  if (meta.siteName) tags.push(`<meta property="og:site_name" content="${escapeHtml(meta.siteName)}">`);
  if (meta.title || meta.description) tags.push('<meta name="twitter:card" content="summary">');
  return tags.length ? `\n${tags.join('\n')}` : '';
}

export const MONOS_BRAND_SVG = '<span class="pub-brand-imgs" aria-hidden="true"><img class="pub-brand-img pub-brand-light" src="/brand-mark.png?v=3" width="22" height="22" alt=""><img class="pub-brand-img pub-brand-dark" src="/brand-mark-dark.png?v=3" width="22" height="22" alt=""></span>';

export const THEME_TOGGLE_ICONS = '<svg class="pub-icon-moon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg><svg class="pub-icon-sun" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';

const PUB_FONT_RANGES = [
  ['latin', 'U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD'],
  ['latin-ext', 'U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C4, U+2113, U+2C60-2C7F, U+A720-A7FF'],
  ['cyrillic', 'U+0301, U+0400-045F, U+0490-0491, U+04B0-04B1, U+2116'],
  ['cyrillic-ext', 'U+0460-052F, U+1C80-1C8A, U+20B4, U+2DE0-2DFF, U+A640-A69F, U+FE2E-FE2F'],
];
const fontFaces = (fonts) => fonts.flatMap(([family, slug]) => PUB_FONT_RANGES.map(([subset, range]) => (
  `  @font-face { font-family: '${family}'; font-style: normal; font-weight: 400 700; font-display: swap; src: url('/fonts/${slug}-${subset}.woff2') format('woff2'); unicode-range: ${range}; }`
))).join('\n');
const PUB_FONT_FACES = fontFaces([
  ['Manrope', 'manrope'],
  ['Golos Text', 'golos-text'],
  ['JetBrains Mono', 'jetbrains-mono'],
]);

// The fonts a note can be written in (lib/fonts.js of the frontend); `slug` is set for the ones the public pages do
// not load already.
const NOTE_FONTS = {
  'Golos Text': { stack: "'Golos Text', system-ui, sans-serif" },
  Manrope: { stack: "'Manrope', system-ui, sans-serif" },
  'Source Serif 4': { stack: "'Source Serif 4', Georgia, 'Times New Roman', serif", slug: 'source-serif-4' },
  'IBM Plex Sans': { stack: "'IBM Plex Sans', system-ui, sans-serif", slug: 'ibm-plex-sans' },
  'JetBrains Mono': { stack: "'JetBrains Mono', ui-monospace, Menlo, monospace" },
  System: { stack: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' },
};
const APPEARANCE_COLORS = {
  '--bg-secondary': ['--pub-surface', '--pub-code'],
  '--border-subtle': ['--pub-border'],
  '--text-primary': ['--pub-text', '--pub-text-strong'],
  '--text-secondary': ['--pub-muted'],
  '--blue': ['--pub-accent'],
};

/**
 * The look of the printed sheet, from the `appearance` query of the app: the palette, the note's font and its line
 * height. It arrives in an address, so nothing of it is copied into the CSS as it came: a colour is six hex digits, a
 * font is a known name, a number is a number within bounds, and whatever does not fit is left at the sheet's default.
 * The background stays white: it is paper.
 *
 * @param {unknown} raw the JSON text
 * @returns {{ lang?: string, extraCss?: string }} options for `wrapDocument`
 */
export function printAppearanceOptions(raw) {
  let value;
  try {
    value = JSON.parse(String(raw || ''));
  } catch {
    return {};
  }
  if (!value || typeof value !== 'object') return {};
  const vars = [LIGHT_THEME_VARS.trimEnd().replace(/;$/, ''), '--pub-bg: #ffffff'];
  // An older app sends the colours of the dark mode it shows: pale text would vanish on white paper.
  const colors = value.mode !== 'dark' && value.colors && typeof value.colors === 'object' ? value.colors : {};
  for (const [name, targets] of Object.entries(APPEARANCE_COLORS)) {
    if (!/^#[0-9a-f]{6}$/i.test(String(colors[name] || ''))) continue;
    for (const target of targets) vars.push(`${target}: ${colors[name]}`);
  }
  const font = Object.hasOwn(NOTE_FONTS, String(value.font)) ? NOTE_FONTS[value.font] : null;
  const lineHeight = Number(value.lineHeight);
  const fontSize = Number(value.fontSize);
  const body = [];
  if (font) body.push(`font-family: ${font.stack}`);
  if (lineHeight >= 1 && lineHeight <= 2.5) body.push(`line-height: ${lineHeight}`);
  if (Number.isFinite(fontSize) && fontSize >= 12 && fontSize <= 24) body.push(`font-size: ${fontSize}px`);
  return {
    ...(value.locale === 'ru' || value.locale === 'en' ? { lang: value.locale } : {}),
    extraCss: [
      font?.slug ? fontFaces([[value.font, font.slug]]) : '',
      // Last in the sheet and with the specificity of the rules above, so it holds on the screen, in a dark system and
      // on paper alike: the tab shows what the printer will give.
      `  :root { ${vars.join('; ')}; }`,
      `  body { background: #ffffff; color: var(--pub-text); ${body.join('; ')} }`,
      `  li.task input[type="checkbox"]:checked { background-image: ${CHECK_ICON_LIGHT}; }`,
    ].filter(Boolean).join('\n'),
  };
}

const LIGHT_THEME_VARS = `color-scheme: light;
    --pub-bg: #fbf8f1;
    --pub-surface: #f2ece0;
    --pub-surface-hover: #e8dfd0;
    --pub-surface-active: #e2d5bf;
    --pub-border: #ddd3c2;
    --pub-text: #2a241f;
    --pub-text-strong: #1c1714;
    --pub-muted: #665d55;
    --pub-accent: #a64a15;
    --pub-accent-ink: #ffffff;
    --pub-danger: #a62622;
    --pub-tip-bg: #eef4ec;
    --pub-tip-border: #4d7c4f;
    --pub-warn-bg: #faf2df;
    --pub-warn-border: #a67115;
    --pub-danger-bg: #faeae8;
    --pub-danger-border: #a62622;
    --pub-code: #f2ece0;
    --pub-mark: #f7e3a1;
    --pub-mark-text: #2a241f;`;

const DARK_THEME_VARS = `color-scheme: dark;
    --pub-bg: #1f1d1a;
    --pub-surface: #282521;
    --pub-surface-hover: #332f29;
    --pub-surface-active: #3d3730;
    --pub-border: #3d372f;
    --pub-text: #ebe3d3;
    --pub-text-strong: #f6f0e4;
    --pub-muted: #b0a493;
    --pub-accent: #e59356;
    --pub-accent-ink: #1c1714;
    --pub-danger: #f0897d;
    --pub-tip-bg: #232d22;
    --pub-tip-border: #78a87a;
    --pub-warn-bg: #322a1b;
    --pub-warn-border: #d9a441;
    --pub-danger-bg: #352321;
    --pub-danger-border: #e5796d;
    --pub-code: #2c2823;
    --pub-mark: #5b4922;
    --pub-mark-text: #f7ead0;`;

const CHECK_ICON_LIGHT = 'url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 12 12\' fill=\'none\' stroke=\'%23ffffff\' stroke-width=\'2\' stroke-linecap=\'round\' stroke-linejoin=\'round\'%3E%3Cpath d=\'M2.5 6.2 5 8.7l4.5-5\'/%3E%3C/svg%3E")';
const CHECK_ICON_DARK = 'url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 12 12\' fill=\'none\' stroke=\'%231c1714\' stroke-width=\'2\' stroke-linecap=\'round\' stroke-linejoin=\'round\'%3E%3Cpath d=\'M2.5 6.2 5 8.7l4.5-5\'/%3E%3C/svg%3E")';

export function wrapDocument(title, bodyHtml, {
  autoPrint = false,
  footer = '',
  extraCss = '',
  rawLayout = false,
  lang = 'en',
  meta = null,
  themeToggle = false,
  themeToggleLabel = 'Theme',
  topActionHtml = '',
} = {}) {
  const printHint = autoPrint
    ? `<p class="print-note">${lang === 'ru' ? 'Печать / Сохранить как PDF (Ctrl+P / Cmd+P)' : 'Print / Save as PDF (Ctrl+P / Cmd+P)'}</p>`
    : '';
  const bodyCss = rawLayout
    ? 'body { font-family: var(--pub-font-sans); margin: 0; padding: 0; color: var(--pub-text); background: var(--pub-bg); line-height: 1.65; }'
    : 'body { font-family: var(--pub-font-sans); max-width: 48rem; margin: 2.5rem auto; padding: 0 1.5rem; color: var(--pub-text); background: var(--pub-bg); line-height: 1.65; }';
  const safeThemeLabel = escapeHtml(themeToggleLabel);
  const themeInput = themeToggle
    ? `<input id="monos-theme-toggle" class="monos-theme-checkbox" type="checkbox" aria-label="${safeThemeLabel}">`
    : '';
  const inlineThemeBtn = themeToggle && !rawLayout
    ? `<div class="pub-topbar"><span class="pub-brand-mark">${MONOS_BRAND_SVG}<span>Monos</span></span><label class="pub-theme-label" for="monos-theme-toggle" title="${safeThemeLabel}" aria-label="${safeThemeLabel}">${THEME_TOGGLE_ICONS}<span class="sr-only">${safeThemeLabel}</span></label></div>`
    : '';
  return `<!doctype html>
<html lang="${escapeHtml(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#fbf8f1" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#1f1d1a" media="(prefers-color-scheme: dark)">
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" href="/icon.svg?v=3" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<title>${escapeHtml(title)}</title>${renderMetaTags(meta)}
<style>${PUB_FONT_FACES}
  :root {
    --pub-font-heading: 'Manrope', ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    --pub-font-sans: 'Golos Text', ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
    --pub-font-mono: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
    --pub-font-serif: var(--pub-font-heading);
    --pub-check-ink: %23ffffff;
    ${LIGHT_THEME_VARS}
  }
  @media (prefers-color-scheme: dark) {
    :root { ${DARK_THEME_VARS} }
  }
  :root:has(#monos-theme-toggle:checked) { ${DARK_THEME_VARS} }
  @media (prefers-color-scheme: dark) {
    :root:has(#monos-theme-toggle:checked) { ${LIGHT_THEME_VARS} }
  }
  .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
  .monos-theme-checkbox { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .pub-icon-sun { display: none; }
  .pub-icon-moon { display: block; }
  .pub-brand-imgs { display: inline-flex; width: 22px; height: 22px; flex-shrink: 0; align-items: center; justify-content: center; }
  .pub-brand-img { width: 22px; height: 22px; max-width: none; object-fit: contain; display: block; margin: 0; border-radius: 0; flex-shrink: 0; }
  .pub-brand-dark { display: none; }
  @media (prefers-color-scheme: dark) {
    .pub-icon-sun { display: block; }
    .pub-icon-moon { display: none; }
    .pub-brand-light { display: none; }
    .pub-brand-dark { display: block; }
    li.task input[type="checkbox"]:checked { background-image: ${CHECK_ICON_DARK}; }
  }
  :root:has(#monos-theme-toggle:checked) .pub-icon-sun { display: block; }
  :root:has(#monos-theme-toggle:checked) .pub-icon-moon { display: none; }
  :root:has(#monos-theme-toggle:checked) .pub-brand-light { display: none; }
  :root:has(#monos-theme-toggle:checked) .pub-brand-dark { display: block; }
  :root:has(#monos-theme-toggle:checked) li.task input[type="checkbox"]:checked { background-image: ${CHECK_ICON_DARK}; }
  @media (prefers-color-scheme: dark) {
    :root:has(#monos-theme-toggle:checked) .pub-icon-sun { display: none; }
    :root:has(#monos-theme-toggle:checked) .pub-icon-moon { display: block; }
    :root:has(#monos-theme-toggle:checked) .pub-brand-light { display: block; }
    :root:has(#monos-theme-toggle:checked) .pub-brand-dark { display: none; }
    :root:has(#monos-theme-toggle:checked) li.task input[type="checkbox"]:checked { background-image: ${CHECK_ICON_LIGHT}; }
  }
  input, button { font-family: inherit; }
  .pub-logo { display: block; flex-shrink: 0; }
  .pub-topbar { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 1.5rem; padding-bottom: 0.75rem; border-bottom: 1px solid var(--pub-border); font-family: var(--pub-font-sans); }
  .pub-brand-mark { display: inline-flex; align-items: center; gap: 0.5rem; font-family: var(--pub-font-heading); font-size: 1.05rem; font-weight: 700; color: var(--pub-text-strong); letter-spacing: -0.025em; }
  .pub-theme-label { display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; width: 2.25rem; height: 2.25rem; box-sizing: border-box; cursor: pointer; user-select: none; color: var(--pub-text); border: 1px solid var(--pub-border); background: var(--pub-surface); border-radius: 6px; }
  .pub-theme-label:hover { color: var(--pub-text-strong); background: var(--pub-surface-hover); }
  body:has(#monos-theme-toggle:focus-visible) .pub-theme-label { outline: 2px solid var(--pub-accent); outline-offset: 2px; }
  @media (max-width: 640px) {
    .pub-theme-label { width: 2.75rem; height: 2.75rem; }
  }
  ${bodyCss}
  article, main { overflow-wrap: anywhere; }
  h1, h2, h3, h4 { font-family: var(--pub-font-heading); font-weight: 700; line-height: 1.25; margin-top: 1.75em; margin-bottom: 0.6em; color: var(--pub-text-strong); letter-spacing: -0.025em; }
  h1 { margin-top: 0; font-size: clamp(1.75rem, 3.5vw, 2.25rem); }
  p { margin: 0.75rem 0; }
  pre { background: var(--pub-code); padding: 1rem; overflow-x: auto; border-radius: 6px; border: 1px solid var(--pub-border); line-height: 1.5; }
  code { font-family: var(--pub-font-mono); font-size: 0.88em; background: var(--pub-code); padding: 0.12em 0.35em; border-radius: 4px; }
  pre code { background: none; padding: 0; font-size: 0.86em; }
  blockquote { margin: 1.25em 0; padding: 0.25em 1em; border-left: 3px solid var(--pub-accent); color: var(--pub-muted); }
  .callout { margin: 1.25rem 0; padding: 0.85rem 1rem; border-radius: 6px; border: 1px solid var(--pub-border); border-left: 4px solid var(--pub-accent); background: var(--pub-surface); }
  .callout code, .callout pre { background: color-mix(in srgb, var(--pub-bg) 72%, var(--pub-code)); border-color: var(--pub-border); }
  .callout-tip { border-left-color: var(--pub-tip-border); background: var(--pub-tip-bg); }
  .callout-warning { border-left-color: var(--pub-warn-border); background: var(--pub-warn-bg); }
  .callout-danger { border-left-color: var(--pub-danger-border); background: var(--pub-danger-bg); }
  .callout-title { font-family: var(--pub-font-heading); font-size: 0.9rem; font-weight: 700; color: var(--pub-text-strong); }
  summary.callout-title { cursor: pointer; }
  .callout-body { margin-top: 0.45rem; }
  .callout-body > :first-child { margin-top: 0; }
  .callout-body > :last-child { margin-bottom: 0; }
  img { max-width: 100%; height: auto; border-radius: 6px; margin: 0.75rem 0; }
  .table-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; margin: 1.15rem 0; }
  table { border-collapse: collapse; width: 100%; font-size: 0.93em; }
  th, td { border: 1px solid var(--pub-border); padding: 0.5rem 0.75rem; text-align: left; vertical-align: top; overflow-wrap: break-word; }
  th { background: var(--pub-surface); color: var(--pub-text-strong); font-weight: 600; white-space: nowrap; }
  ul.tasks { list-style: none; padding-left: 0; }
  li.task { display: flex; align-items: flex-start; gap: 0.55rem; margin: 0.35rem 0; }
  li.task input[type="checkbox"] { -webkit-appearance: none; appearance: none; width: 1.05rem; height: 1.05rem; margin: 0.3rem 0 0; flex-shrink: 0; border-radius: 4px; border: 1.5px solid var(--pub-border); background-color: var(--pub-bg); opacity: 1; background-repeat: no-repeat; background-position: center; background-size: 0.75rem 0.75rem; }
  li.task input[type="checkbox"]:checked { border-color: var(--pub-accent); background-color: var(--pub-accent); background-image: ${CHECK_ICON_LIGHT}; }
  li.task input[type="checkbox"]:checked + span { text-decoration: line-through; color: var(--pub-muted); }
  hr { border: 0; border-top: 1px solid var(--pub-border); margin: 2rem 0; }
  a { color: var(--pub-accent); text-underline-offset: 2px; }
  .share-copy-link { color: var(--pub-accent); text-decoration: none; font-weight: 500; }
  .share-copy-link:hover { text-decoration: underline; }
  mark { background: var(--pub-mark); color: var(--pub-mark-text); padding: 0 0.15em; border-radius: 3px; }
  .wiki { text-decoration: underline dotted; }
  .footnotes { margin-top: 2rem; font-size: 0.9em; color: var(--pub-muted); }
  .footnotes ol { padding-left: 1.25rem; }
  .fn-ref, .fn-back { text-decoration: none; }
  .embed-file { display: inline-block; padding: 0.2rem 0.5rem; border: 1px solid var(--pub-border); border-radius: 6px; background: var(--pub-surface); font-size: 0.9em; }
  .note-section { page-break-after: always; }
  .note-section:last-child { page-break-after: auto; }
  .meta { display: flex; flex-wrap: wrap; align-items: center; gap: 0.45rem; color: var(--pub-muted); font-size: 0.82rem; margin: -0.15rem 0 1.5rem; font-family: var(--pub-font-sans); }
  .meta-pill { display: inline-flex; align-items: center; padding: 0.18rem 0.55rem; border-radius: 6px; border: 1px solid var(--pub-border); background: var(--pub-surface); color: var(--pub-text); text-decoration: none; }
  .meta-tag { color: var(--pub-muted); }
  .meta-link { color: var(--pub-accent); }
  .meta-link:hover { background: var(--pub-surface-hover); }
  .pub-center-shell { min-height: 100dvh; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 1.25rem; padding: 1.5rem; box-sizing: border-box; }
  .pub-card-brand { display: inline-flex; align-items: center; gap: 0.5rem; font-family: var(--pub-font-heading); font-size: 1.15rem; font-weight: 700; color: var(--pub-text-strong); letter-spacing: -0.025em; }
  .pub-card { width: 100%; max-width: 24rem; box-sizing: border-box; margin: 0; padding: 1.5rem; border: 1px solid var(--pub-border); border-radius: 10px; background: var(--pub-surface); font-family: var(--pub-font-sans); }
  .pub-card h1 { font-size: 1.35rem; margin: 0 0 0.6rem; }
  .pub-card p { color: var(--pub-muted); font-size: 0.92rem; margin: 0 0 1rem; }
  .pub-card .pub-error { color: var(--pub-danger); font-weight: 500; }
  .pub-card label { display: block; font-size: 0.85rem; font-weight: 600; color: var(--pub-text-strong); margin-bottom: 0.35rem; }
  .pub-card input[type="password"] { width: 100%; box-sizing: border-box; min-height: 2.75rem; padding: 0.55rem 0.75rem; border: 1px solid var(--pub-border); background: var(--pub-bg); color: var(--pub-text); border-radius: 6px; margin-bottom: 0.85rem; font-size: 1rem; }
  .pub-card input[type="password"]:focus-visible { outline: 2px solid var(--pub-accent); outline-offset: 1px; }
  .pub-card button { width: 100%; min-height: 2.75rem; padding: 0.6rem 1rem; border: 0; border-radius: 6px; background: var(--pub-accent); color: var(--pub-accent-ink); font-size: 0.95rem; font-weight: 600; cursor: pointer; }
  .pub-card button:focus-visible { outline: 2px solid var(--pub-text-strong); outline-offset: 2px; }
  .share-footer { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem 1rem; margin-top: 3rem; padding-top: 1rem; border-top: 1px solid var(--pub-border); color: var(--pub-muted); font-size: 0.82rem; font-family: var(--pub-font-sans); }
  .print-note { font-family: var(--pub-font-sans); font-size: 0.82rem; color: var(--pub-muted); margin-bottom: 1.5rem; }
  @media print {
    :root, :root:has(#monos-theme-toggle:checked) {
      color-scheme: light;
      --pub-bg: #ffffff;
      --pub-surface: #f4f4f4;
      --pub-surface-hover: #eaeaea;
      --pub-surface-active: #e0e0e0;
      --pub-border: #cccccc;
      --pub-text: #111111;
      --pub-text-strong: #000000;
      --pub-muted: #555555;
      --pub-accent: #8c3d0f;
      --pub-accent-ink: #ffffff;
      --pub-danger: #991f1b;
      --pub-tip-bg: #eef4ec;
      --pub-tip-border: #4d7c4f;
      --pub-warn-bg: #faf2df;
      --pub-warn-border: #a67115;
      --pub-danger-bg: #faeae8;
      --pub-danger-border: #a62622;
      --pub-code: #f4f4f4;
      --pub-mark: #f7e3a1;
      --pub-mark-text: #111111;
    }
    body { background: #ffffff; color: #111111; max-width: none; margin: 0; padding: 0; }
    .print-note, .share-footer, .pub-topbar, .pub-theme-label { display: none; }
    pre { white-space: pre-wrap; }
    .callout { break-inside: avoid; }
  }
  ${extraCss}
</style>
</head>
<body>
${themeInput}${inlineThemeBtn}${topActionHtml}${printHint}${bodyHtml}${footer ? `<footer class="share-footer">${footer}</footer>` : ''}
</body>
</html>`;
}

export function renderPrintableNote(note, options = {}) {
  const title = resolveNoteTitle(note.content, note.path);
  const metaBar = renderMetaBar(note.content);
  const bodyHtml = markdownToSafeHtml(stripLeadingH1(note.content, title), options);
  const body = `<article><h1>${escapeHtml(title)}</h1>${metaBar}${bodyHtml}</article>`;
  return wrapDocument(title, body, options);
}

export function renderPrintableTree(notes, title = 'Monos Cloud', options = {}) {
  const sections = notes.map((note) => {
    const noteTitle = resolveNoteTitle(note.content, note.path);
    const bodyHtml = markdownToSafeHtml(stripLeadingH1(note.content, noteTitle), options);
    return `<section class="note-section"><h1>${escapeHtml(noteTitle)}</h1><div class="meta"><span class="meta-pill">${escapeHtml(note.path)}</span></div>${bodyHtml}</section>`;
  }).join('\n');
  return wrapDocument(title, sections, options);
}
