registerTab('css', 'CSS', async (v) => {
  if (!DF.state.h) {
    v.append(needsSelection());
    return;
  }
  v.append(loading('Analysing CSS'));
  let c;
  try {
    c = await call('css', DF.state.h);
  } catch (e) {
    clear(v).append(h('div', { class: 'card sev-error' }, e.message));
    return;
  }
  clear(v);
  v.append(
    h(
      'div',
      { class: 'row' },
      h('span', { class: 'mono' }, DF.state.info.selectors[0].selector),
      c.confidence.provenance ? tagEl('observed') : '',
      h(
        'span',
        { class: 'sev-info' },
        c.confidence.value + (c.confidence.note ? ' - ' + c.confidence.note : '')
      )
    )
  );
  if (c.blockedSheets.length)
    v.append(
      h(
        'div',
        { class: 'card' },
        h('b', { class: 'sev-warn' }, plural(c.blockedSheets.length, 'unreadable stylesheet')),
        c.blockedSheets.map((b) => h('div', { class: 'mono sev-info' }, b.source)),
        h(
          'div',
          { class: 'row' },
          h(
            'button',
            { on: { click: () => fetchBlocked(c.blockedSheets, v) } },
            'Fetch & show them (asks for site permission)'
          )
        )
      )
    );
  /* edit */
  const undoState = h('span', { class: 'sev-info', id: 'hist' });
  const refreshHist = async () => {
    try {
      const hi = await call('history');
      undoState.textContent = `${plural(hi.undo, 'change')}, ${hi.redo} redoable`;
    } catch (_) {
      /* edit history is not available until the page agent has an edit */
    }
  };
  const prop = h('input', {
      class: 'grow',
      placeholder: 'property (e.g. color)',
      list: 'cssprops',
      'aria-label': 'CSS property',
    }),
    val = h('input', { class: 'grow', placeholder: 'value', 'aria-label': 'CSS value' });
  const doEdit = async (spec) => {
    try {
      await call('edit', spec);
      await refreshHist();
      toast('Applied (live preview, not saved to the site)');
    } catch (e) {
      toast(e.message);
    }
  };
  v.append(
    section(
      'Live edit',
      h(
        'div',
        { class: 'row' },
        prop,
        val,
        h(
          'button',
          {
            class: 'primary',
            on: {
              click: () =>
                prop.value &&
                doEdit({ kind: 'style', prop: prop.value.trim(), value: val.value.trim() }),
            },
          },
          'Apply'
        )
      ),
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            on: {
              click: async () => {
                try {
                  await call('undo');
                  await refreshHist();
                } catch (e) {
                  toast(e.message);
                }
              },
            },
          },
          '↶ Undo'
        ),
        h(
          'button',
          {
            on: {
              click: async () => {
                try {
                  await call('redo');
                  await refreshHist();
                } catch (e) {
                  toast(e.message);
                }
              },
            },
          },
          '↷ Redo'
        ),
        h(
          'button',
          {
            class: 'danger',
            on: {
              click: async () => {
                await call('resetAll');
                await refreshHist();
                toast('All changes reverted');
              },
            },
          },
          'Reset all'
        ),
        undoState
      )
    )
  );
  const ov = h('textarea', {
    rows: 5,
    placeholder:
      '/* override stylesheet: add or override rules, e.g.\n.btn { background: hotpink !important; } */',
    'aria-label': 'Override CSS',
  });
  v.append(
    section(
      'Override stylesheet',
      ov,
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          { on: { click: () => doEdit({ kind: 'css-rule', value: ov.value }) } },
          'Apply override'
        ),
        h(
          'span',
          { class: 'sev-info' },
          'Validated before applying. Only affects this tab until reload.'
        )
      )
    )
  );
  /* rules */
  const winners = c.winners;
  v.append(
    section(
      'Matched rules (' + c.rules.length + ')',
      c.rules.length
        ? c.rules
            .slice()
            .sort((a, b) => b.order - a.order)
            .map((r) =>
              h(
                'div',
                { class: 'card' },
                h(
                  'div',
                  { class: 'mono' },
                  r.selector,
                  ' ',
                  h('span', { class: 'tag' }, 'spec ' + r.specificity)
                ),
                h(
                  'div',
                  { class: 'sev-info mono' },
                  r.source + (r.context.length ? ' · ' + r.context.join(' · ') : '')
                ),
                ruleDeclarations(r, winners)
              )
            )
        : h(
            'div',
            { class: 'empty' },
            'No readable stylesheet rules match (styles may be inline, in a blocked sheet, or injected via adopted stylesheets).'
          )
    )
  );
  if (c.inline.length)
    v.append(
      section('Inline style', codeBlock(c.inline.map((d) => `${d.prop}: ${d.value};`).join('\n')))
    );
  if (Object.keys(c.variables).length) v.append(variablesSection(c));
  if (Object.keys(c.inherited).length)
    v.append(
      section(
        'Inherited',
        table(
          ['Property', 'Value', 'From'],
          Object.entries(c.inherited).map(([k, x]) => [k, x.value, x.inheritedFrom])
        )
      )
    );
  v.append(
    section(
      'Fonts',
      kv({
        stack: c.fonts.stack.join(', '),
        '@font-face': c.fonts.fontFaceRules.length
          ? c.fonts.fontFaceRules.map((f) => f.family + ' ' + f.weight).join(', ')
          : 'none readable',
        loaded: c.fonts.loadedFaces.map((f) => f.family + ' ' + f.weight).join(', ') || '-',
      })
    )
  );
  if (c.keyframes.length)
    v.append(
      section(
        'Keyframes',
        c.keyframes.map((k) => codeBlock(k.css))
      )
    );
  v.append(
    section(
      'Pseudo-state preview',
      h(
        'div',
        { class: 'row' },
        ['hover', 'focus', 'active'].map((s) =>
          h(
            'button',
            {
              on: {
                click: async () => {
                  const r = await call('forceState', DF.state.h, s, true);
                  if (r.applied) {
                    ov.value = (ov.value ? ov.value + '\n' : '') + r.css;
                    toast('Added :' + s + ' declarations to the override box. Press Apply.');
                  } else toast(r.note);
                },
              },
            },
            ':' + s
          )
        )
      ),
      h(
        'div',
        { class: 'sev-info' },
        'Emulated by copying :state declarations into the override stylesheet (true state forcing needs the debugger permission, which DevForge does not request).'
      )
    )
  );
  v.append(
    section(
      'Computed styles',
      h(
        'div',
        { class: 'row' },
        h('input', {
          class: 'grow',
          placeholder: 'filter…',
          'aria-label': 'Filter computed',
          on: {
            input: (e) => {
              const q = e.target.value.toLowerCase();
              for (const r of $('#comp').rows) r.hidden = !r.cells[0].textContent.includes(q);
            },
          },
        }),
        h(
          'button',
          {
            on: {
              click: async () =>
                download(
                  'computed-' + stamp() + '.json',
                  JSON.stringify(await call('computedAll', DF.state.h), null, 2),
                  'application/json'
                ),
            },
          },
          'Export JSON'
        )
      ),
      h(
        'div',
        { id: 'comp-wrap', style: { maxHeight: '260px', overflow: 'auto' } },
        h(
          'button',
          {
            on: {
              click: async (e) => {
                const all = await call('computedAll', DF.state.h);
                const t = table(
                  ['Property', 'Value'],
                  Object.entries(all).map(([k, x]) => [k, mono(x)])
                );
                t.id = 'comp';
                clear($('#comp-wrap')).append(t);
              },
            },
          },
          'Show all computed properties'
        )
      )
    )
  );
  /* export css */
  v.append(
    section(
      'Export',
      h(
        'div',
        { class: 'row' },
        h(
          'button',
          {
            on: {
              click: async () => {
                const x = await call('collectComponent', DF.state.h);
                copy(x.css);
              },
            },
          },
          'Copy component CSS'
        ),
        h(
          'button',
          {
            on: {
              click: async () => {
                const p = await call('patch');
                if (!p.count) return toast('No changes to export');
                download('devforge-patch-' + stamp() + '.css', p.patch, 'text/css');
              },
            },
          },
          'Export change patch'
        )
      )
    )
  );
  const hi = await call('history');
  undoState.textContent = `${plural(hi.undo, 'change')}, ${hi.redo} redoable`;
  if (hi.log.length)
    v.append(
      section(
        'Change log',
        table(
          ['When', 'Kind', 'Target', 'Before → After'],
          hi.log
            .slice()
            .reverse()
            .map((l) => [
              new Date(l.t).toLocaleTimeString(),
              l.kind,
              mono(l.selector || ''),
              mono(
                (l.prop ? l.prop + ': ' : '') +
                  (l.before == null ? '' : l.before) +
                  ' → ' +
                  (l.after == null ? '' : l.after)
              ),
            ])
        )
      )
    );
  v.append(
    h(
      'datalist',
      { id: 'cssprops' },
      [
        'color',
        'background',
        'background-color',
        'font-size',
        'font-weight',
        'font-family',
        'margin',
        'padding',
        'border',
        'border-radius',
        'display',
        'position',
        'width',
        'height',
        'opacity',
        'box-shadow',
        'transform',
        'gap',
        'flex',
        'grid-template-columns',
        'text-align',
        'visibility',
      ].map((p) => h('option', { value: p }))
    )
  );
});
// Appends to the CSS view it was started from, even if the user switched tabs meanwhile.
async function fetchBlocked(blocked, v) {
  const all = blocked.map((b) => b.source).filter((s) => /^https?:/.test(s));
  const urls = all.filter((s) => !blocksPrivate(s, DF.state.url));
  const perm = await ensureOrigins(urls);
  const out = all
    .filter((s) => !urls.includes(s))
    .map((s) => `/* ${s}: skipped, private or loopback address that the page is not itself on */`);
  for (const u of urls) {
    try {
      const { bytes } = await fetchBytes(u);
      out.push(`/* ${u} */\n` + new TextDecoder().decode(bytes));
    } catch (e) {
      out.push(
        `/* ${u}: ${e.message} (${perm.denied.length ? 'site permission was not granted' : 'fetch failed'}) */`
      );
    }
  }
  if (!v.isConnected)
    return toast('Fetched stylesheets are ready; reopen the CSS tab to see them.');
  v.append(
    section(
      'Fetched stylesheets (source text, not matched)',
      ...out.map((o) => codeBlock(o.slice(0, 20000)))
    )
  );
}

