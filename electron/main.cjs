const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, Menu, Notification, dialog, ipcMain, screen, session, shell } = require('electron');
const { registerTerminal } = require('./terminal.cjs');
const { APP_NAME, buildMenuTemplate, buildDockTemplate, buildContextMenuTemplate } = require('./menu.cjs');
const {
  MIN_WIDTH, MIN_HEIGHT, DEFAULT_WIDTH, DEFAULT_HEIGHT,
  readWindowState, writeWindowState, boundsOnScreen, clampBoundsToDisplays,
} = require('./window-state.cjs');
const { resolveDroppedNote, revealNotePath } = require('./dropped-note.cjs');
const { resolveOpenTarget } = require('./open-target.cjs');
const { linkDecision } = require('./link-policy.cjs');
const { backgroundNotice } = require('./notify.cjs');
const { hasCustomTitleBar, overlayColors, titleBarOptions, TITLEBAR_HEIGHT } = require('./titlebar.cjs');
const { runMcpStdio } = require('./mcp-stdio.cjs');
const { DEFAULT_CLOUD_URL, normalizeCloudUrl, readDesktopMode, writeDesktopMode } = require('./desktop-mode.cjs');

const APP_DATA_DIR = 'MonosData';
const APP_HOST = '127.0.0.1';
// How long a closing window may take to save its last edits before it closes anyway.
const FLUSH_TIMEOUT_MS = 3000;
const SECURE_WEB_PREFERENCES = Object.freeze({
  nodeIntegration: false,
  contextIsolation: true,
  sandbox: true,
});
// The permissions the page actually uses (notifications for reminders, clipboard for
// paste and quick notes). Electron grants everything else to any page by default:
// camera, microphone, location and the rest are refused.
const ALLOWED_PERMISSIONS = new Set(['notifications', 'clipboard-read', 'clipboard-sanitized-write']);

// The name the system shows: the Dock, the menu bar, the window's own title. A packaged build carries it in its
// Info.plist, and a copy run from the repository would answer "Electron" without this line.
app.setName(APP_NAME);

let mainWindow = null;
let backendModule = null;
let backendServer = null;
// A window that closes on its own flushes first; so does a quit, once, before any window closes.
// The flush is a promise while it runs (a second close in that time waits for the same one instead
// of slipping through) and a settled success afterwards (the close it then triggers goes through).
let windowFlush = null;
let windowFlushDone = false;
let quitFlushed = false;
let backendStopped = false;
let activeMode = 'cloud';
let cloudUrl = DEFAULT_CLOUD_URL;
let switchingMode = false;
let terminalRegistered = false;
let appOrigin = '';
const offlinePageUrl = pathToFileURL(path.join(__dirname, 'cloud-offline.html')).href;
// The folder the terminal opens in: the notes folder the backend uses (it may be one chosen in Settings).
let notesDir = '';
let killTerminals = () => {};
let menuLocale = 'en';
// What each window shows, by window. The menu follows the window that is in front.
const windowStates = new Map();

function emptyMenuState() {
  return { hasNote: false, editable: true, outline: false, focus: false, sidebar: false, terminal: false, noteId: '', notePath: '', noteTitle: '', recent: [], printAppearance: null };
}

/** Show the menu of the window that is in front. */
function applyWindowState(sender) {
  if (!sender || sender.isDestroyed()) return;
  const state = windowStates.get(sender.id);
  if (!state) return;
  menuState = { ...menuState, ...state };
  if (process.platform === 'darwin') applyApplicationMenu();
}

/**
 * The menu shows the state of the window in front. When the app is in the background and no
 * window is focused, the notes window decides: it is the one the person will come back to.
 */
function applyMenuState() {
  const focused = BrowserWindow.getFocusedWindow();
  applyWindowState(focused || mainWindow);
}
// Commands that came while there was no window, or while its page was still loading: they wait for
// the page of the new one instead of being sent into a webContents nobody is listening on yet.
const pendingMenuCommands = [];
const MAX_PENDING_MENU_COMMANDS = 16;
// What the window shows right now: the menu draws its checkmarks from this.
let menuState = emptyMenuState();

function copyDirectoryIfMissing(source, target) {
  if (!source || !fs.existsSync(source) || fs.existsSync(target)) return;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.cpSync(source, target, { recursive: true });
}

function appPath(...segments) {
  return path.join(app.getAppPath(), ...segments);
}

