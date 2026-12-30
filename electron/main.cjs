const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, Menu, Tray, clipboard, nativeImage, nativeTheme, Notification, dialog, ipcMain, safeStorage, session, shell } = require('electron');
const { Vault } = require('./vault.cjs');
const { Database } = require('./db.cjs');
const { SyncManager } = require('./sync.cjs');
const { Outbox } = require('./outbox.cjs');
const { createApi } = require('./api.cjs');
const ai = require('./ai.cjs');
const oauth = require('./oauth.cjs');
const { Updater } = require('./updater.cjs');
const { ImportanceWatcher } = require('./importance.cjs');
const { ReminderWatcher } = require('./reminders.cjs');
const { selectNotifications, notificationText } = require('./notify.cjs');
const { DEFAULT_SETTINGS } = require('./api.cjs');
const { migrateLegacyStore } = require('./migrate.cjs');
const { appUserModelId } = require('./core.cjs');
const { createPrinter } = require('./print.cjs');
const { LocalMcpServer } = require('./mcp.cjs');
const { PhoneLink } = require('./phones.cjs');

/** Save a file that came by email, marked as downloaded from the internet so Windows still checks it. */
function writeUntrustedFile(file, content) {
  fs.writeFileSync(file, content);
  if (process.platform !== 'win32') return;
  try { fs.writeFileSync(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n'); } catch { /* the drive cannot hold the mark */ }
}

const DEV_URL = process.env.VITE_DEV_SERVER_URL || (!app.isPackaged && !process.env.EMARGY_USE_DIST ? 'http://127.0.0.1:5173' : null);
const SAFE_EXTERNAL = new Set(['https:', 'http:', 'mailto:']);
const MAX_PICKED_FILE = 20 * 1024 * 1024;

let mainWindow;
let db;
let sync;
let outbox;
let api;
let updater;
let importance;
let reminders;
let printer;
let mcp;
let phones;
let tray = null;
let trayIcon = null;
let quitting = false;
let trayHintShown = false;
const TITLEBAR_HEIGHT = 40;
const STORE_BUILD = Boolean(process.windowsStore);
// Started by Windows at sign-in: stay in the tray until the reader opens the window.
const START_HIDDEN = process.argv.includes('--hidden');

// A separate data folder for demos and automated tests, so real data is never touched.
if (process.env.EMARGY_DATA_DIR) app.setPath('userData', path.resolve(process.env.EMARGY_DATA_DIR));

app.enableSandbox();
if (!app.requestSingleInstanceLock()) app.quit();
// One taskbar button: the running window must carry the same identity as the pinned shortcut.
{
  const taskbarId = appUserModelId({ store: STORE_BUILD });
  // The portable copy has no shortcut to match, so it keeps Electron's own identity.
  if (taskbarId && app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE) app.setAppUserModelId(taskbarId);
}

function emit(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

function isAppUrl(url) {
  if (!url) return false;
  if (DEV_URL && url.startsWith(DEV_URL)) return true;
  return url.startsWith('file://');
}

async function openExternalSafely(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (!SAFE_EXTERNAL.has(parsed.protocol)) return;
  const target = parsed.protocol === 'mailto:' ? parsed.href : `${parsed.protocol}//${parsed.host}${parsed.pathname}${parsed.search}`;
  const arabic = db?.getSetting('language', 'en') === 'ar';
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    buttons: arabic ? ['فتح الرابط', 'إلغاء'] : ['Open link', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    title: arabic ? 'فتح رابط خارجي' : 'Open external link',
    message: arabic ? `هل تريد فتح هذا الرابط في المتصفح؟\n\nالموقع: ${parsed.host || parsed.href}` : `Open this link in your browser?\n\nSite: ${parsed.host || parsed.href}`,
    detail: target.slice(0, 600),
    noLink: true,
  });
  if (response === 0) await shell.openExternal(parsed.href);
}

function hardenSession() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (event) => event.preventDefault());
  // The interface never talks to the internet. The only remote requests allowed
  // are images inside an email the user chose to show (the email frame's own CSP
  // blocks them otherwise). Mail traffic happens in the main process, not here.
  ses.webRequest.onBeforeRequest((details, callback) => {
    const { url, resourceType } = details;
    if (isAppUrl(url) || url.startsWith('data:') || url.startsWith('devtools:') || url.startsWith('blob:') || url === 'about:srcdoc') return callback({});
    if (DEV_URL && url.startsWith(DEV_URL.replace('http', 'ws'))) return callback({});
    if (resourceType === 'image' && /^https?:/i.test(url)) return callback({});
    callback({ cancel: true });
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1500,
    height: 900,
    minWidth: 1050,
    minHeight: 650,
    // Windows and macOS take the icon from the app itself; Linux windows need it set, and so
    // does a copy run from source.
    ...(process.platform === 'linux' ? { icon: path.join(__dirname, '..', 'build', 'icon.png') }
      : app.isPackaged ? {} : { icon: path.join(__dirname, '..', 'build', 'icon.ico') }),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f1214' : '#f3f4f2',
    show: false,
    title: 'Emargy Mail',
    // The app draws its own top bar; Windows keeps its real minimise/maximise/close buttons.
    ...(process.platform === 'win32' ? { titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: nativeTheme.shouldUseDarkColors ? '#e6e9e7' : '#1b1f22', height: TITLEBAR_HEIGHT } } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: true,
      devTools: !app.isPackaged,
    },
  });

  const contents = mainWindow.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    openExternalSafely(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) event.preventDefault();
  });
  contents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) return;
    if (event.url === 'about:srcdoc' || event.url === 'about:blank') return;
    event.preventDefault();
    openExternalSafely(event.url);
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());

  if (DEV_URL) mainWindow.loadURL(DEV_URL);
  else mainWindow.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  mainWindow.once('ready-to-show', () => { if (!START_HIDDEN || !tray) mainWindow.show(); });
  // Closing the window keeps the app running in the notification area (unless turned off).
  mainWindow.on('close', (event) => {
    if (quitting || !tray || process.platform === 'darwin' || api?.state().settings.closeToTray === false) return;
    event.preventDefault();
    mainWindow.hide();
    if (!trayHintShown && Notification.isSupported()) {
      trayHintShown = true;
      const arabic = db?.getSetting('language', 'en') === 'ar';
      if (!db?.getSetting('trayHintSeen', false)) {
        db?.setSetting('trayHintSeen', true);
        showNotification({
          title: arabic ? 'إيمارجي ميل ما زال يعمل' : 'Emargy Mail is still running',
          body: arabic ? 'سيصلك البريد الجديد. افتح البرنامج من أيقونته بجانب الساعة.' : 'New mail keeps arriving. Open it again from its icon next to the clock.',
          silent: true,
        });
      }
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  attachContextMenu(contents);
}

function showWindow() {
  if (!mainWindow) { createWindow(); mainWindow.once('ready-to-show', () => mainWindow.show()); return; }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function arabicUi() {
  return db?.getSetting('language', 'en') === 'ar';
}

/** Icon next to the clock: open, check mail, write, quit. */
function createTray() {
  if (process.platform !== 'win32' && process.platform !== 'linux') return;
  const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.ico'));
  trayIcon = icon.isEmpty() ? nativeImage.createFromPath(path.join(__dirname, '..', 'build', 'icon.png')) : icon;
  tray = new Tray(trayIcon);
  tray.setToolTip('Emargy Mail');
  tray.on('click', () => showWindow());
  tray.on('double-click', () => showWindow());
  refreshTrayMenu();
}

function refreshTrayMenu(unread = 0) {
  if (!tray) return;
  const ar = arabicUi();
  tray.setToolTip(unread ? `Emargy Mail — ${ar ? `${unread} غير مقروءة` : `${unread} unread`}` : 'Emargy Mail');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: ar ? 'فتح إيمارجي ميل' : 'Open Emargy Mail', click: showWindow },
    { label: ar ? 'رسالة جديدة' : 'New message', click: () => { showWindow(); emit('compose:new', {}); } },
    { label: ar ? 'التحقق من البريد الآن' : 'Check for new mail', click: () => sync?.syncAll() },
    { type: 'separator' },
    { label: ar ? 'إنهاء' : 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
}

/** Right-click: copy, paste, select all, links and images, in the app and inside emails. */
function attachContextMenu(contents) {
  contents.on('context-menu', (_event, params) => {
    const ar = arabicUi();
    const items = [];
    const flags = params.editFlags || {};
    if (params.isEditable && params.misspelledWord) {
      // Spelling suggestions first, as in every editor.
      const suggestions = (params.dictionarySuggestions || []).slice(0, 6);
      for (const word of suggestions) items.push({ label: word, click: () => contents.replaceMisspelling(word) });
      if (!suggestions.length) items.push({ label: ar ? 'لا توجد اقتراحات' : 'No suggestions', enabled: false });
      items.push(
        { label: ar ? 'إضافة إلى القاموس' : 'Add to dictionary', click: () => contents.session.addWordToSpellCheckerDictionary(params.misspelledWord) },
        { type: 'separator' },
      );
    }
    if (params.isEditable) {
      items.push(
        { label: ar ? 'تراجع' : 'Undo', role: 'undo', enabled: flags.canUndo },
        { label: ar ? 'إعادة' : 'Redo', role: 'redo', enabled: flags.canRedo },
        { type: 'separator' },
        { label: ar ? 'قص' : 'Cut', role: 'cut', enabled: flags.canCut },
        { label: ar ? 'نسخ' : 'Copy', role: 'copy', enabled: flags.canCopy },
        { label: ar ? 'لصق' : 'Paste', role: 'paste', enabled: flags.canPaste },
        { label: ar ? 'لصق كنص فقط' : 'Paste as plain text', role: 'pasteAndMatchStyle', enabled: flags.canPaste },
        { type: 'separator' },
        { label: ar ? 'تحديد الكل' : 'Select all', role: 'selectAll' },
      );
    } else if (params.selectionText?.trim()) {
      // Text selected inside an email frame is copied as is (the frame may not have focus).
      items.push({ label: ar ? 'نسخ' : 'Copy', click: () => clipboard.writeText(params.selectionText) });
    }
    if (params.linkURL && /^(https?|mailto):/i.test(params.linkURL)) {
      if (items.length) items.push({ type: 'separator' });
      const isMail = /^mailto:/i.test(params.linkURL);
      items.push(
        { label: ar ? (isMail ? 'نسخ العنوان' : 'نسخ الرابط') : (isMail ? 'Copy address' : 'Copy link'), click: () => clipboard.writeText(isMail ? decodeURIComponent(params.linkURL.replace(/^mailto:/i, '').split('?')[0]) : params.linkURL) },
        ...(isMail ? [] : [{ label: ar ? 'فتح الرابط في المتصفح' : 'Open link in browser', click: () => openExternalSafely(params.linkURL) }]),
      );
    }
    if (params.mediaType === 'image' && params.hasImageContents) {
      if (items.length) items.push({ type: 'separator' });
      items.push({ label: ar ? 'نسخ الصورة' : 'Copy image', click: () => contents.copyImageAt(params.x, params.y) });
    }
    if (!params.isEditable) {
      if (items.length) items.push({ type: 'separator' });
      items.push({ label: ar ? 'تحديد الكل' : 'Select all', click: () => (params.frame && params.frame !== contents.mainFrame ? params.frame.executeJavaScript('document.execCommand("selectAll")').catch(() => {}) : contents.selectAll()) });
    }
    if (!app.isPackaged) items.push({ type: 'separator' }, { label: 'Inspect', click: () => contents.inspectElement(params.x, params.y) });
    Menu.buildFromTemplate(items).popup({ window: mainWindow || undefined });
  });
}

/** Keep the Windows caption buttons readable on the app's own colours. */
function setTitleBarColors({ dark } = {}) {
  if (!mainWindow || process.platform !== 'win32') return false;
  try {
    mainWindow.setTitleBarOverlay({ color: '#00000000', symbolColor: dark ? '#e6e9e7' : '#1b1f22', height: TITLEBAR_HEIGHT });
  } catch { /* older Windows: nothing to do */ }
  return true;
}

/**
 * Spelling: Windows and macOS use the system's own spell checker (no download).
 * Arabic and English are checked together where the system has them.
 */
function applySpellCheck(enabled) {
  const ses = session.defaultSession;
  ses.setSpellCheckerEnabled(Boolean(enabled));
  if (!enabled || process.platform === 'darwin') return;
  const available = new Set(ses.availableSpellCheckerLanguages || []);
  const wanted = ['en-US', 'en-GB', 'ar'].filter((code) => available.has(code) || [...available].some((a) => a.startsWith(code)));
  const languages = wanted.map((code) => (available.has(code) ? code : [...available].find((a) => a.startsWith(code)))).filter(Boolean);
  try { if (languages.length) ses.setSpellCheckerLanguages([...new Set(languages)]); } catch { /* keep the system default */ }
}

function applyLoginItem(enabled) {
  if (STORE_BUILD || !app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE) return;
  app.setLoginItemSettings({ openAtLogin: Boolean(enabled), args: ['--hidden'] });
}

/** macOS needs an application menu, or Copy, Paste and Quit stop working. */
function setMenu() {
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
  } else if (app.isPackaged) {
    Menu.setApplicationMenu(null);
  }
}

/** Unread count on the taskbar (Windows overlay), the Dock (macOS) or the launcher (Linux). */
function setUnreadBadge(image, label) {
  const count = Number.parseInt(label, 10) || 0;
  if (process.platform === 'darwin') { app.dock?.setBadge(count ? String(label) : ''); return true; }
  if (process.platform === 'linux') { app.setBadgeCount(count); return true; }
  if (!mainWindow) return false;
  if (!image) { mainWindow.setOverlayIcon(null, ''); return true; }
  mainWindow.setOverlayIcon(nativeImage.createFromDataURL(image), String(label || '').slice(0, 80));
  return true;
}

/** Where each system keeps the key that unlocks the encrypted database. */
const KEY_STORE = { win32: 'Windows data protection', darwin: 'the macOS Keychain', linux: 'a system keyring (GNOME Keyring or KWallet)' };

/**
 * The database key must be protected by the operating system. On Linux without a keyring,
 * Electron falls back to a fixed built-in password ("basic_text"), which protects nothing,
 * so that case is refused rather than storing secrets that anyone could read.
 */
function secureStorageReady() {
  if (!safeStorage.isEncryptionAvailable()) return false;
  if (process.platform === 'linux' && typeof safeStorage.getSelectedStorageBackend === 'function') {
    return !['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend());
  }
  return true;
}

/** Accept IPC only from this app's own top-level page. */
function handle(channel, handler) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== mainWindow.webContents.mainFrame || !isAppUrl(event.senderFrame.url)) {
      throw new Error('Request rejected.');
    }
    return handler(...args);
  });
}

