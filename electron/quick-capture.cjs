const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { backgroundNotice } = require('./notify.cjs');

const MAX_CONTENT_CHARS = 20000;
const SHORTCUT_CANDIDATES = ['Alt+Space', 'CommandOrControl+Shift+Space'];

function registerQuickCaptureShortcut(globalShortcut, onTrigger) {
  if (!globalShortcut || typeof globalShortcut.register !== 'function') return null;
  for (const accelerator of SHORTCUT_CANDIDATES) {
    try {
      const ok = globalShortcut.register(accelerator, onTrigger);
      if (ok) return accelerator;
    } catch {
      // Try next fallback accelerator.
    }
  }
  return null;
}

function buildQuickCapturePayload(raw, locale = 'en') {
  const input = raw && typeof raw === 'object' ? raw : {};
  const rawTitle = String(input.title || '').replace(/\r?\n/g, ' ').trim().slice(0, 120);
  const rawContent = String(input.content || '').replace(/\r\n/g, '\n').trim();
  if (!rawTitle && !rawContent) {
    return { ok: false, error: locale === 'ru' ? 'Введите текст заметки' : 'Write something first' };
  }
  if (rawTitle.length + rawContent.length > MAX_CONTENT_CHARS) {
    return { ok: false, error: locale === 'ru' ? 'Заметка слишком длинная' : 'Note is too long' };
  }
  const fallbackTitle = locale === 'ru' ? 'Быстрая заметка' : 'Quick note';
  const derivedTitle = rawContent ? rawContent.split('\n')[0].trim().slice(0, 80) : '';
  const title = rawTitle || derivedTitle || fallbackTitle;
  const tags = Array.isArray(input.tags)
    ? input.tags.map((t) => String(t || '').trim().replace(/^#/, '')).filter(Boolean).slice(0, 10)
    : [];
  return {
    ok: true,
    body: {
      title,
      category: '',
      tags,
      content: rawContent ? `${rawContent}\n` : '',
    },
  };
}

function createQuickCaptureController({
  BrowserWindow,
  Notification,
  session,
  appOriginGetter,
  localeGetter,
  isMainWindowFocused,
  onNoteCreated,
}) {
  let captureWindow = null;
  const htmlUrl = pathToFileURL(path.join(__dirname, 'quick-capture.html')).href;

  function ensureWindow() {
    if (captureWindow && !captureWindow.isDestroyed()) return captureWindow;
    captureWindow = new BrowserWindow({
      width: 520,
      height: 220,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      resizable: false,
      skipTaskbar: true,
      show: false,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        preload: path.join(__dirname, 'quick-capture-preload.cjs'),
      },
    });
    captureWindow.on('blur', () => {
      if (captureWindow && !captureWindow.isDestroyed() && captureWindow.isVisible()) {
        captureWindow.hide();
      }
    });
    captureWindow.on('closed', () => {
      captureWindow = null;
    });
    void captureWindow.loadURL(htmlUrl);
    return captureWindow;
  }

  function isSenderAllowed(event) {
    const sender = event?.sender;
    if (!sender || sender.isDestroyed()) return false;
    if (!captureWindow || captureWindow.isDestroyed()) return false;
    if (sender !== captureWindow.webContents) return false;
    const frameUrl = event.senderFrame ? event.senderFrame.url : sender.getURL();
    return String(frameUrl || '').startsWith(htmlUrl);
  }

  function toggle() {
    const win = ensureWindow();
    if (win.isVisible()) {
      win.hide();
      return false;
    }
    if (typeof win.center === 'function') win.center();
    win.show();
    win.focus();
    return true;
  }

  function close() {
    if (captureWindow && !captureWindow.isDestroyed()) captureWindow.hide();
  }

  function destroy() {
    if (captureWindow && !captureWindow.isDestroyed()) captureWindow.destroy();
    captureWindow = null;
  }

  async function submit(raw) {
    const locale = localeGetter ? localeGetter() : 'en';
    const built = buildQuickCapturePayload(raw, locale);
    if (!built.ok) return built;
    const origin = URL.canParse(appOriginGetter?.()) ? new URL(appOriginGetter()).origin : '';
    if (!origin) return { ok: false, error: locale === 'ru' ? 'Нет адреса сервера' : 'Missing server URL' };
    try {
      const response = await session.defaultSession.fetch(`${origin}/api/cloud/notes`, {
        method: 'POST',
        // A request from the main process carries no Origin, and the server refuses such a write.
        headers: { 'Content-Type': 'application/json', Origin: origin },
        body: JSON.stringify(built.body),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        return { ok: false, error: data.detail || `HTTP ${response.status}` };
      }
      close();
      onNoteCreated?.(data);
      const notice = backgroundNotice(
        {
          title: locale === 'ru' ? 'Заметка сохранена' : 'Note saved',
          body: built.body.title,
        },
        {
          focused: Boolean(isMainWindowFocused?.()),
          supported: Boolean(Notification && Notification.isSupported?.()),
        },
      );
      if (notice && Notification) {
        try { new Notification(notice).show(); } catch { /* ignore */ }
      }
      return { ok: true, note: data?.note || data };
    } catch (err) {
      return { ok: false, error: err?.message || (locale === 'ru' ? 'Ошибка сети' : 'Network error') };
    }
  }

  return {
    toggle,
    close,
    destroy,
    submit,
    isSenderAllowed,
  };
}

module.exports = {
  MAX_CONTENT_CHARS,
  SHORTCUT_CANDIDATES,
  registerQuickCaptureShortcut,
  buildQuickCapturePayload,
  createQuickCaptureController,
};
