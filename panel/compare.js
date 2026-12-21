/* Page Compare: two snapshots of a page, A and B, and what differs between them. */
const PC = (DF.state.compare = DF.state.compare || { A: null, B: null, shots: {}, withShot: true, result: null, taking: 0, timeLimit: 30000, busy: false, addr: '' });

// The snapshots are kept in chrome.storage.session, so they survive closing the panel and show in the
// panel of another window. That storage lives in memory and is emptied when the browser closes.
const PC_KEY = 'pageCompare';
async function pcLoad() {
  let raw;
  try {
    raw = (await chrome.storage.session.get(PC_KEY))[PC_KEY];
  } catch (_) {
    return;
  }
  if (raw == null) return;
  const r = DFStored.pageCompare(raw);
  noteIgnored(r.ignored);
  let changed = false;
  for (const w of ['A', 'B']) {
    const kept = r.value[w];
    const same = kept && PC[w] && PC[w].takenAt === kept.takenAt;
    // A screenshot too large to keep is still in this panel's memory.
    const shot = r.value.shots[w] || (same ? PC.shots[w] : null) || null;
    if (!same) changed = true;
    PC[w] = kept;
    PC.shots[w] = kept ? shot : null;
  }
  if (changed) PC.result = null;
}
// Returns a note when the screenshots, or the snapshots, could not be kept.
async function pcSave() {
  try {
    await chrome.storage.session.set({ [PC_KEY]: { A: PC.A, B: PC.B, shots: PC.shots } });
    return '';
  } catch (_) {
    try {
      await chrome.storage.session.set({ [PC_KEY]: { A: PC.A, B: PC.B, shots: {} } });
      return ' The screenshots are too large to keep when the panel closes; the rest is kept.';
    } catch (e) {
      return ' The snapshots could not be kept for when the panel closes (' + e.message + ').';
    }
  }
}

// A page that is still loading can leave a call unanswered. After the time limit the snapshot is given
// up, and an answer that comes later is dropped, so it cannot replace a newer snapshot.
function takeInTime(which) {
  const turn = ++PC.taking;
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('The page did not answer within ' + PC.timeLimit / 1000 + ' seconds. Wait until it has loaded, then take ' + which + ' again.')), PC.timeLimit);
  });
  return Promise.race([takeSnapshot(which, () => turn === PC.taking), late]).finally(() => {
    clearTimeout(timer);
    if (turn === PC.taking) PC.taking++;
  });
}

async function takeSnapshot(which, current = () => true) {
  await ensureAgent();
  const page = await call('pageSnapshot');
  // Tokens and timings come from the Tokens and Perf modules. A page that breaks one of them still
  // gives a snapshot, without that part.
  const tokens = await call('designTokens', null).catch(() => null);
  const vitals = await call('vitals').catch(() => null);
  const snap = { ...page, takenAt: new Date().toISOString(), tokens: DFPageCompare.tokensOf(tokens), perf: DFPageCompare.perfOf(vitals, page) };
  let shot = null;
  let shotError = '';
  if (PC.withShot) {
    try {
      await call('clearHighlight').catch(() => {});
      shot = await capture();
    } catch (e) {
      shotError = e.message;
    }
  }
  if (!current()) return shotError;
  PC[which] = snap;
  PC.shots[which] = shot;
  PC.result = null;
  return shotError;
}

const PC_TAKE = { A: 'Take A from this tab', B: 'Take B from this tab' };
const PC_TAKE_AGAIN = { A: 'Take A again', B: 'Take B again' };
const PC_SAVE_FILE = { A: 'Save A to a file', B: 'Save B to a file' };
const PC_LOAD_FILE = { A: 'Load A from a file', B: 'Load B from a file' };

const pcHost = (url) => {
  try {
    return new URL(url).hostname || 'page';
  } catch (_) {
    return 'page';
  }
};

// Runs one snapshot job with the other buttons off, then keeps the snapshots for the next panel.
async function pcJob(label, job) {
  PC.busy = true;
  pcDraw();
  try {
    const note = await busy(label, job);
    const keep = await pcSave();
    PC.busy = false;
    pcDraw();
    return { note, keep };
  } catch (e) {
    PC.busy = false;
    pcDraw();
    throw e;
  }
}

