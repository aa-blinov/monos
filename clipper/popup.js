const $ = (id) => document.getElementById(id);
const DEFAULTS = {
  endpoint: 'https://monos.blinov.monster',
  token: '',
  folder: 'clips',
  tags: '',
  captureImages: true,
  includeScreenshot: false,
  imageHostsDeclined: false,
};

// Chrome's answer is remembered: a person who said no is not asked again on every clip.
let imageHostsDeclined = false;

function setStatus(message, tone = '', linkUrl = '', linkLabel = 'Open note') {
  const el = $('status');
  el.textContent = message;
  if (linkUrl && /^https?:\/\//i.test(linkUrl)) {
    const sep = document.createTextNode(' ');
    const a = document.createElement('a');
    a.href = linkUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = linkLabel;
    el.appendChild(sep);
    el.appendChild(a);
  }
  if (tone) el.dataset.tone = tone;
  else delete el.dataset.tone;
}

async function requestOrigins(origins) {
  try {
    return Boolean(await chrome.permissions.request({ origins }));
  } catch {
    return false;
  }
}

async function ensureHostPermission(endpoint) {
  if (!chrome.permissions?.request) return true;
  let u;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  const origins = [`${u.protocol}//${u.hostname}/*`];
  if (await chrome.permissions.contains({ origins })) return true;
  return requestOrigins(origins);
}

async function loadSettings() {
  const stored = await chrome.storage.local.get(DEFAULTS);
  $('endpoint').value = stored.endpoint || DEFAULTS.endpoint;
  $('token').value = stored.token || '';
  $('folder').value = stored.folder || DEFAULTS.folder;
  $('tags').value = stored.tags || '';
  $('captureImages').checked = stored.captureImages !== false;
  $('includeScreenshot').checked = Boolean(stored.includeScreenshot);
  imageHostsDeclined = Boolean(stored.imageHostsDeclined);
  void loadCloudFolders();
}

async function saveSettings() {
  await chrome.storage.local.set({
    endpoint: $('endpoint').value.trim().replace(/\/$/, ''),
    token: $('token').value.trim(),
    folder: $('folder').value.trim(),
    tags: $('tags').value.trim(),
    captureImages: $('captureImages').checked,
    includeScreenshot: $('includeScreenshot').checked,
    imageHostsDeclined,
  });
}

