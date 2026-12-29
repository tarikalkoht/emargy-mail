/** The phone's side of the protocol, for tests of electron/phones.cjs. */
const crypto = require('node:crypto');
const net = require('node:net');
const { Channel, b64, commitment, fingerprint, keyPair, linkKeys, normalizeCode, pairKeys, same, unb64 } = require('../../electron/phoneCrypto.cjs');

function connect(port, host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ port, host }, () => resolve(new Channel(socket)));
    socket.once('error', reject);
  });
}

function readSquare(text) {
  const query = new URLSearchParams(text.slice(text.indexOf('?') + 1));
  return { addresses: query.get('a').split(','), port: Number(query.get('p')), secret: unb64(query.get('s'), 16), key: unb64(query.get('k'), 16), code: query.get('c') };
}

/** Up to the point where both screens show the number. */
async function pair({ port, code, square, id = 'phone-device-1', name = 'Galaxy S24 Ultra', spoil }) {
  const channel = await connect(port);
  const keys = keyPair();
  const nonce = crypto.randomBytes(16);
  const commit = commitment(keys.pub, nonce);
  channel.write({ v: 1, t: 'pair', commit: b64(commit) });
  const theirs = await channel.read(5000);
  if (theirs.t === 'no') return { error: theirs.code };
  const computerPub = unb64(theirs.pub, 65);
  if (square && !same(fingerprint(computerPub), square.key)) return { error: 'pair-refused' };
  const sent = spoil ? keyPair() : keys;
  const session = pairKeys({
    shared: sent.agree(computerPub), commit, computerPub, computerNonce: unb64(theirs.nonce, 16), phonePub: sent.pub, phoneNonce: nonce,
    secret: square ? square.secret : Buffer.alloc(0), code: normalizeCode(code || square.code),
  });
  channel.write({ t: 'key', pub: b64(sent.pub), nonce: b64(nonce), proof: b64(session.proof), scanned: Boolean(square) });
  channel.seal({ send: session.toComputer, receive: session.toPhone });
  // A refusal is not sealed: the line is closed right after it.
  let hi;
  try { hi = await channel.read(5000); } catch { return { error: 'pair-refused' }; }
  channel.write({ t: 'hi', name, id });
  return { channel, number: session.number, link: session.link, computer: hi.name, id };
}

/** One later connection. */
async function link({ port, id, key, tamper }) {
  const channel = await connect(port);
  const keys = keyPair();
  const nonce = crypto.randomBytes(16);
  channel.write({ v: 1, t: 'link', id, pub: b64(keys.pub), nonce: b64(nonce) });
  const theirs = await channel.read(5000);
  const computerPub = unb64(theirs.pub, 65);
  const session = linkKeys({ shared: keys.agree(computerPub), link: key, id, phonePub: keys.pub, phoneNonce: nonce, computerPub, computerNonce: unb64(theirs.nonce, 16) });
  channel.seal({ send: session.toComputer, receive: session.toPhone });
  if (tamper) {
    const write = channel.socket.write.bind(channel.socket);
    channel.socket.write = (bytes) => write(tamper(Buffer.from(bytes)));
  }
  return { channel, ask: (message) => { channel.write(message); return channel.read(5000); } };
}

module.exports = { connect, readSquare, pair, link };