function registerHandlers() {
  handle('state:get', () => api.state());
  handle('settings:language', (language) => api.setLanguage(language));
  handle('settings:update', (changes) => {
    const result = api.updateSettings(changes);
    if (changes && 'startAtLogin' in changes) applyLoginItem(result.settings.startAtLogin);
    if (changes && 'spellCheck' in changes) applySpellCheck(result.settings.spellCheck !== false);
    if (changes?.aiAlerts) importance.runOnce().catch(() => {});
    if (changes && 'autoUpdate' in changes) {
      if (result.settings.autoUpdate) updater.start(1000);
      else updater.stop();
    }
    if (changes && 'mcpEnabled' in changes) mcp?.syncWithSettings().catch(() => {});
    return result;
  });
  handle('ai:status', () => ai.status(api.aiConfigSecret()));
  handle('ai:configGet', () => api.aiConfigPublic());
  handle('ai:configSave', (input) => api.saveAiConfig(input));
  handle('ai:run', (request) => ai.run({
    task: String(request?.task || ''),
    text: String(request?.text || ''),
    language: request?.language === 'ar' ? 'ar' : 'en',
    preference: api.state().settings.aiProvider,
    config: api.aiConfigSecret(),
  }));
  handle('ai:cancel', () => ai.cancel());
  // Only these fixed pages can be opened this way (no URL comes from the interface).
  handle('help:open', (key) => {
    const pages = {
      googleAppPassword: 'https://myaccount.google.com/apppasswords',
      google2sv: 'https://myaccount.google.com/signinoptions/twosv',
      releases: 'https://github.com/tarikalkoht/emargy-mail/releases',
      resendKeys: 'https://resend.com/api-keys',
      resendReceiving: 'https://resend.com/docs/dashboard/receiving/introduction',
      storePage: STORE_PAGE,
      androidApp: ANDROID_APP,
    };
    if (!pages[key]) throw new Error('Unknown page.');
    return shell.openExternal(pages[key]);
  });
  handle('importance:status', () => ({ running: importance.running, error: importance.lastError }));
  handle('importance:run', () => importance.runOnce());
  handle('update:status', () => updater.status);
  handle('update:check', () => updater.check());
  handle('update:install', () => updater.install());
  handle('scene:get', () => api.sceneImage());
  handle('scene:set', (dataUrl) => api.setSceneImage(dataUrl ?? null));
  // Unread count on the taskbar button, drawn by the interface as a small PNG.
  handle('badge:set', ({ image, label, trayImage } = {}) => {
    const png = (value) => /^data:image\/png;base64,[a-z0-9+/=]+$/i.test(String(value)) && value.length <= 60_000;
    if (image && !png(image)) throw new Error('Invalid badge.');
    if (tray) {
      tray.setImage(trayImage && png(trayImage) ? nativeImage.createFromDataURL(trayImage) : trayIcon);
      refreshTrayMenu(Number.parseInt(label, 10) || 0);
    }
    return setUnreadBadge(image, image ? label : '');
  });
  handle('window:theme', (theme) => setTitleBarColors(theme));
  handle('app:info', () => ({ platform: process.platform, store: STORE_BUILD, portable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE), version: app.getVersion(), titleBar: process.platform === 'win32' ? TITLEBAR_HEIGHT : 0 }));
  handle('app:quit', () => { quitting = true; app.quit(); return true; });
  handle('clipboard:write', (value) => { clipboard.writeText(String(value ?? '').slice(0, 200_000)); return true; });
  handle('project:create', (input) => api.createProject(input));
  handle('project:update', (id, input) => api.updateProject(id, input));
  handle('project:delete', (id) => api.deleteProject(id));
  handle('account:detect', (email) => api.detectServers(email));
  handle('account:add', (input) => api.addAccount(input));
  handle('account:update', (id, changes) => api.updateAccount(id, changes));
  handle('account:delete', (id) => api.deleteAccount(id));
  handle('account:reorder', (ids) => api.reorderAccounts(ids));
  handle('project:reorder', (ids) => api.reorderProjects(ids));
  handle('storage:get', () => api.storage());
  handle('send:now', (id) => api.sendNow(id));
  handle('message:print', (html) => printer.print(html));
  handle('message:unsubscribe', async (messageId) => {
    const result = await api.unsubscribe(messageId);
    // Only the sender's own page is left: it opens in the browser (with the usual check).
    if (result.method === 'page') await openExternalSafely(result.url);
    return result;
  });
  handle('snooze:set', ({ messageId, until }) => api.snooze(messageId, until));
  handle('reminder:followup', ({ messageId, days }) => api.remindIfNoReply(messageId, days));
  handle('reminder:postpone', ({ id, until }) => api.postponeReminder(id, until));
  handle('reminder:dismiss', (id) => api.dismissReminder(id));
  handle('storage:free', () => api.freeSpace());
  // Microsoft sign-in opens the reader's own browser; the token never passes through the interface.
  handle('account:microsoft', async (input) => {
    const signed = await oauth.signIn({ loginHint: String(input?.email || '').slice(0, 320), openBrowser: (url) => shell.openExternal(url) });
    return api.addOAuthAccount(input, signed);
  });
  handle('account:microsoftRenew', async (accountId) => {
    const account = api.state().accounts.find((a) => a.id === accountId);
    if (!account) throw new Error('Account not found.');
    const signed = await oauth.signIn({ loginHint: account.email, openBrowser: (url) => shell.openExternal(url) });
    return api.renewOAuth(accountId, signed);
  });
  handle('microsoft:available', () => Boolean(oauth.MICROSOFT.clientId));
  handle('messages:allRead', (params) => api.markAllRead(params));
  handle('messages:older', (params) => api.loadOlder(params));
  handle('messages:searchServer', (params) => api.searchServer(params));
  handle('account:sync', (id) => api.syncAccount(id));
  handle('folder:sync', (id) => api.syncFolder(id));
  handle('sync:all', () => api.syncAll());
  handle('messages:list', (params) => api.listMessages(params));
  handle('thread:open', (id) => api.openThread(id));
  handle('thread:ids', (id, sameFolder) => api.threadIds(id, sameFolder));
  handle('messages:read', (ids, read) => api.setRead(ids, read));
  handle('messages:flag', (ids, flagged) => api.setFlagged(ids, flagged));
  handle('messages:archive', (ids) => api.archive(ids));
  handle('messages:trash', (ids) => api.trash(ids));
  handle('messages:move', (ids, folderId) => api.moveTo(ids, folderId));
  handle('messages:notSpam', (ids) => api.markNotSpam(ids));
  handle('messages:spam', (ids) => api.markSpam(ids));
  handle('messages:category', (ids, category) => api.setCategory(ids, category));
  handle('images:trust', (address) => api.trustImages(address));
  handle('contacts:search', (query) => api.contacts(query));
  handle('contacts:list', (params) => api.listContacts(params));
  handle('contacts:save', (input) => api.saveContact(input));
  handle('contacts:delete', (id) => api.deleteContact(id));
  handle('attachments:forward', (messageId) => api.forwardAttachments(messageId));
  handle('signature:save', (input) => api.saveSignature(input));
  handle('signature:delete', (id) => api.deleteSignature(id));
  handle('draft:save', (draft) => api.saveDraft(draft));
  handle('draft:get', (id) => api.getDraft(id));
  handle('draft:delete', (id) => api.deleteDraft(id));
  handle('draft:send', (draft) => api.approveAndSend(draft));
  handle('send:undo', (id) => api.cancelSend(id));
  handle('outbox:retry', (id) => api.retryOutbox(id));
  handle('outbox:remove', (id) => api.removeOutbox(id));
  handle('audit:list', () => api.audit());
  handle('template:save', (input) => api.saveTemplate(input));
  handle('template:delete', (id) => api.deleteTemplate(id));
  handle('rule:save', (input) => api.saveRule(input));
  handle('rule:delete', (id) => api.deleteRule(id));
  handle('rule:apply', () => api.applyRules());
  handle('invite:respond', ({ messageId, status }) => api.respondInvite(messageId, status));
  handle('mcp:status', () => mcp.status());
  handle('mcp:rotateToken', () => mcp.rotateToken());
  handle('phones:status', () => phones.status());
  handle('phones:pair', () => phones.startPairing());
  handle('phones:confirm', (isSame) => phones.confirmPairing(isSame));
  handle('phones:cancel', () => phones.cancelPairing());
  handle('phones:unlink', (id) => phones.unlink(id));
  handle('link:open', (url) => openExternalSafely(url));

  handle('backup:export', async ({ passphrase, includeSecrets = false } = {}) => {
    const buffer = api.exportBackupBuffer({ passphrase, includeSecrets });
    const stamp = new Date().toISOString().slice(0, 10);
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: `emargy-mail-backup-${stamp}.emargy`,
      filters: [{ name: 'Emargy Backup', extensions: ['emargy'] }],
    });
    if (result.canceled || !result.filePath) return null;
    fs.writeFileSync(result.filePath, buffer, { mode: 0o600 });
    return { path: result.filePath, bytes: buffer.length };
  });

  handle('backup:import', async ({ passphrase } = {}) => {
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: 'Emargy Backup', extensions: ['emargy'] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const buffer = fs.readFileSync(result.filePaths[0]);
    return api.importBackupBuffer({ buffer, passphrase });
  });

  handle('compose:pickImage', async () => {
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }] });
    if (result.canceled || !result.filePaths[0]) return null;
    const file = result.filePaths[0];
    if (fs.statSync(file).size > 5 * 1024 * 1024) throw new Error('Images must be smaller than 5 MB.');
    const ext = path.extname(file).slice(1).toLowerCase().replace('jpg', 'jpeg');
    return `data:image/${ext};base64,${fs.readFileSync(file).toString('base64')}`;
  });

  handle('attachment:preview', ({ messageId, index }) => api.previewAttachment(messageId, index));

  handle('attachment:save', async ({ messageId, index }) => {
    const file = await api.attachment(messageId, index);
    const result = await dialog.showSaveDialog(mainWindow, { defaultPath: path.basename(file.filename) });
    if (result.canceled || !result.filePath) return null;
    writeUntrustedFile(result.filePath, file.content);
    db.audit('attachment.saved', { messageId, filename: path.basename(file.filename) });
    return result.filePath;
  });

  handle('message:save', async ({ messageId }) => {
    const file = await api.messageFile(messageId);
    const result = await dialog.showSaveDialog(mainWindow, { defaultPath: file.filename, filters: [{ name: 'Email', extensions: ['eml'] }] });
    if (result.canceled || !result.filePath) return null;
    writeUntrustedFile(result.filePath, file.content);
    db.audit('message.saved', { messageId, filename: file.filename });
    return result.filePath;
  });

  handle('compose:pickFiles', async () => {
    const result = await dialog.showOpenDialog(mainWindow, { properties: ['openFile', 'multiSelections'] });
    if (result.canceled) return [];
    return result.filePaths.map((file) => {
      const size = fs.statSync(file).size;
      if (size > MAX_PICKED_FILE) throw new Error(`${path.basename(file)} is larger than 20 MB.`);
      return { filename: path.basename(file), contentType: 'application/octet-stream', size, content: fs.readFileSync(file).toString('base64') };
    });
  });
}

