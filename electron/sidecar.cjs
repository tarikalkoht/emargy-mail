/**
 * Pure Node.js mail engine sidecar for the Tauri 2 desktop shell.
 *
 * Speaks newline-delimited JSON over stdin/stdout with the Rust host:
 *   Host -> Sidecar:
 *     { type: "init", dataDir, vaultKeyBase64, version, isPackaged, store, portable }
 *     { type: "req",  id, channel, args }
 *     { type: "shutdown" }
 *   Sidecar -> Host:
 *     { type: "ready" }
 *     { type: "res",   id, ok: true, result } | { type: "res", id, ok: false, error }
 *     { type: "event", channel, payload }
 *     { type: "host",  action, payload }
 *
 * Zero Electron dependencies.
 */
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { Vault } = require('./vault.cjs');
const { Database } = require('./db.cjs');
const { SyncManager } = require('./sync.cjs');
const { Outbox } = require('./outbox.cjs');
const { createApi, DEFAULT_SETTINGS } = require('./api.cjs');
const ai = require('./ai.cjs');
const oauth = require('./oauth.cjs');
const { Updater } = require('./updater.cjs');
const { ImportanceWatcher } = require('./importance.cjs');
const { ReminderWatcher } = require('./reminders.cjs');
const { selectNotifications, notificationText } = require('./notify.cjs');
const { LocalMcpServer } = require('./mcp.cjs');
const { PhoneLink } = require('./phones.cjs');
const { ANDROID_APP } = require('./androidApp.cjs');

const STORE_PAGE = 'ms-windows-store://pdp/?productid=9P80CNCHC1QX';

let db;
let sync;
let outbox;
let api;
let updater;
let importance;
let reminders;
let mcp;
let phones;
let config = {};
let shuttingDown = false;

function writeMsg(msg) {
  try {
    process.stdout.write(`${JSON.stringify(msg)}\n`);
  } catch {
    // stdout closed
  }
}

function emitEvent(channel, payload) {
  writeMsg({ type: 'event', channel, payload });
}

function hostAction(action, payload) {
  writeMsg({ type: 'host', action, payload });
}

function displayAddress(raw = '') {
  const first = String(raw || '').split(',')[0].trim();
  const match = first.match(/^"?([^"<]+?)"?\s*</);
  return (match ? match[1] : first.replace(/[<>]/g, '')).trim();
}

function arabicDays(days) {
  if (days === 1) return 'يوم';
  if (days === 2) return 'يومين';
  if (days >= 3 && days <= 10) return `${days} أيام`;
  return `${days} يوماً`;
}

function notifyNewMail({ newInbox = [] }) {
  if (!newInbox.length) return;
  const prefs = api.state().settings;
  let items = newInbox;
  if (prefs.notifyPrimaryOnly && prefs.inboxTabs !== false) {
    items = items.filter((m) => !m.category || m.category === 'primary' || m.important);
  }
  if (!items.length) return;
  const arabic = db.getSetting('language', 'en') === 'ar';
  const projects = new Map(db.listProjects().map((p) => [p.id, p.name]));
  for (const group of selectNotifications(items, prefs)) {
    const text = notificationText(group, {
      projectName: projects.get(group.projectId) || '',
      arabic,
      preview: prefs.notifyPreview !== false,
    });
    hostAction('notify', { title: text.title, body: text.body, silent: prefs.notifySound === false });
  }
}

function notifyReminder(item) {
  const prefs = api.state().settings;
  if (prefs.notifications === false || prefs.notifyMode === 'off') return;
  const arabic = db.getSetting('language', 'en') === 'ar';
  const subject = item.subject || (arabic ? '(بلا عنوان)' : '(no subject)');
  const followUp = item.kind === 'followup';
  const who = followUp ? displayAddress(item.to) : displayAddress(item.from);
  hostAction('notify', {
    title: followUp
      ? (arabic ? `لم يصلك رد بعد${who ? ` من ${who}` : ''}` : `No reply yet${who ? ` from ${who}` : ''}`)
      : (arabic ? 'عادت رسالة أجّلتها' : 'A snoozed conversation is back'),
    body: followUp
      ? (arabic ? `${subject}\nأرسلتها قبل ${arabicDays(item.days)}. هل تريد المتابعة؟` : `${subject}\nSent ${item.days} day${item.days === 1 ? '' : 's'} ago. Time to follow up?`)
      : `${who ? `${who} · ` : ''}${subject}`,
    silent: prefs.notifySound === false,
  });
}

