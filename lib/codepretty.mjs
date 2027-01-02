// Pretty print: the same code on more lines. Only white space outside of strings may change; same() checks it.
// It runs in panel/codeworker.mjs. JavaScript and HTML go to js-beautify. Its CSS takes a minute for some
// ordinary files of 500 KB, and it packs JSON tightly, so those two are done here.
import { colors, literals, stringEnd, commentEnd, cssStop, urlEnd } from './codecolor.mjs';

const isSpace = (c) => c === 32 || (c >= 9 && c <= 13) || c === 0xfeff;
const DEEP = 40; // levels that still get their own indent
const indent = (depth) => '\n' + '  '.repeat(Math.min(depth, DEEP));
const LINE = 80;

// A list of plain values that fits in a line stays in one.
function shortList(text, i) {
  let out = '[';
  for (let k = i + 1; k < text.length && out.length < LINE; ) {
    const c = text.charCodeAt(k);
    if (c === 93) return { out: out + ']', to: k + 1 };
    if (c === 91 || c === 123 || c === 125 || c === 47) return null;
    if (isSpace(c)) k++;
    else if (c === 34) {
      const to = stringEnd(text, k, Math.min(text.length, k + LINE));
      out += text.slice(k, to);
      k = to;
    } else {
      out += c === 44 ? ', ' : text[k];
      k++;
    }
  }
  return null;
}

