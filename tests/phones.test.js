import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import dgram from 'node:dgram';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createComputer } = require('./helpers/phone-computer.cjs');
const phone = require('./helpers/phone.cjs');
const { isLocalAddress, localAddresses } = require('../electron/phones.cjs');
const { CODE_LETTERS, b64, findMark } = require('../electron/phoneCrypto.cjs');
const { markId } = require('../electron/phoneItems.cjs');
const { qrMatrix } = require('../electron/qr.cjs');
const { tipIsDue } = await import('../src/lib/phoneTip.js');
const translations = await import('../src/i18n.js');

let computer;
afterEach(async () => { await computer?.close(); computer = null; });

const until = async (check) => {
  for (let i = 0; i < 200; i += 1) { if (check()) return; await new Promise((r) => { setTimeout(r, 10); }); }
  throw new Error('Never happened.');
};

async function open(options) {
  computer = createComputer(options);
  const status = await computer.phones.startPairing();
  return { ...computer, status, port: computer.phones.port, square: phone.readSquare(computer.phones.pairing.qr) };
}

async function linked(accountIds, prepare) {
  const c = await open();
  const more = prepare?.(c) || [];
  const p = await phone.pair({ port: c.port, square: c.square });
  await until(() => c.phones.pairing.state === 'number');
  p.channel.write({ t: 'same', ok: true });
  c.phones.confirmPairing(true);
  const { preview } = await p.channel.read(5000);
  p.channel.write({ t: 'import', accountIds: [...(accountIds || [c.ids.office, c.ids.ms]), ...more], texts: true, rules: true });
  const moved = await p.channel.read(5000);
  p.channel.write({ t: 'done' });
  await until(() => c.phones.pairing.state === 'done');
  await c.phones.cancelPairing();
  return { ...c, preview, moved, key: p.link, id: p.id, number: p.number };
}

const session = (c, extra) => phone.link({ port: c.phones.port, id: c.id, key: c.key, ...extra });

