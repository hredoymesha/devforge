// Two texts line by line, as a unified diff. It runs in panel/diffworker.mjs.
// Myers' diff keeps a trace of every step: 400 MB for a long file with many changes. This one keeps two rows of
// numbers, looks for the middle of the shortest way and does the same with each half. Before that, lines that are in
// one text only are set aside and lines that are there once in each are paired, so there is little between them.
export const MAX = { lines: 200000, steps: 40e6 };
const AROUND = 3; // lines shown before and after a change
const LONG = 300; // characters: code that people wrote rarely has such lines

// The lines without what ends them, and where each starts. open: the last one has no end.
function split(text) {
  const list = [];
  const starts = [];
  const nl = /\r\n|\n|\r/g;
  let at = 0;
  for (let m = nl.exec(text); m; m = nl.exec(text)) {
    list.push(text.slice(at, m.index));
    starts.push(at);
    at = nl.lastIndex;
  }
  const open = at < text.length;
  if (open) {
    list.push(text.slice(at));
    starts.push(at);
  }
  return { list, starts, open };
}

// Whether most of a text is in long lines.
export function minified(text) {
  let long = 0;
  for (let at = 0; at < text.length; ) {
    const nl = text.indexOf('\n', at);
    const end = nl < 0 ? text.length : nl;
    if (end - at > LONG) long += end - at;
    at = end + 1;
  }
  return long > text.length / 2;
}

// The same line has the same number in both texts.
function number({ list, open }, known) {
  return Int32Array.from(list, (line, i) => {
    const key = open && i === list.length - 1 ? line + '\n' : line;
    let n = known.get(key);
    if (n === undefined) known.set(key, (n = known.size));
    return n;
  });
}

// The lines that are there once in each, as places [i, j] in the order of both: the longest row of them.
function anchors(a, b, count) {
  const [inA, inB, at] = [new Int32Array(count), new Int32Array(count), new Int32Array(count)];
  for (const n of a) inA[n]++;
  b.forEach((n, j) => {
    inB[n]++;
    at[n] = j;
  });
  const own = [];
  a.forEach((n, i) => inA[n] === 1 && inB[n] === 1 && own.push(i));
  const place = (m) => at[a[own[m]]];
  const ends = []; // ends[n]: the last one of the best row of n + 1
  const before = new Int32Array(own.length).fill(-1);
  for (let m = 0; m < own.length; m++) {
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (place(ends[mid]) < place(m)) low = mid + 1;
      else high = mid;
    }
    if (low) before[m] = ends[low - 1];
    ends[low] = m;
  }
  const out = [];
  for (let m = ends.length ? ends[ends.length - 1] : -1; m >= 0; m = before[m]) out.push([own[m], place(m)]);
  return out.reverse();
}

// gone and came get a 1 for each line that is only in a, or only in b. True when it took too many steps: then a part
// counts as changed from end to end.
function differ(a, b, count, gone, came, steps) {
  let rough = false;
  let fore = new Int32Array(0);
  let back = fore;
  const todo = [];
  function part(a0, a1, b0, b1) {
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) a0++, b0++;
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) a1--, b1--;
    if (a0 < a1 && b0 < b1) todo.push([a0, a1, b0, b1]);
    else {
      gone.fill(1, a0, a1);
      came.fill(1, b0, b1);
    }
  }
  // Where the shortest way through a part crosses its middle, or null.
  function middle(a0, a1, b0, b1) {
    const n = a1 - a0;
    const m = b1 - b0;
    const max = (n + m + 1) >> 1;
    const zero = max + 1;
    const size = 2 * max + 3;
    if (fore.length < size) [fore, back] = [new Int32Array(size), new Int32Array(size)];
    fore.fill(-1, 0, size);
    back.fill(-1, 0, size);
    fore[zero + 1] = back[zero + 1] = 0;
    const delta = n - m;
    const odd = delta & 1;
    let [f0, f1, r0, r1] = [0, 0, 0, 0]; // ways past an edge are not followed any more
    for (let d = 0; d <= max; d++) {
      if ((steps -= d + 1) < 0) return null;
      for (let k = f0 - d; k <= d - f1; k += 2) {
        let x = k === -d || (k !== d && fore[zero + k - 1] < fore[zero + k + 1]) ? fore[zero + k + 1] : fore[zero + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && a[a0 + x] === b[b0 + y]) x++, y++;
        fore[zero + k] = x;
        const met = zero + delta - k;
        if (x > n) f1 += 2;
        else if (y > m) f0 += 2;
        else if (odd && met >= 0 && met < size && back[met] >= 0 && x >= n - back[met]) return [a0 + x, b0 + y];
      }
      for (let k = r0 - d; k <= d - r1; k += 2) {
        let x = k === -d || (k !== d && back[zero + k - 1] < back[zero + k + 1]) ? back[zero + k + 1] : back[zero + k - 1] + 1;
        let y = x - k;
        while (x < n && y < m && a[a1 - 1 - x] === b[b1 - 1 - y]) x++, y++;
        back[zero + k] = x;
        const met = zero + delta - k;
        if (x > n) r1 += 2;
        else if (y > m) r0 += 2;
        else if (!odd && met >= 0 && met < size && fore[met] >= n - x) return [a0 + fore[met], b0 + fore[met] - delta + k];
      }
    }
    return null;
  }
  let [i, j] = [0, 0];
  for (const [x, y] of [...anchors(a, b, count), [a.length, b.length]]) {
    part(i, x, j, y);
    [i, j] = [x, y];
  }
  while (todo.length) {
    const [a0, a1, b0, b1] = todo.pop();
    const at = middle(a0, a1, b0, b1);
    if (at) {
      part(a0, at[0], b0, at[1]);
      part(at[0], a1, at[1], b1);
    } else {
      rough = true;
      gone.fill(1, a0, a1);
      came.fill(1, b0, b1);
    }
  }
  return rough;
}

