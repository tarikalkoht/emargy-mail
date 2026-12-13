// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { buildSignatureHtml, isRichLayoutSignature, SIGNATURE_LAYOUTS } from '../src/signatureBuilder';
import { sanitizeSignatureHtml } from '../src/emailHtml';

const require = createRequire(import.meta.url);
const { Database } = require('../electron/db.cjs');
const { Vault } = require('../electron/vault.cjs');
const { createApi } = require('../electron/api.cjs');
const { buildBackupPayload, restoreBackupPayload } = require('../electron/backup.cjs');

describe('Signature Studio builder & sanitizer', () => {
  const sampleLogo = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

  it('generates clean email-safe HTML for every layout and supports RTL + WhatsApp + tel links', () => {
    for (const { id } of SIGNATURE_LAYOUTS) {
      const html = buildSignatureHtml({
        layout: id,
        direction: 'rtl',
        accentColor: '#017B66',
        fullName: 'طارق القحت',
        jobTitle: 'المدير التنفيذي',
        company: 'Emargy LLC',
        tagline: 'Websites · E-commerce',
        email: 'info@emargy.com',
        phone: '+971 56 206 5970',
        whatsapp: '+44 7411 553223',
        website: 'emargy.com',
        linkedin: 'linkedin.com/company/emargy',
        disclaimer: 'Confidential notice.',
        logo: sampleLogo,
        logoSize: 72,
        logoShape: 'circle',
      });
      expect(html).toContain('<table');
      expect(html).toContain('dir="rtl"');
      expect(html).toContain('mailto:info@emargy.com');
      expect(html).toContain('tel:+971562065970');
      expect(html).toContain('https://wa.me/447411553223');
      expect(html).toContain('https://emargy.com');
      expect(html).toContain('https://linkedin.com/company/emargy');
      expect(html).toContain('Confidential notice.');
      expect(html).toContain('data:image/png;base64,');
      expect(isRichLayoutSignature(html)).toBe(true);
    }
  });

  it('returns empty string when no fields are filled and escapes HTML injection', () => {
    expect(buildSignatureHtml({})).toBe('');
    const html = buildSignatureHtml({
      fullName: '<script>alert(1)</script>Alice',
      website: 'javascript:alert(1)',
      logo: 'javascript:alert(1)',
    });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;Alice');
  });

  it('sanitizeSignatureHtml keeps tables, inline styles, data/https images, and blocks scripts/trackers', () => {
    const raw = `
      <table cellpadding="0" cellspacing="0"><tr>
        <td><img src="${sampleLogo}" width="64" onerror="alert(1)" /></td>
        <td style="border-left:3px solid #017B66;background-image:url(https://tracker.evil/px.gif)">
          <a href="tel:+971560000000">Call</a>
          <a href="javascript:alert(2)">Bad</a>
          <script>evil()</script>
        </td>
      </tr></table>
    `;
    const clean = sanitizeSignatureHtml(raw);
    expect(clean).toContain('<table');
    expect(clean).toContain('data:image/png;base64,');
    expect(clean).toContain('href="tel:+971560000000"');
    expect(clean).not.toContain('onerror');
    expect(clean).not.toContain('<script');
    expect(clean).not.toContain('javascript:');
    expect(clean).not.toContain('tracker.evil');
  });

  it('distinguishes plain paragraph signatures from rich HTML card signatures', () => {
    expect(isRichLayoutSignature('<p>Best regards,<br>Alice</p>')).toBe(false);
    expect(isRichLayoutSignature('<table><tr><td>Card</td></tr></table>')).toBe(true);
    expect(isRichLayoutSignature('<p>Hi</p><hr><p>Team</p>')).toBe(true);
  });

  it('persists builder metadata encrypted in DB and preserves it across backup/restore', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emargy-sig-'));
    const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'emargy-sig-restore-'));
    try {
      const vault = new Vault({ rawKey: Buffer.alloc(32, 7) });
      const db = new Database({ file: path.join(dir, 'emargy.db'), vault });
      const api = createApi({ db, sync: { statuses: () => ({}), worker: () => ({}), removeAccount: async () => {} }, outbox: { retry: () => {} }, emit: () => {} });
      const builder = { layout: 'modern', direction: 'rtl', accentColor: '#017B66', fullName: 'Tarek', company: 'Emargy', email: 'info@emargy.com', logoSize: 80, logoShape: 'rounded' };
      const html = buildSignatureHtml(builder);
      const state = api.saveSignature({ name: 'Emargy Pro', html, builder });
      expect(state.signatures).toHaveLength(1);
      expect(state.signatures[0].builder.layout).toBe('modern');
      expect(state.signatures[0].builder.fullName).toBe('Tarek');

      const backup = buildBackupPayload(db);
      const db2 = new Database({ file: path.join(dir2, 'emargy.db'), vault });
      restoreBackupPayload(db2, backup);
      const restored = db2.listSignatures();
      expect(restored).toHaveLength(1);
      expect(restored[0].builder.layout).toBe('modern');
      expect(restored[0].html).toBe(html);
      db.close();
      db2.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(dir2, { recursive: true, force: true });
    }
  });
});
