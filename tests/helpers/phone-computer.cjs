/**
 * A real computer side (encrypted database + PhoneLink) with sample data. Used by phones.test.js
 * directly and, as a program, by the phone app's own tests: one JSON command per line on stdin
 * ({ on: 'db' | 'phones', call, args }, { on, set } or { square: true } for the text of the square), one JSON answer per line on stdout.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Vault } = require('../../electron/vault.cjs');
const { Database } = require('../../electron/db.cjs');
const { PhoneLink } = require('../../electron/phones.cjs');

function createComputer(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emargy-phones-'));
  const file = path.join(dir, 'emargy.db');
  const db = new Database({ file, vault: new Vault({ keyFile: path.join(dir, 'vault.key'), protect: (b) => b, unprotect: (b) => b }) });
  const work = db.createProject({ name: 'النور', color: '#0a7a62' });
  const home = db.createProject({ name: 'Home', color: '#b8432f' });
  const server = { username: 'sami', imapHost: 'imap.example.com', imapPort: 993, imapSecure: true, smtpHost: 'smtp.example.com', smtpPort: 465, smtpSecure: true };
  const office = db.createAccount({ projectId: work, email: 'office@example.com', displayName: 'سامي', provider: 'custom', password: 'pa$$ وورد', ...server });
  const ms = db.createAccount({ projectId: home, email: 'sami@outlook.example', displayName: 'Sami', provider: 'outlook', authType: 'microsoft', oauth: { refreshToken: 'REFRESH-TOKEN', accessToken: 'ACCESS-TOKEN' }, ...server });
  const hidden = db.createAccount({ projectId: home, email: 'private@example.com', displayName: '', provider: 'custom', password: 'not-for-the-phone', ...server });
  const signature = db.saveSignature({ name: 'رسمي', html: '<p>مع التحية<br>سامي</p>' });
  const signatureId = signature?.id || db.listSignatures()[0].id;
  db.updateAccount(office, { signatureNew: signatureId });
  db.setSecret('templates', [{ id: 'template-1', name: 'شكراً', subject: 'شكراً لك', html: '<p>وصلت رسالتك.</p>' }]);
  db.setSecret('rules', [{ id: 'rule-1', name: 'فواتير', enabled: true, projectId: 'all', match: 'all', conditions: [{ field: 'subject', op: 'contains', value: 'فاتورة' }], actions: { markRead: true } }]);
  db.saveContact({ projectId: work, name: 'ليلى', email: 'laila@example.com', phone: '+1 555 0100', company: 'النور', notes: 'VIP' });
  const inbox = db.upsertFolder(office, 'INBOX', 'inbox', 'INBOX');
  db.insertMessages(inbox, [{
    uid: 1, projectId: work, subject: 'عرض السعر', from: 'Laila <laila@example.com>', fromAddress: 'laila@example.com', to: 'office@example.com', cc: '',
    messageId: '<root@example.com>', dateValue: Date.now() - 86_400_000, read: true, flagged: false, important: false, hasAttachments: false, size: 100, preview: '',
  }]);
  db.addReminder({ kind: 'followup', accountId: office, threadKey: db.sorted[0].threadKey, dueAt: Date.now() + 86_400_000, data: { subject: 'عرض السعر', from: 'office@example.com', to: 'laila@example.com', sentAt: 1000, days: 3 } });
  const events = [];
  const phones = new PhoneLink({ db, port: 0, name: 'مكتب سامي', addresses: () => ['127.0.0.1'], emit: (channel, payload) => events.push([channel, payload]), ...options });
  return {
    dir, file, db, phones, events, ids: { work, home, office, ms, hidden, signature: signatureId },
    async close() { await phones.stop(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

module.exports = { createComputer };

if (require.main === module) {
  const computer = createComputer();
  const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const rl = require('node:readline').createInterface({ input: process.stdin });
  let last = Promise.resolve();
  rl.on('line', (line) => {
    last = last.then(async () => {
      const { on, call, args = [], set, square } = JSON.parse(line);
      try {
        if (square) say({ ok: computer.phones.pairing.qr });
        else if (set) { Object.assign(computer[on], set); say({ ok: null }); } else say({ ok: (await computer[on][call](...args)) ?? null });
      } catch (error) { say({ error: error.message }); }
    });
  });
  rl.on('close', () => last.then(() => computer.close()).then(() => process.exit(0)));
  say({ ok: computer.ids });
}
