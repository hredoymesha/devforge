// Panel core: DOM helpers (page data is only ever set as text), page RPC, shared state, file helpers.
const DF = {
  tabs: [],
  commands: [],
  state: {
    tabId: null,
    url: '',
    h: null,
    info: null,
    project: null,
    // Notes about saved data that was not valid and was ignored (lib/stored.js). Shown in Settings.
    stored: { ignored: [] },
    // Sites DevForge worked on, most recent first (lib/siteaccess.js). Only web origins.
    siteLog: [],
    lastSite: null,
    // Kept while the panel is open, so switching tabs does not lose them. The answer card goes when
    // the page navigates (resetSelection); typed text stays.
    inspSearch: { q: '', mode: 'text' },
    aiAsk: { q: '', spec: null, card: null, busy: false },
    settings: {
      theme: 'system',
      density: 'comfortable', // 'comfortable' | 'compact'
      shortcuts: {},
      lastTab: 'home',
      startTab: 'home', // 'home' | 'last': which tab the panel opens on
      seenWelcome: false,
      followRedirects: false,
      // Site access: on by default. When switched off, DevForge only works on origins in
      // siteAllowlist, whatever the browser itself would allow.
      allowAllSites: true,
      siteAllowlist: [],
      // Scan history and housekeeping
      autoSaveScans: true,
      scanRetention: 20,
      perfHistoryLimit: 30,
      tempCleanup: 'close', // 'off' | 'close' | 'daily'
      // Network capture size (read by the page capture script when it starts)
      captureBodyKB: 200,
      captureTotalMB: 16,
      captureEntries: 1000,
      // Settings → AI (lib/stored.js has the allowed values)
      aiEngine: 'auto', // 'auto' | 'chrome' | 'engine' | 'off'
      aiStrictness: 'balanced', // 'balanced' | 'strict' | 'developer'
      aiLevel: 'beginner', // 'beginner' | 'expert'
      aiDownloads: true, // offer model downloads; never on a Save-Data connection
    },
  },
  views: {},
};

// Files that make up the page agent. Injected together, in this order, the first time a tab is used.
const AGENT_FILES = [
  'agent.js',
  'agent/mutations.js',
  'agent/vitals.js',
  'agent/tokens.js',
  'lib/storageview.js',
  'agent/storage.js',
  'lib/latefetch.js',
  'agent/late.js',
  'agent/security.js',
  'agent/prototype.js',
  'lib/buildtree.js',
  'agent/builder.js',
  'agent/cssuse.js',
  'agent/pagesnap.js',
];
// Bump whenever the agent API changes so pages holding an older copy get a fresh one.
const AGENT_VERSION = 48;

// Records what lib/stored.js left out of the saved data and tells the user once per new note.
function noteIgnored(list) {
  let added = 0;
  for (const text of list || []) {
    if (!DF.state.stored.ignored.includes(text)) {
      DF.state.stored.ignored.push(text);
      added++;
    }
  }
  if (added) toast('Some saved data was not valid and was ignored. Details: Settings, Stored data.', 6000);
}

/* Errors from UI handlers end up here instead of as unhandled rejections in the console. */
function showError(err) {
  const msg = (err && err.message) || String(err);
  status(msg, 'err');
  toast(msg, 4000);
}
// Wraps a handler so both sync throws and rejected promises are reported to the user.
function guard(fn) {
  return function guarded(ev) {
    try {
      const r = fn.call(this, ev);
      if (r && typeof r.then === 'function') r.catch(showError);
      return r;
    } catch (err) {
      showError(err);
    }
  };
}

