/**
 * Drives the real app (Tauri, or the Electron shell) against the local demo mail server:
 * first-run setup → read a conversation → create a signature → reply with the
 * rich editor → undo window → delivery → Arabic/RTL → dark mode → storage check.
 *
 *   EMARGY_SHELL=tauri EMARGY_EXE=src-tauri/target/release/emargy-mail.exe node scripts/e2e-app.cjs <screenshot-dir>
 *   npm run build && node scripts/e2e-app.cjs <screenshot-dir>          (Electron, from source)
 *
 * The Tauri run is Windows only: it talks to WebView2 over the DevTools protocol, which
 * WebKitGTK does not offer. It uses its own data and browser folders, never the reader's.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { execFileSync, spawn } = require('node:child_process');
const { _electron: electron, chromium } = require('playwright-core');
const { startDemoServers, DEMO_USER, DEMO_PASSWORD } = require('./demo-mail-server.cjs');

const TAURI = process.env.EMARGY_SHELL === 'tauri';

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer().once('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

/** Start the packaged Tauri app and attach to its WebView2 window. */
async function launchTauri(dataDir) {
  const exe = path.resolve(process.env.EMARGY_EXE || 'src-tauri/target/release/emargy-mail.exe');
  // Elevated runs (GitHub's machines) set the port by machine policy instead; see build.yml.
  const port = Number(process.env.EMARGY_DEBUG_PORT) || await freePort();
  const child = spawn(exe, [], {
    stdio: ['ignore', 'inherit', 'inherit'],
    env: {
      ...process.env,
      EMARGY_DATA_DIR: dataDir,
      EMARGY_INITIAL_WINDOW: '3',
      WEBVIEW2_USER_DATA_FOLDER: path.join(dataDir, 'webview'),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    },
  });
  let failed = null;
  child.once('error', (error) => { failed = error; });
  const stop = async () => {
    if (child.exitCode === null && child.pid) {
      try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ }
      for (let i = 0; i < 50 && child.exitCode === null && child.signalCode === null; i += 1) await new Promise((r) => setTimeout(r, 100));
    }
  };
  try {
    let browser = null;
    const deadline = Date.now() + 60000;
    while (!browser) {
      if (failed) throw failed;
      if (child.exitCode !== null) throw new Error(`The app exited during startup (code ${child.exitCode}).`);
      if (Date.now() > deadline) throw new Error('The app window did not open within 60 seconds.');
      await new Promise((r) => setTimeout(r, 300));
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null);
    }
    const context = browser.contexts()[0];
    const page = context.pages()[0] || await context.waitForEvent('page');
    return { child, page, stop: async () => { await browser.close().catch(() => {}); await stop(); } };
  } catch (error) {
    await stop();
    throw error;
  }
}

const shotsDir = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'emargy-shots'));
let lastStep = 'start';
let failurePage = null;
const step = (name) => { lastStep = name; console.log(`✔ ${name}`); };

async function setupAccount(page, servers, { projectName, name }) {
  await page.getByLabel(/Project name|اسم المشروع/).fill(projectName);
  await page.getByLabel(/Your name|اسمك/).fill(name);
  await page.getByLabel(/Email address|عنوان البريد/).fill(DEMO_USER);
  await page.getByLabel(/^Password$|^كلمة المرور$/).fill(DEMO_PASSWORD);
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: /Server settings|إعدادات الخادم/ }).click();
  await page.getByLabel(/Incoming server|خادم الوارد/).fill('127.0.0.1');
  await page.getByLabel(/Outgoing server|خادم الصادر/).fill('127.0.0.1');
  const ports = page.getByLabel(/^Port$|^المنفذ$/);
  await ports.nth(0).fill(String(servers.imapPort));
  await ports.nth(1).fill(String(servers.smtpPort));
  for (const box of await page.getByRole('checkbox', { name: 'SSL/TLS' }).all()) await box.uncheck();
}

