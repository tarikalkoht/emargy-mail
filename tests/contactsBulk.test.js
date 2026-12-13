import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  parseCsvContacts,
  parseVcardContacts,
  exportCsvContacts,
  exportVcardContacts,
  renderMergeTemplate,
} = require('../electron/contactsTransfer.cjs');
const { Vault } = require('../electron/vault.cjs');
const { Database } = require('../electron/db.cjs');
const { createApi } = require('../electron/api.cjs');

describe('Contacts CSV/vCard import-export & Bulk Mail Merge', () => {
  it('parses and exports CSV with Arabic UTF-8 BOM and formula safety', () => {
    const csv = '\uFEFFName,Email,Company,Phone,Notes\r\n"طارق القحت",tarek@emargy.com,"Emargy, LLC",+971562065970,"VIP client"\r\nSara,sara@example.com,Acme,,=cmd\r\n';
    const parsed = parseCsvContacts(csv);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({
      name: 'طارق القحت',
      email: 'tarek@emargy.com',
      company: 'Emargy, LLC',
      phone: '+971562065970',
      notes: 'VIP client',
    });

    const exported = exportCsvContacts(parsed);
    expect(exported.startsWith('\uFEFF')).toBe(true);
    expect(exported).toContain("'=cmd"); // formula injection neutralized
    expect(exported).toContain('+971562065970');
    const roundtrip = parseCsvContacts(exported);
    expect(roundtrip).toHaveLength(2);
    expect(roundtrip[0].name).toBe('طارق القحت');
    expect(roundtrip[0].company).toBe('Emargy, LLC');
  });

  it('parses and exports vCard (.vcf) including folded lines and UTF-8', () => {
    const vcf = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      'FN:Ahmed Ali',
      'EMAIL;TYPE=INTERNET:AHMED@EXAMPLE.COM',
      'ORG:Emargy LLC',
      'TEL;TYPE=CELL:+971501112233',
      'NOTE:Partner\\, Dubai',
      'END:VCARD',
    ].join('\r\n');
    const parsed = parseVcardContacts(vcf);
    expect(parsed).toEqual([{
      name: 'Ahmed Ali',
      email: 'ahmed@example.com',
      company: 'Emargy LLC',
      phone: '+971501112233',
      notes: 'Partner, Dubai',
    }]);
    const out = exportVcardContacts(parsed);
    expect(out).toContain('BEGIN:VCARD');
    expect(out).toContain('FN:Ahmed Ali');
    expect(parseVcardContacts(out)).toEqual(parsed);
  });

  it('renders Mail Merge placeholders safely for HTML and plain text', () => {
    const r = { name: 'Sara <Admin> Al-Mansoor', company: 'Emargy & Co', email: 'sara@emargy.com' };
    expect(renderMergeTemplate('Hi {{firstName}} at {{company}}', r)).toBe('Hi Sara at Emargy & Co');
    expect(renderMergeTemplate('<p>Hello {{name}}</p>', r, { html: true })).toBe('<p>Hello Sara &lt;Admin&gt; Al-Mansoor</p>');
  });

  it('imports deduplicated contacts per project and queues staggered personalized bulk emails', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emargy-bulk-'));
    try {
      const vault = new Vault({ rawKey: Buffer.alloc(32, 11) });
      const db = new Database({ file: path.join(dir, 'emargy.db'), vault });
      let scheduledCalls = 0;
      const api = createApi({
        db,
        sync: { statuses: () => ({}), worker: () => ({}) },
        outbox: { schedule: () => { scheduledCalls += 1; }, retry: () => {} },
        emit: () => {},
      });
      const pId = db.createProject({ name: 'Emargy', color: '#017B66' });
      const aId = db.createAccount({ projectId: pId, email: 'news@emargy.com', displayName: 'Emargy', provider: 'custom' });

      const csv = 'Name,Email,Company\nAlice Smith,alice@test.com,Alpha\nBob Jones,bob@test.com,Beta\nAlice Dup,ALICE@TEST.COM,Alpha\n';
      const imp = api.importContactsText({ content: csv, filename: 'list.csv', projectId: pId });
      expect(imp).toEqual({ imported: 2, skipped: 0, total: 2 });

      // Importing again skips duplicates
      const imp2 = api.importContactsText({ content: csv, filename: 'list.csv', projectId: pId });
      expect(imp2).toEqual({ imported: 0, skipped: 2, total: 2 });

      const exp = api.exportContactsText({ projectId: pId, format: 'csv' });
      expect(exp.count).toBe(2);
      expect(exp.content).toContain('alice@test.com');

      const bulk = await api.sendBulk({
        accountId: aId,
        recipients: [
          { name: 'Alice Smith', email: 'alice@test.com', company: 'Alpha' },
          { name: 'Bob Jones', email: 'bob@test.com', company: 'Beta' },
          { name: 'Duplicate', email: 'ALICE@test.com', company: 'Alpha' },
        ],
        subject: 'Hello {{firstName}} from Emargy',
        html: '<p>Hi {{name}} at {{company}}</p>',
        body: 'Hi {{name}} at {{company}}',
        delaySeconds: 4,
        includeUnsubscribe: true,
      });
      expect(bulk.queued).toBe(2);
      expect(scheduledCalls).toBe(1);
      const outbox = db.listOutbox().sort((a, b) => a.nextAttemptAt - b.nextAttemptAt);
      expect(outbox).toHaveLength(2);
      expect(outbox[0].subject).toBe('Hello Alice from Emargy');
      expect(outbox[1].subject).toBe('Hello Bob from Emargy');
      expect(outbox[1].nextAttemptAt - outbox[0].nextAttemptAt).toBe(4000);
      const raw0 = Buffer.from(outbox[0].raw, 'base64').toString('utf8');
      expect(raw0).toContain('List-Unsubscribe: <mailto:news@emargy.com?subject=Unsubscribe>');
      db.close();
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* ignore */ }
    }
  });
});
