const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, Menu, Notification, dialog, globalShortcut, ipcMain, screen, session, shell } = require('electron');
const { APP_NAME, buildMenuTemplate, buildDockTemplate, buildContextMenuTemplate } = require('./menu.cjs');
const { registerQuickCaptureShortcut, createQuickCaptureController } = require('./quick-capture.cjs');
const {
  MIN_WIDTH, MIN_HEIGHT, DEFAULT_WIDTH, DEFAULT_HEIGHT,
  readWindowState, writeWindowState, boundsOnScreen, clampBoundsToDisplays,
} = require('./window-state.cjs');
const { linkDecision } = require('./link-policy.cjs');
const { hasCustomTitleBar, overlayColors, titleBarOptions, TITLEBAR_HEIGHT } = require('./titlebar.cjs');
const { DEFAULT_CLOUD_URL, normalizeCloudUrl, readDesktopMode, writeDesktopMode } = require('./desktop-mode.cjs');

const FLUSH_TIMEOUT_MS = 3000;
const SECURE_WEB_PREFERENCES = Object.freeze({
  nodeIntegration: false,
  contextIsolation: true,
  sandbox: true,
});
const ALLOWED_PERMISSIONS = new Set(['notifications', 'clipboard-read', 'clipboard-sanitized-write']);

app.setName(APP_NAME);

let mainWindow = null;
let windowFlush = null;
let windowFlushDone = false;
let quitFlushed = false;
let cloudUrl = DEFAULT_CLOUD_URL;
let switchingUrl = false;
let appOrigin = '';
const quickCapture = createQuickCaptureController({
  BrowserWindow,
  Notification,
  session,
  appOriginGetter: () => appOrigin || cloudUrl,
  localeGetter: () => menuLocale,
  isMainWindowFocused: () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()),
  onNoteCreated: () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.executeJavaScript('window.dispatchEvent(new Event("focus"));', true).catch(() => {});
    }
  },
});
const offlinePageUrl = pathToFileURL(path.join(__dirname, 'cloud-offline.html')).href;
let menuLocale = 'en';
const pendingMenuCommands = [];
const MAX_PENDING_MENU_COMMANDS = 16;
const emptyMenuState = () => ({
  hasNote: false,
  editable: true,
  outline: false,
  focus: false,
  sidebar: false,
  noteId: '',
  notePath: '',
  noteTitle: '',
  recent: [],
  printAppearance: null,
});
let menuState = emptyMenuState();

function runtimeIconPath() {
  const iconPath = path.join(app.getAppPath(), 'build', 'icon.png');
  return fs.existsSync(iconPath) ? iconPath : undefined;
}

function configureApplicationMenu() {
  menuLocale = String(app.getLocale() || '').slice(0, 2) === 'ru' ? 'ru' : 'en';
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  applyApplicationMenu();
}

function applyApplicationMenu() {
  if (process.platform !== 'darwin') return;
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate(menuLocale, sendMenuCommand, menuState)));
  if (app.dock) app.dock.setMenu(Menu.buildFromTemplate(buildDockTemplate(menuLocale, sendMenuCommand, menuState)));
}

function sendMenuCommand(command, payload) {
  if (command === 'quick-capture') {
    quickCapture.toggle();
    return;
  }
  if (command === 'print') {
    if (mainWindow && !mainWindow.isDestroyed()) void printCurrentNote();
    return;
  }
  if (command === 'close-window') {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
    return;
  }
  if (command === 'hide-app') {
    app.hide();
    return;
  }
  if (command === 'show-app') {
    app.show();
    return;
  }
  const win = mainWindow;
  if (!win || win.isDestroyed() || win.webContents.isLoading()) {
    pendingMenuCommands.push({ command, payload });
    while (pendingMenuCommands.length > MAX_PENDING_MENU_COMMANDS) pendingMenuCommands.shift();
    if (!win || win.isDestroyed()) {
      applyApplicationMenu();
      createWindow(cloudUrl);
    }
    return;
  }
  win.webContents.send('menu:command', command, payload);
}

function configureSessionPermissions() {
  const allowed = (permission, requestingUrl) => {
    if (!ALLOWED_PERMISSIONS.has(permission)) return false;
    try {
      return new URL(requestingUrl || '').origin === appOrigin;
    } catch {
      return false;
    }
  };
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback, details) => {
    callback(allowed(permission, details?.requestingUrl));
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => (
    allowed(permission, requestingOrigin)
  ));
}

function flushPendingEdits(win) {
  const flush = win.webContents.executeJavaScript(
    'typeof window.monosFlushPendingEdits === "function" ? window.monosFlushPendingEdits() : null',
    true,
  ).then((saved) => saved !== false).catch(() => false);
  const timeout = new Promise((resolve) => setTimeout(() => resolve(false), FLUSH_TIMEOUT_MS));
  return Promise.race([flush, timeout]);
}

function focusMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    applyApplicationMenu();
    createWindow(cloudUrl);
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
}

let printing = false;

async function printCurrentNote() {
  if (printing || !menuState.noteId) return;
  const appearance = menuState.printAppearance
    ? `&appearance=${encodeURIComponent(JSON.stringify(menuState.printAppearance))}`
    : '';
  const url = `${appOrigin}/api/cloud/print/note?id=${encodeURIComponent(menuState.noteId)}${appearance}`;
  printing = true;
  const response = await session.defaultSession.fetch(url).catch(() => null);
  if (!response?.ok) {
    const detail = response ? (await response.json().catch(() => ({}))).detail : null;
    printing = false;
    reportPrintFailure(detail || response?.status || 'no answer');
    return;
  }
  try { response.body?.cancel?.()?.catch?.(() => {}); } catch { /* already closed */ }
  const printer = new BrowserWindow({
    show: false,
    webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const destroyPrinter = () => { if (!printer.isDestroyed()) printer.destroy(); };
  try {
    await printer.loadURL(url);
    printer.webContents.print({ printBackground: true }, (ok, reason) => {
      destroyPrinter();
      printing = false;
      if (!ok && !/cancel/i.test(reason || '')) reportPrintFailure(reason);
    });
  } catch (error) {
    destroyPrinter();
    printing = false;
    reportPrintFailure(error?.message);
  }
}

function reportPrintFailure(reason) {
  const text = /no printers/i.test(reason || '')
    ? (menuLocale === 'ru' ? 'не найден ни один принтер' : 'no printer found')
    : String(reason || '');
  dialog.showErrorBox(APP_NAME, menuLocale === 'ru' ? `Не удалось напечатать заметку: ${text}` : `Could not print the note: ${text}`);
}

function guardContents(contents) {
  const navigate = (event, targetUrl) => {
    if (String(targetUrl || '').startsWith(offlinePageUrl)) return;
    const decision = linkDecision(targetUrl, appOrigin);
    if (decision.allow) return;
    event.preventDefault();
    if (decision.external) void shell.openExternal(decision.external);
  };
  contents.on('will-navigate', navigate);
  contents.on('will-redirect', navigate);
  contents.on('will-frame-navigate', navigate);
  contents.setWindowOpenHandler(({ url }) => {
    const decision = linkDecision(url, appOrigin);
    if (decision.allow) {
      const parent = BrowserWindow.fromWebContents(contents);
      const parentOptions = parent && !parent.isDestroyed() ? (parent.getOptions?.() || {}) : {};
      const win = new BrowserWindow({
        ...(parent && !parent.isDestroyed() ? { parent } : {}),
        ...(parentOptions.backgroundColor ? { backgroundColor: parentOptions.backgroundColor } : {}),
        ...titleBarOptions(process.platform),
        webPreferences: { ...SECURE_WEB_PREFERENCES },
      });
      win.loadURL(url).catch(() => { if (!win.isDestroyed()) win.close(); });
      return { action: 'deny' };
    }
    if (decision.external) void shell.openExternal(decision.external);
    return { action: 'deny' };
  });
}

app.on('web-contents-created', (_event, contents) => guardContents(contents));

function trustedSender(event) {
  const sender = event?.sender;
  if (!sender || sender.isDestroyed()) return false;
  if (!mainWindow || mainWindow.isDestroyed() || sender !== mainWindow.webContents) return false;
  try {
    const frameUrl = event.senderFrame ? event.senderFrame.url : sender.getURL();
    return new URL(frameUrl || '').origin === appOrigin;
  } catch {
    return false;
  }
}

function trustedDesktopSender(event) {
  if (trustedSender(event)) return true;
  const sender = event?.sender;
  if (!sender || sender.isDestroyed() || !mainWindow || mainWindow.isDestroyed() || sender !== mainWindow.webContents) {
    return false;
  }
  const frameUrl = event.senderFrame ? event.senderFrame.url : sender.getURL();
  return String(frameUrl || '').startsWith(offlinePageUrl);
}

function sanitizeMenuState(patch) {
  if (!patch || typeof patch !== 'object') return {};
  const out = {};
  for (const key of ['hasNote', 'editable', 'outline', 'focus', 'sidebar']) {
    if (typeof patch[key] === 'boolean') out[key] = patch[key];
  }
  if (typeof patch.noteId === 'string') {
    out.noteId = /^[0-9a-f-]{36}$/i.test(patch.noteId) ? patch.noteId : '';
  }
  if (typeof patch.notePath === 'string') out.notePath = patch.notePath.slice(0, 1000);
  if (typeof patch.noteTitle === 'string') out.noteTitle = patch.noteTitle.slice(0, 200);
  if (Array.isArray(patch.recent)) {
    out.recent = patch.recent
      .slice(0, 10)
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({
        id: typeof item.id === 'string' ? item.id.slice(0, 80) : '',
        label: typeof item.label === 'string' ? item.label.slice(0, 200) : '',
        path: typeof item.path === 'string' ? item.path.slice(0, 1000) : '',
        name: typeof item.name === 'string' ? item.name.slice(0, 200) : '',
      }));
  }
  if (patch.printAppearance === null) out.printAppearance = null;
  else if (patch.printAppearance && typeof patch.printAppearance === 'object') {
    out.printAppearance = JSON.stringify(patch.printAppearance).length <= 65536 ? patch.printAppearance : null;
  }
  return out;
}

function announceFullScreen(win) {
  if (process.platform !== 'darwin') return;
  for (const [event, on] of [['enter-full-screen', true], ['leave-full-screen', false]]) {
    win.on(event, () => { if (!win.isDestroyed()) win.webContents.send('window:fullscreen', on); });
  }
}

ipcMain.on('titlebar:colors', (event, colors) => {
  if (process.platform !== 'win32' || !hasCustomTitleBar(process.platform)) return;
  if (!trustedSender(event)) return;
  const sender = BrowserWindow.fromWebContents(event.sender);
  if (!sender || sender.isDestroyed()) return;
  try {
    sender.setTitleBarOverlay({ ...overlayColors(colors), height: TITLEBAR_HEIGHT });
  } catch {
    // Ignore overlay rejection errors from IPC.
  }
});

function loadOfflineFallback(win, reason = '') {
  if (!win || win.isDestroyed()) return;
  const target = new URL(offlinePageUrl);
  target.searchParams.set('url', cloudUrl);
  target.searchParams.set('lang', menuLocale);
  if (reason) target.searchParams.set('reason', String(reason).slice(0, 120));
  void win.loadURL(target.href);
}

function createWindow(targetUrl) {
  const icon = runtimeIconPath();
  appOrigin = targetUrl;
  if (icon && app.dock) app.dock.setIcon(icon);

  const saved = readWindowState(app.getPath('userData'));
  const displays = screen.getAllDisplays();
  const bounds = saved && (saved.x === undefined || boundsOnScreen(saved, displays))
    ? clampBoundsToDisplays(saved, displays)
    : { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };

  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    ...(icon ? { icon } : {}),
    autoHideMenuBar: process.platform !== 'darwin',
    show: false,
    backgroundColor: '#282828',
    ...titleBarOptions(process.platform),
    webPreferences: { ...SECURE_WEB_PREFERENCES, preload: path.join(__dirname, 'cloud-preload.cjs') },
  });

  if (process.platform !== 'darwin') mainWindow.setMenu(null);
  announceFullScreen(mainWindow);
  mainWindow.webContents.on('page-title-updated', (event) => event.preventDefault());
  mainWindow.webContents.on('context-menu', (event, params) => {
    event.preventDefault();
    if (!params.isEditable) return;
    Menu.buildFromTemplate(buildContextMenuTemplate(menuLocale, sendMenuCommand)).popup();
  });
  let rememberTimer = null;
  const rememberWindow = () => {
    clearTimeout(rememberTimer);
    rememberTimer = setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        writeWindowState(app.getPath('userData'), mainWindow.getNormalBounds());
      }
    }, 500);
  };
  mainWindow.on('resize', rememberWindow);
  mainWindow.on('move', rememberWindow);
  windowFlush = null;
  windowFlushDone = false;
  mainWindow.on('close', (event) => {
    writeWindowState(app.getPath('userData'), mainWindow.getNormalBounds());
    if (quitFlushed || windowFlushDone || switchingUrl) return;
    event.preventDefault();
    if (windowFlush) return;
    const win = mainWindow;
    windowFlush = flushPendingEdits(win).then((saved) => {
      windowFlush = null;
      if (saved) windowFlushDone = true;
      if (saved && win && !win.isDestroyed()) win.close();
    });
  });
  const thisWindowId = mainWindow.id;
  mainWindow.on('closed', () => {
    if (mainWindow && mainWindow.id === thisWindowId) {
      mainWindow = null;
      menuState = emptyMenuState();
      applyApplicationMenu();
      // Hidden, but a window: with it left open the app would never see its last window close.
      if (process.platform !== 'darwin') quickCapture.destroy();
    }
  });
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.webContents.on('did-finish-load', () => {
    if (!pendingMenuCommands.length) return;
    const queued = pendingMenuCommands.splice(0);
    if (mainWindow && !mainWindow.isDestroyed()) {
      for (const { command, payload } of queued) mainWindow.webContents.send('menu:command', command, payload);
    }
  });
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    pendingMenuCommands.length = 0;
    if (isMainFrame && errorCode !== -3 && !String(validatedURL || '').startsWith(offlinePageUrl)) {
      loadOfflineFallback(mainWindow, errorDescription || `ERR_${errorCode}`);
    }
  });
  mainWindow.loadURL(`${targetUrl}/`).catch((err) => loadOfflineFallback(mainWindow, err?.message || 'load_failed'));
}