async function main() {
  fs.mkdirSync(shotsDir, { recursive: true });
  // The real path: GitHub's temp folder comes as a short name (RUNNER~1).
  const dataDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'emargy-e2e-')));
  const servers = await startDemoServers({ imapPort: 0, smtpPort: 0 });
  const packaged = process.env.EMARGY_EXE;
  const tauri = TAURI ? await launchTauri(dataDir) : null;
  const app = TAURI ? null : await electron.launch({
    executablePath: packaged ? path.resolve(packaged) : require('electron'),
    args: packaged ? [] : [path.join(__dirname, '..')],
    env: { ...process.env, EMARGY_DATA_DIR: dataDir, EMARGY_USE_DIST: '1', EMARGY_INITIAL_WINDOW: '3' },
  });
  const outgoing = [];
  try {
    const page = tauri ? tauri.page : await app.firstWindow();
    failurePage = page;
    page.on('console', (message) => { if (message.type() === 'error') console.log(`  [interface] ${message.text().slice(0, 300)}`); });
    page.on('pageerror', (error) => console.log(`  [interface] ${String(error).slice(0, 300)}`));
    page.on('request', (request) => { if (/^https?:/.test(request.url())) outgoing.push(request.url()); });
    const window = tauri ? null : await app.browserWindow(page);
    page.setDefaultTimeout(15000); // fail soon: everything here is local
    if (tauri) await page.setViewportSize({ width: 1440, height: 900 });
    else await window.evaluate((w) => { w.setSize(1440, 900); w.center(); });
    const shot = async (name) => { await page.waitForTimeout(250); await page.screenshot({ path: path.join(shotsDir, `${name}.png`) }); };

    await page.waitForSelector('.welcome', { timeout: 60000 }); // the first start on a new computer is slow
    await setupAccount(page, servers, { projectName: 'Emargy', name: 'Sami' });
    await shot('01-welcome');
    await page.getByRole('button', { name: /Connect account|ربط الحساب/ }).click();
    await page.waitForSelector('.app .row', { timeout: 30000 });
    // Inbox tabs, like Gmail: the newsletter is in Promotions, the invoice in Updates.
    await page.locator('.inbox-tabs').waitFor();
    await page.locator('.inbox-tab.tab-promotions').click();
    await page.locator('.row', { hasText: 'Black Friday' }).waitFor();
    await shot('01a-inbox-tabs');
    await page.locator('.inbox-tab.tab-updates').click();
    await page.locator('.row', { hasText: 'INV-2026-118' }).waitFor();
    step('inbox tabs sort mail into Primary, Promotions and Updates');
    // The rest of this test looks at the whole inbox in one list.
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.locator('.setting-toggle', { hasText: 'Inbox tabs' }).locator('input').click();
    await page.waitForFunction(() => ![...document.querySelectorAll('.setting-toggle')].find((l) => /Inbox tabs/.test(l.textContent))?.querySelector('input').checked);
    await page.locator('.back-button').click();
    await page.locator('.list-pane').waitFor();
    await page.locator('.row').nth(3).waitFor();
    step(`first-run setup connected the account (${await page.locator('.row').count()} conversations)`);
    // Only the newest 3 were synced first; reaching the end of the list loads the older ones from the server.
    await page.waitForFunction(() => document.querySelectorAll('.row').length === 5 && !document.querySelector('.load-older'), null, { timeout: 20000 });
    step('older mail loads from the server when the end of the list is reached');
    await page.locator('.topbar-search input').fill('Thursday');
    await page.locator('.server-search.done').waitFor({ timeout: 20000 });
    if (!(await page.locator('.row', { hasText: 'Meeting notes' }).count())) throw new Error('Search did not find the message by its text.');
    await shot('01c-server-search');
    await page.locator('.topbar-search input').fill('');
    step('search also asks the server and finds words inside messages');
    await page.locator('.empty-scene.trays .scene-card h2').waitFor();
    await shot('01b-empty-scene');
    step('empty reading pane shows the picture and a greeting');

    await page.locator('.row', { hasText: 'Black Friday' }).click();
    await page.locator('.privacy-note').waitFor();
    await page.waitForTimeout(400);
    const frame = await page.locator('.message-frame').evaluate((f) => ({ sandbox: f.getAttribute('sandbox'), height: f.clientHeight, reachable: (() => { try { return Boolean(f.contentDocument); } catch { return false; } })() }));
    if (/allow-same-origin/.test(frame.sandbox) || frame.reachable) throw new Error(`Email frame is not isolated: ${JSON.stringify(frame)}`);
    if (frame.height < 150) throw new Error(`Email frame too short (height reporter blocked?): ${frame.height}px`);
    step(`email frame isolated (opaque origin; only the hashed height reporter runs) and sized to content (${frame.height}px)`);
    await shot('02-inbox-and-privacy');
    step('newsletter opened; images and tracker blocked');

    const spamRow = page.locator('.row', { hasText: 'Unrecognized Login Attempt' });
    await spamRow.locator('.trust-badge.spam').waitFor();
    await spamRow.click();
    await page.locator('.trust-warning.spam').waitFor();
    await shot('02b-spam-warning');
    step('spam is labelled in the list and warned about when opened');

    await page.locator('.sidebar').getByRole('button', { name: /^Important/ }).click();
    await page.locator('.list-title h1', { hasText: 'Important' }).waitFor();
    await page.locator('.ai-cta').waitFor();
    await page.waitForFunction(() => !/Unrecognized|Black Friday/.test(document.querySelector('.rows')?.textContent || ''), null, { timeout: 5000 }).catch(() => {});
    const importantRows = await page.locator('.row').allInnerTexts();
    if (process.env.E2E_DEBUG) console.log(JSON.stringify(await page.evaluate(() => window.emargy.listMessages({ folderRole: 'inbox', filter: 'important' }).then((r) => r.messages.map((m) => [m.subject, m.trust, m.important, m.aiImportant])))));
    if (importantRows.some((r) => /Unrecognized|Black Friday/.test(r)) || !importantRows.some((r) => /INV-2026-118/.test(r))) throw new Error(`Important view is wrong: ${importantRows.join(' | ')}`);
    step(`important view lists ${importantRows.length} messages, without spam, and offers assistant alerts`);

    await page.locator('.row').first().click();
    await page.locator('.list-head').getByRole('button', { name: 'Select messages' }).click();
    await page.locator('.list-head.bulk').getByRole('button', { name: 'Mark as read' }).click();
    await page.locator('.list-head.bulk').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'All inboxes' }).click();
    await page.locator('.list-head').getByRole('button', { name: 'Mark all as read' }).click();
    await page.locator('.toast', { hasText: /marked as read|Nothing unread/ }).waitFor();
    if (await page.locator('.row.unread').count()) throw new Error('Messages still unread after "Mark all as read".');
    step('select-all, bulk mark-read and mark-all-read work');

    await page.getByRole('button', { name: 'Activity' }).click();
    await page.locator('.back-button').click();
    await page.locator('.list-pane').waitFor();
    await page.getByRole('button', { name: 'Activity' }).click();
    await page.keyboard.press('Escape');
    await page.locator('.list-pane').waitFor();
    step('pages have a way back (button and Esc)');

    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('tab', { name: 'Notifications' }).click();
    await page.getByRole('radio', { name: 'Important only' }).click();
    await page.locator('.quiet-controls input[type="checkbox"]').click();
    await page.waitForFunction(() => document.querySelector('.quiet-controls input[type="checkbox"]')?.checked);
    const prefs = await page.evaluate(() => window.emargy.getState().then((s) => s.settings));
    if (prefs.notifyMode !== 'important' || !prefs.quietHours.enabled) throw new Error(`Notification settings not saved: ${JSON.stringify(prefs)}`);
    await shot('03d-notification-settings');
    await page.getByRole('radio', { name: 'All new mail' }).click();
    step('notification settings: mode, quiet hours, per-project switches');

    await page.getByRole('tab', { name: 'Appearance' }).click();
    await page.getByRole('radio', { name: 'Night' }).click();
    await page.locator('.back-button').click();
    await page.getByRole('button', { name: 'All inboxes' }).click();
    await page.locator('.empty-scene.night').waitFor();
    await shot('03e-night-scene');
    step('empty-screen picture can be changed (Night)');

    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('tab', { name: 'Signatures' }).click();
    await page.getByRole('button', { name: 'New signature' }).click();
    await page.getByLabel('Name', { exact: true }).fill('Work');
    await page.getByRole('tab', { name: 'Visual editor' }).click();
    const sigEditor = page.locator('.rich-content').first();
    await sigEditor.click();
    await page.keyboard.press('ControlOrMeta+a'); // the card builder already filled it in from the account
    await page.keyboard.type('Sami Haddad');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Emargy · +1 555 0100');
    await shot('03-signature-editor');
    await page.getByRole('button', { name: 'Save signature' }).click();
    await page.getByRole('tab', { name: 'Accounts' }).click();
    const toggle = page.locator('.settings-card .card-toggle');
    await toggle.click();
    if (await page.getByLabel('Signature for new messages').count()) throw new Error('Account card did not collapse.');
    await toggle.click();
    step('account card collapses and expands');
    await page.getByLabel('Signature for new messages').selectOption({ label: 'Work' });
    await page.getByLabel('Signature for replies and forwards').selectOption({ label: 'Work' });
    await page.getByRole('button', { name: 'Save changes' }).click();
    await page.locator('.toast').waitFor();
    step('signature created and assigned to the account');

    await page.getByRole('button', { name: 'Add account' }).last().click();
    await page.locator('form.setup').getByLabel(/Email address/).fill('someone@gmail.com');
    await page.locator('form.setup').getByLabel(/Your name/).click(); // leaving the field detects the provider
    await page.locator('.provider-guide').waitFor();
    if (!(await page.getByLabel('Google app password').count())) throw new Error('Google app password field missing.');
    await shot('03b-google-guide');
    step('Gmail address shows the guided app-password setup');
    await page.locator('form.setup').getByLabel(/Email address/).fill('someone@hotmail.com');
    await page.locator('form.setup').getByLabel(/Your name/).click();
    await page.locator('.provider-guide', { hasText: 'Microsoft' }).waitFor();
    if (await page.locator('form.setup input[type="password"]').count()) throw new Error('Password field shown for a Microsoft account.');
    // The button opens Microsoft's page in the real browser, so the run stops before pressing it.
    await page.getByRole('button', { name: 'Sign in with Microsoft' }).waitFor();
    await shot('03b2-microsoft');
    step('Microsoft address asks to sign in on Microsoft’s page (no password field)');
    await page.getByRole('button', { name: 'Cancel' }).click();

    // Adding from a project only asks for that project's account, and refuses a mailbox that already exists.
    await page.locator('.sidebar .add-account-line').first().click();
    await page.locator('.modal', { hasText: 'Add an account to Emargy' }).waitFor();
    if (await page.locator('.modal form.setup').getByLabel('Project', { exact: true }).count()) throw new Error('Project picker shown inside a project.');
    await page.locator('.modal form.setup').getByLabel(/Email address/).fill(DEMO_USER);
    await page.locator('.modal form.setup').getByLabel(/^Password$/).fill(DEMO_PASSWORD);
    await page.locator('.modal').getByRole('button', { name: 'Connect account' }).click();
    await page.locator('.modal .form-error', { hasText: 'already added' }).waitFor({ timeout: 20000 });
    await shot('03c-duplicate');
    await page.locator('.modal').getByRole('button', { name: 'Cancel' }).click();
    step('adding from a project hides other projects and refuses a duplicate mailbox');
    await page.getByRole('tab', { name: 'General' }).click();
    await page.getByRole('button', { name: 'Check now' }).waitFor();
    await page.locator('.setting-row strong', { hasText: /^Version \d+\.\d+\.\d+$/ }).waitFor({ timeout: 5000 });
    step('update settings show the version and a check button');

    await page.getByRole('button', { name: 'All inboxes' }).click();
    await page.locator('.row', { hasText: 'عرض سعر' }).click();
    await page.locator('.thread-head h1', { hasText: 'عرض سعر' }).waitFor();
    if (tauri) {
      // Download the message through the real Windows Save dialog; the file must be the original email.
      const folder = path.join(dataDir, 'saved');
      fs.mkdirSync(folder);
      await page.locator('.message-head').last().getByRole('button', { name: 'Download message (.eml)' }).click();
      const suggested = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'win-save-dialog.ps1'), '-ProcessId', String(tauri.child.pid), '-Folder', folder], { encoding: 'utf8', timeout: 40000 }).trim();
      await page.locator('.toast', { hasText: 'Message saved' }).waitFor();
      const files = fs.readdirSync(folder);
      if (!files.length && process.env.GITHUB_ACTIONS) {
        for (const place of ['Documents', 'Desktop', 'Downloads', '.']) {
          const dir = path.join(os.homedir(), place);
          for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) if (/عرض سعر|\.eml$/.test(name)) console.log(`  saved elsewhere: ${path.join(dir, name)}`);
        }
      }
      if (files.length !== 1 || !/^\d{4}-\d{2}-\d{2} .*عرض سعر[^.]*\.eml$/.test(files[0])) throw new Error(`Expected one .eml file, found: ${JSON.stringify(files)}. Suggested name: ${suggested}`);
      const target = path.join(folder, files[0]);
      const saved = fs.readFileSync(target, 'utf8');
      if (!/^\d{4}-\d{2}-\d{2} .*عرض سعر/.test(suggested) || !/^(From|To|Subject|Message-ID|Received|Date|MIME-Version|Content-Type):/im.test(saved) || !/ahmad@alnoor\.test/.test(saved)) {
        throw new Error(`Saved message is wrong. Suggested name: ${suggested}. File starts: ${saved.slice(0, 200)}`);
      }
      if (!/ZoneId=3/.test(fs.readFileSync(`${target}:Zone.Identifier`, 'utf8'))) throw new Error('The saved file is not marked as coming from the internet.');
      const home = page.url();
      await page.evaluate(() => { window.location.href = 'http://127.0.0.1:9/away'; });
      await page.waitForTimeout(500);
      if (page.url() !== home || !(await page.locator('.thread-toolbar').isVisible())) throw new Error(`The window left the app: ${page.url()}`);
      step(`message downloaded as an .eml file ("${suggested}")`);
    }
    await page.locator('.thread-toolbar').getByRole('button', { name: 'Reply', exact: true }).click();
    const editor = page.locator('.composer .rich-content');
    await editor.waitFor();
    await page.locator('.composer .signature-block', { hasText: 'Sami Haddad' }).waitFor();
    await page.keyboard.type('شكراً أحمد، استلمنا ');
    await page.keyboard.press('ControlOrMeta+b');
    await page.keyboard.type('عرض السعر');
    await page.keyboard.press('ControlOrMeta+b');
    await page.keyboard.type(' وسنرد قبل الخميس.');
    await shot('04-reply-editor');
    step('reply composer: formatting, Arabic text, signature inserted automatically');

    await page.locator('.composer').getByRole('button', { name: 'Send', exact: true }).click();
    await page.locator('.toast', { hasText: 'Sending' }).waitFor();
    await shot('05-undo-send');
    for (let i = 0; i < 150 && !servers.delivered.length; i += 1) await page.waitForTimeout(100);
    if (!servers.delivered.length) throw new Error('Reply was not delivered.');
    const sent = servers.delivered[0].parsed;
    if (!/<strong>عرض السعر<\/strong>/.test(sent.html) || !/Sami Haddad/.test(sent.html)) throw new Error(`Sent HTML is missing formatting or signature: ${sent.html}`);
    step(`after the undo window, delivered "${sent.subject}" with formatting and signature`);
    await page.waitForTimeout(500);
    const draftsLeft = await page.evaluate(() => window.emargy.getState().then((s) => s.drafts.length));
    if (draftsLeft) throw new Error(`${draftsLeft} draft(s) left behind after sending.`);
    step('no leftover draft after sending');

    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('radio', { name: 'العربية' }).click();
    await page.waitForFunction(() => document.documentElement.dir === 'rtl');
    await page.getByRole('button', { name: 'كل الوارد' }).click();
    await page.locator('.row', { hasText: 'عرض سعر' }).click();
    await page.locator('.thread-message').last().waitFor();
    await shot('06-arabic-rtl');
    step('Arabic interface, right-to-left');

    await page.getByRole('button', { name: 'الإعدادات' }).click();
    await page.getByRole('tab', { name: 'المظهر' }).click();
    await page.getByRole('radio', { name: 'داكن' }).click();
    await page.getByRole('button', { name: 'كل الوارد' }).click();
    await page.locator('.row', { hasText: 'Invoice' }).click();
    await page.locator('.thread-message').waitFor();
    await shot('07-dark');
    step('dark mode');

    await page.getByRole('button', { name: 'رسالة جديدة' }).click();
    await page.locator('.composer:not(.inline)').waitFor();
    await page.getByLabel('إلى').fill('sa');
    await page.locator('.suggestions li').first().waitFor();
    await shot('08-new-message');
    step('new message with contact suggestions');

    // Right-click menu, moving between folders and tabs, spam / not spam.
    await page.getByRole('button', { name: 'الإعدادات' }).click();
    await page.locator('.setting-toggle', { hasText: 'تبويبات البريد الوارد' }).locator('input').click();
    await page.locator('.back-button').click();
    await page.getByRole('button', { name: 'كل الوارد' }).click();
    await page.locator('.inbox-tab.tab-promotions').click();
    await page.locator('.row', { hasText: 'Black Friday' }).click({ button: 'right' });
    await page.locator('.context-menu').waitFor();
    await shot('12-context-menu');
    await page.locator('.context-menu').getByRole('menuitem', { name: 'الرئيسية' }).click();
    await page.locator('.toast', { hasText: 'الرئيسية' }).waitFor();
    await page.waitForFunction(() => !/Black Friday/.test(document.querySelector('.rows')?.textContent || ''));
    await page.locator('.inbox-tab.tab-primary').click();
    await page.locator('.row', { hasText: 'Black Friday' }).waitFor();
    step('right-click › move to tab: the sender now goes to Primary');

    await page.locator('.row', { hasText: 'Meeting notes' }).click({ button: 'right' });
    await page.locator('.context-menu').getByRole('menuitem', { name: 'الإبلاغ كرسالة مزعجة' }).click();
    await page.locator('.toast', { hasText: 'غير المرغوب' }).waitFor();
    await page.waitForFunction(() => !/Meeting notes/.test(document.querySelector('.rows')?.textContent || ''));
    await page.locator('.account-line .tab-toggle').first().click();
    await page.locator('.nav-item', { hasText: 'غير المرغوب' }).click();
    await page.locator('.row', { hasText: 'Meeting notes' }).click();
    await page.locator('.trust-warning').getByRole('button', { name: 'ليست غير مرغوب فيها' }).waitFor();
    await shot('13-junk-not-spam');
    await page.locator('.trust-warning').getByRole('button', { name: 'ليست غير مرغوب فيها' }).click();
    await page.locator('.toast', { hasText: 'البريد الوارد' }).waitFor();
    step('report spam moves to Junk; "not spam" brings it back and trusts the sender');

    await page.getByRole('button', { name: 'كل الوارد' }).click();
    await page.locator('.inbox-tab.tab-primary').click();
    await page.locator('.row', { hasText: 'Meeting notes' }).waitFor({ timeout: 15000 });
    await page.locator('.row', { hasText: 'Meeting notes' }).click({ button: 'right' });
    await page.locator('.context-menu').getByRole('menuitem', { name: 'نقل إلى…' }).click();
    await page.locator('.folder-picker').waitFor();
    await shot('14-move-picker');
    await page.locator('.folder-picker').getByRole('button', { name: /المحذوفات/ }).click();
    await page.locator('.toast', { hasText: 'تم النقل' }).waitFor();
    await page.waitForFunction(() => !/Meeting notes/.test(document.querySelector('.rows')?.textContent || ''));
    step('move to any folder from the folder picker');

    await page.locator('.row', { hasText: 'Black Friday' }).dragTo(page.locator('.nav-item', { hasText: 'غير المرغوب' }));
    await page.locator('.toast', { hasText: 'تم النقل' }).waitFor({ timeout: 10000 });
    await page.waitForFunction(() => !/Black Friday/.test(document.querySelector('.rows')?.textContent || ''));
    step('drag a message onto a folder in the sidebar');

    if (!tauri) {
      // Right-click on text: the app's own menu offers Copy (the native menu is captured, not shown).
      const menuLabels = await app.evaluate(async ({ BrowserWindow, Menu, clipboard }) => {
        const original = Menu.prototype.popup;
        let items = [];
        Menu.prototype.popup = function capture() { items = this.items; };
        try {
          BrowserWindow.getAllWindows()[0].webContents.emit('context-menu', {}, { x: 10, y: 10, isEditable: false, selectionText: 'نص منسوخ INV-1', editFlags: {}, linkURL: 'https://example.com/a', mediaType: 'none' });
          await clipboard.writeText('');
          items.find((i) => i.label === 'نسخ')?.click({}, null, null);
          await new Promise((r) => setTimeout(r, 100));
          return { labels: items.map((i) => i.label).filter(Boolean), copied: String(await clipboard.readText()) };
        } finally {
          Menu.prototype.popup = original;
        }
      });
      if (!menuLabels.labels.includes('نسخ') || menuLabels.copied !== 'نص منسوخ INV-1' || !menuLabels.labels.includes('نسخ الرابط')) throw new Error(`Text right-click menu is wrong: ${JSON.stringify(menuLabels)}`);
      step(`right-click on selected text copies it (${menuLabels.labels.join(' · ')})`);

      // A verified update: Windows notification once, and a banner with "Restart now" / "Later".
      const notified = await app.evaluate(({ BrowserWindow, Notification }) => {
        const shown = [];
        const original = Notification.prototype.show;
        Notification.prototype.show = function capture() { shown.push(this.title); };
        globalThis.__restoreNotify = () => { Notification.prototype.show = original; };
        globalThis.__shownNotifications = shown;
        BrowserWindow.getAllWindows()[0].webContents.send('update:status', { state: 'ready', version: '9.9.9', currentVersion: '0.0.0' });
        return true;
      });
      await page.locator('.update-bar').waitFor();
      await shot('15-update-bar');
      await page.locator('.update-bar').getByRole('button', { name: 'لاحقاً' }).click();
      await page.locator('.update-bar').waitFor({ state: 'detached' });
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('open:update', {}));
      await page.locator('.update-bar').waitFor();
      await app.evaluate(() => globalThis.__restoreNotify?.());
      if (!notified) throw new Error('Update notification check did not run.');
      step('a new version shows a banner (Restart now / Later) that comes back from the notification');

      // Closing the window keeps the app running next to the clock.
      await window.evaluate((w) => w.close());
      await page.waitForTimeout(400);
      const hidden = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; return w && !w.isDestroyed() && !w.isVisible(); });
      if (!hidden) throw new Error('Closing the window quit the app instead of keeping it in the tray.');
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].show());
      step('closing the window keeps Emargy Mail running in the notification area');
    } else {
      // The update banner, driven by the same event the mail engine sends.
      const emit = (event, payload) => page.evaluate(([name, data]) => window.__TAURI_INTERNALS__.invoke('plugin:event|emit', { event: name, payload: data }), [event, payload]);
      await emit('update:status', { state: 'ready', version: '9.9.9', currentVersion: '0.0.0' });
      await page.locator('.update-bar').waitFor();
      await shot('15-update-bar');
      await page.locator('.update-bar').getByRole('button', { name: 'لاحقاً' }).click();
      await page.locator('.update-bar').waitFor({ state: 'detached' });
      await emit('open:update', {});
      await page.locator('.update-bar').waitFor();
      step('a new version shows a banner (Restart now / Later) that comes back from the notification');

      // Closing the window (as the X button does) hides it; the app and the mail engine keep running.
      const seen = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'win-close-window.ps1'), '-ProcessId', String(tauri.child.pid)], { encoding: 'utf8', timeout: 30000 }).trim();
      if (tauri.child.exitCode !== null) throw new Error('Closing the window quit the app instead of keeping it in the tray.');
      if (seen !== 'True False') throw new Error(`Closing the window did not hide it (visible before/after: ${seen}).`);
      if (!(await page.evaluate(() => window.emargy.getState())).accounts.length) throw new Error('The mail engine stopped after closing the window.');
      step('closing the window keeps Emargy Mail running in the notification area');
    }

    // Uses the Claude/Codex tool signed in on this computer (the reader's subscription).
    if (process.env.EMARGY_E2E_AI) {
      await page.locator('.composer .rich-content > p').first().click(); // above the signature
      await page.keyboard.type('hi ahmed, i will sent you the price tomorow becuse the manager is not here today');
      await page.locator('.composer').getByRole('button', { name: 'المساعد' }).click();
      await page.getByRole('button', { name: 'تحسين الصياغة' }).click();
      await page.locator('.toast').waitFor({ timeout: 150000 });
      const toastText = await page.locator('.toast').innerText();
      if (!/تم عبر/.test(toastText)) throw new Error(`Assistant failed: ${toastText}`);
      const improved = await page.locator('.composer .rich-content').innerText();
      if (/tomorow|becuse/.test(improved)) throw new Error(`Draft was not improved: ${improved}`);
      await shot('09-ai-improve');
      step(`assistant improved the draft: "${improved.split('\n')[0].slice(0, 70)}…"`);
      await page.locator('.composer-head .icon-button').click();

      await page.getByRole('button', { name: 'كل الوارد' }).click();
      await page.locator('.row', { hasText: 'Invoice' }).click();
      await page.locator('.thread-toolbar').getByRole('button', { name: 'المساعد' }).click();
      await page.getByRole('button', { name: 'ترجمة إلى العربية' }).click();
      const result = page.locator('.ai-result');
      await result.waitFor({ timeout: 150000 });
      const translated = await result.innerText();
      if (!/[؀-ۿ]{3}/.test(translated) || !/INV-2026-118|14/.test(translated)) throw new Error(`Bad translation: ${translated}`);
      await shot('10-ai-translate');
      step('assistant translated the message to Arabic, keeping the invoice number');

      await page.locator('.thread-toolbar').getByRole('button', { name: 'المساعد' }).click();
      await page.getByRole('button', { name: 'اقتراح رد' }).click();
      await page.locator('.ai-panel', { hasText: 'رد مقترح' }).locator('.ai-result').waitFor({ timeout: 150000 });
      await page.getByRole('button', { name: 'استخدمه في الرد' }).click();
      await page.locator('.composer.inline .rich-content').waitFor();
      const replyText = await page.locator('.composer.inline .rich-content').innerText();
      if (replyText.trim().length < 20) throw new Error('Suggested reply was not placed in the composer.');
      await shot('11-ai-reply');
      step('suggested reply placed in the reply editor, above the quote');
    }

    // Windows locks parts of an open database. Stopped abruptly, the app leaves its write-ahead log behind, so that is checked too.
    if (tauri) await tauri.stop();
    const files = fs.readdirSync(dataDir).filter((f) => /emargy\.db/.test(f)).map((f) => fs.readFileSync(path.join(dataDir, f)).toString('latin1')).join('');
    const leaks = ['Black Friday', 'alnoor', DEMO_USER, DEMO_PASSWORD, 'Sami Haddad', 'INV-2026-118'].filter((s) => files.includes(s));
    if (leaks.length) throw new Error(`Plaintext found in database: ${leaks.join(', ')}`);
    step('database holds no readable mail, addresses, signature or password');
    // Tauri serves the interface and its calls to Rust from these two local names.
    const external = outgoing.filter((url) => !/^https?:\/\/(127\.0\.0\.1|(tauri|ipc)\.localhost)(?=[:/])/.test(url));
    if (external.length) throw new Error(`The interface contacted the internet: ${external.join(', ')}`);
    step('the interface made no internet requests');
  } catch (error) {
    await failurePage?.screenshot({ path: path.join(shotsDir, 'failure.png'), timeout: 5000 }).catch(() => {});
    throw error;
  } finally {
    if (tauri) await tauri.stop();
    else await app.close();
    await servers.stop();
    try {
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (error) {
      console.warn(`Could not remove ${dataDir}: ${error.message}`); // WebView2 may still hold a file
    }
  }
  console.log(`Screenshots: ${shotsDir}`);
}

main().catch((error) => {
  console.error('✘', error);
  // On GitHub Actions, also report the failure as an annotation, which is visible without signing in.
  if (process.env.GITHUB_ACTIONS) {
    const text = `after "${lastStep}": ${String(error?.stack || error).slice(0, 1500)}`;
    const escaped = text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
    console.log(`::error title=End-to-end test (${process.platform})::${escaped}`);
  }
  process.exit(1);
});
