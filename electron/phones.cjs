/**
 * Paired phones: moves accounts to the phone app and keeps projects, signatures, templates,
 * rules, reminders and contacts the same on both. Protocol: docs/phone-link.md.
 *
 * - Listens on the local network only while the pairing window is open or a phone is linked, and
 *   answers private addresses only.
 * - A code works once and for two minutes. The reader compares four digits on both screens.
 * - Mail never passes through here, and passwords only over the encrypted line.
 */
const crypto = require('node:crypto');
const dgram = require('node:dgram');
const net = require('node:net');
const os = require('node:os');
const {
  Channel, b64, commitment, findMark, fingerprint, keyPair, linkKeys, newCode, normalizeCode, pairKeys, same, unb64,
} = require('./phoneCrypto.cjs');
const { SharedItems, KINDS } = require('./phoneItems.cjs');
const { qrPath } = require('./qr.cjs');
const { ANDROID_APP } = require('./androidApp.cjs');

const VERSION = 1;
const PORT = 47814;
const CODE_MS = 2 * 60_000;
const CONFIRM_MS = 2 * 60_000;
const HANDSHAKE_MS = 15_000;
const WORK_MS = 5 * 60_000;
const MAX_TRIES = 5;
const MAX_CONNECTIONS = 8;
const PER_MINUTE = 40;
const MAX_PHONES = 10;
const WATCH_MS = 60_000;

/** Home and office networks only; nothing from the internet, nothing from a carrier network. */
function isLocalAddress(address = '') {
  const ip = String(address).replace(/^::ffff:/i, '').toLowerCase();
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return ip === '::1' || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip);
}

/** This computer's own addresses on local networks, real adapters before virtual ones. */
function localAddresses(interfaces = os.networkInterfaces()) {
  const virtual = /vethernet|virtual|vmware|vbox|docker|wsl|hyper-v|loopback|tailscale|zerotier|^br-|^veth/i;
  return Object.entries(interfaces)
    .flatMap(([name, list]) => (list || []).map((a) => ({ ...a, last: virtual.test(name) })))
    .filter((a) => a.family === 'IPv4' && !a.internal && isLocalAddress(a.address) && !a.address.startsWith('169.254.'))
    .sort((a, b) => a.last - b.last)
    .map((a) => a.address)
    .slice(0, 6);
}

class Refusal extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

class PhoneLink {
  constructor({
    db, emit = () => {}, port = PORT, host = '0.0.0.0', name = os.hostname(), now = () => Date.now(), codeMs = CODE_MS, addresses = localAddresses, app = ANDROID_APP,
  }) {
    this.db = db;
    this.emit = emit;
    this.wantedPort = port;
    this.host = host;
    this.name = String(name).slice(0, 80);
    this.now = now;
    this.codeMs = codeMs;
    this.addresses = addresses;
    this.app = app ? { square: qrPath(app) } : null;
    this.items = new SharedItems(db);
    this.phones = db.getSecret('phones') || [];
    this.pairing = null;
    this.server = null;
    this.udp = null;
    this.port = null;
    this.error = null;
    this.sockets = new Set();
    this.recent = new Map();
    this.answers = { minute: 0, count: 0 };
  }

  // Listening --------------------------------------------------------------------
  /** Starts or stops listening, whichever fits. */
  async update() {
    const wanted = !this.stopped && (Boolean(this.pairing) || this.phones.length > 0);
    if (wanted && !this.server) await (this.opening ||= this.open().finally(() => { this.opening = null; }));
    else if (!wanted && this.server) this.closeAll();
    clearInterval(this.watch);
    if (!this.stopped && this.phones.length) {
      this.watch = setInterval(() => { try { this.items.refresh(this.now()); } catch { /* next round */ } }, WATCH_MS);
      this.watch.unref?.();
    }
  }

  async open() {
    const listen = (port) => new Promise((resolve, reject) => {
      const server = net.createServer((socket) => this.accept(socket));
      server.maxConnections = MAX_CONNECTIONS;
      server.once('error', reject);
      server.listen({ port, host: this.host }, () => { server.removeListener('error', reject); server.on('error', () => {}); resolve(server); });
    });
    try {
      this.server = await listen(this.wantedPort).catch((error) => {
        if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error;
        return listen(0);
      });
      this.port = this.server.address().port;
      this.error = null;
    } catch (error) {
      this.error = error.code || 'failed';
      return;
    }
    await new Promise((resolve) => {
      const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.udp = udp;
      // Without it the square still works; only typed letters and a moved computer need the search.
      udp.on('error', () => { try { udp.close(); } catch { /* closed */ } if (this.udp === udp) this.udp = null; resolve(); });
      udp.on('message', (bytes, from) => this.answer(udp, bytes, from));
      udp.bind(this.wantedPort, this.host, resolve);
    });
  }

