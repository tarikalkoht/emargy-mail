/**
 * The secure line between this computer and a phone. The protocol is written down in
 * docs/phone-link.md; the phone's side (Kotlin) must stay in step with it.
 *
 * Only Node's own crypto: P-256 key agreement, HKDF/HMAC-SHA256, AES-256-GCM.
 */
const crypto = require('node:crypto');

const PLAIN_LIMIT = 8 * 1024;
const SEALED_LIMIT = 32 * 1024 * 1024;
// No 0/O, 1/I/L, 2/Z, 5/S, 8/B, U/V: easy to read aloud and to type.
const CODE_LETTERS = '34679ACDEFGHJKMNPQRTWXY';

const b64 = (bytes) => Buffer.from(bytes).toString('base64url');

/** Strict: exactly `length` bytes or an error. */
function unb64(text, length) {
  const bytes = Buffer.from(String(text ?? ''), 'base64url');
  if (bytes.length !== length) throw new Error('Wrong length.');
  return bytes;
}

/** Fields with their lengths, so two different lists can never give the same bytes. */
function pack(...fields) {
  return Buffer.concat(fields.flatMap((field) => {
    const bytes = Buffer.isBuffer(field) ? field : Buffer.from(String(field), 'utf8');
    const length = Buffer.alloc(2);
    length.writeUInt16BE(bytes.length);
    return [length, bytes];
  }));
}

const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest();
const hmac = (key, bytes) => crypto.createHmac('sha256', key).update(bytes).digest();
const hkdf = (secret, salt, info, length = 32) => Buffer.from(crypto.hkdfSync('sha256', secret, salt, info, length));
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(a, b);

function keyPair() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { pub: ecdh.getPublicKey(), agree: (other) => ecdh.computeSecret(other) };
}

function newCode() {
  return Array.from({ length: 8 }, () => CODE_LETTERS[crypto.randomInt(CODE_LETTERS.length)]).join('');
}

const normalizeCode = (code) => String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

const commitment = (pub, nonce) => sha256(pack('emargy-commit-1', pub, nonce));
const fingerprint = (pub) => sha256(pack('emargy-key-1', pub)).subarray(0, 16);

/**
 * Keys of a pairing. `secret` is the QR code's one-time secret, or empty when the code was typed.
 * The four digits depend on both keys and both random values: neither side can steer them.
 */
function pairKeys({ shared, commit, computerPub, computerNonce, phonePub, phoneNonce, secret, code }) {
  const transcript = sha256(pack('emargy-pair-1', commit, computerPub, computerNonce, phonePub, phoneNonce));
  const proof = hmac(hkdf(shared, transcript, 'proof'), pack(secret, code));
  const base = hkdf(Buffer.concat([shared, pack(secret, code)]), transcript, 'base');
  const number = hkdf(base, transcript, 'number', 4).readUInt32BE() % 10000;
  return {
    proof,
    number: String(number).padStart(4, '0'),
    toComputer: hkdf(base, transcript, 'phone to computer'),
    toPhone: hkdf(base, transcript, 'computer to phone'),
    link: hkdf(base, transcript, 'link'),
  };
}

/** Keys of one later connection: the long-term key plus a fresh key agreement. */
function linkKeys({ shared, link, id, phonePub, phoneNonce, computerPub, computerNonce }) {
  const transcript = sha256(pack('emargy-link-1', id, phonePub, phoneNonce, computerPub, computerNonce));
  const base = hkdf(Buffer.concat([shared, link]), transcript, 'base');
  return { toComputer: hkdf(base, transcript, 'phone to computer'), toPhone: hkdf(base, transcript, 'computer to phone') };
}

/** Answers "is my computer here?" on the network without naming the computer or the phone. */
const findMark = (link, nonce, role, port = 0) => hmac(hkdf(link, Buffer.alloc(0), 'find'), pack(role, nonce, port)).subarray(0, 16);

/**
 * Messages over one socket: a 4-byte length, then JSON; once `seal` was called every message is
 * AES-256-GCM with a counter that must rise by exactly one, so nothing can be repeated, dropped
 * or reordered.
 */
