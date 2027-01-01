// Finds a pattern in one text. It runs in panel/searchworker.mjs, because a bad pattern can take forever. What gives
// a result its line and its piece serves lib/classfind.mjs too.

const BEFORE = 14; // characters shown in front of a result
const HIT = 100; // of the result itself
const AFTER = 40;

// A direction mark could make a result look like other code.
export const readable = (s) => s.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '\ufffd');
const low = (c) => c >= 0xdc00 && c <= 0xdfff;

// The piece of a line round a result. from, to: the line. at, end: the result, which can go on past the line.
export function piece(text, from, to, at, end) {
  while (from < at && /\s/.test(text[from])) from++;
  let a = Math.max(from, at - BEFORE);
  if (a > from) a++; // room for the sign
  if (a < at && low(text.charCodeAt(a))) a++;
  let b = Math.max(at, Math.min(end, to, at + HIT));
  if (b < end && low(text.charCodeAt(b))) b--;
  let c = b < Math.min(end, to) ? b : Math.min(to, b + AFTER);
  if (c < to && low(text.charCodeAt(c))) c--;
  return { places: [a, at, b, c], cut: [a > from, b < Math.min(end, to), c > b && c < to] };
}
// The piece in words, a sign where it is cut. part(from, to) gives the text of a place.
export function words({ places: [a, at, b, c], cut }, part) {
  return {
    before: (cut[0] ? '…' : '') + part(a, at),
    hit: b > at ? part(at, b) + (cut[1] ? '…' : '') : '↵',
    after: part(b, c) + (cut[2] ? '…' : ''),
  };
}

// Gives the line a place is in: its number, where it starts and where it ends. Places have to come in order.
export function liner(text) {
  const nl = /\r\n?|\n/g;
  let line = 1;
  let from = 0;
  let to = -1; // not known yet
  let past = 0; // where the next one starts
  const stop = () => {
    const m = nl.exec(text);
    to = m ? m.index : text.length;
    past = m ? nl.lastIndex : Infinity;
  };
  return (at) => {
    if (to < 0) stop();
    while (at >= past) {
      line++;
      from = past;
      stop();
    }
    return [line, from, to];
  };
}

// source, flags: see compile() in lib/search.js. Gives the first `room` results and their pieces, how many there
// are in all, and whether the pattern also matched where there is nothing.
export function scan(text, { source, flags }, room) {
  const re = new RegExp(source, flags);
  const lineAt = liner(text);
  const hits = [];
  const pieces = [];
  let count = 0;
  let empty = false;
  for (let m; (m = re.exec(text)); ) {
    if (!m[0]) {
      empty = true;
      re.lastIndex++;
      continue;
    }
    count++;
    if (hits.length >= room) continue;
    const [line, from, to] = lineAt(m.index);
    const end = m.index + m[0].length;
    const p = piece(text, from, to, m.index, end);
    hits.push({ at: m.index, end, line, ...words(p, (x, y) => readable(text.slice(x, y))) });
    pieces.push(p);
  }
  return { hits, pieces, count, empty };
}

const NAMED = 8; // this many characters of a value in the result itself, and what was looked for gives it away

// Results for an export. spans: the values in the whole text that look like secrets, in order, from
// DFExportGuard.spansOf(). A result that shows one, or a part of one, gets `safe`: the same words with the value
// masked. The words alone would not do to find it: a value that is cut off, or has lost the name in front of it, does
// not look like a secret any more.
export function seal(text, { hits, pieces }, spans) {
  let first = 0;
  hits.forEach((hit, n) => {
    const [a, at, b, c] = pieces[n].places;
    while (first < spans.length && spans[first].end <= a) first++;
    const own = [];
    for (let i = first; i < spans.length && spans[i].start < c; i++) own.push(spans[i]);
    if (!own.length) return;
    const part = (from, to) => {
      let out = '';
      let done = from;
      for (const s of from < to ? own : []) {
        if (s.end <= from || s.start >= to) continue;
        out += readable(text.slice(done, Math.max(done, s.start)));
        // A value that goes on from the part before is named there.
        if (Math.max(s.start, a) >= from) out += '[REDACTED:' + s.type + ']';
        done = Math.min(to, s.end);
      }
      return out + readable(text.slice(done, to));
    };
    hit.safe = {
      ...words(pieces[n], part),
      kinds: own.map(({ type, label, severity, start }) => ({ type, label, severity, start })),
      named: own.some((s) => Math.min(b, s.end) - Math.max(at, s.start) >= Math.min(NAMED, s.end - s.start)),
    };
  });
}