describe('pairing a phone', () => {
  it('listens only while pairing or linked, and only for this network', async () => {
    const c = await open();
    expect(c.status.listening).toBe(true);
    expect(c.status.pairing.code).toMatch(new RegExp(`^[${CODE_LETTERS}]{8}$`));
    expect(JSON.stringify(c.status)).not.toContain(b64(c.phones.pairing.secret));
    expect((await c.phones.cancelPairing()).listening).toBe(false);
    for (const ip of ['192.168.1.4', '10.0.0.8', '172.20.1.1', '::ffff:192.168.1.4', 'fe80::1', 'fd00::2']) expect(isLocalAddress(ip)).toBe(true);
    for (const ip of ['8.8.8.8', '172.32.0.1', '100.64.0.1', '2001:db8::1', '', 'x']) expect(isLocalAddress(ip)).toBe(false);
    expect(localAddresses({
      'vEthernet (WSL)': [{ family: 'IPv4', address: '172.20.0.1' }], 'Wi-Fi': [{ family: 'IPv4', address: '192.168.1.20' }], wan: [{ family: 'IPv4', address: '8.8.8.8' }],
    })).toEqual(['192.168.1.20', '172.20.0.1']);
  });

  it('moves the chosen accounts and texts after both people confirm, and never a Microsoft token', async () => {
    const c = await linked();
    expect(c.number).toMatch(/^\d{4}$/);
    expect(c.preview).toMatchObject({ projects: 2, signatures: 1, templates: 1, rules: 1, reminders: 1 });
    expect(c.preview.accounts.find((a) => a.email.includes('outlook'))).toMatchObject({ provider: 'microsoft', needsSignIn: true });
    expect(c.moved.accounts.map((a) => a.email).sort()).toEqual(['office@example.com', 'sami@outlook.example']);
    expect(c.moved.accounts.find((a) => a.id === c.ids.office)).toMatchObject({ password: 'pa$$ وورد', imap: { host: 'imap.example.com', port: 993 }, signatureId: c.ids.signature });
    expect(JSON.stringify(c.moved)).not.toMatch(/TOKEN|not-for-the-phone/);
    expect(JSON.stringify(c.preview)).not.toContain('pa$$');
    expect(c.moved.items.reminder[0].data).toMatchObject({ root: '<root@example.com>', kind: 'followup' });
    expect(c.moved.items.contact[0].data).toMatchObject({ email: 'laila@example.com', note: 'VIP' });
    expect(c.phones.status()).toMatchObject({ listening: true, pairing: null, phones: [{ name: 'Galaxy S24 Ultra' }] });
  });

  it('keeps keys and passwords out of the log, the events and the database file', async () => {
    const c = await linked();
    c.db.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const open = JSON.stringify([c.db.listAudit(), c.events, c.phones.status()]);
    const disk = fs.readFileSync(c.file).toString('latin1');
    for (const secret of [c.key.toString('base64'), b64(c.key), 'pa$$']) { expect(open).not.toContain(secret); expect(disk).not.toContain(secret); }
  });

  it('works with the typed letters, in any case and spacing', async () => {
    const c = await open();
    const { code } = c.status.pairing;
    const p = await phone.pair({ port: c.port, code: `${code.slice(0, 4).toLowerCase()} - ${code.slice(4)}` });
    await until(() => c.phones.pairing.state === 'number');
    expect(c.phones.status().pairing.number).toBe(p.number);
    p.channel.close();
    await until(() => c.phones.pairing.state === 'stopped');
  });

  it('refuses a wrong code, and stops after five', async () => {
    const c = await open();
    for (let i = 0; i < 5; i += 1) expect((await phone.pair({ port: c.port, code: 'AAAAAAAA' })).error).toBe('pair-refused');
    expect(c.phones.pairing.state).toBe('stopped');
    expect((await phone.pair({ port: c.port, square: c.square })).error).toBe('pair-refused');
    expect(c.phones.phones).toHaveLength(0);
  });

  it('refuses a key that does not fit the promise made before', async () => {
    const c = await open();
    expect((await phone.pair({ port: c.port, square: c.square, spoil: true })).error).toBe('pair-refused');
  });

  it('refuses a code that ended, and a code used before', async () => {
    const c = await open({ codeMs: 60 });
    await until(() => c.phones.pairing.state === 'expired');
    expect((await phone.pair({ port: c.port, square: c.square })).error).toBe('pair-expired');
    c.phones.codeMs = 60_000;
    await c.phones.startPairing();
    const square = phone.readSquare(c.phones.pairing.qr);
    const first = await phone.pair({ port: c.port, square });
    expect(first.number).toBeTruthy();
    expect((await phone.pair({ port: c.port, square })).error).toBe('pair-refused');
    first.channel.close();
  });

  it.each([[true, false], [false, true]])('moves nothing unless both say yes (phone %s, computer %s)', async (onPhone, onComputer) => {
    const c = await open();
    const p = await phone.pair({ port: c.port, square: c.square });
    await until(() => c.phones.pairing.state === 'number');
    p.channel.write({ t: 'same', ok: onPhone });
    c.phones.confirmPairing(onComputer);
    expect(await p.channel.read(5000)).toEqual({ t: 'same', ok: false });
    expect(c.phones.pairing.state).toBe('stopped');
    expect(c.phones.phones).toHaveLength(0);
  });

  it('answers a search on the network without the code', async () => {
    const c = await open();
    const udp = dgram.createSocket('udp4');
    const answer = await new Promise((resolve) => {
      udp.on('message', (bytes) => resolve(bytes.toString()));
      udp.send(JSON.stringify({ emargy: 1, find: 'pair' }), c.phones.udp.address().port, '127.0.0.1');
    });
    udp.close();
    expect(JSON.parse(answer)).toEqual({ emargy: 1, port: c.port });
  });
});

