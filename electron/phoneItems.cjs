/**
 * What this computer shares with a paired phone, and when each thing last changed.
 *
 * The database does not record change times for these items, so a journal keeps a keyed
 * fingerprint of every item next to the time a difference was first seen (checked every minute
 * while a phone is linked, and before every exchange). Removed items stay in the journal as
 * "deleted", so a phone that was away learns about it.
 *
 * Shapes on the wire (the phone's side is Pairing.kt):
 *   project   { name, color }
 *   signature { name, html, builder, accountIds }
 *   template  { name, subject, html }
 *   rule      { name, enabled, projectId, match, conditions, actions }
 *   reminder  { kind, accountId, root, subject, from, to, sentAt, days, dueAt, status }
 *   contact   { projectId, name, email, phone, company, title, note }
 */
const crypto = require('node:crypto');
const { sanitizeRule } = require('./rules.cjs');
const { threadRoot } = require('./db.cjs');

const KINDS = ['project', 'signature', 'template', 'rule', 'reminder', 'contact'];
const KEEP_DELETED_MS = 180 * 86_400_000;
const MAX_ITEMS = 20_000;
const REMINDER_KINDS = new Set(['followup', 'snooze']);
const REMINDER_STATUS = new Set(['waiting', 'due', 'returned', 'done']);

const text = (value, max) => String(value ?? '').trim().slice(0, max);
const validId = (id) => typeof id === 'string' && /^[\w.@+-]{1,64}$/.test(id);

class SharedItems {
  constructor(db) {
    this.db = db;
    this.journal = db.getSecret('phoneJournal') || {};
    for (const kind of KINDS) this.journal[kind] ||= {};
  }

  save() {
    this.db.setSecret('phoneJournal', this.journal);
  }

  /** Everything of one kind as it is now: Map of id to the shared shape. */
  read(kind) {
    const { db } = this;
    const map = new Map();
    if (kind === 'project') {
      for (const p of db.listProjects()) map.set(p.id, { name: p.name, color: p.color });
    } else if (kind === 'signature') {
      const accounts = db.listAccounts();
      for (const s of db.listSignatures()) {
        map.set(s.id, {
          name: s.name, html: s.html || '', builder: s.builder || null,
          accountIds: accounts.filter((a) => a.signatureNew === s.id).map((a) => a.id).sort(),
        });
      }
    } else if (kind === 'template') {
      for (const t of db.getSecret('templates') || []) map.set(t.id, { name: t.name, subject: t.subject || '', html: t.html || '' });
    } else if (kind === 'rule') {
      for (const { id, ...rule } of db.getSecret('rules') || []) map.set(id, rule);
    } else if (kind === 'contact') {
      for (const c of db.listSavedContacts()) {
        map.set(c.id, {
          projectId: c.projectId || 'all', name: c.name || '', email: c.email, phone: c.phone || '',
          company: c.company || '', title: c.title || '', note: c.notes || '',
        });
      }
    } else if (kind === 'reminder') {
      for (const r of db.listReminders()) {
        const root = this.rootOf(r);
        // Without the conversation's own id the phone could not find it.
        if (!root) continue;
        map.set(r.id, {
          kind: r.kind, accountId: r.accountId, root, subject: r.subject || '', from: r.from || '', to: r.to || '',
          sentAt: r.sentAt || 0, days: r.days || 0, dueAt: r.dueAt, status: r.status,
        });
      }
    }
    return map;
  }

  /** The Message-ID that starts a conversation; this database only keeps a fingerprint of it. */
  rootOf(reminder) {
    if (reminder.root) return reminder.root;
    const known = this.journal.reminder[reminder.id]?.root;
    if (known) return known;
    const header = this.db.sorted.find((m) => m.accountId === reminder.accountId && m.threadKey === reminder.threadKey);
    const root = header ? threadRoot(header, '') : '';
    return /^<[^<>\s]+>$/.test(root) ? root : '';
  }