// safe DOM builder: text is always textContent
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs)
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'on')
        for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, guard(fn));
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else if (k === 'disabled') el.disabled = !!v;
      else if (k === 'hidden') el.hidden = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k.nodeType ? k : document.createTextNode(String(k)));
  }
  return el;
}
const $ = (s, r = document) => r.querySelector(s);
const clear = (el) => {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
};
const tagEl = (p) => h('span', { class: 'tag ' + (p || '') }, p || '');
const mono = (t) => h('code', null, t);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const fmtBytes = (n) => {
  if (n == null || isNaN(n)) return '–';
  if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(n >= 10240 ? 0 : 1) + ' KB';
  return n + ' B';
};
const fmtMs = (n) =>
  n == null || isNaN(n) ? '–' : n >= 1000 ? (n / 1000).toFixed(2) + ' s' : Math.round(n) + ' ms';
function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

let toastT;
function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastT);
  toastT = setTimeout(() => t.classList.remove('show'), ms);
}
// kind: 'ok', 'err', 'note' (goes with the DevForge tab it was shown on) or 'mode' (about Pick or a Builder
// mode on this page, so it goes with the page). 'note mode' is both.
let statusCount = 0; // how many messages the line has shown, so a late one can tell if it would cover another
function status(msg, kind) {
  statusCount++;
  const s = $('#status');
  $('#status-text').textContent = msg || '';
  s.className = kind || '';
  s.hidden = !msg;
}
const busy = async (label, fn) => {
  status(label + '…');
  try {
    const r = await fn((m) => status(label + ': ' + m));
    status('');
    return r;
  } catch (e) {
    status(e.message || String(e), 'err');
    throw e;
  }
};

// The version people see: version_name when the manifest has one, else the version.
function versionLabel() {
  const m = chrome.runtime.getManifest();
  return m.version_name || m.version;
}

// The side panel belongs to one window and works on the tab in front there, also while another
// window was used last. If Chrome cannot say which window it is, the window used last.
let panelWindow;
async function ownWindow() {
  if (panelWindow === undefined) panelWindow = await chrome.windows.getCurrent().then((w) => w.id, () => null);
  return panelWindow;
}
async function frontTab() {
  const win = await ownWindow();
  const [t] = await chrome.tabs.query(win == null ? { active: true, lastFocusedWindow: true } : { active: true, windowId: win });
  return t || null;
}
// page RPC. All calls run in the extension's isolated world in the active tab.
async function activeTab() {
  const t = await frontTab();
  if (!t) throw new Error('No active tab.');
  noteSite(t.url);
  if (DF.state.tabId !== t.id) agentReady.delete(DF.state.tabId);
  DF.state.tabId = t.id;
  DF.state.url = t.url || '';
  // Chrome hides the title and address of a tab DevForge has no access to (browser pages, or sites
  // not allowed yet), so there is nothing better to show than that.
  const label = t.title || t.url || 'Current tab (no access)';
  const target = $('#target');
  target.textContent = label.slice(0, 80);
  target.title = t.url ? t.url + '\nThe tab DevForge is working on' : 'Chrome does not share this tab with DevForge. Open a regular web page, or click the DevForge icon while this tab is in front.';
  return t;
}
const NO_ACCESS_MSG =
  'DevForge has no access to this tab right now. Click the DevForge toolbar icon while this tab is in front (this tab only), or set Site access to "On all sites" for DevForge in chrome://extensions.';
const RESTRICTED =
  /^(chrome|edge|about|brave|opera|vivaldi|devtools|view-source|chrome-extension|moz-extension|chrome-untrusted):|^https:\/\/(chrome\.google\.com\/webstore|chromewebstore\.google\.com|microsoftedge\.microsoft\.com\/addons)/i;
