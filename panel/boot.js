// Startup: tab bar (with overflow menu), theme, command palette, shortcuts and tab/page events.
const THEMES = ['system', 'dark', 'light'];
const systemDark = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const t = DF.state.settings.theme;
  const effective = t === 'system' ? (systemDark.matches ? 'dark' : 'light') : t;
  document.documentElement.dataset.theme = effective;
  document.documentElement.dataset.density = DF.state.settings.density === 'compact' ? 'compact' : 'comfortable';
  const b = $('#btn-theme');
  b.textContent = t === 'system' ? '◐' : t === 'dark' ? '☾' : '☀';
  b.title = 'Theme: ' + t + ' (click to change)';
}
function setTheme(t) {
  DF.state.settings.theme = THEMES.includes(t) ? t : 'system';
  applyTheme();
  saveSettings();
}
function setDensity(d) {
  DF.state.settings.density = d === 'compact' ? 'compact' : 'comfortable';
  applyTheme();
  saveSettings();
}
systemDark.addEventListener('change', applyTheme);
$('#version').textContent = 'v' + versionLabel();

const ORDER = [
  'home',
  'guide',
  'inspect',
  'css',
  'network',
  'perf',
  'mutations',
  'storage',
  'tokens',
  'sources',
  'export',
  'site',
  'recreate',
  'audit',
  'security',
  'owner',
  'data',
  'ai',
  'proto',
  'build',
  'compare',
  'play',
  'auto',
  'work',
  'settings',
];
DF.tabs.sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id));

/* ---------- tab bar ---------- */
const tabsEl = $('#tabs'),
  moreBtn = $('#tabs-more'),
  moreMenu = $('#tabs-menu');
DF.tabs.forEach((t) =>
  tabsEl.append(
    h(
      'button',
      {
        role: 'tab',
        id: 'tab-' + t.id,
        'data-id': t.id,
        'aria-selected': 'false',
        'aria-controls': 'view',
        // The label span is hidden on narrow panels, so the name has to be on the button itself.
        'aria-label': t.label,
        title: t.label,
        tabindex: -1,
        on: { click: () => show(t.id) },
      },
      icon(t.id, 15), // icon names match tab ids; an unknown id falls back to a generic icon
      h('span', { class: 'tab-label' }, t.label)
    )
  )
);
/*
 * Below COMPACT_BELOW px only the selected tab shows its name; the others are icons. Widths are
 * measured twice while every tab is visible (icon + name, and icon only) because which of the two
 * a tab needs depends on whether it is the selected one.
 */
const COMPACT_BELOW = 640;
let tabWidths = null; // { full: Map, icon: Map }
let compactTabs = false;
let hiddenTabs = []; // ids of the panels currently moved into the overflow menu
function measureTabs() {
  const buttons = [...tabsEl.children];
  buttons.forEach((b) => (b.hidden = false));
  const take = () => new Map(buttons.map((b) => [b, b.offsetWidth]));
  tabsEl.dataset.measure = 'full';
  const full = take();
  tabsEl.dataset.measure = 'icon';
  const icons = take();
  delete tabsEl.dataset.measure;
  if (![...full.values()].some(Boolean)) return null; // panel not laid out yet
  return { full, icon: icons };
}
function layoutTabs() {
  const buttons = [...tabsEl.children];
  const barWidth = tabsEl.parentElement.clientWidth;
  if (!barWidth) return;
  // Until the first panel is shown no tab is selected, and in compact mode the CSS would then hide
  // every name and make the bar shorter. That would resize the bar from inside its own resize
  // observer, which Chrome reports as a ResizeObserver loop. The first show() lays the bar out.
  if (!DF.state.tab) return;
  const wantCompact = barWidth < COMPACT_BELOW;
  if (wantCompact !== compactTabs) {
    compactTabs = wantCompact;
    tabsEl.classList.toggle('compact', compactTabs);
  }
  if (!tabWidths) {
    tabWidths = measureTabs();
    if (!tabWidths) return;
  }
  const active = buttons.find((b) => b.dataset.id === DF.state.tab) || buttons[0];
  const width = (b) => (compactTabs && b !== active ? tabWidths.icon.get(b) : tabWidths.full.get(b));
  const avail = barWidth - 36; // room for the overflow button
  const total = buttons.reduce((sum, b) => sum + width(b), 0);
  const overflow = [];
  if (total > avail + 36) {
    let used = width(active);
    let full = false;
    for (const b of buttons) {
      if (b === active) continue;
      if (!full && used + width(b) <= avail) used += width(b);
      else {
        full = true;
        overflow.push(b);
      }
    }
  }
  buttons.forEach((b) => (b.hidden = overflow.includes(b)));
  const ids = overflow.map((b) => b.dataset.id);
  // The menu is built from this list when it opens; a layout change under an open menu closes it.
  if (!moreMenu.hidden && ids.join() !== hiddenTabs.join()) closeMenu();
  hiddenTabs = ids;
  moreBtn.hidden = !ids.length;
  $('#tabs-more-count').textContent = ids.length > 99 ? '99+' : String(ids.length);
  const name = ids.length + ' hidden panel' + (ids.length === 1 ? '' : 's');
  moreBtn.setAttribute('aria-label', name);
  moreBtn.title = name;
}