// The file holds the snapshot and, when it has one, its screenshot. The secrets check reads the text
// first; the picture is added after it, so masking can never cut into the picture data.
async function saveSnapshotFile(which) {
  const s = PC[which];
  if (!s) return;
  const name = 'page-snapshot-' + pcHost(s.url) + '-' + stamp() + '.json';
  const safe = await guardText(JSON.stringify(DFPageCompare.snapshotFile(s), null, 2) + '\n', name);
  if (safe == null) return;
  const shot = PC.shots[which];
  const withShot = shot && /\n\}\n$/.test(safe) ? safe.replace(/\n\}\n$/, ',\n  "screenshot": ' + JSON.stringify(shot) + '\n}\n') : safe;
  download(name, withShot, 'application/json');
}

const PC_FILE_MAX = 20 * 1024 * 1024;
async function loadSnapshotFile(which, file) {
  if (file.size > PC_FILE_MAX) throw new Error(file.name + ' was not loaded: it is over 20 MB, too large for a snapshot file.');
  let raw;
  try {
    raw = JSON.parse(await file.text());
  } catch (_) {
    throw new Error(file.name + ' was not loaded: it is not a JSON file.');
  }
  const r = DFStored.snapshotFile(raw);
  if (r.error) throw new Error(file.name + ' was not loaded. ' + r.error);
  PC[which] = r.value.snapshot;
  PC.shots[which] = r.value.screenshot;
  PC.result = null;
  return r.ignored.join(' ');
}

// Opens an address in the tab DevForge works on and waits until it has loaded. A reload of the same
// address must be seen starting, or the old page would be read; a change of the #part only never loads.
async function openInTab(url) {
  const tab = await activeTab();
  const before = tab.url || '';
  const same = before.split('#')[0] === url.split('#')[0];
  let started = false;
  const onUpd = (id, ch) => {
    if (id === tab.id && ch.status === 'loading') started = true;
  };
  chrome.tabs.onUpdated.addListener(onUpd);
  try {
    await chrome.tabs.update(tab.id, { url });
    const end = Date.now() + PC.timeLimit;
    for (;;) {
      const t = await chrome.tabs.get(tab.id);
      const there = started || (!same && t.url !== before) || (same && before !== url && t.url === url);
      if (there && t.status === 'complete') break;
      if (Date.now() > end) throw new Error('The page did not finish loading within ' + PC.timeLimit / 1000 + ' seconds. Take B when it has loaded.');
      await sleep(200);
    }
  } finally {
    chrome.tabs.onUpdated.removeListener(onUpd);
  }
  // Late layout and pictures settle a moment after the load event.
  await sleep(600);
}

async function openAndTakeB() {
  const chk = DFPageCompare.checkAddress(PC.addr);
  if (chk.error) {
    status(chk.error, 'err');
    return;
  }
  try {
    const { note, keep } = await pcJob('Opening the address and taking B', async () => {
      await openInTab(chk.url);
      return takeInTime('B');
    });
    status('Opened ' + chk.url + ' and took snapshot B: ' + plural(PC.B.dom.elements, 'element') + (note ? '. No screenshot: ' + note : '.') + keep, note || keep ? 'err' : 'ok');
  } catch (e) {
    status(e.message, 'err');
  }
}