  closeAll() {
    this.server?.close();
    try { this.udp?.close(); } catch { /* closed */ }
    for (const socket of this.sockets) socket.destroy();
    this.server = null;
    this.udp = null;
    this.port = null;
  }

  start() {
    this.stopped = false;
    try { if (this.phones.length) this.items.refresh(this.now()); } catch { /* next round */ }
    return this.update();
  }

  async stop() {
    this.stopped = true;
    this.endPairing();
    clearInterval(this.watch);
    this.closeAll();
  }

  /** "Is a computer here?" by broadcast. The question and the answer name nobody. */
  answer(udp, bytes, from) {
    const minute = Math.floor(this.now() / 60_000);
    if (this.answers.minute !== minute) this.answers = { minute, count: 0 };
    if (bytes.length > 512 || !isLocalAddress(from.address) || this.answers.count > 120) return;
    let question;
    try { question = JSON.parse(bytes.toString('utf8')); } catch { return; }
    let reply = null;
    if (question?.emargy === VERSION && question.find === 'pair' && this.pairing?.state === 'waiting') reply = { emargy: VERSION, port: this.port };
    else if (question?.emargy === VERSION && question.find === 'link') {
      try {
        const nonce = unb64(question.nonce, 16);
        const mark = unb64(question.mark, 16);
        const phone = this.phones.find((p) => same(findMark(Buffer.from(p.key, 'base64'), nonce, 'phone'), mark));
        if (phone) reply = { emargy: VERSION, port: this.port, mark: b64(findMark(Buffer.from(phone.key, 'base64'), nonce, 'computer', this.port)) };
      } catch { return; }
    }
    if (!reply) return;
    this.answers.count += 1;
    udp.send(JSON.stringify(reply), from.port, from.address, () => {});
  }

  accept(socket) {
    const address = socket.remoteAddress || '';
    if (!isLocalAddress(address) || this.tooMany(address)) { socket.destroy(); return; }
    this.sockets.add(socket);
    socket.setNoDelay(true);
    socket.on('close', () => this.sockets.delete(socket));
    const channel = new Channel(socket);
    this.serve(channel).catch(() => {}).finally(() => channel.close());
  }

  tooMany(address) {
    const now = this.now();
    const times = (this.recent.get(address) || []).filter((at) => now - at < 60_000);
    times.push(now);
    this.recent.set(address, times);
    if (this.recent.size > 200) this.recent.delete(this.recent.keys().next().value);
    return times.length > PER_MINUTE;
  }

  async serve(channel) {
    const hello = await channel.read(HANDSHAKE_MS);
    try {
      if (hello.v !== VERSION) throw new Refusal('pair-refused');
      if (hello.t === 'pair') await this.pair(channel, hello);
      else if (hello.t === 'link') await this.linked(channel, hello);
    } catch (error) {
      if (error instanceof Refusal) channel.write({ t: 'no', code: error.code });
      else throw error;
    }
  }

  // Pairing ------------------------------------------------------------------------
  /** Opens the pairing window: a new code, two minutes. */
  async startPairing() {
    this.endPairing();
    const keys = keyPair();
    const secret = crypto.randomBytes(16);
    const pairing = { state: 'waiting', keys, secret, code: newCode(), expiresAt: this.now() + this.codeMs, tries: 0, number: '', phone: '', user: null, channel: null };
    pairing.answered = new Promise((resolve) => { pairing.answer = resolve; });
    this.pairing = pairing;
    pairing.timer = setTimeout(() => { if (pairing.state === 'waiting') this.setPairing(pairing, 'expired'); }, this.codeMs);
    pairing.timer.unref?.();
    await this.update();
    const where = new URLSearchParams({ a: this.addresses().join(','), p: String(this.port || ''), s: b64(secret), k: b64(fingerprint(keys.pub)), c: pairing.code });
    pairing.qr = `emargy-pair:${VERSION}?${where.toString().replace(/%2C/g, ',')}`;
    pairing.square = qrPath(pairing.qr);
    return this.status();
  }

  setPairing(pairing, state) {
    if (pairing !== this.pairing && this.pairing) return;
    pairing.state = state;
    this.changed();
  }