describe('a linked phone', () => {
  it('gets what changed here and brings its own changes', async () => {
    const c = await linked();
    c.db.setSecret('templates', [...c.db.getSecret('templates'), { id: 'template-2', name: 'New', subject: '', html: '<p>x</p>' }]);
    const s = await session(c);
    const list = await s.ask({ t: 'list', kinds: ['template', 'project', 'nonsense'] });
    expect(Object.keys(list.kinds)).toEqual(['template', 'project']);
    expect(list.kinds.template.map(([id]) => id).sort()).toEqual(['template-1', 'template-2']);
    const got = await s.ask({ t: 'get', want: { template: ['template-2'] } });
    expect(got.items.template[0].data.name).toBe('New');
    const put = await s.ask({
      t: 'put',
      items: {
        template: [{ id: 'template-1', updatedAt: 1, deleted: true, data: {} }],
        project: [{ id: 'from-phone', updatedAt: 1, deleted: false, data: { name: 'Phone project', color: '#123456' } }, { id: c.ids.work, updatedAt: 1, deleted: true, data: {} }],
      },
    });
    expect(put.times.template['template-1']).toBeGreaterThan(list.now - 1);
    // Refused: the project still has accounts, so the phone takes it back.
    expect(put.times.project[c.ids.work]).toBe(0);
    expect(c.db.getSecret('templates').map((t) => t.id)).toEqual(['template-2']);
    expect(c.db.listProjects().map((p) => p.id)).toEqual(expect.arrayContaining(['from-phone', c.ids.work]));
    expect(c.events.some(([name]) => name === 'mail:changed')).toBe(true);
    expect((await s.ask({ t: 'list', kinds: ['template'] })).kinds.template.find(([id]) => id === 'template-1')[2]).toBe(true);
    s.channel.close();
  });

  it('gives passwords only of its own accounts', async () => {
    const c = await linked();
    const s = await session(c);
    expect(await s.ask({ t: 'password', accountId: c.ids.office })).toEqual({ t: 'password', password: 'pa$$ وورد' });
    expect((await s.ask({ t: 'password', accountId: c.ids.hidden })).code).toBe('not-found');
    expect((await s.ask({ t: 'password', accountId: c.ids.ms })).code).toBe('not-found');
    s.channel.close();
  });

  it('is cut off by a changed, repeated or foreign message', async () => {
    const c = await linked();
    const changed = await session(c, { tamper: (bytes) => { bytes[bytes.length - 20] ^= 1; return bytes; } });
    await expect(changed.ask({ t: 'list', kinds: ['template'] })).rejects.toThrow();
    const twice = await session(c, { tamper: (bytes) => Buffer.concat([bytes, bytes]) });
    await twice.ask({ t: 'list', kinds: ['template'] });
    await expect(twice.channel.read(3000)).rejects.toThrow('closed');
    const stranger = await phone.link({ port: c.phones.port, id: c.id, key: Buffer.alloc(32) });
    await expect(stranger.ask({ t: 'list', kinds: ['template'] })).rejects.toThrow();
    const unknown = await phone.link({ port: c.phones.port, id: 'someone-else', key: c.key });
    await expect(unknown.ask({ t: 'list', kinds: ['template'] })).rejects.toThrow();
    const huge = await phone.connect(c.phones.port);
    huge.socket.write(Buffer.from([0x7f, 0xff, 0xff, 0xff, 1]));
    await expect(huge.read(3000)).rejects.toThrow();
  });

  it('finds this computer again without names, and proves the answer', async () => {
    const c = await linked();
    const nonce = Buffer.alloc(16, 7);
    const ask = (mark) => new Promise((resolve) => {
      const udp = dgram.createSocket('udp4');
      const stop = (value) => { clearTimeout(timer); udp.close(); resolve(value); };
      const timer = setTimeout(() => stop(null), 300);
      udp.on('message', (bytes) => stop(JSON.parse(bytes)));
      udp.send(JSON.stringify({ emargy: 1, find: 'link', nonce: b64(nonce), mark: b64(mark) }), c.phones.udp.address().port, '127.0.0.1');
    });
    expect(await ask(findMark(c.key, nonce, 'phone'))).toEqual({ emargy: 1, port: c.phones.port, mark: b64(findMark(c.key, nonce, 'computer', c.phones.port)) });
    expect(await ask(findMark(Buffer.alloc(32), nonce, 'phone'))).toBeNull();
  });

  it('is unlinked from here at once, with the accounts whose passwords to change', async () => {
    const c = await linked();
    const s = await session(c);
    await s.ask({ t: 'list', kinds: ['template'] });
    const result = await c.phones.unlink(c.id);
    expect(result.unlinked.accounts.map((a) => a.email).sort()).toEqual(['office@example.com', 'sami@outlook.example']);
    expect(result.listening).toBe(false);
    await expect(s.ask({ t: 'password', accountId: c.ids.office })).rejects.toThrow();
    await c.phones.startPairing();
    const again = await session(c);
    expect(await again.ask({ t: 'password', accountId: c.ids.office })).toEqual({ t: 'unlinked' });
  });

  it('can unlink itself', async () => {
    const c = await linked();
    const s = await session(c);
    expect(await s.ask({ t: 'unlink' })).toEqual({ t: 'unlinked' });
    await until(() => !c.phones.status().listening);
    expect(c.phones.phones).toHaveLength(0);
  });

  it('limits how often one address may connect', async () => {
    const c = await linked();
    let refused = 0;
    for (let i = 0; i < 45; i += 1) {
      const channel = await phone.connect(c.phones.port).catch(() => null);
      if (!channel) { refused += 1; continue; }
      channel.write({ v: 1, t: 'link', id: 'x', pub: '', nonce: '' });
      await channel.read(1000).catch(() => {});
      channel.close();
    }
    expect(refused + c.phones.recent.get([...c.phones.recent.keys()][0]).length).toBeGreaterThan(40);
    expect(c.phones.tooMany([...c.phones.recent.keys()][0])).toBe(true);
  });
});