  /** Note what changed since the last look. Returns true when something did. */
  refresh(now = Date.now(), kinds = KINDS) {
    let changed = false;
    for (const kind of kinds) {
      const entries = this.journal[kind];
      const items = this.read(kind);
      for (const [id, data] of items) {
        const hash = this.hash(data);
        const entry = entries[id];
        if (entry && !entry.deleted && entry.hash === hash) continue;
        entries[id] = { at: Math.max(now, (entry?.at || 0) + 1), hash, ...(data.root ? { root: data.root } : {}) };
        changed = true;
      }
      for (const [id, entry] of Object.entries(entries)) {
        if (!entry.deleted && !items.has(id)) {
          // A reminder whose conversation left this computer is not a removed reminder.
          if (kind === 'reminder' && this.db.listReminders().some((r) => r.id === id)) continue;
          entries[id] = { at: Math.max(now, entry.at + 1), deleted: true };
          changed = true;
        } else if (entry.deleted && now - entry.at > KEEP_DELETED_MS) {
          delete entries[id];
          changed = true;
        }
      }
    }
    if (changed) this.save();
    return changed;
  }

  hash(data) {
    return crypto.createHmac('sha256', this.db.vault.key).update(JSON.stringify(data)).digest('base64url');
  }

  /** Reminders belong to an account: only those of accounts this phone has. */
  allowed(kind, data, accounts) {
    return kind !== 'reminder' || accounts.has(data.accountId);
  }

  list(kind, accounts) {
    const items = this.read(kind);
    return Object.entries(this.journal[kind])
      .filter(([id, entry]) => entry.deleted || (items.has(id) && this.allowed(kind, items.get(id), accounts)))
      .map(([id, entry]) => [id, entry.at, Boolean(entry.deleted)]);
  }

  get(kind, ids, accounts) {
    const items = this.read(kind);
    return ids.filter((id) => this.journal[kind][id]).map((id) => {
      const entry = this.journal[kind][id];
      const data = items.get(id);
      if (!entry.deleted && (!data || !this.allowed(kind, data, accounts))) return null;
      return { id, updatedAt: entry.at, deleted: Boolean(entry.deleted), data: entry.deleted ? {} : data };
    }).filter(Boolean);
  }

  /**
   * Write what the phone changed. Everything is checked like input from the interface.
   * Returns the new change time of every item, or 0 where this computer refused (a project that
   * still has accounts, a rule without actions): the phone then takes this computer's version back.
   */
  apply(kind, items, { accounts, now = Date.now() }) {
    this.refresh(now, [kind]);
    const list = (Array.isArray(items) ? items : []).slice(0, MAX_ITEMS).filter((item) => validId(item?.id));
    const times = {};
    for (const item of list) {
      try {
        if (item.deleted) this.remove(kind, item.id, accounts);
        else this.write(kind, item.id, item.data || {}, accounts);
        times[item.id] = 1;
      } catch { times[item.id] = 0; }
    }
    const current = this.read(kind);
    for (const { id } of list) {
      if (!times[id]) continue;
      const data = current.get(id);
      const at = Math.max(now, (this.journal[kind][id]?.at || 0) + 1);
      this.journal[kind][id] = data ? { at, hash: this.hash(data), ...(data.root ? { root: data.root } : {}) } : { at, deleted: true };
      times[id] = at;
    }
    this.save();
    return times;
  }