// Settings → Site access. True when DevForge may run on this address.
function siteAllowed(url, settings = DF.state.settings) {
  return DFSiteAccess.allowed(settings, url);
}
// The local list of sites DevForge worked on. It is written once for each new site, and only the
// origin is kept.
function noteSite(url) {
  const origin = DFSiteAccess.originOf(url || '');
  if (!origin || origin === DF.state.lastSite) return;
  DF.state.lastSite = origin;
  DF.state.siteLog = DFSiteAccess.record(DF.state.siteLog, origin, new Date().toISOString());
  chrome.storage.session.set({ siteLog: DF.state.siteLog }).catch(() => {});
}
// Calls that wait for a page. One kept for the browser's Back button stops in the middle of an async call
// and never answers it, so its calls end when its port closes (linkPage). An older Chrome leaves the port
// open; there they end when the next page has loaded (settleNav).
const waiting = new Set();
function endCalls(tabId, before = Infinity) {
  for (const w of [...waiting]) if (w.tabId === tabId && w.at < before && waiting.delete(w)) w.gone();
}
function answerFrom(tabId, call) {
  return new Promise((resolve, reject) => {
    const w = { tabId, at: performance.now(), gone: () => reject(new Error('The tab was closed')) };
    waiting.add(w);
    call.then(resolve, reject).finally(() => waiting.delete(w));
  });
}
// frames: run in every frame at once, without waiting for one that is still loading, and return the list
// of [frame id, answer]. Chrome leaves out a frame it does not let DevForge into.
// frames: true for every frame (answers as [frame id, result]), or the id of one frame. ran: gets the id of the
// tab it runs in; another one can be in front when the answer comes.
async function exec(func, args = [], world = 'ISOLATED', files, frames, ran) {
  const t = await activeTab();
  if (ran) ran(t.id);
  if (t.url && RESTRICTED.test(t.url))
    throw new Error(
      'Browsers do not allow extensions to run on this kind of page (' +
        t.url.split(':')[0] +
        ':). Open a regular web page.'
    );
  if (t.url && !siteAllowed(t.url))
    throw new Error(
      'Site access is limited to the sites you chose, and this one is not on the list. Open Settings → Site access and add it, or switch “Allow all sites” back on.'
    );
  // Chrome hides the address of a tab the extension cannot reach. With site access set to "On click",
  // executeScript on such a tab neither runs nor fails (seen in Chrome 158), so stop here instead.
  // Browser pages (chrome://, about:blank, data:) hide their address even with all-sites access, and a
  // local file does too while "Allow access to file URLs" is off. A toolbar click helps with neither.
  if (!t.url && !t.pendingUrl) {
    const all = await chrome.permissions.contains({ origins: ['<all_urls>'] }).catch(() => false);
    const files = await chrome.extension.isAllowedFileSchemeAccess().catch(() => true);
    const fileNote = files ? '' : ' For a local file (file://), switch on "Allow access to file URLs" for DevForge in chrome://extensions.';
    if (all) throw new Error('DevForge cannot run on this tab. Browsers do not allow extensions on their own pages (chrome://, a new tab, about:blank). Open a regular web page.' + fileNote);
    throw new Error(NO_ACCESS_MSG + fileNote);
  }
  try {
    const r = await answerFrom(
      t.id,
      chrome.scripting.executeScript(
        files
          ? { target: { tabId: t.id }, files, world }
          : { target: typeof frames === 'number' ? { tabId: t.id, frameIds: [frames] } : { tabId: t.id, allFrames: !!frames }, func, args, world, injectImmediately: !!frames }
      )
    );
    if (frames === true) return (r || []).map((x) => [x.frameId, x.result]);
    return r && r[0] ? r[0].result : undefined;
  } catch (e) {
    if (/^file:/i.test(t.url || '') && /Cannot access|permission/i.test(e.message))
      throw new Error(
        'Local files need "Allow access to file URLs" switched on for DevForge in chrome://extensions.'
      );
    if (/Cannot access|activeTab|all_urls|permission|host/i.test(e.message))
      throw new Error(NO_ACCESS_MSG + ' (' + e.message + ')');
    if (/No tab with id|Frame with ID 0 was removed|The tab was closed/i.test(e.message))
      throw new Error('The tab closed or navigated away while DevForge was working. Try again.');
    throw e;
  }
}

/*
 * Runs window.__DF[name](...args) in the page. Self-contained because executeScript serializes it.
 * Reports {missing:true} when there is no agent, or one from an older build / dead extension
 * context, so the caller can (re)inject without paying for a separate "is it there?" round trip.
 */