/* ---------- overflow menu ---------- */
// Hidden panels are listed by area, like DevTools groups its tools. Panels not listed here
// (Settings, or any panel added later) go in an untitled group at the end.
const TAB_GROUPS = [
  ['Start', ['home', 'guide']],
  ['Inspect & style', ['inspect', 'css', 'tokens', 'sources']],
  ['Network', ['network']],
  ['Performance', ['perf', 'mutations', 'audit']],
  ['Security', ['security', 'owner']],
  ['Application', ['storage', 'data']],
  ['Build & ship', ['build', 'compare', 'export', 'site', 'recreate', 'play', 'auto', 'ai', 'work']],
];
const menuItems = () => [...moreMenu.querySelectorAll('[role="menuitem"]')];
function renderMenu() {
  const grouped = new Set(TAB_GROUPS.flatMap(([, ids]) => ids));
  const groups = [
    ...TAB_GROUPS.map(([title, ids]) => [title, hiddenTabs.filter((id) => ids.includes(id))]),
    ['', hiddenTabs.filter((id) => !grouped.has(id))],
  ].filter(([, ids]) => ids.length);
  clear(moreMenu).append(
    ...groups.map(([title, ids], gi) => {
      const headId = 'tabs-menu-g' + gi;
      return h(
        'div',
        {
          role: 'group',
          class: 'menu-group',
          'aria-labelledby': title ? headId : null,
          'aria-label': title ? null : 'Other',
        },
        title ? h('div', { class: 'menu-head', id: headId, role: 'presentation' }, title) : null,
        ...ids.map((id) => {
          const t = DF.tabs.find((x) => x.id === id);
          const sc = DF.state.settings.shortcuts['open-' + id] || '';
          return h(
            'button',
            {
              role: 'menuitem',
              tabindex: -1,
              'data-id': id,
              'data-label': t.label,
              // ARIA spells the modifier "Control"; a combo containing a space cannot be expressed.
              'aria-keyshortcuts': sc && !/\s/.test(sc) ? sc.replace(/^Ctrl\b/, 'Control') : null,
              on: {
                click: () => {
                  closeMenu();
                  show(id);
                  // show() swaps the chosen panel into the bar; move focus to its tab.
                  const tab = $('#tab-' + id);
                  (tab && !tab.hidden ? tab : moreBtn).focus();
                },
              },
            },
            h('span', { class: 'menu-label' }, icon(id, 14), ' ', h('span', null, t.label)),
            sc ? h('kbd', null, sc) : null
          );
        })
      );
    })
  );
}
function openMenu(focus = 'first') {
  renderMenu();
  moreMenu.hidden = false;
  moreBtn.setAttribute('aria-expanded', 'true');
  const items = menuItems();
  const target = focus === 'last' ? items[items.length - 1] : items[0];
  if (target) target.focus();
}
function closeMenu(returnFocus = false) {
  if (moreMenu.hidden) return;
  moreMenu.hidden = true;
  moreBtn.setAttribute('aria-expanded', 'false');
  if (returnFocus) moreBtn.focus();
}
moreBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (moreMenu.hidden) openMenu();
  else closeMenu(true);
});
moreBtn.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  openMenu(e.key === 'ArrowUp' ? 'last' : 'first');
});
moreMenu.addEventListener('keydown', (e) => {
  const items = menuItems();
  if (!items.length) return;
  const i = items.indexOf(document.activeElement);
  let next;
  if (e.key === 'ArrowDown') next = items[(i + 1) % items.length];
  else if (e.key === 'ArrowUp') next = items[(i - 1 + items.length) % items.length];
  else if (e.key === 'Home') next = items[0];
  else if (e.key === 'End') next = items[items.length - 1];
  else if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation(); // keep the in-panel shortcut handler from seeing it
    return closeMenu(true);
  } else if (e.key === 'Tab') return closeMenu(); // let focus move on naturally
  else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    // Type-ahead: jump to the next panel whose name starts with the typed character.
    const k = e.key.toLowerCase();
    const order = [...items.slice(i + 1), ...items.slice(0, i + 1)];
    next = order.find((b) => b.dataset.label.toLowerCase().startsWith(k)) || null;
    if (!next) return;
  } else return;
  e.preventDefault();
  e.stopPropagation();
  next.focus();
});
document.addEventListener('click', (e) => {
  if (!moreMenu.hidden && !moreMenu.contains(e.target)) closeMenu();
});
new ResizeObserver(() => layoutTabs()).observe(tabsEl.parentElement);
// show() changes the active tab, which may have to be swapped into the visible part of the bar.
const baseShow = show;
// eslint-disable-next-line no-global-assign -- wraps the tab switcher to add behaviour
show = function (id) {
  baseShow(id);
  layoutTabs();
};
tabsEl.addEventListener('keydown', (e) => {
  const bs = [...tabsEl.children].filter((b) => !b.hidden);
  const i = bs.findIndex((b) => b.getAttribute('aria-selected') === 'true');
  let n = null;
  if (e.key === 'ArrowRight') n = bs[(i + 1) % bs.length];
  else if (e.key === 'ArrowLeft') n = bs[(i - 1 + bs.length) % bs.length];
  else if (e.key === 'Home') n = bs[0];
  else if (e.key === 'End') n = bs[bs.length - 1];
  if (!n) return;
  e.preventDefault();
  n.click();
  const again = [...tabsEl.children].find((b) => b.dataset.id === n.dataset.id);
  if (again && !again.hidden) again.focus();
});