// Frameworks such as Tailwind set dozens of custom properties on every element (--tw-ring-color,
// --tw-shadow and so on). Past this many, a rule's custom properties fold away behind one line.
const MANY_CUSTOM = 6;

function ruleDeclarations(r, winners) {
  const line = (d) => {
    const win =
      winners[d.prop] && winners[d.prop].from === r.selector && winners[d.prop].value === d.value;
    const text = h(
      'span',
      {
        style: { textDecoration: win ? 'none' : 'line-through', opacity: win ? 1 : 0.55 },
        title: win ? 'wins the cascade' : 'overridden (or not winning)',
      },
      d.prop + ': ' + d.value + (d.important ? ' !important' : '') + ';'
    );
    if (d.prop.startsWith('--')) return h('div', { class: 'css-decl' }, text);
    return h('div', { class: 'css-decl' }, text, explainButton(d.prop));
  };
  const custom = r.declarations.filter((d) => d.prop.startsWith('--'));
  if (custom.length <= MANY_CUSTOM) return h('div', { class: 'mono' }, r.declarations.map(line));
  return h(
    'div',
    { class: 'mono' },
    r.declarations.filter((d) => !d.prop.startsWith('--')).map(line),
    h(
      'details',
      { class: 'css-custom' },
      h('summary', null, plural(custom.length, 'custom property', 'custom properties')),
      custom.map(line)
    )
  );
}

