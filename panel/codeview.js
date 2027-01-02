// A read-only box for a long text. Only the rows on screen are in the page, so a file of 100,000 lines
// costs no more than a short one.
const CODE_MORE = 12; // rows drawn above and below the ones on screen
const CODE_KINDS = ['', 'comment', 'string', 'number', 'keyword', 'name']; // as in lib/codecolor.mjs
const CODE_WAIT = 60000; // ms for one piece of work on a file

// One piece of work in panel/codeworker.mjs, or in the worker `file` names. done hears { text } when it was pretty
// printed, then { marks }, or { failed } or { slow }. Returns a function that stops it.
function codeWork(job, done, file = 'panel/codeworker.mjs') {
  const worker = new Worker(DFTrusted.scriptUrl(file), { type: 'module' });
  const stop = () => {
    clearTimeout(timer);
    worker.terminate();
  };
  const end = (answer) => {
    stop();
    done(answer);
  };
  const timer = setTimeout(() => end({ slow: true }), CODE_WAIT);
  worker.onmessage = ({ data }) => (data.text === undefined ? end(data) : done(data));
  worker.onerror = () => end({ failed: true });
  worker.postMessage(job);
  return stop;
}

// moved(at, byUser) hears which character is at the top, cut(on) whether a row that is only a piece of a long line
// is on screen. The box has to be in the page when it gets a text.
function codeBox(moved, cut) {
  const sheet = h('div', { class: 'code-sheet' });
  const probe = h('span', { class: 'code-probe', 'aria-hidden': 'true' }, 'x'.repeat(50));
  const box = h('div', { class: 'code-box', tabindex: 0, role: 'region' }, probe, sheet);
  const drawn = new Map(); // row -> its element
  let l = null;
  let text = '';
  let wrap = true;
  let cols = 0;
  let chr = 7; // px, one column
  let tall = 18; // px, one row; more when Chrome is set to a bigger smallest font
  let top = 0; // the character at the top, also while the rows change
  let cutNow = false;
  let marks = null;
  let spot = null; // [from, to] in the text: the search result to point at
  let diff = null; // of changed lines, what each is and its number: see compare() in lib/linediff.mjs
  // The colours are drawn over the text without an element for each word: a row stays one piece of text.
  const names = [...CODE_KINDS, 'found'];
  const lights = names.map((name) => name && new Highlight());
  lights.forEach((light, n) => n && CSS.highlights.set('code-' + names[n], light));
  onLeave(() => names.forEach((name) => name && CSS.highlights.delete('code-' + name)));
  let side = [0, Infinity]; // the columns that have colours
  function paint(el) {
    const code = el.lastChild.firstChild;
    // With the high contrast colours of Windows every part would look selected.
    if (!marks || code.nodeType !== 3 || matchMedia('(forced-colors: active)').matches) return;
    el.dfColors = DFCode.colorsOf(l, el.dfRow, marks, ...side).map(([from, to, kind]) => {
      const range = new StaticRange({ startContainer: code, startOffset: from, endContainer: code, endOffset: to });
      lights[kind].add(range);
      return [kind, range];
    });
  }
  const unpaint = (el) => (el.dfColors || []).forEach(([kind, range]) => lights[kind].delete(range));
  function point(el) {
    if (el.dfSpot) lights[names.length - 1].delete(el.dfSpot);
    el.dfSpot = null;
    el.classList.remove('code-spot');
    const code = el.lastChild.firstChild;
    const start = l.starts[el.dfRow];
    if (!spot || code.nodeType !== 3 || spot[0] >= start + code.length || spot[1] <= start) return;
    el.classList.add('code-spot');
    el.dfSpot = new StaticRange({ startContainer: code, startOffset: Math.max(0, spot[0] - start), endContainer: code, endOffset: Math.min(code.length, spot[1] - start) });
    lights[names.length - 1].add(el.dfSpot);
  }

  const rowOf = (node) => {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    return el && sheet.contains(el) ? el.closest('.code-row') : null;
  };
  function make(i) {
    const first = !i || l.lines[i - 1] !== l.lines[i];
    const n = l.lines[i] - 1;
    const el = h('div', { class: 'code-row' + (diff ? ['', ' code-add', ' code-del', ' code-head'][diff.what[n]] || '' : '') }, h('span', { class: 'code-no', 'aria-hidden': 'true' }, first ? (diff ? diff.no[n] || '' : n + 1) : DFCode.isPiece(l, i) ? '↪' : ''), h('span', { class: 'code-text' }, DFCode.rowDrawn(l, i) || h('br')));
    el.dfRow = i;
    return el;
  }
  // Without wrapping the rows are long, so only the part on screen gets colours, and a screen on each side.
  function sideways() {
    const fit = box.clientWidth / chr;
    const left = wrap ? 0 : box.scrollLeft / chr;
    if (wrap ? side[1] === Infinity : left >= side[0] && left + fit <= side[1]) return;
    side = wrap ? [0, Infinity] : [Math.max(0, Math.floor(left - fit)), Math.ceil(left + fit * 2)];
    drawn.forEach(unpaint);
    drawn.forEach(paint);
  }
  // also: rows to draw besides the ones on screen.
  function draw(also = []) {
    if (!l) return;
    sideways();
    const from = Math.max(0, Math.floor(box.scrollTop / tall) - CODE_MORE);
    const to = Math.min(l.count, Math.ceil((box.scrollTop + box.clientHeight) / tall) + CODE_MORE);
    const want = new Set(also);
    for (let i = from; i < to; i++) want.add(i);
    // The ends of a selection stay, or it would be lost on the way.
    const s = getSelection();
    for (const n of s.isCollapsed ? [] : [s.anchorNode, s.focusNode]) if (rowOf(n)) want.add(rowOf(n).dfRow);
    for (const [i, el] of drawn)
      if (!want.has(i)) {
        unpaint(el);
        if (el.dfSpot) lights[names.length - 1].delete(el.dfSpot);
        el.remove();
        drawn.delete(i);
      }
    let after = null;
    for (const i of [...want].sort((a, b) => b - a)) {
      if (!drawn.has(i)) {
        drawn.set(i, make(i));
        sheet.insertBefore(drawn.get(i), after);
        paint(drawn.get(i));
        point(drawn.get(i));
      }
      after = drawn.get(i);
    }
    // Each row keeps its place by the gap to the one before it. With absolute places, Chrome 130 and older
    // lost the selection when the mouse went past the edge of the box.
    let next = 0;
    for (const el of sheet.children) {
      el.style.marginTop = (el.dfRow - next) * tall + 'px';
      next = el.dfRow + 1;
    }
    let on = false;
    if (l.pieces) for (let i = Math.floor(box.scrollTop / tall); !on && i < l.count && i * tall < box.scrollTop + box.clientHeight; i++) on = DFCode.isPiece(l, i);
    if (on !== cutNow) cut((cutNow = on));
  }
  // Selects from one place in the text to another. Both ends have to be in the page.
  function select(a, b) {
    const rows = [a, b].map((at) => DFCode.rowAt(l, at));
    draw(rows);
    const ends = rows.map((i, n) => {
      const code = drawn.get(i).lastChild.firstChild;
      return code.nodeType === 3 ? [code, Math.min([a, b][n] - l.starts[i], code.length)] : [code.parentElement, 0];
    });
    getSelection().setBaseAndExtent(...ends[0], ...ends[1]);
  }
  function lay() {
    const s = getSelection();
    const chosen = l && !s.isCollapsed && rowOf(s.anchorNode) && rowOf(s.focusNode) ? [placeOf(s.anchorNode, s.anchorOffset), placeOf(s.focusNode, s.focusOffset)] : null;
    l = DFCode.layout(text, wrap ? cols : 0);
    lights.forEach((light) => light && light.clear());
    drawn.clear();
    side = [0, -1];
    clear(sheet);
    let long = 0;
    for (let i = 0; i < l.count; i++) long = Math.max(long, (i + 1 < l.count ? l.starts[i + 1] : l.end) - l.starts[i]);
    const digits = widest(l.lines[l.count - 1]);
    box.style.setProperty('--digits', digits);
    sheet.style.height = l.count * tall + 'px';
    sheet.style.minWidth = wrap ? '' : digits + 3 + long + 'ch';
    box.scrollTop = DFCode.rowAt(l, top) * tall;
    if (chosen) select(...chosen);
    else draw();
  }
  // The digits of the highest line number.
  const widest = (lines) => String(diff ? diff.no.reduce((a, b) => Math.max(a, b), 0) : lines).length;
  // How many columns fit now.
  function room() {
    let lines = 1;
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lines++;
    const digits = widest(lines);
    const one = probe.getBoundingClientRect();
    if (one.width) chr = one.width / 50;
    if (one.height) tall = Math.round(one.height);
    box.style.setProperty('--row', tall + 'px');
    return one.width ? Math.floor(box.clientWidth / chr - digits - 3) : 0;
  }
  const refit = debounce(() => {
    if (!l || !box.isConnected || !box.clientWidth) return;
    const was = tall;
    const now = room();
    if (tall !== was || (wrap && now !== cols)) {
      cols = now;
      lay();
    } else draw();
  }, 100);
  new ResizeObserver(refit).observe(box);
  // Chrome tells about scrolling a moment later. Out of the page the box is at 0, and that is not where the
  // user was: the place is taken when the tab closes, and nothing after it counts.
  function track(byUser = true) {
    if (!l || !box.isConnected) return;
    draw();
    const row = Math.min(l.count - 1, Math.floor(box.scrollTop / tall + 0.1));
    if (row === DFCode.rowAt(l, top)) return;
    top = l.starts[row];
    moved(top, byUser);
  }
  box.addEventListener('scroll', () => track(), { passive: true });
  onLeave(() => track());

  // Where a selection starts or ends, as a place in the text.
  function placeOf(node, offset) {
    const row = rowOf(node);
    if (!row) {
      if (node === sheet) return sheet.children[offset] ? l.starts[sheet.children[offset].dfRow] : l.end;
      return sheet.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING ? 0 : l.end;
    }
    const i = row.dfRow;
    if (node.nodeType === 3 && node.parentElement.className === 'code-text') return l.starts[i] + offset;
    const past = node === row ? offset > 1 : node.className === 'code-text' && offset > 0;
    return l.starts[i] + (past ? DFCode.rowText(l, i).length : 0);
  }
  // Copied from the text itself: not every selected row is in the page, and a wrapped line has no line
  // break where the next row starts.
  function copy(e) {
    const s = getSelection();
    if (!l || s.isCollapsed || !(rowOf(s.anchorNode) || rowOf(s.focusNode))) return;
    const [a, b] = [placeOf(s.anchorNode, s.anchorOffset), placeOf(s.focusNode, s.focusOffset)].sort((x, y) => x - y);
    e.clipboardData.setData('text/plain', text.slice(a, b));
    e.preventDefault();
  }
  document.addEventListener('copy', copy);
  onLeave(() => document.removeEventListener('copy', copy));
  box.addEventListener('keydown', (e) => {
    if (!l || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'a') return;
    e.preventDefault();
    e.stopPropagation();
    select(0, l.end);
  });

  return {
    el: box,
    // Shows a text with the character `at` at the top. colors: its marks, or null when they come later.
    // found: [from, to] of a search result in it, or null. changed: what and no of each line, for changed lines.
    show(t, at, wrapped, colors, found, changed = null) {
      l = null;
      marks = colors;
      spot = found;
      diff = changed;
      text = t;
      wrap = wrapped;
      top = at;
      cols = room();
      lay();
      return l;
    },
    wrap(on) {
      wrap = on;
      cols = room();
      lay();
      return l;
    },
    // Points at another place, or at none. Says whether that place is in the rows that are shown.
    aim(found) {
      spot = found;
      drawn.forEach(point);
      return !found || found[0] < l.end;
    },
    // Scrolls to the search result if it is out of sight, also sideways in a long line.
    reveal() {
      if (!l || !spot) return;
      const row = DFCode.rowAt(l, spot[0]);
      if (row * tall < box.scrollTop || (row + 1) * tall > box.scrollTop + box.clientHeight) box.scrollTop = (row - Math.min(3, Math.floor(box.clientHeight / tall / 3))) * tall;
      box.scrollLeft = 0;
      draw([row]);
      const code = drawn.get(row).lastChild.firstChild;
      if (code.nodeType === 3) {
        const range = document.createRange();
        range.setStart(code, Math.min(spot[0] - l.starts[row], code.length));
        range.setEnd(code, Math.min(spot[1] - l.starts[row], code.length));
        const [there, here] = [range.getBoundingClientRect(), box.getBoundingClientRect()];
        if (there.right > here.right - 20) box.scrollLeft = there.left - here.left - box.clientWidth / 3;
      }
      track(false);
    },
    color(colors) {
      marks = colors;
      drawn.forEach(paint);
    },
    // Lets go of the text.
    empty() {
      l = null;
      text = '';
      marks = spot = diff = null;
      lights.forEach((light) => light && light.clear());
      drawn.clear();
      clear(sheet);
    },
  };
}