async function loadCloudFolders() {
  const endpoint = $('endpoint').value.trim().replace(/\/$/, '');
  const token = $('token').value.trim();
  if (!endpoint || !token) return;
  try {
    const res = await fetch(`${endpoint}/api/cloud/clip/folders`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return;
    const data = await res.json();
    const list = $('folderList');
    list.innerHTML = '';
    for (const folder of data.folders || []) {
      const opt = document.createElement('option');
      opt.value = folder;
      list.appendChild(opt);
    }
  } catch {
    // ignore background folder fetch error
  }
}

// Executed inside the active tab to serialize DOM content cleanly into Markdown.
function extractPagePayload(captureImages) {
  function nodeToMd(node) {
    if (!node) return '';
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1) return '';
    const tag = node.tagName.toLowerCase();
    if (['script', 'style', 'nav', 'footer', 'aside', 'noscript', 'svg', 'iframe', 'form'].includes(tag)) return '';
    const children = () => [...node.childNodes].map(nodeToMd).join('');
    if (/^h[1-6]$/.test(tag)) return `\n\n${'#'.repeat(Number(tag[1]))} ${children().replace(/\s+/g, ' ').trim()}\n\n`;
    if (tag === 'p' || tag === 'section' || tag === 'article' || tag === 'div') return `${children()}\n\n`;
    if (tag === 'br') return '\n';
    if (tag === 'hr') return '\n\n---\n\n';
    if (tag === 'strong' || tag === 'b') return `**${children().trim()}**`;
    if (tag === 'em' || tag === 'i') return `*${children().trim()}*`;
    if (tag === 'del' || tag === 's') return `~~${children().trim()}~~`;
    if (tag === 'code' && node.parentElement?.tagName?.toLowerCase() !== 'pre') return `\`${node.textContent || ''}\``;
    if (tag === 'pre') return `\n\n\`\`\`\n${node.textContent || ''}\n\`\`\`\n\n`;
    if (tag === 'blockquote') {
      const text = children().trim();
      return text ? `\n\n${text.split('\n').map((l) => `> ${l}`).join('\n')}\n\n` : '';
    }
    if (tag === 'a') {
      const href = node.href || '';
      const label = children().replace(/\s+/g, ' ').trim() || href;
      return /^https?:|^mailto:/i.test(href) ? `[${label}](${href})` : label;
    }
    if (tag === 'img') {
      const src = node.currentSrc || node.src || '';
      const alt = (node.alt || '').trim();
      return src && /^https?:/i.test(src) ? `![${alt}](${src})` : '';
    }
    if (tag === 'ul' || tag === 'ol') {
      const items = [...node.children].filter((el) => el.tagName?.toLowerCase() === 'li');
      return `\n\n${items.map((li, i) => `${tag === 'ol' ? `${i + 1}.` : '-'} ${nodeToMd(li).replace(/\s+/g, ' ').trim()}`).join('\n')}\n\n`;
    }
    if (tag === 'table') {
      const rows = [...node.querySelectorAll('tr')].map((tr) =>
        [...tr.querySelectorAll('th,td')].map((cell) => cell.innerText.replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|')),
      ).filter((r) => r.length > 0);
      if (!rows.length) return '';
      const sep = rows[0].map(() => '---');
      return `\n\n| ${rows[0].join(' | ')} |\n| ${sep.join(' | ')} |\n${rows.slice(1).map((r) => `| ${r.join(' | ')} |`).join('\n')}\n\n`;
    }
    return children();
  }

  const root = document.querySelector('article, main, [role="main"]') || document.body;
  const markdown = nodeToMd(root).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const selection = String(window.getSelection?.() || '').trim();

  const images = [];
  const failedImageUrls = [];
  if (captureImages) {
    const els = [...root.querySelectorAll('img')].slice(0, 15);
    for (let i = 0; i < els.length; i += 1) {
      const img = els[i];
      const src = img.currentSrc || img.src || '';
      if (!src || !/^https?:/i.test(src) || !img.complete || img.naturalWidth < 120) continue;
      try {
        const canvas = document.createElement('canvas');
        const maxW = 1400;
        const scale = img.naturalWidth > maxW ? maxW / img.naturalWidth : 1;
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/webp', 0.84);
        if (dataUrl.startsWith('data:image/') && dataUrl.length < 4_000_000) {
          images.push({ url: src, name: `clip-${i + 1}.webp`, dataUrl });
        }
      } catch {
        if (failedImageUrls.length < 10 && !failedImageUrls.includes(src)) {
          failedImageUrls.push(src);
        }
      }
    }
  }

  return {
    title: document.title,
    url: window.location.href,
    markdown,
    selection,
    images,
    failedImageUrls,
  };
}

function setButtonsDisabled(disabled) {
  for (const id of ['clipArticle', 'clipSelection', 'clipBookmark', 'clipScreenshot']) {
    $(id).disabled = disabled;
  }
}

async function clip(mode) {
  setStatus('Clipping…');
  setButtonsDisabled(true);
  try {
    const endpoint = $('endpoint').value.trim().replace(/\/$/, '');
    const token = $('token').value.trim();
    if (!endpoint || !token) {
      setStatus('Enter server URL and token first.', 'error');
      return;
    }
    // Pictures live on other hosts than the page. Chrome asks only from a click, before any other wait, so
    // both questions are one.
    const wantsImages = mode === 'article' && $('captureImages').checked;
    const imagesAllowed = wantsImages && !imageHostsDeclined && await requestOrigins(['https://*/*', 'http://*/*']);
    if (wantsImages && !imagesAllowed) imageHostsDeclined = true;
    const allowed = imagesAllowed || await ensureHostPermission(endpoint);
    if (!allowed) {
      setStatus('Host permission denied for server URL.', 'error');
      return;
    }
    await saveSettings();

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) {
      setStatus('No active tab.', 'error');
      return;
    }

    let screenshotDataUrl = '';
    let screenshotWarning = '';
    const wantsScreenshot = mode === 'screenshot' || (mode === 'article' && $('includeScreenshot').checked);
    if (wantsScreenshot) {
      const cap = await chrome.runtime.sendMessage({ type: 'captureScreenshot' });
      if (!cap?.ok) {
        if (mode === 'screenshot') {
          setStatus(cap?.error || 'Screenshot failed.', 'error');
          return;
        }
        screenshotWarning = ' (screenshot skipped)';
      } else {
        screenshotDataUrl = cap.dataUrl;
      }
    }

    let extracted = { title: tab.title || '', url: tab.url || '', markdown: '', selection: '', images: [], failedImageUrls: [] };
    if (mode !== 'bookmark' && mode !== 'screenshot') {
      const [result] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: extractPagePayload,
        args: [$('captureImages').checked],
      });
      if (result?.result) extracted = result.result;
    }

    let imagesLeft = 0;
    if (wantsImages && Array.isArray(extracted.failedImageUrls) && extracted.failedImageUrls.length) {
      const candidates = extracted.failedImageUrls.slice(0, 8);
      const savedBefore = extracted.images.length;
      for (let i = 0; i < candidates.length; i += 1) {
        const imgUrl = candidates[i];
        try {
          const fetched = await chrome.runtime.sendMessage({ type: 'fetchImageAsDataUrl', url: imgUrl });
          if (fetched?.ok && fetched.dataUrl) {
            const ext = (fetched.mime || '').split('/')[1]?.replace('jpeg', 'jpg').replace(/[^a-z0-9]/g, '') || 'img';
            extracted.images.push({ url: imgUrl, name: `clip-ext-${i + 1}.${ext}`, dataUrl: fetched.dataUrl });
          }
        } catch {
          // Counted below and said in the status line.
        }
      }
      imagesLeft = extracted.failedImageUrls.length - (extracted.images.length - savedBefore);
    }

    const title = $('title').value.trim() || extracted.title || tab.title || 'Clip';
    const folder = $('folder').value.trim() || 'clips';
    const tags = $('tags').value.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean);

    const url = `${endpoint}/api/cloud/clip`;
    const body = {
      title,
      folder,
      tags,
      sourceUrl: extracted.url,
      selectedText: mode === 'selection' && extracted.selection ? [extracted.selection] : [],
      markdown: mode === 'bookmark' ? `[${title}](${extracted.url})` : (mode === 'article' ? extracted.markdown : ''),
      ...(screenshotDataUrl ? { screenshotDataUrl } : {}),
      ...(mode === 'article' && extracted.images.length ? { images: extracted.images } : {}),
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-Monos-Clip-Token': token,
      },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setStatus(data.detail || `Error ${res.status}`, 'error');
      return;
    }
    const extra = data.attachmentsSaved ? ` (+${data.attachmentsSaved} files)` : '';
    const noteUrl = data.id ? `${endpoint}/notes/${encodeURIComponent(data.id)}` : `${endpoint}/`;
    const left = imagesLeft > 0 ? ` (${imagesLeft} images stay as links)` : '';
    setStatus(`Saved: ${data.path || title}${extra}${left}${screenshotWarning}`, 'ok', noteUrl, 'Open note');
    void loadCloudFolders();
  } catch (err) {
    setStatus(err?.message || 'Clip failed.', 'error');
  } finally {
    setButtonsDisabled(false);
  }
}

$('clipArticle').addEventListener('click', () => void clip('article'));
$('clipSelection').addEventListener('click', () => void clip('selection'));
$('clipBookmark').addEventListener('click', () => void clip('bookmark'));
$('clipScreenshot').addEventListener('click', () => void clip('screenshot'));
// Turning pictures on again is asking again.
$('captureImages').addEventListener('change', () => { imageHostsDeclined = false; });
$('endpoint').addEventListener('blur', () => void loadCloudFolders());
$('token').addEventListener('blur', () => void loadCloudFolders());
void loadSettings();
