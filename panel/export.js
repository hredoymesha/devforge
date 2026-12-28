async function developerReport() {
  const [pi, a11y, perf, sec, scripts, rm] = await Promise.all([
    call('pageInfo'),
    call('accessibilityAudit', null),
    call('performanceAudit'),
    call('securityAudit'),
    call('scriptsInfo'),
    call('resourceMap'),
  ]);
  const L = [];
  L.push(
    `# DevForge developer report\n\n- URL: ${pi.url}\n- Title: ${pi.title}\n- Generated: ${new Date().toISOString()}\n- DOM elements: ${pi.domCount}; shadow hosts: ${pi.shadowHosts}; iframes: ${pi.iframes.length} (${pi.iframes.filter((f) => !f.accessible).length} inaccessible)\n\n> Provenance legend: **observed** = read directly; **extracted** = copied from DOM/CSS; **inferred** = heuristic; **unavailable** = the browser does not expose it.\n`
  );
  L.push(
    `## Accessibility (observed + inferred)\n${a11y.summary.error} errors, ${a11y.summary.warn} warnings across ${a11y.checked} elements.\n\n` +
      a11y.issues
        .slice(0, 60)
        .map(
          (i) =>
            `- **${i.severity}** \`${i.rule}\` ${i.message}${i.selector ? ' - `' + i.selector + '`' : ''}`
        )
        .join('\n') +
      '\n\nLimits: ' +
      a11y.limits.join(' ')
  );
  L.push(
    `## Performance (observed)\n- DOM nodes ${perf.domCount}, depth ${perf.maxDepth}, resources ${perf.resourceCount}\n- Timing: ${JSON.stringify(perf.timing)}\n${perf.tips.map((t) => '- ' + t).join('\n')}\n\n${perf.note}`
  );
  L.push(
    `## Security (patterns only, not confirmed vulnerabilities)\n` +
      sec.issues
        .map(
          (i) => `- **${i.severity}** \`${i.rule}\` ${i.message}${i.detail ? ' - ' + i.detail : ''}`
        )
        .join('\n')
  );
  L.push(
    `## Scripts (observed)\n` +
      scripts.scripts
        .map(
          (s) =>
            `- ${s.kind} ${s.src || '(inline, ' + s.size + ' chars)'}${s.minified.value === true ? ' [looks minified - inferred]' : ''}`
        )
        .join('\n') +
      `\n\nAvailability: ${JSON.stringify(scripts.availability)}`
  );
  L.push(
    `## Resource map summary (observed)\n${rm.nodes.length} nodes, ${rm.edges.length} edges. External hosts: ${[...new Set(rm.nodes.filter((n) => n.external).map((n) => new URL(n.id).host))].join(', ') || 'none'}`
  );
  return L.join('\n\n');
}
registerTab('export', 'Export', async (v) => {
  const sel = DF.state.h;
  const cmpA = h('input', { type: 'file', accept: '.zip', id: 'cmp-a', 'aria-label': 'First ZIP' });
  const cmpB = h('input', { type: 'file', accept: '.zip', id: 'cmp-b', 'aria-label': 'Second ZIP' });
  const cmpOut = h('div', { id: 'cmp-out' });
  const genTarget = h(
    'select',
    { id: 'el-gen-target', 'aria-label': 'Component type' },
    [
      ['react', 'React component (JSX and CSS)'],
      ['vue', 'Vue single-file component'],
      ['webcomponent', 'Web Component (shadow DOM)'],
      ['react-project', 'React project (runs with Vite)'],
    ].map(([k, l]) => h('option', { value: k }, l))
  );
  const genName = h('input', {
    id: 'el-gen-name',
    'aria-label': 'Component name',
    value: sel ? slug(DF.state.info.tag + '-' + (DF.state.info.id || DF.state.info.classes[0] || 'component')) : 'component',
  });
  const optAssets = h('input', { type: 'checkbox', id: 'opt-assets', checked: true }),
    optScripts = h('input', { type: 'checkbox', id: 'opt-scripts', checked: true }),
    optFormat = h('input', { type: 'checkbox', id: 'opt-format', checked: true }),
    optPreview = h('input', { type: 'checkbox', id: 'opt-preview', checked: true }),
    optSave = h('input', { type: 'checkbox', id: 'opt-save' }),
    optWidths = h('input', { type: 'checkbox', id: 'opt-widths' }),
    optEncrypt = h('input', { type: 'checkbox', id: 'opt-encrypt' }),
    optLate = h('input', { type: 'checkbox', id: 'opt-late' }),
    encPass = h('input', { type: 'password', id: 'enc-pass', autocomplete: 'new-password', 'aria-label': 'Passphrase for the encrypted ZIP' }),
    encPass2 = h('input', { type: 'password', id: 'enc-pass2', autocomplete: 'new-password', 'aria-label': 'Repeat the passphrase' });
  // Sealing with the Owner key asks for no passphrase; the Owner passphrase opens the file later.
  const ownerOpt = h('option', { value: 'owner' });
  const encMethod = h('select', { id: 'enc-method', 'aria-label': 'Encrypt with' }, h('option', { value: 'passphrase' }, 'a passphrase typed here'), ownerOpt);
  const passFields = [h('label', null, 'Passphrase ', encPass), h('label', null, 'Repeat it ', encPass2)];
  const ownerNote = h('div', { class: 'sev-info', id: 'enc-owner-note', hidden: true }, 'The file opens with your Owner passphrase, the one in use when it was made. If you change the Owner passphrase later, older files still need the old one.');
  const syncEnc = () => {
    const open = typeof DFOwnerSession !== 'undefined' && DFOwnerSession.isUnlocked();
    ownerOpt.disabled = !open;
    ownerOpt.textContent = open ? 'my Owner key' : 'my Owner key (unlock Owner mode first)';
    if (!open && encMethod.value === 'owner') encMethod.value = 'passphrase';
    const owner = encMethod.value === 'owner';
    passFields.forEach((l) => (l.hidden = owner));
    ownerNote.hidden = !owner;
  };
  encMethod.addEventListener('change', syncEnc);
  syncEnc();
  if (typeof DFOwnerSession !== 'undefined') onLeave(DFOwnerSession.onChange(syncEnc));
  const opts = () => ({ assets: optAssets.checked, scripts: optScripts.checked, format: optFormat.checked, preview: optPreview.checked, responsive: optWidths.checked, late: optLate.checked });
  // One-file downloads reuse the package builder so every file has the same content as in the ZIP.
  const single = (label, id, pick, type) =>
    h(
      'button',
      {
        id,
        disabled: !sel,
        on: {
          click: async () => {
            const r = await busy('Reading the part', () => buildElementPackage(sel, { assets: false, preview: false, format: optFormat.checked, scripts: pick.scripts === true, forcePart: true }));
            const paths = [].concat(pick.path);
            const found = paths.map((p) => r.files.find((x) => x.path === p)).filter(Boolean);
            if (!found.length) throw new Error('This part has no ' + label + ' to export.');
            const data = found.length === 1 ? found[0].data : found.map((f) => '/* ' + f.path + ' */\n' + f.data).join('\n');
            const fileName = r.name + '-' + paths[0].split('/').pop().replace(/^.*(\.\w+)$/, (m, x) => (found.length > 1 ? 'all' + x : m));
            await saveGuarded(fileName, data, type);
          },
        },
      },
      label
    );
  v.append(
    section(
      'Selected part',
      sel ? h('div', { class: 'sev-info mono' }, DF.state.info.selectors[0].selector) : needsSelection(),
      h(
        'div',
        { class: 'sev-info' },
        'Everything that can be read for the part you picked: HTML, CSS, JavaScript that refers to it, data, images and fonts, and a README that describes it. If you pick the whole page, you get the whole page instead.'
      ),
      h(
        'div',
        { class: 'row' },
        h('label', null, optAssets, ' download images and fonts (asks for site access)'),
        h('label', null, optScripts, ' search page scripts for code that uses this part'),
        h('label', null, optFormat, ' format code (readable indentation)'),
        h('label', null, optPreview, ' include a preview picture'),
        h('label', null, optWidths, ' capture 3 widths (resizes this browser window for a moment)'),
        h('label', null, optLate, ' include resources that load after the page (start watching first)'),
        h('button', { id: 'el-late-start', on: { click: startLateWatch } }, 'Start watching for late resources'),
        h('label', null, optEncrypt, ' encrypt the full ZIP'),
        h('label', { class: 'enc-with' }, 'with ', encMethod),
        ...passFields,
        ownerNote,
        h('label', null, optSave, ' also save to workspace')
      ),
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            id: 'el-zip',
            class: 'primary',
            disabled: !sel,
            on: {
              click: async () => {
                const withOwner = optEncrypt.checked && encMethod.value === 'owner';
                if (withOwner && !DFOwnerSession.isUnlocked()) {
                  toast('Owner mode is locked. Unlock it in the Owner tab, or encrypt with a passphrase.');
                  return;
                }
                if (optEncrypt.checked && !withOwner && (encPass.value.length < DFEncExport.MIN_PASSPHRASE || encPass.value !== encPass2.value)) {
                  toast(encPass.value.length < DFEncExport.MIN_PASSPHRASE ? 'Use a passphrase of at least ' + DFEncExport.MIN_PASSPHRASE + ' characters.' : 'The two passphrases do not match.');
                  return;
                }
                const r = await busy('Building the export', (step) => buildElementPackage(sel, opts(), step));
                const root = (r.page ? 'page-' : 'part-') + r.name;
                const safe = await guardFiles(r.files);
                if (!safe) return;
                const zip = await DFZip.buildAsync(safe.map((f) => ({ path: root + '/' + f.path, data: f.data })));
                if (optEncrypt.checked) {
                  const plain = new Uint8Array(await zip.arrayBuffer());
                  const sealed = withOwner ? await DFOwnerSession.sealExport(plain) : await DFEncExport.encrypt(plain, encPass.value);
                  encPass.value = '';
                  encPass2.value = '';
                  download(root + '-' + stamp() + '.zip.devforge-enc', sealed, 'application/json');
                } else {
                  download(root + '-' + stamp() + '.zip', zip, 'application/zip');
                }
                if (optSave.checked && !r.page) await saveToWorkspace('component', DF.state.info.selectors[0].selector, { html: r.c.html, css: r.c.css });
                status((r.page ? 'Page' : 'Part') + ' export: ' + safe.length + ' files.' + startWith(safe), 'ok');
              },
            },
          },
          'Download everything (ZIP)'
        ),
        single('Outer HTML', 'el-outer', { path: 'html/outer.html' }, 'text/html'),
        single('Inner HTML', 'el-inner', { path: 'html/inner.html' }, 'text/html'),
        single('CSS', 'el-css', { path: 'css/styles.css' }, 'text/css'),
        single('JavaScript', 'el-js', { path: ['js/handlers.js', 'js/inline-scripts.js', 'js/external-fragments.js'], scripts: true }, 'text/javascript'),
        single('Documentation', 'el-doc', { path: 'README.md' }, 'text/markdown'),
        single('Metadata', 'el-meta', { path: 'data/meta.json' }, 'application/json')
      ),
      h(
        'div',
        { class: 'row' },
        h('label', { for: 'el-gen-target' }, 'Component code '),
        genTarget,
        genName,
        h(
          'button',
          {
            id: 'el-gen',
            disabled: !sel,
            on: {
              click: async () => {
                const name = genName.value.trim() || 'component';
                const rec = await busy('Reading the part', () => call('recreate', sel));
                const meta = { tool: chrome.runtime.getManifest().version, source: DF.state.info.selectors[0].selector, page: DF.state.url };
                const files = DFGen.componentFiles(rec, genTarget.value, name, meta).files;
                const safe = await guardFiles(files);
                if (!safe) return;
                const root = slug(name);
                download('component-' + root + '-' + stamp() + '.zip', await DFZip.buildAsync(safe.map((f) => ({ path: root + '/' + f.path, data: f.data }))), 'application/zip');
                status('Component written: ' + safe.length + ' files.' + startWith(safe) + ' The code was generated from the computed styles and needs a check against the original.', 'ok');
              },
            },
          },
          'Generate component (ZIP)'
        )
      )
    ),
    section(
      'Whole page',
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            on: {
              click: async () =>
                saveGuarded('page-' + stamp() + '.html', await call('fullDom'), 'text/html'),
            },
          },
          'Complete DOM (HTML)'
        ),
        h(
          'button',
          {
            on: {
              click: async () => {
                const r = await call('resourceMap');
                saveGuarded(
                  'resources-' + stamp() + '.json',
                  JSON.stringify(r, null, 2),
                  'application/json'
                );
              },
            },
          },
          'Resource list (JSON)'
        ),
        h(
          'button',
          {
            on: {
              click: async () => {
                const r = await call('extractData', 'metadata');
                await saveGuarded('metadata.json', JSON.stringify(r, null, 2), 'application/json');
              },
            },
          },
          'Metadata'
        ),
        h(
          'button',
          {
            on: {
              click: async () => {
                const s = await call('scriptsInfo');
                await saveGuarded('scripts.json', JSON.stringify(s, null, 2), 'application/json');
              },
            },
          },
          'Scripts list'
        ),
        h(
          'button',
          {
            class: 'primary',
            on: {
              click: async () => {
                try {
                  const md = await busy('Running all audits', developerReport);
                  download('devforge-report-' + stamp() + '.md', md, 'text/markdown');
                } catch (e) {
                  toast(e.message);
                }
              },
            },
          },
          'Developer report (MD)'
        )
      )
    ),
    bundleSection(),
    section(
      'Project export',
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            on: {
              click: async () => {
                const ps = await DFStore.listProjects();
                const p = ps.find((x) => x.id === DF.state.project) || ps[0];
                if (!p) return toast('No project yet - create one in Workspace.');
                const items = await DFStore.listItems(p.id);
                const about = (c) => {
                  const count = c ? c.files.filter((f) => /^items\/[^/]+\/item\.json$/.test(f.path)).length : items.length;
                  return JSON.stringify({ project: p, count, ...(c ? { secretsCheck: DFExportGuard.summary(c) } : {}) }, null, 2);
                };
                const files = [{ path: 'project.json', data: about(), redo: about }];
                items.forEach((it, i) => {
                  const base = `items/${(i + 1 + '').padStart(3, '0')}-${it.kind}-${slug(it.title)}`;
                  if (it.payload && it.payload.html != null)
                    files.push({ path: base + '/index.html', data: it.payload.html });
                  if (it.payload && it.payload.css != null)
                    files.push({ path: base + '/styles.css', data: it.payload.css });
                  files.push({ path: base + '/item.json', data: JSON.stringify(it, null, 2) });
                });
                const safe = await guardFiles(files);
                if (!safe) return;
                download(
                  'project-' + slug(p.name) + '-' + stamp() + '.zip',
                  await DFZip.buildAsync(safe),
                  'application/zip'
                );
              },
            },
          },
          'Current workspace project (ZIP)'
        )
      )
    ),
    section(
      'Screenshots',
      h(
        'div',
        { class: 'row' },
        h('button', { on: { click: () => shot('visible') } }, 'Visible area'),
        h('button', { disabled: !sel, on: { click: () => shot('element') } }, 'Selected element'),
        h('button', { on: { click: () => shot('full') } }, 'Full page (stitched)')
      ),
      h(
        'div',
        { class: 'sev-info' },
        'Full page stitches scrolled captures (a fixed bar shows once, at the top; a sticky part shows once, in its place); very long pages are capped at 20 screens. Needs access to this tab (a click on the toolbar icon or all-sites access).'
      ),
      h('div', { id: 'shot-out' })
    ),
    section(
      'Before / after pixel diff',
      h(
        'div',
        { class: 'row' },
        h('button', { on: { click: () => snapshot('before') } }, '1. Snapshot "before"'),
        h('button', { on: { click: () => snapshot('after') } }, '2. Snapshot "after"'),
        h('button', { on: { click: pixelDiff } }, '3. Compare')
      ),
      h('div', { id: 'diff-out' })
    ),
    section(
      'Compare two exports',
      h('div', { class: 'sev-info' }, 'Pick two ZIP files made by Export or Site. The report lists the files that were added, removed or changed. Nothing is uploaded.'),
      h(
        'div',
        { class: 'row' },
        h('label', null, 'First ZIP ', cmpA),
        h('label', null, 'Second ZIP ', cmpB),
        h('button', { id: 'cmp-run', class: 'primary', on: { click: () => compareExports(cmpA, cmpB, cmpOut) } }, 'Compare')
      ),
      cmpOut
    )
  );
});

