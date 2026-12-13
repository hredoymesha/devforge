const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../lib/encexport.js');

const PASS = 'correct horse battery';
const bytes = (s) => new TextEncoder().encode(s);
const text = (b) => new TextDecoder().decode(b);
const secret = 'PLAINTEXT-MARKER-7f3a: the page said hello';

test('a file opens with the passphrase it was sealed with, and gives back the same bytes', async () => {
  const sealed = await E.encrypt(bytes(secret), PASS);
  assert.equal(text(await E.decrypt(sealed, PASS)), secret);
});

test('the sealed file does not show the plaintext, and two seals of the same bytes differ', async () => {
  const a = await E.encrypt(bytes(secret), PASS);
  const b = await E.encrypt(bytes(secret), PASS);
  assert.ok(!a.includes('PLAINTEXT-MARKER'));
  assert.notEqual(a, b, 'a new salt and IV each time');
  const h = JSON.parse(a);
  assert.equal(h.format, E.FORMAT);
  assert.equal(h.kdf.iterations, E.ITERATIONS);
});

test('a wrong passphrase gives one clear message and no output', async () => {
  const sealed = await E.encrypt(bytes(secret), PASS);
  await assert.rejects(E.decrypt(sealed, 'a different passphrase'), (e) => {
    assert.equal(e.message, E.WRONG);
    return true;
  });
});

test('editing the header or the data makes the file fail to open', async () => {
  const sealed = await E.encrypt(bytes(secret), PASS);
  const h = JSON.parse(sealed);
  const edited = { ...h, created: '2030-01-01T00:00:00.000Z' };
  await assert.rejects(E.decrypt(JSON.stringify(edited), PASS), new RegExp(E.WRONG.slice(0, 20)));
  const bytesOf = Buffer.from(h.data, 'base64');
  bytesOf[0] ^= 1;
  await assert.rejects(E.decrypt(JSON.stringify({ ...h, data: bytesOf.toString('base64') }), PASS), new RegExp(E.WRONG.slice(0, 20)));
});

test('a passphrase shorter than the minimum is refused before anything is sealed', async () => {
  await assert.rejects(E.encrypt(bytes(secret), 'short'), new RegExp('at least ' + E.MIN_PASSPHRASE));
});

test('a file that is not an export is refused, with a plain message', async () => {
  await assert.rejects(E.decrypt('{"hello":1}', PASS), /not a DevForge encrypted export/);
  await assert.rejects(E.decrypt('not json', PASS), /not a DevForge encrypted export/);
  const sealed = JSON.parse(await E.encrypt(bytes(secret), PASS));
  await assert.rejects(E.decrypt(JSON.stringify({ ...sealed, version: 9 }), PASS), /version 9/);
});

test('a file that asks for an unusual number of key rounds is not opened', async () => {
  const sealed = JSON.parse(await E.encrypt(bytes(secret), PASS));
  sealed.kdf.iterations = 5e9;
  await assert.rejects(E.decrypt(JSON.stringify(sealed), PASS), /unusual number/);
});

test('damaged base64 and wrong lengths are reported as damage', async () => {
  const sealed = JSON.parse(await E.encrypt(bytes(secret), PASS));
  await assert.rejects(E.decrypt(JSON.stringify({ ...sealed, data: 'not base64!' }), PASS), /damaged/);
  await assert.rejects(E.decrypt(JSON.stringify({ ...sealed, cipher: { ...sealed.cipher, iv: 'AAAA' } }), PASS), /damaged/);
});

test('the decrypted copy is named without the encrypted extension', () => {
  assert.equal(E.plainName('part-promo.zip.devforge-enc'), 'part-promo.zip');
  assert.equal(E.plainName('x.json.devforge-enc'), 'x.json');
  assert.equal(E.plainName(''), 'export');
});

/* ---------- sealed with the Owner key (version 2) ---------- */

const O = require('../lib/owner.js');
const OWNER_PASS = 'blue kettle under the stairs';

test('a file sealed with the Owner key opens with the Owner passphrase, offline, and only with it', async () => {
  const made = await O.createVault(OWNER_PASS);
  const sealed = await E.encryptWithOwner(bytes(secret), made.exportBase, made.vault);
  assert.equal(text(await E.decrypt(sealed, OWNER_PASS)), secret);
  await assert.rejects(E.decrypt(sealed, OWNER_PASS + ' '), (e) => e.message === E.WRONG);
  assert.equal(E.sealedWith(sealed), 'owner');
  assert.equal(E.sealedWith(await E.encrypt(bytes(secret), PASS)), 'passphrase');
  assert.equal(E.sealedWith('not json'), 'passphrase');
});