function resourcePath(...segments) {
  return path.join(process.resourcesPath, ...segments);
}

function shellQuote(value) {
  const text = String(value);
  if (process.platform === 'win32') return `"${text.replace(/"/g, '\\"')}"`;
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

function mcpStdioCommand() {
  const executable = shellQuote(process.execPath);
  // A repository checkout needs both Electron and the app directory; an installed app needs only itself.
  return app.isPackaged ? `${executable} --mcp-stdio` : `${executable} ${shellQuote(app.getAppPath())} --mcp-stdio`;
}

function runtimeIconPath() {
  const iconPath = appPath('build', 'icon.png');
  return fs.existsSync(iconPath) ? iconPath : undefined;
}

function configureApplicationMenu() {
  // The menu speaks the interface language. The system language is the first guess; the page
  // sends the language it actually uses, so a choice made in Settings wins. Computed on every
  // platform: the startup error dialog is localized too, and it must not stay English on Windows.
  menuLocale = String(app.getLocale() || '').slice(0, 2) === 'ru' ? 'ru' : 'en';
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  applyApplicationMenu();
}

// The menu bar. Every command it carries goes to the page, which owns the actions.
function applyApplicationMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate(menuLocale, sendMenuCommand, { ...menuState, mode: activeMode })));
  applyDockMenu();
}

// The menu under the Dock icon: the same commands, in the place macOS puts them.
function applyDockMenu() {
  if (!app.dock) return;
  const template = buildDockTemplate(menuLocale, sendMenuCommand, { ...menuState, mode: activeMode });
  app.dock.setMenu(Menu.buildFromTemplate(template));
}

/**
 * Show a note or a folder in Finder. The path comes from the page (the tree) or from the menu
 * (the open note); both are relative to the notes folder.
 */
function revealInFinder(relativePath) {
  const notePath = String(relativePath || '');
  const fullPath = revealNotePath(notesDir, notePath);
  if (!fullPath) return;
  // The notes folder itself opens; a note or a folder inside it is shown in its parent.
  if (notePath.replace(/\\/g, '/').replace(/\/+$/, '') === 'notes') {
    shell.openPath(fullPath);
    return;
  }
  shell.showItemInFolder(fullPath);
}

function sendMenuCommand(command, payload) {
  if (command === 'switch-to-local') {
    void switchMode('local');
    return;
  }
  if (command === 'switch-to-cloud') {
    void switchMode('cloud');
    return;
  }
  // «Показать в Finder» — дело оболочки: путь к заметке она уже знает (только локальный режим).
  if (command === 'reveal-in-finder') {
    if (activeMode === 'local') revealInFinder(menuState.notePath);
    return;
  }
  // «Печать…» — тоже дело оболочки: путь к заметке она знает и системный диалог печати открывает она.
  if (command === 'print') {
    if (mainWindow && !mainWindow.isDestroyed()) void printCurrentNote();
    return;
  }
  // «Закрыть окно» — дело оболочки: окно её. Правки страницы она сольёт сама (см. обработчик close).
  if (command === 'close-window') {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
    return;
  }
  // The Dock menu's own commands: the app hides and shows itself.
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
    // Окна нет или страница ещё грузится: команда ждёт загрузки, иначе она упала бы в закрытый
    // webContents или прошла мимо ещё не зарегистрированного слушателя страницы.
    pendingMenuCommands.push({ command, payload });
    // Bounded: while there is no window (a long first indexing, a dead backend) menu clicks would
    // otherwise queue without limit and replay as a burst of stale actions on the next load.
    while (pendingMenuCommands.length > MAX_PENDING_MENU_COMMANDS) pendingMenuCommands.shift();
    if ((!win || win.isDestroyed()) && (activeMode === 'cloud' || backendServer?.address?.())) {
      void openActiveWindow();
    }
    return;
  }
  win.webContents.send('menu:command', command, payload);
}

function prepareUserNotesRoot() {
  const notesRoot = path.join(app.getPath('userData'), APP_DATA_DIR);
  const notesDir = path.join(notesRoot, 'notes');
  const seedNotesDir = app.isPackaged
    ? resourcePath('seed-notes')
    : appPath('notes');

  copyDirectoryIfMissing(seedNotesDir, notesDir);
  fs.mkdirSync(notesDir, { recursive: true });
  fs.mkdirSync(path.join(notesRoot, '.data'), { recursive: true });

  return notesRoot;
}