// Starts the page agent's observers. Resources that load before this is pressed are only listed if
// the browser still keeps their timing.
async function startLateWatch() {
  try {
    const r = await call('lateStart');
    toast(r.timingObserver ? 'Watching for resources that load now.' : 'Watching for new script, style and image elements. Timing for requests is not available here.');
  } catch (e) {
    toast(e.message);
  }
}

// Two ZIPs as files, compared with lib/exportdiff.js. The report is shown here and can be saved
// as Markdown or JSON; both saves go through the secrets check, because a report quotes page text.
async function compareExports(inA, inB, out) {
  const fa = inA.files[0];
  const fb = inB.files[0];
  clear(out);
  if (!fa || !fb) {
    out.append(h('div', { class: 'card sev-error' }, 'Choose two ZIP files first.'));
    return;
  }
  try {
    const res = await busy('Comparing the exports', async () => {
      const ra = await DFZip.read(fa);
      const rb = await DFZip.read(fb);
      const r = await DFExportDiff.compare(ra.files, rb.files, { nameA: fa.name, nameB: fb.name });
      return { r, skipped: [...ra.skipped.map((x) => ({ side: fa.name, ...x })), ...rb.skipped.map((x) => ({ side: fb.name, ...x }))] };
    });
    let md = DFExportDiff.toMarkdown(res.r);
    if (res.skipped.length) md += '\nSkipped because the name is unsafe: ' + res.skipped.map((x) => '`' + x.name.replace(/`/g, "'") + '` in ' + x.side.replace(/`/g, "'")).join(', ') + '.\n';
    const json = JSON.stringify({ ...res.r, skipped: res.skipped }, null, 2) + '\n';
    const stampNow = stamp();
    out.append(
      h('div', { class: 'row' },
        h('button', { on: { click: () => saveGuarded('comparison-' + stampNow + '.md', md, 'text/markdown') } }, icon('download', 13), ' Save Markdown'),
        h('button', { on: { click: () => saveGuarded('comparison-' + stampNow + '.json', json, 'application/json') } }, icon('download', 13), ' Save JSON')
      ),
      h('pre', { class: 'code-box', id: 'cmp-md' }, md)
    );
    status('Comparison done: ' + res.r.summary.changed + ' changed, ' + res.r.summary.added + ' added, ' + res.r.summary.removed + ' removed.', 'ok');
  } catch (e) {
    out.append(h('div', { class: 'card sev-error' }, e.message));
    status(e.message, 'err');
  }
}
// Scrolls the element into view and waits until it stays put. A scroll started earlier (picking the
// element, on a page with smooth scrolling) can still be moving and would carry the page away again.
async function settledRect(handle) {
  let box = await call('rectOf', handle);
  for (let i = 0; i < 10; i++) {
    await sleep(120);
    const now = await call('rectNow', handle);
    if (Math.abs(now.x - box.x) < 1 && Math.abs(now.y - box.y) < 1) return now;
    box = await call('rectOf', handle);
  }
  return box;
}
// The same for a page position, for the slices of a full-page picture.
async function settledScroll(y) {
  let at = await call('scrollToY', y);
  for (let i = 0; i < 10; i++) {
    await sleep(120);
    const now = await exec(() => scrollY);
    if (Math.abs(now - at) < 1) return now;
    at = await call('scrollToY', y);
  }
  return at;
}
// A picture of the selected element. Chrome spaces captures out (see capture), and a page that
// scrolls by itself can move again in that pause, so the element's place is read once more after the
// capture and the picture is taken again if it moved.
async function captureElement(handle) {
  let box, img;
  for (let i = 0; i < 4; i++) {
    box = await settledRect(handle);
    await call('clearHighlight');
    await sleep(250);
    img = await loadImg(await capture());
    const now = await call('rectNow', handle);
    if (Math.abs(now.x - box.x) < 1 && Math.abs(now.y - box.y) < 1) break;
  }
  return { box, img };
}
// Still outside the window after scrolling to it: the page did not move. Cookie and sign-in boxes
// often hold the page still this way until they are closed. A part with no box (display: none) sits
// at 0, 0 with no size; that is not counted here.
const outOfWindow = (b) =>
  b.w > 0 && b.h > 0 && (b.y >= b.vh || b.y + b.h <= 0 || b.x >= b.vw || b.x + b.w <= 0);
// Chrome allows two captureVisibleTab calls per second per extension; space them out.
let lastCapture = 0;
async function capture() {
  const t = await activeTab();
  const wait = lastCapture + 550 - Date.now();
  if (wait > 0) await sleep(wait);
  lastCapture = Date.now();
  try {
    return await chrome.tabs.captureVisibleTab(t.windowId, { format: 'png' });
  } catch (e) {
    if (/all_urls|activeTab|permission/i.test(e.message))
      throw new Error(
        'Screenshots need permission for this tab. ' +
          NO_ACCESS_MSG.replace('DevForge has no access to this tab right now. ', '')
      );
    throw e;
  }
}
const loadImg = (src) =>
  new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error('image decode failed'));
    i.src = src;
  });