const liveNotifications = new Set(); // keep a reference so Windows click events still arrive

function preferences() {
  return api.state().settings;
}

function showNotification({ title, body, silent, onClick }) {
  const notice = new Notification({ title: String(title).slice(0, 120), body: String(body || '').slice(0, 240), silent });
  liveNotifications.add(notice);
  const release = () => liveNotifications.delete(notice);
  notice.on('click', () => {
    release();
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    onClick?.();
  });
  notice.on('close', release);
  notice.show();
}

function notifyNewMail({ newInbox = [] }) {
  if (!newInbox.length || !Notification.isSupported()) return;
  const prefs = preferences();
  if (prefs.notifyPrimaryOnly && prefs.inboxTabs !== false) newInbox = newInbox.filter((m) => !m.category || m.category === 'primary' || m.important);
  if (!newInbox.length) return;
  const arabic = db.getSetting('language', 'en') === 'ar';
  const projects = new Map(db.listProjects().map((p) => [p.id, p.name]));
  for (const group of selectNotifications(newInbox, prefs)) {
    const text = notificationText(group, { projectName: projects.get(group.projectId) || '', arabic, preview: prefs.notifyPreview !== false });
    const single = group.items.length === 1;
    showNotification({
      ...text,
      silent: prefs.notifySound === false,
      onClick: () => (single ? emit('open:message', { id: group.items[0].id }) : emit('open:scope', { kind: 'project', projectId: group.projectId })),
    });
  }
}

