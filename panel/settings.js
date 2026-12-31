const CAPS = [
  ['Works fully', [
    ['Reading the page', 'Elements, attributes, computed styles, box model, selectors and XPath, readable CSS rules.'],
    ['Exports and checks', 'HTML, CSS, data and ZIP exports, screenshots, accessibility and performance audits, passive security checks, the local Workspace.'],
  ]],
  ['Works with limits', [
    ['Stylesheets and files from other sites', 'Only for sites you allow; otherwise the browser blocks them (CORS).'],
    ['Blocking, mocking, delaying and redirecting requests', 'Only requests made by page scripts (fetch, XHR, beacon), while capture is on. Set them in Network → Interception rules.'],
    ['Request bodies and headers', 'Only after you turn capture on. Earlier requests, and ones the browser makes itself, show timing only.'],
    ['Files of the page and their original sources', 'The Sources tab lists and opens them. Original files only when the site gives source maps, and only after you ask for them.'],
    ['Frames and shadow DOM', 'Same-site frames and open shadow roots only.'],
  ]],
  ['Only in some cases', [
    ['Real :hover and :focus, console capture, blocking images and styles', 'These need the debugger permission, which DevForge does not ask for. It offers emulation or paste-in instead.'],
    ['Reading AI replies by itself', 'There is no API or scraping. You paste the reply.'],
  ]],
  ['Not possible in an extension', [
    ['Server code, private APIs and keys, original source without source maps, listeners added with addEventListener, closed shadow roots, frames from other sites', 'DevForge says it cannot see these.'],
  ]],
];

// A number box bound to a setting, clamped on change.
function numberSetting(id, key, min, max, fallback, label) {
  const s = DF.state.settings;
  const input = h('input', {
    type: 'number',
    id,
    min,
    max,
    'aria-label': label,
    value: s[key] != null ? s[key] : fallback,
    on: {
      change: (e) => {
        const n = Math.min(max, Math.max(min, Math.round(+e.target.value) || fallback));
        e.target.value = n;
        s[key] = n;
        saveSettings();
      },
    },
  });
  return input;
}

// The local list of sites DevForge worked on. Clearing it asks first.
function siteLogSection() {
  const log = DF.state.siteLog || [];
  return section(
    'Sites DevForge worked on',
    h('div', { class: 'sev-info' }, 'A list kept on this computer, with the last visit and the number of visits to each site. Only the address without its path is kept. Nothing is sent anywhere.'),
    log.length
      ? table(
          ['Site', 'Last visit', 'Visits'],
          log.map((e) => [mono(e.origin), new Date(e.last).toLocaleString(), String(e.count)]),
          { class: 'compact' }
        )
      : h('div', { class: 'sev-info' }, 'No sites yet.'),
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        {
          id: 'site-log-clear',
          disabled: !log.length,
          on: {
            click: () => {
              if (!confirm('Clear the list of sites DevForge worked on? This cannot be undone.')) return;
              DF.state.siteLog = [];
              DF.state.lastSite = null;
              chrome.storage.session.set({ siteLog: [] }).catch(() => {});
              toast('List cleared');
              show('settings');
            },
          },
        },
        'Clear list'
      )
    )
  );
}