class Channel {
  constructor(socket) {
    this.socket = socket;
    this.buffer = [];
    this.size = 0;
    this.keys = null;
    this.waiting = null;
    this.failure = null;
    socket.on('data', (chunk) => {
      this.buffer.push(chunk);
      this.size += chunk.length;
      if (this.size > this.limit() + 4 + SLACK) { this.fail(new Error('Message too large.')); return; }
      this.pump();
    });
    socket.on('error', (error) => this.fail(error));
    socket.on('close', () => this.fail(new Error('Connection closed.')));
  }

  limit() {
    return this.keys ? SEALED_LIMIT : PLAIN_LIMIT;
  }

  seal({ send, receive }) {
    this.keys = { send, receive, sent: 0n, received: 0n };
  }

  fail(error) {
    this.failure ||= error;
    const waiting = this.waiting;
    this.waiting = null;
    if (waiting) { clearTimeout(waiting.timer); waiting.reject(this.failure); }
    this.socket.destroy();
  }

  take() {
    if (this.size < 4) return null;
    if (this.buffer.length > 1 && this.buffer[0].length < 4) this.buffer = [Buffer.concat(this.buffer)];
    const length = this.buffer[0].readUInt32BE();
    if (length > this.limit()) throw new Error('Message too large.');
    if (this.size < 4 + length) return null;
    const all = this.buffer.length > 1 ? Buffer.concat(this.buffer) : this.buffer[0];
    const rest = all.subarray(4 + length);
    this.buffer = rest.length ? [rest] : [];
    this.size = rest.length;
    return all.subarray(4, 4 + length);
  }

  pump() {
    if (!this.waiting) return;
    try {
      const frame = this.take();
      if (!frame) return;
      const message = JSON.parse((this.keys ? this.open(frame) : frame).toString('utf8'));
      if (!message || typeof message !== 'object' || Array.isArray(message)) throw new Error('Not a message.');
      const waiting = this.waiting;
      this.waiting = null;
      clearTimeout(waiting.timer);
      waiting.resolve(message);
    } catch {
      this.fail(new Error('The message could not be read.'));
    }
  }

  open(frame) {
    const { receive, received } = this.keys;
    if (frame.length < 24 || frame.readBigUInt64BE() !== received) throw new Error('Out of order.');
    const decipher = crypto.createDecipheriv('aes-256-gcm', receive, nonceOf(received), { authTagLength: 16 });
    decipher.setAAD(frame.subarray(0, 8));
    decipher.setAuthTag(frame.subarray(frame.length - 16));
    const plain = Buffer.concat([decipher.update(frame.subarray(8, frame.length - 16)), decipher.final()]);
    this.keys.received += 1n;
    return plain;
  }

  read(timeoutMs) {
    if (this.failure) return Promise.reject(this.failure);
    if (this.waiting) return Promise.reject(new Error('Already reading.'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new Error('Timed out.')), timeoutMs);
      this.waiting = { resolve, reject, timer };
      this.pump();
    });
  }

  write(message) {
    if (this.failure) return;
    let body = Buffer.from(JSON.stringify(message), 'utf8');
    if (this.keys) {
      const counter = Buffer.alloc(8);
      counter.writeBigUInt64BE(this.keys.sent);
      const cipher = crypto.createCipheriv('aes-256-gcm', this.keys.send, nonceOf(this.keys.sent), { authTagLength: 16 });
      cipher.setAAD(counter);
      body = Buffer.concat([counter, cipher.update(body), cipher.final(), cipher.getAuthTag()]);
      this.keys.sent += 1n;
    }
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    this.socket.write(Buffer.concat([length, body]));
  }

  close() {
    this.failure ||= new Error('Connection closed.');
    this.socket.end();
    setTimeout(() => this.socket.destroy(), 2000).unref?.();
  }
}

// What may already be waiting behind the message being read.
const SLACK = 64 * 1024;

function nonceOf(counter) {
  const nonce = Buffer.alloc(12);
  nonce.writeBigUInt64BE(counter, 4);
  return nonce;
}

module.exports = {
  Channel, CODE_LETTERS, b64, commitment, findMark, fingerprint, hkdf, keyPair, linkKeys, newCode, normalizeCode, pairKeys, same, unb64,
};
