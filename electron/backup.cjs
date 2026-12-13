/**
 * Portable passphrase-encrypted backup and restore.
 *
 * Unlike the local database (locked to this OS user account via DPAPI/Keychain),
 * backups are encrypted with a key derived from a user-chosen passphrase via scrypt
 * + AES-256-GCM so they can be restored on a fresh Windows install or another computer.
 */
const crypto = require('node:crypto');

const MAGIC = Buffer.from('EMARGYBK', 'ascii');
const VERSION = 1;
const SALT_LEN = 32;
const IV_LEN = 12;
const TAG_LEN = 16;
const SCRYPT_OPTIONS = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function deriveKey(passphrase, salt) {
  const pass = String(passphrase || '');
  if (pass.length < 8) throw new Error('Backup passphrase must be at least 8 characters.');
  return crypto.scryptSync(pass, salt, 32, SCRYPT_OPTIONS);
}

function encryptBackup(payload, passphrase) {
  const salt = crypto.randomBytes(SALT_LEN);
  const iv = crypto.randomBytes(IV_LEN);
  const key = deriveKey(passphrase, salt);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plain = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([MAGIC, Buffer.from([VERSION]), salt, iv, cipher.getAuthTag(), encrypted]);
}

function decryptBackup(buffer, passphrase) {
  const data = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const headerLen = MAGIC.length + 1 + SALT_LEN + IV_LEN + TAG_LEN;
  if (data.length < headerLen || !data.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('This file is not an Emargy Mail backup.');
  }
  const version = data[MAGIC.length];
  if (version !== VERSION) throw new Error(`Unsupported backup version (${version}).`);
  let offset = MAGIC.length + 1;
  const salt = data.subarray(offset, offset + SALT_LEN); offset += SALT_LEN;
  const iv = data.subarray(offset, offset + IV_LEN); offset += IV_LEN;
  const tag = data.subarray(offset, offset + TAG_LEN); offset += TAG_LEN;
  const ciphertext = data.subarray(offset);
  const key = deriveKey(passphrase, salt);
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(plain.toString('utf8'));
  } catch {
    throw new Error('Wrong passphrase or corrupted backup file.');
  }
}

function buildBackupPayload(db, { includeSecrets = false } = {}) {
  const accounts = db.listAccounts({ withSecrets: includeSecrets }).map((account) => {
    const copy = { ...account };
    if (!includeSecrets) {
      delete copy.password;
      delete copy.oauth;
      delete copy.apiKey;
    }
    return copy;
  });
  return {
    format: 'emargy-mail-backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    includeSecrets: Boolean(includeSecrets),
    language: db.getSetting('language', 'en'),
    settings: db.getSetting('preferences', {}),
    projects: db.listProjects(),
    accounts,
    signatures: db.listSignatures(),
    templates: db.getSecret('templates') || [],
    rules: db.getSecret('rules') || [],
    contacts: db.getSecret('contacts') || [],
  };
}

function restoreBackupPayload(db, payload) {
  if (payload?.format !== 'emargy-mail-backup') throw new Error('Invalid backup contents.');
  const summary = { projects: 0, accounts: 0, signatures: 0, templates: 0, rules: 0 };

  const existingProjects = new Map(db.listProjects().map((p) => [p.name.toLowerCase(), p.id]));
  const projectMap = new Map();
  for (const project of payload.projects || []) {
    if (!project?.name) continue;
    const key = String(project.name).toLowerCase();
    if (existingProjects.has(key)) {
      projectMap.set(project.id, existingProjects.get(key));
    } else {
      const id = db.createProject({ name: String(project.name).slice(0, 80), color: project.color || '#2d8cff' });
      existingProjects.set(key, id);
      projectMap.set(project.id, id);
      summary.projects += 1;
    }
  }

  const existingSigs = new Set(db.listSignatures().map((s) => s.name.toLowerCase()));
  const sigMap = new Map();
  for (const sig of payload.signatures || []) {
    if (!sig?.name) continue;
    if (!existingSigs.has(sig.name.toLowerCase())) {
      const id = db.saveSignature({ name: sig.name, html: sig.html || '', builder: sig.builder || null });
      sigMap.set(sig.id, id);
      existingSigs.add(sig.name.toLowerCase());
      summary.signatures += 1;
    }
  }

  const existingAccounts = new Set(db.listAccounts().map((a) => a.email.toLowerCase()));
  for (const account of payload.accounts || []) {
    if (!account?.email || existingAccounts.has(String(account.email).toLowerCase())) continue;
    const projectId = projectMap.get(account.projectId) || db.listProjects()[0]?.id;
    if (!projectId) continue;
    const { id: _oldId, createdAt: _created, ...rest } = account;
    db.createAccount({
      ...rest,
      projectId,
      signatureNew: sigMap.get(account.signatureNew) || '',
      signatureReply: sigMap.get(account.signatureReply) || '',
    });
    existingAccounts.add(String(account.email).toLowerCase());
    summary.accounts += 1;
  }

  const currentTemplates = db.getSecret('templates') || [];
  const existingTemplates = new Set(currentTemplates.map((t) => t.name.toLowerCase()));
  for (const tpl of payload.templates || []) {
    if (!tpl?.name || existingTemplates.has(tpl.name.toLowerCase())) continue;
    currentTemplates.push({ id: db.id(), name: tpl.name, subject: tpl.subject || '', html: tpl.html || '' });
    existingTemplates.add(tpl.name.toLowerCase());
    summary.templates += 1;
  }
  db.setSecret('templates', currentTemplates);

  const currentRules = db.getSecret('rules') || [];
  const existingRules = new Set(currentRules.map((r) => r.name.toLowerCase()));
  for (const rule of payload.rules || []) {
    if (!rule?.name || existingRules.has(rule.name.toLowerCase())) continue;
    currentRules.push({
      ...rule,
      id: db.id(),
      projectId: rule.projectId === 'all' ? 'all' : (projectMap.get(rule.projectId) || 'all'),
    });
    existingRules.add(rule.name.toLowerCase());
    summary.rules += 1;
  }
  db.setSecret('rules', currentRules);

  const currentContacts = db.getSecret('contacts') || [];
  const existingContacts = new Set(currentContacts.map((c) => `${c.projectId}:${c.email.toLowerCase()}`));
  for (const contact of payload.contacts || []) {
    if (!contact?.email) continue;
    const mappedProject = contact.projectId === 'all' ? 'all' : (projectMap.get(contact.projectId) || 'all');
    const key = `${mappedProject}:${String(contact.email).toLowerCase()}`;
    if (existingContacts.has(key)) continue;
    currentContacts.push({ ...contact, id: db.id(), projectId: mappedProject });
    existingContacts.add(key);
  }
  db.setSecret('contacts', currentContacts);

  if (payload.language === 'ar' || payload.language === 'en') db.setSetting('language', payload.language);
  if (payload.settings && typeof payload.settings === 'object') {
    const current = db.getSetting('preferences', {});
    db.setSetting('preferences', { ...current, ...payload.settings });
  }
  db.audit('backup.imported', summary);
  return summary;
}

module.exports = { encryptBackup, decryptBackup, buildBackupPayload, restoreBackupPayload };
