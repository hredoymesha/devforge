// Finds a pattern in one text. It runs in panel/searchworker.mjs, because a bad pattern can take forever.

const BEFORE = 14; // characters shown in front of a result
const HIT = 100; // of the result itself
const AFTER = 40;

// A direction mark could make a result look like other code.
const readable = (s) => s.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '\ufffd');
const low = (c) => c >= 0xdc00 && c <= 0xdfff;

// The piece of a line round a result. from, to: the line. at, end: the result, which can go on past the line.
function piece(text, from, to, at, end) {
  while (from < at && /\s/.test(text[from])) from++;
  let a = Math.max(from, at - BEFORE);
  if (a > from) a++; // room for the sign
  if (a < at && low(text.charCodeAt(a))) a++;
  let b = Math.max(at, Math.min(end, to, at + HIT));
  if (b < end && low(text.charCodeAt(b))) b--;
  let c = b < Math.min(end, to) ? b : Math.min(to, b + AFTER);
  if (c < to && low(text.charCodeAt(c))) c--;
  return {
    before: (a > from ? '…' : '') + readable(text.slice(a, at)),
    hit: b > at ? readable(text.slice(at, b)) + (b < Math.min(end, to) ? '…' : '') : '↵',
    after: readable(text.slice(b, c)) + (c > b && c < to ? '…' : ''),
  };
}

// source, flags: see compile() in lib/search.js. Gives the first `room` results, how many there are in all, and
// whether the pattern also matched where there is nothing.
export function scan(text, { source, flags }, room) {
  const re = new RegExp(source, flags);
  const nl = /\r\n?|\n/g;
  const hits = [];
  let count = 0;
  let empty = false;
  let line = 1;
  let from = 0; // where the line starts
  let to = -1; // where it ends, once that is known
  let past = 0; // where the next one starts
  const stop = () => {
    const m = nl.exec(text);
    to = m ? m.index : text.length;
    past = m ? nl.lastIndex : Infinity;
  };
  for (let m; (m = re.exec(text)); ) {
    if (!m[0]) {
      empty = true;
      re.lastIndex++;
      continue;
    }
    count++;
    if (hits.length >= room) continue;
    if (to < 0) stop();
    while (m.index >= past) {
      line++;
      from = past;
      stop();
    }
    const end = m.index + m[0].length;
    hits.push({ at: m.index, end, line, ...piece(text, from, to, m.index, end) });
  }
  return { hits, count, empty };
}