  /** Closing the window ends an unfinished pairing on the phone too. */
  endPairing() {
    const { pairing } = this;
    if (!pairing) return;
    clearTimeout(pairing.timer);
    this.pairing = null;
    pairing.answer(false);
    if (pairing.state !== 'done') pairing.channel?.close();
  }

  async cancelPairing() {
    this.endPairing();
    await this.update();
    return this.status();
  }

  /** The reader's own answer: is it the same number on the phone? */
  confirmPairing(isSame) {
    const { pairing } = this;
    if (pairing?.state !== 'number') return this.status();
    pairing.answer(Boolean(isSame));
    this.setPairing(pairing, isSame ? 'confirmed' : 'stopped');
    return this.status();
  }

  async pair(channel, hello) {
    const commit = unb64(hello.commit, 32);
    const { pairing } = this;
    if (!pairing || pairing.state === 'expired' || this.now() > pairing.expiresAt) throw new Refusal('pair-expired');
    if (pairing.state !== 'waiting') throw new Refusal('pair-refused');
    const computerNonce = crypto.randomBytes(16);
    channel.write({ t: 'key', pub: b64(pairing.keys.pub), nonce: b64(computerNonce) });

    const answer = await channel.read(HANDSHAKE_MS);
    const phonePub = unb64(answer.pub, 65);
    const phoneNonce = unb64(answer.nonce, 16);
    const scanned = answer.scanned === true;
    // Another phone may have been quicker, or the two minutes are over.
    if (this.pairing !== pairing || this.now() > pairing.expiresAt) throw new Refusal('pair-expired');
    if (pairing.state !== 'waiting') throw new Refusal('pair-refused');
    let keys = null;
    if (same(commitment(phonePub, phoneNonce), commit)) {
      keys = pairKeys({
        shared: pairing.keys.agree(phonePub), commit, computerPub: pairing.keys.pub, computerNonce, phonePub, phoneNonce,
        secret: scanned ? pairing.secret : Buffer.alloc(0), code: normalizeCode(pairing.code),
      });
    }
    if (!keys || !same(keys.proof, unb64(answer.proof, 32))) {
      pairing.tries += 1;
      if (pairing.tries >= MAX_TRIES) this.setPairing(pairing, 'stopped');
      throw new Refusal('pair-refused');
    }

    // From here on the code is used up, whatever happens.
    clearTimeout(pairing.timer);
    pairing.channel = channel;
    pairing.number = keys.number;
    pairing.state = 'connecting';
    channel.seal({ send: keys.toPhone, receive: keys.toComputer });
    try {
      channel.write({ t: 'hi', name: this.name, id: this.computerId() });
      const hi = await channel.read(HANDSHAKE_MS);
      if (hi.t !== 'hi') throw new Error('Unexpected message.');
      pairing.phone = String(hi.name || 'Android').slice(0, 80);
      const phoneId = /^[\w-]{8,64}$/.test(hi.id || '') ? hi.id : this.db.id();
      this.setPairing(pairing, 'number');

      // Both people must say yes; either no ends it.
      const timeout = new Promise((resolve) => { setTimeout(resolve, CONFIRM_MS, false).unref?.(); });
      const phoneSame = channel.read(CONFIRM_MS).then((m) => {
        if (m.t === 'same' && m.ok === true) return true;
        pairing.answer(false);
        return false;
      });
      const userSame = await Promise.race([pairing.answered, timeout, phoneSame.then((ok) => (ok ? pairing.answered : false))]);
      if (!userSame || !(await Promise.race([phoneSame, timeout]))) {
        channel.write({ t: 'same', ok: false });
        this.setPairing(pairing, 'stopped');
        return;
      }
      channel.write({ t: 'same', ok: true, preview: this.preview() });
      this.setPairing(pairing, 'confirmed');
      const request = await channel.read(WORK_MS);
      if (request.t !== 'import') throw new Error('Unexpected message.');
      this.setPairing(pairing, 'moving');
      this.importTo(channel, request, { id: phoneId, name: pairing.phone, key: keys.link });
      await channel.read(WORK_MS).catch(() => {});
      this.setPairing(pairing, 'done');
    } catch (error) {
      if (['number', 'connecting', 'confirmed', 'moving'].includes(pairing.state)) this.setPairing(pairing, 'stopped');
      throw error;
    }
  }

  computerId() {
    let id = this.db.getSecret('computerId');
    if (!id) { id = crypto.randomUUID(); this.db.setSecret('computerId', id); }
    return id;
  }