function siteAccessSection(s) {
  const listBox = h('div');
  const drawList = () => {
    clear(listBox);
    if (s.allowAllSites !== false) return;
    const list = s.siteAllowlist || [];
    listBox.append(
      h('div', { class: 'sev-info' }, list.length ? 'DevForge may run only on these sites:' : 'No sites are allowed yet, so DevForge will refuse every page.'),
      table(
        ['Site', hiddenLabel('Actions')],
        list.map((o) => [mono(o), h('button', { 'aria-label': 'Remove ' + o, on: { click: () => { s.siteAllowlist = list.filter((x) => x !== o); saveSettings(); drawList(); } } }, 'Remove')])
      ),
      (() => {
        const input = h('input', { type: 'text', placeholder: 'https://example.com', 'aria-label': 'Site to allow', class: 'grow' });
        const add = (raw) => {
          let origin;
          try {
            origin = new URL(raw).origin;
            if (!/^https?:|^file:/.test(origin) && !/^https?:|^file:/.test(raw)) throw new Error();
          } catch (_) {
            return toast('That is not a web address, for example https://example.com');
          }
          s.siteAllowlist = [...new Set([...(s.siteAllowlist || []), origin])];
          saveSettings();
          drawList();
        };
        return h(
          'div',
          { class: 'row' },
          input,
          h('button', { on: { click: () => add(input.value.trim()) } }, 'Allow site'),
          h('button', { on: { click: async () => { const t = await activeTab(); add(t.url); } } }, 'Allow the current site')
        );
      })()
    );
  };
  const box = section(
    'Site access',
    h(
      'label',
      { class: 'sec-ack', for: 'set-allsites' },
      h('input', {
        type: 'checkbox',
        id: 'set-allsites',
        checked: s.allowAllSites !== false,
        on: { change: (e) => { s.allowAllSites = e.target.checked; saveSettings(); drawList(); } },
      }),
      ' Allow DevForge on all sites'
    ),
    h('div', { class: 'sev-info' }, 'On by default. Switch it off to make DevForge work only on the sites you list. This is a DevForge setting; Chrome also has its own control for it.'),
    listBox,
    h('div', { id: 'perm-state', class: 'sev-info' }, 'checking…'),
    h(
      'div',
      { class: 'row' },
      h('button', { on: { click: () => chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id }) } }, 'Open Chrome site-access settings')
    ),
    h('div', { class: 'sev-info' }, 'Screenshots need either a click on the toolbar icon for that tab or all-sites access (a Chrome rule). File URLs also need "Allow access to file URLs" in Chrome.')
  );
  drawList();
  return box;
}

function housekeepingSection(s) {
  const out = h('div', { class: 'sev-info' }, 'Reading…');
  const fmt = (n) => fmtBytes(n);
  const draw = async () => {
    try {
      const u = await DFKeep.usage();
      clear(out).append(
        kv({
          'Settings, history, rules': fmt(u.localBytes),
          'Session state (temporary)': fmt(u.sessionBytes) + ' in ' + plural(u.sessionKeys, 'key'),
          'Workspace items': u.itemCount + ' (' + fmt(u.itemBytes) + ')',
          'Automatically saved scans': String(u.autoSavedScans),
          'Performance history': plural(u.perfPoints, 'measurement') + ' on ' + plural(u.perfPages, 'page'),
          'Acknowledged findings': String(u.acknowledgements),
          'AI answer votes (👍/👎)': String(u.aiVotes),
        })
      );
    } catch (e) {
      clear(out).append('Could not read storage: ' + e.message);
    }
  };
  const act = (label, fn, danger) =>
    h('button', { class: danger ? 'danger' : '', on: { click: async () => { toast(await fn()); draw(); } } }, label);
  const sel = h(
    'select',
    { id: 'set-cleanup', 'aria-label': 'Automatic clean-up of temporary data', on: { change: (e) => { s.tempCleanup = e.target.value; saveSettings(); } } },
    [['close', 'Each time the panel opens'], ['daily', 'Once a day (also trims history older than 90 days)'], ['off', 'Never (only when I press a button)']].map(([v, t]) => h('option', { value: v, selected: (s.tempCleanup || 'close') === v }, t))
  );
  draw();
  return section(
    'Temporary data and clean-up',
    h('div', { class: 'sev-info' }, 'What DevForge keeps in this browser. Nothing is sent anywhere.'),
    out,
    h('div', { class: 'row' }, h('label', null, 'Clean up temporary data automatically: ', sel)),
    h(
      'div',
      { class: 'row' },
      act('Clear temporary data now', async () => { const r = await DFKeep.cleanTemporary(); return 'Cleared ' + plural(r.sessionKeys, 'session item') + (r.captureCleared ? ' and the capture log' : ''); }),
      act('Clear performance history', async () => 'Removed ' + plural(await DFKeep.clearPerfHistory(), 'measurement')),
      act('Delete automatically saved scans', async () => { if (!confirm('Delete every automatically saved scan report? Reports you saved yourself stay.')) return 'Cancelled'; return 'Deleted ' + plural(await DFKeep.deleteAutoSaved(), 'report'); }, true),
      act('Forget acknowledged findings', async () => { if (!confirm('Forget every acknowledgement you recorded in the Security tab?')) return 'Cancelled'; await DFKeep.clearAcknowledgements(); return 'Acknowledgements cleared'; }, true),
      act('Forget answer votes', async () => { await DFKeep.clearAiFeedback(); return 'Answer votes cleared'; })
    ),
    h('div', { class: 'sev-info' }, 'Temporary data means the session state, the in-page capture log and old automatic history. Your Workspace items, Owner vault and settings are never touched by the automatic clean-up.')
  );
}


