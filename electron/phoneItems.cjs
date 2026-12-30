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
 *   mark      { account, remote, seen, flagged, role }
 *
 * A mark is the state of one Resend message: Resend keeps none, so without it a message read
 * here would stay unread on the phone. account is the address, role one of MARK_ROLES or '' (a
 * folder only this computer has). Only the newest messages, and only what differs from how a
 * message arrives or was changed before. A mark is never "deleted": one that is no longer listed
 * just fell out of the window.
 */
const crypto = require('node:crypto');
const { sanitizeRule } = require('./rules.cjs');
const { threadRoot } = require('./db.cjs');

const KINDS = ['project', 'signature', 'template', 'rule', 'reminder', 'contact', 'mark'];
const KEEP_DELETED_MS = 180 * 86_400_000;
const MAX_ITEMS = 20_000;
const MAX_MARKS = 3000;
const MARK_ROLES = new Set(['inbox', 'sent', 'archive', 'junk', 'trash', 'gone']);
const REMINDER_KINDS = new Set(['followup', 'snooze']);
const REMINDER_STATUS = new Set(['waiting', 'due', 'returned', 'done']);

const text = (value, max) => String(value ?? '').trim().slice(0, max);
const validId = (id) => typeof id === 'string' && /^[\w.@+-]{1,64}$/.test(id);

const lower = (value) => String(value ?? '').trim().toLowerCase();
/** The same on both sides, though each may know the account by another id. */
const markId = (account, remote) => crypto.createHash('sha256').update(`${account} ${remote}`).digest('base64url').slice(0, 32);
/** As a message arrives: nothing to tell. */
const untouched = (m) => !m.flagged && (m.remote.startsWith('sent:') ? m.seen && m.role === 'sent' : !m.seen && m.role === 'inbox');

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
    } else if (kind === 'mark') {
      this.readMarks(map);
    }
    return map;
  }

  readMarks(map) {
    const { db } = this;
    const emails = new Map(db.listAccounts().filter((a) => a.authType === 'resend').map((a) => [a.id, lower(a.email)]));
    if (!emails.size) return;
    const add = (accountId, remote, state) => {
      const account = emails.get(accountId);
      if (!account || !remote) return false;
      const id = markId(account, remote);
      const data = { account, remote, ...state };
      if (this.journal.mark[id] || !untouched(data)) map.set(id, data);
      return true;
    };
    let room = MAX_MARKS;
    for (const m of db.sorted) {
      if (room <= 0) break;
      const role = MARK_ROLES.has(m.folderRole) ? m.folderRole : '';
      if (add(m.accountId, m.remoteId, { seen: Boolean(m.read), flagged: Boolean(m.flagged), role })) room -= 1;
    }
    // Told by a phone about messages this computer has not listed yet.
    for (const row of db.remoteMarks(MAX_MARKS)) add(row.account_id, row.remote_id, { seen: Boolean(row.seen), flagged: Boolean(row.flagged), role: row.role });
    for (const row of db.goneRemotes(MAX_MARKS)) add(row.account_id, row.remote_id, { seen: true, flagged: false, role: 'gone' });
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
        if (kind === 'mark') {
          if (!items.has(id)) { delete entries[id]; changed = true; }
        } else if (!entry.deleted && !items.has(id)) {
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

  /** Reminders and marks belong to an account: only those of accounts this phone has. */
  allowed(kind, data, accounts) {
    if (kind === 'mark') return this.db.listAccounts().some((a) => accounts.has(a.id) && lower(a.email) === data.account);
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
      times[id] = at;
      // As it arrived, or older than the window: nothing to keep.
      if (kind === 'mark' && !data) continue;
      this.journal[kind][id] = data ? { at, hash: this.hash(data), ...(data.root ? { root: data.root } : {}) } : { at, deleted: true };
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
    } else if (kind === 'mark') {
      this.writeMark(id, data, accounts);
    }
  }

  writeMark(id, data, accounts) {
    const email = lower(data.account);
    const account = this.db.listAccounts().find((a) => a.authType === 'resend' && accounts.has(a.id) && lower(a.email) === email);
    const role = data.role || '';
    if (!account || !/^(in|sent):[\w-]{1,100}$/.test(data.remote || '') || id !== markId(email, data.remote) || (role && !MARK_ROLES.has(role))) throw new Error('Not a mark.');
    this.db.setRemoteMark(account.id, data.remote, { seen: Boolean(data.seen), flagged: Boolean(data.flagged), role });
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
    if (kind === 'mark') throw new Error('A mark is never removed.');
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

module.exports = { SharedItems, KINDS, markId };