  preview() {
    const { db } = this;
    const projects = new Map(db.listProjects().map((p) => [p.id, p]));
    this.items.refresh(this.now());
    return {
      accounts: db.listAccounts().map((a) => ({
        id: a.id, email: a.email, project: projects.get(a.projectId)?.name || '', color: projects.get(a.projectId)?.color || '',
        provider: providerOf(a), needsSignIn: providerOf(a) === 'microsoft',
      })),
      projects: projects.size,
      signatures: db.listSignatures().length,
      templates: (db.getSecret('templates') || []).length,
      rules: (db.getSecret('rules') || []).length,
      reminders: this.items.read('reminder').size,
    };
  }

  /** The chosen accounts with their passwords, and the chosen kinds of items. */
  importTo(channel, request, { id, name, key }) {
    const wanted = new Set(Array.isArray(request.accountIds) ? request.accountIds.map(String) : []);
    const chosen = this.db.listAccounts({ withSecrets: true }).filter((a) => wanted.has(a.id));
    const kinds = ['project', 'contact', 'mark', ...(request.texts ? ['signature', 'template'] : []), ...(request.rules ? ['rule', 'reminder'] : [])];
    this.items.refresh(this.now());
    const accounts = new Set(chosen.map((a) => a.id));
    const items = Object.fromEntries(kinds.map((kind) => [kind, this.items.get(kind, this.items.list(kind, accounts).filter(([, , deleted]) => !deleted).map(([itemId]) => itemId), accounts)]));
    // Remembered first: a phone that holds passwords is always listed here.
    const before = this.phones.find((p) => p.id === id);
    const phone = { id, name, key: key.toString('base64'), linkedAt: this.now(), lastSync: this.now(), accounts: [...new Set([...(before?.accounts || []), ...accounts])] };
    this.phones = [...this.phones.filter((p) => p.id !== id), phone].slice(-MAX_PHONES);
    this.savePhones();
    this.db.audit('phone.linked', { phone: name, accounts: accounts.size });
    channel.write({ t: 'import', now: this.now(), accounts: chosen.map(accountForPhone), items });
  }

  // Linked phones ----------------------------------------------------------------------
  async linked(channel, hello) {
    const phonePub = unb64(hello.pub, 65);
    const phoneNonce = unb64(hello.nonce, 16);
    const id = String(hello.id || '').slice(0, 64);
    const phone = this.phones.find((p) => p.id === id);
    const gone = phone ? null : (this.db.getSecret('phonesGone') || []).find((p) => p.id === id);
    const keys = keyPair();
    const computerNonce = crypto.randomBytes(16);
    channel.write({ t: 'key', pub: b64(keys.pub), nonce: b64(computerNonce) });
    // An unknown phone gets the same dance with a random key: it learns nothing.
    const link = phone || gone ? Buffer.from((phone || gone).key, 'base64') : crypto.randomBytes(32);
    const session = linkKeys({ shared: keys.agree(phonePub), link, id, phonePub, phoneNonce, computerPub: keys.pub, computerNonce });
    channel.seal({ send: session.toPhone, receive: session.toComputer });

    for (let first = true; ; first = false) {
      let request;
      try { request = await channel.read(first ? HANDSHAKE_MS : 60_000); } catch { return; }
      if (gone) { channel.write({ t: 'unlinked' }); return; }
      // Unlinked in the middle of a conversation: not one more word.
      if (!this.phones.includes(phone)) { channel.write({ t: 'unlinked' }); return; }
      if (request.t === 'bye') return;
      channel.write(this.handle(phone, request));
      if (request.t === 'unlink') return;
    }
  }