/** A follow-up with no reply, or a snoozed conversation back in the inbox. */
function notifyReminder(item) {
  if (!Notification.isSupported()) return;
  const prefs = preferences();
  if (prefs.notifications === false || prefs.notifyMode === 'off') return;
  const arabic = db.getSetting('language', 'en') === 'ar';
  const subject = item.subject || (arabic ? '(بلا عنوان)' : '(no subject)');
  const followUp = item.kind === 'followup';
  const who = followUp ? displayAddress(item.to) : displayAddress(item.from);
  showNotification({
    title: followUp
      ? (arabic ? `لم يصلك رد بعد${who ? ` من ${who}` : ''}` : `No reply yet${who ? ` from ${who}` : ''}`)
      : (arabic ? 'عادت رسالة أجّلتها' : 'A snoozed conversation is back'),
    body: followUp
      ? (arabic ? `${subject}\nأرسلتها قبل ${arabicDays(item.days)}. هل تريد المتابعة؟` : `${subject}\nSent ${item.days} day${item.days === 1 ? '' : 's'} ago. Time to follow up?`)
      : `${who ? `${who} · ` : ''}${subject}`,
    silent: prefs.notifySound === false,
    onClick: () => (item.messageId ? emit('open:message', { id: item.messageId }) : emit('open:view', 'reminders')),
  });
}