describe('the state of Resend messages', () => {
  const mail = (uid, remoteId, extra) => ({
    uid, remoteId, projectId: 'p', subject: `Letter ${uid}`, from: 'a@b.example', fromAddress: 'a@b.example', to: 'hello@brand.example', cc: '',
    messageId: `<${uid}@b.example>`, dateValue: Date.now() - uid * 1000, read: false, flagged: false, preview: '', ...extra,
  });
  const id = (remote) => markId('hello@brand.example', remote);
  let shop;
  let folders;
  const prepare = ({ db, ids }) => {
    shop = db.createAccount({ projectId: ids.work, email: 'Hello@brand.example', provider: 'resend', authType: 'resend', apiKey: 're_key', resendMode: 'full' });
    folders = Object.fromEntries(['inbox', 'sent', 'archive', 'junk', 'trash'].map((role) => [role, db.upsertFolder(shop, role, role, role)]));
    db.insertMessages(folders.inbox, [mail(1, 'in:read', { read: true }), mail(2, 'in:new'), mail(3, 'in:star', { read: true, flagged: true })]);
    db.insertMessages(folders.sent, [mail(1, 'sent:s', { read: true })]);
    db.moveLocal(db.sorted.find((m) => m.remoteId === 'in:star').id, folders.archive.id);
    db.forgetRemote(shop, 'in:gone');
    return [shop];
  };
  const here = (c, remote) => c.db.sorted.find((m) => m.remoteId === remote);

  it('goes along when pairing, only where there is something to tell', async () => {
    const c = await linked(undefined, prepare);
    expect(c.moved.items.mark.map((m) => [m.id, m.data.seen, m.data.flagged, m.data.role]).sort()).toEqual([
      [id('in:read'), true, false, 'inbox'], [id('in:star'), true, true, 'archive'], [id('in:gone'), true, false, 'gone'],
    ].sort());
    expect(c.moved.items.mark[0].data.account).toBe('hello@brand.example');
  });

  it('is not shown to a phone without that account', async () => {
    const c = await linked(undefined, (x) => { prepare(x); return []; });
    expect(c.moved.items.mark).toEqual([]);
    const s = await session(c);
    expect((await s.ask({ t: 'list', kinds: ['mark'] })).kinds.mark).toEqual([]);
    const put = await s.ask({ t: 'put', items: { mark: [{ id: id('in:new'), data: { account: 'hello@brand.example', remote: 'in:new', seen: true, flagged: false, role: 'inbox' } }] } });
    expect(put.times.mark[id('in:new')]).toBe(0);
    expect(here(c, 'in:new').read).toBe(false);
    s.channel.close();
  });

  it('is taken over from the phone, also for messages that come later', async () => {
    const c = await linked(undefined, prepare);
    const s = await session(c);
    const put = (remote, seen, flagged, role, itemId = id(remote)) => s.ask({ t: 'put', items: { mark: [{ id: itemId, updatedAt: 1, data: { account: 'hello@brand.example', remote, seen, flagged, role } }] } })
      .then((answer) => answer.times.mark[itemId]);
    expect(await put('in:new', true, true, 'trash')).toBeGreaterThan(0);
    expect(here(c, 'in:new')).toMatchObject({ read: true, flagged: true, folderRole: 'trash' });
    // Back to how it came: still told, or the phone would never learn it.
    expect(await put('in:read', false, false, 'inbox')).toBeGreaterThan(0);
    expect(here(c, 'in:read').read).toBe(false);
    expect(await put('in:star', true, false, 'gone')).toBeGreaterThan(0);
    expect(here(c, 'in:star')).toBeUndefined();
    expect(c.db.knownRemoteIds(shop).has('in:star')).toBe(true);
    // Deleted for good stays deleted.
    expect(await put('in:gone', false, false, 'inbox')).toBe(0);
    expect(await put('in:x', true, false, 'inbox', 'some-other-id')).toBe(0);
    expect(await put('in:later', true, false, 'archive')).toBeGreaterThan(0);
    const list = (await s.ask({ t: 'list', kinds: ['mark'] })).kinds.mark;
    expect(list.map(([item]) => item)).toEqual(expect.arrayContaining(['in:new', 'in:read', 'in:star', 'in:gone', 'in:later'].map(id)));
    expect(list.some(([, , deleted]) => deleted)).toBe(false);
    expect(c.db.takeRemoteMarks(c.db.insertMessages(folders.inbox, [mail(9, 'in:later'), mail(10, 'in:plain')])).map((m) => [m.remoteId, m.read, m.folderRole])).toEqual([['in:later', true, 'archive'], ['in:plain', false, 'inbox']]);
    // Nothing changed by that: the phone has nothing to fetch.
    expect((await s.ask({ t: 'list', kinds: ['mark'] })).kinds.mark.sort()).toEqual(list.sort());
    c.db.setSeen(here(c, 'in:plain').id, true);
    expect((await s.ask({ t: 'get', want: { mark: [id('in:plain')] } })).items.mark).toEqual([]);
    expect((await s.ask({ t: 'list', kinds: ['mark'] })).kinds.mark.map(([item]) => item)).toContain(id('in:plain'));
    s.channel.close();
  });
});