// Runs in the page's own world, the way any page script could, and reports what it can see of DevForge.
// It is sent to the page as source, so it can use nothing from the panel (not even plural()).
function footprintProbe() {
  const rows = [];
  const add = (name, ok, detail) => rows.push({ name, ok, detail: detail || '' });
  const frame = document.createElement('iframe');
  frame.style.display = 'none';
  document.documentElement.appendChild(frame);
  const clean = new Set(Object.getOwnPropertyNames(frame.contentWindow));
  frame.remove();
  const extra = Object.getOwnPropertyNames(window).filter((k) => !clean.has(k));
  const nameLike = extra.filter((k) => /devforge|__df|^df[A-Z_]/i.test(k));
  add('No window global carries a DevForge name', nameLike.length === 0, nameLike.join(', '));
  const hidden = extra.filter((k) => /^_[0-9a-f]{20}$/.test(k));
  add('Capture channel (only while capture is on): one unlabelled entry point', true, hidden.length ? hidden.length + (hidden.length === 1 ? ' hidden entry point' : ' hidden entry points') + ', not enumerable, unusable without a 256-bit key' : 'capture is not running on this page');
  const marked = [...document.querySelectorAll('[id^="__df_"],[data-devforge],[class*="devforge"]')];
  add('No visible DevForge elements in the page', marked.length === 0, marked.length ? marked.length + (marked.length === 1 ? ' element' : ' elements') + ', normally only while picking or highlighting' : '');
  const native = (fn) => {
    try {
      return /\{\s*\[native code\]\s*\}/.test(Function.prototype.toString.call(fn));
    } catch (_) {
      return false;
    }
  };
  const fns = { fetch: window.fetch, 'XMLHttpRequest.open': XMLHttpRequest.prototype.open, 'XMLHttpRequest.send': XMLHttpRequest.prototype.send, WebSocket: window.WebSocket, 'sendBeacon': Navigator.prototype.sendBeacon };
  const notNative = Object.entries(fns).filter(([, f]) => typeof f === 'function' && !native(f)).map(([k]) => k);
  add('Patched browser functions still report as native code', notNative.length === 0, notNative.join(', '));
  const xhr = new XMLHttpRequest();
  xhr.open('GET', location.href);
  xhr.abort();
  add('XMLHttpRequest objects carry no extra properties', Object.getOwnPropertyNames(xhr).length === 0, Object.getOwnPropertyNames(xhr).join(', '));
  add('navigator carries no extra properties', Object.getOwnPropertyNames(navigator).length === 0, Object.getOwnPropertyNames(navigator).join(', '));
  const syms = Object.getOwnPropertySymbols(XMLHttpRequest.prototype).length;
  add('Symbols on XMLHttpRequest.prototype', syms === 0, syms ? syms + ' (the capture marker, unlabelled; it stops a second install from wrapping twice)' : 'none');
  return rows;
}