function arabicDays(n) {
  if (n === 1) return 'يوم';
  if (n === 2) return 'يومين';
  return n >= 3 && n <= 10 ? `${n} أيام` : `${n} يوماً`;
}

/** "Name <a@b>, c@d" -> "Name" (first person only, for a short notification line). */
function displayAddress(value = '') {
  const first = String(value).split(/[,;]/)[0].trim();
  const named = first.match(/^"?([^"<]+?)"?\s*<[^>]+>$/);
  return (named ? named[1] : first.replace(/[<>]/g, '')).slice(0, 60);
}

const CATEGORY_LABELS = {
  ar: { offer: 'عرض', government: 'جهة حكومية', project: 'مشروع', invoice: 'فاتورة', legal: 'قانوني', meeting: 'اجتماع', other: 'مهم' },
  en: { offer: 'Offer', government: 'Government', project: 'Project', invoice: 'Invoice', legal: 'Legal', meeting: 'Meeting', other: 'Important' },
};

const { ANDROID_APP } = require('./androidApp.cjs');
const STORE_PAGE = 'ms-windows-store://pdp/?productid=9P80CNCHC1QX';
let updateNotified = '';

/** One Windows notification per new version: ready to install, or (portable copy) ready to download. */
function notifyUpdate(status) {
  if (!['ready', 'available'].includes(status?.state) || !status.version || updateNotified === status.version) return;
  if (!Notification.isSupported()) return;
  updateNotified = status.version;
  const ar = arabicUi();
  const ready = status.state === 'ready';
  showNotification({
    title: ar ? `إصدار جديد من إيمارجي ميل: ${status.version}` : `Emargy Mail ${status.version} is available`,
    body: ready
      ? (ar ? 'التحديث نُزّل وتم التحقق من توقيعه. اضغط هنا ثم «أعد التشغيل الآن».' : 'Downloaded and signature-checked. Click here, then “Restart now”.')
      : (ar ? 'اضغط هنا لتنزيل الإصدار الجديد.' : 'Click here to download the new version.'),
    silent: true,
    onClick: () => emit('open:update', status),
  });
}

