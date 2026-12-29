// How the Sources tab shows one file: which files are text, in which encoding, and which part of the
// text each row on screen holds. Pure, so a Node test can check it.
const DFCode = (() => {
  // chars: how long a row gets when lines are not wrapped. The browser takes seconds to lay out a script
  // of one 2 MB line. rows: Chrome cuts a box off at 33.5 million pixels, and this many rows still fit when
  // the panel is zoomed to 500%.
  const MAX = { bytes: 8 * 1024 * 1024, chars: 2000, rows: 370000 };
  const TAB = 2;

  const has = (bytes, ...first) => first.every((b, i) => bytes[i] === b);
  // The encoding a file names, in the order a browser looks: its own mark, the server's word, its text.
  function charsetOf(bytes, type) {
    if (has(bytes, 0xef, 0xbb, 0xbf)) return 'utf-8';
    if (has(bytes, 0xff, 0xfe)) return 'utf-16le';
    if (has(bytes, 0xfe, 0xff)) return 'utf-16be';
    const said = /charset\s*=\s*["']?([\w.:-]+)/i.exec(type || '');
    if (said) return said[1];
    const head = String.fromCharCode(...bytes.subarray(0, 1024));
    const own = /^@charset "([\w.:-]+)";/.exec(head) || /^\s*<\?xml[^>]*\bencoding\s*=\s*["']([\w.:-]+)/i.exec(head) || (/html/i.test(type || '') && /<meta[^>]*\bcharset\s*=\s*["']?([\w.:-]+)/i.exec(head));
    return own ? own[1] : null;
  }

  const valid = (bytes) => {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes) !== null;
    } catch (_) {
      return false;
    }
  };

  // { text, charset }, or null for a file that is not text. page: the encoding of the page, which a browser
  // uses for a file that does not say its own.
  function decode(bytes, type, page) {
    const mime = String(type || '').split(';')[0].trim().toLowerCase();
    if (/^(image|font|audio|video)\//.test(mime) && !/^image\/svg/.test(mime)) return null;
    let dec;
    try {
      dec = new TextDecoder(charsetOf(bytes, type) || (page && !/^utf-8$/i.test(page) && !valid(bytes) ? page : 'utf-8'));
    } catch (_) {
      dec = new TextDecoder('utf-8'); // a name no browser knows
    }
    if (!/^utf-16/.test(dec.encoding)) {
      const head = bytes.subarray(0, 8192);
      const odd = head.filter((b) => b < 9 || (b > 13 && b < 32 && b !== 27)).length;
      if (odd > head.length / 50) return null;
    }
    return { text: dec.decode(bytes), charset: dec.encoding };
  }

  const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\p{Extended_Pictographic}]/u;
  const NONE = /[\u{1f3fb}-\u{1f3ff}\p{Mn}\p{Me}\u200b-\u200d]/u; // no width of its own
  // 0, 1 or 2 columns. The answer is kept, or a long text that is not English would take five times as long.
  const seen = new Uint8Array(0x10000);
  function columns(c) {
    if (c < seen.length && seen[c]) return seen[c] - 1;
    const ch = String.fromCodePoint(c);
    const n = NONE.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1;
    if (c < seen.length) seen[c] = n + 1;
    return n;
  }
  // Drawn as one with the character before it: marks, joined emoji, and Indic letters after a virama.
  const JOINED = /^[\u{1f3fb}-\u{1f3ff}\p{M}\u200d]/u;
  const JOINS = '\u200d\u094d\u09cd\u0a4d\u0acd\u0b4d\u0c4d\u0ccd\u0d4d';
  const joined = (text, i) => JOINED.test(text.slice(i, i + 2)) || JOINS.includes(text[i - 1]);
  const BREAK = /[\s,;(){}[\]>&|/]/;

  // Where the row that starts at `from` ends when only `width` columns fit. Never inside a character.
  function rowEnd(text, from, end, width, simple) {
    let i = from;
    if (simple) i = Math.min(end, from + width);
    else {
      let col = 0;
      while (i < end) {
        const c = text.codePointAt(i);
        const w = c === 9 ? TAB - (col % TAB) : c < 0x80 ? 1 : text[i - 1] === '\u200d' ? 0 : columns(c);
        if (col + w > width && i > from) break;
        col += w;
        i += c > 0xffff ? 2 : 1;
      }
    }
    if (i >= end) return end;
    if (simple) {
      // Between words when there is a place near.
      for (let k = i; k > i - width / 3 && k > from + 1; k--) if (BREAK.test(text[k - 1])) return k;
      return i;
    }
    for (let k = i; k > i - width / 3 && k > from + 1; k--) if (BREAK.test(text[k - 1]) && !joined(text, k)) return k;
    let k = i;
    while (k > from + 1 && (joined(text, k) || /[\udc00-\udfff]/.test(text[k]))) k--;
    return k > from + 1 ? k : i;
  }

  // The rows of a text: starts[i] is where row i begins, lines[i] the line it belongs to (from 1).
  // width: columns to wrap at, or 0 to keep lines whole up to MAX.chars.
  function layout(text, width = 0, max = MAX.rows) {
    // Where the next character is that is not plain ASCII: a line before it needs no counting.
    const other = /[^\n\r\x20-\x7e]/g;
    let odd = -1;
    const plain = (from, end) => {
      if (odd < from) {
        other.lastIndex = from;
        odd = other.test(text) ? other.lastIndex - 1 : text.length;
      }
      return odd >= end;
    };
    const cols = width ? Math.max(8, Math.floor(width)) : MAX.chars;
    const starts = [];
    const lines = [];
    let line = 0;
    let at = 0;
    let shown = 0; // the end of the last row
    let cut = false;
    const nl = /\r\n|\n|\r/g;
    for (let more = true; more; ) {
      const m = nl.exec(text);
      const end = m ? m.index : text.length;
      const simple = plain(at, end);
      line++;
      for (let from = at; ; ) {
        if (starts.length >= max) {
          cut = true;
          break;
        }
        starts.push(from);
        lines.push(line);
        shown = from = end - from <= cols && simple ? end : rowEnd(text, from, end, cols, simple);
        if (from >= end) break;
      }
      at = m ? nl.lastIndex : end;
      more = !!m;
    }
    return { text, starts: Uint32Array.from(starts), lines: Uint32Array.from(lines), count: starts.length, lineCount: line, end: shown, cut, pieces: !width && starts.length > line };
  }
  // Whether row i goes on with a line only because the line is longer than MAX.chars.
  const isPiece = (l, i) => l.pieces && i > 0 && l.lines[i - 1] === l.lines[i];

  const rowText = (l, i) => l.text.slice(l.starts[i], i + 1 < l.count ? l.starts[i + 1] : l.end).replace(/[\r\n]+$/, '');
  // The same row as it is drawn: a character that turns the direction of the text can make code look like
  // other code, so it is made visible. The length stays.
  const rowDrawn = (l, i) => rowText(l, i).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '\ufffd');
  // The row that holds the character at `at`.
  function rowAt(l, at) {
    let lo = 0;
    let hi = l.count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (l.starts[mid] <= at) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  return { MAX, TAB, decode, layout, isPiece, rowText, rowDrawn, rowAt };
})();
if (typeof module !== 'undefined') module.exports = DFCode;
