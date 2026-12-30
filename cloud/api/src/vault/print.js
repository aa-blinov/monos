import { parseFrontmatter, parseNoteExtras, splitFrontmatter } from '../../../../webui/frontend/src/lib/frontmatter.js';

// Safe, self-contained HTML printer and public-share renderer for Cloud notes.
// Escapes all raw HTML from note bodies so scripts or event handlers can never
// execute inside a printed document, export bundle, or public `/s/:token` page.

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function safeHref(url) {
  const s = String(url ?? '').trim();
  if (/^(https?:|mailto:|#)/i.test(s)) return s;
  if (s.startsWith('/s/') || s.startsWith('_attachments/')) return s;
  return '';
}

function safeImageSrc(url, resolveImage) {
  const s = String(url ?? '').trim();
  if (typeof resolveImage === 'function') {
    const resolved = resolveImage(s);
    if (resolved) return resolved;
  }
  if (/^(https?:|data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,)/i.test(s)) return s;
  if (s.startsWith('/s/') || s.startsWith('/api/cloud/attachments/')) return s;
  return '';
}

function inlineFormat(text, { resolveImage, resolveLink, resolveWikiLink } = {}) {
  const tokens = [];
  const stash = (html) => {
    const key = `\u0000I${tokens.length}\u0000`;
    tokens.push(html);
    return key;
  };

  let src = String(text ?? '').replace(/\u0000/g, '');
  src = src.replace(/`([^`]+)`/g, (_, code) => stash(`<code>${escapeHtml(code)}</code>`));
  src = src.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (_, alt, target) => {
    const imgSrc = safeImageSrc(target, resolveImage);
    if (!imgSrc) return stash(escapeHtml(alt));
    return stash(`<img src="${escapeHtml(imgSrc)}" alt="${escapeHtml(alt)}" loading="lazy">`);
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

export function markdownToSafeHtml(content, options = {}) {
  const withoutFm = splitFrontmatter(String(content ?? '')).body;
  const lines = withoutFm.split(/\r?\n/);
  const html = [];
  let inCode = false;
  let listTag = '';
  let inQuote = false;

  const closeList = () => {
    if (listTag) { html.push(`</${listTag}>`); listTag = ''; }
  };
  const closeQuote = () => {
    if (inQuote) { html.push('</blockquote>'); inQuote = false; }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^```/.test(line.trim())) {
      closeList();
      closeQuote();
      if (!inCode) { html.push('<pre><code>'); inCode = true; }
      else { html.push('</code></pre>'); inCode = false; }
      continue;
    }
    if (inCode) {
      html.push(`${escapeHtml(line)}\n`);
      continue;
    }

    // Markdown table block.
    if (line.includes('|') && i + 1 < lines.length && /^\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1].trim()) && lines[i + 1].includes('-')) {
      closeList();
      closeQuote();
      const header = splitTableCells(line);
      html.push('<table><thead><tr>');
      for (const cell of header) html.push(`<th>${inlineFormat(cell, options)}</th>`);
      html.push('</tr></thead><tbody>');
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const cells = splitTableCells(lines[i]);
        html.push('<tr>');
        for (const cell of cells) html.push(`<td>${inlineFormat(cell, options)}</td>`);
        html.push('</tr>');
        i += 1;
      }
      i -= 1;
      html.push('</tbody></table>');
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
      html.push(`<h${level}>${inlineFormat(heading[2], options)}</h${level}>`);
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      closeList();
      if (!inQuote) { html.push('<blockquote>'); inQuote = true; }
      html.push(`<p>${inlineFormat(quote[1], options)}</p>`);
      continue;
    }
    closeQuote();

    const task = /^[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line);
    if (task) {
      if (listTag !== 'ul') { closeList(); html.push('<ul class="tasks">'); listTag = 'ul'; }
      const checked = task[1].toLowerCase() === 'x';
      html.push(`<li class="task"><input type="checkbox" disabled${checked ? ' checked' : ''}> <span>${inlineFormat(task[2], options)}</span></li>`);
      continue;
    }

    const ulItem = /^[-*]\s+(.+)$/.exec(line);
    if (ulItem) {
      if (listTag !== 'ul') { closeList(); html.push('<ul>'); listTag = 'ul'; }
      html.push(`<li>${inlineFormat(ulItem[1], options)}</li>`);
      continue;
    }

    const olItem = /^\d+[.)]\s+(.+)$/.exec(line);
    if (olItem) {
      if (listTag !== 'ol') { closeList(); html.push('<ol>'); listTag = 'ol'; }
      html.push(`<li>${inlineFormat(olItem[1], options)}</li>`);
      continue;
    }

    if (!line.trim()) {
      closeList();
      continue;
    }
    closeList();
    html.push(`<p>${inlineFormat(line, options)}</p>`);
  }
  closeList();
  closeQuote();
  if (inCode) html.push('</code></pre>');
  return html.join('\n');
}

