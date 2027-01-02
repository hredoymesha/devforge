// What the panel reads back from chrome.storage and IndexedDB is checked here before anything uses it.
// A value that is missing, the wrong type, out of range or too large is replaced by the default (or
// the record is left out) and a short note says what was ignored, so a damaged profile, an old
// version or another extension's write cannot stop the panel from opening. Pure: no browser API.
//
// Settings carry a schema version. Version 1 is what 4.2.0 wrote (no version field); version 2 adds the
// field. Each migration turns version n into n + 1; add one when a setting changes shape.
const DFStored = (() => {
  const SETTINGS_VERSION = 2;
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const text = (v, max) => typeof v === 'string' && v.length <= max;
  const int = (v, lo, hi) => (typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi ? v : undefined);
  const short = (v) => String(v).replace(/[^\w .:/-]/g, '?').slice(0, 40);

  const MIGRATIONS = {
    // 1 -> 2: same shape. The version is recorded so a later migration knows where it starts.
    1: (s) => s,
  };

  /* ---------- settings ---------- */

  // One entry per setting: returns the cleaned value, or undefined when the stored one is not usable.
  const SETTING_RULES = {
    theme: (v) => (['system', 'dark', 'light'].includes(v) ? v : undefined),
    density: (v) => (['comfortable', 'compact'].includes(v) ? v : undefined),
    lastTab: (v) => (text(v, 30) && /^[a-z][a-z0-9-]*$/.test(v) ? v : undefined),
    startTab: (v) => (['home', 'last'].includes(v) ? v : undefined),
    seenWelcome: (v) => (typeof v === 'boolean' ? v : undefined),
    onboarded: (v) => (typeof v === 'boolean' ? v : undefined),
    followRedirects: (v) => (typeof v === 'boolean' ? v : undefined),
    allowAllSites: (v) => (typeof v === 'boolean' ? v : undefined),
    autoSaveScans: (v) => (typeof v === 'boolean' ? v : undefined),
    tempCleanup: (v) => (['off', 'close', 'daily'].includes(v) ? v : undefined),
    scanRetention: (v) => int(v, 0, 500),
    perfHistoryLimit: (v) => int(v, 2, 200),
    captureBodyKB: (v) => int(v, 1, 5000),
    captureTotalMB: (v) => int(v, 1, 256),
    captureEntries: (v) => int(v, 10, 20000),
    // Settings → AI. The engine choices are the router's (lib/airouter.js), the strictness ones the card's.
    aiEngine: (v) => (['auto', 'chrome', 'engine', 'off'].includes(v) ? v : undefined),
    aiStrictness: (v) => (['balanced', 'strict', 'developer'].includes(v) ? v : undefined),
    aiLevel: (v) => (['beginner', 'expert'].includes(v) ? v : undefined),
    aiDownloads: (v) => (typeof v === 'boolean' ? v : undefined),
    shortcuts: (v) => {
      if (!isObj(v)) return undefined;
      const out = {};
      for (const [k, combo] of Object.entries(v).slice(0, 300)) {
        if (/^[A-Za-z0-9-]{1,60}$/.test(k) && k !== '__proto__' && text(combo, 40)) out[k] = combo;
      }
      return out;
    },
    siteAllowlist: (v) => {
      if (!Array.isArray(v)) return undefined;
      const out = [];
      for (const o of v.slice(0, 500)) {
        if (typeof o !== 'string' || o.length > 300) continue;
        try {
          const u = new URL(o);
          if ((u.protocol === 'http:' || u.protocol === 'https:') && u.origin === o) out.push(o);
        } catch (_) {
          /* not an address */
        }
      }
      return [...new Set(out)];
    },
  };

  // raw: what chrome.storage returned (anything). defaults: the panel's default settings.
  // Returns { value, ignored: [text], from, migrated }.
  function settings(raw, defaults) {
    const ignored = [];
    const value = { ...defaults };
    let from = 1;
    if (raw == null) return { value: { ...value, schemaVersion: SETTINGS_VERSION }, ignored, from: SETTINGS_VERSION, migrated: false };
    if (!isObj(raw)) {
      ignored.push('The saved settings were not readable, so the defaults are used.');
      return { value: { ...value, schemaVersion: SETTINGS_VERSION }, ignored, from, migrated: false };
    }
    if (hasOwn(raw, 'schemaVersion')) {
      from = int(raw.schemaVersion, 1, 1000);
      if (from === undefined) {
        ignored.push('schemaVersion: not a version number; treated as version 1.');
        from = 1;
      }
    }
    if (from > SETTINGS_VERSION) ignored.push('The settings were saved by a newer DevForge (version ' + from + '). Settings this version does not know are left out.');
    let cur = { ...raw };
    for (let v = from; v < SETTINGS_VERSION; v++) cur = MIGRATIONS[v](cur);
    const unknown = [];
    for (const key of Object.keys(cur)) {
      if (key === 'schemaVersion') continue;
      const rule = hasOwn(SETTING_RULES, key) ? SETTING_RULES[key] : null;
      if (!rule) {
        unknown.push(short(key));
        continue;
      }
      const clean = rule(cur[key]);
      if (clean === undefined) ignored.push(key + ': the saved value is not valid; the default is used.');
      else value[key] = clean;
    }
    if (unknown.length) ignored.push(unknown.length + ' unknown setting' + (unknown.length === 1 ? '' : 's') + ' left out (' + unknown.slice(0, 5).join(', ') + (unknown.length > 5 ? ', …' : '') + ').');
    value.schemaVersion = SETTINGS_VERSION;
    return { value, ignored, from, migrated: from < SETTINGS_VERSION };
  }

  /* ---------- sites DevForge worked on ---------- */

  // Only web origins with a date and a count are kept. Paths, queries and anything else are dropped.
  function siteLog(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [];
    const seen = new Set();
    for (const e of raw.slice(0, 1000)) {
      if (!isObj(e) || typeof e.origin !== 'string' || e.origin.length > 300) continue;
      let origin;
      try {
        origin = new URL(e.origin).origin;
      } catch (_) {
        continue;
      }
      if (origin !== e.origin || seen.has(origin) || !/^https?:/.test(origin)) continue;
      const when = typeof e.last === 'string' && !Number.isNaN(Date.parse(e.last)) ? e.last : null;
      const count = int(e.count, 1, 1000000);
      if (!when || count === undefined) continue;
      seen.add(origin);
      out.push({ origin, last: when, count });
      if (out.length >= 200) break;
    }
    return out;
  }

  /* ---------- interception rules ---------- */

  const RULE_ACTIONS = ['block', 'mock', 'delay', 'headers', 'redirect'];
  const MAX_RULES = 200;
  const MAX_RULE_BYTES = 2 * 1024 * 1024; // all rule bodies together

  function headerMap(h) {
    if (!isObj(h)) return null;
    const out = {};
    for (const [k, v] of Object.entries(h).slice(0, 50)) {
      if (/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/.test(k) && k !== '__proto__' && text(v, 4000)) out[k] = v;
    }
    return out;
  }

  // raw: whatever was stored under netRules. Returns { value: [rule], ignored: [text] }.
  function rules(raw) {
    const ignored = [];
    if (raw == null) return { value: [], ignored };
    if (!Array.isArray(raw)) return { value: [], ignored: ['The saved interception rules were not a list, so they were ignored.'] };
    const list = raw.slice(0, MAX_RULES);
    if (raw.length > MAX_RULES) ignored.push('Only the first ' + MAX_RULES + ' of ' + raw.length + ' saved interception rules are used.');
    const value = [];
    let bytes = 0;
    list.forEach((r, i) => {
      const n = 'Interception rule ' + (i + 1) + ': ';
      if (!isObj(r)) return ignored.push(n + 'not a rule; left out.');
      if (!RULE_ACTIONS.includes(r.action)) return ignored.push(n + 'unknown action; left out.');
      if (!text(r.match === undefined ? '' : r.match, 2000)) return ignored.push(n + 'the URL pattern is not text or is too long; left out.');
      const out = { match: r.match === undefined ? '' : r.match, regex: r.regex === true, method: '*', kinds: 'any', action: r.action };
      if (out.regex) {
        try {
          new RegExp(out.match);
        } catch (_) {
          return ignored.push(n + 'the pattern is not a valid regular expression; left out.');
        }
      }
      if (r.method !== undefined) out.method = text(r.method, 10) && /^(\*|[A-Za-z]{2,10})$/.test(r.method) ? r.method : '*';
      if (r.kinds !== undefined) out.kinds = text(r.kinds, 20) && /^[a-z,]+$/.test(r.kinds) ? r.kinds : 'any';
      if (r.enabled === false) out.enabled = false;
      if (r.action === 'mock') {
        const s = int(+r.status, 200, 599);
        if (s === undefined) return ignored.push(n + 'the mock status is not between 200 and 599; left out.');
        out.status = s;
        out.contentType = text(r.contentType, 200) ? r.contentType : 'application/json';
        out.body = text(r.body, 1000000) ? r.body : '';
        const hm = r.headers === undefined ? null : headerMap(r.headers);
        if (hm) out.headers = hm;
      } else if (r.action === 'delay') {
        const d = int(+r.delay, 0, 60000);
        if (d === undefined) return ignored.push(n + 'the delay is not between 0 and 60000 ms; left out.');
        out.delay = d;
      } else if (r.action === 'headers') {
        const hm = headerMap(r.headers);
        if (!hm || !Object.keys(hm).length) return ignored.push(n + 'no usable headers; left out.');
        out.headers = hm;
      } else if (r.action === 'redirect') {
        if (!text(r.redirect, 2000) || !r.redirect) return ignored.push(n + 'no redirect address; left out.');
        out.redirect = r.redirect;
      }
      bytes += (out.body || '').length + (out.match || '').length;
      if (bytes > MAX_RULE_BYTES) return ignored.push(n + 'the rules together are too large; this one and the rest are left out.');
      value.push(out);
    });
    return { value, ignored };
  }

  /* ---------- performance history ---------- */

  const PERF_METRICS = { lcp: 600000, fcp: 600000, ttfb: 600000, inp: 600000, cls: 1000, load: 3600000 };
  const PERF_KEY = /^k[0-9a-f]{24}$/;

  // raw: the stored map { siteKey: [point] }. Returns { value, ignored: [text] }.
  function perfHistory(raw) {
    const ignored = [];
    if (raw == null) return { value: {}, ignored };
    if (!isObj(raw)) return { value: {}, ignored: ['The saved performance history was not readable, so it was ignored.'] };
    const value = {};
    let badKeys = 0;
    let badPoints = 0;
    for (const [key, list] of Object.entries(raw).slice(0, 2000)) {
      if (!PERF_KEY.test(key) || !Array.isArray(list)) {
        badKeys++;
        continue;
      }
      const points = [];
      for (const p of list.slice(-200)) {
        if (!isObj(p) || typeof p.t !== 'number' || !isFinite(p.t) || p.t <= 0) {
          badPoints++;
          continue;
        }
        const q = { t: p.t };
        let data = false;
        for (const [m, max] of Object.entries(PERF_METRICS)) {
          const v = p[m];
          if (typeof v === 'number' && isFinite(v) && v >= 0 && v <= max) {
            q[m] = v;
            data = true;
          } else if (m !== 'load') q[m] = null;
        }
        if (data) points.push(q);
        else badPoints++;
      }
      if (points.length) value[key] = points;
    }
    if (badKeys) ignored.push('Performance history: ' + badKeys + ' saved entr' + (badKeys === 1 ? 'y' : 'ies') + ' for unknown pages left out.');
    if (badPoints) ignored.push('Performance history: ' + badPoints + ' saved reading' + (badPoints === 1 ? '' : 's') + ' were not valid and left out.');
    return { value, ignored };
  }

  /* ---------- AI answer feedback ---------- */

  // The local 👍/👎 on answer cards: { caseKey: { vote, feature, engine, verdict, at } }. Nothing is sent
  // anywhere; it helps the user pick their Strictness and Explanation level.
  const FEEDBACK_KEY = /^[a-z][a-z0-9]{1,11}-[0-9a-f]{8}$/;
  const FEEDBACK_FEATURES = ['css', 'a11y', 'security', 'perf', 'compare', 'guide', 'ask', 'pageperf', 'network'];
  const FEEDBACK_ENGINES = ['chrome', 'lite', 'standard', 'pro', 'provision', 'max', 'chat'];
  const FEEDBACK_VERDICTS = ['verified', 'notes', 'blocked', 'abstain'];
  function aiFeedback(raw) {
    const ignored = [];
    if (raw == null) return { value: {}, ignored };
    if (!isObj(raw)) return { value: {}, ignored: ['The saved answer feedback was not readable, so it was ignored.'] };
    const value = {};
    let bad = 0;
    for (const [key, e] of Object.entries(raw).slice(0, 1000)) {
      const ok =
        FEEDBACK_KEY.test(key) &&
        isObj(e) &&
        ['up', 'down'].includes(e.vote) &&
        FEEDBACK_FEATURES.includes(e.feature) &&
        FEEDBACK_ENGINES.includes(e.engine) &&
        FEEDBACK_VERDICTS.includes(e.verdict) &&
        typeof e.at === 'number' &&
        isFinite(e.at) &&
        e.at > 0;
      if (ok) value[key] = { vote: e.vote, feature: e.feature, engine: e.engine, verdict: e.verdict, at: e.at };
      else bad++;
    }
    if (bad) ignored.push('Answer feedback: ' + bad + ' saved vote' + (bad === 1 ? ' was' : 's were') + ' not valid and left out.');
    return { value, ignored };
  }

  /*
   * On-device AI answers kept for this browser session (chrome.storage.session, aiAnswers). The panel
   * checks a kept answer with the gate again before it shows one; this rule only makes sure what comes
   * back has the shape the gate and the card read, within limits.
   */
  const ANSWER_LIMIT = 30;
  const texts = (v, n, max) => Array.isArray(v) && v.length <= n && v.every((x) => text(x, max));
  function answerOk(a) {
    if (!isObj(a) || !text(a.headline, 2000) || !Array.isArray(a.claims) || a.claims.length > 10) return false;
    if (!a.claims.every((c) => isObj(c) && text(c.text, 2000) && ['fact', 'advice'].includes(c.kind) && texts(c.evidence, 10, 8))) return false;
    return a.fix === undefined || (isObj(a.fix) && text(a.fix.selector, 500) && text(a.fix.attribute, 60) && text(a.fix.value, 500));
  }
  const count = (v) => (Number.isInteger(v) && v >= 0 && v <= 100000 ? v : 0);
  function aiAnswers(raw) {
    const ignored = [];
    if (raw == null) return { value: {}, ignored };
    if (!isObj(raw)) return { value: {}, ignored: ['The kept AI answers were not readable, so they were ignored.'] };
    const value = {};
    let bad = 0;
    for (const [key, e] of Object.entries(raw).slice(0, ANSWER_LIMIT * 4)) {
      const ok =
        key.length <= 400 &&
        isObj(e) &&
        FEEDBACK_ENGINES.includes(e.engine) &&
        e.engine !== 'chat' &&
        Number.isInteger(e.tabId) &&
        typeof e.at === 'number' &&
        isFinite(e.at) &&
        e.at > 0 &&
        answerOk(e.answer) &&
        (e.raw === undefined || text(e.raw, 20000));
      if (!ok) {
        bad++;
        continue;
      }
      value[key] = { engine: e.engine, tabId: e.tabId, at: e.at, answer: e.answer, ms: count(e.ms), masked: count(e.masked), trimmed: e.trimmed === true, rounds: Math.min(count(e.rounds), 2) };
      if (e.raw !== undefined) value[key].raw = e.raw;
    }
    // Newest first, within the limit.
    const keys = Object.keys(value).sort((a, b) => value[b].at - value[a].at);
    for (const k of keys.slice(ANSWER_LIMIT)) delete value[k];
    if (bad) ignored.push('Kept AI answers: ' + bad + (bad === 1 ? ' was' : ' were') + ' not valid and left out.');
    return { value, ignored };
  }

  /* ---------- Workspace records (IndexedDB) ---------- */

  const MAX_ITEM_CHARS = 25 * 1000 * 1000; // about the size of a very large saved report

  // Counts characters in strings of a value, stopping once `limit` is passed. No JSON.stringify, so a
  // huge record is not copied just to measure it. An object that refers to itself is counted once.
  function weight(v, limit) {
    let n = 0;
    const stack = [v];
    let steps = 0;
    const seen = new Set();
    while (stack.length && n <= limit && steps++ < 2000000) {
      const x = stack.pop();
      if (typeof x === 'string') n += x.length;
      else if (x && typeof x === 'object') {
        if (x instanceof Uint8Array || x instanceof ArrayBuffer) n += x.byteLength || x.length || 0;
        else if (!seen.has(x)) {
          seen.add(x);
          for (const k of Object.keys(x)) stack.push(x[k]);
        }
      } else n += 8;
    }
    return n;
  }

  // One saved item, or a note about why it is left out. Sealed items keep their stored shape.
  function item(rec) {
    if (!isObj(rec)) return { ok: false, why: 'not a record' };
    if (!text(rec.id, 200) || !rec.id) return { ok: false, why: 'it has no usable id' };
    if (!text(rec.project, 200)) return { ok: false, why: 'it does not belong to a project' };
    if (weight(rec, MAX_ITEM_CHARS) > MAX_ITEM_CHARS) return { ok: false, large: true, why: 'it is larger than ' + Math.round(MAX_ITEM_CHARS / 1e6) + ' MB' };
    const out = { ...rec };
    if (!text(out.kind, 40) || !out.kind) out.kind = 'other';
    if (!text(out.title, 500)) out.title = typeof out.title === 'string' ? out.title.slice(0, 500) : 'Untitled';
    if (typeof out.created !== 'number' || !isFinite(out.created)) out.created = 0;
    return { ok: true, item: out };
  }

  function project(rec) {
    if (!isObj(rec) || !text(rec.id, 200) || !rec.id) return { ok: false, why: 'it has no usable id' };
    const out = { ...rec };
    if (!text(out.name, 200) || !out.name) out.name = typeof out.name === 'string' && out.name ? out.name.slice(0, 200) : 'Untitled project';
    if (typeof out.created !== 'number' || !isFinite(out.created)) out.created = 0;
    return { ok: true, item: out };
  }

  // Filters a list with item() or project(). Returns { value, ignored: [text], large }, large: what was left out
  // for its size alone, as [{ id, sealed }].
  function records(list, check, what) {
    const ignored = [];
    if (!Array.isArray(list)) return { value: [], ignored: ['The saved ' + what + ' were not a list, so they were ignored.'], large: [] };
    const value = [];
    const large = [];
    let skipped = 0;
    const reasons = new Set();
    for (const rec of list) {
      const r = check(rec);
      if (r.ok) value.push(r.item);
      else {
        skipped++;
        reasons.add(r.why);
        if (r.large) large.push({ id: rec.id, sealed: !!rec.sealed });
      }
    }
    if (skipped) ignored.push('Workspace: ' + skipped + ' saved ' + what + ' left out (' + [...reasons].slice(0, 3).join('; ') + ').');
    return { value, ignored, large };
  }

  /* ---------- Builder sections saved to the Workspace ---------- */
  // The payload of a Workspace item of kind 'builder'. The tree and the CSS are checked again by
  // DFBuildTree when the section is put on a page; this only makes sure the shape is right and the
  // sizes are bounded, so a damaged or edited record is refused with a reason instead of half working.
  const STYLE_NAME = /^(--dfb-(bg|text|muted|accent|radius)|padding-(block|inline)|text-align)$/;
  function builderSection(p) {
    if (!isObj(p)) return { ok: false, why: 'it is not a saved section' };
    if (p.version !== 1) return { ok: false, why: 'it was saved by a version this one does not know' };
    if (!text(p.kind, 31) || !/^[a-z][a-z0-9-]{0,30}$/.test(p.kind)) return { ok: false, why: 'its section name is not usable' };
    if (!['css', 'tw'].includes(p.mode)) return { ok: false, why: 'it does not say how it was styled' };
    if (!isObj(p.tree) || typeof p.tree.t !== 'string') return { ok: false, why: 'it has no element' };
    if (weight(p.tree, 400000) > 400000) return { ok: false, why: 'it is too large' };
    const out = { version: 1, kind: p.kind, mode: p.mode, tree: p.tree, name: text(p.name, 60) && p.name ? p.name : p.kind, extraCss: '', style: {}, vars: {} };
    if (p.mode === 'css') {
      if (p.extraCss !== undefined && !text(p.extraCss, 20000)) return { ok: false, why: 'its extra CSS is not usable' };
      out.extraCss = p.extraCss || '';
      for (const [k, v] of isObj(p.style) ? Object.entries(p.style).slice(0, 20) : []) if (STYLE_NAME.test(k) && text(v, 40)) out.style[k] = v;
      for (const [k, v] of isObj(p.vars) ? Object.entries(p.vars).slice(0, 40) : []) if (/^--dfb-[a-z-]{1,30}$/.test(k) && text(v, 200)) out.vars[k] = v;
    }
    return { ok: true, value: out };
  }

  /* ---------- sets of files from the Sources tab, saved to the Workspace ---------- */
  // The payload of a Workspace item of kind 'sources': see lib/sourcesave.js. raw has a character for each byte.
  const MAX_SET_FILES = 50000;
  const decodes = (name) => {
    try {
      return !!new TextDecoder(name);
    } catch (_) {
      return false;
    }
  };
  function sourceSet(p) {
    if (!isObj(p)) return { ok: false, why: 'it is not a saved set of files' };
    if (p.version !== 1) return { ok: false, why: 'it was saved by a version this one does not know' };
    if (!text(p.host, 300) || !text(p.what, 1000) || !text(p.readme, 1000000)) return { ok: false, why: 'it does not say where its files are from' };
    if (!Array.isArray(p.files) || !p.files.length || p.files.length > MAX_SET_FILES) return { ok: false, why: 'its list of files is not usable' };
    const files = [];
    for (const f of p.files) {
      const named = isObj(f) && text(f.path, 4000) && f.path;
      const raw = named && f.text === undefined && typeof f.raw === 'string' && text(f.charset, 40) && decodes(f.charset) && !/[^\0-\xff]/.test(f.raw);
      if (!named || !(raw || typeof f.text === 'string')) return { ok: false, why: 'one of its files is not usable' };
      files.push({ path: f.path, lang: ['js', 'json', 'css', 'scss', 'html'].includes(f.lang) ? f.lang : null, ...(raw ? { raw: f.raw, charset: f.charset } : { text: f.text }) });
    }
    return { ok: true, value: { version: 1, host: p.host, what: p.what, readme: p.readme, files } };
  }

  /* ---------- Page Compare snapshots (chrome.storage.session) ---------- */
  // A snapshot is rebuilt field by field: only the fields Page Compare reads, each with a size limit,
  // so a damaged or edited record cannot make the panel slow or show something unexpected.
  const strList = (v, max, len) => (Array.isArray(v) ? v.filter((x) => text(x, len)).slice(0, max) : []);
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
  const urlList = (v) => ({ list: strList(isObj(v) ? v.list : null, 600, 4000), over: int(isObj(v) ? v.over : 0, 0, 1e7) || 0 });
  const strMap = (v, max, len) => {
    const out = {};
    if (isObj(v)) for (const [k, x] of Object.entries(v).slice(0, max)) if (k !== '__proto__' && k.length <= 200 && text(x, len)) out[k] = x;
    return out;
  };
  const PERF_KEYS = ['ttfb', 'fcp', 'lcp', 'cls', 'domContentLoaded', 'load', 'tbt', 'requests', 'transfer', 'elements', 'pageHeight'];
  const TOKEN_LISTS = ['colors', 'families', 'sizes', 'weights', 'lineHeights', 'spacing', 'radii', 'shadows'];
  function compareSnapshot(s) {
    if (!isObj(s) || !text(s.url, 4000) || !isObj(s.dom) || typeof s.takenAt !== 'string' || Number.isNaN(Date.parse(s.takenAt))) return null;
    const d = s.dom;
    const tags = {};
    if (isObj(d.tags)) for (const [k, n] of Object.entries(d.tags).slice(0, 400)) if (/^[a-z][a-z0-9-]{0,60}$/.test(k) && int(n, 0, 1e7) !== undefined) tags[k] = n;
    const vp = isObj(s.viewport) ? s.viewport : {};
    const perf = {};
    for (const k of PERF_KEYS) perf[k] = num(isObj(s.perf) ? s.perf[k] : null);
    let tokens = null;
    if (isObj(s.tokens)) {
      tokens = { variables: strMap(s.tokens.variables, 500, 400) };
      for (const k of TOKEN_LISTS) tokens[k] = strList(s.tokens[k], 60, 400);
    }
    return {
      url: s.url,
      title: text(s.title, 300) ? s.title : '',
      lang: text(s.lang, 40) ? s.lang : '',
      takenAt: s.takenAt,
      viewport: { width: int(vp.width, 0, 100000) || 0, height: int(vp.height, 0, 100000) || 0, dpr: num(vp.dpr) || 1 },
      pageHeight: int(s.pageHeight, 0, 1e8) || 0,
      meta: strMap(s.meta, 10, 300),
      dom: {
        elements: int(d.elements, 0, 1e8) || 0,
        tags,
        headings: (Array.isArray(d.headings) ? d.headings : []).filter((x) => isObj(x) && int(x.level, 1, 6) !== undefined && text(x.text, 200)).slice(0, 200).map((x) => ({ level: x.level, text: x.text })),
        text: strList(d.text, 2000, 200),
        textOver: int(d.textOver, 0, 1e8) || 0,
        links: urlList(d.links),
        images: urlList(d.images),
        scripts: urlList(d.scripts),
        stylesheets: urlList(d.stylesheets),
        inlineScripts: int(d.inlineScripts, 0, 1e7) || 0,
        forms: int(d.forms, 0, 1e7) || 0,
        fields: int(d.fields, 0, 1e7) || 0,
      },
      styles: (Array.isArray(s.styles) ? s.styles : []).filter((x) => isObj(x) && text(x.key, 200)).slice(0, 200).map((x) => ({ key: x.key, style: strMap(x.style, 40, 400) })),
      tokens,
      perf,
      resources: isObj(s.resources) ? { count: int(s.resources.count, 0, 1e7) || 0, transfer: num(s.resources.transfer) || 0, byType: {} } : { count: 0, transfer: 0, byType: {} },
      stopped: s.stopped === true,
    };
  }
  const SHOT = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;
  // {A, B, shots: {A, B}}. A screenshot is kept only as a PNG data address of at most 8 MB.
  function pageCompare(raw) {
    const ignored = [];
    const value = { A: null, B: null, shots: {} };
    if (raw == null) return { value, ignored };
    if (!isObj(raw)) return { value, ignored: ['The kept Page Compare snapshots were not usable and were left out.'] };
    for (const w of ['A', 'B']) {
      if (raw[w] == null) continue;
      value[w] = compareSnapshot(raw[w]);
      if (!value[w]) ignored.push('Kept snapshot ' + w + ' was not usable and was left out.');
      const shot = isObj(raw.shots) ? raw.shots[w] : null;
      if (value[w] && typeof shot === 'string') {
        if (shot.length <= 8 * 1024 * 1024 && SHOT.test(shot)) value.shots[w] = shot;
        else ignored.push('The screenshot of snapshot ' + w + ' was not usable and was left out.');
      }
    }
    return { value, ignored };
  }

  // A snapshot file saved from the Compare tab: { format, version, snapshot, screenshot }. The file may
  // have been edited or come from someone else, so it gets the same field-by-field rebuild.
  function snapshotFile(raw) {
    const ignored = [];
    if (!isObj(raw) || raw.format !== 'devforge-page-snapshot') return { error: 'It is not a DevForge snapshot file.', ignored };
    if (raw.version !== 1) return { error: 'It was saved by a version of DevForge this one does not know.', ignored };
    const snapshot = compareSnapshot(raw.snapshot);
    if (!snapshot) return { error: 'The snapshot in it is damaged or incomplete.', ignored };
    let screenshot = null;
    if (raw.screenshot != null) {
      if (typeof raw.screenshot === 'string' && raw.screenshot.length <= 8 * 1024 * 1024 && SHOT.test(raw.screenshot)) screenshot = raw.screenshot;
      else ignored.push('The screenshot in the file was not usable and was left out.');
    }
    return { value: { snapshot, screenshot }, ignored };
  }

  /* ---------- settings file (Settings → Back up settings) ---------- */

  // What a settings file carries. lastTab, seenWelcome and onboarded describe this one install, so a
  // file loaded on another computer leaves them alone.
  const FILE_KEYS = Object.keys(SETTING_RULES).filter((k) => !['lastTab', 'seenWelcome', 'onboarded'].includes(k));
  const SETTINGS_FORMAT = 'devforge-settings';

  function makeSettingsFile(current, ruleList, savedBy, savedAt) {
    const out = { format: SETTINGS_FORMAT, version: 1, savedBy: String(savedBy), savedAt: String(savedAt), settings: {} };
    for (const k of FILE_KEYS) if (current && hasOwn(current, k)) out.settings[k] = current[k];
    if (ruleList) out.rules = ruleList;
    return out;
  }

  // raw: the parsed file. Returns { value: { settings, rules (null when the file has none), savedBy,
  // savedAt }, ignored } or { error, ignored }. Only settings the file names are returned, each checked
  // by the same rule as a saved setting.
  function settingsFile(raw) {
    const ignored = [];
    if (!isObj(raw) || raw.format !== SETTINGS_FORMAT) return { error: 'It is not a DevForge settings file.', ignored };
    if (raw.version !== 1) return { error: 'It was saved by a version of DevForge this one does not know.', ignored };
    if (!isObj(raw.settings)) return { error: 'The settings in it are missing or damaged.', ignored };
    const settingsOut = {};
    const unknown = [];
    for (const key of Object.keys(raw.settings)) {
      if (!FILE_KEYS.includes(key)) {
        unknown.push(short(key));
        continue;
      }
      const clean = SETTING_RULES[key](raw.settings[key]);
      if (clean === undefined) ignored.push(key + ': the value in the file is not valid; your current one is kept.');
      else settingsOut[key] = clean;
    }
    if (unknown.length) ignored.push(unknown.length + ' unknown setting' + (unknown.length === 1 ? '' : 's') + ' left out (' + unknown.slice(0, 5).join(', ') + (unknown.length > 5 ? ', …' : '') + ').');
    let ruleList = null;
    if (hasOwn(raw, 'rules')) {
      const r = rules(raw.rules);
      ruleList = r.value;
      ignored.push(...r.ignored);
    }
    const savedBy = text(raw.savedBy, 20) && /^[0-9.]+$/.test(raw.savedBy) ? raw.savedBy : null;
    const savedAt = text(raw.savedAt, 40) && !Number.isNaN(Date.parse(raw.savedAt)) ? raw.savedAt : null;
    return { value: { settings: settingsOut, rules: ruleList, savedBy, savedAt }, ignored };
  }

  return { SETTINGS_VERSION, settings, rules, perfHistory, aiFeedback, aiAnswers, item, project, records, weight, MAX_RULES, siteLog, builderSection, sourceSet, pageCompare, snapshotFile, makeSettingsFile, settingsFile, SETTINGS_FILE_KEYS: FILE_KEYS };
})();
if (typeof module !== 'undefined') module.exports = DFStored;
