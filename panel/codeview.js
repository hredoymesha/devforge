// A read-only box for a long text. Only the rows on screen are in the page, so a file of 100,000 lines
// costs no more than a short one.
const CODE_MORE = 12; // rows drawn above and below the ones on screen

// moved(at) hears which character is at the top, cut(on) whether a row that is only a piece of a long line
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
  let tall = 18; // px, one row; more when Chrome is set to a bigger smallest font
  let top = 0; // the character at the top, also while the rows change
  let cutNow = false;

  const rowOf = (node) => {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    return el && sheet.contains(el) ? el.closest('.code-row') : null;
  };
  function make(i) {
    const first = !i || l.lines[i - 1] !== l.lines[i];
    const el = h('div', { class: 'code-row' }, h('span', { class: 'code-no', 'aria-hidden': 'true' }, first ? l.lines[i] : DFCode.isPiece(l, i) ? '↪' : ''), h('span', { class: 'code-text' }, DFCode.rowDrawn(l, i) || h('br')));
    el.dfRow = i;
    return el;
  }
  // also: rows to draw besides the ones on screen.
  function draw(also = []) {
    if (!l) return;
    const from = Math.max(0, Math.floor(box.scrollTop / tall) - CODE_MORE);
    const to = Math.min(l.count, Math.ceil((box.scrollTop + box.clientHeight) / tall) + CODE_MORE);
    const want = new Set(also);
    for (let i = from; i < to; i++) want.add(i);
    // The ends of a selection stay, or it would be lost on the way.
    const s = getSelection();
    for (const n of s.isCollapsed ? [] : [s.anchorNode, s.focusNode]) if (rowOf(n)) want.add(rowOf(n).dfRow);
    for (const [i, el] of drawn)
      if (!want.has(i)) {
        el.remove();
        drawn.delete(i);
      }
    let after = null;
    for (const i of [...want].sort((a, b) => b - a)) {
      if (!drawn.has(i)) {
        drawn.set(i, make(i));
        sheet.insertBefore(drawn.get(i), after);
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
    drawn.clear();
    clear(sheet);
    let long = 0;
    for (let i = 0; i < l.count; i++) long = Math.max(long, (i + 1 < l.count ? l.starts[i + 1] : l.end) - l.starts[i]);
    const digits = String(l.lines[l.count - 1]).length;
    box.style.setProperty('--digits', digits);
    sheet.style.height = l.count * tall + 'px';
    sheet.style.minWidth = wrap ? '' : digits + 3 + long + 'ch';
    box.scrollTop = DFCode.rowAt(l, top) * tall;
    if (chosen) select(...chosen);
    else draw();
  }
  // How many columns fit now.
  function room() {
    let lines = 1;
    for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) lines++;
    const digits = String(lines).length;
    const one = probe.getBoundingClientRect();
    const ch = one.width / 50;
    if (one.height) tall = Math.round(one.height);
    box.style.setProperty('--row', tall + 'px');
    return ch ? Math.floor(box.clientWidth / ch - digits - 3) : 0;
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
  box.addEventListener(
    'scroll',
    () => {
      if (!l) return;
      draw();
      const row = Math.min(l.count - 1, Math.floor(box.scrollTop / tall + 0.1));
      if (row === DFCode.rowAt(l, top)) return;
      top = l.starts[row];
      moved(top);
    },
    { passive: true }
  );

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
    // Shows a text with the character `at` at the top.
    show(t, at, wrapped) {
      l = null;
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
    // Lets go of the text.
    empty() {
      l = null;
      text = '';
      drawn.clear();
      clear(sheet);
    },
  };
}