async function startBackend() {
  const notesRoot = prepareUserNotesRoot();
  const frontendDist = appPath('webui', 'frontend', 'dist');

  process.env.NOTES_ROOT = notesRoot;
  process.env.FRONTEND_DIST = frontendDist;
  process.env.MONOS_MCP_STDIO_COMMAND = mcpStdioCommand();
  // Development runs the backend from the repository, where webui/backend/node_modules
  // holds the copy built for plain Node. Use the copy built for Electron instead, the
  // one the packaged app ships from the root node_modules. Packaged builds need nothing here.
  if (!app.isPackaged) {
    const electronBinding = appPath('node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node');
    if (fs.existsSync(electronBinding)) process.env.MONOS_SQLITE_BINDING = electronBinding;
  }

  backendModule = await import(pathToFileURL(appPath('webui', 'backend', 'index.js')).href);
  notesDir = backendModule.NOTES_DIR;
  // The address follows the access setting (this computer only, unless other devices are allowed).
  const started = await backendModule.startServer({ port: 0 });
  process.env.ALLOWED_ORIGINS = `http://127.0.0.1:${started.port}`;
  backendServer = started.server;
  return started.port;
}

function configureSessionPermissions() {
  // The permission is granted only to this app's own origin: an allowed permission (notifications,
  // clipboard) must not silently extend to whatever page a child window navigated to.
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

// Ask the page to save what it still holds. Bounded: a page that hung or crashed
// must not keep the window open.
function flushPendingEdits(win) {
  const flush = win.webContents.executeJavaScript(
    'typeof window.monosFlushPendingEdits === "function" ? window.monosFlushPendingEdits() : null',
    true,
  ).then((saved) => saved !== false).catch(() => false);
  const timeout = new Promise((resolve) => setTimeout(() => resolve(false), FLUSH_TIMEOUT_MS));
  return Promise.race([flush, timeout]);
}

async function ensureLocalBackend() {
  if (backendServer?.address?.()) return backendServer.address().port;
  backendStopped = false;
  const port = await startBackend();
  if (!terminalRegistered) {
    terminalRegistered = true;
    killTerminals = registerTerminal({
      ipcMain,
      getWindow: () => mainWindow,
      getOrigin: () => (activeMode === 'local' ? appOrigin : ''),
      getCwd: () => notesDir,
    });
  }
  return port;
}

async function stopLocalBackend() {
  killTerminals();
  if (!backendModule?.stopServer || !backendServer) return;
  const stopped = backendModule.stopServer().catch(() => {});
  const budget = new Promise((resolve) => setTimeout(resolve, QUIT_STOP_TIMEOUT_MS));
  await Promise.race([stopped, budget]);
  backendServer = null;
  backendStopped = true;
}

function focusMainWindow() {
  // The window may be closed while the app is still running: then a new one opens.
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (activeMode === 'cloud' || backendServer?.address?.()) void openActiveWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
}

// The note goes to the printer as a document of its own: a hidden window loads the printed
// version of the note and hands it to the system print dialog.
let printing = false;

async function printCurrentNote() {
  if (printing) return;
  const appearance = menuState.printAppearance
    ? `&appearance=${encodeURIComponent(JSON.stringify(menuState.printAppearance))}`
    : '';
  let url = '';
  let precheck = null;
  if (activeMode === 'cloud') {
    if (!menuState.noteId) return;
    url = `${appOrigin}/api/cloud/print/note?id=${encodeURIComponent(menuState.noteId)}${appearance}`;
    precheck = () => session.defaultSession.fetch(url);
  } else {
    const notePath = String(menuState.notePath || '');
    const address = backendServer?.address?.();
    if (!notePath || !address) return;
    url = `http://${APP_HOST}:${address.port}/api/print/note?path=${encodeURIComponent(notePath)}${appearance}`;
    precheck = () => fetch(url);
  }
  // Single-flight from the first await, not from after the precheck: two fast ⌘P presses both passed
  // the flag check while it was only set below, and both opened a print dialog.
  printing = true;
  // A sealed note answers with an error: the print dialog must not open on that page.
  const response = await precheck().catch(() => null);
  if (!response?.ok) {
    const detail = response ? (await response.json().catch(() => ({}))).detail : null;
    printing = false;
    reportPrintFailure(detail || response?.status || 'no answer');
    return;
  }
  // The precheck body is not consumed here — loadURL fetches the page again — so cancel it instead
  // of leaving the connection hanging.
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
      // The person closing the print panel is not a failure; anything else is.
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

/**
 * The settings window: a separate window, as on macOS. The notes stay in the main window.
 */
// Every window of the app obeys the same rule about links: its own pages inside, everything else in the system
// browser (`link-policy.cjs`). The settings window used to be left without it, so the GitHub sign-in page opened as
// a child window of Settings, with the app's traffic lights around a password field. The guard is therefore
// attached to every webContents the app ever creates, not to the windows remembered by name: a child window
// (the print view) inherits security preferences from its parent — preload included — so letting the browser
// open it would hand the parent's bridge to a page nobody guards.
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
      // This app's own page (the print view): opened by hand, in a window created without a preload,
      // so no bridge ever reaches it. The new window's contents are guarded on creation like any other.
      // It is a child of the window that asked for it — closing that window closes this one instead of
      // leaving an orphan that keeps the app (and macOS `activate`) believing a window is open — and it
      // wears the parent's title-bar style and background instead of a white system-framed flash.
      // `window.open` still answers null for it (the handler denies): the page's print helper knows
      // the shell opened the window itself and does not read null as "popup blocked" there.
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

/** Only this app's own window showing this app's page may drive the shell's IPC bridges. */
function trustedSender(event) {
  const sender = event?.sender;
  if (!sender || sender.isDestroyed()) return false;
  // Bound to the main window itself, as the terminal's check is: any other window on our origin (a
  // future preload-bearing child, a navigated subframe's sender) must not reach these bridges. The
  // print view has no preload, so nothing legitimate speaks from anywhere else.
  if (!mainWindow || mainWindow.isDestroyed() || sender !== mainWindow.webContents) return false;
  try {
    // No frame object at all is the sender's own page; an existing frame with an empty url is a
    // dying cross-origin frame and must not fall back to the main frame's url and pass as ours.
    const frameUrl = event.senderFrame ? event.senderFrame.url : sender.getURL();
    return new URL(frameUrl || '').origin === appOrigin;
  } catch {
    return false;
  }
}

/** Desktop switcher/config IPC may also come from the bundled cloud-offline.html fallback page. */
function trustedDesktopSender(event) {
  if (trustedSender(event)) return true;
  const sender = event?.sender;
  if (!sender || sender.isDestroyed() || !mainWindow || mainWindow.isDestroyed() || sender !== mainWindow.webContents) {
    return false;
  }
  const frameUrl = event.senderFrame ? event.senderFrame.url : sender.getURL();
  return String(frameUrl || '').startsWith(offlinePageUrl);
}

/** The page's menu state, taken only in the shapes the menu templates actually read. */
function sanitizeMenuState(patch) {
  if (!patch || typeof patch !== 'object') return {};
  const out = {};
  for (const key of ['hasNote', 'editable', 'outline', 'focus', 'sidebar', 'terminal']) {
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

// Full screen hides the traffic lights, and the strip's room for them goes with them.
function announceFullScreen(win) {
  if (process.platform !== 'darwin') return;
  for (const [event, on] of [['enter-full-screen', true], ['leave-full-screen', false]]) {
    win.on(event, () => { if (!win.isDestroyed()) win.webContents.send('window:fullscreen', on); });
  }
}

// The page draws the strip, so it knows the colours; the Windows buttons are tinted to match.
ipcMain.on('titlebar:colors', (event, colors) => {
  if (process.platform !== 'win32' || !hasCustomTitleBar(process.platform)) return;
  if (!trustedSender(event)) return;
  const sender = BrowserWindow.fromWebContents(event.sender);
  if (!sender || sender.isDestroyed()) return;
  try {
    sender.setTitleBarOverlay({ ...overlayColors(colors), height: TITLEBAR_HEIGHT });
  } catch {
    // A colour the overlay refuses must not take the main process down from an IPC handler.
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

function createWindow({ mode, targetUrl, port } = {}) {
  const icon = runtimeIconPath();
  const isCloud = mode === 'cloud';
  appOrigin = isCloud ? targetUrl : `http://${APP_HOST}:${port}`;
  if (icon && app.dock) app.dock.setIcon(icon);

  // The window opens where it was left. A window saved on a monitor that is now gone would open
  // outside the desktop, so it opens at the usual size instead. A saved size without a place is
  // still a size: it opens at the default position, clamped to the screens there are now.
  const saved = readWindowState(app.getPath('userData'));
  const displays = screen.getAllDisplays();
  const bounds = saved && (saved.x === undefined || boundsOnScreen(saved, displays))
    ? clampBoundsToDisplays(saved, displays)
    : { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };

  const preloadFile = isCloud ? 'cloud-preload.cjs' : 'preload.cjs';
  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    ...(icon ? { icon } : {}),
    autoHideMenuBar: process.platform !== 'darwin',
    show: false,
    backgroundColor: '#282828',
    ...titleBarOptions(process.platform),
    // Cloud gets a strictly isolated preload (no terminal, no filesystem, no Finder reveal).
    webPreferences: { ...SECURE_WEB_PREFERENCES, preload: path.join(__dirname, preloadFile) },
  });

  if (process.platform !== 'darwin') mainWindow.setMenu(null);
  announceFullScreen(mainWindow);
  // The window's title is set from the note that is open (menu:state below). The page names its own title for a
  // browser tab ("Trash — Monos"); here that would replace the note's.
  mainWindow.webContents.on('page-title-updated', (event) => event.preventDefault());
  // Правый клик: в тексте — родное меню macOS, в остальном — меню приложения (оно нарисовано в странице).
  // Меню Chromium с пунктами «Reload» и «Inspect» в приложении не появляется никогда.
  mainWindow.webContents.on('context-menu', (event, params) => {
    event.preventDefault();
    if (!params.isEditable) return;
    Menu.buildFromTemplate(buildContextMenuTemplate(menuLocale, sendMenuCommand)).popup();
  });
  // The window keeps its size and place for the next launch. The writes are held back while the
  // window is being dragged or resized, and happen once when it settles.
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
    if (quitFlushed || windowFlushDone || switchingMode) return;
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
    killTerminals();
    windowStates.delete(thisWindowId);
    if (mainWindow && mainWindow.id === thisWindowId) {
      mainWindow = null;
      menuState = emptyMenuState();
      if (process.platform === 'darwin') applyApplicationMenu();
    }
  });
  mainWindow.on('focus', () => applyMenuState());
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
    if (isCloud && isMainFrame && errorCode !== -3 && !String(validatedURL || '').startsWith(offlinePageUrl)) {
      loadOfflineFallback(mainWindow, errorDescription || `ERR_${errorCode}`);
    }
  });
  if (isCloud) {
    mainWindow.loadURL(`${targetUrl}/`).catch((err) => loadOfflineFallback(mainWindow, err?.message || 'load_failed'));
  } else {
    mainWindow.loadURL(`${appOrigin}/`);
  }
}

async function openActiveWindow() {
  if (activeMode === 'cloud') {
    if (process.platform === 'darwin') applyApplicationMenu();
    createWindow({ mode: 'cloud', targetUrl: cloudUrl });
    return;
  }
  const port = await ensureLocalBackend();
  if (process.platform === 'darwin') applyApplicationMenu();
  createWindow({ mode: 'local', port });
}

async function switchMode(nextMode, requestedUrl) {
  if (switchingMode) return { ok: false, code: 'busy' };
  const targetMode = nextMode === 'local' ? 'local' : 'cloud';
  let nextCloudUrl = cloudUrl;
  if (targetMode === 'cloud' && requestedUrl !== undefined) {
    const normalized = normalizeCloudUrl(requestedUrl);
    if (!normalized) return { ok: false, code: 'invalid_url' };
    nextCloudUrl = normalized;
  }
  switchingMode = true;
  try {
    const previous = mainWindow;
    if (previous && !previous.isDestroyed()) {
      await flushPendingEdits(previous);
    }
    const saved = writeDesktopMode(app.getPath('userData'), { mode: targetMode, cloudUrl: nextCloudUrl });
    activeMode = saved.mode;
    cloudUrl = saved.cloudUrl;
    menuState = emptyMenuState();
    pendingMenuCommands.length = 0;

    if (activeMode === 'local') {
      await ensureLocalBackend();
    }
    if (previous && !previous.isDestroyed()) {
      previous.destroy();
    }
    await openActiveWindow();
    if (activeMode === 'cloud') {
      await stopLocalBackend();
    }
    return { ok: true, mode: activeMode, cloudUrl };
  } catch (error) {
    console.error(error);
    return { ok: false, code: 'switch_failed' };
  } finally {
    switchingMode = false;
  }
}

async function boot() {
  try {
    const initial = readDesktopMode(app.getPath('userData'));
    activeMode = initial.mode;
    cloudUrl = initial.cloudUrl;
    configureApplicationMenu();
    configureSessionPermissions();
    await openActiveWindow();
  } catch (error) {
    console.error(error);
    dialog.showErrorBox(menuLocale === 'ru' ? 'Monos не запустился' : 'Monos failed to start', error?.message || String(error));
    app.quit();
  }
}

// One running copy per notes folder: a second copy would index the same database.
// The second launch hands its focus to the window that is already open.
// The page knows the language it is in; the menu follows it.
ipcMain.on('menu:locale', (event, locale) => {
  if (!trustedSender(event)) return;
  const next = locale === 'ru' ? 'ru' : 'en';
  if (next === menuLocale) return;
  menuLocale = next;
  if (process.platform === 'darwin') applyApplicationMenu();
});

// The page asks to show a note or a folder in Finder (the tree's context menu, Local mode only).
ipcMain.handle('reveal-in-finder', (event, notePath) => {
  if (activeMode !== 'local' || !trustedSender(event)) return;
  revealInFinder(notePath);
});

// Desktop mode switcher and config (available to both Local and Cloud preloads plus cloud-offline.html).
ipcMain.handle('desktop:get-config', (event) => {
  if (!trustedDesktopSender(event)) return null;
  return { mode: activeMode, cloudUrl, defaultCloudUrl: DEFAULT_CLOUD_URL };
});

ipcMain.handle('desktop:switch-to-local', (event) => {
  if (!trustedDesktopSender(event)) return { ok: false, code: 'forbidden' };
  return switchMode('local');
});

ipcMain.handle('desktop:switch-to-cloud', (event, url) => {
  if (!trustedDesktopSender(event)) return { ok: false, code: 'forbidden' };
  return switchMode('cloud', url);
});

ipcMain.handle('desktop:retry-cloud', (event) => {
  if (!trustedDesktopSender(event)) return { ok: false, code: 'forbidden' };
  if (activeMode === 'cloud' && mainWindow && !mainWindow.isDestroyed()) {
    void mainWindow.loadURL(`${cloudUrl}/`).catch((err) => loadOfflineFallback(mainWindow, err?.message || 'load_failed'));
    return { ok: true };
  }
  return switchMode('cloud', cloudUrl);
});

// A background event the person cannot see from the window: the system says it, not the app.
// The window in front means the person sees it already, so the system stays quiet.
ipcMain.handle('notify', (event, payload) => {
  if (!trustedSender(event)) return false;
  const notice = backgroundNotice(payload, {
    focused: Boolean(BrowserWindow.getFocusedWindow()),
    supported: Notification.isSupported(),
  });
  if (!notice) return false;
  const notification = new Notification(notice);
  // A click on the notification brings the app forward and shows what the event was about.
  notification.on('click', () => {
    focusMainWindow();
    if (payload?.action === 'board') sendMenuCommand('open-board');
  });
  notification.show();
  return true;
});

// A file dropped into the window opens the note, if it is one of the notes folder.
// The page gets the answer and shows it there: a window over the text is not this app's style.
ipcMain.handle('open-dropped-note', (event, filePath) => (
  activeMode === 'local' && trustedSender(event) ? resolveDroppedNote(notesDir, filePath) : { ok: false, code: 'invalid' }
));

// A path written in a note: the system opens it. The page asks for a file, a folder, an attachment or a
// path of the person's own, and answers with what the path turned out to be (open-target.cjs), so the
// page can say "not found" instead of guessing why nothing happened.
ipcMain.handle('open-path', async (event, target) => {
  if (activeMode !== 'local' || !trustedSender(event)) return { ok: false, code: 'invalid' };
  const resolved = resolveOpenTarget(notesDir, target);
  if (!resolved.ok) return resolved;
  if (resolved.kind === 'folder') {
    const problem = await shell.openPath(resolved.path);
    return problem ? { ok: false, code: 'failed' } : { ok: true, kind: 'folder' };
  }
  if (resolved.kind === 'script') {
    shell.showItemInFolder(resolved.path);
    return { ok: true, kind: 'script' };
  }
  const problem = await shell.openPath(resolved.path);
  return problem ? { ok: false, code: 'failed' } : { ok: true, kind: 'file' };
});

// The page reports what the window shows: the menu answers with checkmarks and greyed-out items.
// Every window keeps its own state, and the menu shows the state of the window that is in front.
ipcMain.on('menu:state', (event, state) => {
  if (!trustedSender(event)) return;
  const sender = BrowserWindow.fromWebContents(event.sender);
  const patch = sanitizeMenuState(state);
  if (!sender) return;
  windowStates.set(sender.id, { ...(windowStates.get(sender.id) || {}), ...patch });
  // The title names the note that is open, and the app when no note is.
  if (sender === mainWindow) {
    const title = patch.noteTitle ? `${patch.noteTitle} — ${APP_NAME}` : APP_NAME;
    if (!sender.isDestroyed() && sender.getTitle() !== title) sender.setTitle(title);
  }
  applyMenuState();
});

if (process.argv.includes('--mcp-stdio')) {
  // This process is the client's transport, not another Monos window. It discovers and talks to the already
  // running desktop backend, so it must neither take the single-instance lock nor start SQLite and watchers.
  app.whenReady().then(() => runMcpStdio()).catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  });
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.whenReady().then(boot);
  app.on('second-instance', focusMainWindow);
}

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && (activeMode === 'cloud' || backendServer?.address?.())) {
    void openActiveWindow();
  }
});

