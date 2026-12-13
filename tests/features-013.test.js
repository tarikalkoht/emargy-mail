import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { Vault } = require('../electron/vault.cjs');
const { Database } = require('../electron/db.cjs');
const { createApi } = require('../electron/api.cjs');
const { parseInvite, buildInviteReply } = require('../electron/calendar.cjs');
const { sanitizeRule, matchRule } = require('../electron/rules.cjs');
const { encryptBackup, decryptBackup, buildBackupPayload, restoreBackupPayload } = require('../electron/backup.cjs');
const { LocalMcpServer } = require('../electron/mcp.cjs');

function tempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emargy-013-'));
  const vault = new Vault({ keyFile: path.join(dir, 'vault.key'), protect: (b) => b, unprotect: (b) => b });
  const db = new Database({ file: path.join(dir, 'mail.db'), vault });
  const stubSync = { statuses: () => ({}), worker: () => ({ setSeenMany: async () => {}, setFlagged: async () => {}, archive: async () => {}, moveToTrash: async () => {}, moveTo: async () => {} }) };
  const stubOutbox = { process: async () => {}, schedule: () => {}, retry: () => {} };
  const api = createApi({ db, sync: stubSync, outbox: stubOutbox });
  return { dir, db, api, cleanup: () => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

describe('0.13 features: project edit, calendar, rules, backup, and local MCP', () => {
  it('renames and recolors a project without touching its accounts', () => {
    const ctx = tempDb();
    try {
      const s1 = ctx.api.createProject({ name: 'Old Name', color: '#2d8cff' });
      const id = s1.projects[0].id;
      const s2 = ctx.api.updateProject(id, { name: 'Emargy HQ', color: '#15b886' });
      expect(s2.projects[0].name).toBe('Emargy HQ');
      expect(s2.projects[0].color).toBe('#15b886');
    } finally {
      ctx.cleanup();
    }
  });

  it('parses .ics invitations, extracts meeting links, and builds METHOD:REPLY', () => {
    const raw = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'METHOD:REQUEST',
      'BEGIN:VEVENT',
      'UID:meeting-42@emargy.com',
      'DTSTART:20261215T090000Z',
      'DTEND:20261215T100000Z',
      'SUMMARY:Product Review\\, Q4',
      'LOCATION:https://meet.google.com/abc-defg-hij',
      'ORGANIZER;CN="Tarik":mailto:tarik@emargy.com',
      'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:team@emargy.com',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');
    const invite = parseInvite(raw);
    expect(invite.uid).toBe('meeting-42@emargy.com');
    expect(invite.summary).toBe('Product Review, Q4');
    expect(invite.organizer).toEqual({ name: 'Tarik', email: 'tarik@emargy.com' });
    expect(invite.joinUrl).toBe('https://meet.google.com/abc-defg-hij');

    const reply = buildInviteReply({ invite, attendeeEmail: 'team@emargy.com', attendeeName: 'Team', status: 'ACCEPTED' });
    expect(reply).toContain('METHOD:REPLY');
    expect(reply).toContain('UID:meeting-42@emargy.com');
    expect(reply).toContain('PARTSTAT=ACCEPTED');
  });

  it('validates and evaluates conditional mail rules', () => {
    const rule = sanitizeRule({
      name: 'Invoices',
      match: 'all',
      conditions: [
        { field: 'from', op: 'endsWith', value: '@stripe.com' },
        { field: 'subject', op: 'contains', value: 'invoice' },
      ],
      actions: { category: 'updates', flag: true },
    }, 'r1');
    expect(matchRule(rule, { projectId: 'p1', fromAddress: 'billing@stripe.com', subject: 'Your monthly invoice' })).toBe(true);
    expect(matchRule(rule, { projectId: 'p1', fromAddress: 'billing@other.com', subject: 'Your monthly invoice' })).toBe(false);
  });

  it('exports and restores passphrase-encrypted backups across fresh databases', () => {
    const src = tempDb();
    const dst = tempDb();
    try {
      src.api.createProject({ name: 'Emargy', color: '#0f766e' });
      src.api.saveTemplate({ name: 'Thanks', subject: 'Thank you', html: '<p>Thanks!</p>' });
      src.api.saveRule({
        name: 'Auto-read alerts',
        conditions: [{ field: 'subject', op: 'contains', value: 'alert' }],
        actions: { markRead: true },
      });
      const payload = buildBackupPayload(src.db, { includeSecrets: false });
      const encrypted = encryptBackup(payload, 'correct-horse-battery');
      expect(() => decryptBackup(encrypted, 'wrong-passphrase')).toThrow();
      const restored = decryptBackup(encrypted, 'correct-horse-battery');
      const summary = restoreBackupPayload(dst.db, restored);
      expect(summary.projects).toBe(1);
      expect(summary.templates).toBe(1);
      expect(summary.rules).toBe(1);
      expect(dst.api.state().projects[0].name).toBe('Emargy');
      expect(dst.api.state().templates[0].name).toBe('Thanks');
      expect(dst.api.state().rules[0].name).toBe('Auto-read alerts');
    } finally {
      src.cleanup();
      dst.cleanup();
    }
  });

  it('serves permissioned local MCP over loopback with Bearer auth and never exposes send', async () => {
    const ctx = tempDb();
    const mcp = new LocalMcpServer({ db: ctx.db, api: ctx.api, port: 0 });
    try {
      ctx.api.createProject({ name: 'Emargy', color: '#0f766e' });
      const status = await mcp.start();
      expect(status.running).toBe(true);
      expect(status.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);

      const unauth = await fetch(status.url, { method: 'POST', body: '{}' });
      expect(unauth.status).toBe(401);

      const rpc = async (method, params = {}) => {
        const res = await fetch(status.url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${status.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        });
        return res.json();
      };

      const toolsRes = await rpc('tools/list');
      const names = toolsRes.result.tools.map((t) => t.name);
      expect(names).toContain('list_projects');
      expect(names).toContain('search_mail');
      expect(names).toContain('read_thread');
      expect(names).toContain('create_draft');
      expect(names.some((n) => /send/i.test(n))).toBe(false);

      const projectsRes = await rpc('tools/call', { name: 'list_projects', arguments: {} });
      const parsed = JSON.parse(projectsRes.result.content[0].text);
      expect(parsed.projects[0].name).toBe('Emargy');
    } finally {
      await mcp.stop();
      ctx.cleanup();
    }
  });
});