  handle(phone, request) {
    const now = this.now();
    const accounts = new Set(phone.accounts);
    const kinds = (Array.isArray(request.kinds) ? request.kinds : []).filter((kind) => KINDS.includes(kind));
    if (request.t === 'list') {
      this.items.refresh(now);
      return { t: 'list', now, name: this.name, kinds: Object.fromEntries(kinds.map((kind) => [kind, this.items.list(kind, accounts)])) };
    }
    if (request.t === 'get') {
      const items = {};
      for (const kind of KINDS) if (Array.isArray(request.want?.[kind])) items[kind] = this.items.get(kind, request.want[kind].map(String), accounts);
      return { t: 'get', items };
    }
    if (request.t === 'put') {
      const times = {};
      let count = 0;
      for (const kind of KINDS) {
        if (!Array.isArray(request.items?.[kind])) continue;
        times[kind] = this.items.apply(kind, request.items[kind], { accounts, now });
        count += Object.values(times[kind]).filter(Boolean).length;
      }
      if (count) this.emit('mail:changed', { newInbox: [] });
      return { t: 'put', times };
    }
    if (request.t === 'done') {
      phone.lastSync = now;
      phone.name = String(request.name || phone.name).slice(0, 80);
      this.savePhones();
      if (request.changed) this.db.audit('phone.synced', { phone: phone.name, changed: Number(request.changed) || 0 });
      this.changed();
      return { t: 'done' };
    }
    if (request.t === 'password') {
      const id = String(request.accountId || '');
      const account = accounts.has(id) ? this.db.listAccounts({ withSecrets: true }).find((a) => a.id === id) : null;
      const password = account && providerOf(account) !== 'microsoft' ? account.password || account.apiKey : null;
      this.db.audit('phone.password', { phone: phone.name, accountId: id, given: Boolean(password) });
      return password ? { t: 'password', password } : { t: 'no', code: 'not-found' };
    }
    if (request.t === 'unlink') {
      this.forget(phone);
      this.db.audit('phone.unlinked', { phone: phone.name, by: 'phone' });
      return { t: 'unlinked' };
    }
    return { t: 'no', code: 'invalid' };
  }

  savePhones() {
    this.db.setSecret('phones', this.phones);
  }

  forget(phone) {
    this.phones = this.phones.filter((p) => p !== phone);
    this.savePhones();
    this.changed();
    // The answer still has to leave first.
    setTimeout(() => this.update().catch(() => {}), 500).unref?.();
  }

  /** From the computer: stops at once. Returns the accounts whose passwords should be changed if the phone is lost. */
  async unlink(id) {
    const phone = this.phones.find((p) => p.id === String(id));
    if (!phone) throw new Error('Phone not found.');
    const gone = (this.db.getSecret('phonesGone') || []).filter((p) => p.id !== phone.id);
    // Kept so the phone can be told it was unlinked, should it ask again.
    this.db.setSecret('phonesGone', [...gone, { id: phone.id, key: phone.key }].slice(-MAX_PHONES));
    this.phones = this.phones.filter((p) => p !== phone);
    this.savePhones();
    this.db.audit('phone.unlinked', { phone: phone.name, by: 'computer' });
    await this.update();
    this.changed();
    return { ...this.status(), unlinked: { name: phone.name, accounts: this.accountNames(phone) } };
  }

  accountNames(phone) {
    return this.db.listAccounts().filter((a) => phone.accounts.includes(a.id)).map((a) => ({ id: a.id, email: a.email, provider: providerOf(a) }));
  }

  changed() {
    this.emit('phones:changed', this.status());
  }

  /** For the interface; no keys, no secrets. */
  status() {
    const { pairing } = this;
    return {
      listening: Boolean(this.server),
      error: this.error,
      app: this.app,
      phones: this.phones.map((p) => ({ id: p.id, name: p.name, linkedAt: p.linkedAt, lastSync: p.lastSync, accounts: this.accountNames(p) })),
      pairing: pairing && {
        state: pairing.state,
        expiresAt: pairing.expiresAt,
        phone: pairing.phone,
        number: ['number', 'confirmed'].includes(pairing.state) ? pairing.number : '',
        ...(pairing.state === 'waiting' ? { code: pairing.code, square: pairing.square, addresses: this.addresses().length } : {}),
      },
    };
  }
}

function providerOf(account) {
  if (account.authType === 'microsoft') return 'microsoft';
  return account.authType === 'resend' ? 'resend' : 'imap';
}

/** Microsoft accounts travel without tokens: the phone signs in on Microsoft's own page. */
function accountForPhone(a) {
  const provider = providerOf(a);
  return {
    id: a.id,
    projectId: a.projectId,
    email: a.email,
    displayName: a.displayName || '',
    provider,
    username: a.username || '',
    signatureId: a.signatureNew || null,
    imap: a.imapHost ? { host: a.imapHost, port: a.imapPort, secure: a.imapSecure !== false } : null,
    smtp: a.smtpHost ? { host: a.smtpHost, port: a.smtpPort, secure: a.smtpSecure !== false } : null,
    ...(provider === 'imap' ? { password: a.password } : {}),
    ...(provider === 'resend' ? { apiKey: a.apiKey, resendMode: a.resendMode || 'full', allAddresses: Boolean(a.allAddresses) } : {}),
    needsSignIn: provider === 'microsoft',
  };
}

module.exports = { PhoneLink, isLocalAddress, localAddresses, PORT };