// Back up settings: saves the settings (and, if ticked, the interception rules) to a JSON file on this
// computer, and loads such a file back. A loaded file is checked value by value and shown before anything
// changes; the interception rules are replaced only when that box is ticked.
const SETTINGS_FILE_MAX = 5 * 1024 * 1024;
async function savedRules() {
  return DFStored.rules((await chrome.storage.local.get('netRules')).netRules).value;
}
function backupSection() {
  // The rules are counted after the section is drawn, so Settings itself appears at once.
  const withRules = h('input', { type: 'checkbox', id: 'set-backup-rules', disabled: true });
  // With no rules the box stays off, and the label says why.
  const ruleText = (n) => ' Include the interception rules from the Network tab (' + (n === 0 ? 'you have none yet' : n) + ')';
  const ruleLabel = h('span', { id: 'set-backup-count', 'data-count': '' }, ruleText('…'));
  const counted = (n) => {
    ruleLabel.textContent = ruleText(n);
    ruleLabel.dataset.count = String(n);
    withRules.disabled = !n;
    withRules.checked = n > 0;
  };
  savedRules().then((list) => counted(list.length), () => counted(0));
  const preview = h('div', { id: 'set-import' });
  const save = async () => {
    const rules = withRules.checked ? await savedRules() : null;
    const file = DFStored.makeSettingsFile(DF.state.settings, rules, chrome.runtime.getManifest().version, new Date().toISOString());
    const name = 'devforge-settings-' + stamp() + '.json';
    const safe = await guardText(JSON.stringify(file, null, 2) + '\n', name);
    if (safe == null) return;
    download(name, safe, 'application/json');
    status('Settings saved to ' + name + (rules ? ', with ' + plural(rules.length, 'interception rule') : '') + '.', 'ok');
  };
  const apply = async (name, r, replaceRules) => {
    Object.assign(DF.state.settings, r.settings);
    applyTheme();
    saveSettings();
    let ruleNote = '';
    if (replaceRules) {
      await chrome.storage.local.set({ netRules: r.rules });
      if (net.captureOn) {
        await loadRules();
        await pushRules();
      }
      ruleNote = ', and your interception rules were replaced by its ' + plural(r.rules.length, 'rule');
    }
    show('settings');
    status('Loaded ' + plural(Object.keys(r.settings).length, 'setting') + ' from ' + name + ruleNote + '.', 'ok');
  };
  const read = async (file) => {
    clear(preview);
    if (file.size > SETTINGS_FILE_MAX) throw new Error(file.name + ' was not loaded: it is over 5 MB, too large for a settings file.');
    let raw;
    try {
      raw = JSON.parse(await file.text());
    } catch (_) {
      throw new Error(file.name + ' was not loaded: it is not a JSON file.');
    }
    const r = DFStored.settingsFile(raw);
    if (r.error) throw new Error(file.name + ' was not loaded. ' + r.error);
    const v = r.value;
    const count = Object.keys(v.settings).length;
    const have = (await savedRules()).length;
    const replace = v.rules ? h('input', { type: 'checkbox', id: 'set-import-rules' }) : null;
    preview.append(
      h(
        'div',
        { class: 'card' },
        h('b', null, file.name),
        h('div', { class: 'sev-info' }, plural(count, 'setting') + (v.rules ? ' and ' + plural(v.rules.length, 'interception rule') : '') + (v.savedBy ? ', saved by DevForge ' + v.savedBy : '') + (v.savedAt ? ' on ' + new Date(v.savedAt).toLocaleString() : '') + '. Nothing has changed yet.'),
        r.ignored.length ? h('ul', { id: 'set-import-ignored' }, ...r.ignored.slice(0, 20).map((t) => h('li', null, t))) : null,
        replace ? h('label', { class: 'sec-ack', for: 'set-import-rules' }, replace, ' Also replace my interception rules (' + have + ' now) with the ' + plural(v.rules.length, 'rule') + ' in the file') : null,
        h(
          'div',
          { class: 'row' },
          h('button', { id: 'set-import-apply', class: 'primary', disabled: !count && !v.rules, on: { click: guard(() => apply(file.name, v, !!(replace && replace.checked))) } }, 'Apply'),
          h('button', { id: 'set-import-cancel', on: { click: () => { clear(preview); status('Nothing was changed.', 'ok'); } } }, 'Cancel')
        )
      )
    );
  };
  const fileIn = h('input', {
    type: 'file',
    accept: '.json,application/json',
    id: 'set-import-file',
    hidden: true,
    'aria-label': 'Load settings from a file',
    on: {
      change: async (e) => {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;
        try {
          await read(file);
        } catch (err) {
          status(err.message, 'err');
        }
      },
    },
  });
  return section(
    'Back up settings',
    h('div', { class: 'sev-info' }, 'Saves your settings to a file on this computer, to bring them back later or on another computer. Owner mode, the Workspace, saved Builder sections, scan history and performance history are not in it.'),
    h('label', { class: 'sec-ack', for: 'set-backup-rules' }, withRules, ruleLabel),
    h(
      'div',
      { class: 'row' },
      h('button', { id: 'set-backup-save', on: { click: guard(save) } }, 'Save settings to a file'),
      h('button', { id: 'set-backup-load', on: { click: () => fileIn.click() } }, 'Load settings from a file'),
      fileIn
    ),
    preview
  );
}

