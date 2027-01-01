// Finds where class names are used as selectors in one CSS, SCSS or Less text. It runs in panel/searchworker.mjs.
import { liner, piece, words, readable } from './searchtext.mjs';

const NAME = /(?:[-\w\u0080-\uffff]+|\\(?:[\da-f]{1,6}(?:\r\n|[ \t\n\r\f])?|[^\n\r\f]))+/iy;
// A name as the page writes it: CSS puts a backslash before a sign, or writes it as a number.
const plain = (raw) =>
  raw.replace(/\\(?:([\da-f]{1,6})(?:\r\n|[ \t\n\r\f])?|([^]))/giu, (_, hex, sign) => {
    const n = parseInt(hex, 16);
    return !hex ? sign : n && n <= 0x10ffff ? String.fromCodePoint(n) : '\ufffd';
  });
const SELECTS = /^@(scope|nest|at-root)$/i; // at-rules that have a selector before their block

// Where something that starts before `from` is over: after the next `end`, which a backslash can take away.
function after(text, from, end) {
  for (end.lastIndex = from; ; end.lastIndex++) {
    const m = end.exec(text);
    if (!m) return text.length;
    if (m[0] !== '\\') return end.lastIndex;
  }
}
const ENDS = { '"': /["\\\n]/g, "'": /['\\\n]/g, 'url(': /[)\\]/g };
const behind = (text, what, from) => {
  const i = text.indexOf(what, from);
  return i < 0 ? text.length : i + what.length;
};
// #{…} in SCSS can hold anything, also braces.
function written(text, i) {
  const step = /["'\\{}]/g;
  let deep = 0;
  for (step.lastIndex = i + 1; ; ) {
    const m = step.exec(text);
    if (!m) return text.length;
    if (m[0] === '\\') step.lastIndex++;
    else if (ENDS[m[0]]) step.lastIndex = after(text, step.lastIndex, ENDS[m[0]]);
    else if (m[0] === '{') deep++;
    else if (!--deep) return step.lastIndex;
  }
}

// names: the classes. most: places listed of each, room: of all together. Gives those, and how many there are of each.
export function find(text, names, { most, room = Infinity, scss }) {
  const counts = new Map(names.map((n) => [n, 0]));
  const hits = [];
  const lineAt = liner(text);
  const step = scss ? /["'\\{};.]|\/[*/]|#\{|url\(/gi : /["'\\{};.]|\/\*|url\(/gi;
  const space = /\s*/y;
  const word = /@[-\w]+/y;
  let own; // the classes since the last rule or declaration ended
  let rule; // the at-rule they are in the head of
  function begin(i) {
    for (;;) {
      space.lastIndex = i;
      space.exec(text);
      i = space.lastIndex;
      if (text.startsWith('/*', i)) i = behind(text, '*/', i + 2);
      else if (scss && text.startsWith('//', i)) i = behind(text, '\n', i);
      else break;
    }
    own = [];
    word.lastIndex = i;
    rule = (word.exec(text) || [''])[0];
    step.lastIndex = i;
  }
  begin(0);
  for (let m; (m = step.exec(text)); ) {
    const i = m.index;
    const c = m[0].toLowerCase();
    if (c === '\\') step.lastIndex++;
    else if (c === '/*') step.lastIndex = behind(text, '*/', i + 2);
    else if (c === '//') step.lastIndex = behind(text, '\n', i);
    else if (c === '#{') step.lastIndex = written(text, i);
    else if (c === 'url(') {
      space.lastIndex = step.lastIndex;
      space.exec(text);
      if (!/["']/.test(text[space.lastIndex])) step.lastIndex = after(text, space.lastIndex, ENDS[c]);
    } else if (ENDS[c]) step.lastIndex = after(text, i + 1, ENDS[c]);
    else if (c === '.') {
      NAME.lastIndex = i + 1;
      const raw = (NAME.exec(text) || [''])[0];
      if (!raw) continue;
      const end = (step.lastIndex = i + 1 + raw.length);
      // ".btn-#{$size}" is the start of another name.
      if (scss && /[#@]/.test(text[end]) && text[end + 1] === '{') continue;
      const name = raw.includes('\\') ? plain(raw) : raw;
      if (counts.has(name)) own.push({ name, at: i, end });
    } else {
      if (c === '{' && (!rule || SELECTS.test(rule)))
        for (const { name, at, end } of own) {
          const n = counts.get(name);
          counts.set(name, n + 1);
          if (n >= most || hits.length >= room) continue;
          const [line, from, to] = lineAt(at);
          hits.push({ name, at, end, line, ...words(piece(text, from, to, at, end), (x, y) => readable(text.slice(x, y))) });
        }
      begin(i + 1);
    }
  }
  return { hits, counts: Object.fromEntries(counts) };
}