async function invokeAgent(name, args, version) {
  const df = window.__DF;
  const alive = typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id;
  if (!df || df.version !== version || !alive) {
    if (df && typeof df.destroy === 'function') {
      try {
        df.destroy();
      } catch (_) {
        /* best effort: an old agent may already be half torn down */
      }
    }
    delete window.__DF;
    return { missing: true };
  }
  if (typeof df[name] !== 'function') return { ok: false, e: 'Unknown page call: ' + name };
  try {
    const v = await df[name](...args);
    // A page can break one of the agent's modules; the others keep working without it.
    const s = df.kit.state;
    const b = df.builderState ? df.builderState() : {};
    const held =
      !!df.selectedHandle() || s.undo.length > 0 || !!(s.styleEl && s.styleEl.textContent) || b.count > 0 || b.undo > 0 || !!(df.protoState && df.protoState().active);
    // The document's time origin tells a same-document step (an in-page #link, pushState) from a new page.
    return { ok: true, v: v === undefined ? null : v, t: performance.timeOrigin, held };
  } catch (e) {
    return { ok: false, e: e && e.message ? e.message : String(e) };
  }
}
const agentReady = new Set(); // tab ids where the agent is known to be injected
// Per tab: the time origin of the document the agent last answered from. Not noted while a load that may
// have brought a new document is being settled (boot.js), so a call into the new page cannot pass for
// the old one.
const docOrigin = new Map();
// Names the page in front: tab, document and address without its #part. What was read from one page is not
// shown or saved as another's.
const pageKey = () => [DF.state.tabId, docOrigin.get(DF.state.tabId), DFSite.norm(DF.state.url)].join(' ');
const navPending = new Map(); // tab id -> { kind: 'unknown' or 'page', mark: statusCount then, at: its time }, until the load completes
// What a new page would take away, by tab id, so the panel says so only when there was something.
// pageHeld: a selection, live edits, Prototype styles or Builder sections, as of the agent's last answer.
// pageLogs: network capture, a recording, DOM change tracking or a Prototype script was started there.
const pageHeld = new Set();
const pageLogs = new Set();
async function injectAgent() {
  await exec(null, [], 'ISOLATED', AGENT_FILES);
  agentReady.add(DF.state.tabId);
}
// A port into each tab this panel has worked on. The page agent ends pick mode and the Builder's modes when
// it drops, which is when the panel closes. It is opened from here, with chrome.tabs.connect, so it reaches
// that one tab: a port opened by the page would reach every open DevForge panel. Chrome closes it when the
// page navigates, and the next call opens a new one. An older Chrome (seen in 116) leaves it open to a page
// kept for the Back button, so each page has its own, by its time origin.
const linkKey = (tabId, origin) => tabId + ' ' + origin;
const pageLinks = new Map(); // linkKey -> port
function linkPage(tabId, origin) {
  const key = linkKey(tabId, origin);
  if (tabId == null || pageLinks.has(key)) return;
  try {
    const port = chrome.tabs.connect(tabId, { name: 'df-panel', frameId: 0 });
    pageLinks.set(key, port);
    port.onDisconnect.addListener(() => {
      const why = chrome.runtime.lastError; // read, so Chrome does not list it as unchecked
      if (pageLinks.get(key) === port) pageLinks.delete(key);
      // The port also closes when the agent is replaced by a newer one, with the page still there.
      if (why && /back\/forward cache/.test(why.message)) endCalls(tabId);
    });
  } catch (_) {
    /* the tab closed */
  }
}
// Selects an element the panel kept a handle for, scrolls the page to it and says what was selected.
function selectAndShow(hnd) {
  return async () => {
    if (!hnd) return toast('That element is no longer in the page.');
    const d = await call('select', hnd);
    DF.state.h = d.h;
    DF.state.info = d;
    await call('highlight', hnd);
    toast('Selected ' + d.selectors[0].selector);
  };
}
async function call(name, ...args) {
  let tabId;
  const run = () => exec(invokeAgent, [name, args, AGENT_VERSION], 'ISOLATED', null, false, (id) => (tabId = id));
  let r = await run();
  if (r && r.missing) {
    await injectAgent();
    r = await run();
    if (r && r.missing)
      throw new Error('Could not start the page agent (the page may block script injection).');
  }
  if (!r) throw new Error('No response from the page (it may have navigated). Try again.');
  if (!r.ok) throw new Error(r.e);
  if (typeof r.t === 'number' && !navPending.has(tabId)) {
    docOrigin.set(tabId, r.t);
    pageHeld[r.held ? 'add' : 'delete'](tabId);
    if (name === 'record' || name === 'mutStart') pageLogs.add(tabId);
  }
  linkPage(tabId, r.t);
  return r.v;
}
const ensureAgent = () => call('ping');