// Settings → AI. The status line is the same one the Home card shows. A model download starts only from
// the Download click, as Chrome requires; Chrome downloads and keeps the model, not DevForge.
function aiSettingsSection() {
  const s = DF.state.settings;
  const tone = { ok: 'sev-ok', warn: 'sev-warn', info: 'sev-info' };
  const state = h('div', { id: 'ai-state', role: 'status' }, loading('Checking'));
  const bar = h('progress', { id: 'ai-progress', max: 1, value: 0, hidden: true, 'aria-label': 'Model download' });
  const note = h('div', { id: 'ai-note', class: 'sev-info' });
  const download = async (btn) => {
    btn.disabled = true;
    bar.hidden = false;
    note.textContent = 'Chrome is downloading its model. This can take a long time; you can keep working.';
    const r = await DFAIEngine.download((p) => (bar.value = p));
    bar.hidden = true;
    note.textContent = r.ok ? "Chrome's built-in model is ready." : DFAIEngine.MESSAGES[r.error] || DFAIEngine.MESSAGES.failed;
    refresh();
  };
  // Chrome can take a while to say what it has; only the newest check may draw, so a quick
  // Auto-then-Off does not end on Auto's answer.
  let asked = 0;
  const refresh = async () => {
    const mine = ++asked;
    const st = await DFAICard.status();
    if (mine !== asked) return;
    clear(state).append(
      h('div', { class: tone[st.tone] }, h('b', null, 'On-device AI: '), st.text),
      h('div', { class: 'sev-info' }, st.detail),
      st.action === 'download' ? h('div', { class: 'row' }, h('button', { id: 'ai-download', class: 'primary', on: { click: (e) => download(e.currentTarget) } }, "Download Chrome's model")) : ''
    );
  };
  // The choices stay short so the list fits a narrow panel; this line says what the chosen one shows.
  const STRICT_HINT = {
    balanced: 'Strictness: Balanced shows verified answers and answers with notes.',
    strict: 'Strictness: Strict shows verified answers only.',
    developer: 'Strictness: Developer also shows blocked drafts, marked as blocked.',
  };
  const strictHint = h('div', { id: 'ai-strict-hint', class: 'sev-info' }, STRICT_HINT[s.aiStrictness] || STRICT_HINT.balanced);
  const pick = (id, key, label, options) =>
    h(
      'label',
      { class: 'ai-setting' },
      label + ' ',
      h(
        'select',
        {
          id,
          on: {
            change: (e) => {
              s[key] = e.target.value;
              saveSettings();
              strictHint.textContent = STRICT_HINT[s.aiStrictness] || STRICT_HINT.balanced;
              refresh();
            },
          },
        },
        options.map(([value, text]) => h('option', { value, selected: s[key] === value }, text))
      )
    );
  refresh();
  const box = section(
    'On-device AI',
    h('div', { class: 'sev-info' }, 'The Explain buttons and the AI tab show what DevForge measured at once. An AI model on this computer can then explain it, and DevForge checks every claim against the measurements before it shows it. Nothing is sent anywhere.'),
    state,
    bar,
    note,
    h(
      'div',
      { class: 'row' },
      pick('set-ai-engine', 'aiEngine', 'Engine', [
        ['auto', 'Auto'],
        ['chrome', 'Prefer Chrome AI'],
        ['engine', 'Prefer DevForge Engine'],
        ['off', 'Off'],
      ]),
      pick('set-ai-strictness', 'aiStrictness', 'Strictness', [
        ['balanced', 'Balanced'],
        ['strict', 'Strict'],
        ['developer', 'Developer'],
      ]),
      pick('set-ai-level', 'aiLevel', 'Explanation level', [
        ['beginner', 'Beginner'],
        ['expert', 'Expert'],
      ])
    ),
    strictHint,
    h(
      'label',
      null,
      h('input', {
        type: 'checkbox',
        id: 'set-ai-downloads',
        checked: s.aiDownloads !== false,
        on: {
          change: (e) => {
            s.aiDownloads = e.target.checked;
            saveSettings();
            refresh();
          },
        },
      }),
      ' Offer model downloads (never on a Save-Data connection)'
    ),
    h('div', { class: 'sev-info' }, 'The DevForge Engine (model packs you download, with their sizes, delete and re-verify) and the Slow CSS helper for computers without a usable GPU (Lite pack, 0.62 GB) are not in this version. Until then every engine choice except Off uses Chrome\'s built-in AI.')
  );
  box.id = 'ai-settings';
  box.querySelector('h2').tabIndex = -1;
  return box;
}