export function json(text) {
  const out = [];
  let depth = 0;
  const n = text.length;
  const after = (k) => {
    while (k < n && isSpace(text.charCodeAt(k))) k++;
    return k;
  };
  for (let i = after(0); i < n; i = after(i)) {
    const c = text.charCodeAt(i);
    if (c === 34) {
      const to = stringEnd(text, i, n);
      out.push(text.slice(i, to));
      i = to;
    } else if (c === 91 || c === 123) {
      const short = c === 91 && shortList(text, i);
      const k = after(i + 1);
      if (short) {
        out.push(short.out);
        i = short.to;
      } else if (text.charCodeAt(k) === c + 2) {
        out.push(text[i] + text[k]);
        i = k + 1;
      } else {
        out.push(text[i++], indent(++depth));
      }
    } else if (c === 93 || c === 125) {
      depth = Math.max(0, depth - 1);
      out.push(indent(depth), text[i++]);
    } else if (c === 44) {
      out.push(',', indent(depth));
      i++;
    } else if (c === 58) {
      out.push(': ');
      i++;
    } else if (c === 47 && /[/*]/.test(text[i + 1])) {
      // Not JSON, but some files have comments.
      const line = text[i + 1] === '/';
      const end = line ? text.indexOf('\n', i) : commentEnd(text, i, n);
      const to = end < 0 ? n : end;
      out.push(text.slice(i, to), indent(depth));
      i = to;
    } else {
      let k = i + 1;
      while (k < n && !/[\s"[\]{},:/]/.test(text[k])) k++;
      out.push(text.slice(i, k));
      i = k;
      // Two values with only space between them, as in a list of one JSON text per line.
      const next = after(i);
      if (next > i && next < n && !/[\]},:/]/.test(text[next])) out.push('\n');
    }
    if ((c === 93 || c === 125 || c === 34) && depth === 0 && after(i) < n && !/[\]},:/]/.test(text[after(i)])) out.push('\n');
  }
  return out.join('');
}

export function css(text) {
  const out = [];
  const n = text.length;
  let depth = 0;
  let fresh = true; // nothing on the line yet
  const put = (s) => {
    if (fresh) out.push(out.length ? indent(depth) : '');
    fresh = false;
    out.push(s);
  };
  for (let i = 0; i < n; ) {
    // Between statements: one empty line stays, a comment on the same line too.
    const from = i;
    let breaks = 0;
    for (; i < n && isSpace(text.charCodeAt(i)); i++) if (text.charCodeAt(i) === 10) breaks++;
    if (i >= n) break;
    const c = text.charCodeAt(i);
    if (breaks > 1 && out.length && c !== 125) out.push('\n');
    if (c === 47 && text.charCodeAt(i + 1) === 42) {
      const to = commentEnd(text, i, n);
      if (i > from && !breaks && out.length) out.push(' ', text.slice(i, to));
      else put(text.slice(i, to));
      fresh = true;
      i = to;
      continue;
    }
    if (c === 125) {
      depth = Math.max(0, depth - 1);
      fresh = true;
      put('}');
      fresh = true;
      i++;
      continue;
    }
    if (c === 59) {
      out.push(';');
      i++;
      continue;
    }
    const stop = cssStop(text, i, n);
    const rule = stop < n && text.charCodeAt(stop) === 123;
    const special = c === 64;
    let named = special || rule; // the ":" after the name of a property has been seen
    let deep = 0;
    let line = ''; // the statement so far
    let space = false; // white space to come, and whether the line was just broken
    let broke = false;
    while (i < stop) {
      const d = text.charCodeAt(i);
      const url = d === 40 && urlEnd(text, i, stop);
      if (isSpace(d)) {
        while (i < stop && isSpace(text.charCodeAt(i))) i++;
        space = true;
        continue;
      }
      if (space && line && !broke) line += ' ';
      space = broke = false;
      if (d === 34 || d === 39 || url || (d === 47 && text.charCodeAt(i + 1) === 42)) {
        const to = url || (d === 47 ? commentEnd(text, i, stop) : stringEnd(text, i, stop));
        line += text.slice(i, to);
        i = to;
        continue;
      }
      if (d === 40) deep++;
      if (d === 41) deep--;
      const start = i++;
      if (d === 92) i = Math.min(stop, i + 1);
      line += text.slice(start, i);
      if (d === 58 && !named) {
        named = true;
        space = true;
      } else if (d === 44) {
        broke = rule && !special && deep <= 0;
        if (broke) line += indent(depth);
        else space = true;
      }
    }
    put(line);
    if (rule) {
      out.push(' {');
      depth++;
      i = stop + 1;
      const k = i + /^\s*/.exec(text.slice(i, i + 200))[0].length;
      if (text.charCodeAt(k) === 125) {
        out.push('}');
        depth--;
        i = k + 1;
      }
    } else if (stop < n && text.charCodeAt(stop) === 59) {
      out.push(';');
      i = stop + 1;
    } else i = stop;
    fresh = true;
  }
  return out.join('');
}

// js-beautify loses its way in a template inside another one, in some regular expressions and at a U+2028. It
// gets a simple template in the place of each, and what was there comes back afterwards.
function script(text, lib, options) {
  const kept = [];
  let sign = '\ue000';
  while (text.includes(sign)) sign = String.fromCharCode(sign.charCodeAt(0) + 1);
  let bare = '';
  let from = 0;
  literals(text, (a, b) => {
    const c = text.charCodeAt(a);
    if ((c === 34 || c === 39) && !/[\u2028\u2029]/.test(text.slice(a, b))) return;
    bare += text.slice(from, a) + '`' + sign + kept.length + sign + '`';
    kept.push(text.slice(a, b));
    from = b;
  });
  return lib.js(bare + text.slice(from), options).replace(new RegExp('`' + sign + '(\\d+)' + sign + '`', 'g'), (_, n) => kept[n]);
}

// lib: js-beautify.
export function pretty(text, lang, lib) {
  if (lang === 'json') return json(text);
  if (lang === 'css') return css(text);
  const options = { indent_size: 2, max_preserve_newlines: 2, wrap_line_length: 0 };
  if (lang !== 'html') return script(text, lib, options);
  const js = (t, o) => {
    const out = script(t, lib, { ...o, ...options });
    return same(t, out, colors(t, 'js'), colors(out, 'js')) ? out : t;
  };
  const isJson = (t) => {
    try {
      JSON.parse(t);
      return true;
    } catch (_) {
      return false;
    }
  };
  // js-beautify puts the indent that the code should have in front of it.
  const inside = (how) => (t) => {
    const base = /^[ \t]*/.exec(t)[0];
    return base + how(t).replace(/\n(?=.)/g, '\n' + base);
  };
  const data = inside(json);
  return lib.html(text, options, (t, o) => (/^\s*[[{]/.test(t) && isJson(t) ? data(t) : js(t, o)), inside(css));
}

// Whether two texts are the same code: every character that is not white space, in the same order, and
// every string as it was. am, bm: the colours of the two, to know the strings. Without them only the
// characters are compared, which is enough for HTML.
export function same(a, b, am, bm) {
  return sameCharacters(a, b) && (!am || sameStrings(a, b, am, bm));
}

function sameStrings(a, b, am, bm) {
  const next = (m, i) => {
    while (i < m.length && (m[i] & 7) !== 2) i++;
    return i;
  };
  const cut = (t, m, i) => t.slice(m[i] >>> 3, i + 1 < m.length ? m[i + 1] >>> 3 : t.length).replace(/\r\n?/g, '\n');
  let j = next(bm, 0);
  for (let i = next(am, 0); i < am.length; i = next(am, i + 1), j = next(bm, j + 1)) if (j >= bm.length || cut(a, am, i) !== cut(b, bm, j)) return false;
  return j >= bm.length;
}

function sameCharacters(a, b) {
  const skip = (t, i) => {
    while (i < t.length && (isSpace(t.charCodeAt(i)) || t.charCodeAt(i) === 160)) i++;
    return i;
  };
  let j = 0;
  for (let i = skip(a, 0); i < a.length; i = skip(a, i + 1)) {
    j = skip(b, j);
    if (a.charCodeAt(i) !== b.charCodeAt(j++)) return false;
  }
  return skip(b, j) >= b.length;
}

const MAX = 48 * 1024 * 1024; // deeply nested code gets an indent longer than itself

// A text pretty printed, as { text, marks }, or null when that would change its code, cannot be done, or gives a text
// that is too long for the browser. marks: the colours of the text.
export function printed(text, lang, lib, marks = colors(text, lang)) {
  let code;
  try {
    code = pretty(text, lang, lib);
  } catch (_) {
    return null;
  }
  const now = code.length > MAX ? null : colors(code, lang);
  return now && same(text, code, lang !== 'html' && marks, now) ? { text: code, marks: now } : null;
}