async function switchCloudUrl(requestedUrl) {
  if (switchingUrl) return { ok: false, code: 'busy' };
  const normalized = normalizeCloudUrl(requestedUrl);
  if (!normalized) return { ok: false, code: 'invalid_url' };
  switchingUrl = true;
  try {
    const previous = mainWindow;
    if (previous && !previous.isDestroyed()) await flushPendingEdits(previous);
    const saved = writeDesktopMode(app.getPath('userData'), { cloudUrl: normalized });
    cloudUrl = saved.cloudUrl;
    menuState = emptyMenuState();
    pendingMenuCommands.length = 0;
    if (previous && !previous.isDestroyed()) previous.destroy();
    applyApplicationMenu();
    createWindow(cloudUrl);
    return { ok: true, mode: 'cloud', cloudUrl };
  } catch (error) {
    console.error(error);
    return { ok: false, code: 'switch_failed' };
  } finally {
    switchingUrl = false;
  }
}

function boot() {
  try {
    cloudUrl = readDesktopMode(app.getPath('userData')).cloudUrl;
    configureApplicationMenu();
    configureSessionPermissions();
    createWindow(cloudUrl);
    registerQuickCaptureShortcut(globalShortcut, () => quickCapture.toggle());
  } catch (error) {
    console.error(error);
    dialog.showErrorBox(menuLocale === 'ru' ? 'Monos не запустился' : 'Monos failed to start', error?.message || String(error));
    app.quit();
  }
}

