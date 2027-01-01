// Service worker for Monos Clipper: handles screenshot capture and cross-origin image fetches.
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x2000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'captureScreenshot') {
    chrome.tabs.captureVisibleTab(null, { format: 'png' }, (dataUrl) => {
      if (chrome.runtime.lastError || !dataUrl) {
        sendResponse({ ok: false, error: chrome.runtime.lastError?.message || 'Capture failed' });
        return;
      }
      sendResponse({ ok: true, dataUrl });
    });
    return true;
  }

  if (message?.type === 'fetchImageAsDataUrl') {
    const rawUrl = String(message.url || '').trim();
    if (!/^https?:\/\//i.test(rawUrl)) {
      sendResponse({ ok: false, error: 'Invalid URL' });
      return false;
    }
    fetch(rawUrl, { credentials: 'omit' })
      .then(async (res) => {
        if (!res.ok) {
          sendResponse({ ok: false, error: `HTTP ${res.status}` });
          return;
        }
        const mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (!mime.startsWith('image/')) {
          sendResponse({ ok: false, error: 'Not an image' });
          return;
        }
        const buf = await res.arrayBuffer();
        if (buf.byteLength === 0 || buf.byteLength > MAX_IMAGE_BYTES) {
          sendResponse({ ok: false, error: 'Image size out of range' });
          return;
        }
        sendResponse({ ok: true, dataUrl: `data:${mime};base64,${arrayBufferToBase64(buf)}`, mime });
      })
      .catch((err) => {
        sendResponse({ ok: false, error: err?.message || 'Fetch failed' });
      });
    return true;
  }

  return false;
});
