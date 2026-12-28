// Builder tab: put ready-made sections on the page you are looking at and see them at once.
// The side panel cannot drag onto the page, so a section is chosen here and placed with a click on
// the page, where a blue line shows where it will go. Everything is temporary (agent/builder.js).

// What the page agent needs to build one library section: with DevForge's scoped CSS (in the site's
// colours when those were read), or with Tailwind classes only, for a page that has its own Tailwind.
function builderSpec(s, opts = {}) {
  if (opts.tailwind) return { kind: s.id, name: s.name, tree: s.tree, css: '', mode: 'tw' };
  return { kind: s.id, name: s.name, tree: s.tree, css: DFSections.pageCssFor(s.id, opts.vars), mode: 'css', vars: { ...DFSections.VARS, ...DFSections.safeVars(opts.vars) } };
}
// A section saved to the Workspace (checked by DFStored.builderSection), ready to place again.
function builderSavedSpec(p) {
  if (!DFSections.byId(p.kind)) throw new Error('This version has no "' + p.kind + '" section, so it cannot be placed.');
  if (p.mode === 'tw') return { kind: p.kind, name: p.name, tree: p.tree, css: '', mode: 'tw' };
  return { kind: p.kind, name: p.name, tree: p.tree, css: DFSections.pageCssFor(p.kind, p.vars), mode: 'css', vars: { ...DFSections.VARS, ...DFSections.safeVars(p.vars) }, style: DFBuildTree.cleanStyle(p.style), extraCss: p.extraCss };
}
// The code of a placed section as it is on the page now (builderSnapshot): its HTML with the style
// panel's values on the root, the section's CSS in the colours it was placed with, and its extra CSS.
function builderSnapshotCode(snap) {
  if (snap.mode === 'tw') return DFBuildTree.toHtml(snap.tree, snap.kind, 'tw');
  const style = Object.entries(DFBuildTree.cleanStyle(snap.style))
    .filter(([, v]) => v)
    .map(([k, v]) => k + ':' + v)
    .join(';');
  // The values are checked colours, pixels and alignments, so they need no escaping beyond quotes.
  const html = DFBuildTree.toHtml(snap.tree, snap.kind, 'css').replace(/^<([a-z0-9]+)([^>]*)>/, (m, tag, attrs) => (style ? '<' + tag + attrs + ' style="' + style.replace(/"/g, '&quot;') + '">' : m));
  const extra = snap.extraCss ? DFBuildTree.scopeCss(snap.extraCss, snap.kind, null, { copy: true }).css : '';
  return '<style>\n' + DFSections.cssFor(snap.kind, snap.vars) + (extra ? '\n' + extra : '') + '\n</style>\n' + html;
}
// The code a person copies: the HTML with scoped classes plus its CSS (in the site's colours when
// those are on), or the Tailwind version.
function builderCode(s, mode, vars) {
  if (mode === 'tw') return DFBuildTree.toHtml(s.tree, s.id, 'tw');
  return '<style>\n' + DFSections.cssFor(s.id, vars) + '\n</style>\n' + DFBuildTree.toHtml(s.tree, s.id, 'css');
}

// Redraws the list and the changes on the Builder tab, set while that tab is shown. Unlike show('build')
// it does not run the tab's leave steps, so dragging on the page stays on.
let builderRefresh = null;

const BUILDER_AWAY = {
  address: 'the page went to another address. It comes back if the page goes back there',
  gone: 'the page drew that part again without the spot it was in',
  keeps: 'the page keeps removing it',
};
// Placing ended without a section: the hint about moving the mouse over the page goes too.
function builderPlacingCancelled() {
  status('Placing cancelled', 'note mode');
  const hint = $('#build-state');
  if (hint) hint.textContent = '';
}
// Called from panel/boot.js when the page reports that a section was placed or placing ended.
function builderMessage(m) {
  if (m.event === 'inserted') {
    status('Section added. Reload the page to remove everything Builder added.', 'ok');
    if (DF.state.tab === 'build') show('build');
  } else if (m.event === 'cancelled') builderPlacingCancelled();
  else if (m.event === 'moved') {
    status('Section moved. Undo puts it back.', 'ok');
    if (DF.state.tab === 'build' && builderRefresh) builderRefresh().catch(showError);
  } else if (m.event === 'edited') {
    status('Text changed. Undo puts the old text back.', 'ok');
    if (DF.state.tab === 'build' && builderRefresh) builderRefresh().catch(showError);
  } else if (m.event === 'back') {
    status((m.ids.length === 1 ? 'A section' : m.ids.length + ' sections') + ' went back on the page after the page drew that part again.', 'ok');
    if (DF.state.tab === 'build' && builderRefresh) builderRefresh().catch(showError);
  } else if (m.event === 'away') {
    // The name comes from the list, the reason from a fixed set: nothing in the message is shown as it came.
    call('builderList')
      .then((list) => {
        const it = list.find((x) => x.id === m.id);
        status((it ? it.name : 'A section') + ' is off the page: ' + BUILDER_AWAY[m.why] + '. "Put back" in Builder places it again.', 'err');
        if (DF.state.tab === 'build' && builderRefresh) return builderRefresh();
      })
      .catch(showError);
  } else if (m.event === 'move-failed') status('The section could not be moved there. Try another spot.', 'err');
  else status('The section could not be placed there. Try another spot.', 'err');
}

registerTab('build', 'Builder', async (v) => {
  const B = (DF.state.builder = DF.state.builder || { where: 'auto', match: true, tailwind: false });
  const lookLine = h('div', { class: 'sev-info', id: 'build-look' });
  const shots = h('div', { id: 'build-shots' });
  // The site's look is read again before every insert, so a page that changed its theme since the
  // tab was opened is matched as it is now. B.look keeps the last reading for Copy HTML and CSS.
  async function siteLook() {
    B.look = await call('builderSiteLook');
    return B.look;
  }
  const specFor = async (s) => {
    if (B.tailwind) return builderSpec(s, { tailwind: true });
    if (!B.match) return builderSpec(s, { vars: null });
    await drawLook();
    return builderSpec(s, { vars: B.look.vars });
  };
  // On the site's own Tailwind, say which of the section's classes the page really defines.
  async function twNote(s) {
    if (!B.tailwind) return;
    const c = await call('builderClassCoverage', DFBuildTree.tailwindClasses(s.tree));
    const total = c.defined.length + c.missing.length;
    const text =
      c.defined.length +
      ' of ' +
      total +
      ' Tailwind classes are defined by this page.' +
      (c.missing.length ? ' These have no effect here: ' + c.missing.slice(0, 12).join(' ') + (c.missing.length > 12 ? ' …' : '') : '') +
      (c.unreadable ? ' (' + plural(c.unreadable, 'stylesheet') + ' from other sites could not be read.)' : '');
    clear(lookLine).append(h('div', { class: c.missing.length ? 'sev-warn' : 'sev-info', id: 'build-tw-note' }, text));
  }
  const matchBox = h('input', { type: 'checkbox', id: 'build-match', checked: B.match, on: { change: (e) => ((B.match = e.target.checked), drawLook()) } });
  const twBox = h('input', { type: 'checkbox', id: 'build-tw', checked: B.tailwind, on: { change: (e) => ((B.tailwind = e.target.checked), drawLook()) } });
  const twLabel = h('label', { for: 'build-tw', hidden: true }, twBox, " Use the site's own Tailwind classes instead of DevForge's CSS");
  async function drawLook() {
    let look;
    try {
      look = await siteLook();
    } catch (e) {
      return clear(lookLine).append('Could not read the page: ' + e.message);
    }
    clear(lookLine);
    twLabel.hidden = !look.tailwind;
    if (!look.tailwind) B.tailwind = twBox.checked = false;
    matchBox.disabled = B.tailwind;
    if (B.tailwind) return lookLine.append("Sections use Tailwind classes, so they take the site's own Tailwind styles.");
    if (look.tailwind === 'css') lookLine.append("This page's CSS is Tailwind. ");
    else if (look.tailwind) lookLine.append("This page's class names look like Tailwind, but some of its CSS could not be read to be sure. ");
    if (!B.match) return lookLine.append("Sections use DevForge's own colours and the page's font.");
    const v = look.vars;
    lookLine.append(
      'From this page: font ',
      mono(look.font.split(',')[0].replace(/["']/g, '')),
      ', text ',
      colorSwatch(v['--dfb-text']),
      ', background ',
      colorSwatch(v['--dfb-bg']),
      ...(v['--dfb-accent'] ? [', accent ', colorSwatch(v['--dfb-accent']), ' (from its ' + look.accentFrom + ')'] : [', no accent colour found, so the default is used']),
      v['--dfb-btn-radius'] === '999px' ? ', round-ended buttons' : v['--dfb-btn-radius'] ? ', button corners ' + v['--dfb-btn-radius'] : '',
      '.'
    );
  }
  const stateLine = h('div', { class: 'sev-info', id: 'build-state', role: 'status', 'aria-live': 'polite' });
  const listBox = h('div', { id: 'build-list' });

  const where = h(
    'select',
    { id: 'build-where', on: { change: (e) => (B.where = e.target.value) } },
    h('option', { value: 'auto' }, 'Above or below what I point at'),
    h('option', { value: 'inside' }, 'Inside it, at the end')
  );
  where.value = B.where;

  async function placeOnPage(s) {
    try {
      const spec = await specFor(s);
      pageMode = 'place';
      await call('builderStartPlacing', spec, { where: B.where }).catch((e) => {
        pageMode = null;
        throw e;
      });
      await twNote(s);
      stateLine.textContent = 'Move the mouse over the page. A blue line shows where "' + s.name + '" will go. Click to place it, or press Esc to cancel.';
      status(PLACE_PROMPT, 'note mode');
    } catch (e) {
      stateLine.textContent = 'Could not start: ' + e.message;
    }
  }
  async function addAtEnd(s) {
    try {
      const r = await call('builderInsert', await specFor(s), { where: 'inside' });
      await twNote(s);
      status(s.name + ' added at the end of the page.', 'ok');
      if (r.removed.length) toast('Left out: ' + r.removed.join(', '));
      await drawList();
    } catch (e) {
      stateLine.textContent = 'Could not add it: ' + e.message;
    }
  }

  const historyBox = h('div', { id: 'build-history' });
  // Runs one change on the page, then redraws the list and the history. Errors go to the status line.
  const act = (fn, done) =>
    guard(async () => {
      const r = await fn();
      if (done) status(typeof done === 'function' ? done(r) : done, 'ok');
      await drawList();
    });

  async function drawList() {
    // A redraw replaces every control, so the one that had the focus gets it back by its id.
    const had = document.activeElement && listBox.contains(document.activeElement) ? document.activeElement.id : '';
    await fillList();
    const again = had && document.getElementById(had);
    if (again && !again.disabled) again.focus({ preventScroll: true });
  }
  async function fillList() {
    clear(listBox);
    let items;
    let state;
    try {
      items = await call('builderList');
      state = await call('builderState');
    } catch (e) {
      return listBox.append(h('div', { class: 'sev-info' }, 'Builder cannot work on this tab: ' + e.message));
    }
    await drawHistory(state);
    const arrange = h(
      'button',
      {
        id: 'build-arrange',
        disabled: !items.length && !state.arranging,
        'aria-pressed': String(state.arranging),
        on: {
          click: guard(async () => {
            if (state.arranging) {
              await call('builderStopArrange');
              status('Dragging on the page is off.', 'note mode');
            } else {
              await call('builderStartArrange');
              status('Press on a section on the page and drag it. A gap shows where it will land. Esc while dragging cancels.', 'note mode');
            }
            await drawList();
          }),
        },
      },
      state.arranging ? 'Stop dragging on the page' : 'Drag sections on the page'
    );
    const editText = h(
      'button',
      {
        id: 'build-edit',
        'aria-pressed': String(state.editing),
        on: {
          click: guard(async () => {
            if (state.editing) {
              await call('builderStopEdit');
              status('Editing text on the page is off.', 'note mode');
            } else {
              await call('builderStartEdit', { site: B.siteText });
              status(
                'Click a piece of text ' +
                  (B.siteText ? 'on the page' : 'in a section on the page') +
                  ' and type. Enter keeps it, Esc puts the old text back.' +
                  (B.siteText ? " Links and buttons on the page do nothing until you stop. A reload brings the site's text back." : ''),
                'note mode'
              );
            }
            await drawList();
          }),
        },
      },
      state.editing ? 'Stop editing text' : 'Edit text on the page'
    );
    // Off by default: the site's own text is only edited when asked for. Kept until the panel closes.
    const siteBox = h('input', {
      type: 'checkbox',
      id: 'build-edit-site',
      checked: !!B.siteText,
      on: {
        change: guard(async (e) => {
          B.siteText = e.target.checked;
          if (!(await call('builderState')).editing) return;
          await call('builderStartEdit', { site: B.siteText });
          status(B.siteText ? "The site's own text can be edited too." : 'Only the sections can be edited now.', 'note mode');
        }),
      },
    });
    listBox.append(h('div', { class: 'row' }, arrange, editText, h('label', { for: 'build-edit-site' }, siteBox, " Also the site's own text")));
    if (!items.length) return listBox.append(h('div', { class: 'sev-info', id: 'build-none' }, 'No sections added yet.'));
    listBox.append(
      table(
        ['Section', 'On the page', hiddenLabel('Actions')],
        items.map((it) => {
          const usable = it.onPage && !it.hidden;
          return [
            it.name,
            !it.onPage ? 'no, ' + (it.away || 'the page removed it') : it.hidden ? 'hidden' : 'yes',
            h(
              'div',
              { class: 'row' },
              it.onPage
                ? h('button', { disabled: !usable, on: { click: guard(() => call('builderShow', it.id)) } }, 'Show')
                : h('button', { 'aria-label': 'Put ' + it.name + ' back on the page', on: { click: act(() => call('builderPutBack', it.id), (r) => (r.where === 'end' ? it.name + ' is back, at the end of the page: the spot it was in is gone.' : it.name + ' is back where it was.')) } }, 'Put back'),
              h('button', { disabled: !it.onPage, 'aria-label': 'Move ' + it.name + ' up', on: { click: act(() => call('builderMoveStep', it.id, -1)) } }, 'Up'),
              h('button', { disabled: !it.onPage, 'aria-label': 'Move ' + it.name + ' down', on: { click: act(() => call('builderMoveStep', it.id, 1)) } }, 'Down'),
              h('button', { disabled: !it.onPage, on: { click: act(() => call('builderDuplicate', it.id), 'Copied ' + it.name + '. The copy is right below it.') } }, 'Duplicate'),
              h('button', { disabled: !it.onPage, on: { click: act(() => call('builderHide', it.id, !it.hidden)) } }, it.hidden ? 'Unhide' : 'Hide'),
              h(
                'button',
                {
                  disabled: !usable || it.mode !== 'css',
                  title: it.mode !== 'css' ? 'This section uses Tailwind classes, so its look comes from those classes.' : null,
                  'aria-label': 'Style ' + it.name,
                  'aria-expanded': String(B.styling === it.id),
                  on: { click: guard(() => toggleStyle(it)) },
                },
                'Style'
              ),
              h(
                'button',
                {
                  disabled: !usable || it.mode !== 'css',
                  title: it.mode !== 'css' ? 'This section uses Tailwind classes, so its code is those classes. Copy Tailwind HTML shows it.' : null,
                  'aria-label': 'Code of ' + it.name,
                  'aria-expanded': String(B.coding === it.id),
                  on: { click: guard(() => toggleCode(it)) },
                },
                'Code'
              ),
              h('button', { disabled: !it.onPage, 'aria-label': 'Copy the code of ' + it.name, on: { click: guard(async () => { await copy(builderSnapshotCode(await call('builderSnapshot', it.id))); status('Copied ' + it.name + ' as it is on the page now.', 'ok'); }) } }, 'Copy code'),
              h('button', { disabled: !it.onPage, 'aria-label': 'Save ' + it.name + ' to the Workspace', on: { click: guard(() => saveSection(it)) } }, 'Save'),
              h('button', { disabled: !usable, on: { click: guard(() => previewWidths(it)) } }, 'Preview at 3 widths'),
              h('button', { on: { click: act(() => call('builderRemove', it.id), 'Removed ' + it.name + '. Undo puts it back.') } }, 'Remove')
            ),
          ];
        }),
        { class: 'compact' }
      ),
      h(
        'div',
        { class: 'row' },
        h('button', { id: 'build-zip', disabled: !items.some((it) => it.onPage && !it.hidden), on: { click: guard(() => exportSections('zip')) } }, 'Download ZIP'),
        h('button', { id: 'build-patch', disabled: !items.some((it) => it.onPage && !it.hidden && it.mode === 'css'), on: { click: guard(() => exportSections('patch')) } }, 'Copy CSS patch'),
        h('button', { id: 'build-compare-go', disabled: !items.some((it) => it.onPage && !it.hidden), on: { click: guard(() => beforeAfter()) } }, 'Before and after'),
        h('button', { id: 'build-clear', on: { click: act(() => call('builderRemoveAll'), 'Every section Builder added is gone from the page. Undo brings them back.') } }, 'Remove all')
      )
    );
    const styled = items.find((it) => it.id === B.styling && it.onPage && !it.hidden && it.mode === 'css');
    if (styled) await drawStyle(styled);
    else B.styling = null;
    const coded = items.find((it) => it.id === B.coding && it.onPage && !it.hidden && it.mode === 'css');
    if (coded) await drawCode(coded, state);
    else B.coding = B.codeDraft = null;
  }

  // The style panel opens below the list, often out of sight, so it is scrolled into view and its first
  // control gets the focus. Closing it puts the focus back on that section's Style button.
  async function toggleStyle(it) {
    const opening = B.styling !== it.id;
    if (opening && B.coding) await closeCode();
    B.styling = opening ? it.id : null;
    await drawList();
    const box = $('#build-style');
    if (opening && box) {
      box.scrollIntoView({ block: 'nearest' });
      const first = box.querySelector('input, select, button');
      if (first) first.focus({ preventScroll: true });
    } else styleButtonOf(it.name);
  }
  function styleButtonOf(name) {
    const btn = [...listBox.querySelectorAll('button[aria-label]')].find((b) => b.getAttribute('aria-label') === 'Style ' + name);
    if (btn) btn.focus();
  }

  // A colour picker needs #rrggbb. The browser works the value out (a site's colours can be color-mix()),
  // and the result is read back as rgb() or color(srgb ...).
  function toHex(v) {
    const probe = h('span', { hidden: true });
    document.body.append(probe);
    probe.style.color = String(v || '').trim();
    const c = probe.style.color ? getComputedStyle(probe).color : '';
    probe.remove();
    let m = /^rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(c);
    let rgb = m && [m[1], m[2], m[3]].map(Number);
    if (!rgb && (m = /^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)/.exec(c))) rgb = [m[1], m[2], m[3]].map((x) => Number(x) * 255);
    return rgb ? '#' + rgb.map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join('') : '#000000';
  }
  // The style panel for one section. Sliders and colour pickers change the page while they move; the
  // change is recorded when they are let go, so one move is one undo step.
  async function drawStyle(it) {
    let cur;
    try {
      cur = await call('builderStyleOf', it.id);
    } catch (e) {
      return listBox.append(h('div', { class: 'sev-info' }, 'Could not read the style: ' + e.message));
    }
    let queue = Promise.resolve();
    const send = (props, preview) =>
      (queue = queue
        .then(() => call('builderStyle', it.id, props, { preview }))
        .then(async () => {
          if (preview) return;
          status('Style of ' + it.name + ' changed. Undo puts it back.', 'ok');
          await drawHistory(await call('builderState'));
        })
        .catch((e) => status('Could not change the style: ' + e.message, 'err')));
    const idFor = (name) => 'build-style-' + name.replace(/^-+/, '');
    const colour = (label, name) =>
      h(
        'div',
        { class: 'row' },
        h('label', { for: idFor(name) }, label),
        h('input', {
          type: 'color',
          id: idFor(name),
          value: toHex(cur.values[name]),
          on: { input: (e) => send({ [name]: e.target.value }, true), change: (e) => send({ [name]: e.target.value }, false) },
        })
      );
    const slider = (label, name, max) => {
      const value = parseInt(cur.values[name], 10) || 0;
      const shown = h('output', { for: idFor(name) }, value + ' px');
      return h(
        'div',
        { class: 'build-style-slider' },
        h('div', { class: 'row' }, h('label', { for: idFor(name) }, label), shown),
        h('input', {
          type: 'range',
          id: idFor(name),
          min: 0,
          max,
          step: 1,
          value: Math.min(value, max),
          on: {
            input: (e) => ((shown.textContent = e.target.value + ' px'), send({ [name]: e.target.value }, true)),
            change: (e) => send({ [name]: e.target.value }, false),
          },
        })
      );
    };
    const align = h(
      'select',
      { id: 'build-style-text-align', on: { change: (e) => send({ 'text-align': e.target.value }, false) } },
      ...['left', 'center', 'right'].map((v) => h('option', { value: v }, v[0].toUpperCase() + v.slice(1)))
    );
    align.value = ['left', 'center', 'right'].includes(cur.values['text-align']) ? cur.values['text-align'] : 'left';
    const all = Object.fromEntries(Object.keys(cur.values).map((n) => [n, '']));
    listBox.append(
      h(
        'fieldset',
        { id: 'build-style' },
        h('legend', {}, 'Style of ' + it.name),
        colour('Background', '--dfb-bg'),
        colour('Text', '--dfb-text'),
        colour('Softer text', '--dfb-muted'),
        colour('Buttons and links', '--dfb-accent'),
        slider('Corners', '--dfb-radius', 40),
        slider('Space above and below', 'padding-block', 200),
        slider('Space at the sides', 'padding-inline', 120),
        h('div', { class: 'row' }, h('label', { for: 'build-style-text-align' }, 'Text alignment'), align),
        h(
          'div',
          { class: 'row' },
          h('button', { id: 'build-style-reset', disabled: !cur.set.length, on: { click: act(() => call('builderStyle', it.id, all), 'The style of ' + it.name + ' is back to how it was added.') } }, 'Back to how it was added'),
          h('button', { id: 'build-style-close', on: { click: guard(() => toggleStyle(it)) } }, 'Close')
        )
      )
    );
  }

  /* ---------- download ---------- */
  // Every section that is on the page and not hidden, top first, as it is now. Both go through the
  // secrets check first.
  const pageHost = () => {
    try {
      return new URL(DF.state.url).host;
    } catch (_) {
      return '';
    }
  };
  async function exportSections(what) {
    const all = await call('builderList');
    const shown = all.filter((it) => it.onPage && !it.hidden).sort((a, b) => a.pos - b.pos);
    if (!shown.length) return status('No section is on the page to download.', 'err');
    const snaps = [];
    for (const it of shown) snaps.push(await call('builderSnapshot', it.id));
    const meta = { host: pageHost(), date: new Date().toISOString().slice(0, 10), left: all.length - shown.length };
    if (what === 'patch') {
      const text = await guardText(DFBuildExport.cssPatch(snaps, meta), 'styles.css');
      if (text === null) return;
      await copy(text);
      return status('Copied the CSS of ' + shown.length + (shown.length === 1 ? ' section' : ' sections') + '. Add it to the site\'s CSS.', 'ok');
    }
    const files = DFBuildExport.files(snaps, meta);
    const safe = await guardFiles(files);
    if (!safe) return;
    download('builder-sections-' + (meta.host || 'page').replace(/[^\w.-]/g, '_') + '-' + stamp() + '.zip', await DFZip.buildAsync(safe), 'application/zip');
    status('Downloaded ' + shown.length + (shown.length === 1 ? ' section' : ' sections') + ' as HTML and CSS, React, Vue and Web Components.' + (meta.left ? ' Hidden sections and ones off the page were left out.' : '') + leftNote(files, safe), 'ok');
  }

  /* ---------- before and after ---------- */
  // Two pictures of what the window shows: without the sections, then with them, side by side. The page
  // scrolls to the first section first. The sections are out of view only while the first picture is
  // taken, and that is not a change in the history.
  const compareBox = h('div', { id: 'build-compare' });
  const toPng = (canvas) => new Promise((res) => canvas.toBlob((b) => res(b), 'image/png'));
  function sideBySide(before, after) {
    const gap = Math.round(before.width / 40);
    const head = Math.max(28, Math.round(before.width / 30));
    const c = document.createElement('canvas');
    c.width = before.width + gap + after.width;
    c.height = head + Math.max(before.height, after.height);
    const g = c.getContext('2d');
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#111827';
    g.font = '600 ' + Math.round(head * 0.6) + 'px sans-serif';
    g.textBaseline = 'middle';
    g.fillText('Before', 8, head / 2);
    g.fillText('After', before.width + gap + 8, head / 2);
    g.drawImage(before, 0, head);
    g.drawImage(after, before.width + gap, head);
    return c;
  }
  async function beforeAfter() {
    const now = await call('builderState');
    if (now.placing || now.arranging || now.editing) throw new Error('Finish placing, dragging or editing text first, then take the pictures.');
    const shown = (await call('builderList')).filter((it) => it.onPage && !it.hidden).sort((a, b) => a.pos - b.pos);
    if (!shown.length) throw new Error('No section is on the page to compare.');
    clear(compareBox).append(loading('Taking the pictures'));
    status('Taking two pictures of the page: without the sections and with them.');
    let before;
    let after;
    try {
      await call('builderShow', shown[0].id);
      await call('clearHighlight');
      await sleep(300);
      after = await loadImg(await capture());
      await call('builderPeek', true);
      await sleep(300);
      before = await loadImg(await capture());
    } catch (e) {
      clear(compareBox);
      throw e;
    } finally {
      await call('builderPeek', false).catch(() => {});
    }
    const pics = [];
    for (const [name, img] of [['before', before], ['after', after]]) {
      const c = document.createElement('canvas');
      c.width = img.width;
      c.height = img.height;
      c.getContext('2d').drawImage(img, 0, 0);
      pics.push({ name, canvas: c });
    }
    pics.push({ name: 'before-and-after', canvas: sideBySide(before, after) });
    const files = [];
    for (const p of pics) files.push({ path: p.name + '.png', data: new Uint8Array(await (await toPng(p.canvas)).arrayBuffer()) });
    const show = (name, label) => {
      const url = URL.createObjectURL(new Blob([files.find((f) => f.path === name + '.png').data], { type: 'image/png' }));
      onLeave(() => URL.revokeObjectURL(url));
      return h('figure', { class: 'build-shot' }, h('figcaption', null, label), h('img', { src: url, alt: label + ': the page ' + (name === 'before' ? 'without' : 'with') + ' the sections' }));
    };
    const host = pageHost() || 'page';
    clear(compareBox).append(
      h('div', { class: 'build-compare' }, show('before', 'Before'), show('after', 'After')),
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            id: 'build-compare-zip',
            on: {
              click: guard(async () => {
                const safe = await guardFiles(files);
                if (!safe) return;
                download('builder-before-after-' + host.replace(/[^\w.-]/g, '_') + '-' + stamp() + '.zip', await DFZip.buildAsync(safe), 'application/zip');
                status('Downloaded before.png, after.png and before-and-after.png.', 'ok');
              }),
            },
          },
          'Download pictures'
        ),
        h('button', { on: { click: () => clear(compareBox) } }, 'Close')
      )
    );
    compareBox.scrollIntoView({ block: 'start' });
    status('Before and after are below the list. "Download pictures" saves both and one with the two side by side.', 'ok');
  }

  /* ---------- saved sections ---------- */
  // A placed section can be saved to the Workspace as it is now and put on any page later.
  const savedBox = h('div', { id: 'build-saved' });
  async function saveSection(it) {
    const snap = await call('builderSnapshot', it.id);
    const host = (() => {
      try {
        return new URL(DF.state.url).host;
      } catch (_) {
        return '';
      }
    })();
    await saveToWorkspace('builder', snap.name + (host ? ' on ' + host : ''), snap);
    status('Saved ' + it.name + ' to the Workspace. It is listed under "Saved in Workspace" to place again.', 'ok');
    await drawSaved();
  }
  async function drawSaved() {
    clear(savedBox);
    let items;
    try {
      items = (await DFStore.allItems()).filter((x) => x.kind === 'builder' && !x.locked).sort((a, b) => b.created - a.created);
    } catch (e) {
      return savedBox.append(h('div', { class: 'sev-info' }, 'The Workspace could not be read: ' + e.message));
    }
    if (!items.length) return savedBox.append(h('div', { class: 'sev-info', id: 'build-saved-none' }, 'Nothing saved yet. "Save" on a placed section keeps it here.'));
    const rows = [];
    const bad = new Set();
    for (const x of items) {
      const r = DFStored.builderSection(x.payload);
      if (!r.ok) {
        bad.add(r.why);
        continue;
      }
      const put = (where) =>
        guard(async () => {
          const spec = builderSavedSpec(r.value);
          if (where === 'click') {
            pageMode = 'place';
            await call('builderStartPlacing', spec, { where: B.where }).catch((e) => {
              pageMode = null;
              throw e;
            });
            status('Click on the page where ' + r.value.name + ' should go. Esc cancels.', 'note mode');
          } else {
            await call('builderInsert', spec, {});
            status('Added ' + r.value.name + ' at the end of the page.', 'ok');
            await drawList();
          }
        });
      rows.push([x.title, new Date(x.created).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }), h('div', { class: 'row' }, h('button', { 'aria-label': 'Place saved ' + r.value.name + ' on the page', on: { click: put('click') } }, 'Place on page'), h('button', { 'aria-label': 'Add saved ' + r.value.name + ' at the end of the page', on: { click: put('end') } }, 'Add at the end'))]);
    }
    if (rows.length) savedBox.append(table(['Saved section', 'Saved', hiddenLabel('Actions')], rows, { class: 'compact' }));
    if (bad.size) savedBox.append(h('div', { class: 'sev-warn' }, 'Some saved sections could not be used: ' + [...bad].join('; ') + '.'));
  }

  /* ---------- code editor ---------- */
  // Typed HTML is read in a document that is never shown (no scripts run and nothing loads there), turned
  // into a tree and cleaned by the same allow-list as the library sections; the page checks it again.
  // Extra CSS is limited to the one section on the page (DFBuildTree.scopeCss). What is typed shows on
  // the page after a short pause; Apply keeps it as one undo step, Close puts back the last applied code.
  // The typed text is kept in B.codeDraft, so redrawing the list does not lose it.
  const CODE_PAUSE_MS = 600;
  let codeTimer = 0;
  function readTyped(text, kind) {
    const trusted = DFTrusted.html('<body>' + DFBuildTree.muteHandlers(text));
    const doc = new DOMParser().parseFromString(trusted, 'text/html');
    const nodes = [...doc.body.childNodes].filter((n) => n.nodeType === 1 || (n.nodeType === 3 && n.nodeValue.trim()));
    if (nodes.length !== 1 || nodes[0].nodeType !== 1) throw new Error('The HTML needs exactly one outer element, like the <' + 'section> it started with.');
    return DFBuildTree.sanitize(DFBuildTree.fromDom(nodes[0], { kind, scoped: false }));
  }
  async function closeCode() {
    clearTimeout(codeTimer);
    B.coding = B.codeDraft = null;
    await call('builderCodeCancel');
  }
  async function toggleCode(it) {
    const opening = B.coding !== it.id;
    if (B.coding) await closeCode();
    if (opening) {
      B.coding = it.id;
      B.styling = null;
    }
    await drawList();
    const box = $('#build-code');
    if (opening && box) {
      box.scrollIntoView({ block: 'nearest' });
      $('#build-code-html').focus({ preventScroll: true });
    } else {
      const btn = [...listBox.querySelectorAll('button[aria-label]')].find((b) => b.getAttribute('aria-label') === 'Code of ' + it.name);
      if (btn) btn.focus();
    }
  }
  async function drawCode(it, state) {
    let cur;
    try {
      cur = await call('builderCodeOf', it.id);
    } catch (e) {
      return listBox.append(h('div', { class: 'sev-info' }, 'Could not read the code: ' + e.message));
    }
    // Shown code that is no longer waiting on the page was applied or undone by another change, so the
    // boxes start again from the page.
    if (B.codeDraft && (B.codeDraft.id !== it.id || (B.codeDraft.shown && state.code !== it.id))) B.codeDraft = null;
    const draft = B.codeDraft;
    const note = h('div', { id: 'build-code-note', class: 'sev-info', role: 'status' }, draft ? '' : 'Type to see the change on the page. Apply keeps it.');
    const say = (text, kind) => {
      note.className = kind === 'err' ? 'sev-err' : kind === 'warn' ? 'sev-warn' : 'sev-info';
      note.textContent = text;
    };
    let queue = Promise.resolve();
    const run = (preview) =>
      (queue = queue
        .then(async () => {
          const d = B.codeDraft;
          if (B.coding !== it.id || !d) return;
          let parsed;
          try {
            parsed = readTyped(d.html, it.kind);
          } catch (e) {
            return say(e.message + ' The page shows the last code that worked.', 'err');
          }
          const r = await call('builderSetCode', it.id, { tree: parsed.tree, css: d.css }, { preview });
          const left = [...new Set([...parsed.removed, ...r.removed])];
          const parts = [];
          if (left.length) parts.push('Left out of the HTML: ' + left.join(', ') + '.');
          if (r.cssRemoved.length) parts.push('Left out of the CSS: ' + r.cssRemoved.join(', ') + '.');
          if (preview) {
            B.codeDraft = { ...d, shown: true };
            say(parts.concat('Shown on the page. Apply keeps it, Close puts back the last applied code.').join(' '), parts.length ? 'warn' : 'info');
            return;
          }
          B.codeDraft = null;
          status(parts.concat('Code of ' + it.name + ' changed. Undo puts it back.').join(' '), parts.length ? 'warn' : 'ok');
          await drawList();
        })
        .catch((e) => say('Could not change the code: ' + e.message, 'err')));
    const typed = () => {
      B.codeDraft = { id: it.id, html: htmlBox.value, css: cssBox.value, shown: false };
      clearTimeout(codeTimer);
      codeTimer = setTimeout(() => run(true), CODE_PAUSE_MS);
    };
    const htmlBox = h('textarea', { id: 'build-code-html', rows: 14, spellcheck: 'false', wrap: 'off', on: { input: typed } });
    const cssBox = h('textarea', { id: 'build-code-css', rows: 6, spellcheck: 'false', wrap: 'off', placeholder: '.title { letter-spacing: 1px; }', on: { input: typed } });
    htmlBox.value = draft ? draft.html : DFBuildTree.toHtml(cur.tree, it.kind, 'short');
    cssBox.value = draft ? draft.css : cur.css;
    listBox.append(
      h(
        'fieldset',
        { id: 'build-code' },
        h('legend', {}, 'Code of ' + it.name),
        h('label', { for: 'build-code-html' }, 'HTML'),
        htmlBox,
        h('label', { for: 'build-code-css' }, 'Extra CSS for this section only. Class names as in the HTML above.'),
        cssBox,
        note,
        h(
          'div',
          { class: 'row' },
          h(
            'button',
            {
              id: 'build-code-apply',
              class: 'primary',
              on: {
                click: guard(() => {
                  clearTimeout(codeTimer);
                  B.codeDraft = B.codeDraft || { id: it.id, html: htmlBox.value, css: cssBox.value, shown: false };
                  return run(false);
                }),
              },
            },
            'Apply'
          ),
          h('button', { id: 'build-code-close', on: { click: guard(() => toggleCode(it)) } }, 'Close')
        )
      )
    );
    // Typed code that was taken off the page (the tab was left) shows again.
    if (draft && !draft.shown) {
      clearTimeout(codeTimer);
      codeTimer = setTimeout(() => run(true), 0);
    }
  }

  // Undo and redo for Builder's own changes, and the list of what was done, newest first.
  async function drawHistory(state) {
    clear(historyBox);
    const hist = await call('builderHistory');
    const undo = h('button', { id: 'build-undo', disabled: !state.undo, on: { click: act(() => call('builderUndo'), (r) => 'Undone: ' + r.what) } }, 'Undo');
    const redo = h('button', { id: 'build-redo', disabled: !state.redo, on: { click: act(() => call('builderRedo'), (r) => 'Done again: ' + r.what) } }, 'Redo');
    historyBox.append(h('div', { class: 'row' }, undo, redo, h('span', { class: 'sev-info' }, plural(state.undo, 'change') + (state.redo ? ', ' + state.redo + ' to redo' : ''))));
    if (!hist.done.length && !hist.undone.length) return;
    const list = h('ol', { id: 'build-changes', class: 'build-changes', reversed: true });
    for (const what of hist.done.slice().reverse()) list.append(h('li', null, what));
    const later = hist.undone.length ? h('div', { class: 'sev-info' }, 'Undone, can be redone: ' + hist.undone.join('; ')) : null;
    historyBox.append(h('details', { open: true }, h('summary', null, 'Your changes'), list, later || ''));
  }

  // The section at 360, 768 and 1280 px, using the same window resize as Export → capture 3 widths.
  async function previewWidths(it) {
    clear(shots).append(loading('Resizing the window and taking pictures'));
    // The list sits at the bottom of a long tab; bring the pictures to where the person is looking.
    shots.scrollIntoView({ block: 'nearest' });
    status('Taking pictures of ' + it.name + ' at 360, 768 and 1280 px. The window changes size for a few seconds.');
    const pics = [];
    const notes = [];
    const r = await elpkgWidthShots(it.handle, (file, png, about) => pics.push({ file, png, about }), notes);
    clear(shots);
    // The notes are written for Export's ZIP; here nothing is written, so that part is left off.
    for (const n of notes) shots.append(h('div', { class: 'sev-warn' }, n.note.replace(/^Not written: (\w)/, (_, c) => c.toUpperCase())));
    if (!r) return;
    for (const p of pics) {
      const url = URL.createObjectURL(new Blob([p.png], { type: 'image/png' }));
      onLeave(() => URL.revokeObjectURL(url));
      shots.append(h('figure', { class: 'build-shot' }, h('figcaption', null, p.about), h('img', { src: url, alt: it.name + ': ' + p.about })));
    }
    if (!pics.length) shots.append(h('div', { class: 'sev-warn' }, 'No picture could be taken. Keep the tab visible and try again.'));
    else status(plural(pics.length, 'picture') + ' of ' + it.name + ' below the list.', 'ok');
    shots.scrollIntoView({ block: 'start' });
  }

  const cards = DFSections.LIBRARY.map((s) =>
    h(
      'div',
      { class: 'card build-card', 'data-section': s.id },
      h('h3', null, s.name),
      h('div', { class: 'sev-info' }, s.about),
      h(
        'div',
        { class: 'row' },
        h('button', { class: 'primary', on: { click: guard(() => placeOnPage(s)) } }, 'Place on page'),
        h('button', { on: { click: guard(() => addAtEnd(s)) } }, 'Add at the end'),
        h('button', { on: { click: guard(() => copy(builderCode(s, 'css', B.match && B.look ? B.look.vars : null))) } }, 'Copy HTML and CSS'),
        h('button', { on: { click: guard(() => copy(builderCode(s, 'tw'))) } }, 'Copy Tailwind HTML')
      )
    )
  );

  v.append(
    section(
      'Builder',
      h('p', null, 'Add ready-made sections to this page and see them right away. Nothing changes on the site itself: reload the page and they are gone.'),
      h('div', { class: 'row' }, h('label', { for: 'build-where' }, 'Place the section'), where),
      h('div', { class: 'row' }, h('label', { for: 'build-match' }, matchBox, " Match this site's colours and font"), twLabel),
      lookLine,
      stateLine
    ),
    section('Sections', h('div', { class: 'sev-info' }, 'The Tailwind version uses stock Tailwind classes. It only looks right on a page that has those classes in its CSS.'), ...cards),
    section('On this page', historyBox, listBox, compareBox, shots),
    section('Saved in Workspace', savedBox)
  );
  await drawList();
  await drawSaved();
  await drawLook();
  builderRefresh = drawList;
  onLeave(() => {
    builderRefresh = null;
    // Code that was typed but not applied comes off the page; the boxes keep it for when the tab is back.
    clearTimeout(codeTimer);
    if (B.codeDraft) B.codeDraft.shown = false;
    call('builderCodeCancel').catch(() => {});
    if (pageMode === 'place') pageMode = null;
    call('builderStopPlacing').catch(() => {});
    call('builderStopArrange').catch(() => {});
    call('builderStopEdit').catch(() => {});
  });
});

registerCommand('build', 'Builder: add a section to the page', () => show('build'), '', 'section hero footer insert layout');
