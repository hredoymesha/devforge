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

  // The files that can be searched, each address once: not pictures, sound and other files without text, and not an
  // error page. Of the original files those whose text came with their source map.
  function files(list) {
    const seen = new Set();
    return list.filter((f) => {
      if (f.kind === 'source') return f.text !== undefined;
      if (['font', 'media', 'wasm', 'failed'].includes(f.kind) || (f.kind === 'image' && !/\.svg$/i.test(f.url.split('?')[0]))) return false;
      return f.inline || (!seen.has(f.url) && seen.add(f.url));
    });
  }

  // list: [{ id, name, title, count, open, hits }], a file each. As rows for DFSources.rows. under: the key of the row
  // they are in, if any.
  const tree = (list, under = '') =>
    list.map((f) => {
      const key = under + 'find ' + f.id;
      return { key, type: 'found', label: f.name, title: f.title, open: f.open, found: f, kids: f.hits.map((hit, i) => ({ key: key + ' ' + i, type: 'hit', label: hit.before + hit.hit + hit.after, title: 'Line ' + hit.line + ' of ' + f.title, hit, found: f })) };
    });

  // Many original files are called index.js, so they are named with their folders.
  const nameOf = (f) => (f.kind === 'source' ? [...f.dirs, f.name].join('/') : f.name);
  const titleOf = (f) => (f.kind === 'source' ? f.path + ' (source map of ' + f.by + ')' : f.url || f.name);

  // All places of a plain text in one file, whatever the case, for the file view: { list: where they start, more }.
  function places(text, what, max = 100000) {
    const list = [];
    const { source, flags } = compile(what);
    for (const m of what ? text.matchAll(new RegExp(source, flags)) : []) {
      if (list.length >= max) return { list, more: true };
      list.push(m.index);
    }
    return { list, more: false };
  }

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
  // bare: original files without their text.
  function notes({ slow, missed, state, reloaded, bare }) {
    const some = missed.slice(0, 3).map((m) => m.name + ' (' + m.why + ')').join(', ') + (missed.length > 3 ? ' and ' + (missed.length - 3) + ' more' : '');
    return [
      missed.length && many(missed.length, 'file') + (missed.length === 1 ? ' was' : ' were') + ' not searched: ' + some + '.',
      slow.length && state === 'done' && 'Given up after ' + MAX.secs + ' seconds: ' + slow.slice(0, 3).join(', ') + (slow.length > 3 ? ' and ' + (slow.length - 3) + ' more' : '') + '. The rest was searched.',
      bare && many(bare, 'original file') + (bare === 1 ? ' was' : ' were') + ' not searched: the source map does not hold ' + (bare === 1 ? 'its' : 'their') + ' text.',
      reloaded && 'The page was loaded again after this search.',
    ].filter(Boolean);
  }

  // What is asked of a search, and whether the fields still ask the same as the results on show.
  const same = (a, b) => a.text === b.text && ['regex', 'word', 'match'].every((k) => !a[k] === !b[k]);

  // The values that look like secrets in the results, each once, as DFExportGuard lists them.
  function secrets(list) {
    const seen = new Set();
    const out = [];
    for (const f of list)
      for (const x of f.hits)
        for (const { type, label, severity, start } of x.safe ? x.safe.kinds : []) {
          const key = f.id + ' ' + start;
          if (!seen.has(key)) out.push({ type, label, severity, file: f.name, line: x.line });
          seen.add(key);
        }
    return out;
  }

  // A text as code in Markdown, also when it has backticks of its own.
  function tick(s) {
    const own = s.replace(/\s/g, ' ');
    const fence = '`'.repeat(1 + Math.max(0, ...(own.match(/`+/g) || []).map((x) => x.length)));
    return fence + (/^`|`$|^ .* $/.test(own) ? ' ' + own + ' ' : own) + fence;
  }

  // The results as a file. page: its address, at: the time. choice: what to do with values that look like secrets,
  // 'mask' or 'keep', and found: a line on each of them. format: 'md' or 'json'.
  function report(job, { page, at, reloaded, choice, found, format }) {
    const { look, list } = job;
    const hide = choice === 'mask';
    const how = [look.regex && 'regular expression', look.match && 'match case', look.word && 'whole word'].filter(Boolean);
    const own = hide && list.some((f) => f.hits.some((x) => x.safe && x.safe.named));
    const what = own ? '[REDACTED]' : look.text;
    const about = [say(job), ...notes({ ...job, reloaded })];
    const n = found.length;
    const check = !n ? '' : many(n, 'value') + (n === 1 ? ' that looks like a secret' : ' that look like secrets') + (hide ? (n === 1 ? ' was' : ' were') + ' replaced with [REDACTED:type].' : (n === 1 ? ' is' : ' are') + ' still in this file. Treat it as sensitive.');
    const piece = (x) => (hide && x.safe) || x;
    if (format === 'json')
      return (
        JSON.stringify(
          {
            kind: 'devforge-search-results',
            page,
            savedAt: at,
            search: { text: what, regex: !!look.regex, matchCase: !!look.match, wholeWord: !!look.word },
            results: job.count,
            listed: job.kept,
            filesSearched: job.done,
            filesInAll: job.all,
            notes: about,
            ...(check ? { secretsCheck: { note: check, found } } : {}),
            files: list.map((f) => ({ name: f.name, from: f.title, results: f.count, listed: f.hits.map((x) => ({ line: x.line, before: piece(x).before, match: piece(x).hit, after: piece(x).after })) })),
          },
          null,
          2
        ) + '\n'
      );
    return [
      '# Search results',
      '',
      ...(check ? ['> Secrets check: ' + check, '', ...found.map((x) => '- ' + tick(x)), ''] : []),
      '- Page: ' + tick(page),
      '- Searched for: ' + tick(what) + (how.length ? ' (' + how.join(', ') + ')' : ''),
      '- Saved: ' + at,
      '',
      ...about,
      ...list.flatMap((f) => ['', '## ' + tick(f.name), '', tick(f.title) + ', ' + many(f.count, 'result'), '', ...f.hits.map((x) => '- Line ' + num(x.line) + ': ' + tick(piece(x).before + piece(x).hit + piece(x).after))]),
      '',
    ].join('\n');
  }

  return { MAX, compile, files, nameOf, titleOf, places, tree, still, say, notes, same, secrets, report };
})();
if (typeof module !== 'undefined') module.exports = DFSearch;
