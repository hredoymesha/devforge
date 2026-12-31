// Colours for code: which part of a text is a comment, a string, a number and so on. It reads the text once
// from start to end and never fails, so half a file or a file with an error gets colours too. It runs in
// panel/codeworker.mjs.

export const KINDS = ['', 'comment', 'string', 'number', 'keyword', 'name'];
const [PLAIN, COMMENT, STRING, NUMBER, KEYWORD, NAME] = KINDS.keys();

const WORDS = new Set(
  ('async await break case catch class const continue debugger default delete do else export extends finally for from function get if import in instanceof let new of return set ' +
    'static super switch this throw try typeof var void while with yield').split(' ')
);
const VALUES = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity']);
// After these a "/" starts a regular expression.
const BEFORE_REGEX = new Set('await case delete do else in instanceof new of return throw typeof void yield'.split(' '));
// Only words in some places. As names they are more common.
const SOFT = new Set(['async', 'from', 'get', 'of', 'set', 'static']);

const isSpace = (c) => c === 32 || (c >= 9 && c <= 13) || c === 160 || c === 0xfeff;
const isDigit = (c) => c >= 48 && c <= 57;
const isWord = (c) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || isDigit(c) || c === 95 || c === 36 || c > 160;
const at = (text, what, from, end) => {
  const i = text.indexOf(what, from);
  return i < 0 || i > end ? end : i;
};

// Where a string ends. It ends with its line when nothing closes it.
export function stringEnd(text, i, end) {
  const quote = text.charCodeAt(i);
  for (i++; i < end; i++) {
    const c = text.charCodeAt(i);
    if (c === 92) {
      if (text.charCodeAt(i + 1) === 13 && text.charCodeAt(i + 2) === 10) i++;
      i++;
    } else if (c === quote) return i + 1;
    else if (c === 10 || c === 13) return i;
  }
  return end;
}
export const commentEnd = (text, i, end) => Math.min(end, at(text, '*/', i + 2, end) + 2);

// marks: where each part starts, with its kind in the lowest three bits.
function marker() {
  let marks = new Uint32Array(1024);
  let n = 0;
  const put = (from, kind) => {
    if (n && marks[n - 1] >>> 3 === from) n--;
    if ((n ? marks[n - 1] & 7 : PLAIN) === kind) return;
    if (n === marks.length) {
      const more = new Uint32Array(n * 2);
      more.set(marks);
      marks = more;
    }
    marks[n++] = ((from << 3) | kind) >>> 0;
  };
  return {
    // A part, and plain text after it.
    add(from, to, kind) {
      if (to <= from) return;
      put(from, kind);
      put(to, PLAIN);
    },
    done: () => marks.slice(0, n),
  };
}