/* ---------- commands ---------- */
const pickNow = async () => {
  show('inspect');
  await startPick();
};
// Context-menu entry: select the right-clicked element if the agent saw it, else start picking.
async function inspectContextTarget() {
  const d = await call('takeContextTarget');
  if (!d) {
    await pickNow();
    status('Click the element you want to inspect. Esc cancels.', 'mode');
    return;
  }
  DF.state.h = d.h;
  DF.state.info = d;
  show('inspect');
  status('Selected ' + d.selectors[0].selector, 'ok');
}
// The Guide card text lets "Open CSS" be found by what the tab does, such as "styles".
DF.tabs.forEach((t) => {
  const card = DFGuide.CARDS.find((c) => c.id === t.id);
  registerCommand('open-' + t.id, 'Open ' + t.label, () => show(t.id), '', card ? card.does : '');
});
registerCommand('pick', 'Inspect element (pick on page)', pickNow, 'Ctrl+Shift+U');
readPickKey();
registerCommand('export-component', 'Export component', () => show('export'));
registerCommand('recreate', 'Recreate component', () => show('recreate'));
registerCommand('open-code', 'Open code (Playground)', () => show('play'));
registerCommand('capture-network', 'Start network capture', async () => {
  show('network');
  await startCapture();
  toast('Network capture on');
});
registerCommand('profile-frames', 'Profile frame rate (5 s)', () => {
  DF.state.perfAutoProfile = true;
  show('perf');
});
registerCommand('track-mutations', 'Track DOM mutations', () => {
  DF.state.mutAutoStart = true;
  show('mutations');
});
registerCommand('xray', 'Toggle layout X-ray', async () => {
  const on = !DF.state.xray;
  const r = await call('xray', on);
  DF.state.xray = r.on;
  toast(r.on ? 'Layout X-ray on' : 'Layout X-ray off');
});
registerCommand('create-ai', 'Create AI task', () => show('ai'));
registerCommand('run-workflow', 'Run workflow', () => show('auto'));
registerCommand('screenshot', 'Take screenshot (visible area)', async () => {
  show('export');
  await sleep(50);
  await shot('visible');
});
registerCommand('search', 'Search workspace', () => show('work'));
registerCommand('theme', 'Cycle theme (system / dark / light)', () =>
  setTheme(THEMES[(THEMES.indexOf(DF.state.settings.theme) + 1) % THEMES.length])
);
registerCommand('undo', 'Undo last page change', async () => {
  await call('undo');
  toast('Undone');
});
registerCommand('redo', 'Redo page change', async () => {
  await call('redo');
  toast('Redone');
});
registerCommand('reset', 'Reset all page changes', async () => {
  await call('resetAll');
  toast('All page changes reverted');
});
registerCommand('about', 'About DevForge', () => {
  show('settings');
  const about = $('#about');
  if (about) {
    about.scrollIntoView({ block: 'start' });
    about.querySelector('h2').focus();
  }
});
registerCommand('report', 'Export developer report', async () => {
  download(
    'devforge-report-' + stamp() + '.md',
    await busy('Running audits', developerReport),
    'text/markdown'
  );
});