function notifyImportant(found) {
  if (!found.length || !Notification.isSupported()) return;
  const prefs = preferences();
  // Important mail passes quiet hours, but "off" and muted projects are respected.
  const messages = selectNotifications(found.map((m) => ({ ...m, aiImportant: true })), { ...prefs, notifyMode: prefs.notifyMode === 'off' ? 'off' : 'important' })
    .flatMap((group) => group.items);
  if (!messages.length) return;
  const arabic = db.getSetting('language', 'en') === 'ar';
  const first = messages[0];
  const label = CATEGORY_LABELS[arabic ? 'ar' : 'en'][first.aiNote?.category] || '';
  const preview = prefs.notifyPreview !== false;
  showNotification({
    title: messages.length === 1
      ? (arabic ? `بريد مهم · ${label}` : `Important mail · ${label}`)
      : (arabic ? `${messages.length} رسائل مهمة تحتاج انتباهك` : `${messages.length} important messages need you`),
    body: preview ? `${first.from} · ${first.subject}\n${first.aiNote?.reason || ''}` : (first.aiNote?.reason || ''),
    silent: prefs.notifySound === false,
    onClick: () => emit(messages.length === 1 ? 'open:message' : 'open:scope', messages.length === 1 ? { id: first.id } : { kind: 'unified', role: 'important' }),
  });
}