test('the Owner-sealed file holds no plaintext and no Owner verifier, and each file gets its own key salt', async () => {
  const made = await O.createVault(OWNER_PASS);
  const a = await E.encryptWithOwner(bytes(secret), made.exportBase, made.vault);
  const b = await E.encryptWithOwner(bytes(secret), made.exportBase, made.vault);
  assert.ok(!a.includes('PLAINTEXT-MARKER') && !a.includes(made.vault.verifier));
  const ha = JSON.parse(a), hb = JSON.parse(b);
  assert.equal(ha.version, E.OWNER_VERSION);
  assert.equal(ha.kdf.salt, made.vault.salt);
  assert.equal(ha.kdf.iterations, made.vault.iterations);
  assert.notEqual(ha.hkdf.salt, hb.hkdf.salt);
  assert.notEqual(ha.cipher.iv, hb.cipher.iv);
});

test('unlocking again gives a key that seals files the same passphrase opens', async () => {
  const made = await O.createVault(OWNER_PASS);
  const again = await O.unlockKeys(OWNER_PASS, made.vault);
  const sealed = await E.encryptWithOwner(bytes(secret), again.exportBase, made.vault);
  assert.equal(text(await E.decrypt(sealed, OWNER_PASS)), secret);
  await assert.rejects(O.unlockKeys('not the owner passphrase', made.vault), /not correct/);
});

test('after a passphrase change, older files still need the passphrase they were sealed under', async () => {
  const first = await O.createVault(OWNER_PASS);
  const old = await E.encryptWithOwner(bytes(secret), first.exportBase, first.vault);
  const second = await O.createVault('a completely new passphrase');
  const fresh = await E.encryptWithOwner(bytes(secret), second.exportBase, second.vault);
  assert.equal(text(await E.decrypt(old, OWNER_PASS)), secret);
  await assert.rejects(E.decrypt(old, 'a completely new passphrase'), (e) => e.message === E.WRONG);
  assert.equal(text(await E.decrypt(fresh, 'a completely new passphrase')), secret);
});

test('changing any header field of an Owner-sealed file stops it opening', async () => {
  const made = await O.createVault(OWNER_PASS);
  const h = JSON.parse(await E.encryptWithOwner(bytes(secret), made.exportBase, made.vault));
  const method = /key method this tool does not support/;
  const wrong = new RegExp(E.WRONG.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const edits = [
    [(x) => (x.created = '2020-01-01T00:00:00.000Z'), wrong],
    [(x) => (x.kdf.iterations = 700000), wrong],
    [(x) => (x.kdf.part = 'first-32'), method],
    [(x) => (x.kdf.bits = 256), method],
    [(x) => (x.hkdf.info = 'something else'), method],
    [(x) => (x.hkdf.salt = Buffer.alloc(16, 1).toString('base64')), wrong],
    [(x) => (x.cipher.iv = Buffer.alloc(12, 2).toString('base64')), wrong],
    [(x) => (x.version = 1), wrong],
    [(x) => delete x.hkdf, method],
  ];
  for (const [edit, why] of edits) {
    const copy = JSON.parse(JSON.stringify(h));
    edit(copy);
    await assert.rejects(E.decrypt(JSON.stringify(copy), OWNER_PASS), why, String(edit));
  }
});

test('the export key is not the vault key: a file cannot be opened as a vault record', async () => {
  const made = await O.createVault(OWNER_PASS);
  const h = JSON.parse(await E.encryptWithOwner(bytes(JSON.stringify({ a: 1 })), made.exportBase, made.vault));
  await assert.rejects(O.open(made.key, { v: 1, iv: h.cipher.iv, ct: h.data }), O.OwnerAuthError);
});

test('sealing with the Owner key needs Owner mode unlocked and a sound Owner record', async () => {
  const made = await O.createVault(OWNER_PASS);
  await assert.rejects(E.encryptWithOwner(bytes(secret), null, made.vault), /locked/);
  await assert.rejects(E.encryptWithOwner(bytes(secret), made.exportBase, { ...made.vault, iterations: 1000 }), /not in a form/);
  await assert.rejects(E.encryptWithOwner(bytes(secret), made.exportBase, { ...made.vault, salt: 'AAAA' }), /not in a form/);
  await assert.rejects(E.encryptWithOwner(bytes(secret), made.exportBase, null), /not in a form/);
});