// hold hears where each whole template, regular expression and string is.
function script(text, i, end, add, json, hold = () => {}) {
  // Open brackets. For "(": whether a regular expression can follow its ")". For "{": the same for "}",
  // or null for the "${" of a template.
  const open = [];
  let regex = true;
  let word = ''; // the last word when nothing came after it
  let dot = false;
  let noRegexTo = -1; // up to here no "/" closes a regular expression any more
  let last = 0; // the character before, without white space and comments
  let inside = 0; // templates that wait for the end of a value
  let outer = 0; // where the outermost one starts
  // The text part of a template, from its "`" or from the "}" of a value in it.
  const template = (from) => {
    let k = from + 1;
    if (!inside && text.charCodeAt(from) === 96) outer = from;
    if (text.charCodeAt(from) === 125) inside--;
    for (; k < end; k++) {
      const c = text.charCodeAt(k);
      if (c === 92) k++;
      else if (c === 96) break;
      else if (c === 36 && text.charCodeAt(k + 1) === 123) {
        open.push(null);
        inside++;
        add(from, k + 2, STRING);
        regex = true;
        return k + 2;
      }
    }
    k = Math.min(end, k + 1);
    add(from, k, STRING);
    if (!inside) hold(outer, k);
    regex = false;
    return k;
  };
  if (text.startsWith('#!', i)) {
    const to = at(text, '\n', i, end);
    add(i, to, COMMENT);
    i = to;
  }
  while (i < end) {
    const c = text.charCodeAt(i);
    if (isSpace(c)) {
      i++;
      continue;
    }
    const from = i;
    const next = text.charCodeAt(i + 1);
    if (c === 47 && next === 47) {
      while (i < end && text.charCodeAt(i) !== 10 && text.charCodeAt(i) !== 13) i++;
      add(from, i, COMMENT);
      continue;
    }
    if (c === 47 && next === 42) {
      add(from, (i = commentEnd(text, i, end)), COMMENT);
      continue;
    }
    if (c === 34 || c === 39) {
      i = stringEnd(text, i, end);
      let k = i;
      if (json) while (k < end && isSpace(text.charCodeAt(k))) k++;
      add(from, i, json && text.charCodeAt(k) === 58 ? NAME : STRING);
      if (!inside) hold(from, i);
      regex = false;
    } else if (c === 96) i = template(i);
    else if (isDigit(c) || (c === 46 && isDigit(next))) {
      // 1_000, 0xff, 1e-5, 10n and .5, but in 1.5.toFixed() the second dot is not of the number.
      let dots = c === 46;
      for (i++; i < end; i++) {
        const d = text.charCodeAt(i);
        const e = text.charCodeAt(i - 1);
        if (d === 46 && !dots) dots = true;
        else if (!isWord(d) && !((d === 43 || d === 45) && (e === 101 || e === 69) && text.charCodeAt(from + 1) !== 120)) break;
      }
      add(from, i, NUMBER);
      regex = false;
    } else if (isWord(c)) {
      while (i < end && isWord(text.charCodeAt(i))) i++;
      const w = i - from < 11 ? text.slice(from, i) : '';
      regex = false;
      word = '';
      if (!dot && WORDS.has(w)) {
        let k = i;
        if (SOFT.has(w)) while (k < end && isSpace(text.charCodeAt(k))) k++;
        // "get", "of" and so on are words of the language only in front of something they can belong to.
        const d = text.charCodeAt(k);
        if (!SOFT.has(w) || (k > i && (isWord(d) || d === 91 || d === 123 || d === 40 || d === 42 || d === 34 || d === 39))) {
          add(from, i, KEYWORD);
          word = w;
          regex = BEFORE_REGEX.has(w);
        }
      } else if (!dot && VALUES.has(w)) add(from, i, NUMBER);
      dot = false;
      last = c;
      continue;
    } else if (c === 47 && regex && i >= noRegexTo) {
      let set = false;
      for (i++; i < end; i++) {
        const d = text.charCodeAt(i);
        if (d === 10 || d === 13 || (d === 47 && !set)) break;
        if (d === 92) i++;
        else if (d === 91) set = true;
        else if (d === 93) set = false;
      }
      if (text.charCodeAt(i) === 47 && i < end) {
        for (i++; i < end && isWord(text.charCodeAt(i)); ) i++;
        add(from, i, STRING);
        if (!inside) hold(from, i);
        regex = false;
      } else {
        noRegexTo = i;
        i = from + 1;
      }
    } else {
      i++;
      if (c === 40) open.push(word === 'if' || word === 'while' || word === 'for' || word === 'with');
      // A block, unless something before it waits for a value.
      else if (c === 123) open.push(!(last === 61 || last === 40 || last === 44 || last === 58 || last === 63 || last === 91 || last === 38 || last === 124 || word === 'return'));
      else if (c === 91) open.push(false);
      regex = true;
      if (c === 41 || c === 93 || c === 125) {
        const was = open.pop();
        if (was === null && c === 125) {
          i = template(from);
          last = 96;
          word = '';
          dot = false;
          continue;
        }
        regex = !!was;
      } else if ((c === 43 || c === 45) && next === c) {
        i++;
        regex = last !== 41 && last !== 93 && !isWord(last);
      }
    }
    dot = c === 46 && !isDigit(next) && last !== 46;
    word = '';
    last = c;
  }
}

