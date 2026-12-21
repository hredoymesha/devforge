function issueTable(issues, onSel) {
  return issues.length
    ? table(
        ['Sev', 'Rule', 'Issue / fix', hiddenLabel('Actions')],
        issues.slice(0, 200).map((i) => [
          h('span', { class: 'sev-' + i.severity }, i.severity),
          i.rule,
          h(
            'div',
            null,
            i.message,
            i.fix ? h('div', { class: 'sev-info' }, 'Fix: ' + i.fix) : '',
            i.detail ? h('div', { class: 'mono sev-info' }, String(i.detail).slice(0, 160)) : '',
            i.snippet ? h('div', { class: 'mono sev-info' }, i.snippet) : ''
          ),
          h('div', { class: 'row aud-actions' }, i.h ? h('button', { on: { click: () => selectIssue(i) } }, 'Select') : '', explainIssue(i)),
        ]),
        { class: 'audit-issues' }
      )
    : h('div', { class: 'empty sev-info' }, 'No issues found by these checks.');
}
async function selectIssue(i) {
  try {
    const d = await call('select', i.h);
    DF.state.h = d.h;
    DF.state.info = d;
    await call('highlight', i.h);
  } catch (e) {
    toast(e.message);
  }
}
// The answer card for one issue, in a row of its own under it. Its facts carry DevForge's own fix:
// the audit's, and for low contrast a text colour that passes, computed by DFContrast.
function explainIssue(i) {
  return DFAICard.button(
    'Explain',
    {
      title: 'Explain and fix: ' + i.rule,
      task: async () => DFAIEvidence.a11y(i),
      reveal: i.h ? () => selectIssue(i) : null,
    },
    (card, b) => {
      const row = h('tr', { class: 'ai-row' }, h('td', { colspan: 4 }, card));
      b.closest('tr').after(row);
      return row;
    },
    { 'aria-label': 'Explain and fix: ' + i.message }
  );
}
// Style rules whose selector matches nothing on the page now. A guess, and the view says so.
function unusedCssView(r) {
  const readable = r.sheets.filter((x) => x.readable);
  const blocked = r.sheets.filter((x) => !x.readable);
  const sum = (k) => readable.reduce((n, x) => n + x[k], 0);
  const rules = sum('rules');
  const unused = sum('unused');
  const host = (() => {
    try {
      return new URL(DF.state.url).host;
    } catch (_) {
      return 'page';
    }
  })();
  const listText = () =>
    ['/* Style rules that matched nothing on ' + host + ' when DevForge checked. A guess: check before you delete. */']
      .concat(
        ...readable
          .filter((x) => x.list.length)
          .map((x) => ['', '/* ' + x.source.replace(/\*\//g, '* /') + ' */', ...x.list.map((l) => l.selector)])
      )
      .join('\n') + '\n';
  const pct = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '-');
  const nb = (t) => String(t).replace(/ /g, '\u00a0');
  // A stylesheet address can be very long; the table shows the site and path, the tooltip all of it.
  const short = (src) => {
    try {
      const u = new URL(src);
      return u.origin + u.pathname + (u.search ? '?…' : '');
    } catch (_) {
      return src;
    }
  };
  const srcEl = (src) => h('span', { class: 'mono', title: src }, short(src));
  return section(
    'Unused CSS (a guess): ' + plural(unused, 'rule') + ' of ' + rules + ' match nothing now',
    h(
      'div',
      { class: 'card sev-warn', id: 'aud-unused-note' },
      'This is a guess. It checks only what this page shows right now. A rule can be for another page, a menu that is closed, a message that has not appeared, or content that loads later. Check before you delete anything.'
    ),
    readable.length
      ? table(
          ['Stylesheet', 'Rules', 'Match nothing now', 'Size of those', 'For other screens or print', 'Could not test'],
          readable.map((x) => [srcEl(x.source), x.rules, nb(x.unused + ' (' + pct(x.unused, x.rules) + ')'), nb(fmtBytes(x.unusedBytes)), x.inactive, x.unknown])
        )
      : h('div', { class: 'sev-info' }, 'No stylesheet on this page could be read.'),
    blocked.length
      ? h(
          'div',
          { class: 'sev-info' },
          h('b', null, plural(blocked.length, 'stylesheet') + ' from another site could not be read, so ' + (blocked.length === 1 ? 'it is' : 'they are') + ' not counted: '),
          blocked.map((x) => h('div', null, srcEl(x.source)))
        )
      : '',
    readable
      .filter((x) => x.list.length)
      .map((x) =>
        h(
          'details',
          { class: 'aud-unused-sheet' },
          h('summary', { title: x.source }, short(x.source) + ' (' + plural(x.unused, 'rule') + (x.unused > x.list.length ? ', first ' + x.list.length + ' shown' : '') + ')'),
          table(['Selector', 'Size'], x.list.map((l) => [mono(l.selector), nb(fmtBytes(l.bytes))]))
        )
      ),
    r.stopped ? h('div', { class: 'sev-warn' }, 'Stopped after ' + plural(r.checked, 'rule') + ' to keep the page responsive. The numbers above cover those only.') : '',
    h('div', { class: 'sev-info' }, 'States such as :hover and :focus, and parts such as ::before, are left off a selector before it is tested. Styles inside shadow DOM are not checked, and a nested rule counts with the rule around it.'),
    unused
      ? h(
          'div',
          { class: 'row' },
          h('button', { id: 'aud-unused-dl', on: { click: () => saveGuarded('unused-css-' + host.replace(/[^\w.-]/g, '_') + '-' + stamp() + '.txt', listText(), 'text/plain') } }, 'Download the list')
        )
      : ''
  );
}

registerTab('audit', 'Audit', async (v) => {
  const out = h('div');
  const run = (label, fn) => async (ev) => {
    // Highlight the button whose results are on screen.
    for (const b of ev.currentTarget.parentElement.querySelectorAll('button')) b.classList.toggle('primary', b === ev.currentTarget);
    clear(out).append(loading(label));
    try {
      await fn(out);
    } catch (e) {
      clear(out).append(h('div', { class: 'card sev-error' }, e.message));
    }
  };
  v.append(
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        {
          class: 'primary',
          on: {
            click: run('Auditing accessibility', async (o) => {
              const scope = DF.state.h && $('#aud-scope').value === 'sel' ? DF.state.h : null;
              const r = await call('accessibilityAudit', scope);
              clear(o).append(
                section(
                  `Accessibility - ${r.summary.error} errors, ${r.summary.warn} warnings (${r.checked} elements)`,
                  issueTable(r.issues),
                  h('div', { class: 'sev-info' }, 'Limits: ' + r.limits.join(' '))
                )
              );
            }),
          },
        },
        'Accessibility'
      ),
      h(
        'select',
        { id: 'aud-scope', 'aria-label': 'Scope' },
        h('option', { value: 'page' }, 'whole page'),
        h('option', { value: 'sel' }, 'selected element')
      ),
      h(
        'button',
        {
          on: {
            click: run('Measuring performance', async (o) => {
              const p = await call('performanceAudit');
              clear(o).append(
                section(
                  'Performance',
                  kv({
                    'DOM nodes': p.domCount,
                    'max depth': p.maxDepth,
                    resources: p.resourceCount,
                    'first byte': p.timing ? p.timing.ttfb + ' ms' : '-',
                    'DOM ready': p.timing ? p.timing.domContentLoaded + ' ms' : '-',
                    'page loaded': p.timing ? p.timing.load + ' ms' : '-',
                    'page size': p.timing && p.timing.transferSize ? Math.round(p.timing.transferSize / 1024) + ' KB' : '-',
                    ...Object.fromEntries(Object.entries(p.paints).map(([k, ms]) => [k.replace(/-/g, ' '), ms + ' ms'])),
                    'long tasks': p.longTasks,
                  }),
                  h('h2', null, 'Optimization suggestions'),
                  p.tips.length
                    ? h(
                        'ul',
                        null,
                        p.tips.map((t) => h('li', null, t))
                      )
                    : h('div', { class: 'sev-info' }, 'Nothing flagged.'),
                  table(
                    ['Type', 'Count', 'Transfer KB'],
                    Object.entries(p.byType).map(([k, x]) => [
                      k,
                      x.count,
                      Math.round(x.transfer / 1024),
                    ])
                  ),
                  p.slow.length
                    ? h(
                        'div',
                        null,
                        h('b', null, 'Slow resources'),
                        table(
                          ['URL', 'ms'],
                          p.slow.map((s) => [mono(s.url), s.ms])
                        )
                      )
                    : '',
                  h(
                    'div',
                    { class: 'row' },
                    h(
                      'button',
                      {
                        on: {
                          click: async () => {
                            try {
                              await call('observeLongTasks');
                              toast('Watching for long tasks. Use the page, then run Performance again.');
                            } catch (e) {
                              toast(e.message);
                            }
                          },
                        },
                      },
                      'Start observing long tasks'
                    )
                  ),
                  h('div', { class: 'sev-info' }, p.note)
                )
              );
            }),
          },
        },
        'Performance'
      ),
      h(
        'button',
        {
          title: 'Open the Security tab: headers, cookies, exposed files, risky code and a full report.',
          on: { click: () => show('security') },
        },
        icon('security', 13),
        ' Security →'
      ),
      h(
        'button',
        {
          on: {
            click: run('Reading scripts', async (o) => {
              const s = await call('scriptsInfo');
              clear(o).append(
                section(
                  'JavaScript',
                  table(
                    ['#', 'Kind', 'Source / size', 'Minified?'],
                    s.scripts.map((x) => [
                      x.index,
                      x.kind + (x.module ? ' (module)' : ''),
                      mono(x.src || x.size + ' chars'),
                      x.minified && x.minified.provenance
                        ? [String(x.minified.value), ' ', tagEl(x.minified.provenance)]
                        : '',
                    ])
                  ),
                  kv({
                    'inline source': s.availability.inlineSource,
                    'external source': s.availability.externalSource,
                    'server-side': s.availability.serverSide,
                  }),
                  s.scripts
                    .filter((x) => x.preview)
                    .slice(0, 5)
                    .map((x) =>
                      h(
                        'details',
                        null,
                        h('summary', null, 'inline #' + x.index),
                        codeBlock(x.preview)
                      )
                    )
                )
              );
            }),
          },
        },
        'Scripts'
      ),
      h(
        'button',
        {
          on: {
            click: run('Checking responsiveness', async (o) => {
              const r = await call('responsiveReport');
              clear(o).append(
                section(
                  'Responsive (at current viewport)',
                  kv({
                    'viewport width': r.viewportWidth,
                    'scroll width': r.scrollWidth,
                    'horizontal overflow': r.horizontalOverflow,
                    'viewport meta': r.viewportMeta,
                    'breakpoints in readable CSS': r.breakpointsInCss.join(', ') || 'none',
                  }),
                  r.overflowing.length
                    ? table(
                        ['Element', 'Right edge', 'Width', hiddenLabel('Actions')],
                        r.overflowing.map((x) => [
                          mono(x.el),
                          x.right,
                          x.width,
                          h('button', { on: { click: () => call('highlight', x.h) } }, 'Show'),
                        ])
                      )
                    : '',
                  h('div', { class: 'sev-info' }, r.note),
                  h(
                    'div',
                    { class: 'row' },
                    [375, 768, 1024, 1440].map((w) =>
                      h(
                        'button',
                        {
                          on: {
                            click: async () => {
                              const t = await activeTab();
                              const win = await chrome.windows.get(t.windowId);
                              await chrome.windows.update(t.windowId, {
                                state: 'normal',
                                width: w + (win.width - (await exec(() => innerWidth))),
                              });
                              toast('Window resized for ' + w + 'px viewport; run again.');
                            },
                          },
                        },
                        w + 'px'
                      )
                    )
                  )
                )
              );
            }),
          },
        },
        'Responsive'
      ),
      h(
        'button',
        {
          id: 'aud-unused-css',
          on: {
            click: run('Checking which style rules match the page', async (o) => {
              clear(o).append(unusedCssView(await call('cssUsage')));
            }),
          },
        },
        'Unused CSS'
      )
    ),
    h(
      'div',
      { class: 'sev-info' },
      'All checks run locally on demand. Nothing runs in the background.'
    ),
    out
  );
});
