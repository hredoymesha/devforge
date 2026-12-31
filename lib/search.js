// Search in all files of the Sources tab: what is looked for as a pattern, and what the panel says and lists
// about the results. Pure, so a Node test can check it. The search itself is in lib/searchtext.mjs.
const DFSearch = (() => {
  // hits: results that are listed. secs: how long one file may take. tries: files that may take longer before
  // the search stops. bytes: read in one search.
  const MAX = { hits: 5000, secs: 5, tries: 2, bytes: 50 * 1024 * 1024, chars: 1000 };

  // What makes a word. \w knows English only; the two signs left out end a sentence in Bengali and Hindi.
  const WORD = '[\\w\\u00aa\\u00b5\\u00ba\\u00c0-\\u0963\\u0966-\\u1fff\\u2c00-\\u2dff\\u3040-\\ud7ff\\uf900-\\ufaff]';
  const START = '(?:(?<!' + WORD + ')|(?!' + WORD + '))';
  const END = '(?:(?!' + WORD + ')|(?<!' + WORD + '))';

  // { source, flags } for a RegExp, or { error }. match: the case counts.
  function compile(text, { regex, word, match } = {}) {
    const flags = match ? 'gm' : 'gim';
    let source = regex ? text : text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
    try {
      new RegExp(source, flags);
    } catch (e) {
      return { error: e.message.slice(e.message.lastIndexOf(': ') + 2) };
    }
    if (word) source = START + '(?:' + source + ')' + END;
    return { source, flags };
  }

  // The files that can be searched, each address once: not pictures, sound and other files without text, not an
  // error page, and not the original files.
  function files(list) {
    const seen = new Set();
    return list.filter((f) => {
      if (['font', 'media', 'wasm', 'failed', 'source'].includes(f.kind) || (f.kind === 'image' && !/\.svg$/i.test(f.url.split('?')[0]))) return false;
      return f.inline || (!seen.has(f.url) && seen.add(f.url));
    });
  }

  // list: [{ id, name, title, count, open, hits }], a file each. As rows for DFSources.rows.
  const tree = (list) =>
    list.map((f) => {
      const key = 'find ' + f.id;
      return { key, type: 'found', label: f.name, title: f.title, open: f.open, found: f, kids: f.hits.map((hit, i) => ({ key: key + ' ' + i, type: 'hit', label: hit.before + hit.hit + hit.after, title: 'Line ' + hit.line + ' of ' + f.title, hit, found: f })) };
    });

  const num = (n) => n.toLocaleString('en-US');
  const many = (n, what) => num(n) + ' ' + what + (n === 1 ? '' : 's');

  // Whether a result is still where it was, in a text that was read again.
  const still = (text, { at, hit }) => hit === '↵' || text.slice(at, at + hit.length).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '\ufffd').startsWith(hit.replace(/…$/, ''));

  // One line about a search. job: { state: busy, done, stopped, full, slow or bad, done and all in files, list, count:
  // results found, kept: results listed, empty, slow: names, why }.
  function say({ state, done, all, list, count, kept, empty, slow, why }) {
    const far = many(count, 'result') + ' so far.';
    if (state === 'bad') return 'The browser cannot run this pattern: ' + why + '.';
    if (state === 'busy') return 'Searching ' + num(done) + ' of ' + num(all) + '. ' + far;
    if (state === 'stopped') return 'Stopped after ' + num(done) + ' of ' + many(all, 'file') + '. ' + far;
    if (state === 'full') return 'One search reads ' + MAX.bytes / 1024 / 1024 + ' MB at most, so it paused after ' + num(done) + ' of ' + many(all, 'file') + '. ' + far;
    if (state === 'slow') return 'This pattern is too slow: it took over ' + MAX.secs + ' seconds in ' + slow.slice(-MAX.tries).join(' and in ') + ', so the search stopped after ' + num(done) + ' of ' + many(all, 'file') + '. ' + far;
    if (!count) return empty ? 'This pattern matches only empty places, so there is nothing to show.' : 'Nothing found in ' + many(all, 'file') + '.';
    return many(count, 'result') + ' in ' + num(list.length) + ' of ' + many(all, 'file') + '.' + (count > kept ? ' The first ' + num(kept) + ' are listed, ' + num(count - kept) + ' more are not.' : '');
  }

  // What was left out. missed: [{ name, why }]. reloaded: the page was loaded again since.
  function notes({ slow, missed, state, reloaded }) {
    const some = missed.slice(0, 3).map((m) => m.name + ' (' + m.why + ')').join(', ') + (missed.length > 3 ? ' and ' + (missed.length - 3) + ' more' : '');
    return [
      missed.length && many(missed.length, 'file') + (missed.length === 1 ? ' was' : ' were') + ' not searched: ' + some + '.',
      slow.length && state === 'done' && 'Given up after ' + MAX.secs + ' seconds: ' + slow.slice(0, 3).join(', ') + (slow.length > 3 ? ' and ' + (slow.length - 3) + ' more' : '') + '. The rest was searched.',
      reloaded && 'The page was loaded again after this search.',
    ].filter(Boolean);
  }

  return { MAX, compile, files, tree, still, say, notes };
})();
if (typeof module !== 'undefined') module.exports = DFSearch;
