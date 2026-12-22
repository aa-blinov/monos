import { parseFrontmatter } from '../../../../webui/frontend/src/lib/frontmatter.js';

// Safe, self-contained HTML printer for Cloud notes: escapes all raw HTML from
// note bodies so scripts or event handlers can never execute inside a printed
// document or bundle.

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function inlineFormat(text) {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  out = out.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '<span class="wiki">$2</span>');
  out = out.replace(/\[\[([^\]]+)\]\]/g, '<span class="wiki">$1</span>');
  return out;
}

function markdownToSafeHtml(content) {
  const withoutFm = String(content ?? '').replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
  const lines = withoutFm.split(/\r?\n/);
  const html = [];
  let inCode = false;
  let inList = false;

  const closeList = () => {
    if (inList) { html.push('</ul>'); inList = false; }
  };

  for (const line of lines) {
    if (/^```/.test(line.trim())) {
      closeList();
      if (!inCode) { html.push('<pre><code>'); inCode = true; }
      else { html.push('</code></pre>'); inCode = false; }
      continue;
    }
    if (inCode) {
      html.push(`${escapeHtml(line)}\n`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/.exec(line);
    if (heading) {
      closeList();
      const level = heading[1].length;
      html.push(`<h${level}>${inlineFormat(heading[2])}</h${level}>`);
      continue;
    }
    const item = /^[-*]\s+(.+)$/.exec(line);
    if (item) {
      if (!inList) { html.push('<ul>'); inList = true; }
      html.push(`<li>${inlineFormat(item[1])}</li>`);
      continue;
    }
    if (!line.trim()) {
      closeList();
      continue;
    }
    closeList();
    html.push(`<p>${inlineFormat(line)}</p>`);
  }
  closeList();
  if (inCode) html.push('</code></pre>');
  return html.join('\n');
}

function wrapDocument(title, bodyHtml) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: Georgia, serif; max-width: 46rem; margin: 2rem auto; padding: 0 1.5rem; color: #1d2021; line-height: 1.6; }
  h1, h2, h3 { line-height: 1.25; }
  pre { background: #f2f0ea; padding: 1rem; overflow-x: auto; border-radius: 6px; }
  code { font-family: ui-monospace, monospace; font-size: 0.92em; }
  .wiki { text-decoration: underline; }
  .note-section { page-break-after: always; }
  .note-section:last-child { page-break-after: auto; }
  .meta { color: #665c54; font-size: 0.85em; margin-bottom: 1.5rem; }
</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
}

export function renderPrintableNote(note) {
  const fm = parseFrontmatter(note.content ?? '');
  const title = fm.title || note.path.split('/').pop().replace(/\.md$/i, '');
  const metaParts = [];
  if (fm.category) metaParts.push(fm.category);
  if (fm.tags?.length) metaParts.push(fm.tags.map((t) => `#${t}`).join(' '));
  const body = `<article><h1>${escapeHtml(title)}</h1>${metaParts.length ? `<div class="meta">${escapeHtml(metaParts.join('  '))}</div>` : ''}${markdownToSafeHtml(note.content)}</article>`;
  return wrapDocument(title, body);
}

export function renderPrintableTree(notes, title = 'Monos Cloud') {
  const sections = notes.map((note) => {
    const fm = parseFrontmatter(note.content ?? '');
    const noteTitle = fm.title || note.path.split('/').pop().replace(/\.md$/i, '');
    return `<section class="note-section"><h1>${escapeHtml(noteTitle)}</h1><div class="meta">${escapeHtml(note.path)}</div>${markdownToSafeHtml(note.content)}</section>`;
  }).join('\n');
  return wrapDocument(title, sections);
}