/* ---------- palette ---------- */
const pal = $('#palette'),
  palIn = $('#pal-input'),
  palList = $('#pal-list');
let palSel = 0,
  palItems = [],
  palReturn = null;
// Parts of the tabs the palette can jump to: the headings in lib/topics.js and the Guide's common problems.
function palPlaces() {
  const label = (id) => (DF.tabs.find((t) => t.id === id) || {}).label;
  return DFTopics.PLACES.concat(DFGuide.PROBLEMS.map((p) => ({ tab: 'guide', title: p.q, words: 'problem help' })))
    .filter((p) => label(p.tab))
    .map((p) => ({ place: p, title: label(p.tab) + ' › ' + p.title, words: p.words }));
}
const PAL_MAX_PLACES = 12;
function renderPal() {
  const q = palIn.value.trim();
  if (!q) palItems = DF.commands;
  else {
    const commands = DF.commands.map((c) => ({ command: c, title: c.title, words: c.keywords }));
    let places = 0;
    palItems = DFTopics.search(q, commands.concat(palPlaces()))
      .filter((r) => r.command || ++places <= PAL_MAX_PLACES)
      .map((r) => r.command || r);
  }
  palSel = Math.min(palSel, Math.max(0, palItems.length - 1));
  clear(palList).append(
    ...palItems.map((c, i) =>
      h(
        'li',
        {
          id: 'pal-' + i,
          class: (i === palSel ? 'on' : '') + (c.place ? ' place' : ''),
          role: 'option',
          'aria-selected': String(i === palSel),
          on: { click: () => runPal(c) },
        },
        h('span', null, c.title),
        h('kbd', null, c.place ? 'go to' : DF.state.settings.shortcuts[c.id] || c.hint || '')
      )
    ),
    palItems.length ? '' : h('li', { class: 'none' }, 'Nothing matches')
  );
  palIn.setAttribute('aria-activedescendant', palItems.length ? 'pal-' + palSel : '');
  const on = palList.querySelector('li.on');
  if (on) on.scrollIntoView({ block: 'nearest' });
}
// Opens the tab and waits for its heading, since tabs draw after reading storage or the page. A heading
// inside closed <details> is opened, scrolled to the top, focused and briefly outlined.
async function goToPlace(p) {
  show(p.tab);
  for (let i = 0; i < 50 && DF.state.tab === p.tab; i++) {
    // A heading in a hidden box (such as the request limits at the passive scan level) does not count.
    const el = [...document.querySelectorAll('#view h2, #view h3, #view summary, #view legend')].find(
      (e) => !e.closest('[hidden]') && DFTopics.matches(p, e.textContent)
    );
    if (el) {
      for (let d = el.closest('details'); d; d = d.parentElement && d.parentElement.closest('details')) d.open = true;
      if (el.tagName !== 'SUMMARY' && !el.hasAttribute('tabindex')) el.tabIndex = -1;
      el.scrollIntoView({ block: 'start' });
      el.focus({ preventScroll: true });
      el.classList.add('pal-found');
      setTimeout(() => el.classList.remove('pal-found'), 2000);
      return;
    }
    await sleep(100);
  }
  if (DF.state.tab === p.tab)
    status('"' + p.title + '" is not shown in ' + (DF.tabs.find((t) => t.id === p.tab) || {}).label + ' on this page.', 'note');
}
function openPal() {
  palReturn = document.activeElement;
  pal.hidden = false;
  palIn.value = '';
  palSel = 0;
  renderPal();
  palIn.focus();
}
function closePal() {
  pal.hidden = true;
  if (palReturn && palReturn.focus) palReturn.focus();
}
function runPal(c) {
  closePal();
  if (c.place) guard(() => goToPlace(c.place))();
  else guard(c.run)();
}
palIn.addEventListener('input', () => {
  palSel = 0;
  renderPal();
});
palIn.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') {
    palSel = Math.min(palItems.length - 1, palSel + 1);
    renderPal();
    e.preventDefault();
  } else if (e.key === 'ArrowUp') {
    palSel = Math.max(0, palSel - 1);
    renderPal();
    e.preventDefault();
  } else if (e.key === 'Enter' && palItems[palSel]) {
    // Without this the same key press would also reach the heading the palette focuses, and toggle a
    // Guide answer closed again.
    e.preventDefault();
    runPal(palItems[palSel]);
  }
  else if (e.key === 'Escape') {
    e.preventDefault();
    closePal();
  } else if (e.key === 'Tab') e.preventDefault(); // keep focus inside the dialog
});
pal.addEventListener('click', (e) => {
  if (e.target === pal) closePal();
});
$('#btn-palette').addEventListener('click', openPal);
// The palette opens with Ctrl+K, or Cmd+K on a Mac; the button shows the key the user would press.
if (/mac/i.test((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform)) {
  const b = $('#btn-palette');
  b.textContent = '⌘K';
  b.title = 'Command palette (⌘K)';
  b.setAttribute('aria-label', '⌘K Command palette');
  b.setAttribute('aria-keyshortcuts', 'Meta+K');
}
$('#btn-pick').addEventListener('click', guard(pickNow));
$('#btn-theme').addEventListener('click', () =>
  setTheme(THEMES[(THEMES.indexOf(DF.state.settings.theme) + 1) % THEMES.length])
);
$('#status-close').addEventListener('click', () => status(''));

/* ---------- global in-panel shortcuts ---------- */
const comboOf = (e) =>
  [
    e.ctrlKey || e.metaKey ? 'Ctrl' : '',
    e.altKey ? 'Alt' : '',
    e.shiftKey ? 'Shift' : '',
    e.key.length === 1 ? e.key.toUpperCase() : e.key,
  ]
    .filter(Boolean)
    .join('+');
document.addEventListener('keydown', (e) => {
  // The palette and menus use Esc first.
  if (e.key === 'Escape' && pageMode && !e.defaultPrevented) {
    e.preventDefault();
    return guard(endPageMode)();
  }
  if (e.target.matches && e.target.matches('input[readonly]')) return;
  const combo = comboOf(e);
  if (combo === 'Ctrl+K') {
    e.preventDefault();
    return pal.hidden ? openPal() : closePal();
  }
  // Single keys must not fire while the user is typing.
  if (!/^(Ctrl|Alt)\+/.test(combo) && e.target.closest && e.target.closest('input,textarea,select'))
    return;
  for (const c of DF.commands) {
    const sc = DF.state.settings.shortcuts[c.id];
    if (sc && sc === combo) {
      e.preventDefault();
      return runPal(c);
    }
  }
});

/* ---------- messages from the page agent / background ---------- */
async function runCommand(command, windowId) {
  // A shortcut or menu click in another window is for the panel there; its waiting copy stays for it.
  const own = await ownWindow();
  if (windowId != null && own != null && windowId !== own) return;
  chrome.storage.session.remove('pendingCommand').catch(() => {});
  if (command === 'pick') guard(pickNow)();
  else if (command === 'inspect-context') guard(inspectContextTarget)();
}
chrome.runtime.onMessage.addListener((raw, sender) => {
  // Anything that is not exactly one of the expected shapes from the expected sender is dropped.
  const m = DFSafe.checkPanelMessage(raw, sender, chrome.runtime.id, DF.state.tabId);
  if (!m) return;
  // Pick or placing ended on the page itself.
  if (m.type === 'df:selected' || m.type === 'df:pick-cancelled' || (m.type === 'df:builder' && ['inserted', 'cancelled', 'failed'].includes(m.event))) pageMode = null;
  if (m.type === 'df:selected') {
    call('select', m.handle)
      .then((d) => {
        DF.state.h = d.h;
        DF.state.info = d;
        status('Selected ' + d.selectors[0].selector, 'ok');
        show('inspect');
      })
      .catch((e) => status(e.message, 'err'));
  } else if (m.type === 'df:pick-cancelled') pickCancelled();
  else if (m.type === 'df:command') runCommand(m.command, m.windowId);
  else if (m.type === 'df:builder') builderMessage(m);
});

/* ---------- tab/page changes invalidate selection ---------- */
function resetSelection(why) {
  pageMode = null;
  DF.state.h = null;
  DF.state.info = null;
  DF.state.xray = false;
  // The AI tab's card was about the page left behind; it goes now, also while it is on screen.
  if (DF.state.aiAsk.card) DF.state.aiAsk.card.remove();
  DF.state.aiAsk.spec = DF.state.aiAsk.card = null;
  treeSel = null;
  if ($('#status').classList.contains('mode')) status('');
  if (why) status(why, 'note');
}
async function restoreSelection(quiet) {
  // Only asks an agent that is already running; never injects into tabs we haven't used.
  try {
    const hnd = await exec(() =>
      window.__DF && window.__DF.selectedHandle ? window.__DF.selectedHandle() : null
    );
    if (hnd) {
      const d = await call('select', hnd);
      DF.state.h = d.h;
      DF.state.info = d;
      if (!quiet) status('Selected ' + d.selectors[0].selector, 'ok');
    }
  } catch (_) {
    /* restricted page or no access: nothing to restore */
  }
}
// Pick or placing can still be on in a page that comes back to the front, so its prompt and Esc in the panel
// come back too.
async function resumePageMode() {
  const on = await exec(() => {
    const df = window.__DF;
    if (!df || !df.kit) return null;
    return df.kit.state.picking ? 'pick' : df.builderState && df.builderState().placing ? 'place' : null;
  });
  if (!on) return;
  pageMode = on;
  if (on === 'pick') status(PICK_PROMPT, 'mode');
  else status(PLACE_PROMPT, 'note mode');
}
const SELECTION_TABS = ['inspect', 'css', 'export', 'recreate'];
chrome.tabs.onActivated.addListener(async ({ windowId }) => {
  // A tab chosen in another window is that window's business; this panel stays on its own tab.
  const own = await ownWindow();
  if (own != null && windowId !== own) return;
  resetSelection();
  // A load still unsettled on the tab behind can no longer be asked about; take it as a new page.
  for (const [id, p] of navPending) {
    pageLost(id);
    if (p.kind !== 'unknown') continue;
    docOrigin.delete(id);
    DFAICard.dropTab(id);
  }
  navPending.clear();
  hashStep = false;
  // The line was about the tab left behind; other messages (an export still running) stay.
  const line = $('#status-text').textContent;
  if (/^Selected /.test(line) || line === NAVIGATED) status('');
  try {
    await activeTab();
    pageTurned();
    await restoreSelection();
    await resumePageMode();
  } catch (_) {
    /* no stored selection to restore */
  }
  if (SELECTION_TABS.includes(DF.state.tab) || DF.tabs.find((t) => t.id === DF.state.tab).perTab)
    show(DF.state.tab);
});
const NAVIGATED = 'Page navigated: selection cleared. Live edits and capture were reset by the reload.';
// The old page is gone. True if it held something the user would miss.
function pageLost(id) {
  const held = pageHeld.delete(id);
  return pageLogs.delete(id) || held;
}
function pageChanged(id, quiet) {
  agentReady.delete(id);
  DFAICard.dropTab(id);
  if (DF.state.h || pageMode) pageHeld.add(id);
  resetSelection(!quiet && pageLost(id) ? NAVIGATED : '');
}
// When a load that may have brought a new document completes, the page is asked: the same time origin
// means the same document. Returns false when nothing on the page changed.
async function settleNav(id, { kind: was, mark, at }, before) {
  let now = null;
  try {
    if (DF.state.tabId === id) now = await exec(() => performance.timeOrigin);
  } catch (_) {
    /* restricted page or no access: take it as a new page */
  }
  // Compared with the origin noted before the load ended: a call into the new page made meanwhile must
  // not make it look like the old one.
  const same = now !== null && now === before;
  // A tab that has said something since the load began (Builder: "the page went to another address")
  // keeps its message, also when it comes while the selection is being restored.
  const quiet = () => statusCount !== mark;
  if (!same) {
    endCalls(id, at);
    if (now === null) docOrigin.delete(id);
    else docOrigin.set(id, now);
    if (was === 'unknown') pageChanged(id);
    else if (pageLost(id) && !quiet()) status(NAVIGATED, 'note');
    return true;
  }
  if (was === 'unknown') return false;
  // pushState in a single-page app: the answers were about the old view, but the element may still be there.
  await restoreSelection(true);
  if (pageHeld.has(id) && !quiet()) status('The page changed its address without loading again; the selection was kept if the element is still there.', 'note');
  return true;
}
let hashStep = false;
chrome.tabs.onUpdated.addListener(async (id, ch) => {
  if (id !== DF.state.tabId) return;
  const nav = DFTabNav.kind(DF.state.url, ch);
  if (ch.url) DF.state.url = ch.url;
  if (nav !== 'none') hashStep = nav === 'hash';
  // An in-page #link keeps the document, so the selection, live edits and answers all stay.
  // A pushState already seen in this load has cleared the selection, so it must be restored at the end.
  if (nav === 'unknown' && docOrigin.has(id)) navPending.set(id, navPending.get(id) || { kind: nav, mark: statusCount, at: performance.now() });
  else if (nav === 'unknown' || nav === 'page') {
    const ask = docOrigin.has(id);
    pageChanged(id, ask);
    if (ask) navPending.set(id, { kind: 'page', mark: statusCount, at: performance.now() });
    if (nav === 'page') pageTurned();
  }
  if (ch.title) $('#target').textContent = ch.title.slice(0, 80);
  if (ch.status !== 'complete') return;
  const was = navPending.get(id);
  const before = docOrigin.get(id);
  navPending.delete(id);
  const changed = was ? await settleNav(id, was, before) : !hashStep;
  if (!changed) return;
  if (DF.state.tab === 'inspect') show('inspect');
  pageTurned();
});

(async () => {
  try {
    const r = await chrome.storage.local.get('settings');
    // Checked and migrated before anything reads it (lib/stored.js). A bad value falls back to its default.
    const s = DFStored.settings(r.settings, DF.state.settings);
    Object.assign(DF.state.settings, s.value);
    noteIgnored(s.ignored);
    // Save the new version number, but never over data that was ignored or written by a newer DevForge.
    if (s.migrated && !s.ignored.length) saveSettings();
  } catch (_) {
    /* saved settings are unavailable; defaults apply */
  }
  try {
    // Kept in memory by the browser only (chrome.storage.session): it is not written to disk.
    DF.state.siteLog = DFStored.siteLog((await chrome.storage.session.get('siteLog')).siteLog);
  } catch (_) {
    /* the list is optional; an empty list is shown */
  }
  applyTheme();
  DFStore.setIssueHandler(noteIgnored);
  await DFKeep.initSalt().catch(() => {});
  // A shortcut or context-menu click may have opened the panel just now. Its command is read before
  // the clean-up below, which empties session storage, and only if it is fresh.
  const parked = await chrome.storage.session.get('pendingCommand').then(
    ({ pendingCommand: p }) => (p && Date.now() - p.at < 10000 ? p : null),
    () => null
  );
  DFKeep.autoRun(DF.state.settings).catch(() => {});
  try {
    await activeTab();
  } catch (e) {
    status(e.message, 'err');
  }
  const last = DF.state.settings.lastTab;
  const start = DF.state.settings.startTab === 'last' && DF.tabs.some((t) => t.id === last) ? last : 'home';
  // Start-up waits on storage and the page; a tab picked in the meantime (a click, a shortcut) wins.
  if (!DF.state.tab) show(start);
  if (parked) await runCommand(parked.command, parked.windowId);
})();
