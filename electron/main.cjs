const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, Menu, Notification, dialog, ipcMain, screen, session, shell } = require('electron');
const { registerTerminal } = require('./terminal.cjs');
const { APP_NAME, buildMenuTemplate, buildDockTemplate, buildContextMenuTemplate } = require('./menu.cjs');
const {
  MIN_WIDTH, MIN_HEIGHT, DEFAULT_WIDTH, DEFAULT_HEIGHT,
  readWindowState, writeWindowState, boundsOnScreen,
} = require('./window-state.cjs');
const { resolveDroppedNote, revealNotePath } = require('./dropped-note.cjs');
const { resolveOpenTarget } = require('./open-target.cjs');
const { linkDecision } = require('./link-policy.cjs');
const { backgroundNotice } = require('./notify.cjs');
const { hasCustomTitleBar, overlayColors, titleBarOptions, TITLEBAR_HEIGHT } = require('./titlebar.cjs');
const { runMcpStdio } = require('./mcp-stdio.cjs');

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
let windowFlushed = false;
let quitFlushed = false;
let backendStopped = false;
let appOrigin = '';
// The folder the terminal opens in: the notes folder the backend uses (it may be one chosen in Settings).
let notesDir = '';
let killTerminals = () => {};
let menuLocale = 'en';
// What each window shows, by window. The menu follows the window that is in front.
const windowStates = new Map();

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
// A command that came when there was no window: it waits for the page of the new one.
let pendingMenuCommand = null;
// What the window shows right now: the menu draws its checkmarks from this.
let menuState = { hasNote: false, editable: true, outline: false, focus: false, sidebar: false, terminal: false, notePath: '', noteTitle: '', recent: [], printAppearance: null };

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
  if (process.platform !== 'darwin') {
    Menu.setApplicationMenu(null);
    return;
  }
  // The menu speaks the interface language. The system language is the first guess; the page
  // sends the language it actually uses, so a choice made in Settings wins.
  menuLocale = String(app.getLocale() || '').slice(0, 2) === 'ru' ? 'ru' : 'en';
  applyApplicationMenu();
}

// The menu bar. Every command it carries goes to the page, which owns the actions.
function applyApplicationMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate(menuLocale, sendMenuCommand, menuState)));
  applyDockMenu();
}

// The menu under the Dock icon: the same commands, in the place macOS puts them.
function applyDockMenu() {
  if (!app.dock) return;
  const template = buildDockTemplate(menuLocale, sendMenuCommand, menuState);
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
  // «Показать в Finder» — дело оболочки: путь к заметке она уже знает.
  if (command === 'reveal-in-finder') {
    revealInFinder(menuState.notePath);
    return;
  }
  // «Печать…» — тоже дело оболочки: путь к заметке она знает и системный диалог печати открывает она.
  if (command === 'print') {
    void printCurrentNote();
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
  if (!win || win.isDestroyed()) {
    // Окна нет: команда ждёт нового окна, иначе она упала бы в закрытый webContents.
    pendingMenuCommand = { command, payload };
    if (backendServer?.address?.()) createWindow(backendServer.address().port);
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
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => (
    ALLOWED_PERMISSIONS.has(permission)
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

function focusMainWindow() {
  // The window may be closed while the app is still running: then a new one opens.
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (backendServer?.address?.()) createWindow(backendServer.address().port);
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
}

// The note goes to the printer as a document of its own: a hidden window loads the printed
// version of the note and hands it to the system print dialog.
async function printCurrentNote() {
  const notePath = String(menuState.notePath || '');
  const address = backendServer?.address?.();
  if (!notePath || !address) return;
  const appearance = menuState.printAppearance
    ? `&appearance=${encodeURIComponent(JSON.stringify(menuState.printAppearance))}`
    : '';
  const url = `http://${APP_HOST}:${address.port}/api/print/note?path=${encodeURIComponent(notePath)}${appearance}`;
  // A sealed note answers with an error: the print dialog must not open on that page.
  const response = await fetch(url).catch(() => null);
  if (!response?.ok) {
    const detail = response ? (await response.json().catch(() => ({}))).detail : null;
    reportPrintFailure(detail || response?.status || 'no answer');
    return;
  }
  const printer = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } });
  try {
    await printer.loadURL(url);
    printer.webContents.print({ printBackground: true }, (ok, reason) => {
      printer.destroy();
      // The person closing the print panel is not a failure; anything else is.
      if (!ok && !/cancel/i.test(reason || '')) reportPrintFailure(reason);
    });
  } catch (error) {
    printer.destroy();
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
// a child window of Settings, with the app's traffic lights around a password field.
function guardLinks(win) {
  win.webContents.on('will-navigate', (event, targetUrl) => {
    const decision = linkDecision(targetUrl, appOrigin);
    if (decision.allow) return;
    event.preventDefault();
    if (decision.external) void shell.openExternal(decision.external);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    const decision = linkDecision(url, appOrigin);
    if (decision.allow) {
      // The print view: this app's own page, so it may open. It gets no preload and no terminal bridge.
      return { action: 'allow', overrideBrowserWindowOptions: { webPreferences: { ...SECURE_WEB_PREFERENCES } } };
    }
    if (decision.external) void shell.openExternal(decision.external);
    return { action: 'deny' };
  });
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
  const sender = BrowserWindow.fromWebContents(event.sender);
  if (!sender || sender.isDestroyed()) return;
  sender.setTitleBarOverlay({ ...overlayColors(colors), height: TITLEBAR_HEIGHT });
});

function createWindow(port) {
  const icon = runtimeIconPath();
  appOrigin = `http://${APP_HOST}:${port}`;
  if (icon && app.dock) app.dock.setIcon(icon);

  // The window opens where it was left. A window saved on a monitor that is now gone would open
  // outside the desktop, so it opens at the usual size instead.
  const saved = readWindowState(app.getPath('userData'));
  const bounds = saved && boundsOnScreen(saved, screen.getAllDisplays())
    ? saved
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
    // The preload gives only this window the terminal bridge; windows it opens (the print view) get none.
    webPreferences: { ...SECURE_WEB_PREFERENCES, preload: path.join(__dirname, 'preload.cjs') },
  });

  if (process.platform !== 'darwin') mainWindow.setMenu(null);
  announceFullScreen(mainWindow);
  // The window's title is set from the note that is open (menu:state below). The page names its own title for a
  // browser tab ("Trash — Monos"); here that would replace the note's.
  mainWindow.webContents.on('page-title-updated', (event) => event.preventDefault());
  // Links (such as the GitHub token help) open in the system browser, not in a new window inside the app.
  guardLinks(mainWindow);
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
  // Closing the window must not drop the last edits: the page saves first, then the
  // window closes. Components are not destroyed on close, so the page cannot do this itself.
  // During a quit the flush already happened (see before-quit), so the close is not held.
  windowFlushed = false;
  mainWindow.on('close', (event) => {
    writeWindowState(app.getPath('userData'), mainWindow.getNormalBounds());
    if (quitFlushed || windowFlushed) return;
    event.preventDefault();
    windowFlushed = true;
    const win = mainWindow;
    void flushPendingEdits(win).then((saved) => {
      if (saved && win && !win.isDestroyed()) win.close();
      else windowFlushed = false;
    });
  });
  // A closed window's shells end with it.
  mainWindow.on('closed', () => killTerminals());
  // The window came to the front: the menu shows its state again.
  mainWindow.on('focus', () => applyMenuState());
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  // The command that came while there was no window goes to the page that has just loaded.
  mainWindow.webContents.on('did-finish-load', () => {
    if (!pendingMenuCommand) return;
    const { command, payload } = pendingMenuCommand;
    pendingMenuCommand = null;
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('menu:command', command, payload);
  });
  mainWindow.loadURL(`${appOrigin}/`);
}