export function wrapDocument(title, bodyHtml, { autoPrint = false, footer = '', extraCss = '', rawLayout = false } = {}) {
  const printHint = autoPrint ? '<p class="print-note">Print / Save as PDF (Ctrl+P / Cmd+P)</p>' : '';
  const bodyCss = rawLayout
    ? 'body { font-family: Georgia, "Times New Roman", serif; margin: 0; padding: 0; color: #2a241f; background: #fbf8f1; line-height: 1.65; }'
    : 'body { font-family: Georgia, "Times New Roman", serif; max-width: 46rem; margin: 2.5rem auto; padding: 0 1.5rem; color: #2a241f; background: #fbf8f1; line-height: 1.65; }';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light; }
  ${bodyCss}
  h1, h2, h3, h4 { line-height: 1.25; margin-top: 1.6em; }
  h1 { margin-top: 0; font-size: 2rem; }
  pre { background: #f2ece0; padding: 1rem; overflow-x: auto; border-radius: 6px; border: 1px solid #e2d9c8; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.9em; background: #f2ece0; padding: 0.1em 0.3em; border-radius: 3px; }
  pre code { background: none; padding: 0; }
  blockquote { margin: 1em 0; padding: 0.2em 1em; border-left: 3px solid #c96a2b; color: #5c534a; }
  img { max-width: 100%; height: auto; border-radius: 6px; margin: 0.75rem 0; }
  table { border-collapse: collapse; width: 100%; margin: 1rem 0; font-size: 0.95em; }
  th, td { border: 1px solid #ddd3c2; padding: 0.45rem 0.7rem; text-align: left; }
  th { background: #f2ece0; }
  ul.tasks { list-style: none; padding-left: 0.4rem; }
  li.task input { margin-right: 0.4rem; }
  hr { border: 0; border-top: 1px solid #ddd3c2; margin: 1.8rem 0; }
  a { color: #b55319; }
  mark { background: #f7e3a1; padding: 0 0.15em; border-radius: 2px; }
  .wiki { text-decoration: underline dotted; }
  .note-section { page-break-after: always; }
  .note-section:last-child { page-break-after: auto; }
  .meta { color: #756b62; font-size: 0.85em; margin-bottom: 1.5rem; font-family: ui-sans-serif, system-ui, sans-serif; }
  .share-footer { margin-top: 3rem; padding-top: 1rem; border-top: 1px solid #e2d9c8; color: #756b62; font-size: 0.8em; font-family: ui-sans-serif, system-ui, sans-serif; }
  .print-note { font-family: ui-sans-serif, system-ui, sans-serif; font-size: 0.8em; color: #756b62; margin-bottom: 1.5rem; }
  @media print {
    body { background: #ffffff; max-width: none; margin: 0; padding: 0; }
    .print-note, .share-footer { display: none; }
    pre { white-space: pre-wrap; }
  }
  ${extraCss}
</style>
</head>
<body>
${printHint}${bodyHtml}${footer ? `<footer class="share-footer">${footer}</footer>` : ''}
</body>
</html>`;
}

export function renderPrintableNote(note, options = {}) {
  const fm = parseFrontmatter(note.content ?? '');
  const extras = parseNoteExtras(note.content ?? '');
  const title = fm.title || note.path.split('/').pop().replace(/\.md$/i, '');
  const metaParts = [];
  if (fm.category) metaParts.push(fm.category);
  if (fm.tags?.length) metaParts.push(fm.tags.map((t) => `#${t}`).join(' '));
  if (extras.sourceUrl) metaParts.push(extras.sourceUrl);
  const body = `<article><h1>${escapeHtml(title)}</h1>${metaParts.length ? `<div class="meta">${escapeHtml(metaParts.join('  '))}</div>` : ''}${markdownToSafeHtml(note.content, options)}</article>`;
  return wrapDocument(title, body, options);
}

export function renderPrintableTree(notes, title = 'Monos Cloud', options = {}) {
  const sections = notes.map((note) => {
    const fm = parseFrontmatter(note.content ?? '');
    const noteTitle = fm.title || note.path.split('/').pop().replace(/\.md$/i, '');
    return `<section class="note-section"><h1>${escapeHtml(noteTitle)}</h1><div class="meta">${escapeHtml(note.path)}</div>${markdownToSafeHtml(note.content, options)}</section>`;
  }).join('\n');
  return wrapDocument(title, sections, options);
}