  write(kind, id, data, accounts) {
    const { db } = this;
    if (kind === 'project') {
      const name = text(data.name, 80);
      if (!name) throw new Error('Project name is required.');
      const color = /^#[0-9a-f]{6}$/i.test(data.color) ? data.color : undefined;
      if (db.listProjects().some((p) => p.id === id)) db.updateProject(id, { name, color });
      else db.createProject({ name, color: color || '#0a7a62' }, id);
    } else if (kind === 'signature') {
      const name = text(data.name, 80);
      if (!name) throw new Error('Signature name is required.');
      const known = db.listSignatures().find((s) => s.id === id);
      const html = String(data.html || '').slice(0, 2_000_000);
      // The designer's fields describe the old text; once the phone changed the text they no longer fit.
      db.saveSignature({ id, name, html, builder: known && known.html === html ? known.builder : null });
      if (Array.isArray(data.accountIds)) this.assign(id, new Set(data.accountIds.map(String)), accounts);
    } else if (kind === 'template') {
      const name = text(data.name, 80);
      if (!name) throw new Error('Template name is required.');
      this.put('templates', { id, name, subject: text(data.subject, 200), html: String(data.html || '').slice(0, 200_000) });
    } else if (kind === 'rule') {
      this.put('rules', sanitizeRule(data, id));
    } else if (kind === 'contact') {
      db.saveContact({ id, projectId: data.projectId || 'all', name: data.name, email: data.email, phone: data.phone, company: data.company, title: data.title || '', notes: data.note });
    } else if (kind === 'reminder') {
      this.writeReminder(id, data, accounts);
    }
  }

  /** The phone may only speak for the accounts it has. */
  assign(signatureId, wanted, accounts) {
    for (const account of this.db.listAccounts()) {
      if (!accounts.has(account.id)) continue;
      if (wanted.has(account.id) && account.signatureNew !== signatureId) this.db.updateAccount(account.id, { signatureNew: signatureId });
      else if (!wanted.has(account.id) && account.signatureNew === signatureId) this.db.updateAccount(account.id, { signatureNew: null });
    }
  }

  writeReminder(id, data, accounts) {
    const { db } = this;
    const dueAt = Math.round(Number(data.dueAt));
    if (!REMINDER_KINDS.has(data.kind) || !REMINDER_STATUS.has(data.status) || !Number.isFinite(dueAt)) throw new Error('Not a reminder.');
    if (!accounts.has(data.accountId) || !/^<[^<>\s]{1,900}>$/.test(data.root || '')) throw new Error('Not a reminder.');
    if (!db.listAccounts().some((a) => a.id === data.accountId)) throw new Error('Account not found.');
    const stored = {
      subject: text(data.subject, 998), from: text(data.from, 1000), to: text(data.to, 4000),
      sentAt: Number(data.sentAt) || 0, days: Number(data.days) || 0, root: data.root,
    };
    if (db.listReminders().some((r) => r.id === id)) {
      db.updateReminder(id, { status: data.status, dueAt, data: stored });
      return;
    }
    db.addReminder({ id, kind: data.kind, accountId: data.accountId, threadKey: db.vault.fingerprint(data.root), dueAt, data: stored });
    if (data.status !== 'waiting') db.updateReminder(id, { status: data.status });
  }

  remove(kind, id, accounts) {
    const { db } = this;
    if (kind === 'project') db.deleteProject(id);
    else if (kind === 'signature') { this.assign(id, new Set(), new Set(db.listAccounts().map((a) => a.id))); db.deleteSignature(id); }
    else if (kind === 'template') db.setSecret('templates', (db.getSecret('templates') || []).filter((t) => t.id !== id));
    else if (kind === 'rule') db.setSecret('rules', (db.getSecret('rules') || []).filter((r) => r.id !== id));
    else if (kind === 'contact') db.deleteContact(id);
    else if (kind === 'reminder' && db.listReminders().some((r) => r.id === id)) {
      if (!db.listReminders().some((r) => r.id === id && accounts.has(r.accountId))) throw new Error('Not this phone\'s reminder.');
      db.removeReminder(id);
    }
  }

  put(key, entry) {
    const list = this.db.getSecret(key) || [];
    const index = list.findIndex((item) => item.id === entry.id);
    if (index >= 0) list[index] = entry; else list.push(entry);
    this.db.setSecret(key, list);
  }
}

module.exports = { SharedItems, KINDS };
