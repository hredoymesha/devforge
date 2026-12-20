/*
 * Reads a model's JSON answer while it streams in, so the answer card can show the headline and each
 * claim as soon as it is complete. Only finished values are shown: a half-written claim never is.
 * end() gives the whole answer, or an error when the text is not one JSON object. Pure.
 */
const DFAIStream = (() => {
  const MAX_CHARS = 20000;
  const INCOMPLETE = Symbol('incomplete');

  // Parses as much of text as is there. Returns { v, i, done }: done is false when the text ended
  // inside the value. Objects and arrays keep the entries that finished. Throws on text that can never
  // become JSON.
  function value(t, i) {
    i = ws(t, i);
    if (i >= t.length) return { v: INCOMPLETE, i, done: false };
    const ch = t[i];
    if (ch === '{') return object(t, i + 1);
    if (ch === '[') return array(t, i + 1);
    if (ch === '"') return string(t, i + 1);
    return literal(t, i);
  }
  function ws(t, i) {
    while (i < t.length && (t[i] === ' ' || t[i] === '\n' || t[i] === '\r' || t[i] === '\t')) i++;
    return i;
  }
  function string(t, i) {
    let out = '';
    while (i < t.length) {
      const ch = t[i];
      if (ch === '"') return { v: out, i: i + 1, done: true };
      if (ch === '\\') {
        if (i + 1 >= t.length) break;
        const e = t[i + 1];
        if (e === 'u') {
          if (i + 6 > t.length) break;
          const hex = t.slice(i + 2, i + 6);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new SyntaxError('bad escape');
          out += String.fromCharCode(parseInt(hex, 16));
          i += 6;
          continue;
        }
        const map = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
        if (!(e in map)) throw new SyntaxError('bad escape');
        out += map[e];
        i += 2;
        continue;
      }
      if (ch < ' ') throw new SyntaxError('control character in a string');
      out += ch;
      i++;
    }
    return { v: INCOMPLETE, i: t.length, done: false };
  }
  function literal(t, i) {
    const m = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(t.slice(i, i + 64));
    const rest = t.slice(i, i + 64);
    // The literal may still be growing: "tr", "12" with more digits to come.
    if (!m || i + m[0].length >= t.length) {
      if (/^(?:t(?:r(?:ue?)?)?|f(?:a(?:l(?:se?)?)?)?|n(?:u(?:ll?)?)?|-?[\d.eE+-]*)$/.test(rest)) return { v: INCOMPLETE, i: t.length, done: false };
      if (!m) throw new SyntaxError('unexpected text');
    }
    const s = m[0];
    return { v: s === 'true' ? true : s === 'false' ? false : s === 'null' ? null : Number(s), i: i + s.length, done: true };
  }
  function object(t, i) {
    const out = {};
    i = ws(t, i);
    if (t[i] === '}') return { v: out, i: i + 1, done: true };
    while (i < t.length) {
      i = ws(t, i);
      if (i >= t.length) break;
      if (t[i] !== '"') throw new SyntaxError('expected a key');
      const k = string(t, i + 1);
      if (!k.done) break;
      i = ws(t, k.i);
      if (i >= t.length) break;
      if (t[i] !== ':') throw new SyntaxError('expected a colon');
      const val = value(t, i + 1);
      if (val.done) out[k.v] = val.v;
      else {
        if (val.v !== INCOMPLETE) out[k.v] = { [INCOMPLETE]: val.v };
        return { v: out, i: t.length, done: false };
      }
      i = ws(t, val.i);
      if (i >= t.length) break;
      if (t[i] === '}') return { v: out, i: i + 1, done: true };
      if (t[i] !== ',') throw new SyntaxError('expected a comma');
      i++;
    }
    return { v: out, i: t.length, done: false };
  }
  function array(t, i) {
    const out = [];
    i = ws(t, i);
    if (t[i] === ']') return { v: out, i: i + 1, done: true };
    while (i < t.length) {
      const val = value(t, i);
      if (!val.done) {
        if (val.v !== INCOMPLETE) out[INCOMPLETE] = val.v;
        return { v: out, i: t.length, done: false };
      }
      out.push(val.v);
      i = ws(t, val.i);
      if (i >= t.length) break;
      if (t[i] === ']') return { v: out, i: i + 1, done: true };
      if (t[i] !== ',') throw new SyntaxError('expected a comma');
      i++;
    }
    return { v: out, i: t.length, done: false };
  }

  // A field of a partly read object: its value when finished, else undefined.
  const finished = (o, k) => (o && Object.prototype.hasOwnProperty.call(o, k) && !(o[k] && o[k][INCOMPLETE] !== undefined) ? o[k] : undefined);

  function reader(opts = {}) {
    const max = opts.maxChars || MAX_CHARS;
    let text = '';
    let tooLong = false;
    let view = { headline: null, claims: [], fix: null, tooLong: false };

    function look() {
      const start = text.indexOf('{');
      if (start < 0) return;
      let r;
      try {
        r = object(text, start + 1);
      } catch (_) {
        return; // end() reports it; the view keeps what was already shown
      }
      const o = r.v;
      const headline = finished(o, 'headline');
      let claims = finished(o, 'claims');
      // A claims array that is still open: show its entries that closed.
      if (claims === undefined && o.claims && o.claims[INCOMPLETE] !== undefined) claims = o.claims[INCOMPLETE];
      const fix = finished(o, 'fix');
      view = {
        headline: typeof headline === 'string' ? headline : view.headline,
        claims: Array.isArray(claims) && claims.length >= view.claims.length ? claims.slice() : view.claims,
        fix: fix && typeof fix === 'object' ? fix : view.fix,
        tooLong: false,
      };
    }

    function push(chunk) {
      if (tooLong) return view;
      text += String(chunk == null ? '' : chunk);
      if (text.length > max) {
        tooLong = true;
        view = { ...view, tooLong: true };
        return view;
      }
      // Only a closing quote, brace or bracket can finish something new.
      if (/["}\]]/.test(chunk)) look();
      return view;
    }

    function end() {
      if (tooLong) return { answer: null, error: `the answer was longer than ${max} characters` };
      const start = text.indexOf('{');
      if (start < 0) return { answer: null, error: 'the answer has no JSON object' };
      try {
        const r = object(text, start + 1);
        if (!r.done) return { answer: null, error: 'the answer stopped before the JSON was complete' };
        return { answer: r.v, error: null };
      } catch (e) {
        return { answer: null, error: 'the answer is not valid JSON (' + e.message + ')' };
      }
    }

    return { push, end, text: () => text };
  }

  return { reader, MAX_CHARS };
})();
if (typeof module !== 'undefined') module.exports = DFAIStream;
