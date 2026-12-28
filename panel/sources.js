// Sources tab: the files the page in front is made of. The list is read from the page and from the
// browser's own load records; nothing is downloaded for it.
const srcS = { scan: null, text: '', kind: '' };
const SRC_ROWS = 200;

async function scanSources() {
  const found = await call('siteResources');
  const of = pageKey();
  const more = await exec(async () => {
    const nav = performance.getEntriesByType('navigation')[0];
    let workers = [];
    try {
      workers = (await navigator.serviceWorker.getRegistrations()).map((r) => (r.active || r.waiting || r.installing || {}).scriptURL).filter(Boolean);
    } catch (_) {
      /* no service workers on this page (http, or a sandboxed document) */
    }
    return {
      nav: nav && { size: nav.decodedBodySize, status: nav.responseStatus },
      timing: performance.getEntriesByType('resource').map((e) => ({ url: e.name, size: e.decodedBodySize, status: e.responseStatus })),
      workers,
    };
  });
  // What the page loaded after its first render, when the user watched for it (agent/late.js).
  const late = await call('lateList').catch(() => null);
  if (of !== pageKey()) throw new Error('The page changed while it was being read. Click "Read again".');
  return { of, tab: DF.state.tabId, ...DFSources.build({ ...found, ...more, late: late ? DFLate.merge(late.timing || [], late.observed || []) : [] }) };
}

registerTab('sources', 'Sources', async (v) => {
  const list = h('div', { id: 'src-list' });
  const count = h('div', { id: 'src-count', class: 'sev-info', role: 'status' });
  const shown = {}; // rows drawn per group, by origin
  const text = h('input', { id: 'src-filter', type: 'search', placeholder: 'Filter files', 'aria-label': 'Filter files by name or address', value: srcS.text, on: { input: (e) => { srcS.text = e.target.value; draw(); } } });
  const kind = h('select', { id: 'src-kind', 'aria-label': 'Type of file', on: { change: (e) => { srcS.kind = e.target.value; draw(); } } });
  const again = h('button', { id: 'src-read', on: { click: () => read() } }, icon('retry', 13), ' Read again');

  const row = (f) =>
    h(
      'li',
      null,
      h('span', { class: 'mono src-name', title: f.url || null }, f.path),
      h(
        'span',
        { class: 'src-facts' },
        h('span', null, DFSources.TYPES[f.kind]),
        h('span', null, f.size !== null ? fmtBytes(f.size) : f.truncated ? 'over 2 MB' : 'size unknown'),
        f.status === null ? '' : h('span', f.status >= 400 ? { class: 'sev-error' } : null, String(f.status))
      )
    );
  function kinds(files) {
    const n = {};
    for (const f of files) n[f.kind] = (n[f.kind] || 0) + 1;
    // A type the user chose stays in the list even when this page has none of it.
    if (srcS.kind && !n[srcS.kind]) n[srcS.kind] = 0;
    clear(kind).append(
      h('option', { value: '' }, 'All types'),
      ...Object.keys(DFSources.TYPES).filter((k) => k in n).map((k) => h('option', { value: k }, DFSources.TYPES[k] + ' (' + n[k] + ')'))
    );
    kind.value = srcS.kind;
  }
  function draw() {
    const s = srcS.scan;
    if (!s) return;
    const files = DFSources.filter(s.files, srcS.text, srcS.kind);
    const all = files.length === s.files.length;
    count.textContent =
      (all ? plural(files.length, 'file') : files.length + ' of ' + plural(s.files.length, 'file')) +
      (s.requests ? '. ' + plural(s.requests, 'data request') + ' not listed here: see the Network tab.' : '.');
    clear(list).append(
      ...(files.length
        ? DFSources.groups(files).map((g) => {
            const max = shown[g.origin] || SRC_ROWS;
            const rest = g.files.length - max;
            return section(
              g.label + ' (' + g.files.length + ')',
              h('ul', { class: 'src-files' }, g.files.slice(0, max).map(row)),
              rest > 0 ? h('button', { class: 'src-more', on: { click: () => { shown[g.origin] = max + SRC_ROWS; draw(); } } }, 'Show ' + Math.min(rest, SRC_ROWS) + ' more of ' + rest) : ''
            );
          })
        : [emptyState('No file matches', 'Change the filter or the type.')]),
      ...notes(s.limits).map((t) => h('div', { class: 'sev-info src-note' }, t))
    );
  }
  const notes = (l) =>
    [
      l.files && 'This page names more than 5,000 files. The first 5,000 are listed.',
      l.inline && 'This page has 500 or more inline scripts. The first 500 are listed.',
      l.records && 'The browser kept load records for the first 250 files only. Later files can be missing here, or have no size and status.',
    ].filter(Boolean);

  // One reading at a time. A page that changes meanwhile is read once more at the end.
  let busyNow = false,
    next = false,
    left = false;
  async function read() {
    if (busyNow) {
      next = true;
      return;
    }
    busyNow = true;
    do {
      next = false;
      // The list of the same address stays until the new one is there.
      if (!srcS.scan || srcS.scan.tab !== DF.state.tabId || srcS.scan.page !== DFSite.norm(DF.state.url)) {
        srcS.scan = null;
        count.textContent = '';
        clear(list).append(loading('Reading the page'));
      }
      try {
        srcS.scan = await scanSources();
        kinds(srcS.scan.files);
        if (!next) draw();
      } catch (e) {
        srcS.scan = null;
        count.textContent = '';
        if (!next) clear(list).append(h('div', { class: 'card sev-error', role: 'alert' }, e.message));
      }
    } while (next && !left);
    busyNow = false;
  }

  v.append(
    h('div', { class: 'sev-info' }, 'The files this page is made of, as the page and the browser report them. Nothing is downloaded for this list.'),
    h('div', { class: 'row src-bar' }, text, kind, again),
    count,
    list
  );
  onLeave(() => (left = true));
  onPage(read);
  if (srcS.scan && srcS.scan.of === pageKey()) {
    kinds(srcS.scan.files);
    draw();
  } else {
    kinds([]);
    await read();
  }
});