function openStorage() {
  if (!secureStorageReady()) {
    throw new Error(`Emargy Mail keeps its encryption key in ${KEY_STORE[process.platform] || 'the system key store'}, which is not available, so it cannot store your data securely.`);
  }
  const dataDir = app.getPath('userData');
  const vault = new Vault({
    keyFile: path.join(dataDir, 'vault.key'),
    protect: (key) => safeStorage.encryptString(key.toString('base64')),
    unprotect: (data) => Buffer.from(safeStorage.decryptString(data), 'base64'),
  });
  db = new Database({ file: path.join(dataDir, 'emargy.db'), vault });
  // The prototype stored data in a plaintext JSON file (in a differently named folder when run from source).
  const legacyFiles = new Set([path.join(dataDir, 'emargy-mail.json')]);
  if (!process.env.EMARGY_DATA_DIR) legacyFiles.add(path.join(app.getPath('appData'), 'emargy-mail', 'emargy-mail.json'));
  for (const legacyFile of legacyFiles) {
    migrateLegacyStore({
      db,
      legacyFile,
      decryptLegacySecret: (secret) => (secret ? safeStorage.decryptString(Buffer.from(secret, 'base64')) : ''),
    });
  }
}

app.on('second-instance', () => {
  if (mainWindow || db) showWindow();
});