ipcMain.handle('quick-capture:meta', (event) => {
  if (!quickCapture.isSenderAllowed(event)) return { locale: 'en' };
  return { locale: menuLocale };
});

ipcMain.handle('quick-capture:submit', (event, payload) => {
  if (!quickCapture.isSenderAllowed(event)) return { ok: false, error: 'forbidden' };
  return quickCapture.submit(payload);
});

ipcMain.on('quick-capture:close', (event) => {
  if (!quickCapture.isSenderAllowed(event)) return;
  quickCapture.close();
});

ipcMain.on('menu:locale', (event, locale) => {
  if (!trustedSender(event)) return;
  const next = locale === 'ru' ? 'ru' : 'en';
  if (next === menuLocale) return;
  menuLocale = next;
  applyApplicationMenu();
});

ipcMain.handle('desktop:get-config', (event) => {
  if (!trustedDesktopSender(event)) return null;
  return { mode: 'cloud', cloudUrl, defaultCloudUrl: DEFAULT_CLOUD_URL };
});

ipcMain.handle('desktop:switch-to-cloud', (event, url) => {
  if (!trustedDesktopSender(event)) return { ok: false, code: 'forbidden' };
  return switchCloudUrl(url);
});

ipcMain.handle('desktop:retry-cloud', (event) => {
  if (!trustedDesktopSender(event)) return { ok: false, code: 'forbidden' };
  if (mainWindow && !mainWindow.isDestroyed()) {
    void mainWindow.loadURL(`${cloudUrl}/`).catch((err) => loadOfflineFallback(mainWindow, err?.message || 'load_failed'));
    return { ok: true };
  }
  return switchCloudUrl(cloudUrl);
});

ipcMain.on('menu:state', (event, state) => {
  if (!trustedSender(event)) return;
  const sender = BrowserWindow.fromWebContents(event.sender);
  if (!sender || sender !== mainWindow) return;
  const patch = sanitizeMenuState(state);
  menuState = { ...menuState, ...patch };
  const title = patch.noteTitle ? `${patch.noteTitle} — ${APP_NAME}` : APP_NAME;
  if (!sender.isDestroyed() && sender.getTitle() !== title) sender.setTitle(title);
  applyApplicationMenu();
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.whenReady().then(boot);
  app.on('second-instance', focusMainWindow);
}

app.on('activate', () => {
  // The hidden capture window is a window too, so counting them would leave the Dock icon dead.
  if (!mainWindow || mainWindow.isDestroyed()) {
    applyApplicationMenu();
    createWindow(cloudUrl);
  }
});

app.on('window-all-closed', () => {
  if (switchingUrl) return;
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', (event) => {
  if (quitFlushed) return;
  event.preventDefault();
  const wins = mainWindow && !mainWindow.isDestroyed() ? [mainWindow] : [];
  Promise.all(wins.map(flushPendingEdits)).then((results) => {
    if (results.some((saved) => saved === false)) return;
    quitFlushed = true;
    app.quit();
  });
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  quickCapture.destroy();
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => app.quit());
}