function snapCard(which) {
  const s = PC[which];
  const other = which === 'A' ? 'B' : 'A';
  const take = h(
    'button',
    {
      id: 'pc-take-' + which.toLowerCase(),
      class: s ? null : 'primary',
      disabled: !!PC.busy,
      on: {
        click: async () => {
          // While a snapshot is being taken, the other buttons wait: a comparison started now would use
          // the old snapshot, and the new one would then clear it.
          try {
            const { note: err, keep } = await pcJob('Taking snapshot ' + which, () => takeInTime(which));
            status('Snapshot ' + which + ' taken: ' + plural(PC[which].dom.elements, 'element') + (err ? '. No screenshot: ' + err : '.') + keep, err || keep ? 'err' : 'ok');
          } catch (e) {
            status(e.message, 'err');
          }
        },
      },
    },
    s ? PC_TAKE_AGAIN[which] : PC_TAKE[which]
  );
  const w = which.toLowerCase();
  const fileIn = h('input', {
    type: 'file',
    accept: '.json,application/json',
    id: 'pc-file-' + w,
    hidden: true,
    'aria-label': PC_LOAD_FILE[which],
    on: {
      change: async (e) => {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;
        try {
          const { note, keep } = await pcJob('Reading ' + file.name, () => loadSnapshotFile(which, file));
          const at = new Date(PC[which].takenAt).toLocaleString();
          status('Snapshot ' + which + ' loaded from ' + file.name + ': ' + plural(PC[which].dom.elements, 'element') + ', taken ' + at + '.' + (note ? ' ' + note : '') + keep, note || keep ? 'err' : 'ok');
        } catch (err) {
          status(err.message, 'err');
        }
      },
    },
  });
  const saveBtn = s ? h('button', { id: 'pc-save-' + w, disabled: !!PC.busy, on: { click: guard(() => saveSnapshotFile(which)) } }, PC_SAVE_FILE[which]) : null;
  const loadBtn = h('button', { id: 'pc-load-' + w, disabled: !!PC.busy, on: { click: () => fileIn.click() } }, PC_LOAD_FILE[which]);
  return h(
    'div',
    { class: 'card pc-snap', id: 'pc-snap-' + which.toLowerCase() },
    h('b', null, 'Snapshot ' + which),
    s
      ? h(
          'div',
          null,
          h('div', { class: 'mono pc-url', title: s.url }, s.url),
          h('div', { class: 'sev-info' }, new Date(s.takenAt).toLocaleString() + ' · ' + plural(s.dom.elements, 'element') + (PC.shots[which] ? ' · with a screenshot' : '') + (s.stopped ? ' · stopped early (very large page)' : ''))
        )
      : h('div', { class: 'sev-info' }, PC[other] ? 'Not taken yet.' : 'Not taken yet. Open the page as you want it, then take it.'),
    h('div', { class: 'row' }, take, saveBtn, loadBtn, fileIn),
    which === 'B' ? openRow() : null
  );
}

// "Open and take B": opens the address in this same tab, waits for it to load, then takes B.
function openRow() {
  const input = h('input', {
    type: 'text',
    id: 'pc-addr',
    value: PC.addr,
    spellcheck: 'false',
    placeholder: 'example.com/page',
    'aria-label': 'Address to open for B',
    on: {
      input: (e) => (PC.addr = e.target.value),
      keydown: (e) => {
        if (e.key === 'Enter' && !PC.busy) openAndTakeB();
      },
    },
  });
  return h(
    'div',
    { class: 'row pc-open' },
    input,
    h('button', { id: 'pc-open-b', disabled: !!PC.busy, on: { click: () => openAndTakeB() } }, 'Open and take B')
  );
}

let pcView = null;
function pcDraw() {
  if (!pcView || !pcView.isConnected) return;
  const ready = PC.A && PC.B && !PC.busy;
  const shotBox = h('input', {
    type: 'checkbox',
    id: 'pc-shot',
    checked: PC.withShot,
    on: { change: (e) => (PC.withShot = e.target.checked) },
  });
  clear(pcView).append(
    section(
      'Page Compare',
      h(
        'div',
        { class: 'sev-info' },
        'Take snapshot A, change the page or open another address in this tab, then take snapshot B. The comparison covers the page details, its content, the styles of its main elements, its tokens and how it loaded. A snapshot saved to a file can be loaded later, to compare with the page on another day.'
      ),
      snapCard('A'),
      snapCard('B'),
      h(
        'div',
        { class: 'row' },
        h('label', null, shotBox, ' Include a screenshot of the visible area'),
        h('button', { id: 'pc-run', class: ready ? 'primary' : null, disabled: !ready, 'aria-describedby': ready ? null : 'pc-why', on: { click: guard(runCompare) } }, 'Compare A and B'),
        ready || PC.busy ? null : h('span', { class: 'sev-info', id: 'pc-why' }, !PC.A && !PC.B ? 'Take A and B first.' : !PC.A ? 'Take A first.' : 'Take B first.'),
        h(
          'button',
          {
            id: 'pc-clear',
            disabled: PC.busy || (!PC.A && !PC.B),
            on: {
              click: async () => {
                PC.A = PC.B = PC.result = null;
                PC.shots = {};
                await chrome.storage.session.remove(PC_KEY).catch(() => {});
                pcDraw();
                status('Both snapshots cleared.', 'ok');
              },
            },
          },
          'Clear both'
        )
      ),
      h('div', { id: 'pc-out' })
    )
  );
  if (PC.result) showResult(PC.result);
}