async function shot(mode) {
  try {
    await ensureAgent();
    const out = clear($('#shot-out'));
    let canvas;
    if (mode === 'visible') {
      const img = await loadImg(await capture());
      canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      canvas.getContext('2d').drawImage(img, 0, 0);
    } else if (mode === 'element') {
      if (!DF.state.h) throw new Error('Select an element first.');
      // By handle, so elements inside shadow roots (unreachable by querySelector) work too.
      const { box, img } = await captureElement(DF.state.h);
      const sx = img.width / box.vw;
      const cx = Math.max(0, box.x * sx),
        cy = Math.max(0, box.y * sx),
        cw = Math.min(img.width - cx, box.w * sx),
        ch = Math.min(img.height - cy, box.h * sx);
      if (cw < 1 || ch < 1)
        throw new Error(
          outOfWindow(box)
            ? 'The element is outside the window and the page did not scroll to it. A cookie or sign-in box can hold a page still: close it and try again.'
            : 'The element has no size on the page.'
        );
      canvas = document.createElement('canvas');
      canvas.width = cw;
      canvas.height = ch;
      canvas.getContext('2d').drawImage(img, cx, cy, cw, ch, 0, 0, cw, ch);
      if (box.h > box.vh)
        out.append(
          h(
            'div',
            { class: 'sev-warn' },
            'Element is taller than the viewport; only the visible part was captured.'
          )
        );
    } else {
      // cw and ch are the visible page without the window's scroll bars. The picture of the window includes
      // them, so each slice is cut to that size, and the slices are ch apart.
      const m = await exec(() => {
        const root = document.compatMode === 'CSS1Compat' ? document.documentElement : document.body;
        return {
          sh: document.documentElement.scrollHeight,
          vh: innerHeight,
          vw: innerWidth,
          cw: root.clientWidth || innerWidth,
          ch: root.clientHeight || innerHeight,
          dpr: devicePixelRatio,
          sy: scrollY,
        };
      });
      const n = Math.max(1, Math.min(20, Math.ceil(m.sh / m.ch)));
      const parts = [];
      await call('clearHighlight');
      try {
        for (let i = 0; i < n; i++) {
          const y = Math.min(i * m.ch, Math.max(0, m.sh - m.ch));
          await settledScroll(y);
          // Fixed/sticky headers would repeat on every slice: keep them on the first one only.
          if (i === 1) await call('fixedToggle', true);
          status(`Capturing ${i + 1} / ${n}…`);
          await sleep(250);
          const img = await loadImg(await capture());
          parts.push({ img, y });
        }
      } finally {
        await call('fixedToggle', false).catch(() => {});
        await call('scrollToY', m.sy).catch(() => {});
        status('');
      }
      const s = parts[0].img.width / m.vw;
      canvas = document.createElement('canvas');
      const sw = Math.round(m.cw * s),
        sh = Math.round(m.ch * s);
      canvas.width = sw;
      canvas.height = Math.round(Math.min(m.sh, n * m.ch) * s);
      const ctx = canvas.getContext('2d');
      parts.forEach((p) => ctx.drawImage(p.img, 0, 0, sw, sh, 0, Math.round(p.y * s), sw, sh));
      if (n * m.ch < m.sh)
        out.append(
          h('div', { class: 'sev-warn' }, 'Page is longer than 20 screens; the bottom was cut off.')
        );
    }
    const url = canvas.toDataURL('image/png');
    out.append(
      h('img', { src: url, style: { maxWidth: '100%', border: '1px solid var(--bd)' } }),
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            on: {
              click: () =>
                canvas.toBlob((b) => download('screenshot-' + mode + '-' + stamp() + '.png', b)),
            },
          },
          'Download PNG'
        ),
        h(
          'button',
          {
            on: {
              click: () => saveToWorkspace('screenshot', mode + ' screenshot', { dataUrl: url }),
            },
          },
          'Save to workspace'
        )
      )
    );
  } catch (e) {
    status(e.message, 'err');
    toast(e.message);
  }
}
const snaps = {};
async function snapshot(which) {
  try {
    const img = await loadImg(await capture());
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    c.getContext('2d').drawImage(img, 0, 0);
    snaps[which] = c;
    toast(which + ' snapshot taken (' + img.width + '×' + img.height + ')');
  } catch (e) {
    toast(e.message);
  }
}
function pixelDiff() {
  const out = clear($('#diff-out'));
  if (!snaps.before || !snaps.after)
    return out.append(
      h(
        'div',
        { class: 'sev-warn' },
        'Take both snapshots first (keep the page at the same scroll position and size).'
      )
    );
  const a = snaps.before,
    b = snaps.after;
  if (a.width !== b.width || a.height !== b.height)
    return out.append(
      h(
        'div',
        { class: 'sev-error' },
        `Snapshot sizes differ (${a.width}×${a.height} vs ${b.width}×${b.height}); resize the window back and retake.`
      )
    );
  const da = a.getContext('2d').getImageData(0, 0, a.width, a.height),
    db = b.getContext('2d').getImageData(0, 0, b.width, b.height);
  const c = document.createElement('canvas');
  c.width = a.width;
  c.height = a.height;
  const cx = c.getContext('2d');
  const od = cx.createImageData(a.width, a.height);
  let diff = 0;
  const total = a.width * a.height;
  for (let i = 0; i < da.data.length; i += 4) {
    const d =
      Math.abs(da.data[i] - db.data[i]) +
      Math.abs(da.data[i + 1] - db.data[i + 1]) +
      Math.abs(da.data[i + 2] - db.data[i + 2]);
    if (d > 24) {
      diff++;
      od.data[i] = 255;
      od.data[i + 1] = 40;
      od.data[i + 2] = 80;
      od.data[i + 3] = 255;
    } else {
      od.data[i] = da.data[i];
      od.data[i + 1] = da.data[i + 1];
      od.data[i + 2] = da.data[i + 2];
      od.data[i + 3] = 70;
    }
  }
  cx.putImageData(od, 0, 0);
  out.append(
    h(
      'div',
      null,
      `${((diff / total) * 100).toFixed(2)}% of pixels differ (${diff.toLocaleString()} of ${total.toLocaleString()}; threshold 24/765 per pixel)`
    ),
    h('img', { src: c.toDataURL(), style: { maxWidth: '100%', border: '1px solid var(--bd)' } })
  );
}