async function boot() {
  try {
    configureApplicationMenu();
    configureSessionPermissions();
    const port = await startBackend();
    killTerminals = registerTerminal({
      ipcMain,
      getWindow: () => mainWindow,
      getOrigin: () => appOrigin,
      getCwd: () => notesDir,
    });
    createWindow(port);
  } catch (error) {
    // Приложение ещё не поднялось — язык интерфейса известен только по системе.
    dialog.showErrorBox(menuLocale === 'ru' ? 'Monos не запустился' : 'Monos failed to start', error?.stack || error?.message || String(error));
    app.quit();
  }
}

// One running copy per notes folder: a second copy would index the same database.
// The second launch hands its focus to the window that is already open.
// The page knows the language it is in; the menu follows it.
ipcMain.on('menu:locale', (_event, locale) => {
  const next = locale === 'ru' ? 'ru' : 'en';
  if (next === menuLocale) return;
  menuLocale = next;
  if (process.platform === 'darwin') applyApplicationMenu();
});

// The page asks to show a note or a folder in Finder (the tree's context menu).
ipcMain.handle('reveal-in-finder', (_event, notePath) => {
  revealInFinder(notePath);
});

// A background event the person cannot see from the window: the system says it, not the app.
// The window in front means the person sees it already, so the system stays quiet.
ipcMain.handle('notify', (_event, payload) => {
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
ipcMain.handle('open-dropped-note', (_event, filePath) => resolveDroppedNote(notesDir, filePath));

// A path written in a note: the system opens it. The page asks for a file, a folder, an attachment or a
// path of the person's own, and answers with what the path turned out to be (open-target.cjs), so the
// page can say "not found" instead of guessing why nothing happened.
ipcMain.handle('open-path', async (_event, target) => {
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
  const sender = BrowserWindow.fromWebContents(event.sender);
  const patch = state && typeof state === 'object' ? state : {};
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
  if (BrowserWindow.getAllWindows().length === 0 && backendServer?.address?.()) {
    createWindow(backendServer.address().port);
  }
});

app.on('window-all-closed', () => {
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
  Promise.all(BrowserWindow.getAllWindows().map(flushPendingEdits)).then((results) => {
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
app.on('will-quit', (event) => {
  if (backendStopped || !backendModule?.stopServer) return;
  event.preventDefault();
  backendModule.stopServer().finally(() => {
    backendStopped = true;
    app.exit(0);
  });
});

// A terminal signal (`kill`, Ctrl+C where the app was started) quits the app the way Cmd+Q does: the windows save
// what they hold, then the backend stops. The backend's own signal handler only stops the server, which left the
// window open with nothing behind it.
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => app.quit());
}
