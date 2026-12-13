import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Vault } = require('../electron/vault.cjs');
const { Database } = require('../electron/db.cjs');
const { createApi } = require('../electron/api.cjs');
const ai = require('../electron/ai.cjs');

function tempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emargy-014-'));
  const vault = new Vault({ keyFile: path.join(dir, 'vault.key'), protect: (b) => b, unprotect: (b) => b });
  const dbFile = path.join(dir, 'emargy.db');
  const db = new Database({ file: dbFile, vault });
  const stubSync = { statuses: () => ({}), worker: () => ({ fetchRaw: async () => Buffer.from('') }) };
  const stubOutbox = { process: async () => {}, schedule: () => {}, retry: () => {} };
  const api = createApi({ db, sync: stubSync, outbox: stubOutbox });
  return { dir, dbFile, db, api, cleanup: () => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

describe('0.14 features: encrypted FTS5 search, contacts, inline preview, and Gemini/OpenAI/Ollama AI', () => {
  it('indexes messages in SQLite FTS5 with Arabic normalization and zero plaintext on disk', () => {
    const ctx = tempEnv();
    try {
      const pId = ctx.db.createProject({ name: 'Emargy', color: '#0f766e' });
      const aId = ctx.db.createAccount({ projectId: pId, email: 'team@emargy.com', provider: 'custom' });
      const inbox = ctx.db.upsertFolder(aId, 'INBOX', 'inbox', 'INBOX');
      ctx.db.insertMessages(inbox, [
        {
          uid: 1, projectId: pId, subject: 'فاتورة إستضافة السيرفر ٢٠٢٦', from: 'أحمد <ahmad@example.com>',
          fromAddress: 'ahmad@example.com', to: 'team@emargy.com', cc: '', messageId: '<1@ex>',
          dateValue: Date.now(), read: false, flagged: false, important: false, hasAttachments: false, size: 100, preview: 'SecretTokenXYZ',
        },
        {
          uid: 2, projectId: pId, subject: 'Quarterly Launch Plan', from: 'Sara <sara@example.com>',
          fromAddress: 'sara@example.com', to: 'team@emargy.com', cc: '', messageId: '<2@ex>',
          dateValue: Date.now() - 1000, read: false, flagged: false, important: false, hasAttachments: false, size: 100, preview: 'roadmap milestones',
        },
      ]);

      // Arabic hamza/taa marbuta/digit normalized FTS5 search + prefix search
      const arHits = ctx.db.listMessages({ query: 'فاتوره استضافه 2026' });
      expect(arHits.messages).toHaveLength(1);
      expect(arHits.messages[0].uid).toBe(1);

      const prefixHits = ctx.db.listMessages({ query: 'laun mile' });
      expect(prefixHits.messages).toHaveLength(1);
      expect(prefixHits.messages[0].uid).toBe(2);

      // Verify zero plaintext leaks into SQLite file on disk (even inside messages_fts!)
      ctx.db.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      const rawDisk = fs.readFileSync(ctx.dbFile).toString('utf8');
      expect(rawDisk).not.toContain('SecretTokenXYZ');
      expect(rawDisk).not.toContain('Quarterly');
      expect(rawDisk).not.toContain('فاتورة');
    } finally {
      ctx.cleanup();
    }
  });

  it('manages per-project contacts and prioritizes saved contacts in search autocomplete', () => {
    const ctx = tempEnv();
    try {
      const s = ctx.api.createProject({ name: 'Emargy', color: '#0f766e' });
      const pId = s.projects[0].id;
      const saved = ctx.api.saveContact({
        projectId: pId, name: 'طارق القحط', email: 'tarik@emargy.com', company: 'Emargy LLC', phone: '+971500000000', notes: 'Founder',
      });
      const listed = ctx.api.listContacts({ projectId: pId, query: 'طارق' });
      expect(listed.saved).toHaveLength(1);
      expect(listed.saved[0].company).toBe('Emargy LLC');

      const auto = ctx.api.contacts('tarik');
      expect(auto[0]).toEqual({ address: 'tarik@emargy.com', name: 'طارق القحط' });

      ctx.api.deleteContact(saved.id);
      expect(ctx.api.listContacts({ projectId: pId }).saved).toHaveLength(0);
    } finally {
      ctx.cleanup();
    }
  });

  it('previews safe PNG/PDF attachments inline and blocks unsafe HTML/SVG', async () => {
    const ctx = tempEnv();
    try {
      const pId = ctx.db.createProject({ name: 'Emargy', color: '#0f766e' });
      const aId = ctx.db.createAccount({ projectId: pId, email: 'team@emargy.com', provider: 'custom' });
      const inbox = ctx.db.upsertFolder(aId, 'INBOX', 'inbox', 'INBOX');
      const boundary = 'b12345';
      const rawMime = [
        'From: sender@example.com',
        'To: team@emargy.com',
        'Subject: Files',
        `Content-Type: multipart/mixed; boundary="${boundary}"`,
        '',
        `--${boundary}`,
        'Content-Type: text/plain',
        '',
        'See attached.',
        `--${boundary}`,
        'Content-Type: application/pdf; name="invoice.pdf"',
        'Content-Disposition: attachment; filename="invoice.pdf"',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from('%PDF-1.4 test').toString('base64'),
        `--${boundary}`,
        'Content-Type: image/svg+xml; name="evil.svg"',
        'Content-Disposition: attachment; filename="evil.svg"',
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from('<svg><script>alert(1)</script></svg>').toString('base64'),
        `--${boundary}--`,
      ].join('\r\n');
      const added = ctx.db.insertMessages(inbox, [{
        uid: 10, projectId: pId, subject: 'Files', from: 'sender@example.com', fromAddress: 'sender@example.com',
        to: 'team@emargy.com', cc: '', messageId: '<10@ex>', dateValue: Date.now(), read: false, flagged: false,
        important: false, hasAttachments: true, size: rawMime.length, raw: Buffer.from(rawMime),
      }]);
      const ok = await ctx.api.previewAttachment(added[0].id, 0);
      expect(ok.contentType).toBe('application/pdf');
      expect(Buffer.from(ok.dataBase64, 'base64').toString('utf8')).toBe('%PDF-1.4 test');
      await expect(ctx.api.previewAttachment(added[0].id, 1)).rejects.toThrow(/cannot be previewed/i);
    } finally {
      ctx.cleanup();
    }
  });

  it('runs Gemini, OpenAI, and local Ollama providers safely and stores keys encrypted', async () => {
    const ctx = tempEnv();
    try {
      const pub = ctx.api.saveAiConfig({
        geminiApiKey: 'AIza-secret-test',
        geminiModel: 'gemini-2.5-flash',
        openaiApiKey: 'sk-secret-test',
        openaiModel: 'gpt-4o-mini',
        ollamaUrl: 'http://127.0.0.1:11434',
        ollamaModel: 'llama3.2',
      });
      expect(pub.hasGeminiKey).toBe(true);
      expect(pub.hasOpenaiKey).toBe(true);
      expect(JSON.stringify(pub)).not.toContain('AIza-secret-test');
      expect(JSON.stringify(pub)).not.toContain('sk-secret-test');

      const seen = [];
      const mockFetch = async (url, init) => {
        seen.push({ url, headers: init.headers });
        if (url.includes('generativelanguage')) {
          return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: 'Gemini answer' }] } }] }) };
        }
        if (url.includes('openai.com')) {
          return { ok: true, json: async () => ({ choices: [{ message: { content: 'OpenAI answer' } }] }) };
        }
        return { ok: true, json: async () => ({ message: { content: 'Ollama answer' } }) };
      };

      const secret = ctx.api.aiConfigSecret();
      const g = await ai.run({ task: 'summarize', text: 'Hello world', preference: 'gemini', config: secret, fetchImpl: mockFetch });
      expect(g.text).toBe('Gemini answer');
      expect(seen[0].url).not.toContain('AIza-secret-test');
      expect(seen[0].headers['x-goog-api-key']).toBe('AIza-secret-test');

      const o = await ai.run({ task: 'summarize', text: 'Hello world', preference: 'openai', config: secret, fetchImpl: mockFetch });
      expect(o.text).toBe('OpenAI answer');

      const l = await ai.run({ task: 'summarize', text: 'Hello world', preference: 'ollama', config: secret, fetchImpl: mockFetch });
      expect(l.text).toBe('Ollama answer');

      await expect(ai.run({
        task: 'summarize', text: 'Hello', preference: 'ollama',
        config: { ollamaUrl: 'https://evil.example.com', ollamaModel: 'llama3.2' }, fetchImpl: mockFetch,
      })).rejects.toThrow(/localhost/i);
    } finally {
      ctx.cleanup();
    }
  });

  it('loads newest 500 headers synchronously on boot and hydrates older history in background', async () => {
    const ctx = tempEnv();
    try {
      const pId = ctx.db.createProject({ name: 'FastBoot', color: '#0f766e' });
      const aId = ctx.db.createAccount({ projectId: pId, email: 'fast@emargy.com', provider: 'custom' });
      const inbox = ctx.db.upsertFolder(aId, 'INBOX', 'inbox', 'INBOX');
      const now = Date.now();
      const batch = [];
      for (let i = 1; i <= 620; i += 1) {
        batch.push({
          uid: i,
          projectId: pId,
          subject: `Message ${i}`,
          from: 'sender@example.com',
          fromAddress: 'sender@example.com',
          to: 'fast@emargy.com',
          dateValue: now - (621 - i) * 1000,
          read: false,
          flagged: false,
          size: 512,
        });
      }
      ctx.db.insertMessages(inbox, batch);
      const oldestId = `${aId}:${inbox.id}:${1}`;
      ctx.db.close();

      // Reopen fresh Database to verify fast initial window + on-demand lookup + background hydration.
      const vault = new Vault({ keyFile: path.join(ctx.dir, 'vault.key'), protect: (b) => b, unprotect: (b) => b });
      const db2 = new Database({ file: ctx.dbFile, vault });
      try {
        expect(db2.headers.size).toBe(500);
        expect(db2.needsHydration).toBe(true);
        // On-demand getMessage works even before background hydration finishes.
        expect(db2.getMessage(oldestId).subject).toBe('Message 1');
        const added = await new Promise((resolve) => {
          db2.hydrateOlderHeaders({ chunkSize: 100, onDone: resolve });
        });
        expect(added).toBe(119);
        expect(db2.needsHydration).toBe(false);
        expect(db2.headers.size).toBe(620);
        expect(db2.sorted[0].subject).toBe('Message 620');
      } finally {
        db2.close();
      }
    } finally {
      try { fs.rmSync(ctx.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* windows WAL handle */ }
    }
  });
});