async function shotDiff() {
  const a = PC.shots.A;
  const b = PC.shots.B;
  if (!a || !b) return { comparable: false, reason: 'Only one snapshot, or neither, has a screenshot.' };
  const [ia, ib] = await Promise.all([loadImg(a), loadImg(b)]);
  if (ia.width !== ib.width || ia.height !== ib.height)
    return { comparable: false, reason: 'The screenshots have different sizes (' + ia.width + '×' + ia.height + ' and ' + ib.width + '×' + ib.height + '), so the window was resized between them. They were not compared.' };
  const pixels = (img) => {
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const cx = c.getContext('2d', { willReadFrequently: true });
    cx.drawImage(img, 0, 0);
    return cx.getImageData(0, 0, img.width, img.height);
  };
  const da = pixels(ia);
  const db = pixels(ib);
  const canvas = document.createElement('canvas');
  canvas.width = ia.width;
  canvas.height = ia.height;
  const cx = canvas.getContext('2d');
  const mask = cx.createImageData(ia.width, ia.height);
  const r = DFPageCompare.pixelDiff(da, db, { mask: mask.data });
  cx.putImageData(mask, 0, 0);
  return { ...r, canvas };
}

async function runCompare() {
  const res = await busy('Comparing A and B', async () => {
    const r = DFPageCompare.compare(PC.A, PC.B);
    const sh = await shotDiff();
    return { r, sh };
  });
  PC.result = res;
  showResult(res);
  const s = res.r.summary;
  status(s.total ? 'Compared: ' + plural(s.total, 'difference') + '.' : 'Compared: no differences in the page, its content, styles or tokens.', 'ok');
}

// One part of the result, open when it has something in it.
function pcPart(title, n, ...kids) {
  return h('details', { class: 'pc-part', open: n > 0 }, h('summary', null, title + ' (' + n + ')'), ...(n ? kids : [h('div', { class: 'sev-info' }, 'No differences.')]));
}

function addedRemoved(name, d) {
  const li = (sign, list) =>
    list.slice(0, 50).map((x) => h('li', { class: sign === '+' ? 'pc-add' : 'pc-del' }, sign + ' ' + x)).concat(list.length > 50 ? [h('li', null, 'and ' + (list.length - 50) + ' more')] : []);
  if (!d.added.length && !d.removed.length) return null;
  return h('div', null, h('b', null, name), h('ul', { class: 'pc-list' }, ...li('+', d.added), ...li('−', d.removed)));
}

