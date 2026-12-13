// Encrypted exports. A ZIP is sealed with a key from a passphrase: PBKDF2-SHA256 with a random salt,
// then AES-GCM with a random IV. The header (format, KDF settings, IV, time) is authenticated, so an
// edit to any of it fails to open the file. Opening gives the whole plaintext or an error, never part
// of it. Pure WebCrypto; tools/decrypt.html uses the same code offline.
//
// Version 2 is sealed with the Owner key while Owner mode is unlocked, so no passphrase is typed for the
// export. The Owner passphrase opens it: PBKDF2-SHA256 with the Owner record's salt and rounds gives 64
// bytes (as in lib/owner.js), the last 32 go into HKDF-SHA256 with a random salt per file, and that gives
// the AES-GCM key. The file holds no verifier and no other Owner data.
const DFEncExport = (() => {
  const FORMAT = 'devforge-encrypted-export';
  const VERSION = 1;
  const ITERATIONS = 600000;
  const ITER_MIN = 100000;
  const ITER_MAX = 2000000;
  const MIN_PASSPHRASE = 12;
  const MAX_FILE_CHARS = 400 * 1024 * 1024;
  const WRONG = 'The passphrase is wrong, or the file was changed. Nothing was decrypted.';
  const OWNER_VERSION = 2;
  const OWNER_INFO = 'devforge-export-owner-v2';
  const nodeCrypto = typeof require === 'function' ? (() => { try { return require('node:crypto'); } catch (_) { return null; } })() : null;
  const webcrypto = globalThis.crypto || (nodeCrypto && nodeCrypto.webcrypto);
  const subtle = webcrypto.subtle;
  const enc = new TextEncoder();

  const toB64 = (bytes) => {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 32768) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
    return btoa(bin);
  };
  const fromB64 = (text) => {
    if (typeof text !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) throw new Error('This file is damaged: a value is not base64.');
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  };

  // The header as the authenticated data. The field order is fixed, so both sides build the same bytes.
  const aadOf = (h) => enc.encode(JSON.stringify([FORMAT, VERSION, h.kdf.name, h.kdf.hash, h.kdf.iterations, h.kdf.salt, h.cipher.name, h.cipher.iv, h.created]));

  const aadOwner = (h) =>
    enc.encode(JSON.stringify([FORMAT, OWNER_VERSION, h.kdf.name, h.kdf.hash, h.kdf.iterations, h.kdf.salt, h.kdf.bits, h.kdf.part, h.hkdf.name, h.hkdf.hash, h.hkdf.salt, h.hkdf.info, h.cipher.name, h.cipher.iv, h.created]));
  const fileKey = (base, salt) =>
    subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode(OWNER_INFO) }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  // What the Owner passphrase gives in lib/owner.js: the last 32 of 64 PBKDF2 bytes, as an HKDF key.
  async function ownerBaseFor(passphrase, salt, iterations) {
    const material = await subtle.importKey('raw', enc.encode(String(passphrase).normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
    const bits = new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, material, 512));
    const keyBytes = bits.slice(32);
    bits.fill(0);
    const base = await subtle.importKey('raw', keyBytes, 'HKDF', false, ['deriveKey']);
    keyBytes.fill(0);
    return base;
  }

  async function keyFor(passphrase, salt, iterations) {
    const material = await subtle.importKey('raw', enc.encode(String(passphrase).normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }

  // bytes: the ZIP as a Uint8Array. Returns the file text (JSON).
  async function encrypt(bytes, passphrase) {
    if (String(passphrase).length < MIN_PASSPHRASE) throw new Error('Use a passphrase of at least ' + MIN_PASSPHRASE + ' characters.');
    const salt = webcrypto.getRandomValues(new Uint8Array(16));
    const iv = webcrypto.getRandomValues(new Uint8Array(12));
    const header = {
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: ITERATIONS, salt: toB64(salt) },
      cipher: { name: 'AES-GCM', iv: toB64(iv) },
      created: new Date().toISOString(),
    };
    const key = await keyFor(passphrase, salt, ITERATIONS);
    const data = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aadOf(header), tagLength: 128 }, key, bytes));
    return (
      JSON.stringify(
        {
          format: FORMAT,
          version: VERSION,
          kdf: header.kdf,
          cipher: header.cipher,
          created: header.created,
          data: toB64(data),
          note: 'Open this file with the decrypt page in the DevForge source code: download the source from the DevForge repository (the README says where), unzip it and open tools/decrypt.html. It works offline. Any tool that supports PBKDF2-SHA256 and AES-GCM can open it too.',
        },
        null,
        2
      ) + '\n'
    );
  }

  // Seals with the Owner key. exportBase comes from DFOwner (unlocked); vault is the stored Owner record,
  // of which only the salt and the number of rounds go into the file.
  async function encryptWithOwner(bytes, exportBase, vault) {
    if (!exportBase) throw new Error('Owner mode is locked. Unlock it to seal with the Owner key.');
    if (!vault || typeof vault.salt !== 'string' || fromB64(vault.salt).length !== 16 || !Number.isInteger(vault.iterations) || vault.iterations < ITERATIONS || vault.iterations > ITER_MAX)
      throw new Error('The Owner record is not in a form this version can use.');
    const salt = webcrypto.getRandomValues(new Uint8Array(16));
    const iv = webcrypto.getRandomValues(new Uint8Array(12));
    const header = {
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: vault.iterations, salt: vault.salt, bits: 512, part: 'last-32' },
      hkdf: { name: 'HKDF', hash: 'SHA-256', salt: toB64(salt), info: OWNER_INFO },
      cipher: { name: 'AES-GCM', iv: toB64(iv) },
      created: new Date().toISOString(),
    };
    const key = await fileKey(exportBase, salt);
    const data = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aadOwner(header), tagLength: 128 }, key, bytes));
    return (
      JSON.stringify(
        {
          format: FORMAT,
          version: OWNER_VERSION,
          sealedWith: 'owner',
          kdf: header.kdf,
          hkdf: header.hkdf,
          cipher: header.cipher,
          created: header.created,
          data: toB64(data),
          note: 'This file was sealed with a DevForge Owner key. Open it with tools/decrypt.html from the DevForge source code (the README says where to get it), offline, and type the Owner passphrase that was in use when the file was made.',
        },
        null,
        2
      ) + '\n'
    );
  }

  // Which passphrase a file needs: 'owner' for version 2, 'passphrase' otherwise. For the decrypt page.
  function sealedWith(text) {
    try {
      const h = JSON.parse(String(text).slice(0, MAX_FILE_CHARS));
      return h && h.format === FORMAT && h.version === OWNER_VERSION ? 'owner' : 'passphrase';
    } catch (_) {
      return 'passphrase';
    }
  }

  // text: the file's text. Returns the plaintext bytes, or throws one message.
  async function decrypt(text, passphrase) {
    if (String(text).length > MAX_FILE_CHARS) throw new Error('This file is too large to open here.');
    let h;
    try {
      h = JSON.parse(String(text));
    } catch (_) {
      throw new Error('This is not a DevForge encrypted export.');
    }
    if (!h || h.format !== FORMAT) throw new Error('This is not a DevForge encrypted export.');
    if (h.version !== VERSION && h.version !== OWNER_VERSION) throw new Error('This file uses version ' + h.version + ' of the format. This tool reads versions ' + VERSION + ' and ' + OWNER_VERSION + '.');
    if (!h.kdf || h.kdf.name !== 'PBKDF2' || h.kdf.hash !== 'SHA-256') throw new Error('This file uses a key method this tool does not support.');
    if (!h.cipher || h.cipher.name !== 'AES-GCM') throw new Error('This file uses a cipher this tool does not support.');
    if (!Number.isInteger(h.kdf.iterations) || h.kdf.iterations < ITER_MIN || h.kdf.iterations > ITER_MAX) throw new Error('This file asks for an unusual number of key rounds. It was not opened.');
    if (typeof h.created !== 'string' || typeof h.data !== 'string') throw new Error('This file is damaged: parts are missing.');
    const salt = fromB64(h.kdf.salt);
    const iv = fromB64(h.cipher.iv);
    if (salt.length !== 16 || iv.length !== 12) throw new Error('This file is damaged: the salt or IV has the wrong length.');
    const data = fromB64(h.data);
    let key, aad;
    if (h.version === OWNER_VERSION) {
      const k = h.kdf, x = h.hkdf;
      if (k.bits !== 512 || k.part !== 'last-32' || !x || x.name !== 'HKDF' || x.hash !== 'SHA-256' || x.info !== OWNER_INFO || typeof x.salt !== 'string') throw new Error('This file uses a key method this tool does not support.');
      const fileSalt = fromB64(x.salt);
      if (fileSalt.length !== 16) throw new Error('This file is damaged: the salt or IV has the wrong length.');
      key = await fileKey(await ownerBaseFor(passphrase, salt, k.iterations), fileSalt);
      aad = aadOwner(h);
    } else {
      key = await keyFor(passphrase, salt, h.kdf.iterations);
      aad = aadOf(h);
    }
    try {
      return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: aad, tagLength: 128 }, key, data));
    } catch (_) {
      throw new Error(WRONG);
    }
  }

  // The file name for the decrypted copy: the encrypted name without its last extension.
  const plainName = (name) => String(name || 'export').replace(/\.devforge-enc$/i, '') || 'export';

  return { encrypt, encryptWithOwner, decrypt, sealedWith, plainName, FORMAT, VERSION, OWNER_VERSION, MIN_PASSPHRASE, ITERATIONS, WRONG };
})();
if (typeof module !== 'undefined') module.exports = DFEncExport;
