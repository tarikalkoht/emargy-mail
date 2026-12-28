import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Vault } = require('../electron/vault.cjs');
const { Database } = require('../electron/db.cjs');
const { createApi } = require('../electron/api.cjs');

const RAW = Buffer.from([
  'From: Ahmad <ahmad@example.com>', 'To: team@emargy.com', 'Subject: Offer', 'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary=b', '', '--b', 'Content-Type: text/plain; charset=utf-8', '', 'مرحبا', '--b',
  'Content-Type: application/pdf; name=offer.pdf', 'Content-Disposition: attachment; filename=offer.pdf',
  'Content-Transfer-Encoding: base64', '', 'JVBERi0xLjQ=', '--b--', '',
].join('\r\n'));

describe('downloading a message as .eml', () => {
  let dir; let db; let api; let inbox; let fetches; let uid;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emargy-eml-'));
    const vault = new Vault({ keyFile: path.join(dir, 'vault.key'), protect: (b) => b, unprotect: (b) => b });
    db = new Database({ file: path.join(dir, 'emargy.db'), vault });
    fetches = 0;
    uid = 0;
    const sync = { statuses: () => ({}), worker: () => ({ fetchRaw: async () => { fetches += 1; return RAW; } }) };
    api = createApi({ db, sync, outbox: { process: async () => {}, schedule: () => {}, retry: () => {} } });
    const projectId = db.createProject({ name: 'Emargy', color: '#0f766e' });
    const accountId = db.createAccount({ projectId, email: 'team@emargy.com', provider: 'custom' });
    inbox = { id: db.upsertFolder(accountId, 'INBOX', 'inbox', 'INBOX'), projectId };
  });
  afterEach(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  const add = (subject, dateValue = new Date(2026, 11, 18, 9).getTime()) => {
    uid += 1;
    db.insertMessages(inbox.id, [{
      uid, projectId: inbox.projectId, subject, from: 'Ahmad <ahmad@example.com>', fromAddress: 'ahmad@example.com', to: 'team@emargy.com', cc: '',
      messageId: `<${uid}@ex>`, dateValue, read: true, flagged: false, important: false, hasAttachments: true, size: RAW.length, preview: '',
    }]);
    return db.listMessages({ folderRole: 'any', threaded: false }).messages.find((m) => m.uid === uid).id;
  };

  it('returns the original bytes, from the server first and from the encrypted copy afterwards', async () => {
    const id = add('Offer');
    const first = await api.messageFile(id);
    expect(first.content.equals(RAW)).toBe(true);
    expect(fetches).toBe(1);

    db.setRaw(id, RAW, '');
    const second = await api.messageFile(id);
    expect(second.content.equals(RAW)).toBe(true);
    expect(fetches).toBe(1);
  });

  it('builds a readable file name and keeps Arabic', async () => {
    expect((await api.messageFile(add('عرض سعر الموقع'))).filename).toBe('2026-12-18 عرض سعر الموقع.eml');
    expect((await api.messageFile(add(''))).filename).toBe('2026-12-18 message.eml');
  });

  it('never lets the sender choose a path, a disguised extension or a reserved name', async () => {
    expect((await api.messageFile(add('..\\..\\Startup/run:me?.exe'))).filename).toBe('2026-12-18 Startup run me .exe.eml');
    expect((await api.messageFile(add('invoice\u202Efdp.exe'))).filename).not.toMatch(/\u202E/);
    expect((await api.messageFile(add('CON', 0))).filename).toBe('_CON.eml');
    const long = (await api.messageFile(add('😀'.repeat(400)))).filename;
    expect(long.length).toBeLessThan(240);
    expect(long.isWellFormed()).toBe(true);
  });
});