// "Explain this property": the answer card for why the selected element has its value, opened at the
// end of the rule's card. The same button closes it.
function explainButton(prop) {
  let open = null;
  const handle = DF.state.h;
  return h(
    'button',
    {
      class: 'css-explain',
      'aria-expanded': 'false',
      'aria-label': 'Explain ' + prop,
      on: {
        click: (e) => {
          const b = e.currentTarget;
          if (open) {
            open.remove();
            open = null;
            b.setAttribute('aria-expanded', 'false');
            return;
          }
          open = DFAICard.open({
            title: 'Explain ' + prop,
            task: () => DFAIEvidence.css(handle, prop),
            reveal: () => call('select', handle),
          });
          b.closest('.card').append(open);
          b.setAttribute('aria-expanded', 'true');
        },
      },
    },
    'Explain'
  );
}

// Variables this element's styles read through var() come first. The ones only declared on it
// (usually a framework's defaults, read by nothing here) are folded away.
function variablesSection(c) {
  const read = new Set();
  for (const d of [...c.rules.flatMap((r) => r.declarations), ...c.inline])
    for (const m of String(d.value).matchAll(/var\((--[\w-]+)/g)) read.add(m[1]);
  const rows = (names) => names.map((k) => [mono(k), mono(c.variables[k] || '(empty)')]);
  const names = Object.keys(c.variables);
  const used = names.filter((k) => read.has(k));
  const unused = names.filter((k) => !read.has(k));
  const parts = [];
  if (used.length) parts.push(table(['Variable', 'Resolved value'], rows(used)));
  else parts.push(h('div', { class: 'sev-info' }, 'None of these is read by the styles of this element.'));
  if (unused.length)
    parts.push(
      h(
        'details',
        { class: 'css-unused' },
        h('summary', null, 'Declared here but not read by this element (' + unused.length + ')'),
        table(['Variable', 'Value'], rows(unused))
      )
    );
  if (names.length > 12) {
    const filter = h('input', {
      type: 'search',
      placeholder: 'Filter variables',
      'aria-label': 'Filter variables',
      on: {
        input: (e) => {
          const q = e.target.value.trim().toLowerCase();
          for (const tr of box.querySelectorAll('tbody tr'))
            tr.hidden = !!q && !tr.cells[0].textContent.toLowerCase().includes(q);
          // A match among the folded rows opens the fold so it can be seen.
          const fold = box.querySelector('details.css-unused');
          if (fold && q) fold.open = [...fold.querySelectorAll('tbody tr')].some((tr) => !tr.hidden);
        },
      },
    });
    parts.unshift(filter);
  }
  const box = section('CSS variables (' + names.length + ')', ...parts);
  return box;
}
