// Two loads of one page, file by file: which files belong together, what became of each, and what the Sources tab
// says and lists about it. Pure, so a Node test can check it. panel/sourceloads.js reads the files.
// A is the load the user kept, B the one in front. Each is a list of entries: see list(). The panel adds what it
// read: { hash, len, own, type, bytes }, or failed or why, a few words on what went wrong or was left out.
const DFLoads = (() => {
  const Search = typeof DFSearch !== 'undefined' ? DFSearch : require('./search.js');
  const MAX = { bytes: 50 * 1024 * 1024 }; // read for one load, and so kept of A
  const OPEN = 200; // a longer group starts closed
  const num = (n) => n.toLocaleString('en-US');
  const many = (n, what) => num(n) + ' ' + what + (n === 1 ? '' : 's');

  // The files of the page, each address once, without the original ones. read: its content counts.
  function list(files) {
    const own = files.filter((f) => f.kind !== 'source');
    const texts = new Set(Search.files(own));
    const seen = new Set();
    return own
      .filter((f) => f.inline || (!seen.has(f.url) && seen.add(f.url)))
      .map((file) => {
        const { id, url, inline, frame, name, path, kind, size, status, truncated } = file;
        const failed = kind === 'failed' ? 'HTTP ' + status : undefined;
        return { id, url, inline, frame, name, path, kind, size, status, truncated, file, failed, read: !failed && texts.has(file) };
      });
  }
  // For A: the file itself can hold its text, and that is not counted.
  const kept = (e) => ({ ...e, file: undefined });

  // A word, or words put together, with a number after it: carousel, MyCanvas, es2015, 3.
  const WORD = /^(?:[A-Za-z]?[a-z]+(?:[A-Z][a-z]+)*|[A-Z]+)?\d*$/;
  // How often a text goes from small letters to capitals, digits or signs.
  const turns = (s) => s.replace(/[a-z]+/g, 'a').replace(/[A-Z]+/g, 'b').replace(/\d+/g, '1').length - 1;
  // Whether part of a name looks like a hash. Digits alone can be the number of a picture.
  function isHash(s, picture) {
    if (/^\d+$/.test(s)) return s.length >= 8 && !picture;
    if (/^[\da-f]+$/i.test(s) && /\d/.test(s)) return s.length >= 8 || (s.length >= 4 && turns(s) > 1);
    if (/^([a-f]{8,}|[A-Z2-7]{8})$/.test(s)) return true;
    return /^[\w-]{8,}$/.test(s) && turns(s) > 2 && !s.split(/[-_]/).every((x) => WORD.test(x));
  }
  const VERSION = /^(v|ver|version|rev|hash|build|ts|cb|_)$/i;
  const HASH = '*';

  // An address with a star for each hash or version in its name and query, or null when it has none. bare: nothing
  // else is in the name.
  function pattern({ url, kind }) {
    const u = new URL(url);
    const cut = u.pathname.lastIndexOf('/') + 1;
    const picture = kind === 'image';
    const parts = u.pathname.slice(cut).split('.');
    const star = (part, i) => {
      if (i && i === parts.length - 1) return part;
      // Some hashes have - and _ in them, and eight characters.
      const tail = part.slice(-8);
      if (/[-_]/.test(tail) && (part.length === 8 || part.at(-9) === '-') && isHash(tail, picture)) return part.slice(0, -8) + HASH;
      return part.replace(/[^-_~]+/g, (x) => (isHash(x, picture) ? HASH : x));
    };
    const name = parts.map(star).join('.');
    const query = u.search.slice(1).split('&').map((x) => {
      const at = x.indexOf('=');
      const value = x.slice(at + 1);
      return (at < 0 ? isHash(x) || /^[\d.]+$/.test(x) : VERSION.test(x.slice(0, at)) || (!picture && isHash(value))) ? x.slice(0, at + 1) + HASH : x;
    });
    const key = u.origin + u.pathname.slice(0, cut) + name + '?' + query.join('&');
    if (!key.includes(HASH) || key === u.origin + u.pathname + '?' + u.search.slice(1)) return null;
    return { key, bare: name.includes(HASH) && !/[^\W_]/.test(name.replace(/\.(js|mjs|css|map|min|module|\w+$)(?=\.|$)/g, '')) };
  }

  const sizeOf = (e) => (e.len === undefined ? e.size : e.len);
  // What became of a file that both loads have. renamed: under another address.
  function meet(a, b, renamed) {
    const as = (what, why) => ({ what, a, b, why });
    if (a.failed || b.failed) return as('failed');
    if (a.hash && b.hash) return a.hash === b.hash ? as('same') : a.own !== b.own ? as('skipped', 'read with your cookies only one of the two times') : as('changed');
    if (a.read || b.read) return as('skipped', a.why ? 'not kept in A: ' + a.why : b.why || 'not read both times');
    if (renamed) return as('changed');
    if (a.size === null || b.size === null) return as('skipped', 'its size is not known');
    return as(a.size === b.size ? 'same' : 'changed');
  }
  const alone = (a, b, why) => ({ what: (a || b).failed ? 'failed' : a ? 'removed' : 'added', a, b, why });

  // Inline code has no address. What is the same is found wherever it moved to. The rest belongs together by its
  // place only, as long as there is as much of it as before.
  function inlines(a, b) {
    const where = (e) => e.frame + ' ' + /inline:(\w+)/.exec(e.id)[1];
    const out = [];
    for (const group of new Set([...a, ...b].map(where))) {
      const as = a.filter((e) => where(e) === group);
      const bs = b.filter((e) => where(e) === group);
      const free = new Map();
      for (const y of bs) if (y.hash) free.set(y.hash, [...(free.get(y.hash) || []), y]);
      const met = new Map();
      for (const x of as) if (x.hash && (free.get(x.hash) || []).length) met.set(x, free.get(x.hash).shift());
      const taken = new Set(met.values());
      const rest = new Map(bs.filter((y) => !taken.has(y)).map((y) => [y.id, y]));
      for (const x of as) if (!met.has(x) && as.length === bs.length && rest.has(x.id)) {
        met.set(x, rest.get(x.id));
        rest.delete(x.id);
      }
      const lost = as.some((x) => !met.has(x));
      const why = lost && rest.size ? 'inline code has no name, and its number changed' : undefined;
      for (const x of as) out.push(met.has(x) ? meet(x, met.get(x)) : alone(x, null, why));
      for (const y of rest.values()) out.push(alone(null, y, why));
    }
    return out;
  }

  // Every file of the two loads once: [{ what, a, b, why }].
  function diff(a, b) {
    const [as, bs] = [a, b].map((l) => l.filter((e) => !e.inline));
    const now = new Map(bs.map((e) => [e.url, e]));
    const out = [];
    const gone = [];
    for (const x of as) {
      const y = now.get(x.url);
      if (y) out.push(meet(x, y));
      else gone.push(x);
      now.delete(x.url);
    }
    // A new name. It is clear only when one file in each load, whatever became of it, has such a name.
    const names = new Map([...as, ...bs].map((e) => [e, pattern(e)]));
    const count = (l) => l.reduce((m, e) => (names.get(e) ? m.set(names.get(e).key, [...(m.get(names.get(e).key) || []), e]) : m), new Map());
    const [inA, inB, goneBy, newBy] = [as, bs, gone, [...now.values()]].map(count);
    const path = (e) => e.url.split('?')[0];
    const ways = [gone, [...now.values()]].map((l) => new Set(l.map(path)));
    const why = (e, others, way) => {
      const p = names.get(e);
      return p && others.has(p.key) ? (p.bare ? 'its name is only a hash' : 'more than one file fits') : way.has(path(e)) ? 'the same address with another query' : undefined;
    };
    for (const x of gone) {
      const p = names.get(x);
      const [y] = (p && newBy.get(p.key)) || [];
      if (y && !p.bare && inA.get(p.key).length === 1 && inB.get(p.key).length === 1) {
        out.push(meet(x, y, true));
        now.delete(y.url);
      } else out.push(alone(x, null, why(x, newBy, ways[1])));
    }
    for (const y of now.values()) out.push(alone(null, y, why(y, goneBy, ways[0])));
    return out.concat(inlines(a.filter((e) => e.inline), b.filter((e) => e.inline)));
  }

  const GROUPS = [['changed', 'Changed'], ['added', 'Added'], ['removed', 'Removed'], ['failed', 'Failed'], ['skipped', 'Not compared'], ['same', 'Unchanged']];
  const ALWAYS = ['changed', 'added', 'removed', 'same'];

  // The facts of one row. size: how a number of bytes is written.
  function said({ what, a, b, why }, size) {
    if (what === 'failed') return [a && a.failed && 'A: ' + a.failed, b && b.failed && 'now: ' + b.failed].filter(Boolean).join(', ');
    if (what === 'skipped') return why;
    const [x, y] = [a, b].map((e) => e && sizeOf(e));
    const say = (n) => (n === null ? 'size unknown' : size(n));
    if (what !== 'changed') return say(b ? y : x) + (why ? ', not paired: ' + why : '');
    if (x === y) return say(x) + (b.hash ? ', other content' : ', new name');
    // Two sizes that are rounded to the same say nothing.
    return say(x) === say(y) ? num(x) + ' B → ' + num(y) + ' B' : say(x) + ' → ' + say(y);
  }

  // As rows for DFSources.rows: a group for each, in it the files.
  function tree(items, size) {
    return GROUPS.map(([what, label]) => {
      const own = items.filter((x) => x.what === what);
      const node = { key: 'load ' + what, type: 'group', label, title: null, count: own.length, open: what !== 'same' && what !== 'skipped' && own.length <= OPEN };
      if (!own.length) return ALWAYS.includes(what) && node;
      const kids = own.map((x) => {
        const { a, b } = x;
        const e = b || a;
        return { key: node.key + ' ' + e.id, type: 'file', pair: x, label: a && b && a.url !== b.url ? a.name + ' → ' + b.name : e.name, title: e.url || null, said: said(x, size), file: b ? b.file : { ...a, old: true } };
      });
      return { ...node, kids };
    }).filter(Boolean);
  }

  function say(items) {
    const n = Object.fromEntries(GROUPS.map(([what]) => [what, items.filter((x) => x.what === what).length]));
    return num(n.changed) + ' changed, ' + num(n.added) + ' added, ' + num(n.removed) + ' removed, ' + num(n.same) + ' unchanged' + (n.failed ? ', ' + num(n.failed) + ' failed' : '') + (n.skipped ? ', ' + num(n.skipped) + ' not compared' : '') + '.';
  }

  const some = (l, word) => l.slice(0, 3).map((e) => e.name + ' (' + word(e) + ')').join(', ') + (l.length > 3 ? ' and ' + num(l.length - 3) + ' more' : '') + '.';
  const unkept = (a) => {
    const l = a.list.filter((e) => e.why);
    return l.length && many(l.length, 'file') + (l.length === 1 ? ' was not kept in A, so it' : ' were not kept in A, so they') + ' cannot be compared: ' + some(l, (e) => e.why);
  };

  // Whether the page in front, { tab, page, of }, is the one A is of.
  const at = (a, here) => a.tab === here.tab && a.page === here.page;
  const belongs = (a, here) => !!a && a.state === 'done' && at(a, here);
  // For an A of another page: which one.
  function another(a, here) {
    const u = new URL(a.page);
    const where = u.host + u.pathname + u.search;
    return 'another ' + (a.tab === here.tab ? 'address in this tab, ' : 'tab, ') + (where.length > 80 ? where.slice(0, 79) + '…' : where);
  }
  const then = (a, size) => 'this page as it was at ' + a.at + ': ' + many(a.list.length, 'file') + ', ' + size(a.size) + ' kept.';
  // What the panel says about A, a line each. old: the A that stays until the one that is read is complete.
  function about(a, here, size, old) {
    if (a.state === 'busy') {
      const line = 'Reading ' + num(a.done) + ' of ' + many(a.all, 'file') + ' for ' + (old ? 'a new A.' : 'A.');
      return old ? [line, 'Until it is complete, A stays ' + (at(old, here) ? then(old, size) : 'that of ' + another(old, here) + ', of ' + old.at + '.')] : [line];
    }
    if (!at(a, here)) return ['A belongs to ' + another(a, here) + ', so it is not compared with this page. Keeping this load takes its place.'];
    const failed = a.list.filter((e) => e.failed);
    return [
      'A is ' + then(a, size) + (a.of === here.of ? ' Now load the page again, then click Compare with A.' : ''),
      unkept(a),
      failed.length && many(failed.length, 'file') + ' failed in A: ' + some(failed, (e) => e.failed),
    ].filter(Boolean);
  }

  // Why the reading of A ended before it was complete, and what is there now. limit: what A may hold.
  const ENDS = { load: 'The page was loaded again', away: 'Another page came to the front', tab: 'Chrome replaced the tab' };
  const AGAIN = ' Click Keep this load as A once more';
  function ended(why, old, limit) {
    if (why === 'stop') return old ? 'Stopped. The A of ' + old.at + ' stays.' : 'Stopped. Nothing was kept as A.';
    if (why === 'full') return 'The A of ' + old.at + ' and the new one are over ' + limit + ' together, so the older one stays.' + AGAIN + ' to let it go first.';
    return ENDS[why] + ' before ' + (old ? 'the new A was complete, so the A of ' + old.at + ' stays.' : 'A was complete, so nothing was kept.') + (why === 'load' ? AGAIN + '.' : '');
  }

  // What to know about a comparison. cut: the list of a load is known to miss files.
  const notes = ({ list: items }, a, now) =>
    [
      'The files were fetched again, so A and B are what the server gave at those two moments, not what the page got.',
      items.some((x) => !(x.a || x.b).read && !(x.a || x.b).failed) && 'Pictures, fonts, sound, video and WebAssembly were not downloaded, only their address, size and status count.',
      items.some((x) => !x.a || !x.b) && 'A page can load more files after its list was read. Read again, under All files, reads the list anew.',
      a.of === now.of && 'The page was not loaded again since A was kept, so the list of files is the same.',
      (a.cut || now.cut) && 'The list of files is not complete in one of the two loads (the notes under All files say why), so a file can be called added or removed that is not.',
      unkept(a),
    ].filter(Boolean);
  const cut = ({ limits, unread }) => Object.values(limits).some(Boolean) || !!(unread.access || unread.browser);

  // One file of the two line by line: see panel/sourcediff.js. was, now: the times of A and of the comparison.
  const NOT = 'This file cannot be compared line by line: ';
  const LINES = 200000; // as in lib/linediff.mjs
  // Why it cannot be done, '' when it can, or null when there is nothing to compare.
  function cannot({ what, a, b }) {
    if (!a || !b || what === 'same') return null;
    const why =
      (a.failed && 'A could not load it (' + a.failed + ')') ||
      (b.failed && 'it did not load for the comparison (' + b.failed + ')') ||
      (a.why && 'A does not hold it (' + a.why + ')') ||
      (b.why && 'it was not read for the comparison (' + b.why + ')') ||
      (!(a.bytes && b.hash) && 'it is not text');
    return why ? NOT + why + '.' : '';
  }

  const PRINTED = 'Both were pretty-printed first, so the line numbers are not those of the files.';
  // What came of it, in one sentence and some notes. r: what panel/diffworker.mjs found, or binary, slow or failed.
  // now: { hash, len, own } of the file as it was read for this.
  function changes(r, { a, b, was, now: then }, now, size) {
    const other = now.hash !== b.hash;
    const anew = other && 'The server sent another file just now than for the comparison at ' + then + '. This is A next to the file of now.';
    if (r.text)
      return {
        said: 'Changes from A, kept at ' + was + ', to this load: ' + many(r.added, 'line') + ' added, ' + many(r.removed, 'line') + ' removed, in ' + many(r.places, 'place') + '.',
        notes: [
          'Lines that start with - are only in A, lines that start with + only in this load.',
          r.printed && PRINTED,
          r.unprinted && 'They cannot be pretty-printed without changing their code, so they are compared as they came.',
          r.rough && 'Some parts have too many differences to match each line, so all lines of those parts are listed.',
          anew,
          a.own !== now.own && 'Only one of the two was read with your cookies, so they can differ for that reason.',
        ].filter(Boolean),
      };
    const again = now.hash === a.hash;
    const said = again
      ? 'The server sent the file of A again just now, so there is no difference any more.'
      : r.same
        ? r.printed
          ? 'After pretty-printing the two are the same: only white space outside of strings is different.'
          : 'Every line is the same. Only the line ends or the encoding are different.'
        : r.big
          ? 'This file is too big to compare line by line: it has ' + many(r.big[0], 'line') + ' in A and ' + many(r.big[1], 'line') + ' now, and the limit is ' + num(LINES) + '.'
          : r.slow
            ? 'Comparing this file line by line took too long, so it was stopped.'
            : r.binary
              ? NOT + 'it is not text.'
              : 'This file could not be compared line by line.';
    const facts = (who, e) => who + ': ' + size(e.len) + ', SHA-256 ' + e.hash;
    return { said, notes: [facts('A, kept at ' + was, a), facts('Now', now), again ? 'For the comparison at ' + then + ' it sent another one.' : anew].filter(Boolean) };
  }

  // The changes as a file for an editor or for `patch`. choice, found: what the Secrets check was told and found.
  function patch(r, { a, b, was }, choice, found) {
    let text = '';
    let at = 0;
    for (const [from, to, type] of choice === 'mask' ? r.safe : []) {
      text += r.text.slice(at, from) + '[REDACTED:' + type + ']';
      at = to;
    }
    const one = found.length === 1;
    const check = num(found.length) + (one ? ' value that looks like a secret ' : ' values that look like secrets ');
    return [
      'Changes of ' + (b.url || b.name),
      'A was kept at ' + was + ', the other one read at ' + r.read + '.',
      ...(r.printed ? [PRINTED] : []),
      ...(found.length ? ['Secrets check: ' + check + (choice === 'mask' ? (one ? 'was' : 'were') + ' replaced with [REDACTED:type].' : (one ? 'is' : 'are') + ' still in this file. Treat it as sensitive.'), ...found.map((x) => '  ' + x)] : []),
      '--- ' + a.name,
      '+++ ' + b.name,
      text + r.text.slice(at),
      '',
    ].join('\n');
  }

  return { MAX, list, kept, diff, tree, said, say, notes, about, ended, belongs, cut, cannot, changes, patch };
})();
if (typeof module !== 'undefined') module.exports = DFLoads;
