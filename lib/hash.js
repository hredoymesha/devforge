// Synchronous SHA-256 (FIPS 180-4). Used to turn site addresses into opaque storage keys, so the
// list of sites a person has measured or scanned is not readable in plain text at rest. This hides
// names from a casual look at the profile folder; it is not encryption (use Owner mode for that).
// hasher() takes the same bytes in pieces, so a large download can be checked as it arrives.
const DFHash = (() => {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const IV = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  // Text is hashed as UTF-8; typed arrays and DataViews as their bytes.
  const toBytes = (data) => (ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : new TextEncoder().encode(String(data)));

  // One 64-byte block of `b` starting at `off`, folded into H.
  function compress(H, w, bytes, off) {
    for (let i = 0; i < 16; i++, off += 4) w[i] = (bytes[off] << 24) | (bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3];
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) | 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) | 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) | 0;
    }
    H[0] += a;
    H[1] += b;
    H[2] += c;
    H[3] += d;
    H[4] += e;
    H[5] += f;
    H[6] += g;
    H[7] += h;
  }

  // Incremental form, for data that arrives in pieces (a model file as it downloads):
  // const x = hasher(); x.update(chunk); ...; x.digest() gives the same hex as sha256(all bytes).
  function hasher() {
    const H = new Uint32Array(IV);
    const w = new Uint32Array(64);
    const buf = new Uint8Array(64);
    let used = 0;
    let total = 0;
    let done = false;
    const api = {
      update(data) {
        if (done) throw new Error('This hash is already finished.');
        const b = toBytes(data);
        total += b.length;
        let i = 0;
        if (used) {
          i = Math.min(64 - used, b.length);
          buf.set(b.subarray(0, i), used);
          used += i;
          if (used < 64) return api;
          compress(H, w, buf, 0);
          used = 0;
        }
        for (; i + 64 <= b.length; i += 64) compress(H, w, b, i);
        buf.set(b.subarray(i), 0);
        used = b.length - i;
        return api;
      },
      digest() {
        if (done) throw new Error('This hash is already finished.');
        done = true;
        const bits = total * 8;
        const tail = new Uint8Array(used < 56 ? 64 : 128);
        tail.set(buf.subarray(0, used));
        tail[used] = 0x80;
        const dv = new DataView(tail.buffer);
        dv.setUint32(tail.length - 8, Math.floor(bits / 0x100000000));
        dv.setUint32(tail.length - 4, bits >>> 0);
        for (let off = 0; off < tail.length; off += 64) compress(H, w, tail, off);
        return [...H].map((x) => x.toString(16).padStart(8, '0')).join('');
      },
    };
    return api;
  }

  const sha256 = (data) => hasher().update(data).digest();
  return { sha256, hasher };
})();
if (typeof module !== 'undefined') module.exports = DFHash;