function notifyImportant(found) {
  if (!found.length) return;
  const prefs = api.state().settings;
  const messages = selectNotifications(
    found.map((m) => ({ ...m, aiImportant: true })),
    { ...prefs, notifyMode: prefs.notifyMode === 'off' ? 'off' : 'important' },
  );
  if (!messages.length) return;
  const arabic = db.getSetting('language', 'en') === 'ar';
  const projects = new Map(db.listProjects().map((p) => [p.id, p.name]));
  for (const group of messages) {
    const text = notificationText(group, {
      projectName: projects.get(group.projectId) || '',
      arabic,
      preview: prefs.notifyPreview !== false,
    });
    hostAction('notify', { title: text.title, body: text.body, silent: prefs.notifySound === false });
  }
}

function notifyUpdate(status) {
  if (!['ready', 'available'].includes(status?.state)) return;
  const arabic = db.getSetting('language', 'en') === 'ar';
  hostAction('notify', {
    title: arabic ? `إيمارجي ميل ${status.version} جاهز` : `Emargy Mail ${status.version} is ready`,
    body: status.state === 'ready'
      ? (arabic ? 'نُزّل التحديث وتم التحقق من توقيعه. افتح التطبيق لإعادة التشغيل.' : 'The update was downloaded and verified. Open Emargy Mail to restart.')
      : (arabic ? 'إصدار جديد متاح للتنزيل.' : 'A new version is available to download.'),
    silent: false,
  });
}

function init(opts) {
  config = opts || {};
  const dataDir = config.dataDir;
  fs.mkdirSync(dataDir, { recursive: true });
  const vault = new Vault({ rawKey: Buffer.from(config.vaultKeyBase64, 'base64') });
  db = new Database({ file: path.join(dataDir, 'emargy.db'), vault });

  const forward = (channel, payload) => {
    emitEvent(channel, payload);
    if (channel === 'mail:changed') {
      if (payload?.newInbox?.length) {
        api?.applyRulesToMessages(payload.newInbox.map((m) => m.id)).catch(() => {});
        importance?.poke();
      }
      notifyNewMail(payload);
    }
  };

  sync = new SyncManager({
    db,
    emit: forward,
    initialWindow: Number(process.env.EMARGY_INITIAL_WINDOW) || undefined,
  });
  outbox = new Outbox({ db, sync, emit: forward });
  api = createApi({ db, sync, outbox, emit: forward });
  updater = new Updater({
    currentVersion: config.version || '0.13.2',
    isPackaged: Boolean(config.isPackaged),
    portable: Boolean(config.portable),
    store: Boolean(config.store),
    onInstall: (installer) => hostAction('installUpdate', { installer }),
    emit: (status) => { emitEvent('update:status', status); notifyUpdate(status); },
    onQuit: () => hostAction('quit', {}),
  });
  importance = new ImportanceWatcher({
    db,
    ai,
    settings: () => ({ ...DEFAULT_SETTINGS, ...db.getSetting('preferences', {}) }),
    language: () => db.getSetting('language', 'en'),
    emit: emitEvent,
    notify: notifyImportant,
  });
  reminders = new ReminderWatcher({ db, sync, emit: forward, notify: notifyReminder });
  mcp = new LocalMcpServer({ db, api });
  phones = new PhoneLink({ db, emit: forward });

  setTimeout(() => importance.poke(), 15_000).unref?.();
  setTimeout(() => { if (!shuttingDown) sync.start(); }, 800).unref?.();
  outbox.start();
  reminders.start();
  mcp.syncWithSettings().catch(() => {});
  phones.start().catch(() => {});
  if (api.state().settings.autoUpdate) updater.start();

  const upkeep = () => { try { api.maintainStorage(); } catch { /* next round */ } };
  setTimeout(upkeep, 2 * 60_000).unref?.();
  setInterval(upkeep, 24 * 60 * 60_000).unref?.();

  writeMsg({ type: 'ready' });
  // Hydrate older messages in non-blocking background chunks right after UI is ready.
  db.hydrateOlderHeaders({
    onDone: (added) => {
      if (added > 0) emitEvent('mail:changed', { newInbox: [] });
    },
  });
}

const HELP_PAGES = {
  googleAppPassword: 'https://myaccount.google.com/apppasswords',
  google2sv: 'https://myaccount.google.com/signinoptions/twosv',
  releases: 'https://github.com/tarikalkoht/emargy-mail/releases',
  resendKeys: 'https://resend.com/api-keys',
  resendReceiving: 'https://resend.com/docs/dashboard/receiving/introduction',
  storePage: STORE_PAGE,
  androidApp: ANDROID_APP,
};