registerTab('settings', 'Settings', async (v) => {
  setTimeout(async () => {
    const el = document.getElementById('perm-state');
    if (!el) return;
    try {
      const all = await chrome.permissions.contains({ origins: ['<all_urls>'] });
      el.textContent = all
        ? 'Chrome currently lets DevForge reach all sites.'
        : 'Chrome currently limits DevForge to the sites you chose in chrome://extensions (Site access). DevForge will ask for access per site when needed.';
    } catch (e) {
      el.textContent = e.message;
    }
  }, 0);
  const s = DF.state.settings;
  const m = chrome.runtime.getManifest();
  const keyBox = h('div');
  pickKeyNote(keyBox, 'set-pick-key');
  const agentState = h('span', { id: 'about-agent' }, 'not checked');
  // Only on request: checking runs in the tab, which records the site in "Sites DevForge worked on".
  // It reads the agent's version and never injects it.
  const checkAgent = async () => {
    try {
      const pageVersion = await exec(() => (window.__DF ? window.__DF.version : null));
      agentState.textContent =
        pageVersion == null ? 'not loaded yet (it loads on first use)' : pageVersion === AGENT_VERSION ? 'matches the panel (' + pageVersion + ')' : 'version ' + pageVersion + ', older than the panel. It is replaced on next use.';
    } catch (e) {
      agentState.textContent = 'cannot check: ' + e.message;
    }
  };
  const about = section(
    'About DevForge',
    kv({ Version: m.version, 'Version name': m.version_name || '(none)', 'Page agent version': String(AGENT_VERSION), 'Page agent in this tab': agentState }),
    h('div', { class: 'row' }, h('button', { id: 'about-check', on: { click: checkAgent } }, 'Check this tab'))
  );
  about.id = 'about';
  about.querySelector('h2').tabIndex = -1;
  v.append(
    about,
    section(
      'Appearance',
      h(
        'div',
        { class: 'row' },
        h(
          'select',
          { 'aria-label': 'Theme', on: { change: (e) => setTheme(e.target.value) } },
          THEMES.map((t) =>
            h('option', { value: t, selected: s.theme === t }, t === 'system' ? 'match system' : t)
          )
        ),
        h(
          'select',
          { id: 'set-density', 'aria-label': 'Density', on: { change: (e) => setDensity(e.target.value) } },
          h('option', { value: 'comfortable', selected: s.density !== 'compact' }, 'comfortable'),
          h('option', { value: 'compact', selected: s.density === 'compact' }, 'compact')
        ),
        h(
          'select',
          {
            id: 'set-start-tab',
            'aria-label': 'Open the panel at',
            on: {
              change: (e) => {
                s.startTab = e.target.value;
                saveSettings();
              },
            },
          },
          h('option', { value: 'home', selected: s.startTab !== 'last' }, 'open at Home'),
          h('option', { value: 'last', selected: s.startTab === 'last' }, 'open at the last tab')
        )
      )
    ),
    section(
      'Stored data',
      h('div', { class: 'sev-info' }, 'DevForge checks what it saved in this browser (settings, interception rules, performance history, Workspace) before it uses it. Anything that is not valid is ignored and listed here.'),
      DF.state.stored.ignored.length
        ? h('ul', { id: 'stored-ignored' }, ...DF.state.stored.ignored.map((t) => h('li', null, t)))
        : h('div', { id: 'stored-ok', class: 'sev-ok' }, 'Nothing was ignored.')
    ),
    aiSettingsSection(),
    backupSection(),
    section(
      'In-panel shortcuts',
      h(
        'div',
        { class: 'sev-info' },
        'Click a box and press a key combination. Browser-level shortcuts (open panel, pick) are changed at chrome://extensions/shortcuts.'
      ),
      keyBox,
      table(
        ['Action', 'Shortcut'],
        DF.commands.map((c) => [
          c.title,
          h('input', {
            value: s.shortcuts[c.id] || '',
            // The browser-level key is shown as the hint. The note above says where Chrome sets it.
            placeholder: c.hint || 'press keys…',
            title: c.hint ? c.hint + ' is set by Chrome, at chrome://extensions/shortcuts' : null,
            readonly: true,
            class: 'shortcut-key',
            'aria-label': 'Shortcut for ' + c.title,
            on: {
              keydown: (e) => {
                // Tab must keep moving focus, or keyboard users get stuck in this table.
                if (e.key === 'Tab') return;
                e.preventDefault();
                if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return;
                const combo = [
                  e.ctrlKey || e.metaKey ? 'Ctrl' : '',
                  e.altKey ? 'Alt' : '',
                  e.shiftKey ? 'Shift' : '',
                  e.key.length === 1 ? e.key.toUpperCase() : e.key,
                ]
                  .filter(Boolean)
                  .join('+');
                if (e.key === 'Escape' || e.key === 'Backspace') {
                  delete s.shortcuts[c.id];
                  e.target.value = '';
                } else {
                  s.shortcuts[c.id] = combo;
                  e.target.value = combo;
                }
                saveSettings();
              },
            },
          }),
        ]),
        { class: 'shortcuts' }
      )
    ),
    section(
      'Permissions - why each exists',
      table(
        ['Permission', 'Why'],
        [
          ['scripting', 'Puts DevForge\'s page agent and network recorder into the page you work on, only when a tool needs them.'],
          ['sidePanel', 'Shows DevForge in the browser\'s side panel.'],
          ['storage', 'Keeps your settings, interception rules, performance history and scan records on this computer.'],
          ['contextMenus', 'Adds "Inspect with DevForge" to the right-click menu.'],
          ['clipboardWrite', 'Copies code, selectors and prompts when you click a Copy button. Chrome lists it as "Modify data you copy and paste"; DevForge only writes to the clipboard and never reads it.'],
          ['declarativeNetRequest', 'Blocks DevForge\'s own downloads from reaching private, loopback or link-local addresses, at every redirect step. It only blocks. It cannot read or change pages. Chrome lists it as "Block content on any page"; DevForge\'s rule blocks only its own requests.'],
          ['Site access (all sites)', 'Lets DevForge work on the page in front without asking for each site. Settings → Site access can limit DevForge to sites you list. Chrome\'s own Site access setting for the extension still applies.'],
          ['cookies (optional)', 'Asked for only from the Security tab, for one site, to read whether cookies are HttpOnly, Secure and SameSite. Cookie values are never read into reports.'],
          ['debugger (not requested)', 'Not used: it would show Chrome\'s debugging bar, and no feature here needs it.'],
        ]
      )
    ),
    siteAccessSection(s),
    siteLogSection(),
    section(
      'Scan history',
      h(
        'label',
        { class: 'sec-ack', for: 'set-autosave' },
        h('input', {
          type: 'checkbox',
          id: 'set-autosave',
          checked: s.autoSaveScans !== false,
          on: { change: (e) => { s.autoSaveScans = e.target.checked; saveSettings(); } },
        }),
        ' Save each finished security scan to the Workspace automatically'
      ),
      h('div', { class: 'row' }, h('label', null, 'Keep the newest ', numberSetting('set-retention', 'scanRetention', 1, 200, 20, 'Automatically saved scans to keep per site'), ' per site')),
      h('div', { class: 'sev-info' }, 'This is what makes the "compared with the last scan" message appear. Reports you save yourself are never removed. Reports contain no cookie values, tokens or credentials.')
    ),
    section(
      'Network capture size',
      h('div', { class: 'row' },
        h('label', null, 'Requests kept ', numberSetting('set-cap-entries', 'captureEntries', 100, 5000, 1000, 'Requests kept in the capture log')),
        h('label', null, 'Largest body kept (KB) ', numberSetting('set-cap-body', 'captureBodyKB', 10, 2048, 200, 'Largest response body kept, in kilobytes')),
        h('label', null, 'Total bodies (MB) ', numberSetting('set-cap-total', 'captureTotalMB', 2, 64, 16, 'Memory budget for all captured bodies, in megabytes'))
      ),
      h('div', { class: 'sev-info' }, 'Applied when capture starts or the page reloads. Older bodies are evicted first when the total is reached; the request rows themselves are kept. Larger values use more of the page\'s memory.')
    ),
    housekeepingSection(s),
    section(
      'Saving files',
      h(
        'label',
        { class: 'sec-ack', for: 'set-redirects' },
        h('input', {
          type: 'checkbox',
          id: 'set-redirects',
          checked: s.followRedirects === true,
          on: {
            change: (e) => {
              s.followRedirects = e.target.checked;
              saveSettings();
            },
          },
        }),
        ' Follow redirects when saving files (exports, stylesheets, site snapshot)'
      ),
      h(
        'div',
        { class: 'sev-info' },
        'Off by default: redirected files are listed as "not followed" and nothing is requested from their targets. With it on, DevForge installs a browser-level rule that blocks any hop of a redirect chain that leads to a private, loopback or link-local address (unless your page is itself on that host), so the request is never sent. It cannot tell when a public-looking name resolves to a private address (DNS rebinding); redirects are refused if the rule cannot be installed.'
      )
    ),
    section(
      'What websites can see of DevForge',
      h('div', { class: 'sev-info' }, 'DevForge keeps its work out of the pages it inspects: the page agent runs in an isolated world that page scripts cannot read, results stay in this panel, and nothing is written to the site\'s storage. The network capture is the one part that must run inside the page, so it hides its state and its wrappers behave like the originals. A determined page can still notice some effects (timing, extra work on its requests), so this keeps DevForge\'s traces small; it cannot remove them.'),
      (() => {
        const out = h('div');
        return h(
          'div',
          null,
          h('div', { class: 'row' }, h('button', { id: 'set-footprint', on: { click: async () => {
            clear(out).append(loading('Probing the page the way a page script would'));
            const rows = await exec(footprintProbe, [], 'MAIN');
            clear(out).append(table(['What a page script can look for', 'Result', 'Detail'], rows.map((r) => [r.name, h('span', { class: r.ok ? 'sev-ok' : 'sev-warn' }, r.ok ? 'OK' : 'Visible'), h('span', { class: 'sev-info' }, r.detail)]), { class: 'compact' }));
          } } }, 'Check this page for DevForge traces')),
          out
        );
      })()
    ),
    section(
      'Privacy',
      h(
        'div',
        null,
        "Everything runs locally. DevForge makes no network requests of its own except those you trigger: asset downloads for an export (from the page's own sites), and opening the AI website you chose (the prompt goes only to your clipboard). No analytics, no accounts, no API keys, no servers."
      )
    ),
    section(
      'What DevForge can and cannot do',
      CAPS.map(([group, rows]) => [h('h3', null, group), table(['What', 'Details'], rows)])
    ),
    section(
      'What the labels mean',
      h('div', { class: 'row' }, ['observed', 'extracted', 'inferred', 'generated', 'reconstructed', 'unavailable'].map(tagEl)),
      h(
        'ul',
        null,
        h('li', null, 'observed: read straight from the page'),
        h('li', null, 'extracted: copied from the page\'s HTML or CSS'),
        h('li', null, 'inferred: a best guess from what DevForge could see'),
        h('li', null, 'generated: written by DevForge or by an AI'),
        h('li', null, 'reconstructed: rebuilt from partial information'),
        h('li', null, 'unavailable: the browser does not let an extension see it')
      )
    )
  );
});