app.on('window-all-closed', () => {
  if (switchingMode) return;
  if (process.platform !== 'darwin') app.quit();
});

// The notes this device changed go to GitHub before the backend stops, when the person chose it in Settings.
// Bounded: a slow network must not hold the quit. What did not go up is uploaded at the next sync.
const QUIT_SYNC_TIMEOUT_MS = 20_000;

async function syncOnQuit() {
  const address = backendServer?.address?.();
  if (!address) return;
  try {
    await fetch(`http://127.0.0.1:${address.port}/api/git/sync-on-quit`, {
      method: 'POST',
      signal: AbortSignal.timeout(QUIT_SYNC_TIMEOUT_MS),
    });
  } catch {
    // Offline, or the upload ran out of time: the quit goes on.
  }
}

// Every page saves what it still holds before any window closes. The quit is held
// until then and started again afterwards: a close cancelled during a quit would
// cancel the whole quit, and on macOS the app would stay open.
app.on('before-quit', (event) => {
  if (quitFlushed) return;
  event.preventDefault();
  // Only the main window holds edits: the hidden print window has JavaScript off and nothing to
  // flush, and asking it made every quit cancel while the print dialog stood open.
  const wins = mainWindow && !mainWindow.isDestroyed() ? [mainWindow] : [];
  Promise.all(wins.map(flushPendingEdits)).then((results) => {
    if (results.some((saved) => saved === false)) return false;
    return syncOnQuit().then(() => true);
  }).then((proceed) => {
    if (proceed === false) return;
    quitFlushed = true;
    app.quit();
  });
});