async function dispatch(channel, args = []) {
  switch (channel) {
    case 'state:get': return api.state();
    case 'settings:language': return api.setLanguage(args[0]);
    case 'settings:update': {
      const changes = args[0];
      const result = api.updateSettings(changes);
      if (changes && 'startAtLogin' in changes) hostAction('autostart', { enabled: Boolean(result.settings.startAtLogin) });
      if (changes?.aiAlerts) importance.runOnce().catch(() => {});
      if (changes && 'autoUpdate' in changes) {
        if (result.settings.autoUpdate) updater.start(1000);
        else updater.stop();
      }
      if (changes && 'mcpEnabled' in changes) mcp.syncWithSettings().catch(() => {});
      return result;
    }
    case 'ai:status': return ai.status(api.aiConfigSecret());
    case 'ai:configGet': return api.aiConfigPublic();
    case 'ai:configSave': return api.saveAiConfig(args[0]);
    case 'ai:run': {
      const req = args[0] || {};
      return ai.run({
        task: String(req.task || ''),
        text: String(req.text || ''),
        language: req.language === 'ar' ? 'ar' : 'en',
        preference: api.state().settings.aiProvider,
        config: api.aiConfigSecret(),
      });
    }
    case 'ai:cancel': return ai.cancel();
    case 'help:open': {
      const url = HELP_PAGES[args[0]];
      if (!url) throw new Error('Unknown page.');
      hostAction('openExternal', { url });
      return true;
    }
    case 'importance:status': return { running: importance.running, error: importance.lastError };
    case 'importance:run': return importance.runOnce();
    case 'update:status': return updater.status;
    case 'update:check': return updater.check();
    case 'update:install': return updater.install();
    case 'scene:get': return api.sceneImage();
    case 'scene:set': return api.setSceneImage(args[0] ?? null);
    case 'project:create': return api.createProject(args[0]);
    case 'project:update': return api.updateProject(args[0], args[1]);
    case 'project:delete': return api.deleteProject(args[0]);
    case 'project:reorder': return api.reorderProjects(args[0]);
    case 'account:detect': return api.detectServers(args[0]);
    case 'account:add': return api.addAccount(args[0]);
    case 'account:update': return api.updateAccount(args[0], args[1]);
    case 'account:delete': return api.deleteAccount(args[0]);
    case 'account:reorder': return api.reorderAccounts(args[0]);
    case 'account:microsoft': {
      const input = args[0] || {};
      const signed = await oauth.signIn({
        loginHint: String(input.email || '').slice(0, 320),
        openBrowser: (url) => hostAction('openExternal', { url }),
      });
      return api.addOAuthAccount(input, signed);
    }
    case 'account:microsoftRenew': {
      const accountId = args[0];
      const account = api.state().accounts.find((a) => a.id === accountId);
      if (!account) throw new Error('Account not found.');
      const signed = await oauth.signIn({
        loginHint: account.email,
        openBrowser: (url) => hostAction('openExternal', { url }),
      });
      return api.renewOAuth(accountId, signed);
    }
    case 'microsoft:available': return Boolean(oauth.MICROSOFT.clientId);
    case 'account:sync': return api.syncAccount(args[0]);
    case 'folder:sync': return api.syncFolder(args[0]);
    case 'sync:all': return api.syncAll();
    case 'storage:get': return api.storage();
    case 'storage:free': return api.freeSpace();
    case 'send:now': return api.sendNow(args[0]);
    case 'message:unsubscribe': {
      const result = await api.unsubscribe(args[0]);
      if (result.method === 'page') hostAction('openExternal', { url: result.url });
      return result;
    }
    case 'snooze:set': return api.snooze(args[0]?.messageId, args[0]?.until);
    case 'reminder:followup': return api.remindIfNoReply(args[0]?.messageId, args[0]?.days);
    case 'reminder:postpone': return api.postponeReminder(args[0]?.id, args[0]?.until);
    case 'reminder:dismiss': return api.dismissReminder(args[0]);
    case 'messages:list': return api.listMessages(args[0]);
    case 'thread:open': return api.openThread(args[0]);
    case 'thread:ids': return api.threadIds(args[0], args[1]);
    case 'messages:read': return api.setRead(args[0], args[1]);
    case 'messages:allRead': return api.markAllRead(args[0]);
    case 'messages:older': return api.loadOlder(args[0]);
    case 'messages:searchServer': return api.searchServer(args[0]);
    case 'messages:flag': return api.setFlagged(args[0], args[1]);
    case 'messages:archive': return api.archive(args[0]);
    case 'messages:trash': return api.trash(args[0]);
    case 'messages:move': return api.moveTo(args[0], args[1]);
    case 'messages:notSpam': return api.markNotSpam(args[0]);
    case 'messages:spam': return api.markSpam(args[0]);
    case 'messages:category': return api.setCategory(args[0], args[1]);
    case 'images:trust': return api.trustImages(args[0]);
    case 'contacts:search': return api.contacts(args[0]);
    case 'contacts:list': return api.listContacts(args[0]);
    case 'contacts:save': return api.saveContact(args[0]);
    case 'contacts:delete': return api.deleteContact(args[0]);
    case 'contacts:parseText': return api.parseContactsText(args[0]);
    case 'contacts:importText': return api.importContactsText(args[0]);
    case 'contacts:exportText': return api.exportContactsText(args[0]);
    case 'bulk:send': return api.sendBulk(args[0]);
    case 'attachments:forward': return api.forwardAttachments(args[0]);
    case 'attachment:preview': return api.previewAttachment(args[0]?.messageId, args[0]?.index);
    case 'attachment:fetch': {
      const file = await api.attachment(args[0]?.messageId, args[0]?.index);
      return { filename: path.basename(file.filename), contentBase64: file.content.toString('base64') };
    }
    case 'message:fetchFile': {
      const file = await api.messageFile(args[0]?.messageId);
      return { filename: file.filename, contentBase64: file.content.toString('base64') };
    }
    case 'message:audited': {
      db.audit('message.saved', { messageId: args[0]?.messageId, filename: args[0]?.filename });
      return true;
    }
    case 'attachment:audited': {
      db.audit('attachment.saved', { messageId: args[0]?.messageId, filename: args[0]?.filename });
      return true;
    }
    case 'signature:save': return api.saveSignature(args[0]);
    case 'signature:delete': return api.deleteSignature(args[0]);
    case 'template:save': return api.saveTemplate(args[0]);
    case 'template:delete': return api.deleteTemplate(args[0]);
    case 'rule:save': return api.saveRule(args[0]);
    case 'rule:delete': return api.deleteRule(args[0]);
    case 'rule:apply': return api.applyRules();
    case 'invite:respond': return api.respondInvite(args[0]?.messageId, args[0]?.status);
    case 'backup:exportBuffer': {
      const buf = api.exportBackupBuffer(args[0]);
      return { contentBase64: buf.toString('base64'), bytes: buf.length };
    }
    case 'backup:importBuffer': {
      const buf = Buffer.from(String(args[0]?.contentBase64 || ''), 'base64');
      return api.importBackupBuffer({ buffer: buf, passphrase: args[0]?.passphrase });
    }
    case 'mcp:status': return mcp.status();
    case 'mcp:rotateToken': return mcp.rotateToken();
    case 'phones:status': return phones.status();
    case 'phones:pair': return phones.startPairing();
    case 'phones:confirm': return phones.confirmPairing(args[0]);
    case 'phones:cancel': return phones.cancelPairing();
    case 'phones:unlink': return phones.unlink(args[0]);
    case 'draft:save': return api.saveDraft(args[0]);
    case 'draft:get': return api.getDraft(args[0]);
    case 'draft:delete': return api.deleteDraft(args[0]);
    case 'draft:send': return api.approveAndSend(args[0]);
    case 'send:undo': return api.cancelSend(args[0]);
    case 'outbox:retry': return api.retryOutbox(args[0]);
    case 'outbox:remove': return api.removeOutbox(args[0]);
    case 'audit:list': return api.audit();
    case 'settings:closeToTray': return api.state().settings.closeToTray !== false;
    default: throw new Error(`Unknown RPC channel: ${channel}`);
  }
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  try { outbox?.stop(); } catch { /* ignore */ }
  try { reminders?.stop(); } catch { /* ignore */ }
  try { await mcp?.stop(); } catch { /* ignore */ }
  try { await phones?.stop(); } catch { /* ignore */ }
  try { await sync?.stop(); } catch { /* ignore */ }
  try { db?.close(); } catch { /* ignore */ }
  process.exit(0);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.type === 'init') {
    try {
      init(msg);
    } catch (error) {
      writeMsg({ type: 'init_error', error: error.message || String(error) });
    }
    return;
  }
  if (msg.type === 'shutdown') {
    await shutdown();
    return;
  }
  if (msg.type === 'req') {
    try {
      const result = await dispatch(msg.channel, msg.args || []);
      writeMsg({ type: 'res', id: msg.id, ok: true, result });
    } catch (error) {
      writeMsg({ type: 'res', id: msg.id, ok: false, error: error?.message || String(error) });
    }
  }
});
rl.on('close', () => { shutdown(); });
process.on('SIGINT', () => { shutdown(); });
process.on('SIGTERM', () => { shutdown(); });