function showResult({ r, sh }) {
  const out = $('#pc-out');
  if (!out) return;
  const s = r.summary;
  const md = DFPageCompare.toMarkdown(r, { screenshot: sh });
  const json = JSON.stringify({ ...r, screenshot: sh ? { comparable: sh.comparable, changed: sh.changed, total: sh.total, ratio: sh.ratio, reason: sh.reason } : null }, null, 2) + '\n';
  const at = stamp();
  const host = pcHost(r.b.url);
  const d = r.dom;
  const fmt = (v, unit) => (v == null ? '-' : unit === 'bytes' ? fmtBytes(v) : v + (unit ? ' ' + unit : ''));
  clear(out).append(
    h(
      'div',
      { class: 'card', id: 'pc-summary' },
      h('b', null, (s.total ? plural(s.total, 'difference') : 'No differences') + '.'),
      ' ',
      h('span', null, (r.samePage ? 'The same page at two moments.' : 'Two different addresses.') + ' Page details ' + s.page + ', content ' + s.dom + ', styles ' + s.styles + ', tokens ' + s.tokens + '.'),
      r.a.stopped || r.b.stopped ? h('div', { class: 'sev-warn' }, 'One snapshot stopped early on a very large page, so the content lists are not complete.') : null
    ),
    h(
      'div',
      { class: 'row' },
      h('button', { id: 'pc-save-md', on: { click: () => saveGuarded('page-compare-' + host + '-' + at + '.md', md, 'text/markdown') } }, icon('download', 13), ' Save Markdown'),
      h('button', { id: 'pc-save-json', on: { click: () => saveGuarded('page-compare-' + host + '-' + at + '.json', json, 'application/json') } }, icon('download', 13), ' Save JSON'),
      // The answer card from the counts above and the screenshot share, opened under these buttons.
      DFAICard.button(
        [icon('ai', 13), ' Summarise'],
        { title: 'Summarise the changes', task: async () => DFAIEvidence.compare(r, sh) },
        (card, b) => b.closest('.row').after(card),
        { id: 'pc-summarise', 'aria-label': 'Summarise the changes' }
      )
    ),
    pcPart('Page details', s.page, table([hiddenLabel('Detail'), 'A', 'B'], r.page.map((p) => [p.field, mono(p.a == null ? '' : String(p.a)), mono(p.b == null ? '' : String(p.b))]), { class: 'pc-cols' })),
    pcPart(
      'Content',
      s.dom,
      d.counts.length || d.tags.length ? table([hiddenLabel('Item'), 'A', 'B'], [...d.counts.map((c) => [c.field, c.a, c.b]), ...d.tags.slice(0, 60).map((t) => [mono('<' + t.tag + '>'), t.a, t.b])], { class: 'pc-tags' }) : null,
      addedRemoved('Headings', d.headings),
      addedRemoved('Text', d.text),
      addedRemoved('Links', d.links),
      addedRemoved('Images', d.images),
      addedRemoved('Scripts', d.scripts),
      addedRemoved('Stylesheets', d.stylesheets)
    ),
    pcPart(
      'Styles',
      s.styles,
      h('div', { class: 'sev-info' }, 'Computed styles of ' + plural(r.styles.compared, 'element') + ' found on both sides, matched by tag, id and class.'),
      ...r.styles.changed.slice(0, 60).map((c) => h('div', { class: 'pc-style' }, h('b', { class: 'mono' }, c.key), table(['Property', 'A', 'B'], c.props.map((p) => [p.prop, mono(p.a), mono(p.b)]), { class: 'pc-cols' }))),
      r.styles.changed.length > 60 ? h('div', { class: 'sev-info' }, 'And ' + plural(r.styles.changed.length - 60, 'more element') + ' in the saved report.') : null,
      addedRemoved('Only in one snapshot', { added: r.styles.onlyB, removed: r.styles.onlyA })
    ),
    r.tokens
      ? pcPart(
          'Tokens',
          s.tokens,
          ...DFPageCompare.TOKEN_KINDS.map(([k, name]) => addedRemoved(name, r.tokens[k])),
          addedRemoved('CSS variables', r.tokens.variables),
          r.tokens.variables.changed.length ? table(['CSS variable', 'A', 'B'], r.tokens.variables.changed.slice(0, 60).map((c) => [mono(c.name), mono(c.a), mono(c.b)]), { class: 'pc-cols' }) : null
        )
      : h('div', { class: 'sev-info' }, 'Tokens could not be read on one of the pages.'),
    pcPart(
      'Load and speed',
      s.perf,
      h('div', { class: 'sev-info' }, 'Timings change a little on every load. A change of 10 % or more is marked.'),
      table(
        [hiddenLabel('Metric'), 'A', 'B', 'Change'],
        r.perf.map((m) => [m.label, fmt(m.a, m.unit), fmt(m.b, m.unit), m.delta == null ? '' : h('span', { class: m.notable ? (m.worse ? 'sev-error' : 'sev-ok') : null }, (m.delta > 0 ? '+' : '') + fmt(m.delta, m.unit) + (m.notable ? (m.worse ? ' (worse)' : ' (better)') : ''))])
      )
    ),
    sh
      ? h(
          'details',
          { class: 'pc-part', id: 'pc-shot-part', open: sh.comparable && sh.changed > 0 },
          h('summary', null, 'Screenshot' + (sh.comparable ? ' (' + (sh.ratio * 100).toFixed(2) + ' % changed)' : '')),
          sh.comparable
            ? h('div', null, h('div', { class: 'sev-info' }, 'Changed pixels are red; the rest is A, faded.'), sh.canvas ? Object.assign(sh.canvas, { className: 'pc-diff' }) : null)
            : h('div', { class: 'sev-info' }, sh.reason)
        )
      : null
  );
}

registerTab('compare', 'Compare', async (v) => {
  pcView = v;
  if (!PC.busy) await pcLoad();
  pcDraw();
});