// { same }, { big: [lines of a, of b] }, or the changes:
// text: the diff. Of each line of it, what: 0 in both, 1 new, 2 gone, 3 not of the files; no: its number in its file;
// from: where it starts in the text of its file. added, removed, places: how many. rough: see differ().
export function compare(a, b, max = MAX) {
  const [as, bs] = [split(a), split(b)];
  const [n, m] = [as.list.length, bs.list.length];
  if (n > max.lines || m > max.lines) return { big: [n, m] };
  const known = new Map();
  const x = number(as, known);
  const y = number(bs, known);
  const has = (own) => own.reduce((all, k) => ((all[k] = 1), all), new Uint8Array(known.size));
  const [hasA, hasB] = [has(x), has(y)];
  const gone = x.map((k) => 1 - hasB[k]);
  const came = y.map((k) => 1 - hasA[k]);
  // Only what both have needs to be matched.
  const places = (flags) => Int32Array.from([...flags.keys()].filter((i) => !flags[i]));
  const [ax, bx] = [places(gone), places(came)];
  const [less, more] = [new Uint8Array(ax.length), new Uint8Array(bx.length)];
  const rough = differ(ax.map((i) => x[i]), bx.map((j) => y[j]), known.size, less, more, max.steps);
  less.forEach((f, i) => f && (gone[ax[i]] = 1));
  more.forEach((f, j) => f && (came[bx[j]] = 1));

  // The changes, [from, to, from, to], and those that are close together in one piece.
  const pieces = [];
  let count = 0;
  for (let i = 0, j = 0; i < n || j < m; i++, j++) {
    const [i0, j0] = [i, j];
    while (i < n && gone[i]) i++;
    while (j < m && came[j]) j++;
    if (i === i0 && j === j0) continue;
    count++;
    const last = pieces.at(-1);
    if (last && i0 - last.at(-1)[1] <= 2 * AROUND) last.push([i0, i, j0, j]);
    else pieces.push([[i0, i, j0, j]]);
  }
  if (!count) return { same: true };

  const out = [];
  const [what, no, from] = [[], [], []];
  const put = (line, kind, number = 0, start = 0) => {
    out.push(line);
    what.push(kind);
    no.push(number);
    from.push(start);
  };
  const line = (own, i, sign, kind) => {
    put(sign + own.list[i], kind, i + 1, own.starts[i]);
    if (own.open && i === own.list.length - 1) put('\\ No newline at end of file', 3);
  };
  const range = (start, end) => (end - start === 1 ? start + 1 : (end > start ? start + 1 : start) + ',' + (end - start));
  for (const piece of pieces) {
    const before = Math.min(AROUND, piece[0][0]);
    const [, a1, , b1] = piece.at(-1);
    const after = Math.min(AROUND, n - a1);
    let i = piece[0][0] - before;
    let j = piece[0][2] - before;
    put('@@ -' + range(i, a1 + after) + ' +' + range(j, b1 + after) + ' @@', 3);
    for (const [i0, i1, j0, j1] of [...piece, [a1 + after, 0, 0, 0]]) {
      for (; i < i0; i++, j++) line(bs, j, ' ', 0);
      for (; i < i1; i++) line(as, i, '-', 2);
      for (j = Math.max(j, j0); j < j1; j++) line(bs, j, '+', 1);
    }
  }
  const sum = (flags) => flags.reduce((all, f) => all + f, 0);
  return { text: out.join('\n') + '\n', what: Uint8Array.from(what), no: Int32Array.from(no), from: Int32Array.from(from), added: sum(came), removed: sum(gone), places: count, rough };
}

// Where values that look like secrets are in the changes. as, bs: those of the whole texts, see DFExportGuard: of a
// value over many lines there can be one line in the changes, and that looks like nothing.
// safe: [from, to, type] in the text of the changes. kinds: each value once, with its first line there, as it is
// numbered in its own file, and whether that is a line that is gone.
export function cover({ text, what, no, from }, as, bs) {
  const safe = [];
  const kinds = [];
  const named = new Set();
  const next = new Map([[as, 0], [bs, 0]]);
  for (let i = 0, at = 0; i < what.length; i++) {
    const nl = text.indexOf('\n', at);
    const end = nl < 0 ? text.length : nl;
    const spans = what[i] === 2 ? as : bs;
    const [start, stop] = [from[i], from[i] + end - at - 1];
    if (what[i] !== 3) {
      let n = next.get(spans);
      while (n < spans.length && spans[n].end <= start) n++;
      next.set(spans, n);
      for (; n < spans.length && spans[n].start < stop; n++) {
        const { type, label, severity } = spans[n];
        safe.push([at + 1 + Math.max(0, spans[n].start - start), at + 1 + Math.min(stop, spans[n].end) - start, type]);
        if (!named.has(spans[n])) kinds.push({ type, label, severity, line: no[i], gone: what[i] === 2 });
        named.add(spans[n]);
      }
    }
    at = end + 1;
  }
  return { safe, kinds };
}
