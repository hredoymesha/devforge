// Workspace: a set of files from the Sources tab. Its list, one open file, and the way back to a ZIP.
const SET_ROWS = 200; // files listed at once

async function saveSet(set) {
  const files = DFSave.unpack(set);
  const safe = await guardFiles(files);
  if (!safe) return;
  const zip = await DFZip.buildAsync(safe);
  download('sources-' + slug(set.host + (set.what ? '-' + set.what : '')) + '-' + stamp() + '.zip', zip, 'application/zip');
  const own = files.slice(1);
  status('Saved ' + plural(own.length - leftOut(own, safe).length, 'file') + ' as ZIP.' + leftNote(own, safe), 'ok');
}

function setView(payload) {
  const { value: set, why } = DFStored.sourceSet(payload);
  if (!set) return h('div', { class: 'sev-error', role: 'status' }, 'This set cannot be opened: ' + why + '.');
  const files = [{ path: 'README.md', lang: null, text: set.readme }, ...set.files];
  const size = (f) => (f.raw === undefined ? new Blob([f.text]).size : f.raw.length);
  const list = h('ul', { id: 'set-list', class: 'home-recent' });
  const count = h('div', { id: 'set-count', class: 'sev-info', role: 'status' });
  const find = h('input', { id: 'set-filter', type: 'search', class: 'grow', placeholder: 'Filter files', 'aria-label': 'Filter files', on: { input: () => draw() } });
  let last = null; // the row that was opened
  function draw() {
    const words = find.value.toLowerCase().split(/\s+/).filter(Boolean);
    const found = files.filter((f) => words.every((w) => f.path.toLowerCase().includes(w)));
    count.textContent = (words.length ? found.length + ' of ' : '') + plural(files.length, 'file') + (found.length > SET_ROWS ? '. The first ' + SET_ROWS + ' are listed: filter to find the others.' : '');
    clear(list).append(...found.slice(0, SET_ROWS).map((f) => h('li', null, h('button', { class: 'link mono', on: { click: (e) => { last = e.currentTarget; open(f); } } }, f.path))));
  }

  const name = h('span', { id: 'set-name', class: 'mono' });
  const facts = h('div', { id: 'set-facts', class: 'sev-info', role: 'status' });
  const body = h('div', { id: 'set-body' });
  const code = codeBox(() => {}, () => {});
  const wrap = h('input', { id: 'set-wrap', type: 'checkbox', checked: srcS.wrap, on: { change: (e) => { srcS.wrap = e.target.checked; if (code.el.isConnected) code.wrap(srcS.wrap); } } });
  const back = h('button', { id: 'set-back', on: { click: () => close() } }, '← All files');
  const copyText = h('button', { id: 'set-copy', on: { click: async () => { const safe = await guardText(DFSave.textOf(shown), shown.path); if (safe !== null) await copy(safe); } } }, 'Copy file');
  const viewer = h('div', { id: 'set-file', hidden: true, on: { keydown: (e) => { if (e.key !== 'Escape' || pageMode) return; e.preventDefault(); e.stopPropagation(); close(); } } }, h('div', { class: 'row' }, back, name), h('div', { class: 'row' }, copyText, h('label', null, wrap, ' Wrap')), facts, body);
  const all = h('div', null, h('div', { class: 'row' }, find), count, list);
  let shown = null;
  let stop = () => {};
  onLeave(() => stop());
  function open(f) {
    shown = f;
    name.textContent = f.path;
    all.hidden = true;
    viewer.hidden = false;
    const bytes = size(f);
    const big = bytes > DFCode.MAX.bytes;
    copyText.hidden = wrap.parentElement.hidden = big;
    clear(body);
    if (big) {
      facts.textContent = fmtBytes(bytes);
      body.append('This file is over ' + fmtBytes(DFCode.MAX.bytes) + ', too big to show here. Save the set as ZIP to read it in another program.');
    } else {
      const text = DFSave.textOf(f);
      body.append(code.el);
      code.el.setAttribute('aria-label', 'Code of ' + f.path);
      const l = code.show(text, 0, srcS.wrap, null, null);
      facts.textContent = [plural(l.lineCount, 'line'), fmtBytes(bytes), f.charset].filter(Boolean).join(', ') + (l.cut ? '. Only the first ' + DFCode.MAX.rows.toLocaleString('en-US') + ' rows are shown.' : '');
      if (f.lang) stop = codeWork({ text, lang: f.lang }, ({ marks }) => marks && code.color(marks));
    }
    back.focus();
  }
  function close() {
    stop();
    code.empty();
    viewer.hidden = true;
    all.hidden = false;
    last.focus();
  }
  draw();
  const zip = h('button', { id: 'set-zip', class: 'primary', on: { click: () => saveSet(set) } }, 'Save as ZIP');
  return h('div', null, h('div', { class: 'row' }, zip), all, viewer);
}