// The first "{", ";" or "}" after i that is not in a string, a comment or brackets. It says what the text
// from i on is: a selector or a declaration.
export function cssStop(text, i, end) {
  for (let deep = 0; i < end; ) {
    const c = text.charCodeAt(i);
    if (c === 34 || c === 39) i = stringEnd(text, i, end);
    else if (c === 47 && text.charCodeAt(i + 1) === 42) i = commentEnd(text, i, end);
    else if (c === 40) {
      const url = urlEnd(text, i, end);
      if (url) i = url;
      else {
        deep++;
        i++;
      }
    } else if (c === 92) i += 2;
    else {
      if (c === 41 && deep) deep--;
      else if (!deep && (c === 123 || c === 59 || c === 125)) return i;
      i++;
    }
  }
  return end;
}
// Where url(...) without quotes ends, when its "(" is at i. A data address in it can have any sign.
export function urlEnd(text, i, end) {
  if (!/url/i.test(text.slice(Math.max(0, i - 3), i))) return 0;
  let k = i + 1;
  while (k < end && isSpace(text.charCodeAt(k))) k++;
  if (text.charCodeAt(k) === 34 || text.charCodeAt(k) === 39) return 0;
  return Math.min(end, at(text, ')', k, end) + 1);
}

const isIdent = (c) => isWord(c) || c === 45;
// lines: SCSS and Less, where "//" starts a comment.
function css(text, i, end, add, lines) {
  let depth = 0;
  while (i < end) {
    let c = text.charCodeAt(i);
    if (isSpace(c) || c === 59) {
      i++;
      continue;
    }
    if (c === 125) {
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    if (c === 47 && text.charCodeAt(i + 1) === 42) {
      const from = i;
      add(from, (i = commentEnd(text, i, end)), COMMENT);
      continue;
    }
    if (lines && c === 47 && text.charCodeAt(i + 1) === 47) {
      const from = i;
      add(from, (i = at(text, '\n', i, end)), COMMENT);
      continue;
    }
    const stop = cssStop(text, i, end);
    const rule = text.charCodeAt(stop) === 123 && stop < end;
    const word = i;
    let value = false; // after the ":" of a declaration
    if (c === 64) {
      for (i++; i < stop && isIdent(text.charCodeAt(i)); ) i++;
      add(word, i, KEYWORD);
      value = true;
    } else if (!rule) {
      while (i < stop && isIdent(text.charCodeAt(i))) i++;
      let k = i;
      while (k < stop && isSpace(text.charCodeAt(k))) k++;
      if (text.charCodeAt(k) === 58) {
        add(word, i, NAME);
        value = true;
      }
    }
    while (i < stop) {
      c = text.charCodeAt(i);
      const from = i;
      const next = text.charCodeAt(i + 1);
      const url = c === 40 && urlEnd(text, i, stop);
      if (c === 34 || c === 39) add(from, (i = stringEnd(text, i, stop)), STRING);
      else if (c === 47 && next === 42) add(from, (i = commentEnd(text, i, stop)), COMMENT);
      else if (url) add(from + 1, (i = url) - (text.charCodeAt(url - 1) === 41 ? 1 : 0), STRING);
      else if (value && (isDigit(c) || (c === 46 && isDigit(next)) || ((c === 43 || c === 45) && (isDigit(next) || next === 46)) || c === 35)) {
        for (i++; i < stop && (isWord(text.charCodeAt(i)) || text.charCodeAt(i) === 46 || text.charCodeAt(i) === 37); ) i++;
        add(from, i, NUMBER);
      } else if (c === 33) {
        for (i++; i < stop && isIdent(text.charCodeAt(i)); ) i++;
        add(from, i, KEYWORD);
      } else if (isIdent(c)) while (i < stop && isIdent(text.charCodeAt(i))) i++;
      else i += c === 92 ? 2 : 1;
    }
    i = stop;
    if (rule) {
      depth++;
      i++;
    }
  }
}

function html(text, i, end, add) {
  const low = (from, to) => text.slice(from, to).toLowerCase();
  while (i < end) {
    i = at(text, '<', i, end);
    if (i >= end) return;
    const from = i;
    if (text.startsWith('<!--', i)) {
      add(from, (i = Math.min(end, at(text, '-->', i + 4, end) + 3)), COMMENT);
      continue;
    }
    if (text.startsWith('<![CDATA[', i)) {
      i = Math.min(end, at(text, ']]>', i, end) + 3);
      continue;
    }
    const c = text.charCodeAt(i + 1);
    if (c === 33 || c === 63) {
      add(from, (i = Math.min(end, at(text, '>', i, end) + 1)), COMMENT);
      continue;
    }
    const closes = c === 47;
    let k = i + (closes ? 2 : 1);
    if (!isWord(text.charCodeAt(k)) || isDigit(text.charCodeAt(k))) {
      i++;
      continue;
    }
    const name = k;
    while (k < end && !isSpace(text.charCodeAt(k)) && text.charCodeAt(k) !== 62 && text.charCodeAt(k) !== 47) k++;
    const tag = k - name < 10 ? low(name, k) : '';
    add(from, k, KEYWORD);
    let type = '';
    let slash = -1;
    for (i = k; i < end; ) {
      const d = text.charCodeAt(i);
      if (d === 62) break;
      if (isSpace(d) || d === 47) {
        if (d === 47) slash = i;
        i++;
        continue;
      }
      const a = i;
      for (i++; i < end; i++) {
        const e = text.charCodeAt(i);
        if (isSpace(e) || e === 61 || e === 62 || e === 47) break;
      }
      add(a, i, NAME);
      const attr = i - a < 5 ? low(a, i) : '';
      let v = i;
      while (v < end && isSpace(text.charCodeAt(v))) v++;
      if (text.charCodeAt(v) !== 61) continue;
      for (v++; v < end && isSpace(text.charCodeAt(v)); ) v++;
      const q = text.charCodeAt(v);
      if (q === 34 || q === 39) i = Math.min(end, at(text, text[v], v + 1, end) + 1);
      else for (i = v; i < end && !isSpace(text.charCodeAt(i)) && text.charCodeAt(i) !== 62; ) i++;
      add(v, i, STRING);
      if (attr === 'type' && i - v < 60) type = low(v, i);
    }
    const self = slash === i - 1;
    const to = Math.min(end, i + 1);
    add(self ? i - 1 : i, to, KEYWORD);
    i = to;
    if (closes || self || !/^(script|style|textarea|title)$/.test(tag)) continue;
    // Everything up to the end tag is text.
    const close = new RegExp('</' + tag + '(?=[\\s/>])', 'gi');
    close.lastIndex = i;
    const m = close.exec(text);
    const stop = m && m.index < end ? m.index : end;
    // On its own, or a comment that does not end would be looked for in the whole page.
    const code = text.slice(i, stop);
    const start = i;
    const put = (a, b, kind) => add(start + a, start + b, kind);
    if (tag === 'style') css(code, 0, code.length, put);
    if (tag === 'script' && /json|importmap|speculationrules/.test(type)) script(code, 0, code.length, put, true);
    else if (tag === 'script' && (!type || /module|java|ecma|babel|jsx|typescript/.test(type))) script(code, 0, code.length, put, false);
    else if (tag === 'script' && /html|template/.test(type)) html(code, 0, code.length, put);
    i = stop;
  }
}

// Calls hold(from, to) for each template, regular expression and string of a script.
export const literals = (text, hold) => script(text, 0, text.length, () => {}, false, hold);

// lang: js, json, css or html.
export function colors(text, lang) {
  const { add, done } = marker();
  if (lang === 'css' || lang === 'scss') css(text, 0, text.length, add, lang === 'scss');
  else if (lang === 'html') html(text, 0, text.length, add);
  else script(text, 0, text.length, add, lang === 'json');
  return done();
}