app.whenReady().then(() => {
  try {
    openStorage();
  } catch (error) {
    dialog.showErrorBox('Emargy Mail', error.message);
    app.quit();
    return;
  }
  setMenu();
  hardenSession();
  const forward = (channel, payload) => {
    emit(channel, payload);
    if (channel === 'mail:changed') {
      if (payload?.newInbox?.length) {
        api?.applyRulesToMessages(payload.newInbox.map((m) => m.id)).catch(() => {});
        importance?.poke();
      }
      notifyNewMail(payload);
    }
  };
  // EMARGY_INITIAL_WINDOW only exists so tests can use a small mailbox.
  sync = new SyncManager({ db, emit: forward, initialWindow: Number(process.env.EMARGY_INITIAL_WINDOW) || undefined });
  outbox = new Outbox({ db, sync, emit: forward });
  api = createApi({ db, sync, outbox, emit: forward });
  updater = new Updater({
    currentVersion: app.getVersion(),
    isPackaged: app.isPackaged,
    portable: Boolean(process.env.PORTABLE_EXECUTABLE_FILE),
    // EMARGY_STORE only exists so tests can act like the Store package.
    store: Boolean(process.windowsStore) || process.env.EMARGY_STORE === '1',
    emit: (status) => { emit('update:status', status); notifyUpdate(status); },
    onQuit: () => app.quit(),
  });
  importance = new ImportanceWatcher({
    db,
    ai,
    settings: () => ({ ...DEFAULT_SETTINGS, ...db.getSetting('preferences', {}) }),
    language: () => db.getSetting('language', 'en'),
    emit,
    notify: notifyImportant,
  });
  reminders = new ReminderWatcher({ db, sync, emit: forward, notify: notifyReminder });
  printer = createPrinter({ BrowserWindow, session, parent: () => mainWindow });
  mcp = new LocalMcpServer({ db, api });
  phones = new PhoneLink({ db, emit: forward });
  registerHandlers();
  createTray();
  createWindow();
  applyLoginItem(api.state().settings.startAtLogin);
  applySpellCheck(api.state().settings.spellCheck !== false);
  setTimeout(() => importance.poke(), 15_000);
  sync.start();
  outbox.start();
  reminders.start();
  mcp.syncWithSettings().catch(() => {});
  phones.start().catch(() => {});
  if (api.state().settings.autoUpdate) updater.start();
  // Keep the local copy within the chosen retention: shortly after start, then daily.
  const upkeep = () => { try { api.maintainStorage(); } catch { /* next round */ } };
  setTimeout(upkeep, 2 * 60_000);
  setInterval(upkeep, 24 * 60 * 60_000).unref?.();
});

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

let stopping = false;
app.on('before-quit', (event) => {
  quitting = true;
  if (stopping || !sync) return;
  event.preventDefault();
  stopping = true;
  outbox?.stop();
  reminders?.stop();
  mcp?.stop().catch(() => {});
  phones?.stop().catch(() => {});
  sync.stop().finally(() => {
    db?.close();
    app.quit();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (db) showWindow();
});