describe('the word about the Android app', () => {
  const day = 24 * 60 * 60_000;
  const now = 100 * day;
  const status = { app: { square: {} }, phones: [] };

  it('comes once, after three days, and only while no phone is paired', () => {
    expect(tipIsDue({ status, saved: String(now - 3 * day), now })).toBe(true);
    expect(tipIsDue({ status, saved: String(now - 2 * day), now })).toBe(false);
    expect(tipIsDue({ status, saved: null, now })).toBe(false);
    expect(tipIsDue({ status, saved: 'done', now })).toBe(false);
    expect(tipIsDue({ status: { ...status, phones: [{}] }, saved: '1', now })).toBe(false);
  });

  it('says nothing while there is no address to download it from', async () => {
    const c = await open({ app: '' });
    expect(c.phones.status().app).toBe(null);
    expect(tipIsDue({ status: c.phones.status(), saved: '1', now })).toBe(false);
    await c.close();
    const later = await open({ app: 'https://play.google.com/store/apps/details?id=com.emargy.mail' });
    expect(later.phones.status().app.square.path).toMatch(/^M/);
  });
});

describe('the square', () => {
  it('has the three corners and grows with the text', () => {
    const small = qrMatrix('hello');
    expect(small).toHaveLength(21);
    const row = (r, from) => small[r].slice(from, from + 7).map(Number).join('');
    expect([row(0, 0), row(1, 0), row(0, 14), row(14, 0)]).toEqual(['1111111', '1000001', '1111111', '1111111']);
    expect(qrMatrix('x'.repeat(200)).length).toBeGreaterThan(45);
    expect(() => qrMatrix('x'.repeat(400))).toThrow();
  });

  it('stays the drawing that a real reader (ZXing) has read', () => {
    const text = 'emargy-pair:1?a=192.168.1.20&p=47814&s=AAAAAAAAAAAAAAAAAAAAAA&k=BBBBBBBBBBBBBBBBBBBBBB&c=K7QM3XPA';
    const bits = qrMatrix(text).map((row) => Array.from(row).map(Number).join('')).join('');
    expect(createHash('sha256').update(bits).digest('hex')).toBe('7e513244b55fd09ac9a800a074e85d176129725f270753834498522942721191');
  });

  it('has every text in both languages', () => {
    const { en, ar } = translations.translations || translations.default || translations;
    for (const key of Object.keys(en).filter((k) => /^(pair|unlink|linkedPhones|noPhones|phoneSynced)/.test(k))) expect(ar[key], key).toBeTruthy();
  });
});