// files
function download(name, data, type = 'text/plain') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  toast('Saved ' + name + ' (' + fmtBytes(blob.size) + ') to your downloads folder');
}
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied to clipboard');
    return true;
  } catch (e) {
    // The side panel loses clipboard access when it is not focused; fall back to execCommand.
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    toast(ok ? 'Copied to clipboard' : 'Clipboard blocked: ' + e.message);
    return ok;
  }
}
function toMD(rows) {
  if (!rows.length) return '';
  const cols = Array.isArray(rows[0])
    ? rows[0].map((_, i) => 'col' + (i + 1))
    : [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cell = (v) =>
    String(v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : v)
      .replace(/\\/g, '\\\\')
      .replace(/\|/g, '\\|')
      .replace(/\n/g, ' ');
  const body = rows.map(
    (r) => '| ' + (Array.isArray(r) ? r : cols.map((c) => r[c])).map(cell).join(' | ') + ' |'
  );
  return [
    '| ' + cols.join(' | ') + ' |',
    '| ' + cols.map(() => '---').join(' | ') + ' |',
    ...body,
  ].join('\n');
}
const slug = (s) =>
  (s || 'export')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'export';
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

// host permission for asset fetching / blocked stylesheets (optional, on demand)
async function ensureOrigins(urls) {
  const origins = [
    ...new Set(
      urls
        .map((u) => {
          try {
            const x = new URL(u);
            return /^https?:$/.test(x.protocol) ? x.origin + '/*' : null;
          } catch (_) {
            return null;
          }
        })
        .filter(Boolean)
    ),
  ];
  if (!origins.length) return { granted: [], denied: [] };
  // request() must be the first await: the click's user gesture does not survive earlier awaits.
  // For origins that are already granted it resolves true without showing a prompt.
  try {
    if (await chrome.permissions.request({ origins })) return { granted: origins, denied: [] };
  } catch (_) {
    /* no user gesture (e.g. called from a timer): fall through and report what we have */
  }
  const granted = [];
  for (const o of origins) if (await chrome.permissions.contains({ origins: [o] })) granted.push(o);
  return { granted, denied: origins.filter((o) => !granted.includes(o)) };
}
// Downloads a page-derived URL with size and time limits. Private/loopback targets are refused
// before the request unless the page itself is on that host, and redirects are not followed unless
// the user turned that on in Settings; see lib/net.js for the reasoning and the residual risk.
const fetchBytes = (url, maxBytes = 25 * 1024 * 1024, timeoutMs = 20000) =>
  DFNet.fetchBounded(url, {
    maxBytes,
    timeoutMs,
    pageUrl: DF.state.url,
    followRedirects: DF.state.settings.followRedirects === true,
    guard: (pageUrl) => DFNetGuard.install(chrome, chrome.runtime.id, pageUrl),
  });

// One file of the page at pageUrl. On the page's own site the page reads it, with its cookies; elsewhere, or
// when the page cannot, the extension does, without cookies.
async function fetchPageFile(url, pageUrl, inPage, limit, timeoutMs) {
  const own = new URL(url).origin === new URL(pageUrl).origin;
  if (!own && blocksPrivate(url, pageUrl)) throw new Error('blocked: private/loopback address the page itself is not on');
  if (own) {
    try {
      const r = await call('fetchInPage', url, inPage, timeoutMs);
      if (!r.ok) {
        const e = new Error('HTTP ' + r.status);
        e.http = true;
        throw e;
      }
      return { bytes: b64ToBytes(r.b64), type: r.type, map: r.map, own };
    } catch (e) {
      // Trying again helps when the page could not reach the file, or the limit is higher here.
      if (e.http || (limit <= inPage && /too large|timed out/.test(e.message))) throw e;
    }
  }
  return { ...(await fetchBytes(url, limit)), own: false };
}

// tab/command registry
function registerTab(id, label, render, opts = {}) {
  DF.tabs.push({ id, label, render, ...opts });
}
// hint is a browser-level key shown next to the command; keywords only help the palette find it.
function registerCommand(id, title, run, hint = '', keywords = '') {
  DF.commands.push({ id, title, run, hint, keywords });
}
// Tabs can register a cleanup (stop polling, drop listeners) that runs when the user leaves them.
let viewCleanup = [];
function onLeave(fn) {
  viewCleanup.push(fn);
}
// Tabs that name the page in front register how to read it again. It runs when another page comes to the
// front or a new one loads, so only those parts change and the rest of the tab stays as the user left it.
let pageReaders = [];
function onPage(fn) {
  pageReaders.push(fn);
}
function pageTurned() {
  for (const fn of pageReaders) fn();
}
function show(id) {
  const t = DF.tabs.find((x) => x.id === id);
  if (!t) return;
  pageReaders = [];
  for (const fn of viewCleanup.splice(0)) {
    try {
      fn();
    } catch (_) {
      /* a failed cleanup must not block switching tabs */
    }
  }
  // A box a tab drew on the page (a tree row under the mouse, a "Select" button) goes with that tab.
  // Only an agent that is already in the page is asked.
  if (DF.state.tab && DF.state.tab !== id)
    exec(() => window.__DF && window.__DF.unhighlight && window.__DF.unhighlight()).catch(() => {});
  // A notice (such as "page navigated") is about the moment it was shown, so moving to another tab
  // clears it. Redrawing the same tab keeps it, and errors stay until dismissed.
  if (DF.state.tab !== id && $('#status').classList.contains('note')) status('');
  DF.state.tab = id;
  if (DF.state.settings.lastTab !== id) {
    DF.state.settings.lastTab = id;
    saveSettings();
  }
  for (const b of $('#tabs').children) {
    const on = b.dataset.id === id;
    b.setAttribute('aria-selected', on);
    b.tabIndex = on ? 0 : -1;
    if (on) b.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  const view = clear($('#view'));
  view.setAttribute('aria-labelledby', 'tab-' + id);
  // Each render gets its own container. Panels build their content after awaiting storage or the page,
  // so two renders can overlap (a quick tab change, or start-up while a tab is being opened). With one
  // shared container both would append to it and the content would appear twice; with one container per
  // render, a stale render writes into a container that is no longer on screen.
  const v = h('div', { class: 'view-host' });
  view.append(v);
  document.querySelector('main').scrollTop = 0;
  try {
    const r = t.render(v);
    if (r && r.catch)
      r.catch((e) => {
        if (DF.state.tab === id) v.append(errBox(e));
      });
  } catch (e) {
    v.append(errBox(e));
  }
}
function errBox(e) {
  return h(
    'div',
    { class: 'card sev-error', role: 'alert' },
    h('b', null, 'This panel hit a problem: '),
    e.message || String(e),
    h('div', { class: 'row' }, h('button', { on: { click: () => show(DF.state.tab) } }, 'Retry'))
  );
}
let saveT;
function saveSettings() {
  clearTimeout(saveT);
  saveT = setTimeout(() => chrome.storage.local.set({ settings: DF.state.settings }), 150);
}

/* generic UI parts */
function section(title, ...kids) {
  return h('section', { class: 'sec' }, h('h2', null, title), ...kids);
}
function kv(obj) {
  const g = h('div', { class: 'kv' });
  for (const [k, v] of Object.entries(obj)) {
    g.append(
      h('div', null, k),
      h(
        'div',
        { class: 'mono' },
        v == null
          ? '–'
          : v.nodeType
            ? v
            : typeof v === 'object'
              ? v.provenance
                ? [v.value == null ? '–' : String(v.value), ' ', tagEl(v.provenance)]
                : JSON.stringify(v)
              : String(v)
      )
    );
  }
  return g;
}
// "3 files", "1 file"; pass the plural when it is not the word plus s.
function plural(n, one, many) {
  return n + ' ' + (n === 1 ? one : many || one + 's');
}
// Table cells may break anywhere so long URLs fit a narrow panel. Text made of short words (none longer
// than 24 characters, and no long paths) is kept whole instead, so a squeezed column does not split
// "description".
const shortWords = (c) => (typeof c === 'string' || typeof c === 'number') && String(c).split(/\s+/).every((w) => w.length <= 24 && !(w.includes('/') && w.length > 12));
// A column header only screen readers read: for a column of buttons, or one whose rows name themselves.
function hiddenLabel(text) {
  return h('span', { class: 'sr-only' }, text);
}
function table(cols, rows, opts = {}) {
  return h(
    'table',
    { class: opts.class || null },
    h(
      'thead',
      null,
      h(
        'tr',
        null,
        cols.map((c) => h('th', { scope: 'col' }, c))
      )
    ),
    h(
      'tbody',
      null,
      rows.map((r) =>
        h(
          'tr',
          opts.rowProps ? opts.rowProps(r) : null,
          r.map((c) => h('td', shortWords(c) ? { class: 'words' } : null, c))
        )
      )
    )
  );
}
function codeBlock(text, lang) {
  return h('pre', { 'data-lang': lang || '', tabindex: 0 }, text);
}
function loading(label) {
  return h(
    'div',
    { class: 'empty', role: 'status' },
    h('span', { class: 'spin' }),
    ' ',
    label || 'Working…'
  );
}
// Empty state: a title, one line of help and an optional button.
function emptyState(title, hint, action) {
  return h(
    'div',
    { class: 'empty' },
    h('div', { class: 'empty-title' }, title),
    hint ? h('div', null, hint) : '',
    action ? h('div', { class: 'row center' }, action) : ''
  );
}
// The Pick key as Chrome has it now: '' when it is not set, null when Chrome cannot say. Chrome leaves it
// unset when the browser or another extension already uses the key (Edge keeps Ctrl+Shift+U for Read
// aloud), and a person can pick another key. Only Chrome's shortcuts page sets it.
let pickKeyNow = null;
const pickKeyFill = new WeakMap();
async function readPickKey() {
  try {
    const c = (await chrome.commands.getAll()).find((x) => x.name === 'pick-element');
    pickKeyNow = c ? c.shortcut || '' : null;
  } catch (_) {
    pickKeyNow = null;
  }
  const pick = DF.commands.find((x) => x.id === 'pick');
  if (pick) pick.hint = pickKeyNow === null ? 'Ctrl+Shift+U' : pickKeyNow;
  for (const el of document.querySelectorAll('.pick-key-text')) pickKeyFill.get(el)();
  return pickKeyNow;
}
async function pickKeyMissing() {
  return (await readPickKey()) === '';
}
// Text that names the Pick key: withKey(key) while a key is set, without when none is.
function pickKeyText(withKey, without) {
  const el = h('span', { class: 'pick-key-text' });
  const fill = () => (el.textContent = pickKeyNow === '' ? without : withKey(pickKeyNow || 'Ctrl+Shift+U'));
  pickKeyFill.set(el, fill);
  fill();
  readPickKey().then(fill);
  return el;
}
// Adds the note to box while the shortcut is unset. The key is set in another tab, so it is checked again
// when the panel gets the focus back, and every two seconds while the note shows.
function pickKeyNote(box, id) {
  const note = h(
    'div',
    { id, class: 'pick-key-note' },
    h('div', { class: 'sev-warn' }, 'The Pick shortcut is not set. Set it at chrome://extensions/shortcuts.'),
    h('button', { on: { click: () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }) } }, 'Open the shortcuts page')
  );
  const sync = async () => {
    if (await pickKeyMissing()) {
      if (!note.isConnected) box.append(note);
    } else note.remove();
  };
  sync();
  const timer = setInterval(() => note.isConnected && sync(), 2000);
  addEventListener('focus', sync);
  onLeave(() => {
    clearInterval(timer);
    removeEventListener('focus', sync);
  });
}
function colorSwatch(c) {
  return h('span', null, h('i', { class: 'swatch', style: { background: c } }), c);
}
// Small segmented tab strip for detail panes. defs: [[id, label, renderFn(container)], ...]
function miniTabs(defs, initial) {
  const bar = h('div', { class: 'seg', role: 'tablist' });
  const body = h('div', { class: 'seg-body' });
  const open = (id) => {
    for (const b of bar.children) b.setAttribute('aria-selected', b.dataset.id === id);
    const d = defs.find((x) => x[0] === id) || defs[0];
    clear(body);
    const r = d[2](body);
    if (r && r.catch) r.catch((e) => body.append(h('div', { class: 'sev-error' }, e.message)));
  };
  defs.forEach(([id, label]) =>
    bar.append(h('button', { role: 'tab', 'data-id': id, on: { click: () => open(id) } }, label))
  );
  open(initial || defs[0][0]);
  return h('div', { class: 'seg-wrap' }, bar, body);
}
function needsSelection() {
  return emptyState(
    'No element selected',
    'Pick something on the page, or search the DOM on the Inspect tab.',
    h('button', { class: 'primary', on: { click: startPick } }, '⌖ Pick an element')
  );
}
// Pick and Builder placing listen for Esc on the page, but a shortcut or a click in the panel leaves the
// keyboard in the panel. While one of them is on ('pick' or 'place'), the panel passes Esc on.
let pageMode = null;
const PICK_PROMPT = 'Click an element on the page. Esc cancels.';
const PLACE_PROMPT = 'Click on the page to place the section. Esc cancels.';
const pickCancelled = () => status('Picking cancelled', 'note mode');
// Noted before the call: a click on the page can be reported before the call's answer arrives.
async function startPick() {
  pageMode = 'pick';
  await call('startPick').catch((e) => {
    pageMode = null;
    throw e;
  });
  status(PICK_PROMPT, 'mode');
}
async function endPageMode() {
  const mode = pageMode;
  pageMode = null;
  if (mode === 'pick') {
    await call('stopPick');
    pickCancelled();
  } else if (mode === 'place') {
    await call('builderStopPlacing');
    builderPlacingCancelled();
  }
}

// Save to workspace
const WORK_LOCKED = 'Workspace encryption is on and Owner mode is locked, so nothing was saved. Unlock it in the Owner tab, then save again.';
async function saveToWorkspace(kind, title, payload, extra) {
  if (!DF.state.project) {
    const ps = await DFStore.listProjects();
    DF.state.project = ps[0] ? ps[0].id : (await DFStore.createProject('My first project')).id;
  }
  let it;
  try {
    it = await DFStore.saveItem({
      project: DF.state.project,
      kind,
      title,
      url: DF.state.url,
      payload,
      ...(extra || {}),
    });
  } catch (e) {
    if (e && e.name === 'OwnerLockedError') throw new Error(WORK_LOCKED);
    throw e;
  }
  toast('Saved to workspace: ' + title);
  return it;
}