// The backend stops after the windows have closed and flushed. Stopping it on
// before-quit cut off the saves the pages were still sending.
// The last step exits directly. A quit that starts from a terminal signal (SIGTERM, SIGINT, Ctrl+C where the app was
// started) does not end the process when this step calls app.quit() again: the window has closed and the backend
// has stopped, so there is nothing left to wait for. app.exit ends the process at once.
// Sized over the backend's own shutdown waits (HTTP grace plus its git grace in stopServer): a budget
// shorter than the stop it bounds forced `app.exit` while the backend was still stopping cleanly.
const QUIT_STOP_TIMEOUT_MS = 15_000;

app.on('will-quit', (event) => {
  if (backendStopped || !backendModule?.stopServer) return;
  event.preventDefault();
  // Bounded: a stop that never settles (a hanging connection, a stuck worker) must not leave closed
  // windows and a live process behind it — after the budget the exit is forced, terminals included.
  const stopped = backendModule.stopServer().catch(() => {});
  const budget = new Promise((resolve) => setTimeout(resolve, QUIT_STOP_TIMEOUT_MS));
  Promise.race([stopped, budget]).finally(() => {
    if (backendStopped) return;
    backendStopped = true;
    killTerminals();
    app.exit(0);
  });
});

// A terminal signal (`kill`, Ctrl+C where the app was started) quits the app the way Cmd+Q does: the windows save
// what they hold, then the backend stops. The backend's own signal handler only stops the server, which left the
// window open with nothing behind it.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => app.quit());
}
