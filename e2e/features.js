#!/usr/bin/env node
/*
 * Browser tests for the panel features (security banner and trend, settings, network compare, performance
 * history, colour readability, bundles, prototype, owner mode), run against the real extension in Chromium:
 *   node e2e/features.js
 * Same requirements as e2e/run.js (Playwright, Chromium, CHROME_PATH / PLAYWRIGHT_MODULE).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startFixtures } = require('./fixtures.js');
const { splitReports } = require('./violations.js');
const DFZip = require('../lib/zip.js');
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
// Evidence text as the answer card shows it: each pair of backticks is drawn as code.
const shownText = (x) => String(x).replace(/`([^`\n]+)`/g, '$1');

function loadPlaywright() {
  for (const id of ['playwright', process.env.PLAYWRIGHT_MODULE, '/opt/node-tools/node_modules/playwright']) {
    if (!id) continue;
    try {
      return require(id);
    } catch (_) {
      /* try the next location */
    }
  }
  throw new Error('Playwright not found. Install it or set PLAYWRIGHT_MODULE.');
}
const { chromium } = loadPlaywright();
const root = path.resolve(__dirname, '..');
const EXT_FILES = ['manifest.json', 'background.js', 'sidepanel.html', 'sidepanel.css', 'agent.js', 'agent', 'lib', 'panel', 'netcap.js', 'netbridge.js', 'sandbox.html', 'sandbox.js', 'icons', 'fonts'];

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log((ok ? '  ok   ' : '  FAIL ') + name + (ok || !detail ? '' : '\n         ' + String(detail).slice(0, 500)));
}

// Waits until f, run in the page, gives a true value. page.waitForFunction cannot do this for an async f:
// it takes the promise as the answer and returns at once. True if f got there before ms ran out.
async function settled(page, f, arg, ms = 10000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await page.evaluate(f, arg)) return true;
    if (Date.now() > end) return false;
    await page.waitForTimeout(100);
  }
}

// Reads the tree of the Sources tab, with every row opened first.
function sourceRows(panel) {
  const rows = (p = panel) =>
    p.evaluate(() => {
      const q = '#src-tree [aria-expanded="false"]';
      for (let r, n = 0; n < 9000 && (r = document.querySelector(q)); n++) r.click();
      const up = [];
      const out = [];
      for (const r of document.querySelectorAll('#src-tree .src-row')) {
        const [name, facts] = [r.querySelector('.src-name'), [...r.querySelectorAll('.src-facts > span')].map((x) => x.textContent)];
        up.length = r.getAttribute('aria-level') - 1;
        up.push(name.textContent + (r.hasAttribute('aria-expanded') ? ' (' + parseInt(facts[0]) + ')' : ''));
        if (!r.classList.contains('src-file')) continue;
        const u = name.title && new URL(name.title);
        out.push({ frame: up[0], group: up[1], file: u ? u.pathname + u.search : name.textContent, type: facts[0], size: facts[1], status: facts[2] || '' });
      }
      return out;
    });
  const has = async (file, p = panel) => (await rows(p)).some((r) => r.file === file);
  const wait = async (file, p = panel, ms = 8000) => {
    for (const end = Date.now() + ms; Date.now() < end; await p.waitForTimeout(100)) if (await has(file, p)) return true;
    return false;
  };
  return { rows, has, wait };
}

// opts.bfcache: Playwright turns the back/forward cache off by default; real Chrome has it on.
async function launch(extDir, profile, opts = {}) {
  const ctx = await chromium.launchPersistentContext(profile, {
    ...(opts.bfcache ? { ignoreDefaultArgs: ['--disable-back-forward-cache'] } : {}),
    headless: false,
    executablePath: process.env.CHROME_PATH || chromium.executablePath(),
    args: ['--headless=new', '--no-sandbox', '--host-resolver-rules=MAP example.com 127.0.0.1', '--disable-extensions-except=' + extDir, '--load-extension=' + extDir],
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  return { ctx, sw, id: sw.url().split('/')[2] };
}

// parsesPageMarkup: this session parses page markup in the panel, as the feature requires (see violations.js).
async function openPanel(env, targetUrl, opts = {}) {
  const target = await env.ctx.newPage();
  await target.goto(targetUrl);
  const pattern = targetUrl.replace(/[?#].*$/, '').replace(/\/$/, '') + '/*';
  let tabId;
  for (let i = 0; i < 40 && tabId == null; i++) {
    // The newest matching tab that still exists (a tab closed a moment ago can linger in the list).
    tabId = await env.sw.evaluate(async (p) => {
      for (const t of (await chrome.tabs.query({ url: p })).sort((a, b) => b.id - a.id)) {
        if (await chrome.tabs.get(t.id).then(() => true, () => false)) return t.id;
      }
      return undefined;
    }, pattern);
    if (tabId == null) await new Promise((r) => setTimeout(r, 150));
  }
  const panel = await env.ctx.newPage();
  // Trusted Types: the panel's CSP refuses plain strings at HTML sinks. Record every refusal.
  await panel.addInitScript(() => {
    window.__ttv = [];
    // Keep where each refusal came from, so a failure in CI says which code caused it.
    document.addEventListener('securitypolicyviolation', (e) =>
      window.__ttv.push(e.violatedDirective + ' ' + (e.sample || '') + ' [' + (e.sourceFile || 'no source') + ':' + e.lineNumber + ':' + e.columnNumber + ' blocked=' + e.blockedURI + ']')
    );
  });
  // A stand-in for a browser API the test needs (the fake Chrome model); never part of the extension.
  if (opts.initScript) await panel.addInitScript(opts.initScript);
  const errors = [];
  panel.on('pageerror', (e) => errors.push(e.message));
  await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
  await panel.evaluate((id) => {
    chrome.tabs.query = async () => [await chrome.tabs.get(id)];
  }, tabId);
  const close = panel.close.bind(panel);
  panel.close = async () => {
    const ttv = await panel.evaluate(() => window.__ttv || []).catch(() => []);
    const failing = opts.parsesPageMarkup ? splitReports(ttv).other : ttv;
    check('no Trusted Types violation in this panel session', failing.length === 0, plural(failing.length, 'refusal') + ', first 5: ' + failing.slice(0, 5).join(' | '));
    await close();
    await target.close();
  };
  return { target, panel, tabId, errors };
}

// As a real side panel sees it: the last focused window is whichever window was used last, while the
// panel's own window holds the tab it was opened on.
async function followFront(panel, tabId) {
  const self = await panel.evaluate(async () => (await chrome.tabs.getCurrent()).id);
  await panel.evaluate(
    ({ id, self }) => {
      // In this test every page shares one window. While the panel page itself is in front there, the tab
      // the panel works on stands for the one in front, as it would beside a real side panel.
      const front = async (w) => {
        const t = w.tabs.find((x) => x.active);
        return t && t.id === self ? [await chrome.tabs.get(id)] : t ? [t] : [];
      };
      chrome.tabs.query = async (q) => (q && q.lastFocusedWindow ? front(await chrome.windows.getLastFocused({ populate: true })) : q && q.windowId != null ? front(await chrome.windows.get(q.windowId, { populate: true })) : [await chrome.tabs.get(id)]);
    },
    { id: tabId, self }
  );
}

// The weak fixture site holds fake credentials, so an export of its code opens the Secrets check.
// These tests are about what the export contains, so they choose "Keep".
async function keepIfAsked(panel) {
  try {
    await panel.waitForSelector('.guard-dialog', { timeout: 10000 });
    await panel.click('#guard-keep');
    return true;
  } catch (_) {
    return false;
  }
}

async function runScan(panel, level = 'passive') {
  await panel.evaluate(() => {
    SEC.view = 'setup';
    SEC.report = null;
    show('security');
  });
  await panel.waitForSelector('#sec-lv-' + level);
  await panel.check('#sec-lv-' + level);
  await panel.click('button:has-text("Start scan")');
  await panel.waitForSelector('.sec-banner', { timeout: 120000 });
  return panel.evaluate(() => SEC.report);
}

const run = (name) => !process.env.ONLY || process.env.ONLY.split(',').includes(name);

async function main() {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-e2e411-'));
  const fx = await startFixtures();
  const vuln = `http://127.0.0.1:${fx.vuln.port}/`;
  const extDir = path.join(scratch, 'ext');
  fs.mkdirSync(extDir, { recursive: true });
  for (const f of EXT_FILES) fs.cpSync(path.join(root, f), path.join(extDir, f), { recursive: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
  check('manifest requests all-sites access as a required permission, and not the debugger permission', (manifest.host_permissions || []).includes('<all_urls>') && !(manifest.permissions || []).includes('debugger') && manifest.version === require('../package.json').version);
  const env = await launch(extDir, path.join(scratch, 'profile'));
  try {
    /* ---------- tabs ---------- */
    console.log('\nPanel');
    if (run('Panel')) {
      const { panel, errors } = await openPanel(env, vuln);
      const tabs = await panel.evaluate(() => DF.tabs.map((t) => t.id));
      for (const t of tabs) {
        await panel.evaluate((id) => show(id), t);
        await panel.waitForTimeout(150);
      }
      check('all ' + tabs.length + ' tabs render without page errors (including Prototype)', errors.length === 0 && tabs.includes('proto'), errors.join(' | '));
      check('visiting every tab causes no Trusted Types violation', (await panel.evaluate(() => window.__ttv)).length === 0);
      // Prove the listener and the policy work: a plain string at an HTML sink must be refused and recorded.
      const refused = await panel.evaluate(() => {
        try {
          document.createElement('div').innerHTML = '<b>x</b>';
          return false;
        } catch (e) {
          return e instanceof TypeError;
        }
      });
      check('a plain string at innerHTML is refused and recorded (the policy is enforced)', refused && (await panel.evaluate(() => window.__ttv)).length === 1);
      await panel.evaluate(() => (window.__ttv.length = 0));
      check('a policy with any other name cannot be created', await panel.evaluate(() => {
        try {
          trustedTypes.createPolicy('other', { createHTML: (s) => s });
          return false;
        } catch (_) {
          return true;
        }
      }));
      await panel.evaluate(() => (window.__ttv.length = 0));
      await panel.close();
    }

    /* ---------- guide ---------- */
    console.log('\nGuide');
    if (run('Guide')) {
      const { panel, errors } = await openPanel(env, vuln);
      await panel.evaluate(() => show('guide'));
      await panel.waitForSelector('.guide');
      const missing = await panel.evaluate(() => DF.tabs.map((t) => t.id).filter((id) => !document.getElementById('guide-tab-' + id)));
      check('the Guide has a card for every tab', missing.length === 0, missing.join(', '));
      check('the Guide tab sits right after Home', (await panel.evaluate(() => DF.tabs.map((t) => t.id).slice(0, 2).join(','))) === 'home,guide');
      await panel.evaluate(() => document.getElementById('guide-tab-network').querySelector('summary').click());
      check('opening a card shows its three steps', (await panel.locator('#guide-tab-network ol li').count()) === 3);
      // Each card shows an arrow, turned down when open, and each part heading keeps a gap above it.
      const look = await panel.evaluate(() => {
        const arrow = (d) => { const c = getComputedStyle(d.querySelector('summary'), '::before'); return { w: parseFloat(c.borderLeftWidth), t: c.transform }; };
        const shut = arrow(document.querySelector('.guide details.guide-card:not([open])'));
        const open = arrow(document.getElementById('guide-tab-network'));
        const gaps = [...document.querySelectorAll('.guide > h2')].slice(1).map((h) => Math.round(h.getBoundingClientRect().top - h.previousElementSibling.getBoundingClientRect().bottom));
        return { shut, open, gaps };
      });
      check('every Guide card shows an arrow that turns when it opens', look.shut.w >= 4 && look.shut.t === 'none' && look.open.w >= 4 && look.open.t !== 'none', JSON.stringify(look));
      check('each part of the Guide has a gap above its heading', look.gaps.length === 5 && look.gaps.every((g) => g >= 12), JSON.stringify(look.gaps));
      await panel.locator('#guide-tab-security summary').click();
      await panel.locator('#guide-tab-security button', { hasText: 'Open Security' }).click();
      check('the Open button on a card switches to that tab', (await panel.evaluate(() => DF.state.tab)) === 'security');
      check('the Guide shows no page errors', errors.length === 0, errors.join(' | '));
      await panel.close();
    }

    /* ---------- fuzz: hostile pages through the agent and the Site rewrite ---------- */
    console.log('\nFuzz: hostile page content');
    if (run('Fuzz')) {
      const gen = require('./fuzzgen.js');
      const seed = gen.seedFromEnv(20260511) + 99;
      const rounds = gen.roundsFromEnv(60);
      const r = gen.rng(seed);
      // The clean single-page app sends a CSP that blocks inline handlers, so the hostile markup
      // cannot run in the target page while the agent reads it.
      const { panel, target, errors } = await openPanel(env, `http://127.0.0.1:${fx.spa.port}/`, { parsesPageMarkup: true });
      target.on('dialog', (d) => d.dismiss());
      await panel.evaluate(() => call('ping'));
      const broken = [];
      for (let i = 0; i < rounds; i++) {
        const markup = gen.hostileHtml(r, 14);
        await target.evaluate((m) => {
          const box = document.createElement('div');
          box.id = 'fz';
          box.innerHTML = m;
          document.body.replaceChildren(box);
        }, markup);
        const dom = await panel.evaluate(() => call('fullDom', false));
        // Read what the saved file would become when opened in a browser with scripting on. A div
        // in the target page parses with scripting on (a template or DOMParser document would not,
        // and would read <noscript> text as markup). The page's CSP stops inline handlers running.
        const found = await target.evaluate((saved) => {
          const t = document.createElement('div');
          t.innerHTML = saved;
          // eslint-disable-next-line no-control-regex -- the URL parser skips these leading characters
          const deadly = (v) => /^(javascript|vbscript|data:text\/html)/i.test(String(v).replace(/[\t\n\r]/g, '').replace(/^[\u0000- ]+/, ''));
          const urlAttrs = /^(href|src|action|formaction|xlink:href|data|poster|ping|background|cite|longdesc|manifest)$/i;
          const bad = [];
          for (const el of t.querySelectorAll('*')) {
            if (/^(script|object|embed)$/i.test(el.localName)) bad.push('element ' + el.localName);
            if (el.localName === 'meta' && /refresh/i.test(el.getAttribute('http-equiv') || '')) bad.push('meta refresh');
            for (const a of el.attributes) {
              if (/^on/i.test(a.name)) bad.push('attribute ' + a.name);
              if (/^srcdoc$/i.test(a.name)) bad.push('srcdoc');
              if (urlAttrs.test(a.name) && deadly(a.value)) bad.push(a.name + '=' + a.value.slice(0, 30));
            }
          }
          return bad;
        }, dom);
        if (found.length) broken.push({ i, found: found.slice(0, 3), markup: markup.slice(0, 200) });
      }
      check('the saved page has no script, handler or javascript: address after ' + rounds + ' hostile pages (seed ' + seed + ')', broken.length === 0, JSON.stringify(broken.slice(0, 2)));

      // Site rewrite with nothing to rewrite must change nothing but the <base> tags.
      const rewrite = await panel.evaluate(
        ({ docs }) => {
          const parse = (s) => new DOMParser().parseFromString(DFTrusted.html(s), 'text/html');
          const bad = [];
          for (const markup of docs) {
            const out = DFSite.rewriteHtml(markup, 'https://a.example/', 'index.html', new Map());
            const before = parse(markup);
            before.querySelectorAll('base').forEach((b) => b.remove());
            if ('<!DOCTYPE html>\n' + before.documentElement.outerHTML !== out.html || out.rewritten !== 0) bad.push(markup.slice(0, 120));
          }
          return bad;
        },
        { docs: Array.from({ length: rounds }, () => gen.hostileHtml(r, 14)) }
      );
      check('the Site rewrite changes nothing but <base> when no address is saved (seed ' + seed + ')', rewrite.length === 0, JSON.stringify(rewrite.slice(0, 2)));

      const flat = await panel.evaluate(() => DFSite.rewriteHtml('<math><style><mi>keep</mi></style></math><style>a{b:red}</style>', 'https://a.example/', 'index.html', new Map()).html);
      check('a <style> inside <math> keeps its child elements', /<style><mi>keep<\/mi><\/style>/.test(flat) && /<style>a\{b:red\}<\/style>/.test(flat), flat);

      // A stylesheet-sized hostile style attribute must not stall the agent's address scan.
      await target.evaluate((css) => {
        const box = document.createElement('div');
        box.id = 'fz';
        box.setAttribute('style', css);
        document.body.replaceChildren(box);
      }, 'url('.repeat(40000) + ' '.repeat(60000));
      const t0 = Date.now();
      await panel.evaluate(() => call('resourceMap'));
      const spent = Date.now() - t0;
      check('a 300 KB hostile style attribute does not stall the resource scan (' + spent + ' ms)', spent < 8000);
      check('no page errors during fuzzing', errors.length === 0, errors.join(' | '));
      await panel.close();
    }

    /* ---------- known problems from 4.2: names that shadow built-ins, the bridge id, pick mode ---------- */
    console.log('\nPage agent against hostile names');
    if (run('Clobber')) {
      const { CLOBBER_NAMES } = require('./fixtures.js');
      const demoBase = `http://127.0.0.1:${fx.demo.port}/demo/`;
      const { panel, target, errors } = await openPanel(env, demoBase + 'clobber');
      const readers = ['pageInfo', 'scriptsInfo', 'accessibilityAudit', 'securityAudit', 'performanceAudit', 'responsiveReport', 'resourceMap', 'siteResources', 'contrastScan'];
      const out = await panel.evaluate(async (names) => {
        const res = {};
        for (const n of names) {
          try {
            await call(n);
            res[n] = 'ok';
          } catch (e) {
            res[n] = e.message.slice(0, 120);
          }
        }
        res.fullDom = await call('fullDom', false).then((s) => (typeof s === 'string' && s.includes('f1') ? 'ok' : 'wrong'), (e) => e.message.slice(0, 120));
        res.forms = await call('extractData', 'forms').then((f) => f, (e) => 'ERR ' + e.message.slice(0, 120));
        res.secFacts = await call('secFacts').then((f) => f, (e) => 'ERR ' + e.message.slice(0, 120));
        return res;
      }, readers);
      check('every page-reading call works on a page whose names shadow built-ins', readers.every((n) => out[n] === 'ok') && out.fullDom === 'ok', JSON.stringify(out, null, 0).slice(0, 700));
      const f1 = Array.isArray(out.forms) ? out.forms.find((f) => /submit/.test(f.action || '')) : null;
      check('the form read still has its real action, method and all of its fields', !!f1 && f1.action === '/submit' && f1.method === 'post' && f1.fields.length === CLOBBER_NAMES.length + 2, JSON.stringify(f1 || out.forms).slice(0, 300));
      const facts = out.secFacts && out.secFacts.forms ? out.secFacts.forms.find((f) => /submit/.test(f.action)) : null;
      check('the Security facts for that form are right (password, file upload, POST)', !!facts && facts.hasPassword === true && facts.hasFile === true && facts.method === 'post', JSON.stringify(out.secFacts && out.secFacts.forms).slice(0, 300));
      const info = await panel.evaluate(() => call('selectBySelector', '#f1').then((d) => d.form || d, (e) => 'ERR ' + e.message));
      check('selecting the form reports its action, method and field count', info && info.form && info.form.action === '/submit' && info.form.method === 'post' && info.form.fields === CLOBBER_NAMES.length + 2, JSON.stringify(info).slice(0, 300));

      // The same calls on the form itself, next to the same calls on a plain paragraph. Anything that
      // fails on the form but not on the paragraph is a read the page managed to break.
      const onElement = (sel) =>
        panel.evaluate(async (s) => {
          const res = {};
          const d = await call('selectBySelector', s).catch((e) => ({ err: e.message }));
          if (!d || !d.h) return { select: (d && d.err) || 'no handle' };
          for (const [name, ...args] of [['children'], ['relative', 'parent'], ['css'], ['computedAll'], ['elementFacts'], ['collectComponent'], ['highlight'], ['clearHighlight'], ['xray', true], ['xray', false]]) {
            res[name] = await call(name, d.h, ...args).then(() => 'ok', (e) => e.message.slice(0, 100));
          }
          return res;
        }, sel);
      await panel.evaluate(() => document.getElementById('df-note') || 0);
      const control = await onElement('title');
      const formRes = await onElement('#f1');
      const differs = Object.keys(formRes).filter((k) => formRes[k] !== control[k] && formRes[k] !== 'ok');
      check('reads of the selected form fail no more often than reads of a plain element', differs.length === 0, JSON.stringify({ differs, formRes }).slice(0, 500));

      const scripts = await panel.evaluate(() => call('scriptsInfo'));
      check('an inline script with the id __df_bridge is listed like any other script', JSON.stringify(scripts).includes('__hiddenByName'));
      const res2 = await panel.evaluate(() => call('siteResources'));
      check('and it is in the site resources that the Site and Export downloads use', JSON.stringify(res2).includes('__hiddenByName'));
      check('no page errors on the clobbered page', errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- pick mode must not outlive the panel ---------- */
    console.log('\nPick mode and the panel');
    if (run('PickMode')) {
      const { panel, target, tabId } = await openPanel(env, vuln);
      const picking = () =>
        env.sw.evaluate(async (id) => {
          const r = await chrome.scripting.executeScript({ target: { tabId: id }, world: 'ISOLATED', func: () => !!(window.__DF && window.__DF.kit.state.picking) });
          return r[0].result;
        }, tabId);
      await panel.evaluate(() => call('startPick'));
      check('pick mode is on after Pick is pressed', (await picking()) === true);
      await panel.waitForTimeout(1500);
      check('it stays on while the panel is open', (await picking()) === true);
      // Leaving the page is what closing a side panel does to the panel's own context.
      await panel.goto('about:blank');
      let off = false;
      for (let i = 0; i < 30 && !off; i++) {
        await new Promise((r) => setTimeout(r, 200));
        off = (await picking()) === false;
      }
      check('pick mode ends by itself when the panel closes', off);
      await target.close();
      await panel.close().catch(() => {});

      // Pressing Esc and picking an element still end it, and leave no port behind.
      const second = await openPanel(env, vuln);
      await second.panel.evaluate(() => call('startPick'));
      await second.panel.evaluate(() => call('stopPick'));
      check('stopPick still turns it off while the panel stays open', (await env.sw.evaluate(async (id) => (await chrome.scripting.executeScript({ target: { tabId: id }, world: 'ISOLATED', func: () => !!window.__DF.kit.state.picking }))[0].result, second.tabId)) === false);
      await second.target.close();
      await second.panel.close().catch(() => {});
    }

    /* ---------- stored data: damaged, old and oversized ---------- */
    console.log('\nStored data: damaged, old and oversized');
    if (run('Stored')) {
      const keys = ['settings', 'netRules', 'perfHistory'];
      const before = await env.sw.evaluate((k) => chrome.storage.local.get(k), keys);
      const putStored = (data) => env.sw.evaluate((d) => chrome.storage.local.set(d), data);
      const goodRule = { match: '/api/ok', regex: false, method: '*', kinds: 'any', action: 'block' };
      try {
        // 1. Damaged values everywhere.
        await putStored({
          settings: { theme: 'neon', shortcuts: 'Ctrl+K', siteAllowlist: 5, scanRetention: -9, schemaVersion: 'x', extra: { a: 1 } },
          netRules: [goodRule, null, { action: 'explode' }, { action: 'mock', match: '/x', status: 12 }],
          perfHistory: { bad: 1, ['k' + 'a'.repeat(24)]: ['x', { t: 5, lcp: 'slow' }, { t: 1700000000000, lcp: 900 }] },
        });
        const { panel, errors } = await openPanel(env, vuln);
        await panel.waitForSelector('#tabs button');
        check('the panel opens with damaged saved settings and uses defaults', (await panel.evaluate(() => DF.state.settings.theme + '|' + Array.isArray(DF.state.settings.siteAllowlist) + '|' + DF.state.settings.scanRetention)) === 'system|true|20');
        await panel.evaluate(() => show('network'));
        await panel.waitForTimeout(400);
        check('only the one usable interception rule is loaded', (await panel.evaluate(() => net.rules.length)) === 1);
        await panel.evaluate(() => show('perf'));
        await panel.waitForTimeout(400);
        await panel.evaluate(() => show('settings'));
        await panel.waitForSelector('#stored-ignored');
        const notes = await panel.locator('#stored-ignored li').allInnerTexts();
        check('Settings, Stored data names what was ignored, for settings and for rules', notes.some((n) => /^theme:/.test(n)) && notes.some((n) => /^shortcuts:/.test(n)) && notes.some((n) => /Interception rule \d+:/.test(n)), notes.join(' | '));
        check('the notes carry no raw saved value', !notes.join(' ').includes('neon'));
        for (const id of await panel.evaluate(() => DF.tabs.map((x) => x.id))) {
          await panel.evaluate((x) => show(x), id);
          await panel.waitForTimeout(80);
        }
        check('every tab still renders without page errors', errors.length === 0, errors.join(' | '));

        // 2. Damaged and oversized Workspace records, written straight into IndexedDB.
        const ws = await panel.evaluate(async () => {
          const p = await DFStore.createProject('Keep me');
          await DFStore.saveItem({ project: p.id, kind: 'data', title: 'Good item', payload: { a: 1 } });
          await DFStore.putRaw({ id: 'no-project', kind: 'data', title: 'x' });
          await DFStore.putRaw({ id: 'bad-kind', project: p.id, kind: 99, title: { a: 1 }, created: 'never' });
          await DFStore.putRaw({ id: 'huge', project: p.id, kind: 'screenshot', title: 'Huge', payload: { data: 'x'.repeat(26 * 1000 * 1000) } });
          const db = await new Promise((res, rej) => { const r = indexedDB.open('devforge'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
          await new Promise((res, rej) => { const tx = db.transaction('projects', 'readwrite'); tx.objectStore('projects').put({ id: 'p-bad', name: 5 }); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
          db.close();
          DF.state.stored.ignored.length = 0;
          const items = await DFStore.listItems(p.id);
          const projects = await DFStore.listProjects();
          return { titles: items.map((i) => i.title + ':' + i.kind), projects: projects.map((x) => x.name), notes: DF.state.stored.ignored.slice(), pid: p.id };
        });
        check('Workspace lists the good item and repairs the odd one', ws.titles.includes('Good item:data') && ws.titles.some((x) => /:other$/.test(x)), JSON.stringify(ws));
        check('a record without a project and a 26 MB record are left out', ws.titles.length === 2 && ws.notes.some((n) => /left out/.test(n) && /larger than 25 MB/.test(n)), JSON.stringify(ws.notes));
        check('a project with a bad name is shown as Untitled project instead of failing', ws.projects.includes('Untitled project') && ws.projects.includes('Keep me'), JSON.stringify(ws.projects));
        await panel.evaluate(() => show('work'));
        await panel.waitForTimeout(500);
        check('the Workspace tab opens with those records in the database', errors.length === 0, errors.join(' | '));
        await panel.evaluate(async () => {
          await DFStore.deleteProject(DF.state.stored ? (await DFStore.listProjects()).find((x) => x.name === 'Keep me').id : '');
          for (const id of ['no-project', 'bad-kind', 'huge']) await DFStore.deleteItem(id);
          const db = await new Promise((res) => { const r = indexedDB.open('devforge'); r.onsuccess = () => res(r.result); });
          await new Promise((res) => { const tx = db.transaction('projects', 'readwrite'); tx.objectStore('projects').delete('p-bad'); tx.oncomplete = res; });
          db.close();
        });
        await panel.close();

        // 3. Settings written by 4.2.0 (no version field).
        await env.sw.evaluate(() => chrome.storage.local.remove(['perfHistory', 'netRules']));
        await putStored({ settings: { theme: 'dark', lastTab: 'tokens', shortcuts: { pick: 'Ctrl+Shift+U' }, allowAllSites: true } });
        const old = await openPanel(env, vuln);
        await old.panel.waitForSelector('#tabs button');
        await old.panel.waitForTimeout(600);
        const oldState = await old.panel.evaluate(() => DF.state.settings.theme + '|' + DF.state.tab);
        check('4.2.0 settings are read: the theme is kept and the panel opens at Home', oldState === 'dark|home', oldState);
        const saved = await env.sw.evaluate(() => chrome.storage.local.get('settings'));
        check('the migrated settings are saved with the new version and nothing is reported', saved.settings.schemaVersion === 2 && saved.settings.theme === 'dark' && (await old.panel.evaluate(() => DF.state.stored.ignored.length)) === 0, JSON.stringify(saved.settings).slice(0, 200));
        check('no page errors with 4.2.0 settings', old.errors.length === 0, old.errors.join(' | '));
        await old.panel.close();

        // 4. "Open at the last tab", and a tab picked while the panel is still starting.
        await putStored({ settings: { schemaVersion: 2, startTab: 'last', lastTab: 'tokens' } });
        const last = await openPanel(env, vuln);
        await last.panel.waitForSelector('#tabs button');
        await last.panel.waitForTimeout(600);
        check('with "open at the last tab" the panel opens where it was left', (await last.panel.evaluate(() => DF.state.tab)) === 'tokens');
        await last.panel.close();
        await putStored({ settings: { schemaVersion: 2 } });
        const quick = await env.ctx.newPage();
        // Hold start-up on the tab lookup for a second, so the pick below lands while it waits.
        await quick.addInitScript(() => {
          const query = chrome.tabs.query.bind(chrome.tabs);
          chrome.tabs.query = (q) => new Promise((r) => setTimeout(r, 1000)).then(() => query(q));
        });
        await quick.goto(`chrome-extension://${env.id}/sidepanel.html`);
        await quick.evaluate(() => show('perf'));
        await quick.waitForTimeout(2000);
        check('a tab picked during start-up is not replaced by the start tab', (await quick.evaluate(() => DF.state.tab)) === 'perf');
        await quick.close();
      } finally {
        await env.sw.evaluate(async (b) => {
          await chrome.storage.local.remove(['settings', 'netRules', 'perfHistory']);
          await chrome.storage.local.set(b);
        }, before);
      }
    }

    /* ---------- hardening helpers: CSP Report-Only and Subresource Integrity ---------- */
    console.log('\nSecurity: CSP suggestion and Subresource Integrity');
    if (run('Hardening')) {
      const { VENDOR, FAKE } = require('./fixtures.js');
      const nodeCrypto = require('node:crypto');
      const b64 = (alg, s) => nodeCrypto.createHash(alg).update(s).digest('base64');
      const port = fx.demo.port;
      const { panel, target, errors } = await openPanel(env, `http://127.0.0.1:${port}/demo/hardening`);
      await panel.evaluate(() => show('security'));
      await panel.waitForSelector('#hardening');
      await panel.click('#hardening > summary');
      await panel.waitForTimeout(1200);
      const before = await target.evaluate(() => document.documentElement.outerHTML.length);

      await panel.click('#btn-csp');
      await panel.waitForSelector('#csp-header');
      const csp = await panel.locator('#csp-header').innerText();
      const dir = (name) => (csp.split('; ').find((d) => d.startsWith(name + ' ')) || '').split(' ').slice(1);
      check('CSP: it is a Report-Only header with default-src self', /^Content-Security-Policy-Report-Only: default-src 'self'; /.test(csp), csp.slice(0, 200));
      check('CSP: script-src names the third-party origin and the hash of the inline script, not its text', dir('script-src').includes('http://example.com:' + port) && dir('script-src').includes("'sha256-" + b64('sha256', VENDOR.inlineScript.replace('TP', 'http://example.com:' + port)) + "'") && !csp.includes(FAKE.stripe), csp);
      check('CSP: style-src has the stylesheet origin and the hash of the inline style', dir('style-src').includes('http://example.com:' + port) && dir('style-src').includes("'sha256-" + b64('sha256', VENDOR.inlineStyle) + "'"), csp);
      check('CSP: img-src and connect-src list the origin the page used', dir('img-src').includes('http://example.com:' + port) && dir('connect-src').includes('http://example.com:' + port), csp);
      check('CSP: the style attribute is reported, and object-src is none', /style-src-attr 'unsafe-inline'/.test(csp) && /object-src 'none'/.test(csp), csp);
      const cspCard = await panel.locator('#csp-result').innerText();
      check('CSP: the result is labelled generated and inferred and explains that it blocks nothing', /generated/.test(cspCard) && /inferred/.test(cspCard) && /blocks nothing/.test(cspCard));

      await panel.click('#btn-sri');
      await panel.waitForSelector('#sri-tags', { timeout: 60000 });
      const sriText = await panel.locator('#sri-result').innerText();
      const tags = await panel.locator('#sri-tags').innerText();
      const tp = 'http://example.com:' + port;
      check('SRI: lib.js gets a tag whose hash is the SHA-384 of the file', tags.includes('<script src="' + tp + '/vendor/lib.js" integrity="sha384-' + b64('sha384', VENDOR.lib) + '" crossorigin="anonymous"></script>'), tags);
      check('SRI: the stylesheet gets a link tag with its hash', tags.includes('<link rel="stylesheet" href="' + tp + '/vendor/lib.css" integrity="sha384-' + b64('sha384', VENDOR.css) + '" crossorigin="anonymous">'), tags);
      check('SRI: a correct integrity attribute on the page is recognised and not rewritten', /known\.js[^\n]*\n?[^\n]*The integrity value on the page is correct/.test(sriText) && !tags.includes('known.js'), sriText);
      check('SRI: a wrong integrity attribute is flagged and a corrected tag is offered', /stale\.js[\s\S]*does not match the file now/.test(sriText) && tags.includes('stale.js" integrity="sha384-' + b64('sha384', VENDOR.stale)), sriText + tags);
      check('SRI: a file that changes between requests gets no tag', /changing\.js[\s\S]*Changes between requests/.test(sriText) && !tags.includes('changing.js'), sriText);
      check('SRI: a private address (localhost, another host than the page) is not fetched', /localhost[\s\S]*Could not be fetched[\s\S]*blocked/.test(sriText) && !tags.includes('localhost'), sriText);
      check('the helpers leave the page as it was', (await target.evaluate(() => document.documentElement.outerHTML.length)) === before);
      check('no secret value in the helper output', !(await panel.locator('#hardening').innerText()).includes(FAKE.stripe));
      check('no page errors in the Security tab helpers', errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- SARIF and ASVS export ---------- */
    console.log('\nSecurity: SARIF file and ASVS chapters');
    if (run('Sarif')) {
      const { FAKE } = require('./fixtures.js');
      const { panel, target, errors } = await openPanel(env, vuln);
      const report = await runScan(panel, 'standard');
      await panel.evaluate(() => SEC.go('export'));
      const [sdl] = await Promise.all([panel.waitForEvent('download'), panel.click('#sec-sarif')]);
      const sarifFile = path.join(scratch, 'report-export.sarif');
      await sdl.saveAs(sarifFile);
      const sarifText = fs.readFileSync(sarifFile, 'utf8');
      const doc = JSON.parse(sarifText);
      const SARIF = require('../lib/sarif.js');
      check('the SARIF file passes its structure check and has one result per finding', SARIF.validateSarif(doc).length === 0 && doc.version === '2.1.0' && doc.runs[0].results.length === report.findings.length, SARIF.validateSarif(doc).join('; '));
      check('the SARIF file holds no secret value from the test site', !Object.values(FAKE).some((v) => sarifText.includes(v)));
      check('every SARIF result points at a rule the file lists', doc.runs[0].results.every((r) => doc.runs[0].tool.driver.rules.some((x) => x.id === r.ruleId)));
      await panel.evaluate(() => SEC.go('coverage'));
      check('the coverage view lists the ASVS chapters with a count of findings', (await panel.locator('text=OWASP ASVS 4.0.3 chapters').count()) > 0 && (await panel.locator('text=V14 Configuration').count()) > 0);
      check('no page errors during the SARIF and ASVS checks', errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    console.log('\nSecurity: the page agent returns nothing');
    if (run('SecNoFacts')) {
      const { panel, target, errors } = await openPanel(env, vuln);
      await panel.evaluate(async () => {
        SEC.view = 'setup';
        SEC.report = null;
        show('security');
        await ensureAgent();
        await exec(() => {
          window.__DF.secFacts = () => undefined;
        });
      });
      await panel.waitForSelector('#sec-lv-passive');
      await panel.check('#sec-lv-passive');
      await panel.click('button:has-text("Start scan")');
      await panel.waitForSelector('.sev-error[role="alert"]', { timeout: 60000 });
      const alert = await panel.locator('.sev-error[role="alert"]').innerText();
      check('the scan stops and says the page agent returned nothing', /The scan could not run\. The page agent returned nothing for this page, so the scan stopped\./.test(alert), alert);
      check('the message is not a raw script error', !/Cannot read|null|undefined/i.test(alert), alert);
      check('no report is shown or kept for the failed scan', (await panel.evaluate(() => SEC.report)) === null && (await panel.locator('.sec-banner').count()) === 0);
      check('no page errors in the panel', errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    console.log('\nSecurity: check one finding again');
    if (run('Recheck')) {
      const { panel, target, errors } = await openPanel(env, vuln);
      const report = await runScan(panel, 'standard');
      const ids = report.findings.map((f) => f.id);
      check('the weak site has an exposed .git folder and missing headers to re-check', ids.includes('exposed-git-head') && ids.includes('csp-missing'), ids.join(','));
      const logBefore = fx.vuln.log.length;
      const again = (id) =>
        panel.evaluate(async (fid) => {
          SEC.go('findings', fid);
          await new Promise((r) => setTimeout(r, 300));
          const btn = document.querySelector('[data-recheck="' + fid + '"]');
          if (!btn) return 'no button';
          btn.click();
          for (let i = 0; i < 60; i++) {
            await new Promise((r) => setTimeout(r, 200));
            const out = btn.parentElement.querySelector('.sec-recheck');
            if (out && !/Checking/.test(out.textContent) && out.textContent) return out.textContent;
          }
          return 'timeout';
        }, id);
      const still = await again('exposed-git-head');
      check('an exposure that is still there is reported as still present', /Still present/.test(still), still);
      const hdr = await again('csp-missing');
      check('a missing header that is still missing is reported as still present', /Still present/.test(hdr), hdr);
      const sent = fx.vuln.log.slice(logBefore);
      check('the re-checks sent only GET or HEAD requests, at most 4 in all, with no cookies', sent.length <= 4 && sent.every((r) => /^(GET|HEAD)$/.test(r.method) && !r.cookie && !r.auth), JSON.stringify(sent.map((r) => r.method + ' ' + r.url)));
      fx.vuln.fix('git');
      const fixed = await again('exposed-git-head');
      check('after the exposure is removed the same button says fixed', /Fixed/.test(fixed), fixed);
      check('the saved report is not changed by a re-check', (await panel.evaluate(() => SEC.report.findings.some((f) => f.id === 'exposed-git-head'))) === true);
      check('a finding that needs a full scan has no Check again button', await panel.evaluate(() => { const f = SEC.report.findings.find((x) => x.theme === 'cookies'); if (!f) return true; SEC.go('findings', f.id); return !document.querySelector('[data-fid="' + f.id + '"] [data-recheck]'); }));
      check('no page errors during re-checks', errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- network: OpenAPI and types export ---------- */
    console.log('\nNetwork: OpenAPI and types export');
    if (run('WorkspaceLimits')) {
      // What is saved can be listed and opened again. What cannot is refused, and nothing says "Saved".
      const { panel, errors } = await openPanel(env, vuln);
      const MAX = 25e6;
      const pid = await panel.evaluate(async () => {
        for (const it of await DFStore.rawItems()) await DFStore.deleteItem(it.id);
        window.said = [];
        const real = window.toast;
        window.toast = (text, ...x) => { window.said.push(text); real(text, ...x); };
        return (DF.state.project = (await DFStore.createProject('Limits')).id);
      });
      // Saves as a button does: its error is shown, and it can be read in the status line.
      const save = (title, size, extra = {}) => panel.evaluate(async ([title, size, extra]) => {
        window.said.length = 0;
        const why = await saveToWorkspace('note', title, { text: 'x'.repeat(size) }, extra).then(() => '', (e) => e.message);
        const listed = (await DFStore.listItems(DF.state.project)).filter((it) => it.title === title);
        return { why, said: window.said.join('|'), stored: (await DFStore.rawItems()).length, listed: listed.length, size: listed[0] ? listed[0].payload.text.length : 0 };
      }, [title, size, extra]);
      const TOO = 'It is larger than 25 MB, so nothing was saved.';
      const big = await save('Big', 26e6);
      check('an item over 25 MB is refused and says so', big.why === TOO && !big.said && !big.stored, JSON.stringify(big));
      // What the rest of the item weighs, see DFStored.weight.
      const rest = await panel.evaluate(async () => { const it = await saveToWorkspace('note', 'Full', { text: '' }); const n = DFStored.weight(it, 1e9); await DFStore.deleteItem(it.id); return n; });
      const full = await save('Full', MAX - rest);
      check('one of exactly 25 MB is saved, listed and opened', !full.why && full.said === 'Saved to workspace: Full' && full.listed === 1 && full.size === MAX - rest, JSON.stringify(full));
      const over = await save('Over', MAX - rest + 1);
      check('and one character more is not', over.why === TOO && over.stored === 1 && !over.listed, JSON.stringify(over));
      const id = (await panel.evaluate(async () => (await DFStore.listItems(DF.state.project))[0])).id;
      const again = await save('Full', MAX, { id });
      check('an item that grew too large leaves the saved one as it was', again.why === TOO && again.listed === 1 && again.size === MAX - rest, JSON.stringify(again));
      const scan = await panel.evaluate(async (big) => {
        DF.state.settings.autoSaveScans = true;
        await secAutoSave({ version: 2, id: 'big-scan-01', target: 'http://127.0.0.1/', scannedAt: new Date().toISOString(), findings: [], note: 'x'.repeat(big) });
        return [!!SEC.autoSaved, SEC.autoSaveNote];
      }, MAX);
      check('a security report is no exception', scan[0] === false && scan[1] === 'Not saved automatically: ' + TOO, scan.join());
      const none = await panel.evaluate((project) => DFStore.saveItem({ kind: 'note', title: 'x', payload: 1 }).then(() => 'saved', (e) => e.message + '|' + project), pid);
      check('nor is an item that no list could show for another reason', /^It does not belong to a project, so nothing was saved\./.test(none), none);

      // The browser takes the item and then finds that there is no room for it.
      const room = await panel.evaluate(async () => {
        const real = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...x) { const r = real.apply(this, x); r.addEventListener('success', () => r.transaction.abort()); return r; };
        window.said.length = 0;
        const why = await saveToWorkspace('note', 'No room', { text: 'x' }).then(() => '', (e) => e.message);
        IDBObjectStore.prototype.put = real;
        return [why, window.said.join(), (await DFStore.rawItems()).filter((it) => it.title === 'No room').length];
      });
      check('what the browser could not write down is not called saved', !!room[0] && !room[1] && room[2] === 0, room.join('|'));
      // Chrome can name the reason itself, in words that mean nothing to a user.
      const quota = await panel.evaluate(async () => {
        const real = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...x) {
          const r = real.apply(this, x);
          Object.defineProperty(r.transaction, 'error', { value: new DOMException('Encountered full disk', 'QuotaExceededError') });
          r.addEventListener('success', () => r.transaction.abort());
          return r;
        };
        window.said.length = 0;
        const why = await saveToWorkspace('note', 'No room', { text: 'x' }).then(() => '', (e) => e.message);
        await secAutoSave({ version: 2, id: 'full-disk-01', target: 'http://127.0.0.1/', scannedAt: new Date().toISOString(), findings: [] });
        IDBObjectStore.prototype.put = real;
        return [why, SEC.autoSaveNote, window.said.length, (await DFStore.rawItems()).length];
      });
      const FULL = 'The browser has no room for it, so nothing was saved.';
      check('a disk that is full is said in plain words, also in the Security tab', quota.join('|') === [FULL, 'Not saved automatically: ' + FULL, 0, 1].join('|'), quota.join('|'));
      await panel.evaluate(async (x) => DFStore.deleteItem(x), id);

      // A sealed item is about a third larger.
      await save('Nineteen', 19e6);
      await save('Small', 10);
      await panel.evaluate(async () => { await DFOwnerSession.workspaceInit(); await DFOwnerSession.setup('correct horse battery staple'); show('owner'); });
      await panel.waitForSelector('#owner-ws-enable');
      panel.once('dialog', (d) => d.accept());
      await panel.evaluate(() => { window.said.length = 0; document.querySelector('#owner-ws-enable').click(); });
      await settled(panel, () => (document.querySelector('#owner-ws-msg') || {}).textContent || window.said.length, null, 30000);
      await settled(panel, () => document.querySelector('#owner-ws-disable'), null, 5000);
      const state = () => panel.evaluate(async () => ({ msg: (document.querySelector('#owner-ws-msg') || {}).textContent, said: window.said.join('|'), items: (await DFStore.listItems(DF.state.project)).map((i) => i.title + ' ' + !!i.locked).sort().join(), raw: (await DFStore.rawItems()).map((r) => !!r.sealed + ' ' + (r.title || '')).sort().join() }));
      const on = await state();
      check('an item that would be too large once it is encrypted stays as it is, and is named', on.raw === 'false Nineteen,true ' && on.items === 'Nineteen false,Small false' && on.msg === '1 item was not encrypted, because it would be larger than 25 MB then: Nineteen. It is still stored as plain data.' && !/now encrypted/.test(on.said), JSON.stringify(on));
      const sealed = await save('Sealed', 19e6);
      check('a new one is measured after it was encrypted', sealed.why === 'Encrypted, it is larger than 25 MB, so nothing was saved.' && !sealed.listed && !sealed.said, JSON.stringify(sealed));
      const fits = await save('Fits', 18e6);
      check('one that fits is saved sealed and opens', !fits.why && fits.listed === 1 && fits.size === 18e6 && (await panel.evaluate(async () => (await DFStore.rawItems()).filter((r) => r.sealed).length)) === 2, JSON.stringify(fits));
      const change = await panel.evaluate(async () => {
        ownerChangeNotice = '';
        await DFOwnerSession.changePassphrase('correct horse battery staple', 'purple giraffe window lantern', null, (r) => { window.left = r.left; });
        return [window.left.join(), (await DFStore.rawItems()).filter((r) => !r.sealed).map((r) => r.title).join(), (await DFStore.listItems(DF.state.project)).length];
      });
      check('a change of the passphrase names it too, and all are there', change.join('|') === 'Nineteen|Nineteen|3', change.join('|'));
      await panel.evaluate(() => show('owner'));
      await panel.waitForSelector('#owner-change-go', { state: 'attached' });
      await panel.evaluate(() => { for (const [id, v] of [['#owner-cur', 'purple giraffe window lantern'], ['#owner-new', 'correct horse battery staple'], ['#owner-new2', 'correct horse battery staple']]) document.querySelector(id).value = v; document.querySelector('#owner-change-go').click(); });
      const told = await settled(panel, () => /still stored as plain data\.$/.test((document.querySelector('#owner-change-ok') || {}).textContent || ''), null, 30000);
      check('and the Owner tab says so', told, await panel.evaluate(() => document.querySelector('#owner-change-ok').textContent + '|' + document.querySelector('#owner-change-msg').textContent));

      // Numbers take less room in a sealed item, so it can be too large only when it is opened up again.
      const odd = (title) => panel.evaluate(async (title) => { const before = (await DFStore.rawItems()).length; const why = await DFStore.saveItem({ project: DF.state.project, kind: 'note', title, payload: { n: new Array(1600000).fill(1), text: 'x'.repeat(12.5e6) } }).then(() => '', (e) => e.message); return [why, (await DFStore.rawItems()).length - before].join('|'); }, title);
      const numbers = await odd('Numbers');
      check('an item that fits only while it is encrypted is refused too', numbers === 'It is larger than 25 MB, so nothing was saved.|0', numbers);
      // As an older version did.
      await panel.evaluate(() => { window.rule = DFStored.item; DFStored.item = (item) => ({ ok: true, item }); });
      await odd('Numbers');
      await panel.evaluate(() => { DFStored.item = window.rule; });
      const off = await panel.evaluate(async () => { const why = await DFOwnerSession.workspaceUnsealAll().then(() => '', (e) => e.message); return [why, DFOwnerSession.workspaceActive(), (await DFStore.listItems(DF.state.project)).map((i) => i.title).sort().join()].join('|'); });
      check('one that is there already keeps the encryption on, and is not lost', off === 'It is larger than 25 MB, so nothing was saved.|true|Fits,Nineteen,Numbers,Small', off);
      const full2 = await panel.evaluate(async () => {
        const real = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (...x) { const r = real.apply(this, x); r.addEventListener('success', () => r.transaction.abort()); return r; };
        const why = await DFOwnerSession.workspaceSealAll().then((left) => 'left ' + left, (e) => e.message);
        IDBObjectStore.prototype.put = real;
        return why;
      });
      check('no room while the items are encrypted is an error, not an item that is too large', /^The browser has no room/.test(full2), full2);
      const empty = () => panel.evaluate(async () => { for (const it of await DFStore.rawItems()) await DFStore.deleteItem(it.id); await DFOwnerSession.reset(); });
      await empty();
      for (const title of ['One', 'Two', 'Three', 'Four', 'Five']) await save(title, 19e6);
      const names = await panel.evaluate(async () => { await DFOwnerSession.setup('correct horse battery staple'); show('owner'); return (await DFStore.rawItems()).map((i) => i.title); });
      await panel.waitForSelector('#owner-ws-enable');
      panel.once('dialog', (d) => d.accept());
      await panel.evaluate(() => { document.querySelector('#owner-ws-msg').textContent = ''; document.querySelector('#owner-ws-enable').click(); });
      await settled(panel, () => /plain data/.test((document.querySelector('#owner-ws-msg') || {}).textContent), null, 30000);
      const many = await panel.textContent('#owner-ws-msg');
      check('of many such items three are named and the others counted', many === '5 items were not encrypted, because they would be larger than 25 MB then: ' + names.slice(0, 3).join(', ') + ' and 2 more. They are still stored as plain data.', many);
      await empty();
      await panel.evaluate(async () => { await DFStore.deleteProject(DF.state.project); DF.state.project = null; });
      check('no page errors meanwhile', errors.length === 0, errors.join(' | '));
      await panel.close();
    }

    if (run('WorkspaceHidden')) {
      // Items over 25 MB that an older version saved: one line, Download and Delete, and nothing of them in the panel.
      const { panel, errors } = await openPanel(env, vuln);
      const PASS = 'correct horse battery staple';
      const downloads = [];
      panel.on('download', (d) => downloads.push(d));
      // Every read of the items goes through one of these.
      await panel.evaluate(async () => {
        for (const it of await DFStore.rawItems()) await DFStore.deleteItem(it.id);
        await DFOwnerSession.reset();
        window.reads = [];
        for (const P of [IDBObjectStore, IDBIndex]) for (const f of ['get', 'getAll', 'getKey', 'getAllKeys', 'count', 'openCursor', 'openKeyCursor', 'getAllRecords']) {
          const real = P.prototype[f];
          if (real) P.prototype[f] = function (...x) { if ((this.objectStore || this).name === 'items') window.reads.push(f); return real.apply(this, x); };
        }
        window.first = (await DFStore.createProject('First')).id;
        window.second = (await DFStore.createProject('Second')).id;
        DF.state.project = window.first;
        window.put = (id, title, payload, kind = 'note', project = window.first) => DFStore.putRaw({ id, project, kind, title, url: 'https://a.test/', created: 1700000000000, payload });
        await window.put('small', 'Small one', { text: 'small' });
      });
      const line = () => panel.evaluate(() => { const e = document.querySelector('#work-hidden'); return e && e.checkVisibility() ? e.querySelector('#work-hidden-count').textContent : ''; });
      const said = () => panel.evaluate(() => (document.querySelector('#work-hidden-said') || {}).textContent || '');
      const open = async () => {
        await panel.evaluate(() => { window.reads.length = 0; clear(document.querySelector('#view')); show('work'); });
        await settled(panel, () => document.querySelector('#view table, #view .empty'), null, 10000);
        return line();
      };
      const press = (id) => panel.evaluate((x) => { const b = document.querySelector(x); if (b) b.click(); return !!b; }, id);
      const ids = () => panel.evaluate(async () => (await DFStore.rawItems()).map((r) => r.id).sort().join());
      const save = async (n) => {
        downloads.length = 0;
        await press('#work-hidden-save');
        await settled(panel, () => /saved|locked|could not/i.test((document.querySelector('#work-hidden-said') || {}).textContent || ''), null, 20000);
        for (let i = 0; i < 40 && downloads.length < n; i++) await panel.waitForTimeout(50);
        const out = [];
        for (const d of downloads) out.push([d.suggestedFilename(), fs.readFileSync(await d.path())]);
        return out.sort((a, b) => (a[0] < b[0] ? -1 : 1));
      };

      check('without such items there is no line', (await open()) === '' && !(await panel.evaluate(() => [...document.querySelectorAll('#view button')].some((b) => b.textContent === 'Download' && b.checkVisibility()))));
      const usual = await panel.evaluate(() => window.reads.join());
      await panel.evaluate(async () => {
        await window.put('big1', 'Big <b>note</b>', { text: 'x'.repeat(26e6) + 'TAIL' });
        await window.put('big2', 'visible screenshot', { dataUrl: 'data:image/png;base64,' + btoa('PNG-DATA').replace(/=/g, '').padEnd(25.5e6, 'A') }, 'screenshot');
        await window.put('other', 'Elsewhere', { text: 'y'.repeat(26e6) }, 'note', window.second);
      });
      const two = await open();
      check('a line says how many there are in this project', two === '2 hidden items in this project, each over 25 MB', two);
      check('the items are read once, as before', usual === 'getAll' && (await panel.evaluate(() => window.reads.join())) === usual, usual + '|' + (await panel.evaluate(() => window.reads.join())));
      check('the list shows only the others', (await panel.evaluate(() => [...document.querySelectorAll('#view table tbody tr')].map((r) => r.cells[1].textContent).join())) === 'Small one');
      await panel.evaluate(() => { window.reads.length = 0; });
      await panel.fill('#view input[aria-label="Search workspace"]', 'small');
      await settled(panel, () => /all projects/.test((document.querySelector('#work-hidden-count') || {}).textContent || ''), null, 5000);
      check('a search counts those of all projects, and says so', (await line()) === '3 hidden items in all projects, each over 25 MB' && (await panel.evaluate(() => window.reads.join())) === 'getAll', (await line()) + (await panel.evaluate(() => window.reads.join())));
      await panel.fill('#view input[aria-label="Search workspace"]', '');
      await settled(panel, () => /this project/.test((document.querySelector('#work-hidden-count') || {}).textContent || ''), null, 5000);

      const files = await save(2);
      const [note, shot] = files;
      check('Download saves each as a file: a picture as the picture, the rest as JSON', files.length === 2 && note[0] === 'big-b-note-b.json' && shot[0] === 'visible-screenshot.png' && shot[1].subarray(0, 8).toString() === 'PNG-DATA', files.map(([n, b]) => n + ' ' + b.length).join());
      const read = note && JSON.parse(note[1]);
      check('with all that was saved', !!read && read.title === 'Big <b>note</b>' && read.id === 'big1' && read.url === 'https://a.test/' && read.payload.text.length === 26e6 + 4 && read.payload.text.endsWith('TAIL'));
      check('and the line says what was saved', (await said()) === 'Saved 2 files to your downloads folder.', await said());
      await panel.fill('#view input[aria-label="Search workspace"]', 'small');
      await settled(panel, () => /all projects/.test((document.querySelector('#work-hidden-count') || {}).textContent || ''), null, 5000);
      check('which goes when the line counts other ones', (await said()) === '', await said());
      await panel.fill('#view input[aria-label="Search workspace"]', '');
      await settled(panel, () => /this project/.test((document.querySelector('#work-hidden-count') || {}).textContent || ''), null, 5000);
      check('nothing of them is in the panel, and they are still there', !(await panel.evaluate(() => /x{50}|A{50}|TAIL|<img[^>]*data:/.test(document.querySelector('#view').innerHTML))) && (await ids()) === 'big1,big2,other,small', await ids());

      // A slow PC. The same work on the panel's own thread takes 500 ms and more at this rate.
      const cdp = await env.ctx.newCDPSession(panel);
      await panel.evaluate(async () => { await DFStore.deleteItem('big2'); });
      await open();
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      await panel.evaluate(() => { window.long = [0]; window.watch = new PerformanceObserver((l) => l.getEntries().forEach((e) => window.long.push(Math.round(e.duration)))); window.watch.observe({ entryTypes: ['longtask'] }); });
      const slow = await save(1);
      await panel.waitForTimeout(200);
      const longest = await panel.evaluate(() => { window.watch.disconnect(); return Math.max(...window.long); });
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      console.log('       longest task while a 26 MB item is saved, CPU slowed 4 times: ' + longest + ' ms');
      check('Download does not freeze the panel on a slow PC', slow.length === 1 && slow[0][1].length > 26e6 && longest <= 200, longest + ' ms');

      // Delete asks first.
      const asked = [];
      const answer = async (yes) => {
        panel.once('dialog', (d) => { asked.push(d.message()); return yes ? d.accept() : d.dismiss(); });
        await press('#work-hidden-delete');
        await panel.waitForTimeout(400);
      };
      await panel.evaluate(() => window.put('big2', 'Second', { text: 'z'.repeat(26e6) }));
      await open();
      // One more that the line does not count yet.
      await panel.evaluate(() => window.put('big3', 'Third', { text: 'z'.repeat(26e6) }));
      await answer(false);
      check('Delete asks first, and names how many and how large', asked[0] === 'Delete 2 hidden items in this project, each over 25 MB?\n\nThis cannot be undone. Download them first if you want to keep them.' && (await ids()) === 'big1,big2,big3,other,small', asked[0] + (await ids()));
      await answer(true);
      const rest = await settled(panel, () => /^1 hidden item /.test((document.querySelector('#work-hidden-count') || {}).textContent || ''), null, 5000);
      check('then it deletes only those the line counts', rest && (await ids()) === 'big3,other,small' && (await line()) === '1 hidden item in this project, over 25 MB', (await ids()) + (await line()));
      await answer(true);
      await settled(panel, () => !document.querySelector('#work-hidden') || !document.querySelector('#work-hidden').checkVisibility(), null, 5000);
      check('and the line goes with the last one', asked[2] && /^Delete 1 hidden item in this project, over 25 MB\?\n\nThis cannot be undone\. Download it first if you want to keep it\.$/.test(asked[2]) && (await line()) === '' && (await ids()) === 'other,small', asked[2] + (await ids()));

      // Encrypted ones.
      await panel.evaluate(async (pass) => {
        await DFStore.deleteItem('other');
        await DFOwnerSession.workspaceInit();
        await DFOwnerSession.setup(pass);
        const rule = DFStored.item;
        DFStored.item = (item) => ({ ok: true, item }); // as an older version did
        await window.put('sealed', 'Sealed report', { text: 'x'.repeat(26e6) + 'TAIL' });
        await DFOwnerSession.workspaceSealAll();
        DFStored.item = rule;
        await window.put('plain', 'Plain report', { dataUrl: 'data:image/png;base64,' + '%'.repeat(26e6) }); // no picture after all
      }, PASS);
      check('an encrypted one counts too', (await open()) === '2 hidden items in this project, each over 25 MB' && (await panel.evaluate(async () => (await DFStore.rawItems()).filter((r) => r.sealed).length)) === 2, await line());
      const opened = await save(2);
      check('unlocked, it is saved as it was before it was encrypted', opened.length === 2 && opened[1][0] === 'sealed-report.json' && JSON.parse(opened[1][1]).payload.text.endsWith('xTAIL') && !('sealed' in JSON.parse(opened[1][1])), opened.map(([n, b]) => n + ' ' + b.length).join());
      await panel.evaluate(() => DFOwnerSession.lock());
      await open();
      const none = await save(0);
      await panel.waitForTimeout(300);
      check('locked, nothing is saved and it says to unlock first', none.length === 0 && downloads.length === 0 && (await said()) === 'Workspace encryption is on and Owner mode is locked, so nothing was saved. Unlock it in the Owner tab, then save again.', none.length + (await said()));
      await panel.evaluate((pass) => DFOwnerSession.unlock(pass), PASS);
      await panel.evaluate(async () => { const r = (await DFStore.rawItems()).find((x) => x.id === 'sealed'); r.created = 5; await DFStore.putRaw(r); });
      await open();
      const some = await save(1);
      check('one that does not open is named as such, and the other is saved', some.length === 1 && some[0][0] === 'plain-report.json' && (await said()) === 'Saved 1 file to your downloads folder. 1 item could not be saved: it was sealed with a different passphrase or has been altered.', some.length + (await said()));
      // After a reset there is no passphrase to unlock with.
      await panel.evaluate(async () => { await DFOwnerSession.reset(); });
      await open();
      const after = await save(1);
      check('the same after Owner mode was reset', after.length === 1 && /^Saved 1 file .* 1 item could not be saved: it was sealed/.test(await said()), after.length + (await said()));
      await panel.evaluate(() => DFOwnerSession.lock());
      await answer(true);
      check('an encrypted one can be deleted, as any other item', (await settled(panel, () => !document.querySelector('#work-hidden') || !document.querySelector('#work-hidden').checkVisibility(), null, 5000)) && (await ids()) === 'small', await ids());
      await panel.evaluate(async () => { for (const it of await DFStore.rawItems()) await DFStore.deleteItem(it.id); await DFStore.deleteProject(window.first); await DFStore.deleteProject(window.second); DF.state.project = null; });
      check('no page errors', errors.length === 0, errors.join(' | '));
      await panel.close();
    }

    if (run('Network')) {
      const api = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/`);
      await api.panel.evaluate(() => startCapture());
      await api.target.evaluate(async () => {
        for (const n of [1, 2, 3]) await fetch('/vendor/data.json?n=' + n);
      });
      await api.panel.evaluate(() => show('network'));
      await new Promise((r) => setTimeout(r, 1500));
      const [dl] = await Promise.all([api.panel.waitForEvent('download'), api.panel.click('button:has-text("OpenAPI + types")')]);
      const zipPath = path.join(scratch, 'api-export.zip');
      await dl.saveAs(zipPath);
      const got = await require('../lib/zip.js').read(fs.readFileSync(zipPath));
      const root = got.files[0].path.split('/')[0];
      const files = Object.fromEntries(got.files.map((f) => [f.path.slice(root.length + 1), new TextDecoder().decode(f.data)]));
      check('the OpenAPI export has openapi.json, types.d.ts and a README', ['openapi.json', 'types.d.ts', 'README.md'].every((n) => n in files), Object.keys(files).join(', '));
      const doc = JSON.parse(files['openapi.json'] || '{}');
      const op = doc.paths && doc.paths['/vendor/data.json'] && doc.paths['/vendor/data.json'].get;
      check('the captured endpoint has an inferred response schema, its query key, and no values', !!op && op.responses['200'].content['application/json'].schema.properties.ok.type === 'boolean' && op.parameters.some((x) => x.name === 'n') && !files['openapi.json'].includes('"ok": true') && !/"true"|=true/.test(files['openapi.json']), JSON.stringify(op || {}).slice(0, 300));
      check('the TypeScript declaration names the response type and says it is inferred', /export type GetVendorDataJsonResponse200 = \{/.test(files['types.d.ts'] || '') && /ok: boolean;/.test(files['types.d.ts'] || '') && /Inferred from captured network traffic/.test(files['types.d.ts'] || ''), (files['types.d.ts'] || '').slice(0, 200));
      await api.target.close();
      await api.panel.close();
    }

    /* ---------- site access: sites list, clear, and Allow this site ---------- */
    console.log('\nSite access: sites DevForge worked on, and Allow this site');
    if (run('SiteAccess')) {
      const { panel, target, errors } = await openPanel(env, vuln);
      const origin = new URL(vuln).origin;
      await panel.evaluate(() => show('home'));
      await panel.waitForFunction((o) => DF.state.siteLog.some((e) => e.origin === o), origin, { timeout: 15000 }).catch(() => {});
      const logged = await panel.evaluate(() => DF.state.siteLog.map((e) => e.origin));
      check('the site DevForge worked on is listed by origin, without a path', logged.includes(origin) && logged.every((o) => !/\/\S/.test(o.replace(/^https?:\/\//, ''))), JSON.stringify(logged));
      await panel.evaluate(() => show('settings'));
      check('Settings shows the list of sites with its visit count', (await panel.locator('text=Sites DevForge worked on').count()) > 0 && (await panel.locator('text=' + origin).count()) > 0);
      panel.once('dialog', (d) => d.accept());
      await panel.click('#site-log-clear');
      check('clearing the list empties it', (await panel.evaluate(() => DF.state.siteLog.length)) === 0 && (await panel.locator('#site-log-clear').isDisabled()));
      const stored = await panel.evaluate(() => new Promise((res) => chrome.storage.session.get('siteLog', (r) => res(r.siteLog || []))));
      check('the cleared list is also cleared in storage', Array.isArray(stored) && stored.length === 0, JSON.stringify(stored));

      await panel.evaluate(() => show('settings'));
      await panel.click('label[for="set-allsites"]');
      await panel.waitForTimeout(300);
      check('limited mode starts with an empty allowlist', (await panel.evaluate(() => DF.state.settings.allowAllSites)) === false && (await panel.evaluate(() => DF.state.settings.siteAllowlist.length)) === 0);
      await panel.evaluate(() => show('home'));
      await panel.waitForSelector('#home-allow-site', { timeout: 15000 });
      check('in limited mode the Home card offers to allow the page in front', (await panel.locator('#home-allow-site').count()) === 1);
      await panel.click('#home-allow-site');
      await panel.waitForTimeout(300);
      check('the one-click allow adds that origin to the list', (await panel.evaluate(() => DF.state.settings.siteAllowlist)).includes(origin));
      check('after the allow, the Home card no longer offers it', (await panel.locator('#home-allow-site').count()) === 0);
      check('no page errors in the site access checks', errors.length === 0, errors.join(' | '));
      // Later blocks share this browser profile: put back the default of all sites.
      await panel.evaluate(() => { DF.state.settings.allowAllSites = true; DF.state.settings.siteAllowlist = []; saveSettings(); });
      await panel.waitForTimeout(400);
      await target.close();
      await panel.close();
    }

    /* ---------- storage: IndexedDB, caches and service workers ---------- */
    console.log('\nStorage: IndexedDB, caches and service workers');
    if (run('Storage')) {
      const lab = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/storage-lab/`);
      await lab.target.waitForFunction(() => window.labReady === true, null, { timeout: 20000 });
      check('the storage lab page made its database, cache and service worker', (await lab.target.evaluate(() => window.labError || null)) === null);
      await lab.panel.evaluate(() => show('storage'));
      await lab.panel.waitForTimeout(500);
      await lab.panel.locator('tr', { hasText: 'labdb' }).first().waitFor({ timeout: 20000 });
      const deep = lab.panel.locator('#storage-deep');

      await lab.panel.locator('tr', { hasText: 'labdb' }).first().locator('button', { hasText: 'Browse' }).click();
      await deep.locator('table').first().waitFor();
      const stores = await deep.innerText();
      check('a database lists its stores with their record counts and key kind', /notes/.test(stores) && /people/.test(stores) && /outside the value/.test(stores) && /in the value: "id"/.test(stores), stores.slice(0, 300));

      await deep.locator('tr', { hasText: 'notes' }).locator('button', { hasText: 'Browse' }).click();
      await deep.locator('table').first().waitFor();
      const records = await deep.innerText();
      check('a store shows its records with their keys and values', /"n1"/.test(records) && /hello/.test(records) && /7/.test(records), records.slice(0, 300));

      await deep.locator('tr', { hasText: 'n1' }).locator('button', { hasText: 'Edit' }).click();
      const area = deep.locator('textarea');
      await area.fill('{"text": "changed"');
      await deep.locator('button', { hasText: 'Save record' }).click();
      await deep.locator('text=not valid JSON').waitFor({ timeout: 10000 });
      check('an edit that is not valid JSON is refused in plain words, and nothing is saved', /not valid JSON/.test(await deep.innerText()) && (await lab.target.evaluate(() => new Promise((res) => { const r = indexedDB.open('labdb'); r.onsuccess = () => { const q = r.result.transaction('notes').objectStore('notes').get('n1'); q.onsuccess = () => { r.result.close(); res(q.result.text); }; }; }))) === 'hello');
      await area.fill('{"text": "changed", "when": {"$date": "2026-01-02T03:04:05.000Z"}}');
      await deep.locator('button', { hasText: 'Save record' }).click();
      await deep.locator('table').first().waitFor();
      const saved = await lab.target.evaluate(() => new Promise((res) => { const r = indexedDB.open('labdb'); r.onsuccess = () => { const q = r.result.transaction('notes').objectStore('notes').get('n1'); q.onsuccess = () => { r.result.close(); res({ text: q.result.text, when: q.result.when instanceof Date ? q.result.when.toISOString() : null }); }; }; }));
      check('a saved edit is written to the database, and a date in it comes back as a date', saved.text === 'changed' && saved.when === '2026-01-02T03:04:05.000Z', JSON.stringify(saved));

      lab.panel.once('dialog', (d) => d.accept());
      await deep.locator('tr', { hasText: 'n2' }).locator('button', { hasText: 'Delete' }).click();
      await deep.locator('tr', { hasText: 'second' }).waitFor({ state: 'detached', timeout: 15000 }).catch(() => {});
      const countAfter = await lab.target.evaluate(() => new Promise((res) => { const r = indexedDB.open('labdb'); r.onsuccess = () => { const q = r.result.transaction('notes').objectStore('notes').count(); q.onsuccess = () => { r.result.close(); res(q.result); }; }; }));
      check('a confirmed delete removes only that record', countAfter === 2, 'records left: ' + countAfter);

      await deep.locator('button', { hasText: 'Back to stores' }).click();
      await deep.locator('tr', { hasText: 'people' }).locator('button', { hasText: 'Browse' }).waitFor();
      await deep.locator('tr', { hasText: 'people' }).locator('button', { hasText: 'Browse' }).click();
      await deep.locator('table').first().waitFor();
      const people = await deep.innerText();
      check('a store whose key lives in the value cannot be edited or deleted here, and says so', /key in value/.test(people) && /cannot be edited or deleted here/.test(people) && (await deep.locator('button', { hasText: 'Delete' }).count()) === 0);

      const [dl] = await Promise.all([lab.panel.waitForEvent('download'), deep.locator('button', { hasText: 'Export this store' }).click().then(async () => { await deep.locator('tr', { hasText: 'people' }).count(); })]).catch(() => [null]);
      check('export of a store downloads a JSON file', !!dl, dl ? dl.suggestedFilename() : 'no download');
      if (dl) {
        const exp = JSON.parse(fs.readFileSync(await (async () => { const f = path.join(scratch, 'store-export.json'); await dl.saveAs(f); return f; })(), 'utf8'));
        check('the store export has the records and says whether it is complete', exp.store === 'people' && exp.records.length === 1 && exp.complete === true && exp.records[0].value.name === 'Ana', JSON.stringify(exp).slice(0, 200));
      }

      await lab.panel.locator('#storage-deep button', { hasText: 'Close' }).first().click();
      await lab.panel.locator('button.tag', { hasText: 'lab-cache' }).click();
      await deep.locator('table').first().waitFor();
      const cacheText = await deep.innerText();
      check('a cache lists its entries with status, type and size', /\/storage-lab\/data\/a\.txt/.test(cacheText) && /200/.test(cacheText), cacheText.slice(0, 300));

      const [zdl] = await Promise.all([lab.panel.waitForEvent('download'), deep.locator('button', { hasText: 'Export cache' }).click()]);
      const zipFile = path.join(scratch, 'cache-export.zip');
      await zdl.saveAs(zipFile);
      const zipped = await require('../lib/zip.js').read(fs.readFileSync(zipFile));
      const cacheRoot = zipped.files[0].path.split('/')[0];
      const cacheFiles = Object.fromEntries(zipped.files.map((f) => [f.path.slice(cacheRoot.length + 1), new TextDecoder().decode(f.data)]));
      const manifest = JSON.parse(cacheFiles['manifest.json'] || '{}');
      const cacheStatus = await lab.panel.evaluate(() => document.querySelector('#status-text').textContent);
      check('the status line counts the exported files', /^Cache exported: 2 files, /.test(cacheStatus), cacheStatus);
      // With "Leave those files out" the status counts what is in the ZIP.
      await lab.target.evaluate((k) => caches.open('lab-cache').then((c) => c.put('/storage-lab/data/key.txt', new Response('key = "' + k + '"', { headers: { 'content-type': 'text/plain' } }))), require('./fixtures.js').FAKE.stripe);
      await deep.locator('button', { hasText: 'Close' }).first().click();
      await lab.panel.locator('button.tag', { hasText: 'lab-cache' }).click();
      await deep.locator('tr', { hasText: 'key.txt' }).first().waitFor();
      const [odl] = await Promise.all([lab.panel.waitForEvent('download'), deep.locator('button', { hasText: 'Export cache' }).click().then(() => lab.panel.click('#guard-omit', { timeout: 10000 }))]);
      const omitted = path.join(scratch, 'cache-omit.zip');
      await odl.saveAs(omitted);
      const inZip = execFileSync('unzip', ['-Z1', omitted]).toString().split('\n').filter((n) => /\/cache\//.test(n)).length;
      const omitStatus = await lab.panel.evaluate(() => document.querySelector('#status-text').textContent);
      const omitList = JSON.parse(execFileSync('unzip', ['-p', omitted, '*/manifest.json']).toString());
      check('manifest.json in that ZIP does not list the file that was left out as saved', omitList.entries.filter((e) => e.file).length === 2 && omitList.entries.some((e) => /key\.txt/.test(e.url) && !e.file && e.skipped === 'left out by the Secrets check'), JSON.stringify(omitList.entries));
      check('after "Leave those files out" the status counts the files in the ZIP', inZip === 2 && /^Cache exported: 2 files, 10 B\./.test(omitStatus), inZip + ' ' + omitStatus);
      // Masked, the size is that of the file in the ZIP.
      const [mdl] = await Promise.all([lab.panel.waitForEvent('download'), deep.locator('button', { hasText: 'Export cache' }).click().then(() => lab.panel.click('#guard-mask', { timeout: 10000 }))]);
      const masked = path.join(scratch, 'cache-mask.zip');
      await mdl.saveAs(masked);
      const maskZip = (await require('../lib/zip.js').read(fs.readFileSync(masked))).files.map((f) => ({ path: f.path.replace(/^[^/]+\//, ''), data: f.data }));
      const maskList = JSON.parse(new TextDecoder().decode(maskZip.find((f) => f.path === 'manifest.json').data)).entries;
      const sizes = maskList.map((e) => [e.file, e.size, (maskZip.find((f) => f.path === e.file) || { data: '' }).data.length]);
      check('with the values masked, manifest.json gives the size of the masked file', sizes.length === 3 && sizes.every(([, said, real]) => said === real), JSON.stringify(sizes));
      const maskSum = sizes.reduce((n, [, , real]) => n + real, 0);
      const maskStatus = await lab.panel.evaluate(() => document.querySelector('#status-text').textContent);
      check('and the status line adds those up', maskStatus.startsWith(`Cache exported: 3 files, ${maskSum} B.`), maskStatus + ' ' + maskSum);
      await lab.target.evaluate(() => caches.open('lab-cache').then((c) => c.delete('/storage-lab/data/key.txt')));
      check('the cache export holds each body under a safe name and a manifest', manifest.entries && manifest.entries.length === 2 && Object.values(cacheFiles).includes('alpha') && Object.values(cacheFiles).includes('bravo') && manifest.entries.every((e) => e.file && e.file.startsWith('cache/')), Object.keys(cacheFiles).join(', '));

      lab.panel.once('dialog', (d) => d.accept());
      await deep.locator('tr', { hasText: 'a.txt' }).locator('button', { hasText: 'Delete' }).click();
      await deep.locator('tr', { hasText: 'a.txt' }).waitFor({ state: 'detached', timeout: 15000 }).catch(() => {});
      const stillThere = await lab.target.evaluate(async () => !!(await (await caches.open('lab-cache')).match('/storage-lab/data/a.txt')));
      check('a confirmed delete removes that cache entry and keeps the others', !stillThere && (await lab.target.evaluate(async () => !!(await (await caches.open('lab-cache')).match('/storage-lab/data/b.txt')))), 'still there: ' + stillThere);

      await lab.panel.evaluate(() => show('storage'));
      await lab.panel.waitForSelector('table');
      lab.panel.once('dialog', (d) => d.accept());
      await lab.panel.locator('tr', { hasText: '/storage-lab/' }).locator('button', { hasText: 'Unregister' }).first().click();
      await lab.panel.waitForTimeout(1500);
      const regs = await lab.target.evaluate(() => navigator.serviceWorker.getRegistrations().then((r) => r.length));
      check('a confirmed unregister removes the service worker for that scope', regs === 0, 'registrations left: ' + regs);
      check('no page errors in the storage lab', lab.errors.length === 0, lab.errors.join(' | '));
      await lab.target.close();
      await lab.panel.close();
    }

    /* ---------- capture self-check ---------- */
    console.log('\nNetwork: capture warns when the page replaced built-ins first');
    if (run('Tamper')) {
      const bad = await openPanel(env, vuln + 'hostile-proto');
      await bad.panel.evaluate(() => startCapture());
      const list = await bad.panel.evaluate(() => (net.tamper ? net.tamper.list : null));
      check('capture on a page that replaced String.prototype.charCodeAt reports it', Array.isArray(list) && list.includes('String.prototype.charCodeAt'), JSON.stringify(list));
      await bad.panel.evaluate(() => show('network'));
      await bad.panel.waitForSelector('#net-tamper');
      const warn = await bad.panel.locator('#net-tamper').innerText();
      check('the Network tab shows a clear warning and recommends capture from page start', /replaced built-in functions/.test(warn) && /From page start/.test(warn), warn);
      check('the check leaves no frame behind in the page', (await bad.target.evaluate(() => document.querySelectorAll('iframe').length)) === 0);
      check('capture still works after the warning', (await bad.panel.evaluate(() => netCall('ping'))) === 'pong');
      check('no page errors on the hostile page', bad.errors.length === 0, bad.errors.join(' | '));
      await bad.target.close();
      await bad.panel.close();

      const clean = await openPanel(env, vuln);
      await clean.panel.evaluate(() => startCapture());
      check('capture on a clean page reports nothing', (await clean.panel.evaluate(() => net.tamper)) === null);
      await clean.panel.evaluate(() => show('network'));
      await clean.panel.waitForTimeout(400);
      check('and shows no warning', (await clean.panel.locator('#net-tamper').count()) === 0);
      await clean.target.close();
      await clean.panel.close();
    }

    /* ---------- settings: all sites on by default, limit, allow list ---------- */
    console.log('\nSettings → Site access');
    if (run('Settings')) {
      const { panel, target } = await openPanel(env, vuln);
      await panel.evaluate(() => show('settings'));
      await panel.waitForSelector('#set-allsites');
      check('"Allow DevForge on all sites" is on by default', await panel.isChecked('#set-allsites'));
      check('the page agent works with it on', (await panel.evaluate(() => call('ping').then(() => true, () => false))) === true);
      await panel.uncheck('#set-allsites');
      const blocked = await panel.evaluate(() => exec(() => 1).then(() => 'ran', (e) => e.message));
      check('switched off: pages that are not on the list are refused with a clear message', /not on the list/.test(blocked), blocked);
      await panel.fill('input[aria-label="Site to allow"]', vuln);
      await panel.click('button:has-text("Allow site")');
      const allowed = await panel.evaluate(() => exec(() => 1).then(() => 'ran', (e) => e.message));
      check('switched off: a listed site works again', allowed === 'ran', allowed);
      await panel.check('#set-allsites');
      // The change is saved a moment after the click.
      const saved = await settled(panel, async () => ((await chrome.storage.local.get('settings')).settings || {}).allowAllSites === true, null, 5000);
      check('the setting survives a reload of the panel', saved);
      await target.close();
      await panel.close();
    }

    /* ---------- security: banner, trend, selection, acknowledge, export ---------- */
    console.log('\nSecurity: banner, scan trend, findings selection');
    if (run('Security')) {
      const { panel, target } = await openPanel(env, vuln);
      await panel.evaluate(async () => {
        for (const it of await DFStore.rawItems()) await DFStore.deleteItem(it.id);
        await chrome.storage.local.remove('secFindingAcks');
      });
      const r1 = await runScan(panel);
      const banner1 = await panel.locator('.sec-banner').innerText();
      check('banner shows the scanned site', banner1.includes('127.0.0.1'), banner1);
      check('banner shows the scan level', /Level\s+Passive/i.test(banner1), banner1);
      check('banner shows how many checks were skipped', /Checks skipped\s+\d+/.test(banner1), banner1);
      await panel.waitForTimeout(400);
      check('first scan of a site: no comparison message and no errors', (await panel.locator('.sec-trend:visible').count()) === 0);
      check('the first scan was saved automatically', (await panel.evaluate(async () => (await DFStore.allItems()).filter((i) => i.kind === 'security' && i.auto === true).length)) === 1);

      const r2 = await runScan(panel);
      await panel.waitForSelector('.sec-trend:visible', { timeout: 10000 });
      const trend = await panel.locator('.sec-trend').innerText();
      check('second scan of the same site shows a short comparison', /same findings|new finding|no longer reported|fewer|more/i.test(trend), trend);
      check('the comparison names the earlier scan', /Compared with the scan from/.test(trend), trend);
      check('both scans found the same number of findings (the comparison is about the same report)', r1.findings.length === r2.findings.length);

      for (const tab of ['overview', 'findings', 'paths', 'plan', 'coverage', 'export']) {
        await panel.evaluate((t) => SEC.go(t), tab);
        await panel.waitForTimeout(120);
        const vis = await panel.locator('.sec-banner').isVisible();
        check('banner is visible on the ' + tab + ' tab', vis);
      }

      await panel.evaluate(() => SEC.go('findings'));
      await panel.waitForSelector('.sec-finding');
      const total = await panel.locator('.sec-finding').count();
      check('every finding has a checkbox beside its card, not inside its summary', (await panel.locator('.sec-pick-row > .sec-pick + .sec-finding').count()) === total && (await panel.locator('.sec-finding summary input').count()) === 0 && total > 3, total);
      check('the selection toolbar is hidden until something is selected', (await panel.locator('.sec-selbar').isVisible()) === false);
      await panel.locator('.sec-pick-row > .sec-pick').nth(0).check();
      await panel.locator('.sec-pick-row > .sec-pick').nth(1).check();
      check('the toolbar appears with the selected count', /2 findings selected/.test(await panel.locator('.sec-selbar').innerText()));
      check('ticking a finding does not expand it', (await panel.locator('.sec-finding[open]').count()) === 0);
      const picked = await panel.evaluate(() => [...SEC.selected]);
      const [dl] = await Promise.all([panel.waitForEvent('download'), panel.click('.sec-selbar button:has-text("Export selected (.md)")')]);
      const mdPath = path.join(scratch, 'sel.md');
      await dl.saveAs(mdPath);
      const md = fs.readFileSync(mdPath, 'utf8');
      const titles = await panel.evaluate((ids) => SEC.report.findings.filter((f) => ids.includes(f.id)).map((f) => f.title), picked);
      const others = await panel.evaluate((ids) => SEC.report.findings.filter((f) => !ids.includes(f.id)).map((f) => f.title), picked);
      check('Export selected contains exactly the selected findings', titles.every((t) => md.includes(t)) && !others.some((t) => t.length > 12 && md.includes(t)), md.slice(0, 300));
      const [dj] = await Promise.all([panel.waitForEvent('download'), panel.click('.sec-selbar button:has-text("(.json)")')]);
      const jPath = path.join(scratch, 'sel.json');
      await dj.saveAs(jPath);
      const j = JSON.parse(fs.readFileSync(jPath, 'utf8'));
      check('JSON export holds only the selection', j.findings.length === 2 && j.selectedCount === 2);

      await panel.click('.sec-selbar button:has-text("Acknowledge")');
      await panel.fill('.sec-selbar input[type="text"]', 'accepted for the demo');
      await panel.click('.sec-selbar button:has-text("Confirm")');
      await panel.waitForSelector('.sec-acked');
      check('Acknowledge marks the selected findings and clears the selection', (await panel.locator('.sec-acked').count()) === 2 && (await panel.locator('.sec-selbar').isVisible()) === false);
      check('the note is stored with the acknowledgement', (await panel.evaluate(async () => JSON.stringify((await chrome.storage.local.get('secFindingAcks')).secFindingAcks))).includes('accepted for the demo'));
      await panel.selectOption('#sec-f-ack', 'ack');
      check('the "Acknowledged" filter shows only those two', (await panel.locator('.sec-finding').count()) === 2);
      await panel.selectOption('#sec-f-ack', 'open');
      check('the "Not acknowledged" filter hides them', (await panel.locator('.sec-finding').count()) === total - 2);
      await panel.selectOption('#sec-f-ack', 'all');
      await panel.check('#sec-pick-all');
      check('"Select all shown" selects every finding', /\d+ findings selected/.test(await panel.locator('.sec-selbar').innerText()) && (await panel.evaluate(() => SEC.selected.size)) === total);
      await panel.uncheck('#sec-pick-all');
      check('unticking it clears the selection', (await panel.evaluate(() => SEC.selected.size)) === 0);
      await target.close();
      await panel.close();
    }

    /* ---------- retention cap ---------- */
    console.log('\nScan history cap');
    if (run('History')) {
      const { panel, target } = await openPanel(env, vuln);
      await panel.evaluate(async () => {
        DF.state.settings.scanRetention = 2;
        for (const it of await DFStore.rawItems()) await DFStore.deleteItem(it.id);
      });
      for (let i = 0; i < 3; i++) await runScan(panel);
      const n = await panel.evaluate(async () => (await DFStore.allItems()).filter((i) => i.kind === 'security' && i.auto === true).length);
      check('only the newest N automatically saved scans are kept per site', n === 2, n);
      await panel.evaluate(async () => {
        await saveToWorkspace('security', 'mine', { version: 2, id: 'handmade-001', target: 'http://127.0.0.1/', scannedAt: '2020-01-01T00:00:00.000Z', findings: [] });
      });
      await runScan(panel);
      const manual = await panel.evaluate(async () => (await DFStore.allItems()).filter((i) => i.title === 'mine').length);
      check('reports you saved yourself are never removed', manual === 1, manual);
      await target.close();
      await panel.close();
    }

    /* ---------- network: limits, save, compare, copy ---------- */
    console.log('\nNetwork: capture size, saved captures, compare, copy as code');
    if (run('Network')) {
      const { panel, target } = await openPanel(env, vuln);
      await panel.evaluate(async () => {
        for (const it of await DFStore.rawItems()) await DFStore.deleteItem(it.id);
        DF.state.settings.captureEntries = 100;
        DF.state.settings.captureBodyKB = 10;
      });
      await panel.evaluate(() => startCapture());
      await panel.evaluate(() => pushCaptureLimits());
      const lim = await panel.evaluate(() => netCall('setLimits', { entries: 100, bodyKB: 10, totalMB: 2 }));
      const sizes = await panel.evaluate(() => [[300, 0, 0], [0, 900, 2048], [1200, 900, 2048]].map(([transferSize, encodedBodySize, decodedBodySize]) => phaseBars({ startTime: 0, duration: 9, serverTiming: [], transferSize, encodedBodySize, decodedBodySize }).textContent));
      check('request details: a size the browser did not give is "not reported", not 0 B', /not reported \/ not reported/.test(sizes[0]) && /300 B/.test(sizes[0]) && !sizes.some((t) => /\b0 B/.test(t)) && /served from cache/.test(sizes[1]) && /900 B \/ 2(\.0)? KB/.test(sizes[2]), JSON.stringify(sizes));
      check('capture limits are applied and echoed back', lim.entries === 100 && lim.bodyKB === 10 && lim.totalMB === 2, JSON.stringify(lim));
      const clamp = await panel.evaluate(() => netCall('setLimits', { entries: 99999, bodyKB: 1, totalMB: 9999 }));
      check('out-of-range limits are clamped', clamp.entries === 5000 && clamp.bodyKB === 10 && clamp.totalMB === 64, JSON.stringify(clamp));
      await panel.evaluate(() => netCall('setLimits', { entries: 100, bodyKB: 10, totalMB: 2 }));
      await target.evaluate(async () => {
        for (let i = 0; i < 130; i++) await fetch('/slow?i=' + i);
      });
      await target.waitForTimeout(500);
      const held = await panel.evaluate(async () => (await netCall('changes', 0)).entries.length);
      check('the capture log holds at most the configured number of requests (130 sent, limit 100)', held <= 100 && held > 50, held);

      await panel.evaluate(() => netCall('clear'));
      await target.evaluate(async () => {
        await fetch('/slow?a=1');
        await fetch('/assets/gone.js');
      });
      await target.waitForTimeout(400);
      await panel.evaluate(() => show('network'));
      await panel.waitForSelector('#net-compare');
      await panel.evaluate(() => (document.querySelector('#net-compare').open = true));
      await panel.waitForTimeout(300);
      await panel.click('#net-save-capture');
      await panel.waitForTimeout(800);
      await panel.evaluate(async () => {
        await netCall('clear');
        net.rows.clear();
        net.rev = 0;
      });
      await target.evaluate(async () => {
        await fetch('/slow?a=1');
        await fetch('/cors-demo?x=1');
      });
      await target.waitForTimeout(400);
      await panel.click('#net-save-capture');
      await panel.waitForTimeout(800);
      const saved = await panel.evaluate(async () => (await DFStore.allItems()).filter((i) => i.kind === 'network'));
      check('captures are saved to the Workspace, redacted', saved.length === 2 && saved.every((s) => s.payload.redacted === true && s.payload.entries.length >= 2), saved.length + ' | ' + JSON.stringify(saved.map((s) => s.payload.entries.map((e) => e.url))) + ' | status: ' + (await panel.evaluate(() => (document.querySelector('#status') || {}).textContent)) + ' | toast: ' + (await panel.evaluate(() => (document.querySelector('.toast') || {}).textContent)));
      await panel.evaluate(() => (document.querySelector('#net-compare').open = false));
      await panel.evaluate(() => (document.querySelector('#net-compare').open = true));
      await panel.waitForTimeout(500);
      const opts = await panel.locator('#net-cmp-a option').count();
      check('both captures are offered in the compare pickers', opts >= 3, opts);
      const ids = await panel.evaluate(() => [...document.querySelectorAll('#net-cmp-a option')].map((o) => o.value).filter((v) => v !== 'live'));
      const first = await panel.evaluate(async () => (await DFStore.allItems()).filter((i) => i.kind === 'network').sort((a, b) => a.created - b.created)[0].id);
      const second = ids.find((i) => i !== first);
      await panel.selectOption('#net-cmp-a', first);
      await panel.selectOption('#net-cmp-b', second);
      await panel.click('#net-cmp-run');
      await panel.waitForSelector('#net-cmp-result');
      const res = await panel.locator('#net-cmp-result').innerText();
      check('compare reports a request only in the second capture', /only in/i.test(res) && /cors-demo/.test(res), res.slice(0, 400));
      check('compare reports a request that disappeared', /gone\.js/.test(res), res.slice(0, 400));
      check('every listed request has a Copy cURL button', (await panel.locator('#net-cmp-result button:has-text("cURL")').count()) >= 2);
      const e = { method: 'POST', url: 'https://x.test/a', reqHeaders: { 'content-type': 'application/json' }, reqBody: '{"a":1}' };
      const snippets = await panel.evaluate((x) => [DFHar.toCurl(x), DFHar.toPython(x), DFHar.toNode(x)], e);
      check('cURL, Python and Node snippets are produced for a request', /curl/.test(snippets[0]) && /requests\.post/.test(snippets[1]) && /await fetch/.test(snippets[2]));
      await target.close();
      await panel.close();
    }

    /* ---------- performance history ---------- */
    console.log('\nPerformance history');
    if (run('Perf')) {
      const { panel, target, tabId } = await openPanel(env, vuln);
      // The key is salted. On a busy machine the panel may not have read its salt yet, and a key made now
      // would not be the one the panel uses, so wait until the salt in use is the stored one.
      const saltIn = (p) => p.evaluate(async () => { const s = (await chrome.storage.local.get('installSalt')).installSalt; return !!s && DFKeep.keyFor('x') === 'k' + DFHash.sha256(s + '|x').slice(0, 24); });
      for (let i = 0; i < 100 && !(await saltIn(panel)); i++) await panel.waitForTimeout(100);
      const seed = (p, setUrl) =>
        p.evaluate(
          async ([u, set]) => {
            await chrome.storage.local.set({ perfHistory: { [DFKeep.keyFor(DFPerfHist.keyFor(u))]: [{ t: Date.now() - 86400000 * 2, lcp: 3200, fcp: 1100, ttfb: 300, inp: null, cls: 0.02 }, { t: Date.now() - 86400000, lcp: 2800, fcp: 1000, ttfb: 280, inp: null, cls: 0.02 }] } });
            if (set) DF.state.url = u;
          },
          [vuln, setUrl]
        );
      await seed(panel, true);
      await panel.evaluate(() => show('perf'));
      await panel.waitForSelector('.perf-chart', { timeout: 10000 });
      check('after several checks the Perf tab shows a history chart', (await panel.locator('.perf-chart circle').count()) >= 2);
      await panel.selectOption('#perf-metric', 'fcp');
      await panel.waitForTimeout(300);
      check('the metric can be switched', (await panel.locator('.perf-chart').getAttribute('aria-label')).startsWith('FCP'));
      await panel.click('button:has-text("Clear this page")');
      await panel.waitForTimeout(500);
      check('history for the page can be cleared', (await panel.locator('.perf-chart').count()) === 0 || (await panel.locator('#perf-hist-hint').count()) === 1);
      // Perf opened before the panel has read its salt: the reading must still go under the salted key.
      await seed(panel, false);
      const slow = await env.ctx.newPage();
      await slow.addInitScript(() => {
        const get = chrome.storage.local.get.bind(chrome.storage.local);
        chrome.storage.local.get = (keys, ...rest) => {
          const p = get(keys, ...rest);
          return keys === 'installSalt' ? new Promise((done) => setTimeout(() => done(p), 1500)) : p;
        };
      });
      await slow.goto(`chrome-extension://${env.id}/sidepanel.html`);
      await slow.evaluate((id) => {
        chrome.tabs.query = async () => [await chrome.tabs.get(id)];
        show('perf');
      }, tabId);
      const early = await slow.waitForSelector('.perf-chart', { timeout: 10000 }).then(() => true, () => false);
      const keys = await panel.evaluate(async (u) => [Object.keys((await chrome.storage.local.get('perfHistory')).perfHistory || {}), DFKeep.keyFor(DFPerfHist.keyFor(u))], vuln);
      check('Perf opened before the salt is read keeps the reading with the earlier ones', early && keys[0].length === 1 && keys[0][0] === keys[1], JSON.stringify(keys));
      await slow.close();
      await target.close();
      await panel.close();
    }

    /* ---------- tokens: readability ---------- */
    console.log('\nTokens: colour readability');
    if (run('Tokens')) {
      const { panel, target } = await openPanel(env, vuln);
      await panel.evaluate(() => show('tokens'));
      await panel.waitForSelector('#tok-fg');
      await panel.fill('#tok-fg', '#777777');
      await panel.fill('#tok-bg', '#ffffff');
      await panel.waitForTimeout(150);
      const out = await panel.locator('#tok-contrast-out').innerText();
      check('the checker shows the WCAG ratio', out.includes('4.48:1'), out.slice(0, 200));
      check('it says #777 on white fails AA text but passes AA large', /✕ AA text/.test(out) && /✓ AA large/.test(out), out.slice(0, 300));
      check('it suggests a passing colour', /Nearest text colour for 4\.5:1/.test(out), out.slice(0, 400));
      await panel.click('#tok-swap');
      check('swap exchanges the colours', (await panel.inputValue('#tok-fg')) === '#ffffff');
      await target.evaluate(() => {
        document.body.insertAdjacentHTML('beforeend', '<p id="lowc" style="color:#bbb;background:#fff">faint text</p><p id="goodc" style="color:#000;background:#fff">strong text</p>');
      });
      await panel.click('#tok-scan');
      await panel.waitForSelector('#tok-scan-out .card');
      await panel.click('button:has-text("Scan design tokens")');
      const tokens = (re) => settled(panel, (s) => new RegExp(s).test(document.querySelector('#view').textContent), re.source, 8000);
      await tokens(/visible elements scanned/);
      const scanText = await panel.locator('#tok-scan-out').innerText();
      check('the page scan finds the low-contrast text and reports its ratio', /faint text/.test(scanText) && /1\.9\d:1/.test(scanText), scanText.slice(0, 400));
      check('the page scan does not list passing text as a failure', !/strong text/.test(scanText));
      await panel.selectOption('#tok-level', 'AAA');
      check('another level is worked out from the same scan', /fall short of AAA/.test(await panel.locator('#tok-scan-out').innerText()));
      // The pairs belong to the page they were read on.
      const pairs = () => panel.locator('#tok-scan-out').innerText();
      await target.goto(`http://127.0.0.1:${fx.demo.port}/demo/`);
      check('on another page the old colour pairs are gone, and the tab says why', await settled(panel, () => /The page changed after this check/.test(document.querySelector('#tok-scan-out').textContent), null, 8000) && !/faint text/.test(await pairs()), (await pairs()).slice(0, 200));
      await panel.selectOption('#tok-level', 'AA');
      check('the design tokens of the old page are gone too', (await tokens(/No scan of this page yet/)) && !/visible elements scanned/.test(await panel.textContent('#view')));
      check('and changing the level does not bring them back', !/faint text|colour pairs/.test(await pairs()), (await pairs()).slice(0, 200));
      await panel.click('#tok-scan');
      await panel.waitForSelector('#tok-scan-out .card');
      await panel.click('button:has-text("Scan design tokens")');
      await tokens(/visible elements scanned/);
      const fresh = await pairs();
      check('a new check reads the page in front', /text elements read/.test(fresh) && !/faint text/.test(fresh), fresh.slice(0, 200));
      await panel.evaluate(() => show('css'));
      await target.goto(vuln);
      await panel.waitForTimeout(800);
      await panel.evaluate(() => show('tokens'));
      await panel.waitForSelector('#tok-level');
      await panel.selectOption('#tok-level', 'AAA');
      check('nor are the design tokens', /No scan of this page yet/.test(await panel.textContent('#view')));
      check('a page change seen from another DevForge tab is not missed', !/colour pairs/.test(await pairs()), (await pairs()).slice(0, 200));
      await target.close();
      await panel.close();
    }

    /* ---------- export bundle ---------- */
    console.log('\nExport: page bundle');
    if (run('Export')) {
      const { panel, target } = await openPanel(env, vuln);
      await panel.evaluate(() => show('export'));
      await panel.waitForSelector('#bundle-html');
      check('single items can be selected and the buttons enable', await (async () => {
        const before = await panel.isDisabled('#bundle-zip');
        await panel.check('#bundle-html');
        return before && !(await panel.isDisabled('#bundle-zip'));
      })());
      for (const id of ['js', 'css', 'local', 'cookies', 'idb', 'manifest']) await panel.check('#bundle-' + id);
      let asked = false;
      const [dl] = await Promise.all([panel.waitForEvent('download'), panel.click('#bundle-zip').then(async () => (asked = await keepIfAsked(panel)))]);
      check('the weak site holds fake credentials, so the bundle asks first (Secrets check)', asked);
      const zipPath = path.join(scratch, 'bundle.zip');
      await dl.saveAs(zipPath);
      const listing = execFileSync('unzip', ['-l', zipPath]).toString();
      check('all selected items are in the one downloaded ZIP', /_manifest\.json/.test(listing) && /html\/rendered\.html/.test(listing) && /storage\/local-storage\.json/.test(listing) && /storage\/cookies\.json/.test(listing) && /storage\/indexeddb-and-caches\.json/.test(listing), listing);
      check('scripts and styles of the page are in it', /js\//.test(listing) || /css\//.test(listing), listing);
      const manifestText = execFileSync('unzip', ['-p', zipPath, '_manifest.json']).toString();
      const m = JSON.parse(manifestText);
      check('the manifest records a result for every selected item', ['html', 'js', 'css', 'local', 'cookies', 'idb', 'manifest'].every((id) => m.items.some((x) => x.id === id)), manifestText.slice(0, 300));
      check('secrets are masked by default', m.secretsMasked === true);
      const html = execFileSync('unzip', ['-p', zipPath, 'html/rendered.html']).toString();
      check('the rendered HTML is the live DOM', /<html/i.test(html) && html.length > 200);
      await panel.click('#bundle-all');
      await panel.waitForTimeout(100);
      const sepDownloads = [];
      panel.on('download', (d) => sepDownloads.push(d.suggestedFilename()));
      await panel.uncheck('#bundle-network').catch(() => {});
      for (const id of ['js', 'css', 'maps', 'wasm', 'manifest', 'sw', 'network', 'cookies', 'session', 'idb']) await panel.uncheck('#bundle-' + id);
      await panel.uncheck('#bundle-local');
      await panel.click('#bundle-files');
      await keepIfAsked(panel);
      await panel.waitForTimeout(2500);
      check('"download as separate files" gives individual files', sepDownloads.length >= 3 && sepDownloads.some((n) => /rendered\.html$/.test(n)) && sepDownloads.some((n) => /_manifest\.json$/.test(n)), JSON.stringify(sepDownloads));
      await target.close();
      await panel.close();
    }

    /* ---------- prototype ---------- */
    console.log('\nPrototype');
    if (run('Prototype')) {
      const { panel, target } = await openPanel(env, vuln);
      await target.evaluate(() => {
        document.body.insertAdjacentHTML('afterbegin', '<h1 id="proto-h1" style="color: rgb(10, 20, 30)">Prototype heading</h1>');
        window.__before = document.querySelectorAll('style').length + ':' + document.adoptedStyleSheets.length;
      });
      const origColor = await target.evaluate(() => getComputedStyle(document.querySelector('h1') || document.body).color);
      const stateText = () => panel.waitForTimeout(250).then(() => panel.locator('#proto-state').innerText());
      await panel.evaluate(() => {
        DF.state.h = null;
        DF.state.info = null;
        show('proto');
      });
      await panel.waitForSelector('#proto-analyse');
      const noPick = await stateText();
      check('before a pick, the state line says to pick an element', /^Pick an element/.test(noPick), noPick);
      await panel.evaluate(async () => {
        const d = await call('selectBySelector', 'h1');
        DF.state.h = d.h;
        DF.state.info = d;
        show('proto');
      });
      await panel.waitForSelector('#proto-analyse');
      const picked = await stateText();
      check('after a pick, the state line says nothing is applied yet and what to do', /Nothing is applied yet\. Change a value/.test(picked), picked);
      await panel.click('#proto-analyse');
      await panel.waitForSelector('#proto-analysis');
      check('analysis reads the page\'s theme and the element\'s layout', /theme variable/.test(await panel.locator('#proto-analysis').innerText()));
      // Pressing Analyse again must show that something happened, even when the result is the same.
      const analysedAt = () => panel.locator('#proto-analysed-at').innerText().catch(() => '');
      const firstAt = await analysedAt();
      check('the analysis says when it was made', /^Analysed at \d/.test(firstAt), firstAt);
      await panel.waitForTimeout(1100);
      const during = await panel.evaluate(() => {
        const b = document.querySelector('#proto-analyse');
        b.click();
        return { disabled: b.disabled, text: b.textContent };
      });
      check('while it runs, the button is disabled and says Analysing…', during.disabled && /^Analysing/.test(during.text), JSON.stringify(during));
      await panel.waitForFunction(() => !document.querySelector('#proto-analyse').disabled, null, { timeout: 15000 });
      const secondAt = await analysedAt();
      check('a second Analyse shows a new time', /^Analysed at \d/.test(secondAt) && secondAt !== firstAt, firstAt + ' -> ' + secondAt);
      // A failed analysis is shown, not swallowed.
      const failed = await panel.evaluate(async () => {
        const real = window.call;
        window.call = (name, ...a) => (name === 'protoAnalyze' ? Promise.reject(new Error('test failure')) : real(name, ...a));
        try {
          document.querySelector('#proto-analyse').click();
          for (let i = 0; i < 50 && !document.querySelector('#proto-analysis-error'); i++) await new Promise((r) => setTimeout(r, 100));
        } finally {
          window.call = real;
        }
        const e = document.querySelector('#proto-analysis-error');
        return { error: e ? e.textContent : '', enabled: !document.querySelector('#proto-analyse').disabled, kept: !!document.querySelector('#proto-analysis') };
      });
      check('a failed analysis says so, keeps the earlier result and frees the button', /Could not analyse.*test failure/.test(failed.error) && failed.enabled && failed.kept, JSON.stringify(failed));
      await panel.click('#proto-analyse');
      await panel.waitForFunction(() => !document.querySelector('#proto-analyse').disabled && !document.querySelector('#proto-analysis-error'), null, { timeout: 15000 });
      // The framework is named from the page's own CSS or file names. Class names that many hand-made
      // sites use (card, row, btn, flex) are not enough.
      const frameworksWith = async (html) => {
        await target.evaluate((x) => document.body.insertAdjacentHTML('beforeend', x), html);
        // Wait until each added stylesheet has loaded (or failed), so it is in document.styleSheets.
        await target.waitForFunction(() => [...document.querySelectorAll('link.df-fw')].every((l) => l.sheet), null, { timeout: 5000 }).catch(() => {});
        const r = await panel.evaluate(() => call('protoAnalyze', null));
        await target.evaluate(() => document.querySelectorAll('.df-fw').forEach((n) => n.remove()));
        return r.theme.frameworks.join(',');
      };
      const many = (cls) => ('<div class="df-fw ' + cls + '">x</div>').repeat(12);
      const crossSheet = '<link class="df-fw" rel="stylesheet" href="' + vuln.replace('127.0.0.1', 'example.com') + 'static/site.css">';
      const fw = {
        common: await frameworksWith(many('card') + many('row') + many('btn') + many('container')),
        twLike: await frameworksWith(many('flex p-4 rounded')),
        bs5: await frameworksWith('<style class="df-fw">:root { --bs-blue: #0d6efd; }</style>'),
        bs4: await frameworksWith('<style class="df-fw">.navbar-expand-lg { display: flex } .col-md-6 { width: 50% }</style>'),
        bsFile: await frameworksWith('<link class="df-fw" rel="stylesheet" href="/static/bootstrap.min.css">'),
        tw: await frameworksWith('<style class="df-fw">*, ::before { --tw-ring-offset-width: 0px; }</style>'),
        crossCommon: await frameworksWith(crossSheet + many('card') + many('row btn')),
        crossBs: await frameworksWith(crossSheet + many('col-md-6') + many('btn btn-primary')),
        // Bootstrap 6 has class names such as md:flex too. With Bootstrap found in the CSS, a font
        // stylesheet that cannot be read does not turn on the class-name guess.
        crossFound: await frameworksWith(crossSheet + '<style class="df-fw">:root { --bs-blue: #0d6efd; }</style>' + many('md:flex hover:underline text-lg')),
      };
      check('common class names (card, row, btn, container) are not taken for Bootstrap', fw.common === '', JSON.stringify(fw));
      check('Tailwind-like class names with no Tailwind CSS are not taken for Tailwind', fw.twLike === '', JSON.stringify(fw));
      check("Bootstrap is named from its CSS: the --bs- variables, or selectors only it uses", fw.bs5 === 'Bootstrap' && fw.bs4 === 'Bootstrap', JSON.stringify(fw));
      check('Bootstrap is named from a stylesheet called bootstrap.min.css', fw.bsFile === 'Bootstrap', JSON.stringify(fw));
      check('Tailwind is named from its CSS (--tw- variables)', fw.tw === 'Tailwind CSS', JSON.stringify(fw));
      check('with a stylesheet that cannot be read, only class names unique to Bootstrap count', fw.crossCommon === '' && fw.crossBs === 'Bootstrap', JSON.stringify(fw));
      check('class names are not guessed from when the CSS already names the framework', fw.crossFound === 'Bootstrap', JSON.stringify(fw));
      const analysed = await stateText();
      check('after Analyse, the state line says the page was analysed, not that something failed', /^Page analysed\. Nothing is applied yet/.test(analysed), analysed);
      await panel.fill('#proto-color', '#ff0000');
      await panel.dispatchEvent('#proto-color', 'change');
      await panel.waitForTimeout(500);
      const redNow = await target.evaluate(() => getComputedStyle(document.querySelector('h1')).color);
      check('the visual dashboard changes the element on the page', redNow === 'rgb(255, 0, 0)', redNow);
      check('once a change shows, the state line says so', /showing on the page/.test(await stateText()));
      check('the generated CSS is shown', /color: #ff0000 !important/.test(await panel.locator('#proto-generated').innerText()));
      const dom = await target.evaluate(() => document.querySelectorAll('style').length + ':' + document.adoptedStyleSheets.length);
      check('the preview adds no element to the page\'s DOM', dom.split(':')[0] === (await target.evaluate(() => window.__before)).split(':')[0], dom);
      await panel.click('#proto-toggle');
      await panel.waitForTimeout(250);
      check('"Show original" brings back the site\'s own colour', (await target.evaluate(() => getComputedStyle(document.querySelector('h1')).color)) === origColor);
      await panel.click('#proto-toggle');
      await panel.click('#proto-mode-code');
      await panel.waitForSelector('#proto-css');
      await panel.fill('#proto-css', 'h1 { letter-spacing: 7px; }');
      await panel.waitForTimeout(600);
      check('the code editor applies CSS and wins over the site (important by default)', (await target.evaluate(() => getComputedStyle(document.querySelector('h1')).letterSpacing)) === '7px', (await panel.locator('#proto-result').innerText()) + ' | sheets: ' + JSON.stringify(await target.evaluate(() => [...document.adoptedStyleSheets].map((s) => [...s.cssRules].map((r) => r.cssText).join(' ')))) + ' | ls=' + (await target.evaluate(() => getComputedStyle(document.querySelector('h1')).letterSpacing)));
      await panel.click('#proto-new');
      await panel.waitForTimeout(400);
      check('a new variant starts from the original page', (await target.evaluate(() => getComputedStyle(document.querySelector('h1')).letterSpacing)) !== '7px');
      await panel.selectOption('#proto-variant', '0');
      await panel.waitForTimeout(500);
      check('switching variants re-applies the other one', (await target.evaluate(() => getComputedStyle(document.querySelector('h1')).letterSpacing)) === '7px');
      await panel.check('#proto-allowjs');
      await panel.fill('#proto-js', "document.querySelector('h1').setAttribute('data-proto', 'yes');");
      await panel.click('#proto-run-js');
      await panel.waitForTimeout(400);
      check('JavaScript, once allowed, runs in the page', (await target.evaluate(() => document.querySelector('h1').getAttribute('data-proto'))) === 'yes');
      await panel.fill('#proto-js', 'this is not valid javascript (((');
      await panel.click('#proto-run-js');
      await panel.waitForTimeout(300);
      check('a script error is reported, not swallowed', /did not run|threw/.test(await panel.locator('#proto-result').innerText()));
      await panel.click('#proto-reset');
      await panel.waitForTimeout(500);
      check('Reset page restores the original', (await target.evaluate(() => getComputedStyle(document.querySelector('h1')).color)) === origColor && (await target.evaluate(() => getComputedStyle(document.querySelector('h1')).letterSpacing)) !== '7px');
      await panel.fill('#proto-css', 'body { outline: 3px solid rgb(1, 2, 3); }');
      await panel.waitForTimeout(600);
      await target.reload();
      check('nothing from the prototype is left after a reload', (await target.evaluate(() => getComputedStyle(document.body).outlineColor)) !== 'rgb(1, 2, 3)' && (await target.evaluate(() => document.adoptedStyleSheets.length)) === 0);
      await target.close();
      await panel.close();
    }

    /* ---------- Builder ---------- */
    console.log('\nBuilder');
    if (run('Builder')) {
      const { panel, target } = await openPanel(env, vuln);
      await target.evaluate(() => {
        document.body.insertAdjacentHTML(
          'afterbegin',
          '<main id="bm" style="padding:40px 0"><h2 id="b-anchor" style="height:120px;margin:0">Anchor</h2><p id="b-after">After</p></main>' +
            // A form whose controls are named after DOM methods the agent uses to insert nodes.
            '<form id="clob"><input name="insertBefore"><input name="appendChild"><input name="parentNode"><input name="nextSibling"></form>' +
            '<button id="b-page-btn" onclick="window.__pageClicks=(window.__pageClicks||0)+1">page button</button>'
        );
        window.scrollTo(0, 0);
      });
      const sheetsBefore = await target.evaluate(() => document.adoptedStyleSheets.length);
      await panel.evaluate(() => show('build'));
      await panel.waitForSelector('.build-card');
      check('the library lists nine sections', (await panel.locator('.build-card').count()) === 9);
      // The list is filled after the cards are drawn (it asks the page), so wait for it.
      check('with nothing added, the list says so', await panel.locator('#build-none').waitFor({ timeout: 5000 }).then(() => true, () => false));

      // Place a hero with a real mouse: top half of the anchor means above it.
      await panel.click('.build-card[data-section="hero"] >> text=Place on page');
      await panel.waitForFunction(() => /blue line/.test(document.querySelector('#build-state').textContent), null, { timeout: 5000 }).catch(() => {});
      check('the panel explains how to place it', /blue line/.test(await panel.locator('#build-state').innerText()));
      const box = await target.locator('#b-anchor').boundingBox();
      await target.bringToFront();
      await target.mouse.move(box.x + 20, box.y + 15);
      await target.waitForTimeout(150);
      check('while placing, the guide line is drawn on the page', await target.evaluate(() => !!document.getElementById('__df_build_host')));
      check('the page agent is placing', (await panel.evaluate(() => call('builderState'))).placing === true);
      await target.mouse.click(box.x + 20, box.y + 15);
      await target.waitForTimeout(400);
      const hero = await target.evaluate(() => {
        const s = document.querySelector('[data-df-build]');
        return s && { cls: s.className, next: s.nextElementSibling && s.nextElementSibling.id, h1: s.querySelector('h1').textContent, pad: getComputedStyle(s).paddingTop, scripts: s.querySelectorAll('script').length };
      });
      check('the click put the hero above the element under the mouse', hero && hero.next === 'b-anchor' && /dfb-hero/.test(hero.cls), JSON.stringify(hero));
      check('the section is styled from its own CSS', hero && hero.pad === '80px', JSON.stringify(hero));
      check('the click did not reach the page', (await target.evaluate(() => window.__pageClicks || 0)) === 0);
      // Link rules a site sets with more weight than a class (Wikipedia's skin uses a:not([role=button]))
      // must not recolour the section's buttons: blue text on a blue button cannot be read.
      const btnColours = await target.evaluate(() => {
        const st = document.createElement('style');
        st.id = 'b-site-links';
        st.textContent = 'a:not([role=button]):not(.x){color:rgb(51,102,204);text-decoration:underline} a:not([role=button]):not(.x):visited{color:rgb(106,96,176)}';
        document.head.append(st);
        const pick = (sel) => {
          const cs = getComputedStyle(document.querySelector('[data-df-build] ' + sel));
          return { color: cs.color, bg: cs.backgroundColor, line: cs.textDecorationLine };
        };
        const r = { primary: pick('[class*="__btn--primary"]'), secondary: pick('[class*="__btn--secondary"]') };
        st.remove();
        return r;
      });
      check('site link rules do not recolour the section buttons', btnColours.primary.color === 'rgb(255, 255, 255)' && btnColours.secondary.color === btnColours.primary.bg && btnColours.primary.line === 'none', JSON.stringify(btnColours));
      await panel.bringToFront();
      await panel.waitForSelector('#build-list table');
      check('the panel lists the placed section', /Hero/.test(await panel.locator('#build-list').innerText()));

      // Esc cancels placing and leaves the page alone.
      await panel.click('.build-card[data-section="footer"] >> text=Place on page');
      await panel.waitForFunction(() => /blue line/.test(document.querySelector('#build-state').textContent) && /Footer/.test(document.querySelector('#build-state').textContent), null, { timeout: 5000 }).catch(() => {});
      await target.bringToFront();
      await target.mouse.move(box.x + 20, box.y + 100);
      await target.keyboard.press('Escape');
      await target.waitForTimeout(300);
      check('Esc ends placing without adding anything', (await target.evaluate(() => document.querySelectorAll('[data-df-build]').length)) === 1 && (await panel.evaluate(() => call('builderState'))).placing === false);
      await panel.waitForFunction(() => !/blue line/.test(document.querySelector('#build-state').textContent), null, { timeout: 3000 }).catch(() => {});
      check('after Esc the Builder no longer tells you to move the mouse over the page', !/blue line|Esc to cancel/.test(await panel.locator('#build-state').innerText()), await panel.locator('#build-state').innerText());
      await target.click('#b-page-btn');
      check('after placing ends, clicks reach the page again', (await target.evaluate(() => window.__pageClicks || 0)) === 1);

      // Add at the end of the page; its form must not send anything.
      await panel.bringToFront();
      await panel.click('.build-card[data-section="contact"] >> text=Add at the end');
      await panel.waitForTimeout(300);
      const last = await target.evaluate(() => document.body.lastElementChild.getAttribute('data-df-build') && document.body.lastElementChild.className);
      check('"Add at the end" puts the section last in the page', /dfb-contact/.test(last || ''), last);
      const narrow = await target.evaluate(() => getComputedStyle(document.querySelector('.dfb-contact__inner')).maxWidth);
      check("a section's own width wins over the shared rules", narrow === '576px', narrow);
      const urlBefore = target.url();
      await target.evaluate(() => {
        const f = document.querySelector('.dfb-contact form');
        f.querySelectorAll('input,textarea').forEach((i) => (i.value = i.type === 'email' ? 'a@b.test' : 'x'));
      });
      await target.click('.dfb-contact button[type="submit"]');
      await target.waitForTimeout(400);
      check('the inserted contact form does not submit', target.url() === urlBefore && (await target.evaluate(() => !!document.querySelector('.dfb-contact'))));

      // A hostile tree is cleaned again on the page, and DOM methods shadowed by a form do not matter.
      const evil = await panel.evaluate(() =>
        call(
          'builderInsert',
          {
            kind: 'evil',
            name: 'Evil',
            tree: { t: 'section', k: [{ t: 'script', k: ['window.__pwned=1'] }, { t: 'a', a: { href: 'javascript:window.__pwned=2', onclick: 'window.__pwned=3' }, k: ['x'] }, { t: 'img', a: { src: 'x.png', onerror: 'window.__pwned=4' } }, { t: 'iframe', a: { src: 'https://example.com' } }, { t: 'p', k: ['<b onmouseover=1>text</b>'] }] },
            css: '',
          },
          { selector: '#clob', where: 'after' }
        )
      );
      await target.waitForTimeout(300);
      const evilOnPage = await target.evaluate(() => {
        const s = document.querySelector('[data-df-build="' + 'b' + document.querySelectorAll('[data-df-build]').length + '"]') || document.querySelector('.dfb-evil');
        return { prev: s.previousElementSibling && s.previousElementSibling.id, script: s.querySelectorAll('script,iframe').length, href: s.querySelector('a').getAttribute('href'), onclick: s.querySelector('a').getAttribute('onclick'), onerror: s.querySelector('img').getAttribute('onerror'), text: s.querySelector('p').textContent, pwned: window.__pwned || 0 };
      });
      check('a hostile section loses script, iframe, handlers and javascript: links', evilOnPage.script === 0 && evilOnPage.href === null && evilOnPage.onclick === null && evilOnPage.onerror === null && evilOnPage.pwned === 0, JSON.stringify(evilOnPage));
      check('markup inside text stays text', evilOnPage.text === '<b onmouseover=1>text</b>');
      check('the panel is told what was left out', evil.removed.length >= 4, JSON.stringify(evil.removed));
      check('inserting next to a form with clobbering names works', evilOnPage.prev === 'clob', JSON.stringify(evilOnPage));

      // Copy text: the Tailwind version has no DevForge classes, the CSS version carries its styles.
      const code = await panel.evaluate(() => ({ css: builderCode(DFSections.byId('pricing'), 'css'), tw: builderCode(DFSections.byId('pricing'), 'tw') }));
      check('the HTML and CSS copy includes the scoped styles', /^<style>/.test(code.css) && /dfb-pricing__plan/.test(code.css));
      check('the Tailwind copy uses only Tailwind classes', /class="[^"]*rounded-lg/.test(code.tw) && !/dfb/.test(code.tw));

      // Move, copy, hide, remove; each change can be undone and done again.
      await panel.evaluate(() => show('build'));
      await panel.waitForSelector('#build-list table');
      const heroRow = () => panel.locator('#build-list tr', { hasText: 'Hero' }).first();
      const rowBtn = (name) => heroRow().getByRole('button', { name, exact: true });
      const heroAt = () =>
        target.evaluate(() => {
          const all = document.querySelectorAll('.dfb-hero');
          const s = all[0];
          return s && { n: all.length, prev: s.previousElementSibling && s.previousElementSibling.id, next: s.nextElementSibling && s.nextElementSibling.id, display: getComputedStyle(s).display };
        });
      const settle = () => panel.waitForTimeout(250);
      // Things the page does not draw are skipped, so one press always moves the section past something visible.
      await target.evaluate(() => document.querySelector('#b-anchor').insertAdjacentHTML('afterend', '<script>/* x */</script><div id="b-gone" style="display:none">gone</div>'));
      check('the list of changes names each section added', /Added Hero/.test(await panel.locator('#build-changes').innerText()), await panel.locator('#build-history').innerText());
      await rowBtn('Move Hero down').click();
      await settle();
      check('Down moves the section below the next element', (await heroAt()).prev === 'b-anchor', JSON.stringify(await heroAt()));
      await panel.click('#build-undo');
      await settle();
      check('Undo puts a moved section back', (await heroAt()).next === 'b-anchor', JSON.stringify(await heroAt()));
      await panel.click('#build-redo');
      await settle();
      check('Redo moves it again', (await heroAt()).prev === 'b-anchor', JSON.stringify(await heroAt()));
      await rowBtn('Move Hero down').click();
      await settle();
      check('Down skips scripts and hidden elements', (await heroAt()).prev === 'b-after', JSON.stringify(await heroAt()));
      await panel.click('#build-undo');
      await settle();
      await rowBtn('Move Hero up').click();
      await settle();
      check('Up moves it back above', (await heroAt()).next === 'b-anchor', JSON.stringify(await heroAt()));
      await rowBtn('Move Hero up').click();
      await settle();
      check('Up on the first section says so and changes nothing', /already first/.test(await panel.locator('#status-text').innerText()) && (await heroAt()).next === 'b-anchor', await panel.locator('#status-text').innerText());

      await rowBtn('Duplicate').click();
      await settle();
      const dup = await target.evaluate(() => {
        const all = [...document.querySelectorAll('.dfb-hero')];
        return { n: all.length, adjacent: all.length === 2 && all[0].nextElementSibling === all[1], ids: new Set(all.map((e) => e.dataset.dfBuild)).size };
      });
      check('Duplicate puts a copy right below the section', dup.n === 2 && dup.adjacent && dup.ids === 2, JSON.stringify(dup));
      check('the copy is listed', await settled(panel, () => [...document.querySelectorAll('#build-list tr')].filter((r) => /Hero/i.test(r.textContent)).length === 2, null, 4000));
      await panel.click('#build-undo');
      await settle();
      check('Undo takes the copy away', (await heroAt()).n === 1 && (await panel.locator('#build-list tr', { hasText: 'Hero' }).count()) === 1);

      await rowBtn('Hide').click();
      await settle();
      check('Hide hides the section and the list says so', (await heroAt()).display === 'none' && /hidden/.test(await heroRow().innerText()) && (await rowBtn('Show').isDisabled()), await heroRow().innerText());
      await rowBtn('Unhide').click();
      await settle();
      check('Unhide shows it again', (await heroAt()).display !== 'none');
      await panel.click('#build-undo');
      await settle();
      check('Undo of Unhide hides it again', (await heroAt()).display === 'none');
      await panel.click('#build-undo');
      await settle();
      check('Undo of Hide shows it', (await heroAt()).display !== 'none');
      await panel.click('#build-redo');
      await settle();
      check('Redo hides it again', (await heroAt()).display === 'none' && /Hid Hero/.test(await panel.locator('#build-history').innerText()));
      await panel.click('#build-undo');
      await settle();

      await rowBtn('Remove').click();
      await settle();
      check('Remove takes it off the page', !(await heroAt()));
      await panel.click('#build-undo');
      await settle();
      check('Undo puts a removed section back in the same place', ((await heroAt()) || {}).next === 'b-anchor' && /Hero/.test(await panel.locator('#build-list').innerText()), JSON.stringify(await heroAt()));

      const countAll = () => target.evaluate(() => ({ n: document.querySelectorAll('[data-df-build]').length, sheets: document.adoptedStyleSheets.length }));
      const before = await countAll();
      await panel.click('#build-clear');
      await settle();
      check('Remove all takes every section off', (await countAll()).n === 0);
      await panel.click('#build-undo');
      await settle();
      const back = await countAll();
      check('one undo brings every section and its styles back', back.n === before.n && back.sheets === before.sheets && ((await heroAt()) || {}).next === 'b-anchor', JSON.stringify({ before, back }));
      check('each comes back in its own place', await target.evaluate(() => document.querySelector('#clob').nextElementSibling.hasAttribute('data-df-build') && /dfb-contact/.test(document.body.lastElementChild.className)));

      // Dragging on the page: a grip appears on the section under the mouse; drop it below "After".
      await target.evaluate(() => {
        window.__htmlClicks = 0;
        document.documentElement.addEventListener('click', () => window.__htmlClicks++);
        window.scrollTo(0, 0);
      });
      await panel.click('#build-arrange');
      await settle();
      check('the drag button shows it is on', (await panel.getAttribute('#build-arrange', 'aria-pressed')) === 'true' && (await panel.evaluate(() => call('builderState'))).arranging === true);
      await target.bringToFront();
      // The grip sits 4 px inside the section's top left corner.
      const gripPoint = async () => {
        const b = await target.locator('.dfb-hero').boundingBox();
        return [Math.max(4, b.x + 4) + 12, Math.max(4, b.y + 4) + 8];
      };
      const pointAt = async ([x, y]) => {
        await target.mouse.move(x + 30, y + 30);
        await target.mouse.move(x, y);
        await target.waitForTimeout(150);
      };
      const gripShown = ([x, y]) => target.evaluate(([px, py]) => (document.elementFromPoint(px, py) || {}).id === '__df_build_host', [x, y]);
      const g1 = await gripPoint();
      await pointAt(g1);
      check('pointing at a section shows its drag grip', await gripShown(g1));
      const ab = await target.locator('#b-after').boundingBox();
      // The gap opens where the section will land and the content below moves down, so aim the way a
      // person does: look again where the target is now, until the gap sits right below it.
      const aimBelow = async (sel) => {
        for (let i = 0; i < 5; i++) {
          const b = await target.locator(sel).boundingBox();
          await target.mouse.move(b.x + 20, b.y + b.height * 0.8, { steps: 4 });
          await target.waitForTimeout(80);
          if (await target.evaluate((s) => { const g = document.getElementById('__df_build_gap'); return !!g && g.previousElementSibling === document.querySelector(s); }, sel)) return true;
        }
        return false;
      };
      const dragLook = () =>
        target.evaluate(() => {
          const s = document.querySelector('.dfb-hero');
          return { gap: !!document.getElementById('__df_build_gap'), opacity: getComputedStyle(s).opacity, select: getComputedStyle(document.documentElement).userSelect, text: String(getSelection()) };
        });
      await target.mouse.down();
      const aimed = await aimBelow('#b-after');
      const during = await dragLook();
      check('while dragging, a gap opens below the element under the mouse', aimed && during.gap, JSON.stringify(during));
      check('while dragging, the section is dimmed and page text cannot be selected', during.opacity === '0.35' && during.select === 'none', JSON.stringify(during));
      await target.mouse.up();
      await target.waitForTimeout(400);
      check('dropping the grip below an element moves the section there', (await heroAt()).prev === 'b-after', JSON.stringify(await heroAt()));
      const afterDrop = await dragLook();
      check('after the drop the gap is gone and the section and page look as before', !afterDrop.gap && afterDrop.opacity === '1' && afterDrop.select !== 'none' && afterDrop.text === '', JSON.stringify(afterDrop));
      check('letting go does not click the page', (await target.evaluate(() => window.__htmlClicks)) === 0);
      // Read before the panel comes to the front: bringing it forward redraws the list on its own.
      const told = await panel.waitForFunction(() => /Section moved/.test(document.querySelector('#status-text').textContent) && /Moved Hero/.test(document.querySelector('#build-history').textContent), null, { timeout: 3000 }).then(() => true, () => false);
      check('the panel is told about the drag at once', told, await panel.evaluate(() => document.querySelector('#status-text').textContent + ' | ' + document.querySelector('#build-history').textContent));
      await panel.bringToFront();
      await panel.waitForFunction(() => /Moved Hero/.test(document.querySelector('#build-history').textContent), null, { timeout: 3000 }).catch(() => {});
      check('the panel lists the drag as a change', /Moved Hero/.test(await panel.locator('#build-history').innerText()));
      await panel.click('#build-undo');
      await settle();
      check('Undo puts a dragged section back', (await heroAt()).next === 'b-anchor', JSON.stringify(await heroAt()));

      // Esc while dragging leaves the section where it is. Dragging must still be on for this to mean anything.
      check('dragging stays on after a section was moved', (await panel.evaluate(() => call('builderState'))).arranging === true && (await panel.getAttribute('#build-arrange', 'aria-pressed')) === 'true');
      await target.bringToFront();
      const g2 = await gripPoint();
      await pointAt(g2);
      check('the grip shows again before the second drag', await gripShown(g2));
      await target.mouse.down();
      await target.mouse.move(ab.x + 20, ab.y + ab.height * 0.8, { steps: 6 });
      await target.keyboard.press('Escape');
      await target.mouse.up();
      await target.waitForTimeout(300);
      check('Esc while dragging cancels the move', (await heroAt()).next === 'b-anchor', JSON.stringify(await heroAt()));
      await target.click('#b-page-btn');
      check('after a drag ends, clicks reach the page again', (await target.evaluate(() => window.__pageClicks || 0)) === 2);

      await panel.bringToFront();
      await panel.click('#build-arrange');
      await settle();
      check('the drag button turns dragging off', (await panel.getAttribute('#build-arrange', 'aria-pressed')) === 'false' && (await panel.evaluate(() => call('builderState'))).arranging === false);
      await panel.click('#build-arrange');
      await settle();
      await panel.evaluate(() => show('home'));
      await settle();
      check('leaving the Builder tab turns dragging off', (await panel.evaluate(() => call('builderState'))).arranging === false);

      // Grab a section anywhere, not only by the grip. A plain click still reaches the page.
      await panel.evaluate(() => show('build'));
      await panel.waitForSelector('#build-arrange');
      await panel.click('#build-arrange');
      await settle();
      await target.bringToFront();
      await target.evaluate(() => window.scrollTo(0, 0));
      const h1 = await target.locator('.dfb-hero h1').boundingBox();
      const mid = [h1.x + h1.width / 2, h1.y + h1.height / 2];
      const clicksBefore = await target.evaluate(() => window.__htmlClicks);
      await pointAt(mid);
      await target.mouse.down();
      await target.mouse.up();
      await target.waitForTimeout(200);
      check('a plain click on a section while dragging is on still reaches the page', (await target.evaluate(() => window.__htmlClicks)) === clicksBefore + 1 && (await heroAt()).next === 'b-anchor');
      await target.mouse.move(mid[0], mid[1]);
      await target.mouse.down();
      await target.mouse.move(mid[0] + 2, mid[1] + 2);
      await target.waitForTimeout(80);
      check('a small movement does not start a drag', !(await dragLook()).gap && (await dragLook()).opacity === '1');
      const aimed2 = await aimBelow('#b-after');
      await target.mouse.up();
      await target.waitForTimeout(400);
      check('pressing anywhere on a section and dragging moves it', aimed2 && (await heroAt()).prev === 'b-after', JSON.stringify(await heroAt()));
      check('no page text is selected after dragging from a heading', (await dragLook()).text === '');
      await panel.evaluate(() => call('builderUndo'));
      check('undo puts it back', (await heroAt()).next === 'b-anchor');

      // Near the bottom of the window the page scrolls by itself while dragging.
      await target.evaluate(() => document.body.insertAdjacentHTML('beforeend', '<div id="b-tall" style="height:3000px"></div>'));
      await target.evaluate(() => window.scrollTo(0, 0));
      const vh = await target.evaluate(() => innerHeight);
      const h1b = await target.locator('.dfb-hero h1').boundingBox();
      await pointAt([h1b.x + 30, h1b.y + 10]);
      await target.mouse.down();
      await target.mouse.move(h1b.x + 30, h1b.y + 40, { steps: 3 });
      await target.mouse.move(h1b.x + 30, vh - 8, { steps: 6 });
      await target.waitForTimeout(700);
      const scrolled = await target.evaluate(() => scrollY);
      await target.keyboard.press('Escape');
      await target.mouse.up();
      await target.waitForTimeout(200);
      check('dragging near the bottom edge scrolls the page', scrolled > 100, String(scrolled));
      check('Esc after scrolling leaves the section where it was', (await heroAt()).next === 'b-anchor' && !(await dragLook()).gap);
      await target.evaluate(() => {
        document.getElementById('b-tall').remove();
        window.scrollTo(0, 0);
      });

      // Editing text on the page.
      await panel.bringToFront();
      await panel.evaluate(() => show('build'));
      await panel.waitForSelector('#build-edit');
      await panel.click('#build-edit');
      await settle();
      const es = await panel.evaluate(() => call('builderState'));
      check('the edit button turns editing on and dragging off', es.editing === true && es.arranging === false && (await panel.getAttribute('#build-edit', 'aria-pressed')) === 'true');
      await target.bringToFront();
      const oldTitle = await target.evaluate(() => document.querySelector('.dfb-hero h1').textContent);
      await target.evaluate(() => {
        window.__pageKeys = 0;
        document.addEventListener('keydown', () => window.__pageKeys++);
      });
      const t1 = await target.locator('.dfb-hero h1').boundingBox();
      await target.mouse.click(t1.x + t1.width / 2, t1.y + t1.height / 2);
      await target.waitForTimeout(150);
      check('clicking text in a section makes it editable', await target.evaluate(() => document.querySelector('.dfb-hero h1').getAttribute('contenteditable') === 'plaintext-only' && document.activeElement === document.querySelector('.dfb-hero h1')));
      await target.keyboard.type(' today');
      await target.keyboard.press('Enter');
      await target.waitForTimeout(200);
      const edited = await target.evaluate(() => ({ text: document.querySelector('.dfb-hero h1').textContent, ce: document.querySelector('.dfb-hero [contenteditable]') }));
      check('Enter keeps the new text', edited.text === oldTitle + ' today' && !edited.ce, JSON.stringify(edited));
      check('typing does not reach the page keyboard handlers', (await target.evaluate(() => window.__pageKeys)) === 0);
      const toldEdit = await panel.waitForFunction(() => /Text changed/.test(document.querySelector('#status-text').textContent) && /Edited text in Hero/.test(document.querySelector('#build-history').textContent), null, { timeout: 3000 }).then(() => true, () => false);
      check('the panel is told about the edit and lists it', toldEdit);
      await target.mouse.click(t1.x + t1.width / 2, t1.y + t1.height / 2);
      await target.keyboard.press('Control+A');
      await target.keyboard.type('zzz');
      await target.keyboard.press('Escape');
      await target.waitForTimeout(150);
      check('Esc puts the old text back', (await target.evaluate(() => document.querySelector('.dfb-hero h1').textContent)) === oldTitle + ' today');
      const hash = await target.evaluate(() => location.hash);
      const link = await target.locator('.dfb-hero a').first().boundingBox();
      await target.mouse.click(link.x + link.width / 2, link.y + link.height / 2);
      await target.waitForTimeout(150);
      check('a link in a section does not open while editing', (await target.evaluate(() => location.hash)) === hash);
      await target.keyboard.press('Escape');
      const sec = await target.locator('.dfb-hero').boundingBox();
      await target.mouse.click(sec.x + 3, sec.y + 3);
      await target.waitForTimeout(100);
      check('the section box itself is not editable', await target.evaluate(() => !document.querySelector('[data-df-build][contenteditable], [data-df-build] [contenteditable]')));
      await panel.click('#build-undo');
      await settle();
      check('Undo puts the old text back', (await target.evaluate(() => document.querySelector('.dfb-hero h1').textContent)) === oldTitle);
      await panel.click('#build-redo');
      await settle();
      check('Redo brings the edit back', (await target.evaluate(() => document.querySelector('.dfb-hero h1').textContent)) === oldTitle + ' today');
      await rowBtn('Duplicate').click();
      await settle();
      check('Duplicate copies the edited text', await target.evaluate((t) => [...document.querySelectorAll('.dfb-hero h1')].every((e) => e.textContent === t) && document.querySelectorAll('.dfb-hero').length === 2, oldTitle + ' today'));
      await panel.click('#build-undo');
      await settle();
      await panel.click('#build-undo');
      await settle();
      check('two undos remove the copy and the edit', (await heroAt()).n === 1 && (await target.evaluate(() => document.querySelector('.dfb-hero h1').textContent)) === oldTitle);

      // The style panel of a placed section.
      const heroLook = () => target.evaluate(() => { const s = document.querySelector('.dfb-hero'); const c = getComputedStyle(s); const b = s.querySelector('[class*="__btn"]'); return { bg: c.backgroundColor, color: c.color, pad: c.paddingTop, side: c.paddingLeft, align: c.textAlign, btn: b ? getComputedStyle(b).borderTopLeftRadius : '', inline: s.getAttribute('style') || '' }; });
      const doneCount = () => panel.evaluate(async () => (await call('builderHistory')).done.length);
      const setInput = (sel, v, evs) => panel.evaluate(([s, val, names]) => { const e = document.querySelector(s); e.value = val; for (const n of names) e.dispatchEvent(new Event(n, { bubbles: true })); }, [sel, v, evs]);
      const look0 = await heroLook();
      await rowBtn('Style Hero').click();
      await panel.waitForSelector('#build-style', { timeout: 3000 });
      check('Style opens the style panel for that section', /Style of Hero/.test(await panel.locator('#build-style legend').innerText()) && (await rowBtn('Style Hero').getAttribute('aria-expanded')) === 'true');
      // The panel opens below the list, often out of sight: it is scrolled into view and its first control gets focus.
      const boxSeen = await panel.evaluate(() => { const r = document.querySelector('#build-style').getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight - 100 && document.activeElement === document.querySelector('#build-style-dfb-bg'); });
      check('the style panel is scrolled into view and its first control has focus', boxSeen);
      // With the site's colours matched, the softer text is a color-mix(); the picker must show the colour the page shows.
      const leadHex = await target.evaluate(() => {
        const c = getComputedStyle(document.querySelector('.dfb-hero [class*="__lead"]')).color;
        let m = /^rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(c);
        let rgb = m && [m[1], m[2], m[3]].map(Number);
        if (!rgb && (m = /^color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)/.exec(c))) rgb = [m[1], m[2], m[3]].map((x) => Number(x) * 255);
        return rgb ? '#' + rgb.map((x) => Math.round(x).toString(16).padStart(2, '0')).join('') : c;
      });
      const mutedShown = await panel.inputValue('#build-style-dfb-muted');
      check('the colour pickers show the colours the page shows', mutedShown === leadHex, mutedShown + ' vs ' + leadHex);
      check('the panel starts from what the page shows', (await panel.inputValue('#build-style-padding-block')) === String(parseInt(look0.pad, 10)) && (await panel.inputValue('#build-style-dfb-bg')) === '#ffffff', await panel.inputValue('#build-style-padding-block') + ' ' + look0.pad);
      const n0 = await doneCount();
      await setInput('#build-style-dfb-bg', '#ff0000', ['input']);
      await settle();
      check('a colour shows on the page while it is picked', (await heroLook()).bg === 'rgb(255, 0, 0)' && (await doneCount()) === n0);
      await setInput('#build-style-dfb-bg', '#00aa00', ['input', 'change']);
      await settle();
      check('letting go of the colour keeps it as one change', (await heroLook()).bg === 'rgb(0, 170, 0)' && (await doneCount()) === n0 + 1 && /Changed the style of Hero/.test(await panel.locator('#build-changes').innerText()));
      for (const v of ['10', '20', '30']) await setInput('#build-style-padding-block', v, ['input']);
      await settle();
      check('moving a slider changes the page at once', (await heroLook()).pad === '30px' && (await panel.locator('#build-style output').first().innerText()) !== '');
      await setInput('#build-style-padding-block', '40', ['input', 'change']);
      await settle();
      check('one slider move is one change', (await heroLook()).pad === '40px' && (await doneCount()) === n0 + 2);
      await setInput('#build-style-padding-inline', '0', ['input', 'change']);
      await setInput('#build-style-dfb-radius', '20', ['input', 'change']);
      await setInput('#build-style-text-align', 'center', ['change']);
      await settle();
      const l2 = await heroLook();
      check('sides, corners and alignment change', l2.side === '0px' && l2.btn === '20px' && l2.align === 'center', JSON.stringify(l2));
      // A site that colours its headings itself (Wikipedia does) must not keep them from the section's text colour.
      await target.evaluate(() => document.head.insertAdjacentHTML('beforeend', '<style id="b-hcol">h1,h2,.x h1{color:rgb(1,2,3)}</style>'));
      const textColours = () => target.evaluate(() => { const s = document.querySelector('.dfb-hero'); return { h1: getComputedStyle(s.querySelector('h1')).color, lead: getComputedStyle(s.querySelector('[class*="__lead"]')).color }; });
      await setInput('#build-style-dfb-text', '#fafafa', ['input', 'change']);
      await settle();
      check("headings follow the section's text colour even when the site colours headings", (await textColours()).h1 === 'rgb(250, 250, 250)', JSON.stringify(await textColours()));
      const muted = await panel.$('#build-style-dfb-muted');
      if (muted) await setInput('#build-style-dfb-muted', '#cccccc', ['input', 'change']);
      await settle();
      check('the softer text has its own colour', (await textColours()).lead === 'rgb(204, 204, 204)', JSON.stringify(await textColours()));
      for (let i = 0; i < (muted ? 2 : 1); i++) {
        await panel.click('#build-undo');
        await settle();
      }
      await target.evaluate(() => document.getElementById('b-hcol').remove());
      await panel.focus('#build-style-text-align');
      await panel.evaluate(() => call('builderState').then(() => builderRefresh()));
      await settle();
      check('a redraw keeps the focus on the same style control', await panel.evaluate(() => document.activeElement && document.activeElement.id === 'build-style-text-align'));
      await panel.click('#build-undo');
      await settle();
      check('Undo takes back the last style change only', (await heroLook()).align === look0.align && (await heroLook()).btn === '20px');
      await panel.click('#build-redo');
      await settle();
      check('Redo brings it back', (await heroLook()).align === 'center');
      check('the style panel stays open after undo and shows the new values', (await panel.isVisible('#build-style')) && (await panel.inputValue('#build-style-text-align')) === 'center');
      const bad = await panel.evaluate(async () => { const id = (await call('builderList')).find((i) => i.kind === 'hero').id; const r = await call('builderStyle', id, { '--dfb-bg': 'red;x:y', color: '#000000', 'padding-block': '999' }); return r.values['padding-block']; });
      check('values the panel does not offer are refused', bad === '40px' && (await heroLook()).bg === 'rgb(0, 170, 0)' && !/color:/.test((await heroLook()).inline.replace(/--dfb-[a-z]+:[^;]+;?/g, '')));
      await panel.click('#build-style-reset');
      await settle();
      const l3 = await heroLook();
      check('"Back to how it was added" clears every change', l3.bg === look0.bg && l3.pad === look0.pad && l3.align === look0.align && l3.btn === look0.btn && !l3.inline.trim(), JSON.stringify(l3));
      await panel.click('#build-undo');
      await settle();
      check('and one Undo brings them all back', (await heroLook()).bg === 'rgb(0, 170, 0)' && (await heroLook()).align === 'center');
      await rowBtn('Duplicate').click();
      await settle();
      check('Duplicate copies the style', await target.evaluate(() => [...document.querySelectorAll('.dfb-hero')].every((s) => getComputedStyle(s).backgroundColor === 'rgb(0, 170, 0)')));
      await panel.click('#build-undo');
      await settle();
      while ((await doneCount()) > n0) {
        await panel.click('#build-undo');
        await settle();
      }
      const l4 = await heroLook();
      check('undoing every style change leaves the section as it was added', l4.bg === look0.bg && l4.pad === look0.pad && l4.btn === look0.btn && !l4.inline.trim(), JSON.stringify(l4));
      await panel.click('#build-style-close');
      await settle();
      check('Close hides the style panel', !(await panel.isVisible('#build-style')));
      check('after Close the focus goes back to the Style button', await panel.evaluate(() => document.activeElement && document.activeElement.getAttribute('aria-label') === 'Style Hero'));

      // The code box: HTML and extra CSS, shown while typed, kept by Apply as one change.
      const heroDom = () => target.evaluate(() => document.querySelector('.dfb-hero').innerHTML);
      const dom0 = await heroDom();
      const c0 = await doneCount();
      const typeCode = async (sel, value) => {
        await panel.fill(sel, value);
        await panel.waitForTimeout(900);
      };
      await rowBtn('Code of Hero').click();
      await panel.waitForSelector('#build-code', { timeout: 3000 });
      await settle();
      const html0 = await panel.inputValue('#build-code-html');
      check('Code opens a box with the section HTML in short class names', /^<section>/.test(html0) && /class="heading"/.test(html0) && !/dfb-|data-df/.test(html0), html0.slice(0, 200));
      check('the code box is in view with the focus in the HTML', await panel.evaluate(() => { const r = document.querySelector('#build-code').getBoundingClientRect(); return document.activeElement.id === 'build-code-html' && r.top < innerHeight && r.bottom > 0; }));
      await typeCode('#build-code-html', html0.replace(/(<h1 class="heading">)[^<]*/, '$1Code title'));
      check('typed HTML shows on the page after a pause, without a new change in the list', (await target.evaluate(() => document.querySelector('.dfb-hero h1').textContent)) === 'Code title' && (await doneCount()) === c0);
      await panel.evaluate(() => builderRefresh());
      await settle();
      check('a redraw keeps the typed code', /Code title/.test(await panel.inputValue('#build-code-html')));
      await target.evaluate(() => { window.__codeRan = 0; });
      await typeCode('#build-code-html', html0.replace(/(<h1 class="heading">)[^<]*/, '$1Code title<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" onerror="window.__codeRan=1" onload="window.__codeRan=1"><script>window.__codeRan=2</' + 'script>').replace('href="#"', 'href="javascript:window.__codeRan=3" style="color:red" id="x"'));
      const unsafe = await target.evaluate(() => { const s = document.querySelector('.dfb-hero'); const a = s.querySelector('a'); return { script: !!s.querySelector('script'), on: [...s.querySelectorAll('*')].some((e) => [...e.attributes].some((x) => /^on/i.test(x.name))), href: a.getAttribute('href'), style: a.getAttribute('style'), id: a.id, img: !!s.querySelector('h1 img') }; });
      await panel.waitForTimeout(300);
      check('scripts, event handlers, javascript: links, style and id are left out of typed HTML', !unsafe.script && !unsafe.on && unsafe.href === null && unsafe.style === null && unsafe.id === '' && unsafe.img && (await target.evaluate(() => window.__codeRan)) === 0, JSON.stringify(unsafe));
      const leftOut = await panel.locator('#build-code-note').innerText();
      check('the code box says what was left out', ['Left out of the HTML: ', '<script> element', 'event handler onerror', 'event handler onload', 'javascript: link', 'style attribute', 'id attribute'].every((x) => leftOut.includes(x)), leftOut);
      await typeCode('#build-code-html', html0.replace(/(<h1 class="heading">)[^<]*/, '$1Code title'));
      await target.evaluate(() => document.querySelector('#bm').insertAdjacentHTML('beforeend', '<p id="b-outside" class="heading dfb-hero__heading">Outside</p>'));
      await typeCode('#build-code-css', '.heading { letter-spacing: 7px }\nbody { background: rgb(9, 9, 9) }\n.lead { background: url(https://example.invalid/a.png) }\n.heading), body *:is(.x { color: red }');
      const css1 = await target.evaluate(() => ({ h1: getComputedStyle(document.querySelector('.dfb-hero h1')).letterSpacing, body: getComputedStyle(document.body).backgroundColor, lead: getComputedStyle(document.querySelector('.dfb-hero .dfb-hero__lead')).backgroundImage, out: getComputedStyle(document.querySelector('#b-outside')).letterSpacing }));
      check('extra CSS applies to the section', css1.h1 === '7px', JSON.stringify(css1));
      check('extra CSS does not reach the rest of the page or load anything', css1.body !== 'rgb(9, 9, 9)' && css1.lead === 'none' && css1.out !== '7px', JSON.stringify(css1));
      check('the code box says what was left out of the CSS', /Left out of the CSS: .*outside the section.*url\(\)/.test(await panel.locator('#build-code-note').innerText()), await panel.locator('#build-code-note').innerText());
      await typeCode('#build-code-html', html0 + '<p>second</p>');
      check('two outer elements are refused and the page keeps the last code that worked', /exactly one outer element/.test(await panel.locator('#build-code-note').innerText()) && (await target.evaluate(() => document.querySelector('.dfb-hero h1').textContent)) === 'Code title');
      await typeCode('#build-code-html', html0.replace(/(<h1 class="heading">)[^<]*/, '$1Code title'));
      await panel.evaluate(() => call('builderList').then((l) => call('builderStyle', l.find((i) => i.kind === 'hero').id, { '--dfb-bg': '#00aa00' })));
      check('a style change while code is shown keeps the shown code as its own change', (await doneCount()) === c0 + 2 && (await heroLook()).bg === 'rgb(0, 170, 0)' && (await target.evaluate(() => document.querySelector('.dfb-hero h1').textContent)) === 'Code title');
      await panel.click('#build-undo');
      await settle();
      check('Undo after that takes back only the style', (await heroLook()).bg === look0.bg && (await target.evaluate(() => document.querySelector('.dfb-hero h1').textContent)) === 'Code title');
      await panel.click('#build-undo');
      await settle();
      check('the next Undo takes back the code, and the box shows the code from the page again', (await heroDom()) === dom0 && (await panel.inputValue('#build-code-html')) === html0 && (await panel.inputValue('#build-code-css')) === '');
      await typeCode('#build-code-html', html0.replace(/(<h1 class="heading">)[^<]*/, '$1Applied title'));
      await panel.fill('#build-code-css', '.heading { letter-spacing: 5px }');
      await panel.click('#build-code-apply');
      await settle();
      const hist = await panel.evaluate(() => call('builderHistory'));
      check('Apply keeps the code as one change', hist.done.length === c0 + 1 && /Changed the code of Hero/.test(hist.done[hist.done.length - 1]) && (await target.evaluate(() => getComputedStyle(document.querySelector('.dfb-hero h1')).letterSpacing)) === '5px', JSON.stringify(hist.done.slice(-2)));
      check('after Apply the box shows the code that is on the page', /Applied title/.test(await panel.inputValue('#build-code-html')) && (await panel.inputValue('#build-code-css')) === '.heading { letter-spacing: 5px }');
      await rowBtn('Duplicate').click();
      await settle();
      check('Duplicate copies the code and its extra CSS', await target.evaluate(() => { const all = [...document.querySelectorAll('.dfb-hero')]; return all.length === 2 && all.every((s) => s.querySelector('h1').textContent === 'Applied title' && getComputedStyle(s.querySelector('h1')).letterSpacing === '5px'); }));
      await panel.click('#build-undo');
      await settle();
      await typeCode('#build-code-html', html0.replace(/(<h1 class="heading">)[^<]*/, '$1Not applied'));
      check('typed code shows before Close', (await target.evaluate(() => document.querySelector('.dfb-hero h1').textContent)) === 'Not applied');
      await panel.click('#build-code-close');
      await settle();
      check('Close without Apply puts back the applied code', (await target.evaluate(() => document.querySelector('.dfb-hero h1').textContent)) === 'Applied title' && (await doneCount()) === c0 + 1 && !(await panel.isVisible('#build-code')));
      check('after Close the focus goes back to the Code button', await panel.evaluate(() => document.activeElement && document.activeElement.getAttribute('aria-label') === 'Code of Hero'));
      await panel.click('#build-undo');
      await settle();
      check('Undo puts back the section as it was, the same nodes', (await heroDom()) === dom0 && (await target.evaluate(() => getComputedStyle(document.querySelector('.dfb-hero h1')).letterSpacing)) !== '5px');
      await panel.click('#build-redo');
      await settle();
      check('Redo brings the code back', (await target.evaluate(() => document.querySelector('.dfb-hero h1').textContent)) === 'Applied title');
      await panel.click('#build-undo');
      await settle();
      await rowBtn('Code of Hero').click();
      await settle();
      await rowBtn('Style Hero').click();
      await settle();
      check('only one box is open at a time', (await panel.isVisible('#build-style')) && !(await panel.isVisible('#build-code')));
      await panel.click('#build-style-close');
      await settle();
      await target.evaluate(() => document.querySelector('#b-outside').remove());
      // A section made with the site's Tailwind classes is styled by those classes.
      await panel.evaluate(() => call('builderInsert', builderSpec(DFSections.byId('footer'), { tailwind: true }), { where: 'inside' }));
      // Redraw the list without leaving the tab, so editing stays on for the checks below.
      await panel.evaluate(() => builderRefresh());
      await settle();
      const twRow = panel.locator('#build-list tr', { hasText: 'Footer' }).first();
      const twErr = await panel.evaluate(async () => { const id = (await call('builderList')).find((i) => i.kind === 'footer').id; try { await call('builderStyle', id, { '--dfb-bg': '#000000' }); return ''; } catch (e) { return e.message; } });
      check('a Tailwind section has no style panel', (await twRow.getByRole('button', { name: 'Style Footer', exact: true }).isDisabled()) && /Tailwind classes/.test(twErr));
      const twCode = await panel.evaluate(async () => { const id = (await call('builderList')).find((i) => i.kind === 'footer').id; try { await call('builderCodeOf', id); return ''; } catch (e) { return e.message; } });
      check('a Tailwind section has no code box', (await twRow.getByRole('button', { name: 'Code of Footer', exact: true }).isDisabled()) && /Tailwind classes/.test(twCode));

      // Copy code and Save: the section as it is on the page now, with its edits, style and extra CSS.
      await panel.evaluate(() => { window.__copyWas = window.copy; window.__copied = null; window.copy = async (t) => { window.__copied = t; }; });
      const heroId = await panel.evaluate(async () => (await call('builderList')).find((i) => i.kind === 'hero').id);
      await panel.evaluate(async (id) => {
        const c = await call('builderCodeOf', id);
        const walk = (n) => { if (n && n.t === 'h1') n.k = ['Saved title']; else if (n && n.k) n.k.forEach(walk); };
        walk(c.tree);
        await call('builderSetCode', id, { tree: c.tree, css: '.heading { letter-spacing: 3px }' });
        await call('builderStyle', id, { '--dfb-bg': '#123456' });
      }, heroId);
      await panel.evaluate(() => builderRefresh());
      await settle();
      await rowBtn('Copy the code of Hero').click();
      const copiedNow = await panel.waitForFunction(() => window.__copied, null, { timeout: 3000 }).then(() => panel.evaluate(() => window.__copied), () => '');
      check('Copy code copies the edited text, the style and the extra CSS', /Saved title/.test(copiedNow) && /style="--dfb-bg:#123456"/.test(copiedNow) && /\.dfb-hero :is\(\.dfb-hero__heading\)\{letter-spacing:3px\}/.test(copiedNow), copiedNow.slice(0, 400));
      check('the copied code has nothing that only the page needs', !/data-df-build|dfb-none|contenteditable|df-muted/.test(copiedNow));
      const outside = await env.ctx.newPage();
      await outside.setContent(copiedNow);
      const outsideLook = await outside.evaluate(() => { const s = document.querySelector('.dfb-hero'); return { ls: getComputedStyle(s.querySelector('h1')).letterSpacing, bg: getComputedStyle(s).backgroundColor, text: s.querySelector('h1').textContent }; });
      await outside.close();
      check('the copied code looks the same on a page of its own', outsideLook.ls === '3px' && outsideLook.bg === 'rgb(18, 52, 86)' && outsideLook.text === 'Saved title', JSON.stringify(outsideLook));
      // A saved section that this version cannot use is listed as unusable, with the reason.
      await panel.evaluate(() => saveToWorkspace('builder', 'Broken section', { version: 1, kind: 'hero', name: 'Hero', mode: 'css', tree: { t: 'section' }, extraCss: 'x'.repeat(30000) }));
      await rowBtn('Save Hero to the Workspace').click();
      const savedShown = await panel.waitForFunction(() => /Hero on /.test(document.querySelector('#build-saved').textContent), null, { timeout: 3000 }).then(() => true, () => false);
      const savedItem = await panel.evaluate(async () => { const x = (await DFStore.allItems()).filter((i) => i.kind === 'builder' && i.title !== 'Broken section'); return x.length === 1 ? DFStored.builderSection(x[0].payload) : { ok: false, why: x.length + ' items' }; });
      check('Save keeps the section in the Workspace and Builder lists it', savedShown && savedItem.ok === true && savedItem.value.style['--dfb-bg'] === '#123456' && /letter-spacing/.test(savedItem.value.extraCss), JSON.stringify(savedItem).slice(0, 300));
      check('a damaged saved section is not offered, and the panel says why', /could not be used: .*extra CSS/i.test(await panel.locator('#build-saved').innerText()) && (await panel.locator('#build-saved tr', { hasText: 'Broken section' }).count()) === 0, await panel.locator('#build-saved').innerText());
      const doneBeforeSaved = await doneCount();
      await panel.getByRole('button', { name: 'Add saved Hero at the end of the page', exact: true }).click();
      await settle();
      const placedBack = await target.evaluate(() => { const all = [...document.querySelectorAll('.dfb-hero')]; const s = all[all.length - 1]; return { n: all.length, text: s.querySelector('h1').textContent, ls: getComputedStyle(s.querySelector('h1')).letterSpacing, bg: getComputedStyle(s).backgroundColor }; });
      check('a saved section comes back with its text, style and extra CSS', placedBack.n === 2 && placedBack.text === 'Saved title' && placedBack.ls === '3px' && placedBack.bg === 'rgb(18, 52, 86)', JSON.stringify(placedBack));
      await panel.click('#build-undo');
      await settle();
      check('Undo takes the saved section off again', (await target.evaluate(() => document.querySelectorAll('.dfb-hero').length)) === 1 && (await doneCount()) === doneBeforeSaved);
      await twRow.getByRole('button', { name: 'Copy the code of Footer', exact: true }).click();
      const twCopied = await panel.waitForFunction(() => window.__copied && !/Saved title/.test(window.__copied), null, { timeout: 3000 }).then(() => panel.evaluate(() => window.__copied), () => '');
      check('Copy code on a Tailwind section copies its Tailwind HTML', /^<footer class="[^"]*\b(flex|grid|p[xy]?-\d|bg-)/.test(twCopied) && !/<style>|dfb-/.test(twCopied), twCopied.slice(0, 200));
      await panel.evaluate(async () => { for (const i of await DFStore.allItems()) if (i.kind === 'builder') await DFStore.deleteItem(i.id); window.copy = window.__copyWas; });
      await panel.click('#build-undo');
      await settle();
      await panel.click('#build-undo');
      await settle();
      await panel.click('#build-undo');
      await settle();

      // The site's own text: off by default, and only when asked for.
      await target.evaluate(() => {
        document.querySelector('#bm').insertAdjacentHTML('beforeend', '<p id="b-mixed">Read <a href="#mixed">this</a> now</p><h3 id="b-head"><span class="ic">*</span> Heading words <span class="ic">!</span></h3><p id="b-font"><font><font>Translated words</font></font></p><a id="b-link" href="#site-link">Site link</a><input id="b-input" aria-label="Site field">');
        history.replaceState(null, '', location.pathname + location.search);
      });
      const clickOn = async (sel) => {
        await target.locator(sel).scrollIntoViewIfNeeded();
        const r = await target.locator(sel).boundingBox();
        await target.mouse.click(r.x + 4, r.y + r.height / 2);
        await target.waitForTimeout(150);
      };
      const isEditing = (sel) => target.evaluate((s) => document.querySelector(s).getAttribute('contenteditable') === 'plaintext-only', sel);
      check('the site text option is off by default', (await panel.isChecked('#build-edit-site')) === false && (await panel.evaluate(() => call('builderState'))).editSite === false);
      await target.bringToFront();
      await clickOn('#b-after');
      check("with the option off the site's own text is not editable", !(await isEditing('#b-after')));
      await clickOn('#b-link');
      check('with the option off the site links still work while editing', (await target.evaluate(() => location.hash)) === '#site-link');
      await target.evaluate(() => history.replaceState(null, '', location.pathname + location.search));
      await panel.check('#build-edit-site');
      await settle();
      const siteOn = await panel.evaluate(() => call('builderState'));
      check('ticking the option keeps editing on and adds the site text', siteOn.editing === true && siteOn.editSite === true, JSON.stringify(siteOn));
      await target.bringToFront();
      await clickOn('#b-after');
      check("with the option on the site's own text becomes editable", await isEditing('#b-after'));
      await target.keyboard.press('End');
      await target.keyboard.type(' too');
      await target.keyboard.press('Enter');
      await target.waitForTimeout(200);
      check('Enter keeps the new site text', (await target.evaluate(() => document.querySelector('#b-after').textContent)) === 'After too' && !(await target.evaluate(() => document.querySelector('#b-after').hasAttribute('contenteditable'))));
      const toldSite = await panel.waitForFunction(() => /Text changed/.test(document.querySelector('#status-text').textContent) && /Edited page text: After too/.test(document.querySelector('#build-history').textContent), null, { timeout: 3000 }).then(() => true, () => false);
      check('the panel is told about the site edit and lists it', toldSite);
      await clickOn('#b-link');
      check('with the option on a site link does not open', (await target.evaluate(() => location.hash)) === '' && (await isEditing('#b-link')));
      await target.keyboard.press('Escape');
      await target.waitForTimeout(100);
      // Text next to a link: only the piece under the mouse is edited, the link stays as it was.
      const runOpen = () => target.evaluate(() => { const w = document.querySelector('[data-df-edit]'); return w && w.getAttribute('contenteditable') === 'plaintext-only' && document.activeElement === w ? w.textContent : null; });
      await clickOn('#b-mixed');
      check('text next to a link opens on its own for editing', (await runOpen()) === 'Read ', String(await runOpen()));
      await target.keyboard.press('Control+A');
      await target.keyboard.type('Reading');
      await target.keyboard.press('Enter');
      await target.waitForTimeout(200);
      const mixed = await target.evaluate(() => document.querySelector('#b-mixed').innerHTML);
      check('the link next to edited text stays as it was', mixed === 'Reading <a href="#mixed">this</a> now', mixed);
      await clickOn('#b-mixed');
      await target.keyboard.press('Control+A');
      await target.keyboard.type('gone');
      await target.keyboard.press('Escape');
      await target.waitForTimeout(150);
      check('Esc puts a piece of text back and leaves nothing behind', (await target.evaluate(() => document.querySelector('#b-mixed').innerHTML)) === mixed);
      const hb = await target.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('#b-head').childNodes[1]); const b = r.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; });
      await target.mouse.click(hb[0], hb[1]);
      await target.waitForTimeout(150);
      check('a heading with icons in it can be edited', ((await runOpen()) || '').trim() === 'Heading words');
      await target.keyboard.press('End');
      await target.keyboard.type(' too');
      await target.keyboard.press('Enter');
      await target.waitForTimeout(150);
      check('the icons in the heading stay', (await target.evaluate(() => document.querySelector('#b-head').innerHTML)) === '<span class="ic">*</span> Heading words too <span class="ic">!</span>');
      await clickOn('#b-font');
      check('text wrapped by a page translator can be edited', (await runOpen()) === 'Translated words');
      await target.keyboard.press('End');
      await target.keyboard.type('!');
      await target.keyboard.press('Enter');
      await target.waitForTimeout(150);
      check('the translator wrappers stay', (await target.evaluate(() => document.querySelector('#b-font').innerHTML)) === '<font><font>Translated words!</font></font>');
      const listed = await panel.waitForFunction(() => /Edited page text: Translated words!/.test(document.querySelector('#build-history').textContent), null, { timeout: 3000 }).then(() => true, () => false);
      check('edits of pieces of text are listed', listed);
      for (let i = 0; i < 3; i++) {
        await panel.click('#build-undo');
        await settle();
      }
      check('Undo puts every piece back', await target.evaluate(() => document.querySelector('#b-mixed').innerHTML === 'Read <a href="#mixed">this</a> now' && document.querySelector('#b-head').textContent === '* Heading words !' && document.querySelector('#b-font').innerHTML === '<font><font>Translated words</font></font>'));
      await clickOn('#b-input');
      await target.keyboard.type('abc');
      check("the site's own fields still take typing", (await target.evaluate(() => document.querySelector('#b-input').value)) === 'abc' && !(await isEditing('#b-input')));
      await panel.click('#build-undo');
      await settle();
      check('Undo puts the site text back', (await target.evaluate(() => document.querySelector('#b-after').textContent)) === 'After');
      await panel.uncheck('#build-edit-site');
      await settle();
      await target.bringToFront();
      await clickOn('#b-after');
      check('unticking the option leaves only the sections editable', !(await isEditing('#b-after')) && (await panel.evaluate(() => call('builderState'))).editSite === false);
      await clickOn('#b-mixed');
      check('with the option off text next to a link is not editable', !(await target.evaluate(() => document.querySelector('[data-df-edit]'))));
      await target.evaluate(() => {
        for (const id of ['b-mixed', 'b-head', 'b-font', 'b-link', 'b-input']) document.getElementById(id).remove();
        history.replaceState(null, '', location.pathname + location.search);
      });
      await panel.evaluate(() => show('home'));
      await settle();
      check('leaving the Builder tab turns editing off', (await panel.evaluate(() => call('builderState'))).editing === false && (await target.evaluate(() => !document.querySelector('[contenteditable]'))));

      // Remove one, then all; the page's stylesheets go back to what they were.
      await panel.evaluate(() => show('build'));
      await panel.waitForSelector('#build-list table');
      await panel.locator('#build-list tr', { hasText: 'Hero' }).locator('text=Remove').click();
      await panel.waitForTimeout(300);
      check('Remove takes that section off the page', (await target.evaluate(() => !document.querySelector('.dfb-hero'))) && /Contact form/.test(await panel.locator('#build-list').innerText()));
      await panel.click('#build-clear');
      await panel.waitForTimeout(300);
      const after = await target.evaluate(() => ({ n: document.querySelectorAll('[data-df-build]').length, sheets: document.adoptedStyleSheets.length, host: !!document.getElementById('__df_build_host') }));
      check('Remove all leaves the page as it was', after.n === 0 && after.sheets === sheetsBefore && !after.host, JSON.stringify(after));

      // Code shown on the page but not applied when the panel closes.
      const typedOnly = await panel.evaluate(async () => {
        await call('builderInsert', builderSpec(DFSections.byId('features')), {});
        const id = (await call('builderList')).find((i) => i.kind === 'features').id;
        const c = await call('builderCodeOf', id);
        const h2 = (function find(n) { return n && typeof n === 'object' ? (n.t === 'h2' ? n : (n.k || []).map(find).find(Boolean)) : null; })(c.tree);
        h2.k = ['Not applied'];
        await call('builderSetCode', id, { tree: c.tree, css: '' }, { preview: true });
        return (await call('builderState')).code === id;
      });
      const featTitle = () => target.evaluate(() => document.querySelector('.dfb-features h2').textContent);
      check('code can be shown on the page without applying it', typedOnly && (await featTitle()) === 'Not applied');
      {
        const url = panel.url();
        const tab = await panel.evaluate(() => DF.state.tabId);
        await panel.goto('about:blank');
        await target.waitForTimeout(800);
        check('closing the panel takes code that was not applied off the page', (await featTitle()) === 'Why people choose it', await featTitle());
        await panel.goto(url);
        await panel.evaluate((id) => {
          chrome.tabs.query = async () => [await chrome.tabs.get(id)];
        }, tab);
        await panel.evaluate(() => show('build'));
        await panel.waitForSelector('.build-card');
      }
      // A reload removes everything, and closing the panel ends placing.
      await panel.evaluate(() => call('builderInsert', builderSpec(DFSections.byId('faq')), {}));
      await target.reload();
      check('nothing Builder added is left after a reload', (await target.evaluate(() => document.querySelectorAll('[data-df-build]').length + document.adoptedStyleSheets.length)) === 0);
      await target.evaluate(() => document.body.insertAdjacentHTML('afterbegin', '<button id="b-page-btn2" onclick="window.__c2=1">x</button>'));
      await panel.evaluate(() => show('build'));
      await panel.waitForSelector('.build-card');
      await panel.click('.build-card[data-section="hero"] >> text=Place on page');
      await panel.waitForTimeout(200);
      const ttv = await panel.evaluate(() => window.__ttv || []);
      check('no Trusted Types violation while using Builder', ttv.length === 0, ttv.slice(0, 3).join(' | '));
      // Leaving the page is what closing a side panel does to the panel's own context.
      const panelUrl = panel.url();
      const tabId = await panel.evaluate(() => DF.state.tabId);
      await panel.goto('about:blank');
      await target.waitForTimeout(800);
      await target.click('#b-page-btn2');
      check('closing the panel ends placing, so the page gets its clicks back', await target.evaluate(() => window.__c2 === 1 && !document.querySelector('[data-df-build]')));
      // The same for dragging: open the panel again, turn dragging on, close the panel.
      await panel.goto(panelUrl);
      await panel.evaluate((id) => {
        chrome.tabs.query = async () => [await chrome.tabs.get(id)];
      }, tabId);
      await panel.evaluate(() => show('build'));
      await panel.waitForSelector('.build-card');
      await panel.click('.build-card[data-section="hero"] >> text=Add at the end');
      await panel.waitForSelector('#build-arrange');
      await panel.click('#build-arrange');
      await settle();
      await target.bringToFront();
      await target.evaluate(() => document.querySelector('.dfb-hero').scrollIntoView({ block: 'start' }));
      const g3 = await gripPoint();
      await pointAt(g3);
      const gripBefore = await gripShown(g3);
      await panel.goto('about:blank');
      await target.waitForTimeout(800);
      await pointAt(g3);
      check('closing the panel ends dragging', gripBefore && !(await gripShown(g3)), JSON.stringify({ gripBefore }));
      await panel.close().catch(() => {});
    }

    /* ---------- Builder: the site's colours, its own Tailwind, pictures at three widths ---------- */
    console.log('\nBuilder: site look, Tailwind classes, preview');
    if (run('BuilderLook')) {
      const { panel, target } = await openPanel(env, vuln);
      await target.evaluate(() => {
        document.body.style.fontFamily = 'Georgia, serif';
        document.body.style.background = '#fffdf7';
        document.body.insertAdjacentHTML(
          'afterbegin',
          '<div id="bl-btns">' + '<button style="background:#c2185b;color:#fff;border:0;border-radius:10px;padding:6px 12px">Buy</button>'.repeat(3) + '<button style="background:#0b7285;color:#fff;border-radius:2px">Other</button></div>'
        );
        window.scrollTo(0, 0);
      });
      await panel.evaluate(() => show('build'));
      await panel.waitForFunction(() => /From this page/.test(document.querySelector('#build-look')?.textContent || ''));
      const lookText = await panel.locator('#build-look').innerText();
      check("the panel shows the page's font and where the accent came from", /Georgia/.test(lookText) && /from its buttons/.test(lookText), lookText);
      const twLike = await target.evaluate(() => [...document.querySelectorAll('[class]')].map((e) => String(e.getAttribute('class'))).filter((c) => /(^|\s)(flex|grid|hidden|p[xytblr]?-\d|m[xytblr]?-\d|text-(xs|sm|base|lg|xl)|bg-[a-z]+-\d{2,3}|rounded(-\w+)?)(\s|$)/.test(c)));
      check('the Tailwind option is hidden on a page without Tailwind', await panel.locator('label[for="build-tw"]').isHidden(), JSON.stringify(twLike));

      await panel.click('.build-card[data-section="hero"] >> text=Add at the end');
      await panel.waitForTimeout(300);
      const matched = await target.evaluate(() => {
        const s = [...document.querySelectorAll('.dfb-hero')].pop();
        const b = s.querySelector('.dfb-hero__btn--primary');
        const cs = getComputedStyle(b);
        return { accent: getComputedStyle(s).getPropertyValue('--dfb-accent').trim(), bg: cs.backgroundColor, radius: cs.borderTopLeftRadius, font: getComputedStyle(s.querySelector('h1')).fontFamily };
      });
      check("with matching on, the section's button takes the site's most used button colour", matched.accent === '#c2185b' && matched.bg === 'rgb(194, 24, 91)', JSON.stringify(matched));
      check("…and the site's button corners and font", matched.radius === '10px' && /Georgia/.test(matched.font), JSON.stringify(matched));
      const copied = await panel.evaluate(() => builderCode(DFSections.byId('hero'), 'css', DF.state.builder.look.vars));
      check('the copied CSS carries the same colours', /--dfb-accent:#c2185b/.test(copied));

      await panel.uncheck('#build-match');
      await panel.waitForFunction(() => /own colours/.test(document.querySelector('#build-look')?.textContent || ''));
      await panel.click('.build-card[data-section="hero"] >> text=Add at the end');
      await panel.waitForTimeout(300);
      const plain = await target.evaluate(() => getComputedStyle([...document.querySelectorAll('.dfb-hero')].pop()).getPropertyValue('--dfb-accent').trim());
      check("with matching off, the section keeps DevForge's own accent", plain === '#4f46e5', plain);
      await panel.check('#build-match');

      // The page switches to a dark theme after the tab was opened: the next section follows it.
      await target.evaluate(() => {
        document.body.style.background = '#111827';
        document.body.style.color = '#f9fafb';
      });
      await panel.click('.build-card[data-section="hero"] >> text=Add at the end');
      await panel.waitForTimeout(300);
      const dark = await target.evaluate(() => getComputedStyle([...document.querySelectorAll('.dfb-hero')].pop()).getPropertyValue('--dfb-bg').trim());
      check('a theme change on the page is picked up by the next section', dark === '#111827', dark);
      await target.evaluate(() => {
        document.body.style.background = '#fffdf7';
        document.body.style.color = '';
      });

      // Round-ended (pill) buttons: the section's buttons are round too, its cards are not.
      await target.evaluate(() => document.querySelectorAll('#bl-btns button').forEach((b) => (b.style.borderRadius = '999px')));
      await panel.click('.build-card[data-section="features"] >> text=Add at the end');
      await panel.click('.build-card[data-section="hero"] >> text=Add at the end');
      await panel.waitForTimeout(300);
      const pill = await target.evaluate(() => ({
        btn: getComputedStyle([...document.querySelectorAll('.dfb-hero__btn--primary')].pop()).borderTopLeftRadius,
        card: getComputedStyle([...document.querySelectorAll('.dfb-features__item')].pop()).borderTopLeftRadius,
      }));
      check('pill buttons on the site give the section pill buttons', pill.btn === '999px', JSON.stringify(pill));
      check('…while its cards keep ordinary corners', pill.card === '8px', JSON.stringify(pill));
      check('the panel says the buttons are round-ended', /round-ended buttons/.test(await panel.locator('#build-look').innerText()));
      await target.evaluate(() => document.querySelectorAll('#bl-btns button').forEach((b, i) => (b.style.borderRadius = i < 3 ? '10px' : '2px')));

      // A page like a big shop's home page: many black buttons in closed menus and in slides parked off
      // to the side, two small black controls on screen, and three blue round buttons people see.
      await target.evaluate(() => {
        document.getElementById('bl-btns').hidden = true;
        const sq = 'background:#000;color:#fff;border:0;border-radius:0;padding:6px 10px';
        document.body.insertAdjacentHTML(
          'afterbegin',
          '<div id="bl-shop">' +
            ('<a href="#" style="visibility:hidden;display:inline-block;' + sq + '">menu</a>').repeat(8) +
            '<div style="position:relative;overflow:hidden;height:40px"><div style="position:absolute;left:2000px">' + ('<button style="' + sq + '">slide</button>').repeat(8) + '</div></div>' +
            '<div style="opacity:0">' + ('<button style="' + sq + '">x</button>').repeat(6) + '</div>' +
            ('<button style="' + sq + '">▶</button>').repeat(2) +
            ('<a href="#" style="display:inline-block;background:#0071e3;color:#fff;border-radius:980px;padding:8px 16px">Buy</a>').repeat(3) +
            '</div>'
        );
      });
      await panel.click('.build-card[data-section="hero"] >> text=Add at the end');
      await panel.waitForTimeout(300);
      const shop = await target.evaluate(() => {
        const s = [...document.querySelectorAll('.dfb-hero')].pop();
        return { accent: getComputedStyle(s).getPropertyValue('--dfb-accent').trim(), btn: getComputedStyle(s.querySelector('.dfb-hero__btn--primary')).borderTopLeftRadius };
      });
      check('hidden and off-screen buttons do not decide the accent; the blue buttons people see do', shop.accent === '#0071e3', JSON.stringify(shop));
      check('…and their round ends are copied, not the square corners of the hidden ones', shop.btn === '999px', JSON.stringify(shop));
      await target.evaluate(() => {
        document.getElementById('bl-shop').remove();
        document.getElementById('bl-btns').hidden = false;
      });

      // A font name built to break out of the CSS rule is dropped, not written into the stylesheet.
      await target.evaluate(() => (document.body.style.fontFamily = '"x}.dfb{display:none}"'));
      await panel.evaluate(() => show('build'));
      await panel.waitForSelector('#build-list table');
      await panel.click('.build-card[data-section="hero"] >> text=Add at the end');
      await panel.waitForTimeout(300);
      const hostile = await target.evaluate(() => ({ shown: [...document.querySelectorAll('.dfb-hero')].every((s) => getComputedStyle(s).display !== 'none'), font: getComputedStyle([...document.querySelectorAll('.dfb-hero')].pop()).getPropertyValue('--dfb-font').trim() }));
      check('a font name that tries to close the CSS rule does not get into it', hostile.shown && !/x\}/.test(hostile.font), JSON.stringify(hostile));
      await target.evaluate(() => (document.body.style.fontFamily = 'Georgia, serif'));

      // A page that uses Tailwind and defines only some of the classes the section needs.
      const want = await panel.evaluate(() => DFBuildTree.tailwindClasses(DFSections.byId('hero').tree));
      await target.evaluate((names) => {
        const css = names
          .slice(0, 4)
          .map((n) => '.' + CSS.escape(n) + '{outline:0}')
          .join('');
        const st = document.createElement('style');
        st.id = 'bl-tw';
        st.textContent = css;
        document.head.append(st);
        document.body.insertAdjacentHTML('beforeend', '<div class="flex p-4 rounded">x</div>'.repeat(9));
      }, want);
      // Class names alone, with every stylesheet readable and no Tailwind in it, are not Tailwind.
      await panel.evaluate(() => show('build'));
      await panel.waitForFunction(() => /From this page/.test(document.querySelector('#build-look')?.textContent || ''));
      const guess = await panel.evaluate(() => call('builderSiteLook'));
      check('Tailwind-like class names without Tailwind CSS do not count as Tailwind', !guess.tailwind && (await panel.locator('label[for="build-tw"]').isHidden()), JSON.stringify(guess.tailwind));
      // Tailwind's own CSS declares --tw-* properties; that is what marks the page as Tailwind.
      await target.evaluate(() => (document.getElementById('bl-tw').textContent += '*,::before,::after{--tw-ring-offset-width:0px}'));
      await panel.evaluate(() => show('build'));
      await panel.waitForSelector('label[for="build-tw"]:not([hidden])');
      check("the panel says the page's CSS is Tailwind", /CSS is Tailwind/.test(await panel.locator('#build-look').innerText()));
      check('on a Tailwind page the option to use its classes appears', await panel.locator('label[for="build-tw"]').isVisible());
      await panel.check('#build-tw');
      // The box is turned off once the page's look has been read again, which takes a moment.
      check('using Tailwind turns colour matching off', await panel.waitForFunction(() => document.querySelector('#build-match').disabled, null, { timeout: 3000 }).then(() => true, () => false));
      await panel.click('.build-card[data-section="hero"] >> text=Add at the end');
      await panel.waitForSelector('#build-tw-note');
      const note = await panel.locator('#build-tw-note').innerText();
      check('the panel says how many of the classes the page defines, and names the missing ones', new RegExp('^4 of ' + want.length + ' ').test(note) && /no effect here: /.test(note), note);
      const tw = await target.evaluate(() => document.body.lastElementChild.className);
      check('the section is inserted with Tailwind classes only', /bg-white/.test(tw) && !/dfb/.test(tw), tw);
      await panel.uncheck('#build-tw');

      // Pictures of a placed section at the three preview widths, and the window size put back.
      const sizeBefore = await panel.evaluate(async () => {
        const t = await activeTab();
        const w = await chrome.windows.get(t.windowId);
        return [w.width, w.height];
      });
      await panel.evaluate(() => show('build'));
      await panel.waitForSelector('#build-list table');
      await panel.locator('#build-list tr', { hasText: 'Hero' }).first().locator('text=Preview at 3 widths').click();
      await panel.waitForFunction(() => document.querySelectorAll('#build-shots figure').length === 3 || document.querySelector('#build-shots .sev-warn'), null, { timeout: 60000 });
      // A picture decodes a moment after it is added; a broken one also counts as finished, with width 0.
      await panel.waitForFunction(() => [...document.querySelectorAll('#build-shots img')].every((i) => i.complete), null, { timeout: 10000 }).catch(() => {});
      const pics = await panel.evaluate(() => [...document.querySelectorAll('#build-shots figure')].map((f) => ({ cap: f.querySelector('figcaption').textContent, w: f.querySelector('img').naturalWidth })));
      const warn = await panel.evaluate(() => document.querySelector('#build-shots .sev-warn')?.textContent || '');
      check('Preview at 3 widths shows three pictures', pics.length === 3 && pics.every((p) => p.w > 0), JSON.stringify(pics) + ' ' + warn);
      check('…one for each width', ['360px', '768px', '1280px'].every((w) => pics.some((p) => p.cap.includes(w))), JSON.stringify(pics));
      const inView = await panel.evaluate(() => {
        const r = document.querySelector('#build-shots figure').getBoundingClientRect();
        return r.top >= 0 && r.top < innerHeight;
      });
      check('the pictures are scrolled into view, not left below a long list', inView);
      const sizeAfter = await panel.evaluate(async () => {
        const t = await activeTab();
        const w = await chrome.windows.get(t.windowId);
        return [w.width, w.height];
      });
      // Chrome 116 starts this test window taller than its screen and will not size a window like that,
      // so there the height comes back as the screen height, and the panel says so.
      const scrH = await panel.evaluate(() => screen.availHeight);
      const sameSize = sizeAfter[0] === sizeBefore[0] && sizeAfter[1] === sizeBefore[1];
      const screenHeight = sizeBefore[1] > scrH && sizeAfter[0] === sizeBefore[0] && sizeAfter[1] === scrH && /taller than the screen/.test(warn);
      check('the window goes back to its size afterwards (or its width, at the screen height, with a note)', sameSize || screenHeight, JSON.stringify([sizeBefore, sizeAfter, scrH, warn]));
      // Most people keep the browser maximised. The preview still works there, and the window is
      // maximised again afterwards. (Chrome 116 in this test cannot maximise, so it stays normal.)
      await panel.evaluate(async () => {
        const t = await activeTab();
        await chrome.windows.update(t.windowId, { state: 'maximized' });
      });
      await panel.waitForTimeout(400);
      const stateBefore = await panel.evaluate(async () => (await chrome.windows.get((await activeTab()).windowId)).state);
      await panel.evaluate(() => show('build'));
      await panel.waitForSelector('#build-list table');
      await panel.locator('#build-list tr', { hasText: 'Hero' }).first().locator('text=Preview at 3 widths').click();
      await panel.waitForFunction(() => document.querySelectorAll('#build-shots figure').length === 3 || document.querySelector('#build-shots .sev-warn'), null, { timeout: 60000 });
      const maxPics = await panel.evaluate(() => document.querySelectorAll('#build-shots figure').length);
      const maxWarn = await panel.evaluate(() => [...document.querySelectorAll('#build-shots .sev-warn')].map((x) => x.textContent).join(' | '));
      const stateAfter = await panel.evaluate(async () => (await chrome.windows.get((await activeTab()).windowId)).state);
      check('a maximised window still gets three pictures', maxPics === 3, stateBefore + ' ' + maxWarn);
      check('…and is maximised again afterwards', stateAfter === stateBefore, stateBefore + ' -> ' + stateAfter);
      check('Builder notes do not use the Export wording', !/Not written/.test(maxWarn), maxWarn);
      await panel.evaluate(async () => chrome.windows.update((await activeTab()).windowId, { state: 'normal' }));
      const ttv = await panel.evaluate(() => window.__ttv || []);
      check('no Trusted Types violation in the site-look checks', ttv.length === 0, ttv.slice(0, 3).join(' | '));
      await panel.evaluate(() => call('builderClear'));
      await target.close();
      await panel.close();
    }

    /* ---------- the page code loaded a second time replaces the first copy completely ---------- */
    console.log('\nPage code loaded again');
    if (run('BuilderRedraw')) {
      // A page that draws a part again, the way React or Vue do: the same elements made anew, and
      // whatever the page did not make is dropped.
      const { panel, target } = await openPanel(env, vuln);
      await target.evaluate(() => {
        document.body.insertAdjacentHTML('afterbegin', '<div id="app"><header><h1>Shop</h1></header><main><h2>First</h2><p>One</p><p>Two</p></main><footer>End</footer></div>');
        window.__redraw = () => {
          const app = document.querySelector('#app');
          const own = [...app.querySelectorAll('[data-df-build]')];
          const copy = app.cloneNode(true);
          for (const n of copy.querySelectorAll('[data-df-build]')) n.remove();
          app.replaceWith(copy);
          return own.length;
        };
        window.scrollTo(0, 0);
      });
      await panel.evaluate(() => show('build'));
      await panel.waitForSelector('.build-card');
      await panel.locator('#build-none').waitFor({ timeout: 5000 }).catch(() => {});
      const settle = () => panel.waitForTimeout(300);
      const put = (kind, handleSel, where) => panel.evaluate(async ([k, sel, w]) => call('builderInsert', builderSpec(DFSections.byId(k), {}), { selector: sel, where: w }), [kind, handleSel, where]);
      await put('hero', '#app main h2', 'after');
      await put('cards', '#app main h2', 'after');
      await panel.evaluate(() => builderRefresh());
      await settle();
      // The second was placed right after the heading, so it sits above the first.
      const order = () => target.evaluate(() => [...document.querySelector('#app main').children].map((n) => (n.dataset.dfBuild ? n.className.match(/dfb-(\w+)/)[1] : n.tagName.toLowerCase())).join(' '));
      const order0 = await order();
      check('the page to draw again holds two sections', order0 === 'h2 cards hero p p', order0);
      const dropped = await target.evaluate(() => window.__redraw());
      await target.waitForTimeout(300);
      const order1 = await order();
      check('after the page draws that part again, both sections are back in the same order', dropped === 2 && order1 === order0 && (await target.evaluate(() => !!document.querySelector('#app main .dfb-hero'))), order1);
      const told = await panel.waitForFunction(() => /went back on the page/.test(document.querySelector('#status-text').textContent), null, { timeout: 3000 }).then(() => true, () => false);
      check('the panel says the sections went back', told, await panel.locator('#status-text').innerText());
      check('putting them back is not a change to undo', (await panel.evaluate(async () => (await call('builderHistory')).done.length)) === 2);
      check('the sections still have their look after going back', await target.evaluate(() => getComputedStyle(document.querySelector('#app .dfb-hero')).display !== 'inline' && document.adoptedStyleSheets.length > 0));
      // A section the person removed stays removed.
      await panel.evaluate(async () => call('builderRemove', (await call('builderList')).find((i) => i.kind === 'cards').id));
      await target.evaluate(() => window.__redraw());
      await target.waitForTimeout(300);
      check('a removed section does not come back when the page draws again', (await order()) === 'h2 hero p p', await order());
      await panel.click('#build-undo');
      await settle();
      check('Undo after the page drew again still puts the removed section back', (await order()) === 'h2 cards hero p p', await order());
      // The page moves to another address (as a single-page site does) and draws again.
      await target.evaluate(() => { history.pushState(null, '', '/other-page'); window.__redraw(); });
      await target.waitForTimeout(300);
      await panel.evaluate(() => builderRefresh());
      await settle();
      const listAway = await panel.locator('#build-list').innerText();
      check('on another address the sections stay off, and the list says why', (await target.evaluate(() => document.querySelectorAll('[data-df-build]').length)) === 0 && /another address/.test(listAway), listAway);
      check('the panel tells that a section is off the page', /is off the page: the page went to another address/.test(await panel.locator('#status-text').innerText()), await panel.locator('#status-text').innerText());
      await target.evaluate(() => { history.back(); });
      await target.waitForTimeout(300);
      await target.evaluate(() => window.__redraw());
      await target.waitForTimeout(300);
      check('back at the first address the sections come back', (await order()) === 'h2 cards hero p p', await order());
      // A hash that is a route (#/...) is another page; a jump to a heading (#top) is not.
      await target.evaluate(() => { location.hash = '#/other'; });
      await target.waitForTimeout(100);
      await target.evaluate(() => window.__redraw());
      await target.waitForTimeout(300);
      check('a route in the hash counts as another address', (await target.evaluate(() => document.querySelectorAll('[data-df-build]').length)) === 0);
      await target.evaluate(() => { location.hash = '#/'; });
      await target.waitForTimeout(100);
      await target.evaluate(() => window.__redraw());
      await target.waitForTimeout(300);
      check('"#/" is the same first page as no hash, so the sections come back', (await order()) === 'h2 cards hero p p', await order());
      await target.evaluate(() => { location.hash = '#top'; });
      await target.waitForTimeout(100);
      await target.evaluate(() => window.__redraw());
      await target.waitForTimeout(300);
      check('a jump within the page does not, so the sections come back', (await order()) === 'h2 cards hero p p', await order());
      await target.evaluate(() => history.replaceState(null, '', location.pathname + location.search));
      // A page that removes a section again and again is left alone after a few tries.
      for (let i = 0; i < 7; i++) {
        await target.evaluate(() => window.__redraw());
        await target.waitForTimeout(60);
      }
      await target.waitForTimeout(300);
      await panel.evaluate(() => builderRefresh());
      await settle();
      const keeps = await panel.locator('#build-list').innerText();
      check('a page that keeps removing a section is not fought with', (await target.evaluate(() => document.querySelectorAll('[data-df-build]').length)) === 0 && /keeps removing it/.test(keeps), keeps);
      await panel.getByRole('button', { name: 'Put Hero back on the page', exact: true }).click();
      await settle();
      check('"Put back" places it again where it was', (await order()).includes('hero') && /Hero is back where it was/.test(await panel.locator('#status-text').innerText()), await order());
      // The spot is gone: the whole part is replaced by something else.
      await target.evaluate(() => { document.querySelector('#app').replaceWith(Object.assign(document.createElement('div'), { id: 'other', textContent: 'Something else' })); });
      await target.waitForTimeout(300);
      await panel.evaluate(() => builderRefresh());
      await settle();
      check('when the spot is gone the list says so', /its spot is gone/.test(await panel.locator('#build-list').innerText()), await panel.locator('#build-list').innerText());
      await panel.getByRole('button', { name: 'Put Hero back on the page', exact: true }).click();
      await settle();
      check('"Put back" with the spot gone places it at the end of the page', (await target.evaluate(() => document.body.lastElementChild && document.body.lastElementChild.matches('.dfb-hero'))) && /at the end of the page/.test(await panel.locator('#status-text').innerText()), await panel.locator('#status-text').innerText());
      await target.close();
      await panel.close();
    }
    if (run('BuilderExport')) {
      // "Download ZIP" and "Copy CSS patch": the sections on the page as they are now, top first,
      // without the hidden ones, through the secrets check.
      const { FAKE } = require('./fixtures.js');
      const { panel, target } = await openPanel(env, vuln);
      await target.evaluate(() => {
        document.body.insertAdjacentHTML('afterbegin', '<div id="exp"><h2 id="exp-top">Top</h2><p id="exp-end">End</p></div>');
        window.scrollTo(0, 0);
      });
      await panel.evaluate(() => show('build'));
      await panel.waitForSelector('.build-card');
      const settle = () => panel.waitForTimeout(300);
      const put = (kind, sel, where, opts) => panel.evaluate(async ([k, s, w, o]) => call('builderInsert', builderSpec(DFSections.byId(k), o), { selector: s, where: w }), [kind, sel, where, opts || {}]);
      // Placed in an order that is not the page order: the export must follow the page.
      await put('hero', '#exp-top', 'after', { vars: { '--dfb-accent': '#0b7a3e' } });
      await put('cards', '#exp-end', 'before', { vars: { '--dfb-accent': '#b4232a' } });
      await put('hero', '#exp-end', 'before');
      await put('faq', '#exp-end', 'before', { tailwind: true });
      const list = await panel.evaluate(() => call('builderList'));
      const ids = Object.fromEntries(list.map((it, i) => [i, it.id]));
      // The second hero is hidden, so it is left out. The first hero gets an edit and a style value.
      await panel.evaluate((id) => call('builderHide', id, true), ids[2]);
      await panel.evaluate((id) => call('builderStyle', id, { 'padding-block': '72px' }), ids[0]);
      await target.evaluate(() => { document.querySelector('#exp .dfb-hero h1').textContent = 'Edited heading'; });
      await panel.evaluate(() => builderRefresh());
      await settle();
      const pos = await panel.evaluate(() => call('builderList'));
      check('the list gives each section its place on the page, top first', pos.map((it) => it.pos).join(',') === '0,1,2,3', JSON.stringify(pos.map((it) => [it.kind, it.pos])));
      const accents = await target.evaluate(() => [...document.querySelectorAll('#exp .dfb-hero')].map((el) => getComputedStyle(el).getPropertyValue('--dfb-accent').trim()).join(' '));
      check('two sections of one kind placed with different colours keep their own colours on the page', accents === '#0b7a3e #4f46e5', accents);
      const heroPad = await target.evaluate(() => getComputedStyle(document.querySelectorAll('#exp .dfb-hero')[1]).paddingTop);
      check('a hero keeps its own padding when another kind of section was placed after the first hero', heroPad === '80px', heroPad);
      check('"Download ZIP" and "Copy CSS patch" are there', (await panel.locator('#build-zip').isEnabled()) && (await panel.locator('#build-patch').isEnabled()));
      const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dfb-export-'));
      const [dl] = await Promise.all([panel.waitForEvent('download', { timeout: 15000 }), panel.click('#build-zip')]);
      const zipFile = path.join(scratch, 'sections.zip');
      await dl.saveAs(zipFile);
      const names = execFileSync('unzip', ['-Z1', zipFile]).toString().split('\n').filter(Boolean).sort();
      const zread = (p) => execFileSync('unzip', ['-p', zipFile, p]).toString();
      check('the download has a clear name', /^builder-sections-127\.0\.0\.1_\d+-\d{4}-\d\d-\d\dT[\d-]+\.zip$/.test(dl.suggestedFilename()), dl.suggestedFilename());
      const want = ['README.md', 'index.html', 'react/CardList.css', 'react/CardList.jsx', 'react/Hero.css', 'react/Hero.jsx', 'react/QuestionsAndAnswers.jsx', 'styles.css', 'vue/CardList.vue', 'vue/Hero.vue', 'vue/QuestionsAndAnswers.vue', 'web-components/dfb-cards-2.js', 'web-components/dfb-hero-1.js'];
      check('the ZIP holds the page, the CSS and React, Vue and Web Component files, and no hidden section', JSON.stringify(names) === JSON.stringify(want), names.join(' '));
      const html = zread('index.html');
      const at = (re) => html.search(re);
      check('the sections in index.html are in page order', at(/dfb-hero dfb-s1/) > -1 && at(/dfb-hero dfb-s1/) < at(/dfb-cards dfb-s2/) && at(/dfb-cards dfb-s2/) < html.search(/<h2[^>]*>[^<]*(question|FAQ)/i), html.replace(/\s+/g, ' ').slice(0, 300));
      check('the export has the text as it is on the page now', html.includes('Edited heading'));
      const css = zread('styles.css');
      check('styles.css has each section with its own colours and the style value', /\.dfb\.dfb-hero\.dfb-s1\{[^}]*--dfb-accent:#0b7a3e[^}]*padding-block:72px/.test(css) && /\.dfb\.dfb-cards\.dfb-s2\{[^}]*--dfb-accent:#b4232a/.test(css), css.slice(-500));
      check('the README says one section was left out', /1 section was left out/.test(zread('README.md')) && /Tailwind/.test(zread('README.md')));
      // index.html looks like the sections on the page.
      const look = (sel) => {
        const el = document.querySelector(sel);
        const h1 = el.querySelector('h1');
        const cs = getComputedStyle(el);
        const hs = getComputedStyle(h1);
        const btn = el.querySelector('a, button');
        return [cs.backgroundColor, cs.paddingTop, cs.textAlign, hs.color, hs.fontSize, hs.fontWeight, btn ? getComputedStyle(btn).backgroundColor : ''].join('|');
      };
      const dir = path.join(scratch, 'open');
      fs.mkdirSync(dir);
      execFileSync('unzip', ['-q', zipFile, '-d', dir]);
      const view = await env.ctx.newPage();
      await view.goto('file://' + path.join(dir, 'index.html'));
      const onPage = await target.evaluate(look, '#exp .dfb-hero:not([hidden])');
      const inFile = await view.evaluate(look, '.dfb-hero.dfb-s1');
      check('index.html shows the hero as it is on the page (colours, sizes, the style value)', onPage === inFile && /72px/.test(inFile), onPage + ' vs ' + inFile);
      // The web component draws the same section inside its own shadow root.
      await view.goto('about:blank');
      await view.setContent('<!DOCTYPE html><html><body style="margin:0"></body></html>');
      await view.addScriptTag({ type: 'module', content: fs.readFileSync(path.join(dir, 'web-components/dfb-hero-1.js'), 'utf8') });
      await view.evaluate(() => document.body.append(document.createElement('dfb-hero-1')));
      const inShadow = await view.evaluate(() => {
        const root = document.querySelector('dfb-hero-1').shadowRoot;
        const h1 = root && root.querySelector('h1');
        return h1 ? [h1.textContent, getComputedStyle(h1).color, getComputedStyle(root.querySelector('.dfb-hero')).paddingTop].join('|') : 'no shadow root';
      });
      check('the web component draws the section with its text and look', inShadow.startsWith('Edited heading|') && inShadow.endsWith('|72px'), inShadow);
      await view.close();
      // Copy CSS patch copies the same CSS as styles.css.
      await panel.evaluate(() => { window.__copyWas = window.copy; window.__copied = null; window.copy = async (t) => { window.__copied = t; }; });
      await panel.click('#build-patch');
      const patch = await panel.waitForFunction(() => window.__copied, null, { timeout: 3000 }).then(() => panel.evaluate(() => window.__copied), () => '');
      check('"Copy CSS patch" copies the same CSS as styles.css in the ZIP', patch === css, patch.slice(0, 200));
      // A key in a section's text: the secrets check stops the download until the person chooses.
      await target.evaluate((k) => { document.querySelector('#exp .dfb-hero h1').textContent = 'key ' + k; }, FAKE.stripe);
      let got = null;
      panel.once('download', (d) => { got = d; });
      await panel.click('#build-zip');
      const asked = await panel.waitForSelector('.guard-dialog', { timeout: 10000 }).then(() => true, () => false);
      await panel.click('#guard-cancel').catch(() => {});
      await panel.waitForTimeout(800);
      check('a key in a section opens the secrets check, and Cancel saves nothing', asked && !got);
      // A key in a section's extra CSS: "Copy CSS patch" asks first and Cancel copies nothing.
      await panel.evaluate(async (k) => { const spec = builderSpec(DFSections.byId('hero'), {}); spec.extraCss = '.dfb-hero__title::after{content:"' + k + '"}'; await call('builderInsert', spec, { selector: '#exp-top', where: 'before' }); }, FAKE.stripe);
      await panel.evaluate(() => { window.__copied = null; });
      await panel.click('#build-patch');
      const askedPatch = await panel.waitForSelector('.guard-dialog', { timeout: 10000 }).then(() => true, () => false);
      await panel.click('#guard-cancel').catch(() => {});
      await panel.waitForTimeout(500);
      check('"Copy CSS patch" goes through the secrets check too, and Cancel copies nothing', askedPatch && !(await panel.evaluate(() => window.__copied)));
      await panel.evaluate(() => { window.copy = window.__copyWas; });
      // With nothing on the page shown, the buttons are off.
      await panel.evaluate(async () => { for (const it of await call('builderList')) if (!it.hidden) await call('builderHide', it.id, true); builderRefresh(); });
      await settle();
      check('with every section hidden, "Download ZIP" and "Copy CSS patch" are off', (await panel.locator('#build-zip').isDisabled()) && (await panel.locator('#build-patch').isDisabled()));
      fs.rmSync(scratch, { recursive: true, force: true });
      await target.close();
      await panel.close();
    }
    if (run('BuilderCompare')) {
      // "Before and after": a picture of the window without the sections and one with them.
      const { panel, target } = await openPanel(env, vuln);
      await target.evaluate(() => { document.body.insertAdjacentHTML('afterbegin', '<div id="cmp-top" style="height:40px">Top</div>'); window.scrollTo(0, 0); });
      await panel.evaluate(() => show('build'));
      await panel.waitForSelector('.build-card');
      await panel.waitForFunction(() => typeof builderRefresh === 'function');
      await panel.evaluate(async () => {
        await call('builderInsert', builderSpec(DFSections.byId('hero'), {}), { selector: '#cmp-top', where: 'after' });
        const id = (await call('builderList'))[0].id;
        await call('builderStyle', id, { '--dfb-bg': '#204060' });
        builderRefresh();
      });
      await panel.waitForTimeout(400);
      const undoBefore = (await panel.evaluate(() => call('builderHistory'))).done.length;
      await target.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      // Here the panel is a tab of its own: the page must be the tab in view, as it is beside a side panel.
      await target.bringToFront();
      await panel.evaluate(() => document.querySelector('#build-compare-go').click());
      const drawn = await panel.waitForFunction(() => document.querySelectorAll('#build-compare figure img').length === 2 && [...document.querySelectorAll('#build-compare img')].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 20000 }).then(() => true, () => false);
      check('"Before and after" shows two pictures', drawn, await panel.locator('#build-compare').innerText().catch(() => ''));
      // The colour of the hero where it is in the window, in each picture.
      const where = await target.evaluate(() => { const r = document.querySelector('.dfb-hero').getBoundingClientRect(); return { x: (r.left + r.right) / 2 / innerWidth, y: (r.top + Math.min(r.bottom, innerHeight)) / 2 / innerHeight, top: r.top, bottom: r.bottom, vh: innerHeight }; });
      check('the page scrolled to the section first', where.top < where.vh && where.bottom > 0, JSON.stringify(where));
      // How much of each picture has the hero's colour. One point can land on the heading's text.
      const px = await panel.evaluate(() => [...document.querySelectorAll('#build-compare figure img')].map((img) => {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - 32) < 8 && Math.abs(d[i + 1] - 64) < 8 && Math.abs(d[i + 2] - 96) < 8) n++;
        return [img.closest('figure').querySelector('figcaption').textContent, (n / (c.width * c.height)).toFixed(3)];
      }));
      check('"After" shows the section and "Before" shows the page without it', px.length === 2 && px[0][0] === 'Before' && +px[0][1] < 0.01 && px[1][0] === 'After' && +px[1][1] > 0.15, JSON.stringify(px));
      check('the section is back on the page after the pictures', await target.evaluate(() => getComputedStyle(document.querySelector('.dfb-hero')).display !== 'none'));
      check('taking the pictures is not a change in the history', (await panel.evaluate(() => call('builderHistory'))).done.length === undoBefore);
      const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dfb-cmp-'));
      const [dl] = await Promise.all([panel.waitForEvent('download', { timeout: 15000 }), panel.click('#build-compare-zip')]);
      const zipFile = path.join(scratch, 'pics.zip');
      await dl.saveAs(zipFile);
      const names = execFileSync('unzip', ['-Z1', zipFile]).toString().split('\n').filter(Boolean).sort();
      check('"Download pictures" saves before, after and both side by side', names.join(' ') === 'after.png before-and-after.png before.png' && /^builder-before-after-127\.0\.0\.1_\d+-/.test(dl.suggestedFilename()), names.join(' ') + ' ' + dl.suggestedFilename());
      const size = (n) => { const b = execFileSync('unzip', ['-p', zipFile, n]); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
      const [bw, bh] = size('before.png');
      const [sw, sh] = size('before-and-after.png');
      check('the side by side picture holds both at full size', sw > 2 * bw && sh > bh, [bw, bh, sw, sh].join(' '));
      fs.rmSync(scratch, { recursive: true, force: true });
      // If the panel never asks for them back, the sections come back by themselves.
      await panel.evaluate(() => call('builderPeek', true));
      const goneNow = await target.evaluate(() => getComputedStyle(document.querySelector('.dfb-hero')).display === 'none');
      await target.waitForTimeout(15600);
      check('sections taken out of view come back by themselves after 15 seconds', goneNow && (await target.evaluate(() => getComputedStyle(document.querySelector('.dfb-hero')).display !== 'none')));
      // A hidden section stays hidden.
      await panel.evaluate(async () => { const id = (await call('builderList'))[0].id; await call('builderHide', id, true); await call('builderPeek', true); await call('builderPeek', false); });
      check('a section hidden by the person stays hidden', await target.evaluate(() => getComputedStyle(document.querySelector('.dfb-hero')).display === 'none'));
      await panel.evaluate(() => builderRefresh());
      await panel.waitForTimeout(300);
      check('with nothing shown, "Before and after" is off', await panel.locator('#build-compare-go').isDisabled());
      await target.close();
      await panel.close();
    }
    if (run('UnusedCss')) {
      // Audit → "Unused CSS": a guess per style rule, with states taken off the selector, rules for
      // other screens counted apart, sheets from another site named, and DevForge's own CSS left out.
      const { panel, target } = await openPanel(env, vuln);
      const other = `http://127.0.0.1:${fx.demo.port}/demo/site.css`;
      await target.evaluate((href) => {
        document.body.insertAdjacentHTML('afterbegin', '<div id="uc"><p class="uc-used">x</p><a class="uc-link" href="#">l</a><span class="uc-x">s</span><b class="uc-b">b</b></div><div id="__df_uc_own"><i class="uc-own">o</i></div>');
        const st = document.createElement('style');
        st.id = 'uc-sheet';
        st.textContent = [
          '.uc-used { color: red; }',
          '.uc-gone { color: blue; }',
          'a.uc-link:hover { color: green; }',
          '.uc-x::before { content: "*"; }',
          '.uc-a, .uc-b { margin: 0; }',
          '.uc-nobody:focus-visible { outline: 0; }',
          '.uc-own { color: pink; }',
          '@media print { .uc-print { color: black; } }',
          '@media (max-width: 1px) { .uc-tiny { color: black; } }',
          '@supports (not-a-property: 1) { .uc-sup { color: black; } }',
          '@media (min-width: 1px) { .uc-wide-gone { color: black; } }',
        ].join('\n');
        document.head.append(st);
        const l = document.createElement('link');
        l.rel = 'stylesheet';
        l.href = href;
        document.head.append(l);
      }, other);
      await target.waitForFunction((href) => [...document.styleSheets].some((x) => x.href === href), other, { timeout: 5000 }).catch(() => {});
      await panel.evaluate(async () => call('builderInsert', builderSpec(DFSections.byId('hero'), {}), { selector: '#uc', where: 'after' }));
      const r = await panel.evaluate(() => call('cssUsage'));
      const mine = r.sheets.find((x) => /uc-sheet/.test(x.source));
      const sels = mine ? mine.list.map((l) => l.selector) : [];
      check('the test sheet is found, with all its style rules counted', mine && mine.readable && mine.rules === 11, JSON.stringify(mine));
      check('rules that match nothing are listed, and nothing else', JSON.stringify(sels.sort()) === JSON.stringify(['.uc-gone', '.uc-nobody:focus-visible', '.uc-own', '.uc-wide-gone']), sels.join(' | '));
      check('a rule with :hover or ::before counts as used when its element is there', mine && !sels.some((x) => /uc-link|uc-x/.test(x)));
      check('a selector list counts as used when one part matches', !sels.some((x) => /uc-a/.test(x)));
      check('rules for print, a tiny screen or an unsupported feature are counted apart, not as unused', mine && mine.inactive === 3 && mine.unused === 4, mine && JSON.stringify({ inactive: mine.inactive, unused: mine.unused }));
      check("a rule that only matches DevForge's own elements counts as unused", sels.includes('.uc-own'));
      check('a stylesheet from another site is named as not readable', r.sheets.some((x) => x.source === other && !x.readable), JSON.stringify(r.sheets.map((x) => [x.source, x.readable])));
      check("the Builder's own CSS is not in the list", !r.sheets.some((x) => /dfb-/.test(JSON.stringify(x.list))) && r.sheets.every((x) => !/made by a script/.test(x.source)), JSON.stringify(r.sheets.map((x) => x.source)));
      // The Audit tab shows it, says it is a guess, and the list can be saved.
      await panel.evaluate(() => show('audit'));
      await panel.click('#aud-unused-css');
      await panel.waitForSelector('#aud-unused-note', { timeout: 15000 });
      const view = await panel.locator('#aud-unused-note').locator('..').innerText();
      check('the Audit tab says it is a guess and why', /This is a guess/.test(view) && /Unused CSS \(a guess\)/.test(view), view.slice(0, 300));
      check('the table has the test sheet with 4 rules that match nothing', /<style> #\d+ \(#uc-sheet\)\s+11\s+4\s\(36%\)/.test(view), view.slice(0, 800));
      check('the sheet from the other site is named under the table', view.includes(other) && /could not be read/.test(view));
      const [dl] = await Promise.all([panel.waitForEvent('download', { timeout: 15000 }), panel.click('#aud-unused-dl')]);
      const txt = fs.readFileSync(await dl.path(), 'utf8');
      check('"Download the list" saves the selectors as a text file', /^unused-css-127\.0\.0\.1_\d+-.+\.txt$/.test(dl.suggestedFilename()) && /A guess: check before you delete/.test(txt) && txt.includes('.uc-gone') && !txt.includes('.uc-used'), dl.suggestedFilename() + ' ' + txt.slice(0, 300));
      await panel.close();
    }
    if (run('ThirdParty')) {
      // Network → "Other sites this page uses": the requests in the list, grouped by site.
      const { panel, target } = await openPanel(env, vuln);
      const other = `http://localhost:${fx.demo.port}`;
      await target.evaluate(async (o) => {
        const l = document.createElement('link');
        l.rel = 'stylesheet';
        l.href = o + '/demo/site.css?tp=1';
        document.head.append(l);
        await new Promise((r) => { l.onload = l.onerror = r; });
        await fetch(o + '/demo/site.css?tp=2', { mode: 'no-cors' }).catch(() => {});
      }, other);
      await panel.evaluate(() => show('network'));
      await panel.waitForSelector('#net-third', { timeout: 15000 });
      await panel.click('button:text-is("Refresh")');
      await panel.waitForTimeout(800);
      const head = await panel.textContent('#net-third summary');
      check('the card says how many other sites the page uses', /^Other sites this page uses \(\d+\)$/.test(head) && !/\(0\)/.test(head), head);
      await panel.click('#net-third summary');
      await panel.waitForSelector('#net-third table', { timeout: 5000 });
      const rows = await panel.$$eval('#net-third table tbody tr', (trs) => trs.map((tr) => [tr.querySelector('.tp-site').textContent, ...[...tr.cells].slice(1).map((c) => c.textContent.trim()), [...tr.querySelectorAll('.tp-host')].map((x) => x.textContent).join(',')]));
      const lh = rows.find((r) => r[0] === 'localhost');
      check('the other site is a row with its requests, kinds and host name', lh && +lh[1] >= 2 && /stylesheet/.test(lh[3]) && /data call/.test(lh[3]) && lh[4] === 'localhost', JSON.stringify(rows));
      check('a size the other site hides is said to be unknown, not zero', lh && /unknown size/.test(lh[2]), lh && lh[2]);
      const own = await panel.textContent('#net-third .sev-info');
      check('this site is summed up above the table and not in it', /^This site \(127\.0\.0\.1\): \d+ requests?, /.test(own) && !rows.some((r) => r[0] === '127.0.0.1'), own);
      // A new request shows up when the list is drawn again.
      await target.evaluate((o) => fetch(o.replace('localhost', '[::1]') + '/demo/site.css?tp=3', { mode: 'no-cors' }).catch(() => {}), other);
      await panel.click('button:text-is("Refresh")');
      await panel.waitForTimeout(800);
      const rows2 = await panel.$$eval('#net-third .tp-site', (els) => els.map((x) => x.textContent));
      check('the card follows the list as new requests come in', rows2.includes('[::1]') || rows2.includes('::1'), JSON.stringify(rows2));
      await panel.close();
    }
    if (run('PageCompare')) {
      // Compare tab: two snapshots of the page, what changed between them, saved through the secrets check.
      const { FAKE } = require('./fixtures.js');
      const { panel, target, tabId } = await openPanel(env, vuln);
      await panel.evaluate(() => show('compare'));
      await panel.waitForSelector('#pc-take-a');
      check('Compare A and B is off until both snapshots are taken, and the panel says why', (await panel.isDisabled('#pc-run')) && (await panel.textContent('#pc-why')) === 'Take A and B first.');
      // Another panel (closed and opened again, or in another window) on the same tab.
      const otherPanel = async () => {
        const p2 = await env.ctx.newPage();
        await p2.goto(panel.url());
        await p2.evaluate((id) => {
          chrome.tabs.query = async () => [await chrome.tabs.get(id)];
        }, tabId);
        await p2.evaluate(() => show('compare'));
        await p2.waitForSelector('#pc-take-a');
        return p2;
      };
      await target.evaluate(() => {
        document.body.insertAdjacentHTML('afterbegin', '<div id="pc" style="background-color: rgb(20, 160, 90)"><h2 id="pc-h">Prices</h2><p>Old line</p><button id="pc-btn" style="background-color: rgb(0, 0, 255)">Buy</button></div>');
      });
      // Waits for this snapshot, not an earlier one, and says what the panel showed if it never comes.
      const take = async (w) => {
        await target.bringToFront();
        const before = await panel.evaluate((W) => PC[W] && PC[W].takenAt, w.toUpperCase());
        await panel.click('#pc-take-' + w);
        await panel
          .waitForFunction(([W, b]) => PC[W] && PC[W].takenAt !== b && !/Taking/.test(document.querySelector('#status').textContent), [w.toUpperCase(), before], { timeout: 40000 })
          .catch(async () => console.log('  snapshot ' + w + ' did not finish; status: ' + (await panel.textContent('#status')).trim()));
        await panel.bringToFront();
        return panel.textContent('#status');
      };
      // Notes which tab is showing in the window at the moment of the screenshot: it must be the page, not this panel.
      await panel.evaluate(() => {
        const real = chrome.tabs.captureVisibleTab.bind(chrome.tabs);
        window.__pcShown = [];
        chrome.tabs.captureVisibleTab = async (win, opts) => {
          // chrome.tabs.query is replaced for this test, so ask the window itself.
          const t = (await chrome.windows.get(win, { populate: true })).tabs.find((x) => x.active);
          window.__pcShown.push(t && t.id);
          return real(win, opts);
        };
      });
      const st = await take('a');
      const shown = await panel.evaluate(() => window.__pcShown);
      // And the picture itself shows the page: the green test block at the top is in it.
      const spot = await target.evaluate(() => {
        const r = document.getElementById('pc').getBoundingClientRect();
        return { x: Math.round((r.left + 4) * devicePixelRatio), y: Math.round((r.top + 4) * devicePixelRatio) };
      });
      const px = await panel.evaluate(async ({ x, y }) => {
        const i = new Image();
        await new Promise((r) => {
          i.onload = r;
          i.src = PC.shots.A;
        });
        const c = document.createElement('canvas');
        c.width = i.naturalWidth;
        c.height = i.naturalHeight;
        const g = c.getContext('2d');
        g.drawImage(i, 0, 0);
        return Array.from(g.getImageData(x, y, 1, 1).data.slice(0, 3));
      }, spot);
      check('the screenshot is taken while the page is the tab on show, and shows the page', shown.length === 1 && shown[0] === tabId && [20, 160, 90].every((v, k) => Math.abs(px[k] - v) <= 8), JSON.stringify({ shown, tabId, spot, px }));
      check('taking A says how many elements it read', /Snapshot A taken: \d+ elements\./.test(st), st);
      check('with only A taken, the panel says B is missing', (await panel.isDisabled('#pc-run')) && (await panel.textContent('#pc-why')) === 'Take B first.');
      const A = await panel.evaluate(() => PC.A);
      check('snapshot A holds headings, text, styles, tokens, load times and a screenshot', A.dom.headings.some((x) => x.text === 'Prices') && A.dom.text.includes('Old line') && A.styles.some((x) => x.key === 'button#pc-btn') && A.tokens && Array.isArray(A.tokens.colors) && A.perf && A.perf.elements === A.dom.elements && (await panel.evaluate(() => !!PC.shots.A)), JSON.stringify({ h: A.dom.headings, k: A.styles.map((x) => x.key).slice(0, 20) }));
      // Change the page: text, a link, a style, a CSS variable, and DevForge's own element that must not count.
      await target.evaluate((secret) => {
        document.getElementById('pc-h').textContent = 'New prices';
        document.querySelector('#pc p').textContent = 'New line with key ' + secret;
        document.getElementById('pc').insertAdjacentHTML('beforeend', '<a href="/pc-new">New link</a>');
        document.getElementById('pc-btn').style.backgroundColor = 'rgb(0, 128, 0)';
        const s = document.createElement('style');
        s.textContent = ':root { --pc-added: 3px; }';
        document.head.append(s);
        document.body.insertAdjacentHTML('beforeend', '<div id="__df_pc_own"><h1>DevForge own heading</h1></div>');
      }, FAKE.aws);
      // The snapshot stays when another tab is shown.
      await panel.evaluate(() => show('home'));
      await panel.evaluate(() => show('compare'));
      await panel.waitForSelector('#pc-snap-a .pc-url');
      check('snapshot A is still there after visiting another tab', (await panel.textContent('#pc-snap-a')).includes('127.0.0.1') && (await panel.textContent('#pc-take-a')) === 'Take A again');
      await take('b');
      const p2 = await otherPanel();
      const kept = await p2.evaluate(() => ({ a: PC.A && PC.A.takenAt, b: PC.B && PC.B.takenAt, shot: /^data:image\/png;base64,/.test(PC.shots.A || ''), why: !!document.querySelector('#pc-why') }));
      const mine = await panel.evaluate(() => ({ a: PC.A.takenAt, b: PC.B.takenAt }));
      check('a panel opened again still has both snapshots, with the screenshot, and Compare is on', kept.a === mine.a && kept.b === mine.b && kept.shot && !kept.why && !(await p2.isDisabled('#pc-run')), JSON.stringify({ kept, mine }));
      await p2.close();
      await panel.click('#pc-run');
      await panel.waitForSelector('#pc-summary', { timeout: 20000 });
      const R = await panel.evaluate(() => PC.result.r);
      const sh = await panel.evaluate(() => ({ comparable: PC.result.sh.comparable, ratio: PC.result.sh.ratio }));
      check('the same page at two moments is said so', R.samePage === true && /The same page at two moments\./.test(await panel.textContent('#pc-summary')));
      check('the changed heading is one removed and one added', R.dom.headings.removed.includes('h2 Prices') && R.dom.headings.added.includes('h2 New prices'), JSON.stringify(R.dom.headings));
      check('changed text and a new link are found', R.dom.text.removed.includes('Old line') && R.dom.text.added.some((t) => /^New line with key/.test(t)) && R.dom.links.added.some((l) => /\/pc-new$/.test(l)), JSON.stringify({ t: R.dom.text, l: R.dom.links }));
      const btn = R.styles.changed.find((c) => c.key === 'button#pc-btn');
      check("the button's new background colour is a style change", btn && btn.props.some((p) => p.prop === 'background-color' && p.a === 'rgb(0, 0, 255)' && p.b === 'rgb(0, 128, 0)'), JSON.stringify(R.styles.changed));
      check('the new CSS variable and colour are token changes', R.tokens.variables.added.includes('--pc-added') && R.tokens.colors.added.includes('#008000'), JSON.stringify(R.tokens).slice(0, 400));
      check("DevForge's own elements are not part of the snapshot", !R.dom.headings.added.some((x) => /DevForge own/.test(x)) && !(await panel.evaluate(() => PC.B.styles.some((x) => /__df_/.test(x.key)))));
      check('the screenshots are compared and some pixels changed', sh.comparable && sh.ratio > 0 && sh.ratio < 0.5, JSON.stringify(sh));
      const parts = await panel.$$eval('#pc-out details > summary', (els) => els.map((e) => e.textContent));
      check('the result has its parts, each with a count', ['Page details', 'Content', 'Styles', 'Tokens', 'Load and speed', 'Screenshot'].every((n) => parts.some((p) => p.startsWith(n + ' ('))), JSON.stringify(parts));
      // Saving goes through the secrets check: the page text now holds a fake key.
      await panel.click('#pc-save-md');
      const asked = await panel.waitForSelector('.guard-dialog', { timeout: 10000 }).then(() => true, () => false);
      check('Save Markdown goes through the secrets check', asked);
      const [dl] = await Promise.all([panel.waitForEvent('download', { timeout: 15000 }), panel.click('#guard-keep')]);
      const md = fs.readFileSync(await dl.path(), 'utf8');
      check('the Markdown report is saved with the changes in it', /^page-compare-127\.0\.0\.1-.+\.md$/.test(dl.suggestedFilename()) && /^# Page Compare/.test(md) && md.includes('Added headings (1):') && md.includes('`h2 New prices`') && md.includes('| background-color | rgb(0, 0, 255) | rgb(0, 128, 0) |'), dl.suggestedFilename() + ' ' + md.slice(0, 400));
      await panel.click('#pc-save-json');
      await panel.waitForSelector('.guard-dialog', { timeout: 10000 }).catch(() => {});
      const [dl2] = await Promise.all([panel.waitForEvent('download', { timeout: 15000 }), panel.click('#guard-keep')]);
      let js = null;
      try {
        js = JSON.parse(fs.readFileSync(await dl2.path(), 'utf8'));
      } catch (_) {
        /* not JSON: the check below fails */
      }
      check('the JSON report is valid, has the summary and no picture data', js && js.summary.total === R.summary.total && js.screenshot.comparable === true && !/data:image/.test(JSON.stringify(js)), dl2.suggestedFilename());
      // A snapshot saved to a file, and loaded back. B holds the fake key: the secrets check masks it in
      // the text, and the screenshot comes through whole.
      const files = fs.mkdtempSync(path.join(os.tmpdir(), 'df-pcfile-'));
      const waitB = panel.waitForEvent('download', { timeout: 15000 });
      await panel.click('#pc-save-b');
      const askedB = await panel.waitForSelector('.guard-dialog', { timeout: 5000 }).then(() => true, () => false);
      if (askedB) await panel.click('#guard-mask');
      const dlB = await waitB;
      const fileB = path.join(files, 'b-' + dlB.suggestedFilename());
      await dlB.saveAs(fileB);
      const textB = fs.readFileSync(fileB, 'utf8');
      let jb = null;
      try {
        jb = JSON.parse(textB);
      } catch (_) {
        /* not JSON: the check below fails */
      }
      const liveB = await panel.evaluate(() => ({ at: PC.B.takenAt, shot: PC.shots.B }));
      check(
        'Save B to a file: the secrets check masks the key in the text, and the screenshot is saved whole',
        askedB && /^page-snapshot-127\.0\.0\.1-.+\.json$/.test(dlB.suggestedFilename()) && jb && jb.format === 'devforge-page-snapshot' && jb.version === 1 && jb.snapshot.takenAt === liveB.at && !textB.includes(FAKE.aws) && textB.includes('[REDACTED') && jb.screenshot === liveB.shot,
        dlB.suggestedFilename() + ' ' + textB.slice(0, 300)
      );
      const [dlA] = await Promise.all([panel.waitForEvent('download', { timeout: 15000 }), panel.click('#pc-save-a')]);
      const fileA = path.join(files, 'a-' + dlA.suggestedFilename());
      await dlA.saveAs(fileA);
      const before = await panel.evaluate(() => ({ a: PC.A.takenAt, b: PC.B.takenAt, shotA: PC.shots.A }));
      await panel.click('#pc-clear');
      await panel.waitForFunction(() => !PC.A && !PC.B);
      await panel.setInputFiles('#pc-file-a', fileA);
      await panel.waitForFunction(() => PC.A && !PC.busy, null, { timeout: 10000 });
      const loadedMsg = (await panel.textContent('#status')).trim();
      await panel.setInputFiles('#pc-file-b', fileB);
      await panel.waitForFunction(() => PC.B && !PC.busy, null, { timeout: 10000 });
      const loaded = await panel.evaluate(() => ({ a: PC.A.takenAt, b: PC.B.takenAt, shotA: PC.shots.A, url: document.querySelector('#pc-snap-a .pc-url').textContent }));
      check(
        'Load A and B from the files: the same snapshots come back, with the screenshot, and the panel says so',
        loaded.a === before.a && loaded.b === before.b && loaded.shotA === before.shotA && loaded.url.includes('127.0.0.1') && /^Snapshot A loaded from a-page-snapshot-127\.0\.0\.1-[^ ]+\.json: \d+ elements, taken [^\n]+\./.test(loadedMsg),
        loadedMsg + ' ' + JSON.stringify({ a: loaded.a === before.a, b: loaded.b === before.b, shot: loaded.shotA === before.shotA })
      );
      await panel.click('#pc-run');
      await panel.waitForSelector('#pc-summary', { timeout: 20000 });
      const RF = await panel.evaluate(() => PC.result.r);
      check('two loaded snapshots compare like the ones taken', RF.dom.headings.removed.includes('h2 Prices') && RF.dom.headings.added.includes('h2 New prices') && RF.summary.dom === R.summary.dom, JSON.stringify(RF.summary));
      const p5 = await otherPanel();
      const keptLoaded = await p5.evaluate(() => ({ a: PC.A && PC.A.takenAt, b: PC.B && PC.B.takenAt }));
      await p5.close();
      check('loaded snapshots are kept for a panel opened again', keptLoaded.a === before.a && keptLoaded.b === before.b, JSON.stringify(keptLoaded));
      // Files that are not snapshots are refused, and the snapshot already there stays.
      const notJson = path.join(files, 'notes.json');
      fs.writeFileSync(notJson, 'hello');
      await panel.setInputFiles('#pc-file-b', notJson);
      await panel.waitForFunction(() => /notes\.json was not loaded/.test(document.querySelector('#status').textContent), null, { timeout: 10000 }).catch(() => {});
      const msg1 = await panel.textContent('#status');
      const other = path.join(files, 'report.json');
      fs.writeFileSync(other, JSON.stringify({ summary: { total: 3 } }));
      await panel.setInputFiles('#pc-file-b', other);
      await panel.waitForFunction(() => /report\.json was not loaded/.test(document.querySelector('#status').textContent), null, { timeout: 10000 }).catch(() => {});
      const msg2 = await panel.textContent('#status');
      check(
        'a file that is not a snapshot is refused with the reason, and B stays as it was',
        msg1.includes('notes.json was not loaded: it is not a JSON file.') && msg2.includes('report.json was not loaded. It is not a DevForge snapshot file.') && (await panel.evaluate((t) => PC.B.takenAt === t, before.b)),
        msg1 + ' | ' + msg2
      );
      // "Open and take B": the address opens in the same tab, and B is taken once it has loaded.
      await target.bringToFront();
      // The test page sends its last heading 1.5 s after the first one.
      await panel.fill('#pc-addr', vuln + 'pc-slow?third=1');
      await panel.click('#pc-open-b');
      await panel.waitForFunction(() => PC.B && /third=1/.test(PC.B.url) && !PC.busy, null, { timeout: 40000 }).catch(() => {});
      const opened = (await panel.textContent('#status')).trim();
      check(
        'Open and take B opens the address in this tab and takes B once it has fully loaded',
        target.url().includes('pc-slow?third=1') &&
          (await panel.evaluate(() => /third=1/.test(PC.B.url) && !!PC.shots.B && PC.B.dom.headings.some((x) => x.text === 'Arrived at the end'))) &&
          /^Opened http:\/\/127\.0\.0\.1:\d+\/pc-slow\?third=1 and took snapshot B: \d+ elements\./.test(opened),
        opened + ' ' + target.url() + ' ' + JSON.stringify(await panel.evaluate(() => PC.B.dom.headings.slice(0, 4)))
      );
      // The same address again is a reload: B must be read from the new page, not the old one.
      await target.evaluate(() => document.body.insertAdjacentHTML('afterbegin', '<h2 id="pc-gone">Only before the reload</h2>'));
      await target.bringToFront();
      const lastB = await panel.evaluate(() => PC.B.takenAt);
      await panel.click('#pc-open-b');
      await panel.waitForFunction((t) => PC.B.takenAt !== t && !PC.busy, lastB, { timeout: 40000 }).catch(() => {});
      check(
        'opening the same address again reads the reloaded page, once it has fully loaded',
        await panel.evaluate((t) => PC.B.takenAt !== t && !PC.B.dom.headings.some((x) => x.text === 'Only before the reload') && PC.B.dom.headings.some((x) => x.text === 'Arrived at the end'), lastB),
        JSON.stringify(await panel.evaluate(() => PC.B.dom.headings.slice(0, 5)))
      );
      // Only web addresses are opened.
      const urlNow = target.url();
      const keepB = await panel.evaluate(() => PC.B.takenAt);
      await panel.fill('#pc-addr', 'javascript:alert(1)');
      await panel.click('#pc-open-b');
      await panel.waitForTimeout(500);
      check(
        'an address that is not http or https is not opened',
        (await panel.textContent('#status')).includes('Only http and https addresses can be opened here.') && target.url() === urlNow && (await panel.evaluate((t) => PC.B.takenAt === t, keepB))
      );
      // A page that does not finish loading in time: the panel says so and B stays.
      await panel.evaluate(() => (PC.timeLimit = 500));
      await panel.fill('#pc-addr', vuln + 'hostile-slow');
      await target.bringToFront();
      await panel.click('#pc-open-b');
      await panel.waitForFunction(() => /did not finish loading/.test(document.querySelector('#status').textContent), null, { timeout: 10000 }).catch(() => {});
      const slowMsg = await panel.textContent('#status');
      await panel.evaluate(() => (PC.timeLimit = 30000));
      check(
        'a page that does not load in time gets a message, B stays, and the buttons come back',
        slowMsg.includes('The page did not finish loading within 0.5 seconds. Take B when it has loaded.') && (await panel.evaluate((t) => PC.B.takenAt === t, keepB)) && !(await panel.isDisabled('#pc-open-b')),
        slowMsg
      );
      await target.waitForLoadState('load');
      // Two addresses, and a window of another size: the screenshots are not compared.
      await target.goto(vuln + '?second=1');
      await target.setViewportSize({ width: 900, height: 600 });
      await take('b');
      await panel.click('#pc-run');
      await panel.waitForFunction(() => PC.result && /second=1/.test(PC.result.r.b.url), null, { timeout: 20000 });
      const R2 = await panel.evaluate(() => ({ same: PC.result.r.samePage, page: PC.result.r.page.map((p) => p.field), sh: PC.result.sh.comparable, reason: PC.result.sh.reason }));
      check('two addresses are said to be two addresses', R2.same === false && R2.page.includes('Address') && /Two different addresses\./.test(await panel.textContent('#pc-summary')), JSON.stringify(R2));
      check('screenshots of another size are not compared, and the panel says why', R2.sh === false && /different sizes/.test(R2.reason) && /different sizes/.test(await panel.textContent('#pc-shot-part')), JSON.stringify(R2));
      // A page that does not answer: the snapshot is given up after the time limit, and the late answer is dropped.
      const keptA = await panel.evaluate(() => PC.A.takenAt);
      await panel.evaluate(() => {
        PC.timeLimit = 1500;
        window.__realCall = call;
        window.call = (name, ...args) => (name === 'pageSnapshot' ? new Promise((r) => setTimeout(r, 4000)).then(() => window.__realCall(name, ...args)) : window.__realCall(name, ...args));
      });
      await target.bringToFront();
      await panel.click('#pc-take-a');
      await panel.waitForTimeout(300);
      const off = await panel.evaluate(() => ['#pc-run', '#pc-take-a', '#pc-take-b', '#pc-clear'].map((s) => document.querySelector(s).disabled));
      check('while a snapshot is being taken, Compare, Clear and the other Take button are off', off.every(Boolean), JSON.stringify(off));
      await panel.waitForFunction(() => /did not answer/.test(document.querySelector('#status').textContent), null, { timeout: 10000 }).catch(() => {});
      const late = await panel.textContent('#status');
      await panel.waitForTimeout(4500);
      check('a page that does not answer in time gets a message, and its late answer is not kept', /The page did not answer within 1\.5 seconds\. Wait until it has loaded, then take A again\./.test(late) && (await panel.evaluate((t) => PC.A.takenAt === t, keptA)) && !(await panel.isDisabled('#pc-take-a')), late);
      await panel.evaluate(() => {
        window.call = window.__realCall;
        PC.timeLimit = 30000;
      });
      // Storage full: the snapshots are kept without the screenshots, and the panel says so.
      await panel.evaluate(() => {
        window.__realSet = chrome.storage.session.set;
        chrome.storage.session.set = (o) => (o.pageCompare && Object.keys(o.pageCompare.shots || {}).some((k) => o.pageCompare.shots[k]) ? Promise.reject(new Error('Session storage quota bytes exceeded.')) : window.__realSet.call(chrome.storage.session, o));
      });
      const full = await take('a');
      await panel.evaluate(() => (chrome.storage.session.set = window.__realSet));
      const p4 = await otherPanel();
      const noShot = await p4.evaluate(() => ({ a: !!PC.A, shot: !!PC.shots.A }));
      await p4.close();
      check('when the screenshots do not fit, the snapshots are kept without them and the panel says so', /The screenshots are too large to keep when the panel closes; the rest is kept\./.test(full) && noShot.a && !noShot.shot && (await panel.evaluate(() => !!PC.shots.A)), full + ' ' + JSON.stringify(noShot));
      await panel.click('#pc-clear');
      await panel.waitForFunction(() => !PC.A && !PC.B);
      const p3 = await otherPanel();
      const gone = await p3.evaluate(async () => !PC.A && !PC.B && (await chrome.storage.session.get('pageCompare')).pageCompare === undefined);
      await p3.close();
      check('Clear both removes the snapshots and the result, also for a panel opened later', gone && (await panel.evaluate(() => !PC.A && !PC.B && !PC.result)) && (await panel.isDisabled('#pc-run')) && !(await panel.$('#pc-summary')));
      await panel.close();
    }
    if (run('SiteMirror')) {
      // Site tab, "Mirror this site": pages of the same site, one at a time, robots.txt respected,
      // links between the copies working from disk, and the secrets check before the ZIP.
      const { FAKE } = require('./fixtures.js');
      const site = `http://127.0.0.1:${fx.mirror.port}`;
      const host = '127.0.0.1_' + fx.mirror.port;
      const { panel, target } = await openPanel(env, site + '/');
      await panel.evaluate(() => show('site'));
      await panel.waitForSelector('#mirror-go');
      check('"Mirror this site" stays off until the box says you own the site or may copy it', await panel.isDisabled('#mirror-go'));
      await panel.fill('#mirror-pages', '500');
      await panel.dispatchEvent('#mirror-pages', 'change');
      check('the page count is held to 50 at most', (await panel.inputValue('#mirror-pages')) === '50' && (await panel.evaluate(() => MIRROR.pages)) === 50);
      await panel.fill('#mirror-pages', '10');
      await panel.dispatchEvent('#mirror-pages', 'change');
      await panel.check('#mirror-allowed');
      await panel.evaluate(() => (MIRROR.delay = 300));
      const files = fs.mkdtempSync(path.join(os.tmpdir(), 'dfm-'));
      const logFrom = fx.mirror.log.length;
      const dlWait = panel.waitForEvent('download', { timeout: 120000 });
      await panel.click('#mirror-go');
      // The copied script holds a fake key, so the secrets check must open. Mask it.
      const asked = await panel.waitForSelector('.guard-dialog', { timeout: 90000 }).then(() => true, () => false);
      if (asked) await panel.click('#guard-mask');
      const dl = await dlWait;
      const zipFile = path.join(files, dl.suggestedFilename());
      await dl.saveAs(zipFile);
      await panel.waitForFunction(() => !MIRROR.running, null, { timeout: 20000 });
      const msg = (await panel.textContent('#status')).trim();
      const names = execFileSync('unzip', ['-Z1', zipFile]).toString().split('\n').filter(Boolean).sort();
      const zread = (p) => execFileSync('unzip', ['-p', zipFile, p]).toString();
      check('the ZIP is named after the site', /^mirror-127-0-0-1-\d+-\d{4}-\d\d-\d\dT[\d-]+\.zip$/.test(dl.suggestedFilename()), dl.suggestedFilename());
      const pagesWant = ['index.html', 'about.html', 'docs/index.html', 'docs/intro.html', 'chain/1.html', 'chain/2.html', 'chain/3.html', 'chain/4.html', 'chain/5.html', 'chain/6.html'].map((x) => 'site/' + host + '/' + x);
      // The stylesheet served from /style.php?v=1 is saved with a .css ending, so it loads from disk.
      const phpCss = require('../lib/site.js').urlToPath(site + '/style.php.css?v=1', new Map()).split('/').pop();
      const iconSvg = require('../lib/site.js').urlToPath(site + '/icons.svg?name=dot', new Map()).split('/').pop();
      const filesWant = ['css/site.css', phpCss, iconSvg, 'js/app.js', 'img/logo.png', 'img/bg.png', 'img/big.png', 'img/w_9,h_9/cdn.png', 'img/icon.svg', 'fonts/a.woff2'].map((x) => 'site/' + host + '/' + x);
      // _devforge-secrets.md is the note the secrets check adds when it masks something.
      const want = ['README.md', '_devforge-secrets.md', '_devforge/report.json', 'index.html', ...pagesWant, ...filesWant].sort();
      check('10 pages of the site and the files they use are in the ZIP, and nothing else', JSON.stringify(names) === JSON.stringify(want), names.join(' '));
      check('the panel says what was copied, what failed and what robots.txt kept out', /^Copied 10 pages and 10 files \([^)]+\), 2 could not be read, 1 left out because of robots\.txt\./.test(msg), msg);
      const reqs = fx.mirror.log.slice(logFrom).map((r) => r.url);
      check('robots.txt is read first, and the page it keeps out is never requested', reqs[0] === '/robots.txt' && !reqs.some((u) => u.startsWith('/private/')), reqs.slice(0, 5).join(' '));
      check('files that are not pages, and pages of other sites, are not requested as pages', !reqs.includes('/report.pdf') && !reqs.includes('/chain/7'), reqs.join(' '));
      // One request per page. The browser follows the /old redirect to /about inside that same
      // request, so the /about right after /old is not a request of its own.
      const pageLog = fx.mirror.log.slice(logFrom).filter((r) => !/^\/(css|js|img|fonts)\/|^\/(style\.php|icons)/.test(r.url) && r.url !== '/robots.txt');
      const pageTimes = pageLog.filter((r, i) => !(i > 0 && pageLog[i - 1].url === '/old')).map((r) => r.t);
      const gaps = pageTimes.slice(1).map((t, i) => t - pageTimes[i]);
      check('pages are requested one at a time, with the pause between them', pageTimes.length >= 10 && Math.min(...gaps) >= 280, JSON.stringify(gaps));
      const report = JSON.parse(zread('_devforge/report.json'));
      const why = (u) => (report.items.find((x) => x.url === site + u) || {}).reason || '';
      check('the report says why each address was not copied', /robots\.txt/.test(why('/private/plans')) && /HTTP 404/.test(why('/missing')) && /not an HTML page/.test(why('/notes')) && /redirects to .*\/about, copied once/.test(why('/old')) && report.summary.counts.pages === 10 && report.summary.counts.linksLeft >= 1, JSON.stringify(report.summary.counts) + ' away: ' + why('/away'));
      check('a redirect to another site is not followed into the copy', report.items.some((x) => x.url === site + '/away' && x.status === 'failed'), why('/away'));
      const home = zread('site/' + host + '/index.html');
      check('links between copied pages point at the copies, others at the live site', home.includes('href="about.html"') && home.includes('href="docs/index.html"') && home.includes('href="docs/intro.html#top"') && home.includes('href="chain/1.html"') && home.includes(`href="${site}/private/plans"`) && home.includes('href="about.html">Old') && home.includes('href="https://other.example/"'), home.slice(0, 900));
      check('the page uses the copied stylesheet, script and image', home.includes('href="css/site.css"') && home.includes('href="' + phpCss + '"') && /\.css$/.test(phpCss) && home.includes('src="js/app.js"') && home.includes('src="img/logo.png"'), home.slice(0, 600));
      check('a <style> in a copied page carries its mask icon too', /\.tag\{mask-image:url\("data:image\/svg\+xml;base64,/.test(home), (home.match(/<style>[^<]*\.tag[^<]*<\/style>/) || [''])[0].slice(0, 200));
      const docsSets = zread('site/' + host + '/docs/index.html').match(/srcset="[^"]*"/g) || [];
      // A srcset may leave out the space after a comma, and a picture address may hold commas (image CDNs).
      check('a srcset with no space after a comma, or with commas in an address, points at the copies', docsSets.includes('srcset="../img/logo.png 1x, ../img/big.png 2x"') && /^srcset="\.\.\/img\/w_9(,|%2C)h_9\/cdn\.png 2x"$/.test(docsSets[1]), docsSets.join(' '));
      // The panel renames handler attributes while it reads each page; the copy has them as the page did.
      const aboutCopy = zread('site/' + host + '/about.html');
      check('a copied page keeps its inline handler as the page had it', aboutCopy.includes('onclick="return true"') && !/df-muted/.test(aboutCopy), (aboutCopy.match(/<a[^>]*missing[^>]*>/) || [aboutCopy.slice(0, 300)])[0]);
      const intro = zread('site/' + host + '/docs/intro.html');
      check('a page in a folder links back with a relative path', intro.includes('href="../about.html"') && intro.includes('href="index.html"'), intro);
      const css = zread('site/' + host + '/css/site.css');
      // A mask image and a font are refused from another file when the copy is opened from disk, so
      // the stylesheet carries those two itself.
      check('the stylesheet points at the copied image, and carries the mask image and font itself', /url\("?\.\.\/img\/bg\.png"?\)/.test(css) && (css.match(/mask-image:url\("data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+"\)/g) || []).length === 4 && /src:url\("data:font\/woff2;base64,[A-Za-z0-9+/=]+"\)/.test(css) && !/icon\.svg|icons|a\.woff2/.test(css), css.slice(0, 400));
      check('the secrets check masked the key in the copied script', asked && !zread('site/' + host + '/js/app.js').includes(FAKE.aws), String(asked));
      const index = zread('index.html');
      check('index.html lists the copied pages with their titles', (index.match(/<li>/g) || []).length === 10 && index.includes('>About us</a>') && index.includes(`href="site/${host}/docs/intro.html"`), index.slice(0, 500));
      check('the README says what the copy is and how it was made', /^# Copy of http:\/\/127\.0\.0\.1:\d+\//.test(zread('README.md')) && /10 pages and 10 files/.test(zread('README.md')) && /one at a time, 0\.3 s apart/.test(zread('README.md')));
      // The copy works from disk: the stylesheet loads and a link opens the copied page.
      const dir = path.join(files, 'open');
      fs.mkdirSync(dir);
      execFileSync('unzip', ['-q', zipFile, '-d', dir]);
      const view = await env.ctx.newPage();
      const refused = [];
      view.on('console', (m) => m.type() === 'error' && refused.push(m.text().slice(0, 160)));
      await view.goto('file://' + path.join(dir, 'site', host, 'index.html'));
      const bg = await view.evaluate(() => getComputedStyle(document.body).backgroundImage);
      const h1 = await view.evaluate(() => getComputedStyle(document.querySelector('h1')).color);
      await view.click('a:text("About")');
      await view.waitForLoadState('load');
      const there = view.url();
      await view.close();
      check('opened from disk, the copy uses its stylesheet and its links open the copied pages', /img\/bg\.png/.test(bg) && h1 === 'rgb(1, 2, 3)' && refused.length === 0 && there.endsWith('/site/' + host + '/about.html'), bg + ' ' + h1 + ' ' + there + ' ' + refused.join(' | '));
      // Cancel stops after the current request and still saves what was copied.
      await panel.evaluate(() => (MIRROR.delay = 1500));
      await panel.fill('#mirror-pages', '50');
      await panel.dispatchEvent('#mirror-pages', 'change');
      const dl2Wait = panel.waitForEvent('download', { timeout: 60000 });
      await panel.click('#mirror-go');
      await panel.waitForFunction(() => /Page 3 of/.test((document.querySelector('#mirror-progress') || {}).textContent || ''), null, { timeout: 30000 });
      await panel.click('#mirror-cancel');
      if (await panel.waitForSelector('.guard-dialog', { timeout: 15000 }).then(() => true, () => false)) await panel.click('#guard-mask');
      const dl2 = await dl2Wait;
      const zip2 = path.join(files, 'cancelled.zip');
      await dl2.saveAs(zip2);
      await panel.waitForFunction(() => !MIRROR.running, null, { timeout: 20000 });
      const msg2 = (await panel.textContent('#status')).trim();
      const rep2 = JSON.parse(execFileSync('unzip', ['-p', zip2, '_devforge/report.json']).toString());
      check('Cancel stops the mirror and saves what was copied, marked as partial', /^Cancelled\. Copied [1-3] pages? /.test(msg2) && rep2.summary.stopped === 'cancelled' && /cancelled, so the copy is partial/.test(execFileSync('unzip', ['-p', zip2, 'README.md']).toString()), msg2);
      check('after a run the button can be used again', !(await panel.isDisabled('#mirror-go')) && (await panel.isDisabled('#mirror-cancel')));
      // If the tab moves to another site during the mirror, it stops and says why.
      await panel.evaluate(() => (MIRROR.delay = 1500));
      await panel.click('#mirror-go');
      await panel.waitForFunction(() => /Page 2 of/.test((document.querySelector('#mirror-progress') || {}).textContent || ''), null, { timeout: 30000 });
      await target.goto(vuln);
      await panel.waitForFunction(() => !MIRROR.running, null, { timeout: 30000 });
      const msg3 = (await panel.textContent('#status')).trim();
      check('the mirror stops with a clear message when the tab leaves the site', /^The tab left the site, so the mirror stopped\./.test(msg3), msg3);
      // A page that takes too long is given up after the time limit, and the mirror goes on.
      await target.goto(site + '/slow-start');
      await panel.evaluate(() => Object.assign(MIRROR, { delay: 100, pageTimeout: 2000 }));
      await panel.fill('#mirror-pages', '3');
      await panel.dispatchEvent('#mirror-pages', 'change');
      const dl5Wait = panel.waitForEvent('download', { timeout: 60000 });
      await panel.click('#mirror-go');
      if (await panel.waitForSelector('.guard-dialog', { timeout: 20000 }).then(() => true, () => false)) await panel.click('#guard-mask');
      const zip5 = path.join(files, 'slow.zip');
      await (await dl5Wait).saveAs(zip5);
      await panel.waitForFunction(() => !MIRROR.running, null, { timeout: 20000 });
      const rep5 = JSON.parse(execFileSync('unzip', ['-p', zip5, '_devforge/report.json']).toString());
      const slow = rep5.items.find((x) => x.url === site + '/slow-page') || {};
      check('a page that answers too slowly is given up after the time limit, and the others are copied', slow.status === 'failed' && slow.reason === 'timed out after 2 s' && rep5.summary.counts.pages === 3 && rep5.summary.counts.failed === 1, JSON.stringify(slow) + ' ' + JSON.stringify(rep5.summary.counts));
      await panel.evaluate(() => (MIRROR.pageTimeout = DFMirror.LIMITS.pageTimeout));
      // The second page of the chain holds a fake key. Masked, the size is that of the masked page.
      await target.goto(site + '/chain/1');
      const dl7Wait = panel.waitForEvent('download', { timeout: 60000 });
      await panel.click('#mirror-go');
      await panel.waitForSelector('.guard-dialog', { timeout: 20000 });
      await panel.click('#guard-mask');
      const zip7 = path.join(files, 'masked.zip');
      await (await dl7Wait).saveAs(zip7);
      await panel.waitForFunction(() => !MIRROR.running, null, { timeout: 20000 });
      const rep7 = JSON.parse(execFileSync('unzip', ['-p', zip7, '_devforge/report.json']).toString());
      let sent = 0;
      for (const x of rep7.items.filter((i) => i.status === 'saved')) sent += (await (await fetch(x.url)).arrayBuffer()).byteLength;
      const shorter = FAKE.stripe.length - '[REDACTED:stripe-secret]'.length;
      check('with a value masked, the size of the copy is that of the masked page', shorter !== 0 && rep7.summary.totalBytes === sent - shorter, [rep7.summary.totalBytes, sent, shorter].join(' '));
      // Left out, no document in the ZIP may list it.
      const dl6Wait = panel.waitForEvent('download', { timeout: 60000 });
      await panel.click('#mirror-go');
      await panel.waitForSelector('.guard-dialog', { timeout: 20000 });
      await panel.click('#guard-omit');
      const zip6 = path.join(files, 'left.zip');
      await (await dl6Wait).saveAs(zip6);
      await panel.waitForFunction(() => !MIRROR.running, null, { timeout: 20000 });
      const msg6 = (await panel.textContent('#status')).trim();
      const read6 = (p) => execFileSync('unzip', ['-p', zip6, p]).toString();
      const names6 = execFileSync('unzip', ['-Z1', zip6]).toString().split('\n').filter(Boolean);
      const rep6 = JSON.parse(read6('_devforge/report.json'));
      const page6 = (n) => rep6.items.find((x) => x.url === site + '/chain/' + n) || {};
      const files6 = names6.filter((n) => n.startsWith('site/') && !/\/chain\//.test(n)).length;
      const size6 = names6.filter((n) => n.startsWith('site/')).length;
      check('a page left out by the Secrets check is not counted or listed in the copy', !names6.includes('site/' + host + '/chain/2.html') && msg6.startsWith('Copied 2 pages and ' + files6 + ' file') && msg6.includes('1 file was left out by the Secrets check.') && (read6('index.html').match(/<li>/g) || []).length === 2 && !read6('index.html').includes('chain/2.html') && new RegExp('^2 pages and ' + files6 + ' file', 'm').test(read6('README.md')) && /^> Secrets check: 1 file /m.test(read6('README.md')), msg6 + ' ' + read6('README.md').slice(0, 500));
      check('the report of the copy says which page was left out', page6(2).status === 'left out' && page6(2).reason === 'left out by the Secrets check' && page6(1).status === 'saved' && page6(3).status === 'saved' && rep6.summary.counts.pages + rep6.summary.counts.files === size6 && rep6.summary.counts.leftOut === 1 && rep6.summary.secretsCheck.choice === 'left out', JSON.stringify([rep6.summary, page6(2)]));
      // A start page that robots.txt keeps out: nothing is copied.
      await target.goto(site + '/private/plans');
      const before = fx.mirror.log.length;
      let saved = false;
      panel.once('download', () => (saved = true));
      await panel.click('#mirror-go');
      await panel.waitForFunction(() => !MIRROR.running && /robots\.txt/.test(document.querySelector('#status').textContent), null, { timeout: 30000 });
      const msg4 = (await panel.textContent('#status')).trim();
      const asked4 = fx.mirror.log.slice(before).map((r) => r.url);
      check('a start page that robots.txt keeps out is not copied, and the panel says why', /^This site's robots\.txt asks crawlers not to read this page, so nothing was copied\./.test(msg4) && !saved && JSON.stringify(asked4) === '["/robots.txt"]', msg4 + ' ' + JSON.stringify(asked4));
      await panel.close();
    }
    if (run('SiteMirrorRender')) {
      // "Let each page's scripts run first": pages a script builds after loading are copied as built,
      // with the scripts taken out, from a background tab that is closed afterwards.
      const site = `http://127.0.0.1:${fx.mirror.port}`;
      const host = '127.0.0.1_' + fx.mirror.port;
      const { panel, target } = await openPanel(env, site + '/app/');
      await panel.evaluate(() => show('site'));
      await panel.waitForSelector('#mirror-render');
      await panel.check('#mirror-allowed');
      await panel.evaluate(() => (MIRROR.delay = 200));
      await panel.fill('#mirror-pages', '5');
      await panel.dispatchEvent('#mirror-pages', 'change');
      const files = fs.mkdtempSync(path.join(os.tmpdir(), 'dfr-'));
      const zipNames = (z) => execFileSync('unzip', ['-Z1', z]).toString().split('\n').filter(Boolean);
      const mirrorOnce = async (name) => {
        const wait = panel.waitForEvent('download', { timeout: 120000 });
        await panel.click('#mirror-go');
        const z = path.join(files, name);
        await (await wait).saveAs(z);
        await panel.waitForFunction(() => !MIRROR.running, null, { timeout: 30000 });
        return z;
      };
      // Without the option the server HTML is all there is: no heading, no link to follow.
      const plain = await mirrorOnce('plain.zip');
      const plainPage = execFileSync('unzip', ['-p', plain, 'site/' + host + '/app/index.html']).toString();
      check('without the option a script-built page is copied as the server sent it', zipNames(plain).filter((n) => n.endsWith('.html') && n.startsWith('site/')).length === 1 && !plainPage.includes('Built by script'), zipNames(plain).join(' '));
      const tabsBefore = (await env.ctx.pages()).length;
      await panel.check('#mirror-render');
      // Chrome's own events say where the tab goes: under load Playwright can report a new tab seconds late.
      await panel.evaluate(() => {
        window.went = [];
        chrome.tabs.onUpdated.addListener((id, x) => id === MIRROR.tab && x.url && went.push([id, x.url]));
      });
      const built = await mirrorOnce('built.zip');
      const went = await panel.evaluate(() => window.went);
      const msg = (await panel.textContent('#status')).trim();
      const names = zipNames(built);
      const read = (p) => (names.includes(p) ? execFileSync('unzip', ['-p', built, p]).toString() : '');
      const first = read('site/' + host + '/app/index.html');
      const second = read('site/' + host + '/app/second.html');
      // On a failure, say why a page was not rendered, as the report records it.
      const reasons = ((r) => (r ? JSON.parse(r).items.filter((x) => x.reason).map((x) => x.url + ': ' + x.reason) : []))(read('_devforge/report.json'));
      check('with the option the page is copied as its script built it, and the link it added is followed', /^Copied 2 pages /.test(msg) && first.includes('<h1>Built by script</h1>') && first.includes('href="second.html"') && second.includes('Second, built by script'), msg + ' ' + reasons.join(' | ') + ' ' + names.join(' '));
      check('the copies hold no scripts, so they do not change when opened', first && second && !/<script/i.test(first) && !/<script/i.test(second), first.slice(0, 300));
      const rep = JSON.parse(execFileSync('unzip', ['-p', built, '_devforge/report.json']).toString());
      check('the report and README say the scripts ran', rep.summary.scriptsRan === true && rep.summary.counts.rendered === 2 && /copied as it looked after its scripts ran/.test(execFileSync('unzip', ['-p', built, 'README.md']).toString()), JSON.stringify(rep.summary.counts));
      await panel.waitForFunction(() => !MIRROR.tab, null, { timeout: 5000 });
      await new Promise((r) => setTimeout(r, 500));
      const gone = await panel.evaluate((id) => chrome.tabs.get(id).then(() => false, () => true), went.length ? went[0][0] : 0);
      check('the background tab was used and is closed afterwards; the open tab is where it was', went.some(([, u]) => u.startsWith(site + '/app/')) && gone && (await env.ctx.pages()).length === tabsBefore && target.url() === site + '/app/', (await env.ctx.pages()).length + ' vs ' + tabsBefore + ' ' + target.url());
      // Closing the background tab stops the mirror with a clear message.
      await panel.fill('#mirror-pages', '5');
      await panel.evaluate(() => (MIRROR.delay = 1500));
      await panel.evaluate(() => (window.went = []));
      await panel.click('#mirror-go');
      await panel.waitForFunction(() => window.went.length, null, { timeout: 30000 });
      await panel.evaluate(() => chrome.tabs.remove(window.went[0][0]));
      await panel.waitForFunction(() => !MIRROR.running, null, { timeout: 30000 });
      const msg2 = (await panel.textContent('#status')).trim();
      check('closing the background tab stops the mirror and says why', /^The background tab was closed, so the mirror stopped\./.test(msg2), msg2);
      await panel.close();
    }
    if (run('FirstUse')) {
      // The Home welcome card offers three first steps, goes away with "Got it", and the Guide can bring it
      // back. Home also has a Builder tile.
      const getSettings = () => env.sw.evaluate(() => chrome.storage.local.get('settings').then((r) => r.settings || {}));
      const { panel, errors } = await openPanel(env, vuln);
      await panel.setViewportSize({ width: 360, height: 700 });
      await panel.waitForSelector('#tabs button');
      const home = async () => {
        await panel.evaluate(() => show('home'));
        await panel.waitForSelector('.home-grid');
      };
      await panel.evaluate(() => {
        DF.state.settings.seenWelcome = false;
        saveSettings();
      });
      await home();
      const names = await panel.$$eval('.home-welcome button', (bs) => bs.map((b) => b.textContent));
      check('the welcome card offers pick, Builder, the guide and Got it', JSON.stringify(names) === JSON.stringify(['Pick an element', 'Build a page', 'Read the first 5 minutes', 'Got it']), JSON.stringify(names));
      await panel.click('#home-start-build');
      await panel.waitForSelector('#view h2:text-is("Sections")', { timeout: 8000 }).catch(() => {});
      check('"Build a page" opens the Builder with its sections', (await panel.evaluate(() => DF.state.tab)) === 'build' && (await panel.locator('#view h2:text-is("Sections")').count()) === 1);
      await home();
      await panel.click('#home-start-guide');
      await panel.waitForFunction(() => document.activeElement && document.activeElement.textContent === 'First 5 minutes', null, { timeout: 6000 }).catch(() => {});
      check('"Read the first 5 minutes" opens the Guide at that part', await panel.evaluate(() => DF.state.tab === 'guide' && document.activeElement.textContent === 'First 5 minutes'));
      check('while the card is still on Home, the Guide does not offer to bring it back', (await panel.locator('#guide-welcome-again').count()) === 0);
      await home();
      await panel.click('#home-start-pick');
      await panel.waitForTimeout(400);
      const picking = [await panel.evaluate(() => DF.state.tab), await panel.textContent('#status-text')];
      check('"Pick an element" starts picking on the page', picking[0] === 'inspect' && picking[1] === 'Click an element on the page. Esc cancels.', JSON.stringify(picking));
      await panel.evaluate(() => call('stopPick').catch(() => {}));
      await home();
      check('the welcome card stays until Got it', (await panel.locator('.home-welcome').count()) === 1);
      // Let saves queued by the tab changes finish first, so only Got it can store the choice.
      await panel.waitForTimeout(600);
      check('the card is not marked as seen before Got it', (await getSettings()).seenWelcome === false);
      await panel.click('#home-welcome-ok');
      await panel.waitForTimeout(400);
      check('Got it removes the card and remembers it', (await panel.locator('.home-welcome').count()) === 0 && (await getSettings()).seenWelcome === true);
      await panel.reload();
      await panel.waitForSelector('.home-grid');
      check('after a reload Home has no welcome card', (await panel.locator('.home-welcome').count()) === 0);
      check('Home has a Builder tile that opens the Builder', (await panel.locator('.home-tile:has-text("Build a page from sections")').count()) === 1);
      await panel.click('.home-tile:has-text("Build a page from sections")');
      check('the tile opens the Builder', (await panel.evaluate(() => DF.state.tab)) === 'build');
      await panel.evaluate(() => show('guide'));
      await panel.waitForSelector('#guide-welcome-again');
      await panel.click('#guide-welcome-again');
      await panel.waitForSelector('.home-welcome', { timeout: 5000 }).catch(() => {});
      await panel.waitForTimeout(300);
      check('the Guide brings the welcome card back on Home', (await panel.evaluate(() => DF.state.tab)) === 'home' && (await panel.locator('.home-welcome').count()) === 1 && (await getSettings()).seenWelcome === false);
      check('no page errors', errors.length === 0, errors.join(' | '));
      await panel.close();
    }

    if (run('PaletteSearch')) {
      // The command palette also finds parts of the tabs (lib/topics.js and the Guide's problems) and
      // jumps to them.
      const { panel, errors } = await openPanel(env, vuln);
      await panel.setViewportSize({ width: 360, height: 640 });
      await panel.waitForSelector('#tabs button');
      const rows = async (q) => {
        await panel.fill('#pal-input', q);
        return panel.$$eval('#pal-list li', (els) => els.map((li) => [li.querySelector('span')?.textContent || li.textContent, li.querySelector('kbd')?.textContent || '']));
      };
      // Every listed place is on screen once its tab is open, on this test page.
      const missing = await panel.evaluate(async () => {
        const out = [];
        for (const p of palPlaces()) {
          status('');
          await goToPlace(p.place);
          const a = document.activeElement;
          const found = a && DFTopics.matches(p.place, a.textContent);
          const noted = p.place.sometimes && document.querySelector('#status').className === 'note';
          if (!found && !noted) out.push(p.title);
        }
        return out;
      });
      check('every place the palette lists is found and focused in its tab (or, if only on some pages, noted)', missing.length === 0, missing.join(' | '));
      await panel.evaluate(() => show('home'));
      await panel.click('#btn-palette');
      check('an empty palette lists only commands', (await rows('')).every(([, k]) => k !== 'go to'));
      const net = await rows('network');
      check('commands come before places', net[0][0] === 'Open Network' && net.some(([t, k]) => t.startsWith('Network › ') && k === 'go to'), JSON.stringify(net.slice(0, 4)));
      check('"Open CSS" is found by what the tab does', (await rows('style rules')).some(([t]) => t === 'Open CSS'));
      check('a part with no command is found by its own words', (await rows('restore')).map(([t]) => t).includes('Settings › Back up settings'));
      check('no match says so', (await rows('zzqx')).map(([t]) => t).join() === 'Nothing matches');
      check('the search does not break on regex characters', (await rows('(a[')).length >= 1);
      await rows('network shows');
      // Count the text lines of each "go to" label (the label box itself stretches to the row height).
      const kbds = await panel.$$eval('#pal-list li.place kbd', (ks) =>
        ks.map((k) => {
          const r = document.createRange();
          r.selectNodeContents(k);
          return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size;
        })
      );
      check('"go to" stays on one line next to a long title', kbds.length >= 2 && kbds.every((n) => n === 1), JSON.stringify(kbds));
      await rows('back up settings');
      await panel.keyboard.press('Enter');
      await panel.waitForFunction(() => document.activeElement && document.activeElement.textContent === 'Back up settings', null, { timeout: 6000 }).catch(() => {});
      const jumped = await panel.evaluate(() => {
        const a = document.activeElement;
        const top = a.getBoundingClientRect().top;
        // The heading sits a little below the top of the scroll area, so its outline shows in full.
        const room = top - document.querySelector('main').getBoundingClientRect().top;
        return [DF.state.tab, a.tagName, a.textContent, a.classList.contains('pal-found'), document.querySelector('#palette').hidden, document.querySelector('main').scrollTop > 0 && room >= 6 && top < innerHeight / 2];
      });
      check('Enter on a place opens its tab, scrolls to the heading and focuses it, outlined', JSON.stringify(jumped) === JSON.stringify(['settings', 'H2', 'Back up settings', true, true, true]), JSON.stringify(jumped));
      await panel.click('#btn-palette');
      await rows('network shows nothing');
      await panel.keyboard.press('Enter');
      await panel.waitForFunction(() => DF.state.tab === 'guide' && document.activeElement.tagName === 'SUMMARY', null, { timeout: 6000 }).catch(() => {});
      const prob = await panel.evaluate(() => [document.activeElement.textContent, document.activeElement.parentElement.open]);
      check('a Guide problem opens with its answer showing', prob[0] === 'Network shows nothing.' && prob[1] === true, JSON.stringify(prob));
      await panel.click('#btn-palette');
      const list = await rows('perf');
      const firstPlace = list.findIndex(([, k]) => k === 'go to');
      for (let i = 0; i < firstPlace; i++) await panel.keyboard.press('ArrowDown');
      await panel.keyboard.press('Enter');
      await panel.waitForFunction((t) => document.activeElement && t.endsWith(document.activeElement.textContent.trim()), list[firstPlace][0], { timeout: 6000 }).catch(() => {});
      check('arrow keys reach a place and Enter jumps to it', await panel.evaluate((t) => DF.state.tab === 'perf' && t.endsWith(document.activeElement.textContent.trim()), list[firstPlace][0]), list[firstPlace][0]);
      await panel.evaluate(() => goToPlace({ tab: 'css', title: 'No such part' }));
      check('a part that is not on screen gives a note, not an error', (await panel.textContent('#status-text')) === '"No such part" is not shown in CSS on this page.' && (await panel.getAttribute('#status', 'class')) === 'note');
      check('no page errors', errors.length === 0, errors.join(' | '));
      await panel.close();
    }

    if (run('SettingsBackup')) {
      // Settings → Back up settings: a file that brings the settings (and, if ticked, the interception
      // rules) back, checked value by value, shown before anything changes.
      const { FAKE } = require('./fixtures.js');
      const getStored = (k) => env.sw.evaluate((key) => chrome.storage.local.get(key).then((r) => r[key]), k);
      const putStored = (d) => env.sw.evaluate((x) => chrome.storage.local.set(x), d);
      const ruleA = { match: '/api/a', regex: false, method: '*', kinds: 'any', action: 'block' };
      const ruleB = { match: '/api/b', regex: false, method: 'GET', kinds: 'any', action: 'delay', delay: 300 };
      await putStored({ netRules: [ruleA, ruleB] });
      const { panel, errors, target } = await openPanel(env, vuln);
      await panel.waitForSelector('#tabs button');
      await panel.evaluate(() => {
        Object.assign(DF.state.settings, { theme: 'dark', density: 'compact', shortcuts: { 'tab-css': 'Ctrl+Alt+C' }, scanRetention: 7, lastTab: 'network' });
        applyTheme();
        saveSettings();
        show('settings');
      });
      await panel.waitForSelector('#set-backup-save');
      const files = fs.mkdtempSync(path.join(os.tmpdir(), 'dfb-'));
      await panel.waitForFunction(() => /^\d+$/.test(document.querySelector('#set-backup-count').dataset.count), null, { timeout: 5000 }).catch(() => {});
      const label = await panel.locator('label[for="set-backup-rules"]').innerText();
      check('the rules box counts the saved interception rules and is ticked', /\(2\)/.test(label) && (await panel.isChecked('#set-backup-rules')), label);
      const [dl] = await Promise.all([panel.waitForEvent('download', { timeout: 15000 }), panel.click('#set-backup-save')]);
      const saved = path.join(files, 'settings.json');
      await dl.saveAs(saved);
      const file = JSON.parse(fs.readFileSync(saved, 'utf8'));
      check(
        'the file holds the settings and both rules, not the per-install state',
        /^devforge-settings-.*\.json$/.test(dl.suggestedFilename()) && file.format === 'devforge-settings' && file.settings.theme === 'dark' && file.settings.scanRetention === 7 && file.settings.shortcuts['tab-css'] === 'Ctrl+Alt+C' && file.rules.length === 2 && !('lastTab' in file.settings) && !('seenWelcome' in file.settings),
        JSON.stringify(file).slice(0, 300)
      );
      await panel.waitForFunction(() => /^Settings saved/.test(document.querySelector('#status-text').textContent.trim()), null, { timeout: 5000 }).catch(() => {});
      check('the status line says where it was saved', /^Settings saved to devforge-settings-.*\.json, with 2 interception rules\.$/.test((await panel.textContent('#status-text')).trim()), await panel.textContent('#status-text'));

      // A rule holding a secret-shaped value goes through the secrets check like any export.
      await putStored({ netRules: [ruleA, { match: '/api/c', action: 'headers', headers: { Authorization: 'Bearer ' + FAKE.stripe } }] });
      await panel.evaluate(() => show('settings'));
      await panel.waitForSelector('#set-backup-save');
      let leaked = false;
      const onDl = () => (leaked = true);
      panel.on('download', onDl);
      await panel.click('#set-backup-save');
      const asked = await panel.waitForSelector('.guard-dialog', { timeout: 10000 }).then(() => true, () => false);
      await panel.click('#guard-cancel').catch(() => {});
      await panel.waitForTimeout(500);
      panel.off('download', onDl);
      check('a secret in a rule stops the save and asks first; Cancel saves nothing', asked && !leaked);

      // Change everything, then load the file back.
      await putStored({ netRules: [] });
      await panel.evaluate(() => {
        Object.assign(DF.state.settings, { theme: 'light', density: 'comfortable', shortcuts: {}, scanRetention: 20 });
        applyTheme();
        saveSettings();
        show('settings');
      });
      await panel.waitForSelector('#set-import-file', { state: 'attached' });
      await panel.waitForFunction(() => document.querySelector('#set-backup-count').dataset.count === '0', null, { timeout: 5000 }).catch(() => {});
      const none = await panel.locator('label[for="set-backup-rules"]').innerText();
      check('with no rules the box is off and says why', none.trim() === 'Include the interception rules from the Network tab (you have none yet)' && (await panel.isDisabled('#set-backup-rules')), none);
      await panel.setInputFiles('#set-import-file', saved);
      await panel.waitForSelector('#set-import-apply');
      const prev = await panel.locator('#set-import').innerText();
      check(
        'loading shows what is in the file and changes nothing yet; the rules box starts unticked',
        /settings and 2 interception rules, saved by DevForge 5\.1\.0/.test(prev) && /Nothing has changed yet/.test(prev) && !(await panel.isChecked('#set-import-rules')) && (await panel.evaluate(() => DF.state.settings.theme)) === 'light',
        prev
      );
      await panel.click('#set-import-apply');
      await panel.waitForFunction(() => DF.state.settings.theme === 'dark', null, { timeout: 5000 }).catch(() => {});
      await panel.waitForTimeout(400);
      const st = await getStored('settings');
      check(
        'Apply brings the settings back at once and saves them; the rules stay as they were',
        (await panel.evaluate(() => document.documentElement.dataset.theme + '|' + document.documentElement.dataset.density + '|' + DF.state.settings.shortcuts['tab-css'])) === 'dark|compact|Ctrl+Alt+C' && st.theme === 'dark' && st.scanRetention === 7 && st.lastTab !== undefined && (await getStored('netRules')).length === 0,
        JSON.stringify(st)
      );
      check('the status line counts what was loaded', /^Loaded \d+ settings from settings\.json\.$/.test((await panel.textContent('#status-text')).trim()), await panel.textContent('#status-text'));
      // With capture running, replaced rules reach the page at once: the block rule stops its request.
      await panel.evaluate(() => startCapture());
      const fetchA = () => target.evaluate(() => fetch('/api/a').then(() => 'sent', () => 'blocked'));
      const before = await fetchA();
      await panel.waitForSelector('#set-import-file', { state: 'attached' });
      await panel.setInputFiles('#set-import-file', saved);
      await panel.waitForSelector('#set-import-rules');
      await panel.check('#set-import-rules');
      await panel.click('#set-import-apply');
      await panel.waitForFunction(() => /interception rules were replaced by its 2 rules/.test(document.querySelector('#status-text').textContent), null, { timeout: 5000 }).catch(() => {});
      const rulesBack = await getStored('netRules');
      check('with the box ticked, the rules are replaced by the two in the file', Array.isArray(rulesBack) && rulesBack.length === 2 && rulesBack[1].delay === 300, JSON.stringify(rulesBack));
      const after = await fetchA();
      check('while capture runs, the loaded block rule takes effect in the page at once', before === 'sent' && after === 'blocked', before + ' -> ' + after);
      await panel.evaluate(async () => { net.rules = []; await pushRules(); });

      // Bad files: named, nothing applied.
      const bad = path.join(files, 'bad.json');
      fs.writeFileSync(bad, JSON.stringify({ format: 'devforge-settings', version: 1, settings: { theme: 'neon', density: 'compact', lastTab: 'css' } }));
      await panel.waitForSelector('#set-import-file', { state: 'attached' });
      await panel.setInputFiles('#set-import-file', bad);
      await panel.waitForSelector('#set-import-ignored');
      const notes = await panel.locator('#set-import-ignored li').allInnerTexts();
      check('a bad value in a file is named, its own value is not shown, and Cancel changes nothing', notes.some((n) => /^theme:/.test(n)) && notes.some((n) => /unknown setting left out \(lastTab\)/.test(n)) && !notes.join(' ').includes('neon'), notes.join(' | '));
      await panel.click('#set-import-cancel');
      check('Cancel clears the preview and says nothing changed', (await panel.locator('#set-import .card').count()) === 0 && (await panel.textContent('#status-text')).trim() === 'Nothing was changed.' && (await panel.evaluate(() => DF.state.settings.theme)) === 'dark');
      const notJson = path.join(files, 'notes.json');
      fs.writeFileSync(notJson, 'hello');
      await panel.setInputFiles('#set-import-file', notJson);
      await panel.waitForTimeout(300);
      const m1 = (await panel.textContent('#status-text')).trim();
      const other = path.join(files, 'other.json');
      fs.writeFileSync(other, JSON.stringify({ format: 'devforge-page-snapshot', version: 1 }));
      await panel.setInputFiles('#set-import-file', other);
      await panel.waitForTimeout(300);
      const m2 = (await panel.textContent('#status-text')).trim();
      check('a file that is not JSON, or not a settings file, is refused with its name', m1 === 'notes.json was not loaded: it is not a JSON file.' && m2 === 'other.json was not loaded. It is not a DevForge settings file.', m1 + ' / ' + m2);
      check('no page errors in this panel session', errors.length === 0, errors.join(' | '));
      await putStored({ netRules: [] });
      await panel.evaluate(() => {
        Object.assign(DF.state.settings, { theme: 'system', density: 'comfortable', shortcuts: {}, scanRetention: 20 });
        applyTheme();
        saveSettings();
      });
      await panel.waitForTimeout(300);
    }

    if (run('SiteSnapshot')) {
      // Site tab, "Download all site code": the snapshot (index.html) opens from disk with its styles.
      // A stylesheet served from /style.php is saved with a .css ending, and the mask icons and font
      // a stylesheet names are written into it, because Chrome refuses those from another file.
      const site = `http://127.0.0.1:${fx.mirror.port}`;
      const { panel } = await openPanel(env, site + '/');
      await panel.evaluate(() => show('site'));
      await panel.waitForSelector('#site-go');
      const files = fs.mkdtempSync(path.join(os.tmpdir(), 'dfs-'));
      const dlWait = panel.waitForEvent('download', { timeout: 120000 });
      await panel.click('#site-go');
      if (await panel.waitForSelector('.guard-dialog', { timeout: 60000 }).then(() => true, () => false)) await panel.click('#guard-mask');
      const zipFile = path.join(files, 'site.zip');
      await (await dlWait).saveAs(zipFile);
      await panel.waitForFunction(() => !siteS.running, null, { timeout: 30000 });
      const names = execFileSync('unzip', ['-Z1', zipFile]).toString().split('\n').filter(Boolean);
      const zread = (p) => execFileSync('unzip', ['-p', zipFile, p]).toString();
      const phpCss = names.find((n) => /\/style\.php~[^/]*\.css$/.test(n));
      const index = zread('index.html');
      const css = zread(names.find((n) => /\/css\/site\.css$/.test(n)));
      check('a <style> in the snapshot carries its mask icon too', /\.tag\{mask-image:url\("data:image\/svg\+xml;base64,/.test(index), (index.match(/<style>[^<]*\.tag[^<]*<\/style>/) || [''])[0].slice(0, 200));
      check('the stylesheet from /style.php is saved as .css, and the snapshot links it', !!phpCss && index.includes('href="' + phpCss + '"') && !names.some((n) => /style\.php~[^/]*\.php$/.test(n)), names.filter((n) => /style/.test(n)).join(' '));
      check('the snapshot stylesheet carries its mask icons and font, also the icon without a file ending', (css.match(/mask-image:url\("data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+"\)/g) || []).length === 4 && /src:url\("data:font\/woff2;base64,/.test(css) && !/icon\.svg|icons|a\.woff2/.test(css), css.slice(0, 400));
      const dir = path.join(files, 'open');
      fs.mkdirSync(dir);
      execFileSync('unzip', ['-q', zipFile, '-d', dir]);
      const view = await env.ctx.newPage();
      const refused = [];
      view.on('console', (m) => m.type() === 'error' && /CORS|blocked|MIME/i.test(m.text()) && refused.push(m.text().slice(0, 160)));
      await view.route(/^https?:/, (r) => r.abort());
      await view.goto('file://' + path.join(dir, 'index.html'));
      const h1 = await view.evaluate(() => getComputedStyle(document.querySelector('h1')).color);
      await view.close();
      check('opened from disk with the site cut off, the snapshot has its styles and nothing is refused', h1 === 'rgb(1, 2, 3)' && refused.length === 0, h1 + ' ' + refused.join(' | '));
      await panel.close();
    }
    if (run('AutomateTests')) {
      // "Playwright test" and "Cypress test": the workflow as a test file. The Playwright file is run
      // here with the same Playwright page API, and must read what the DevForge runner reads.
      const { FAKE } = require('./fixtures.js');
      const acorn = require('../lib/acorn.js');
      const markup = () => {
        const add = () => {
          if (document.getElementById('at')) return;
          document.body.insertAdjacentHTML('afterbegin', '<div id="at"><h3 id="at-title">  Order   form </h3><input id="at-q"><p id="at-echo"></p><select id="at-size"><option value="s">S</option><option value="m">M</option></select><p id="at-picked"></p><button id="at-go" data-n="7">Go</button><p id="at-out"></p></div>');
          const q = document.getElementById('at-q');
          q.addEventListener('input', () => { document.getElementById('at-echo').textContent = q.value; });
          const size = document.getElementById('at-size');
          size.addEventListener('change', () => { document.getElementById('at-picked').textContent = size.value; });
          document.getElementById('at-go').addEventListener('click', () => { document.getElementById('at-out').textContent = 'clicked ' + q.value; });
        };
        if (document.body) add();
        else document.addEventListener('DOMContentLoaded', add);
      };
      const { panel, target } = await openPanel(env, vuln);
      await target.evaluate(markup);
      await panel.evaluate(() => show('auto'));
      await panel.waitForSelector('#auto-playwright');
      const typed = 'it\'s "x" `${1}` \\ </script>';
      const steps = [
        { action: 'type', selector: '#at-q', value: typed },
        { action: 'extract', selector: '#at-echo', name: 'echo' },
        { action: 'type', selector: '#at-size', value: 'm' },
        { action: 'extract', selector: '#at-picked', name: 'picked' },
        { action: 'click', selector: '#at-missing', alt: ['//button[@id="at-go"]'] },
        { action: 'extract', selector: '#at-out', name: 'out' },
        { action: 'extract', selector: '#at-title', name: 'title' },
        { action: 'extract', selector: '#at-go', name: 'n', attr: 'data-n' },
        { action: 'click', selector: '#at-nothing', continueOnError: true },
        { action: 'waitFor', selector: '#at-out', timeout: 2000 },
        { action: 'wait', ms: 100 },
      ];
      const mine = await panel.evaluate((s) => call('runWorkflow', s), steps);
      check('the DevForge runner reads the test page as expected', mine.data.out === 'clicked ' + typed && mine.data.picked === 'm' && mine.data.title === 'Order form', JSON.stringify(mine));
      await target.reload();
      await target.evaluate(markup);
      await panel.evaluate((s) => { wf.steps = s; }, steps);
      const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dfb-testgen-'));
      const [pw] = await Promise.all([panel.waitForEvent('download', { timeout: 15000 }), panel.click('#auto-playwright')]);
      check('"Playwright test" saves devforge-workflow.spec.js', pw.suggestedFilename() === 'devforge-workflow.spec.js', pw.suggestedFilename());
      check('the line under the tabs says how to run it', /Saved devforge-workflow\.spec\.js\. Run it with npx playwright test\./.test(await panel.textContent('#status-text')), await panel.textContent('#status-text'));
      const pwFile = path.join(scratch, 'devforge-workflow.spec.js');
      await pw.saveAs(pwFile);
      const pwCode = fs.readFileSync(pwFile, 'utf8');
      let parsed = true;
      try { acorn.parse(pwCode, { ecmaVersion: 2022 }); } catch (_) { parsed = false; }
      check('the Playwright file is valid JavaScript and starts at the page the workflow was made on', parsed && pwCode.includes('await page.goto(' + JSON.stringify(vuln) + ')'), pwCode.slice(0, 400));
      // Run it: @playwright/test is replaced by a stand-in that hands the test a real Playwright page.
      fs.mkdirSync(path.join(scratch, 'node_modules', '@playwright', 'test'), { recursive: true });
      fs.writeFileSync(path.join(scratch, 'node_modules', '@playwright', 'test', 'index.js'), 'let fn;\nconst test = (name, f) => { fn = f; };\ntest.setTimeout = () => {};\nmodule.exports = { test, body: () => fn };\n');
      require(pwFile);
      const body = require(path.join(scratch, 'node_modules', '@playwright', 'test', 'index.js')).body();
      const page = await env.ctx.newPage();
      await page.addInitScript(markup);
      const logged = [];
      const log = console.log;
      console.log = (...a) => logged.push(a.join(' '));
      let ran = null;
      try {
        await body({ page });
      } catch (e) {
        ran = e.message;
      } finally {
        console.log = log;
      }
      await page.close();
      const theirs = (() => { try { return JSON.parse(logged[logged.length - 1]); } catch (_) { return null; } })();
      check('the Playwright file runs to the end in Chromium', ran === null, ran);
      check('it reads the same values as the DevForge runner (typed text, select, fallback selector, attribute)', require('node:util').isDeepStrictEqual(theirs, mine.data), JSON.stringify(theirs) + ' vs ' + JSON.stringify(mine.data));
      check('a step marked "continue on error" is reported and the run goes on', logged.some((l) => /^Step 9 failed, going on: Element not found: #at-nothing/.test(l)), logged.join(' | '));
      const [cy] = await Promise.all([panel.waitForEvent('download', { timeout: 15000 }), panel.click('#auto-cypress')]);
      const cyFile = path.join(scratch, 'devforge-workflow.cy.js');
      await cy.saveAs(cyFile);
      const cyCode = fs.readFileSync(cyFile, 'utf8');
      parsed = true;
      try { acorn.parse(cyCode, { ecmaVersion: 2022 }); } catch (_) { parsed = false; }
      check('"Cypress test" saves devforge-workflow.cy.js, valid JavaScript that visits the page', cy.suggestedFilename() === 'devforge-workflow.cy.js' && parsed && cyCode.includes('cy.visit(' + JSON.stringify(vuln) + ')'), cy.suggestedFilename());
      // A key typed into a step: both files and the JSON export go through the secrets check.
      await panel.evaluate((k) => { wf.steps = [{ action: 'type', selector: '#at-q', value: k }]; }, FAKE.stripe);
      for (const [sel, label] of [['#auto-playwright', 'Playwright test'], ['#auto-cypress', 'Cypress test'], ['button:text-is("Export")', 'Export']]) {
        let got = null;
        panel.once('download', (d) => { got = d; });
        await panel.locator(sel).first().click();
        const asked = await panel.waitForSelector('.guard-dialog', { timeout: 10000 }).then(() => true, () => false);
        await panel.click('#guard-cancel').catch(() => {});
        await panel.waitForTimeout(600);
        check('"' + label + '" with a key in a step opens the secrets check, and Cancel saves nothing', asked && !got);
      }
      // The values a run read can hold a key too: "Export JSON" asks first.
      await target.evaluate((k) => { document.getElementById('at-echo').textContent = k; }, FAKE.stripe);
      await panel.evaluate(() => { wf.steps = [{ action: 'extract', selector: '#at-echo', name: 'echo' }]; });
      await panel.click('button:text-is("▶ Run")');
      await panel.waitForSelector('button:text-is("Export JSON")', { timeout: 10000 });
      let gotJson = null;
      panel.once('download', (d) => { gotJson = d; });
      await panel.click('button:text-is("Export JSON")');
      const askedJson = await panel.waitForSelector('.guard-dialog', { timeout: 10000 }).then(() => true, () => false);
      const guardText1 = await panel.textContent('#guard-body').catch(() => '');
      await panel.click('#guard-cancel').catch(() => {});
      await panel.waitForTimeout(600);
      check('"Export JSON" with a key in what the run read opens the secrets check, and Cancel saves nothing', askedJson && !gotJson);
      check('the secrets check counts one value in the singular', /found 1 value that looks like a secret, in 1 file\./.test(guardText1), guardText1);
      await panel.evaluate(() => { wf.steps = []; });
      let none = null;
      panel.once('download', (d) => { none = d; });
      await panel.click('#auto-playwright');
      await panel.waitForTimeout(500);
      check('with no steps nothing is saved', !none);
      fs.rmSync(scratch, { recursive: true, force: true });
      await panel.close();
    }
    if (run('Reinject')) {
      const { panel, target } = await openPanel(env, vuln);
      await panel.evaluate(() => call('builderState'));
      // An older agent on the page (as after an update or a reload of the extension) is replaced on the next call.
      await panel.evaluate(() =>
        exec(
          () => {
            for (const n of ['DFBuildTree', 'DFLate', 'DFStorageView']) window[n].stale = true;
            window.__DF.version = -1;
          },
          [],
          'ISOLATED'
        )
      );
      const state = await panel.evaluate(() => call('builderState'));
      const stale = await panel.evaluate(() => exec(() => ['DFBuildTree', 'DFLate', 'DFStorageView'].filter((n) => window[n] && window[n].stale), [], 'ISOLATED'));
      const goes = await panel.evaluate(async () => {
        const slow = exec(() => new Promise((r) => setTimeout(() => r('answered'), 1500))).catch((e) => e.message);
        await exec(() => (window.__DF.version = -1));
        await call('builderState');
        return slow;
      });
      check('a call under way while the agent is replaced still gets its answer', goes === 'answered', goes);
      check('the shared helpers are loaded fresh too, not left from the old copy', state && stale.length === 0, JSON.stringify(stale));
      const lines = await panel.evaluate(async () => {
        const real = chrome.tabs.connect;
        let n = 0;
        chrome.tabs.connect = (...a) => (n++, real.apply(chrome.tabs, a));
        for (let i = 0; i < 3; i++) await call('ping');
        chrome.tabs.connect = real;
        return n;
      });
      check('the panel keeps one line to a page, not a new one for each call', lines <= 1, String(lines));
      // Going to a site that is not on the user's list: nothing runs there, not even a question to the page.
      const kept = await panel.evaluate((o) => {
        Object.assign(DF.state.settings, { allowAllSites: false, siteAllowlist: [o] });
        const real = chrome.scripting.executeScript;
        window.ran = [];
        chrome.scripting.executeScript = (...a) => (window.ran.push(String(a[0].func || a[0].files).slice(0, 60)), real.apply(chrome.scripting, a));
        window.leftOpen = answerFrom(DF.state.tabId, new Promise(() => {})).catch((e) => e.message);
        return pageLinks.size > 0;
      }, new URL(vuln).origin);
      await target.goto(`http://127.0.0.1:${fx.demo.port}/demo/`);
      await panel.waitForTimeout(800);
      const after = await panel.evaluate(async () => ({ ran: window.ran, open: pageLinks.size > 0, ended: await Promise.race([window.leftOpen, new Promise((r) => setTimeout(() => r('still waiting'), 3000))]) }));
      check('nothing runs on the next page when its site is not on the list, and the old calls still end', kept && after.ran.length === 0 && !after.open && /closed/.test(after.ended), JSON.stringify({ kept, ...after }));
      await target.close();
      await panel.close();
    }

    /* ---------- privacy probe, cleanup ---------- */
    console.log('\nWebsite privacy and housekeeping');
    if (run('Privacy')) {
      const { panel, target } = await openPanel(env, vuln);
      await panel.evaluate(() => startCapture());
      await target.waitForTimeout(300);
      await panel.evaluate(() => show('settings'));
      await panel.waitForSelector('#set-footprint');
      await panel.click('#set-footprint');
      await panel.waitForSelector('text=What a page script can look for');
      const probe = await panel.evaluate(async () => (await exec(footprintProbe, [], 'MAIN')).map((r) => [r.name, r.ok]));
      const by = (s) => probe.find((r) => r[0].includes(s));
      check('with capture running: patched functions still look native to the page', by('native code')[1] === true, JSON.stringify(probe));
      check('with capture running: XMLHttpRequest objects carry no extra properties', by('XMLHttpRequest objects')[1] === true);
      check('with capture running: navigator carries no extra properties', by('navigator carries')[1] === true);
      check('with capture running: no window global carries a DevForge name', by('DevForge name')[1] === true);
      const direct = await target.evaluate(() => {
        const x = new XMLHttpRequest();
        x.open('GET', '/slow');
        return { own: Object.getOwnPropertyNames(x), fetchSrc: Function.prototype.toString.call(window.fetch), wsSrc: Function.prototype.toString.call(window.WebSocket), nav: Object.getOwnPropertyNames(navigator), nameOk: window.fetch.name === 'fetch' && window.fetch.length === 1 && XMLHttpRequest.prototype.open.length === 2 };
      });
      check('the page sees native source text for fetch and WebSocket', /native code/.test(direct.fetchSrc) && /native code/.test(direct.wsSrc), direct.fetchSrc.slice(0, 80));
      check('fetch keeps its name and length', direct.nameOk);
      check('instances carry no properties of ours', direct.own.length === 0 && direct.nav.length === 0, JSON.stringify(direct.own));

      await panel.evaluate(() => chrome.storage.session.set({ pendingCommand: 'x', secAcknowledged: { a: 1 } }));
      const keysBefore = await panel.evaluate(async () => Object.keys(await chrome.storage.session.get(null)));
      const r = await panel.evaluate(async () => DFKeep.cleanTemporary());
      const keysAfter = await panel.evaluate(async () => Object.keys(await chrome.storage.session.get(null)));
      check('Clear temporary data removes session leftovers', r.sessionKeys >= 1 && !keysAfter.includes('pendingCommand') && !keysAfter.includes('secAcknowledged'), JSON.stringify([keysBefore, keysAfter]));
      check('…but keeps the keys a running capture needs', (await panel.evaluate(() => netCall('ping'))) === 'pong');
      const usage = await panel.evaluate(() => DFKeep.usage());
      check('storage usage is reported', typeof usage.localBytes === 'number' && 'itemCount' in usage);
      await target.close();
      await panel.close();
    }

    /* ---------- audit: which view is showing, readable timings ---------- */
    console.log('\nAudit: active view and Performance timings');
    if (run('Audit')) {
      const { panel, target } = await openPanel(env, vuln);
      await panel.evaluate(() => show('audit'));
      await panel.waitForSelector('#view button:has-text("Performance")');
      await panel.click('#view button:has-text("Performance")');
      await panel.waitForSelector('#view h2:has-text("Optimization suggestions")', { timeout: 30000 });
      const marked = await panel.evaluate(() => [...document.querySelectorAll('#view .row:first-child button.primary')].map((b) => b.textContent.trim()));
      check('the button for the view on screen is the highlighted one', marked.length === 1 && marked[0] === 'Performance', JSON.stringify(marked));
      const text = await panel.locator('#view').innerText();
      check('Performance timings are shown as rows, not raw JSON', !/[{}]"/.test(text) && !/\{"/.test(text) && /first byte/i.test(text), text.slice(0, 400));
      await target.close();
      await panel.close();
    }

    /* ---------- the panel's own font is bundled, so it looks the same on every computer ---------- */
    console.log('\nFont');
    if (run('Font')) {
      const { panel, target } = await openPanel(env, vuln);
      await panel.evaluate(() => show('settings'));
      await panel.waitForSelector('#set-start-tab');
      const f = await panel.evaluate(async () => {
        await document.fonts.ready;
        const fam = (sel) => getComputedStyle(document.querySelector(sel)).fontFamily.split(',')[0].replace(/["']/g, '').trim();
        const faces = [...document.fonts].filter((x) => x.family.replace(/["']/g, '') === 'Source Serif 4');
        return { body: fam('body'), button: fam('#view button'), select: fam('#set-start-tab'), input: fam('#view input'), loaded: faces.some((x) => x.status === 'loaded'), code: fam('.mono') };
      });
      check('the body, buttons, menus and fields use Source Serif 4', ['body', 'button', 'select', 'input'].every((k) => f[k] === 'Source Serif 4'), JSON.stringify(f));
      check('the font file loads from the extension itself', f.loaded, JSON.stringify(f));
      check('code stays in the monospace font', f.code !== 'Source Serif 4', JSON.stringify(f));
      await target.close();
      await panel.close();
    }

    /* ---------- Inspect: values are shown whole and never as "null" ---------- */
    console.log('\nInspect: font and missing values');
    if (run('InspectText')) {
      const { panel, target } = await openPanel(env, vuln);
      const family = '"Source Serif 4", "Iowan Old Style", "Palatino Linotype", Cambria, Georgia, serif';
      await target.evaluate((f) => {
        const d = document.createElement('div');
        d.id = 'it-plain';
        d.style.fontFamily = f;
        d.textContent = 'plain text';
        document.body.prepend(d);
      }, family);
      await panel.evaluate(async () => {
        const d = await call('selectBySelector', '#it-plain');
        DF.state.h = d.h;
        DF.state.info = d;
        show('inspect');
      });
      await panel.waitForSelector('#view h2:has-text("Typography")', { timeout: 20000 });
      const text = await panel.locator('#view').innerText();
      const fontRow = await panel.evaluate(() => {
        const label = [...document.querySelectorAll('#view .kv > div')].find((d) => /^font( family)?$/.test(d.textContent));
        return label ? label.nextElementSibling.textContent : '';
      });
      check('the whole font stack is shown, not cut off mid-name', fontRow.includes('Georgia, serif'), fontRow);
      check('a missing role or name is not shown as "null"', !/\bnull\b/.test(text), (text.match(/.{0,40}\bnull\b.{0,40}/) || [''])[0]);
      await target.close();
      await panel.close();
    }

    /* ---------- Inspect: the class-name framework guess ---------- */
    console.log('\nInspect: framework from class names');
    if (run('InspectFramework')) {
      const { panel, target } = await openPanel(env, vuln);
      // Class names that Bootstrap and Tailwind share (text-balance, mb-3, p-3) say nothing about
      // which one a page uses. The first case is the heading on getbootstrap.com.
      const cases = {
        bsHeading: 'fw-semibold lh-1 text-balance mb-3',
        bs6Prefix: 'lg:col-10 mx-auto',
        tw: 'text-lg font-semibold bg-slate-800 hover:bg-slate-700',
        twArbitrary: 'w-[37px] bg-black/50',
        twVariant: '[&>*]:p-2',
        bsButton: 'btn btn-primary',
        shared: 'p-3 mb-3 text-center',
        plain: 'title intro',
      };
      await target.evaluate((c) => {
        for (const [id, cls] of Object.entries(c)) {
          const d = document.createElement('div');
          d.id = 'fw-' + id;
          d.className = cls;
          d.textContent = id;
          document.body.prepend(d);
        }
      }, cases);
      const fw = {};
      for (const id of Object.keys(cases))
        fw[id] = (await panel.evaluate((s) => call('selectBySelector', s), '#fw-' + id)).framework.value.join(' | ');
      const seen = JSON.stringify(fw);
      check('Bootstrap utilities (fw-, lh-) are named Bootstrap, not Tailwind', fw.bsHeading === 'Bootstrap-style classes', seen);
      check('a Bootstrap 6 class with a breakpoint prefix (lg:col-10) is not taken for Tailwind', fw.bs6Prefix === 'Bootstrap-style classes', seen);
      check('Tailwind-only classes are named Tailwind', fw.tw === 'Tailwind-style utility classes' && fw.twArbitrary === 'Tailwind-style utility classes' && fw.twVariant === 'Tailwind-style utility classes', seen);
      check('btn btn-primary is still named Bootstrap', fw.bsButton === 'Bootstrap-style classes', seen);
      check('classes both frameworks have are not credited to either one', fw.shared === 'Tailwind- or Bootstrap-style classes', seen);
      check('ordinary class names name no framework', fw.plain === '', seen);
      await target.close();
      await panel.close();
    }

    /* ---------- the palette button names the key for this computer ---------- */
    console.log('\nPalette key label');
    if (run('PaletteKey')) {
      const { panel, target } = await openPanel(env, vuln);
      const label = await panel.evaluate(() => [$('#btn-palette').textContent.trim(), $('#btn-palette').getAttribute('aria-label')]);
      check('off a Mac the palette button says Ctrl+K, not the Mac symbol', label[0] === 'Ctrl+K' && /^Ctrl\+K/.test(label[1]), label.join(' / '));
      const mac = await env.ctx.newPage();
      await mac.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' });
        Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => ({ platform: 'macOS' }) });
      });
      await mac.goto(`chrome-extension://${env.id}/sidepanel.html`);
      await mac.waitForFunction(() => typeof DF !== 'undefined');
      const macLabel = await mac.evaluate(() => $('#btn-palette').textContent.trim());
      check('on a Mac it says ⌘K', macLabel === '⌘K', macLabel);
      await mac.close();
      await target.close();
      await panel.close();
    }

    /* ---------- file fields use the panel's button look ---------- */
    console.log('\nFile fields');
    if (run('FileButton')) {
      const { panel, target } = await openPanel(env, vuln);
      await panel.evaluate(() => show('export'));
      await panel.waitForSelector('#cmp-a', { state: 'attached' });
      const look = await panel.evaluate(() => {
        const input = document.querySelector('#cmp-a');
        const f = getComputedStyle(input, '::file-selector-button');
        const own = getComputedStyle(input);
        const b = getComputedStyle(document.querySelector('#view button:not(.primary)'));
        // Chrome 116 answers a ::file-selector-button query with the input's own style, so the
        // computed values can only be compared where the browser reports the pseudo-element.
        const readable = f.marginRight !== own.marginRight || f.backgroundColor !== own.backgroundColor;
        return { readable, file: [f.backgroundColor, f.borderRadius, f.fontFamily], button: [b.backgroundColor, b.borderRadius, b.fontFamily] };
      });
      if (look.readable) check('the "Choose file" button looks like the other buttons', JSON.stringify(look.file) === JSON.stringify(look.button), JSON.stringify(look));
      // What is drawn, on every version: a pixel just inside the left border of the "Choose file"
      // button against one inside an ordinary button.
      const pixel = async (sel) => {
        const el = panel.locator(sel).first();
        await el.scrollIntoViewIfNeeded();
        const b = await el.boundingBox();
        // Skip the element's own border and padding: the file input draws its button inside them.
        const inset = await el.evaluate((e) => (e.tagName === 'INPUT' ? parseFloat(getComputedStyle(e).paddingLeft) + parseFloat(getComputedStyle(e).borderLeftWidth) : 0));
        const png = await panel.screenshot({ clip: { x: Math.round(b.x + inset) + 3, y: Math.round(b.y + b.height / 2), width: 1, height: 1 } });
        return panel.evaluate(async (bytes) => {
          const bmp = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
          const c = new OffscreenCanvas(1, 1).getContext('2d');
          c.drawImage(bmp, 0, 0);
          return [...c.getImageData(0, 0, 1, 1).data.slice(0, 3)];
        }, [...png]);
      };
      const filePx = await pixel('#cmp-a');
      const btnPx = await pixel('#view button:not(.primary)');
      check('the "Choose file" button is drawn in the same colour as the other buttons', filePx.every((v, i) => Math.abs(v - btnPx[i]) <= 2), JSON.stringify({ filePx, btnPx }));
      await target.close();
      await panel.close();
    }

    /* ---------- the count on the overflow button stays inside the panel ---------- */
    console.log('\nOverflow count');
    if (run('OverflowCount')) {
      const { panel, target } = await openPanel(env, vuln);
      for (const w of [370, 640]) {
        await panel.setViewportSize({ width: w, height: 700 });
        await panel.waitForTimeout(300);
        const r = await panel.evaluate(() => {
          const b = document.querySelector('.tabs-more-count').getBoundingClientRect();
          const bar = document.querySelector('.tabbar').getBoundingClientRect();
          return { top: Math.round(b.top - bar.top), right: Math.round(document.documentElement.clientWidth - b.right) };
        });
        check(w + ' px: the overflow count sits inside the tab bar with room to the panel edge', r.top >= 2 && r.right >= 3, JSON.stringify(r));
      }
      await target.close();
      await panel.close();
    }

    /* ---------- CSS tab: a framework's long list of custom properties ---------- */
    console.log('\nCSS tab with framework variables');
    if (run('CssVars')) {
      const { panel, target } = await openPanel(env, vuln);
      // What Tailwind's base layer does: 30 custom properties on every element, of which this one reads two.
      await target.evaluate(() => {
        const decl = Array.from({ length: 30 }, (_, i) => '--tw-x' + i + ': ' + i + 'px;').join(' ');
        const st = document.createElement('style');
        st.textContent = '*, ::before, ::after { ' + decl + ' } #df-css-vars { margin-left: var(--tw-x3); padding-left: var(--tw-x4); }';
        document.head.append(st);
        const h = document.createElement('h1');
        h.id = 'df-css-vars';
        h.textContent = 'Heading';
        document.body.prepend(h);
      });
      await panel.evaluate(async () => {
        const d = await call('selectBySelector', '#df-css-vars');
        DF.state.h = d.h;
        DF.state.info = d;
        show('css');
      });
      await panel.waitForFunction(() => /Matched rules/.test(document.querySelector('#view').textContent), null, { timeout: 10000 });
      const r = await panel.evaluate(() => {
        const v = document.querySelector('#view');
        // Rows in a closed <details> still have boxes in newer Chrome, so ask whether they can be seen.
        const shown = (el) => el.checkVisibility();
        const lines = [...v.querySelectorAll('.card .mono div')].filter((d) => /^--tw-x\d+:/.test(d.textContent));
        const sec = [...v.querySelectorAll('section.sec')].find((s) => /CSS variables/.test(s.querySelector('h2').textContent));
        const visibleRows = [...sec.querySelectorAll('tbody tr')].filter(shown).map((tr) => tr.cells[0].textContent);
        const filter = sec.querySelector('input[type="search"]');
        let afterFilter = null;
        if (filter) {
          filter.value = 'x17';
          filter.dispatchEvent(new Event('input'));
          afterFilter = [...sec.querySelectorAll('tbody tr')].filter(shown).map((tr) => tr.cells[0].textContent);
        }
        return { visibleCustom: lines.filter(shown).length, totalCustom: lines.length, summary: (v.querySelector('details.css-custom > summary') || {}).textContent, visibleRows, afterFilter };
      });
      check('a rule with 30 custom properties folds them behind one line', r.totalCustom >= 30 && r.visibleCustom === 0 && r.summary === '30 custom properties', JSON.stringify({ ...r, visibleRows: r.visibleRows.length }));
      check('the variables table shows only the ones this element reads', JSON.stringify(r.visibleRows) === JSON.stringify(['--tw-x3', '--tw-x4']), r.visibleRows.join(','));
      check('the filter finds a folded variable and opens the fold', JSON.stringify(r.afterFilter) === JSON.stringify(['--tw-x17']), String(r.afterFilter));
      await target.close();
      await panel.close();
    }

    /* ---------- CSS tab: large stylesheets and a deep element ---------- */
    console.log('\nCSS tab on a page with large stylesheets');
    if (run('CssSpeed')) {
      const { panel, target } = await openPanel(env, vuln);
      // 12,000 rules that do not match, with three selectors each, and an element 26 levels down that sets
      // none of the inherited text properties, so the tab looks for them in every ancestor.
      await target.evaluate(() => {
        const rules = Array.from({ length: 12000 }, (_, i) => `.nm${i} a, .nm${i} > span:hover, #nm${i}::before { margin: ${i % 7}px }`);
        rules.push('.df-anc { color: rgb(1, 2, 3) }', 'p::before, #df-deep-target { letter-spacing: 1px }');
        // Two ancestors set the font: the nearer one is the one to name.
        rules.push('.df-far-font { font-family: serif }', '#df-near-font { font-family: monospace }');
        const st = document.createElement('style');
        st.textContent = rules.join('\n');
        document.head.append(st);
        let box = document.body;
        for (let i = 0; i < 25; i++) {
          const d = document.createElement('div');
          if (i === 10) d.className = 'df-anc';
          if (i === 4) d.className = 'df-far-font';
          if (i === 18) d.id = 'df-near-font';
          box.append(d);
          box = d;
        }
        const t = document.createElement('p');
        t.id = 'df-deep-target';
        t.textContent = 'Deep';
        box.append(t);
      });
      // One plain pass over the rules on this machine, so the limit scales with the machine's speed.
      const pass = await target.evaluate(() => {
        const el = document.querySelector('#df-deep-target');
        const t0 = performance.now();
        for (let k = 0; k < 5; k++) for (const s of document.styleSheets) for (const rule of s.cssRules) if (rule.selectorText) el.matches(rule.selectorText);
        return (performance.now() - t0) / 5;
      });
      const r = await panel.evaluate(async () => {
        const d = await call('selectBySelector', '#df-deep-target');
        const t0 = performance.now();
        const c = await call('css', d.h);
        return { ms: Math.round(performance.now() - t0), color: c.inherited.color, font: c.inherited['font-family'], rules: c.rules.map((x) => x.selector), spacing: c.winners['letter-spacing'] };
      });
      console.log('  (reading the CSS took ' + r.ms + ' ms; one pass over the rules ' + pass.toFixed(1) + ' ms; ratio ' + (r.ms / pass).toFixed(0) + ')');
      // One pass for the element and one to find the rules that set inherited properties; the ancestors are
      // tested against those few rules only. Testing every rule on each of the 26 ancestors would take 22 to 30.
      check('reading the CSS of an element 26 levels deep under 12,000 rules costs at most 10 passes over the rules', r.ms / pass <= 10, (r.ms / pass).toFixed(1) + ' passes');
      check('the inherited colour still names the ancestor that sets it', !!r.color && r.color.inheritedFrom === 'div' && /rgb\(1, 2, 3\)/.test(r.color.value), JSON.stringify(r.color));
      check('of two ancestors that set the font, the nearer one is named', !!r.font && r.font.inheritedFrom === 'div#df-near-font' && /monospace/.test(r.font.value), JSON.stringify(r.font));
      check('a rule whose selector list matches by one of its selectors is still listed', r.rules.includes('#df-deep-target') && r.spacing && r.spacing.value === '1px', JSON.stringify({ rules: r.rules, spacing: r.spacing }));
      await target.close();
      await panel.close();
    }

    /* ---------- the navigation notice belongs to the moment it was shown ---------- */
    console.log('\nNavigation notice');
    if (run('Notice')) {
      const { panel, target } = await openPanel(env, vuln);
      await panel.evaluate(() => show('inspect'));
      await panel.waitForTimeout(500);
      // The notice is only for a load that cleared something.
      await panel.evaluate(async () => (DF.state.h = (await call('selectBySelector', 'body')).h));
      await target.reload();
      await panel.waitForFunction(() => /Page navigated/.test(document.querySelector('#status-text').textContent) && !document.querySelector('#status').hidden, null, { timeout: 10000 });
      check('a reload of the page shows the navigation notice', await panel.evaluate(() => /Page navigated/.test(document.querySelector('#status-text').textContent)));
      await panel.evaluate(() => show('tokens'));
      check('switching to another tab clears the notice', await panel.evaluate(() => document.querySelector('#status').hidden));
      await panel.evaluate(() => status('Something failed', 'err'));
      await panel.evaluate(() => show('css'));
      check('an error message stays until it is dismissed', await panel.evaluate(() => !document.querySelector('#status').hidden && /failed/.test(document.querySelector('#status-text').textContent)));
      await panel.evaluate(() => status(''));
      // Chrome hides the title and address of a tab DevForge cannot reach; the header must not show "tab 123".
      const hidden = await panel.evaluate(async () => {
        const real = chrome.tabs.query;
        chrome.tabs.query = async () => [{ id: 4242, active: true, windowId: 1 }];
        try {
          await activeTab();
          return $('#target').textContent;
        } finally {
          chrome.tabs.query = real;
          await activeTab();
        }
      });
      check('a tab whose title Chrome hides is named in words, not by its number', !/\d/.test(hidden) && /no access/i.test(hidden), hidden);
      await target.close();
      await panel.close();
    }

    /* ---------- the navigation notice shows only when a load took something away ---------- */
    console.log('\nNavigation notice: only when something was cleared');
    if (run('NavNote')) {
      const { panel, target, tabId, errors } = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/ai-evidence`);
      await followFront(panel, tabId);
      const line = () => panel.evaluate(() => (document.querySelector('#status').hidden ? '' : document.querySelector('#status-text').textContent));
      const NAV = /^Page navigated: selection cleared/;
      // Reloads, waits until the panel has settled the load, and gives the line it then shows.
      const reload = async (page = target, keepLine = false) => {
        if (!keepLine) await panel.evaluate(() => status(''));
        await page.reload();
        await settled(panel, () => navPending.size === 0, null, 5000);
        await panel.waitForTimeout(700);
        return line();
      };
      const open = async (url) => {
        const next = env.ctx.waitForEvent('page');
        await panel.evaluate((u) => chrome.tabs.create({ url: u }), url);
        const page = await next;
        await page.waitForLoadState().catch(() => {});
        await panel.waitForTimeout(1200);
        return page;
      };
      const pick = (s) =>
        panel.evaluate(async (s) => {
          const d = await call('selectBySelector', s);
          DF.state.h = d.h;
          DF.state.info = d;
        }, s);

      // A tab the panel never worked on, with nothing selected anywhere.
      await panel.evaluate(() => show('home'));
      await panel.waitForTimeout(500);
      const keys = await open('chrome://extensions/shortcuts');
      check('a new browser page opened with nothing selected shows no navigation notice', (await line()) === '', await line());
      await keys.close();
      const site = await open(`http://127.0.0.1:${fx.demo.port}/`);
      check('a new tab with a site shows no navigation notice either', (await line()) === '', await line());
      await site.goto(`http://127.0.0.1:${fx.vuln.port}/`);
      await panel.waitForTimeout(1200);
      check('nor does going to another site in a tab nothing was done on', (await line()) === '', await line());
      await site.close();
      await panel.bringToFront();
      await panel.waitForTimeout(800);

      // The page agent runs (Inspect reads the tree) but holds nothing.
      await panel.evaluate(() => show('inspect'));
      await panel.waitForSelector('.tree', { timeout: 10000 }).catch(() => {});
      await panel.evaluate(() => call('children', null).catch(() => {}));
      let l = await reload();
      check('a reload with nothing selected shows no navigation notice', l === '', l);
      check('and Inspect still draws the new page', await settled(panel, () => /ai-evidence|html/i.test(document.querySelector('#view').textContent) && !document.querySelector('#view .sev-error'), null, 5000));

      await pick('p.note');
      l = await reload();
      check('a reload with an element selected still shows it', NAV.test(l), l);
      await panel.evaluate(() => call('ping'));
      l = await reload();
      check('the next reload, with nothing selected any more, does not', l === '', l);
      // The notice is about the page it was shown for, so another tab in front does not keep it.
      await pick('p.note');
      l = await reload();
      const next = await open(`http://127.0.0.1:${fx.demo.port}/`);
      check('the notice goes when another browser tab comes to the front', NAV.test(l) && (await line()) === '', l + ' / ' + (await line()));
      await next.close();
      await panel.bringToFront();
      await panel.waitForTimeout(800);

      // Going to another address, with and without a selection.
      await panel.evaluate(() => call('ping'));
      await target.goto(`http://127.0.0.1:${fx.demo.port}/ai-evidence?a=1`);
      await panel.waitForTimeout(1200);
      check('another address with nothing selected shows no notice', (await line()) === '', await line());
      await pick('p.note');
      await target.goto(`http://127.0.0.1:${fx.demo.port}/ai-evidence?a=2`);
      await settled(panel, () => /^Page navigated/.test(document.querySelector('#status-text').textContent), null, 5000);
      check('another address with an element selected shows it', NAV.test(await line()), await line());

      // Live edits outlast the selection: here the page itself removed the edited element.
      await pick('p.note');
      await panel.evaluate(async () => {
        await call('edit', { h: DF.state.h, kind: 'style', prop: 'color', value: 'red' });
        DF.state.h = DF.state.info = null;
      });
      await target.evaluate(() => document.querySelector('p.note').remove());
      await panel.evaluate(() => call('history'));
      l = await reload();
      check('a reload that drops a live edit shows the notice, also with nothing selected', NAV.test(l), l);

      await panel.evaluate(() => call('protoApply', 'p { color: green }', {}));
      l = await reload();
      check('a reload that drops Prototype styles shows the notice', NAV.test(l), l);
      await panel.evaluate(() => call('builderInsert', builderSpec(DFSections.byId('footer')), { where: 'inside' }));
      l = await reload();
      check('a reload that drops a Builder section shows the notice', NAV.test(l), l);
      await panel.evaluate(async () => {
        await call('builderInsert', builderSpec(DFSections.byId('footer')), { where: 'inside' });
        await call('builderUndo');
      });
      l = await reload();
      check('a reload after that section was undone shows none', l === '', l);
      await panel.evaluate(() => show('proto'));
      await panel.click('#proto-mode-code');
      await panel.check('#proto-allowjs');
      await panel.fill('#proto-js', "document.title = 'changed by a script'");
      await panel.click('#proto-run-js');
      await panel.waitForSelector('text=Script ran.', { timeout: 5000 });
      l = await reload();
      check('a reload that drops what a Prototype script changed shows the notice', NAV.test(l), l);
      await panel.evaluate(() => show('home'));
      await panel.evaluate(() => call('mutStart', {}));
      await panel.evaluate(() => call('ping'));
      l = await reload();
      check('a reload that ends DOM change tracking shows the notice', NAV.test(l), l);
      await panel.evaluate(() => call('record', true));
      l = await reload();
      check('a reload that ends a recording shows the notice', NAV.test(l), l);

      // Pick on, then off again with Esc on the page.
      await panel.evaluate(() => startPick());
      l = await reload(target, true);
      check('a reload while Pick is on shows the notice instead of the Pick prompt', NAV.test(l), l);
      await panel.evaluate(() => startPick());
      await target.bringToFront();
      await target.keyboard.press('Escape');
      await settled(panel, () => /^Picking cancelled/.test(document.querySelector('#status-text').textContent), null, 4000);
      l = await reload();
      check('a reload after Pick was cancelled shows no notice', l === '', l);

      // An app that changes its address keeps the page, so there is nothing to say without a selection.
      await panel.evaluate(() => call('ping'));
      await panel.evaluate(() => status(''));
      await target.evaluate(() => history.pushState({}, '', '/ai-evidence/view-2'));
      await panel.waitForTimeout(1200);
      check('pushState with nothing selected says nothing', (await line()) === '', await line());

      // Capture runs without the page agent. Home is open, so no tab of the panel starts the agent either.
      await panel.evaluate(() => show('home'));
      const cap = await open(`http://127.0.0.1:${fx.demo.port}/ai-evidence`);
      await panel.evaluate(() => startCapture());
      await panel.evaluate(() => status(''));
      await cap.evaluate(() => history.pushState({}, '', '/ai-evidence/view-3'));
      await panel.waitForTimeout(1200);
      check('pushState while capture runs does not say capture was reset', !NAV.test(await line()) && (await panel.evaluate(() => netCall('ping'))) === 'pong', await line());
      await cap.evaluate(() => history.replaceState({}, '', '/ai-evidence'));
      await panel.waitForTimeout(800);
      l = await reload(cap);
      check('a reload that ends capture shows the notice', NAV.test(l), l);
      l = await reload(cap);
      check('and not again on the next reload', l === '', l);
      await cap.close();
      check('no panel errors', errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- the lines about Pick and Builder placing go with the page they were about ---------- */
    console.log('\nPick and placing: their lines');
    if (run('ModeLine')) {
      const page1 = `http://127.0.0.1:${fx.demo.port}/ai-evidence`;
      const { panel, target, tabId, errors } = await openPanel(env, page1);
      await followFront(panel, tabId);
      const line = () => panel.evaluate(() => (document.querySelector('#status').hidden ? '' : document.querySelector('#status-text').textContent));
      const modes = () => env.sw.evaluate(async (t) => (await chrome.scripting.executeScript({ target: { tabId: t }, world: 'ISOLATED', func: () => ({ picking: !!(window.__DF && window.__DF.kit.state.picking), placing: !!(window.__DF && window.__DF.builderState().placing) }) }))[0].result, tabId);
      const open = async (url) => {
        const next = env.ctx.waitForEvent('page');
        await panel.evaluate((u) => chrome.tabs.create({ url: u }), url);
        const page = await next;
        await page.waitForLoadState().catch(() => {});
        await panel.waitForTimeout(1000);
        return page;
      };
      const back = async (page) => {
        await page.close();
        await panel.bringToFront();
        await panel.waitForTimeout(1000);
      };
      const quiet = async (act) => {
        await act();
        await settled(panel, () => navPending.size === 0, null, 5000);
        await panel.waitForTimeout(700);
        return line();
      };
      const MODES = [
        ['Pick', /^Picking cancelled$/, /^Click an element on the page\. Esc cancels\.$/, () => panel.evaluate(() => startPick()), 'picking'],
        [
          'placing',
          /^Placing cancelled$/,
          /^Click on the page to place the section\. Esc cancels\.$/,
          async () => {
            await panel.evaluate(() => show('build'));
            await panel.click('.build-card[data-section="hero"] >> text=Place on page', { timeout: 10000 });
            await settled(panel, () => /^Click on the page to place/.test(document.querySelector('#status-text').textContent), null, 5000);
          },
          'placing',
        ],
      ];
      for (const [name, cancelled, prompt, start, flag] of MODES) {
        const cancel = async () => {
          await target.goto(page1);
          await settled(panel, () => navPending.size === 0, null, 5000);
          await panel.waitForTimeout(600);
          await start();
          await panel.evaluate(() => endPageMode());
          return cancelled.test(await line());
        };
        const steps = [
          ['a reload', () => target.reload()],
          ['another address', () => target.goto(`http://127.0.0.1:${fx.demo.port}/ai-evidence?a=1`)],
          ['going back', () => target.goBack()],
          ['a browser page in the same tab', () => target.goto('chrome://version')],
          ['another DevForge tab', () => panel.evaluate(() => show('tokens'))],
        ];
        for (const [what, act] of steps) {
          const said = await cancel();
          const l = await quiet(act);
          check(`after ${name} is cancelled, its line goes with ${what}`, said && l === '', JSON.stringify({ said, l }));
        }
        const said = await cancel();
        const next = await open(`http://127.0.0.1:${fx.demo.port}/`);
        const l = await line();
        check(`after ${name} is cancelled, its line goes when another browser tab comes to the front`, said && l === '', JSON.stringify({ said, l }));
        await back(next);

        // The mode itself is still on in the page left behind.
        await target.goto(page1);
        await panel.waitForTimeout(600);
        await start();
        const shown = await line();
        const other = await open(`http://127.0.0.1:${fx.demo.port}/`);
        const away = await line();
        check(`the ${name} prompt does not stay when another browser tab comes to the front`, prompt.test(shown) && away === '', shown + ' / ' + away);
        await back(other);
        const again = await line();
        check(`the ${name} prompt is back with its page, where the mode is still on`, (await modes())[flag] && prompt.test(again), again + ' ' + JSON.stringify(await modes()));
        await panel.keyboard.press('Escape');
        await panel.waitForTimeout(600);
        check(`and Esc in the panel ends ${name} there`, (await modes())[flag] === false && cancelled.test(await line()), (await line()) + ' ' + JSON.stringify(await modes()));
        const browserPage = await open('chrome://version');
        await back(browserPage);
        check(`with ${name} off, coming back to the page shows no prompt`, (await line()) === '', await line());
      }

      // Cancelled with Esc on the page: the page sends the message.
      await panel.evaluate(() => show('home'));
      await panel.evaluate(() => startPick());
      await target.bringToFront();
      await target.keyboard.press('Escape');
      const told = await settled(panel, () => /^Picking cancelled/.test(document.querySelector('#status-text').textContent), null, 4000);
      const l = await quiet(() => target.reload());
      check('after Esc on the page, "Picking cancelled" goes with a reload too', told && l === '', told + ' ' + l);
      await panel.bringToFront();
      await panel.waitForTimeout(500);

      // Leaving the Builder tab ends its modes, and a reload ends them too; what the line said goes with them.
      const builderLines = [
        ['placing', async () => MODES[1][3]()],
        ['dragging', async () => {
          await panel.evaluate(async () => {
            await call('builderInsert', builderSpec(DFSections.byId('footer')), { where: 'inside' });
            show('build');
          });
          await panel.click('#build-arrange:not([disabled])', { timeout: 10000 });
        }],
        ['text editing', () => panel.click('#build-edit')],
        ['text editing switched off', async () => {
          await panel.click('#build-edit');
          await settled(panel, () => !!document.querySelector('#build-edit[aria-pressed="true"]'), null, 5000);
          await panel.click('#build-edit');
        }],
      ];
      for (const [what, go] of builderLines) {
        for (const [how, act] of [['another DevForge tab', () => panel.evaluate(() => show('tokens'))], ['a reload', () => target.reload()]]) {
          await target.goto(page1);
          await panel.waitForTimeout(600);
          await panel.evaluate(() => show('build'));
          await panel.waitForSelector('#build-edit', { timeout: 10000 });
          await panel.evaluate(() => status(''));
          await go();
          await settled(panel, () => !document.querySelector('#status').hidden, null, 5000);
          // The tab redraws its list after the click; a reload in the middle of that is another message.
          await panel.waitForTimeout(500);
          const was = await line();
          const now = await quiet(act);
          check(`Builder ${what}: its line goes with ${how}`, was !== '' && (now === '' || (how === 'a reload' && /^Page navigated/.test(now))), was + ' / ' + now);
        }
      }
      // Leaving the tab ended placing, so Esc in the panel has nothing to cancel.
      await MODES[1][3]();
      await panel.evaluate(() => show('tokens'));
      await panel.waitForTimeout(500);
      await panel.keyboard.press('Escape');
      await panel.waitForTimeout(500);
      check('after the Builder tab was left, Esc in the panel says nothing', (await line()) === '' && !(await modes()).placing, await line());
      await panel.evaluate(() => show('home'));

      // What must stay: the Pick prompt on every DevForge tab, since Pick stays on; the line while nothing changed, a message about work in progress, other windows.
      await panel.evaluate(() => startPick());
      await panel.evaluate(() => show('tokens'));
      check('the Pick prompt stays on another DevForge tab while Pick is on', (await modes()).picking && MODES[0][2].test(await line()), await line());
      await panel.evaluate(() => endPageMode());
      await panel.evaluate(() => show(DF.state.tab));
      check('drawing the same DevForge tab again keeps "Picking cancelled"', /^Picking cancelled$/.test(await line()), await line());
      const win = await env.sw.evaluate(async (u) => (await chrome.windows.create({ url: u, focused: true })).id, `http://127.0.0.1:${fx.demo.port}/`);
      await panel.waitForTimeout(1500);
      check('a tab opened in another window leaves the line alone', /^Picking cancelled$/.test(await line()), await line());
      await env.sw.evaluate((w) => chrome.windows.remove(w), win);
      await panel.evaluate(() => status('Capturing 1 / 3…'));
      const work = await quiet(() => target.reload());
      check('a message about work in progress outlasts a reload', work === 'Capturing 1 / 3…', work);

      // Two panels, each on its own page: a reload of one page is not the other panel's business.
      const two = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/demo/`);
      // In front from here on: a tab switch would take the line from both.
      await panel.bringToFront();
      await panel.waitForTimeout(800);
      for (const p of [panel, two.panel]) {
        await p.evaluate(() => status(''));
        await p.evaluate(() => startPick());
        await p.evaluate(() => endPageMode());
      }
      const before = await Promise.all([panel, two.panel].map((p) => p.textContent('#status-text')));
      await quiet(() => target.reload());
      const second = await two.panel.evaluate(() => document.querySelector('#status-text').textContent);
      check('with two panels, only the panel of the reloaded page drops the line', (await line()) === '' && /^Picking cancelled$/.test(second), JSON.stringify({ before, after: [await line(), second] }));
      await two.panel.close();

      // The tab is closed while Pick is on.
      await panel.bringToFront();
      await panel.evaluate(() => startPick());
      const last = await env.ctx.newPage();
      await target.close();
      await panel.waitForTimeout(1200);
      check('closing the tab while Pick is on leaves no prompt and no error', (await line()) === '' && errors.length === 0, (await line()) + ' ' + errors.join(' | '));
      await last.close();
      await panel.close();
    }

    /* ---------- the Site ZIP is of one page: the one in front when Download was pressed ---------- */
    console.log('\nSite ZIP after going to another page');
    if (run('SiteScan')) {
      const base = `http://127.0.0.1:${fx.demo.port}`;
      const maps = base + '/demo/maps';
      const demo = base + '/demo/';
      const { panel, target, tabId, errors } = await openPanel(env, maps);
      await followFront(panel, tabId);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfs-'));
      let n = 0;
      const press = async (during) => {
        const wait = panel.waitForEvent('download', { timeout: 60000 }).catch(() => null);
        await panel.click('#site-go');
        if (during) await during();
        const dl = await wait;
        if (!dl) return { page: 'no ZIP', title: '', names: [], name: '' };
        const file = path.join(dir, ++n + '.zip');
        await dl.saveAs(file);
        await settled(panel, () => !siteS.running);
        const read = (p) => execFileSync('unzip', ['-p', file, p]).toString();
        const names = execFileSync('unzip', ['-Z1', file]).toString().split('\n').filter(Boolean);
        const report = JSON.parse(read('_devforge/report.json'));
        return {
          page: report.summary.page,
          failed: report.resources.filter((r) => r.status === 'failed').map((r) => r.kind + ' ' + r.reason),
          title: names.includes('index.html') ? (read('index.html').match(/<title>([^<]*)/) || [])[1] : 'no index.html',
          data: names.includes('data/page.json') ? JSON.parse(read('data/page.json')).title : 'no page data',
          names,
          name: dl.suggestedFilename(),
        };
      };
      const only = (z, page) => (page === maps ? z.page === maps && z.title === 'Maps' && z.data === 'Maps' && z.names.some((x) => /maps\/shop\.js$/.test(x)) && !z.names.some((x) => /bean\.png$/.test(x)) : z.page === page && /Harbor/.test(z.title) && /Harbor/.test(z.data) && !z.names.some((x) => /maps\/shop\.js$/.test(x)) && z.names.some((x) => /bean\.png$/.test(x)));
      const short = (z) => JSON.stringify({ page: z.page, title: z.title, data: z.data, names: z.names.slice(0, 14) });
      const listed = () => panel.evaluate(() => /resource URLs? discovered/.test(document.querySelector('#view').textContent));
      const scan = async (url) => {
        await target.goto(url);
        await panel.waitForTimeout(700);
        await panel.evaluate(() => show('site'));
        await panel.click('button:has-text("Scan this page")');
        await settled(panel, () => /resource URLs? discovered/.test(document.querySelector('#view').textContent));
      };
      const calm = async () => {
        await settled(panel, () => navPending.size === 0, null, 5000);
        await panel.waitForTimeout(700);
      };

      // What a site is built with is read from its files, not from the host a library happens to come from.
      const tech = (urls) => panel.evaluate(async ({ urls, host }) => (await detectTech({ resources: urls.map(([url, kind]) => ({ url, kind, third: DFSite.isThirdParty(url, host) })) })).filter((t) => /resource URL/.test(t.evidence)).map((t) => t.name).sort().join(', '), { urls, host: 'shop.test' });
      const cdn = await tech([['https://cdnjs.cloudflare.com/ajax/libs/anchor-js/4.1.0/anchor.min.js', 'js']]);
      check('a library from cdnjs.cloudflare.com does not make the site a Cloudflare site', cdn === '', cdn);
      const behind = await tech([['https://shop.test/cdn-cgi/scripts/5c5dd728/cloudflare-static/email-decode.min.js', 'js']]);
      check("a script Cloudflare adds under the site's own address does", behind === 'Cloudflare', behind);
      const nearby = await tech([['https://other.test/cdn-cgi/image/w=80/logo.png', 'image'], ['https://shop.test/img/cloudflare-logo.png', 'image']]);
      check('a picture of another site behind Cloudflare, or one named after it, does not', nearby === '', nearby);
      const linked = await tech([['https://blog.test/wp-content/uploads/cat.png', 'image'], ['https://cdn.shopify.com/s/files/1/cup.jpg', 'image'], ['https://app.test/_next/static/media/a.png', 'image']]);
      check('nor do pictures of a WordPress, Shopify or Next.js site shown on this one', linked === '', linked);
      const built = await tech([['https://shop.test/wp-content/uploads/cat.png', 'image'], ['https://cdn.shopify.com/s/files/1/theme.js', 'js'], ['https://assets.test/_next/static/main.js', 'js']]);
      check("its own files and another host's scripts still do", built === 'Next.js, Shopify, WordPress', built);
      const pixel = await tech([['https://www.google-analytics.com/collect?v=1', 'image']]);
      check('a tracking picture still names its service', pixel === 'Google Analytics/Tag Manager', pixel);
      const uses = await tech([['https://static.cloudflareinsights.com/beacon.min.js', 'js'], ['https://challenges.cloudflare.com/turnstile/v0/api.js', 'js']]);
      check('Cloudflare Web Analytics and Turnstile keep their own names', uses === 'Cloudflare Turnstile, Cloudflare Web Analytics', uses);
      const awesome = await tech([['https://maxcdn.bootstrapcdn.com/font-awesome/4.7.0/css/font-awesome.min.css', 'css']]);
      check('Font Awesome from bootstrapcdn.com does not mean Bootstrap', awesome === '', awesome);
      const real = await tech([['https://maxcdn.bootstrapcdn.com/bootstrap/3.4.1/css/bootstrap.min.css', 'css'], ['https://cdnjs.cloudflare.com/ajax/libs/jquery/3.7.1/jquery.min.js', 'js']]);
      check('Bootstrap and jQuery from such a host are still named', real === 'Bootstrap, jQuery', real);

      await panel.evaluate(() => (window.realCall = call));
      const hold = (what) =>
        panel.evaluate((at) => {
          const real = window.realCall;
          window.held = false;
          const gate = new Promise((r) => (window.letGo = r));
          window.call = async (name, ...a) => {
            if (name === at) {
              window.held = true;
              await gate;
            }
            return real(name, ...a);
          };
        }, what);
      const release = () => panel.evaluate(() => (window.call = window.realCall));

      await scan(maps);
      await target.goto(demo);
      await calm();
      check('the list of the old page goes when the tab opens another page', !(await listed()));
      let z = await press();
      check('Download after going to another page saves that page only', only(z, demo), short(z));
      check('and lists what it scanned', await listed());

      await target.goBack();
      await calm();
      z = await press();
      check('and the same after Back', only(z, maps), short(z));
      await target.goForward();
      await calm();
      z = await press();
      check('and after Forward', only(z, demo), short(z));

      await scan(maps);
      await panel.evaluate(() => show('tokens'));
      await target.goto(demo);
      await calm();
      await panel.evaluate(() => show('site'));
      check('a page change seen from another DevForge tab also drops the list', !(await listed()));
      z = await press();
      check('and Download saves the new page only', only(z, demo), short(z));

      // A new load of the same address can bring other files, so it is scanned again.
      await scan(maps);
      await panel.evaluate(() => {
        window.scans = 0;
        const real = window.realCall;
        window.call = (name, ...a) => {
          if (name === 'siteResources') window.scans++;
          return real(name, ...a);
        };
      });
      z = await press();
      const kept = await panel.evaluate(() => window.scans);
      await target.evaluate(() => (location.hash = 'part'));
      await calm();
      const stays = await listed();
      z = await press();
      const hash = await panel.evaluate(() => window.scans);
      await target.reload();
      await calm();
      z = await press();
      const reload = await panel.evaluate(() => window.scans);
      check('the scan is used again on the same page, and after an in-page link', kept === 0 && hash === 0 && stays, JSON.stringify({ kept, hash, stays }));
      check('after a reload the page is scanned again', reload === 1 && z.title === 'Maps', JSON.stringify({ kept, hash, reload }));

      // Pressed while the same address is still loading again: the old scan is not of this document.
      await scan(maps);
      await target.route('**/demo/maps/plain.js', async (r) => {
        await new Promise((ok) => setTimeout(ok, 2500));
        await r.continue();
      });
      const loads = target.reload();
      await settled(panel, () => navPending.size > 0, null, 5000);
      const n0 = await panel.evaluate(() => window.scans);
      z = await press();
      await loads;
      await target.unroute('**/demo/maps/plain.js');
      check('Download pressed while the page loads again scans it first', (await panel.evaluate(() => window.scans)) - n0 === 1 && z.title === 'Maps', short(z));

      // A slow picture: the load ends while the page is being read. It is still the same page.
      await scan(demo);
      await target.route('**/demo/bean.png', async (r) => {
        await new Promise((ok) => setTimeout(ok, 2500));
        await r.continue();
      });
      await hold('fullDom');
      const again = target.reload();
      await settled(panel, () => navPending.size > 0, null, 5000);
      z = await press(async () => {
        await settled(panel, () => window.held);
        await again;
        await calm();
        await panel.evaluate(() => window.letGo());
      });
      await target.unroute('**/demo/bean.png');
      await release();
      check('a load that ends while the page is being read does not stop the ZIP', only(z, demo), short(z));

      // pushState: the address and the content change, the document stays.
      await scan(maps);
      await target.evaluate(() => {
        history.pushState({}, '', '/demo/maps?view=2');
        document.title = 'Second view';
      });
      await calm();
      z = await press();
      check('after pushState the ZIP is of the new address', z.page === maps + '?view=2' && z.title === 'Second view', short(z));

      // Another browser tab in front.
      await scan(maps);
      const next = env.ctx.waitForEvent('page');
      await panel.evaluate((u) => chrome.tabs.create({ url: u }), demo);
      const other = await next;
      await other.waitForLoadState();
      await panel.waitForTimeout(1200);
      check('another browser tab in front has no list yet', !(await listed()));
      z = await press();
      check('Download saves the browser tab in front', only(z, demo), short(z));
      await other.close();
      await panel.bringToFront();
      await panel.waitForTimeout(1200);
      z = await press();
      check('and back on the first tab, that one', only(z, maps), short(z));

      // The page changes while its files are on their way.
      for (const [what, go] of [
        ['the tab opens another page', () => target.goto(demo)],
        ['another scan is started', async () => { await target.goto(demo); await calm(); await panel.click('button:has-text("Scan this page")'); await panel.waitForTimeout(1000); }],
      ]) {
        await scan(maps);
        await hold('fetchInPage');
        z = await press(async () => {
          await settled(panel, () => window.held);
          await go();
          await calm();
          await panel.evaluate(() => window.letGo());
        });
        check(`a ZIP under way when ${what} still holds the page it was started on`, only(z, maps), short(z));
        await release();
      }
      // It changes in the short time in which the page itself is read.
      await scan(maps);
      await hold('fullDom');
      let saved = false;
      const noted = () => (saved = true);
      panel.on('download', noted);
      await panel.click('#site-go');
      await settled(panel, () => window.held);
      await target.goto(demo);
      await calm();
      await panel.evaluate(() => window.letGo());
      await settled(panel, () => !siteS.running);
      await panel.waitForTimeout(500);
      panel.off('download', noted);
      check('a page that changes while it is being read is not saved, and the tab says so', !saved && /Another page came to the front while DevForge was reading this one/.test(await panel.textContent('#view')) && (await panel.isEnabled('#site-go')));
      await release();
      z = await press();
      check('and pressing Download again saves the page in front', only(z, demo), short(z));

      // A page DevForge may not read.
      await scan(maps);
      await target.goto('chrome://version');
      await calm();
      const list = await listed();
      await panel.click('#site-go');
      await panel.waitForTimeout(1200);
      const said = await panel.textContent('#view');
      check('on a browser page Download says why and saves nothing of the old page', !list && /cannot run on this tab|do not allow extensions/.test(said) && (await panel.isEnabled('#site-go')) && !/Scanning page/.test(said) && !(await listed()), said.slice(-400));

      // The tab is closed after its scan.
      await target.goto(maps);
      await calm();
      await scan(maps);
      const last = await env.ctx.newPage();
      await last.goto(demo);
      await target.close();
      await panel.waitForTimeout(1200);
      z = await press();
      check('after the scanned tab is closed, Download saves the tab in front', only(z, demo), short(z));
      check('no page errors in the Site tab', errors.length === 0, errors.join(' | '));
      await last.close();
      await panel.close();
    }

    /* ---------- Sources tab: the files of the page in front ---------- */
    console.log('\nSources: the list of files');
    if (run('Sources')) {
      const base = `http://127.0.0.1:${fx.demo.port}`;
      const page = base + '/demo/sources';
      const demo = base + '/demo/';
      const { panel, target, tabId, errors } = await openPanel(env, page);
      await target.waitForFunction(() => window.ready === true);
      await followFront(panel, tabId);
      const { rows, has, wait } = sourceRows(panel);
      const asked = [];
      const log = (r) => asked.push(r.url());
      target.on('request', log);
      const files = [];
      panel.on('request', (r) => /^http/.test(r.url()) && files.push(r.url()));

      await panel.evaluate(() => show('sources'));
      const opens = await settled(panel, () => (document.querySelector('#src-tree .src-file .src-name') || {}).textContent === 'sources', null, 8000);
      await wait('/demo/sources');
      const got = await rows();
      const row = (f) => got.find((r) => r.file === f) || {};
      const is = (f, type, size, status) => row(f).type === type && size.test(row(f).size) && row(f).status === status;
      check('the list opens at the page, with its size and status', opens && is('/demo/sources', 'Document', /KB|B$/, '200'), JSON.stringify(got[0]));
      check('a stylesheet, a script, an image and a font are listed with type, size and status', is('/demo/src/main.css', 'Stylesheet', /^69 B$/, '200') && is('/demo/src/dep.js', 'Script', /^22 B$/, '200') && is('/demo/bean.png', 'Image', /B$/, '200') && is('/demo/brand.woff2', 'Font', /KB$/, '200'), JSON.stringify(got));
      check('a worker script and code that a script fetched are listed', is('/demo/src/worker.js', 'Script', /B$/, '200') && is('/demo/src/calc.wasm', 'WebAssembly', /^8 B$/, '200'), JSON.stringify(got));
      check('the manifest, the service worker and the frame have their own type', row('/demo/app.webmanifest').type === 'Manifest' && row('/demo/sw.js').type === 'Service worker' && row('/demo/src/frame.html').type === 'Frame', JSON.stringify(got));
      check('a missing picture is an error response with its status, not an image', is('/demo/src/missing.png', 'Error response', /^8 B$/, '404'), JSON.stringify(row('/demo/src/missing.png')));
      // The browser reports 0 for an empty file and also for one the server said has not changed.
      check('a stylesheet the browser reports no size for has an unknown size, not 0 B', is('/demo/src/empty.css', 'Stylesheet', /^size unknown$/, '200'), JSON.stringify(row('/demo/src/empty.css')));
      check('a script of another site is in its own group, and its size is not made up', row('/demo/src/cdn.js').group === `example.com:${fx.demo.port} (1)` && row('/demo/src/cdn.js').size === 'size unknown' && row('/demo/src/cdn.js').status === '', JSON.stringify(row('/demo/src/cdn.js')));
      const inline = got.filter((r) => /^Inline/.test(r.group));
      check('inline scripts and styles come last, each with its kind', JSON.stringify(inline.map((r) => [r.file, r.type])) === JSON.stringify([['Inline script 1 (application/ld+json)', 'JSON'], ['Inline script 2 (importmap)', 'JSON'], ['Inline script 3 (module)', 'Script'], ['Inline script 4', 'Script'], ['Inline style 1', 'Stylesheet']]) && got.filter((r) => /^This page/.test(r.frame)).slice(-5).every((r) => /^Inline/.test(r.group)), JSON.stringify(inline));
      const said = await panel.textContent('#src-count');
      check('data requests are counted, not listed', !got.some((r) => /data\.json/.test(r.file)) && said === `${got.length} files. 1 data request not listed here: see the Network tab.`, said);
      check('the list downloads nothing', asked.length === 0 && files.length === 0, [...asked, ...files].join(' '));
      target.off('request', log);

      // Filter and type.
      await panel.fill('#src-filter', 'SRC dep');
      check('the filter needs every word, in any case', JSON.stringify((await rows()).map((r) => r.file)) === '["/demo/src/dep.js"]' && /^1 of \d+ files/.test(await panel.textContent('#src-count')));
      check('typing keeps the cursor in the filter', await panel.evaluate(() => document.activeElement.id === 'src-filter'));
      await panel.fill('#src-filter', 'zzz');
      check('no match says so', /No file matches/.test(await panel.textContent('#src-list')) && /^0 of/.test(await panel.textContent('#src-count')));
      await panel.fill('#src-filter', '');
      await panel.selectOption('#src-kind', 'css');
      check('the type shows only that type', (await rows()).length === 3 && (await rows()).every((r) => r.type === 'Stylesheet'), JSON.stringify(await rows()));
      await panel.evaluate(() => show('tokens'));
      await panel.evaluate(() => show('sources'));
      await panel.waitForTimeout(300);
      check('the type is kept when you come back to the tab', (await rows()).length === 3 && (await panel.inputValue('#src-kind')) === 'css');
      await panel.selectOption('#src-kind', '');

      // The page loads more by itself: the list follows on "Read again".
      await target.evaluate(() => new Promise((r) => { const s = document.createElement('script'); s.src = '/demo/lazy.js'; s.onload = r; document.body.append(s); }));
      const before = await has('/demo/lazy.js');
      await panel.click('#src-read');
      check('"Read again" finds what the page loaded since', !before && (await wait('/demo/lazy.js')));

      // Another page in the same tab, Back, Forward, reload, pushState.
      const only = async (f, gone) => (await wait(f)) && !(await has(gone));
      await target.goto(demo);
      check('the list follows the tab to another page', await only('/demo/site.css', '/demo/src/main.css'));
      await target.goBack();
      check('and back', await only('/demo/src/main.css', '/demo/site.css'));
      await target.goForward();
      check('and forward', await only('/demo/site.css', '/demo/src/main.css'));
      await target.goBack();
      await wait('/demo/src/main.css');
      await target.evaluate(() => new Promise((r) => { const s = document.createElement('script'); s.src = '/demo/lazy.js'; s.onload = r; document.body.append(s); }));
      await panel.click('#src-read');
      await wait('/demo/lazy.js');
      await target.reload();
      check('after a reload the page is read again', await settled(panel, () => !!srcS.scan && !srcS.scan.files.some((f) => /lazy\.js$/.test(f.url)), null, 8000) && !(await has('/demo/lazy.js')) && (await has('/demo/src/main.css')));
      await target.waitForFunction(() => window.ready === true);
      await target.evaluate(() => history.pushState({}, '', '/demo/sources?view=2'));
      check('and after pushState the page has its new address', await wait('/demo/sources?view=2'));
      await panel.evaluate(() => show('tokens'));
      await target.goto(demo);
      await panel.waitForTimeout(800);
      await panel.evaluate(() => show('sources'));
      check('a page change seen from another DevForge tab is not missed', await only('/demo/site.css', '/demo/src/main.css'));

      // A browser page, then a page of a site Settings leaves out.
      const says = (re) => settled(panel, (s) => new RegExp(s).test(document.querySelector('#src-list').textContent), re.source, 8000);
      await target.goto('chrome://version');
      check('on a browser page the tab says why there is no list', (await says(/cannot run on this tab|do not allow extensions/)) && (await rows()).length === 0 && (await panel.textContent('#src-count')) === '');
      await target.goto(page);
      check('and it is back on the next page', await wait('/demo/src/main.css'));
      await panel.evaluate(() => Object.assign(DF.state.settings, { allowAllSites: false, siteAllowlist: [] }));
      await panel.click('#src-read');
      check('a site that Settings leaves out is not read', (await says(/Site access is limited to the sites you chose/)) && (await rows()).length === 0);
      await panel.evaluate(() => show('tokens'));
      await panel.evaluate(() => show('sources'));
      check('also not after leaving the tab and coming back', (await says(/Site access is limited to the sites you chose/)) && (await rows()).length === 0);
      await panel.evaluate(() => Object.assign(DF.state.settings, { allowAllSites: true }));
      await panel.click('#src-read');
      await wait('/demo/src/main.css');

      // A file kept from the last visit, and files the server answers with an error page.
      await target.goto(base + '/kept/page');
      await wait('/kept/again.css');
      await settled(panel, () => navPending.size === 0, null, 5000);
      await panel.click('#src-read');
      const facts = async (f) => { const r = (await rows()).find((x) => x.file === f) || {}; return [r.type, r.size, r.status].join(' | '); };
      const css = async () => facts('/kept/again.css');
      check('the first visit knows the size of a stylesheet', await settled(panel, () => /again\.css.*?14 B/.test(document.querySelector('#src-list').textContent), null, 5000), await css());
      await target.goto(demo);
      await wait('/demo/site.css');
      await target.goto(base + '/kept/page');
      await wait('/kept/again.css');
      await settled(panel, () => navPending.size === 0, null, 5000);
      await panel.click('#src-read');
      await panel.waitForTimeout(500);
      const record = await target.evaluate(() => performance.getEntriesByType('resource').filter((e) => /again\.css/.test(e.name)).map((e) => e.decodedBodySize)[0]);
      check('on the next visit the server says "not changed": the size is unknown, not 0 B', record === 0 && (await css()) === 'Stylesheet | size unknown | 200', record + ' ' + (await css()));
      check('a failed picture and a failed script are error responses', /^Error response \| \d+ B \| 404$/.test(await facts('/kept/gone.png')) && /^Error response \| [^|]+ \| 500$/.test(await facts('/kept/broken.js')), (await facts('/kept/gone.png')) + ' ; ' + (await facts('/kept/broken.js')));
      check('a frame that shows an error page is still a frame', /^Frame \| .* \| 404$/.test(await facts('/kept/gone.html')), await facts('/kept/gone.html'));
      await panel.selectOption('#src-kind', 'failed');
      check('the type list can show only the error responses', (await rows()).length === 2 && (await rows()).every((r) => r.type === 'Error response'), JSON.stringify(await rows()));
      await panel.selectOption('#src-kind', '');

      // A page kept for Back stops in the middle of a call and never answers it (seen in Chrome 159 and
      // Edge). Playwright turns that cache off, so the call that never ends is made here.
      const freeze = () =>
        panel.evaluate(() => {
          const real = chrome.scripting.executeScript;
          window.frozen = 0;
          chrome.scripting.executeScript = (o) => {
            if (window.frozen || !/getRegistrations/.test(String(o.func))) return real.call(chrome.scripting, o);
            window.frozen = 1;
            return new Promise(() => {});
          };
          window.thaw = () => (chrome.scripting.executeScript = real);
        });
      await freeze();
      await panel.click('#src-read');
      await settled(panel, () => window.frozen);
      await target.goto(demo);
      check('a page that goes into the back/forward cache while it is read does not hold up the list', await only('/demo/site.css', '/kept/again.css'), JSON.stringify(await rows()).slice(0, 300));
      await panel.evaluate(() => window.thaw());
      await freeze();
      await target.goBack();
      await settled(panel, () => window.frozen);
      await target.goForward();
      check('also when it went right after it came', await only('/demo/site.css', '/kept/again.css'), JSON.stringify(await rows()).slice(0, 300));
      await panel.evaluate(() => window.thaw());
      await freeze();
      await panel.click('#src-read');
      await settled(panel, () => window.frozen);
      const other = await panel.evaluate(() => {
        window.elsewhere = answerFrom(-1, new Promise((r) => setTimeout(() => r('answered'), 6000))).catch((e) => e.message);
        return srcS.scan.page;
      });
      await target.goto(base + '/kept/slow', { waitUntil: 'commit' });
      await target.waitForFunction(() => document.body);
      const loading = await target.evaluate(() => document.readyState);
      const during = await panel.evaluate(() => exec(() => new Promise((r) => setTimeout(() => r('answered'), 4000))).catch((e) => e.message));
      check('a call to a page that is still loading gets its answer', loading !== 'complete' && during === 'answered', loading + ' ' + during);
      check('and the list is the next page\'s once it has loaded', other === demo && (await wait('/kept/slow')), other + ' ' + JSON.stringify(await rows()).slice(0, 200));
      check('and so does a call to another tab', (await panel.evaluate(() => window.elsewhere)) === 'answered');
      check('calls that ended are not kept', await settled(panel, () => waiting.size === 0, null, 3000), String(await panel.evaluate(() => waiting.size)));
      await panel.evaluate(() => window.thaw());
      await target.goto(demo);
      await wait('/demo/site.css');
      const late = await panel.evaluate(async () => {
        const p = exec(() => new Promise((r) => setTimeout(() => r('answered'), 700)));
        await exec(() => history.pushState({}, '', '/demo/?step=2'));
        return p.catch((e) => e.message);
      });
      check('a call that is still running when the page only changes its address gets its answer', late === 'answered', late);

      // The page goes while it is being read: the answer of the old page is not shown for the new one.
      await panel.evaluate(() => {
        window.realCall = call;
        const gate = new Promise((r) => (window.letGo = r));
        window.call = async (name, ...a) => {
          const r = await window.realCall(name, ...a);
          if (name === 'siteResources' && !window.held) {
            window.held = true;
            await gate;
          }
          return r;
        };
      });
      await panel.click('#src-read');
      await settled(panel, () => window.held);
      await target.goto(demo);
      await panel.waitForTimeout(1200);
      await panel.evaluate(() => window.letGo());
      check('a page that goes while it is being read is not mixed with the next one', await only('/demo/site.css', '/demo/src/main.css'), JSON.stringify(await rows()).slice(0, 400));
      await panel.evaluate(() => (window.call = window.realCall));

      // A <link> can ask for any kind of file, and so can CSS.
      await target.goto(base + '/demo/src/preload');
      await target.waitForFunction(() => window.ready);
      await wait('/demo/src/preload');
      await panel.click('#src-read');
      const asks = () => panel.evaluate(() => srcS.scan.files.filter((f) => /\/ask\//.test(f.url)).map((f) => f.name + ' ' + f.kind).sort().join());
      await settled(panel, () => srcS.scan.files.filter((f) => /\/ask\//.test(f.url)).length === 6, null, 5000);
      check('a file that is only preloaded is not called CSS', (await asks()) === 'anim.riv other,back other,early css,model other,next other,sheet css', await asks());

      // A page with many files.
      await target.goto(base + '/demo/src/many');
      await wait('/demo/img/m0.png');
      await settled(panel, () => navPending.size === 0, null, 5000);
      await panel.waitForTimeout(700);
      const pictures = async () => (await rows()).filter((r) => r.file.startsWith('/demo/img/m')).length;
      const first = await pictures();
      check('a long folder starts with 200 rows', first === 200 && (await panel.textContent('.src-more .src-name')) === 'Show 200 more of 250', first + ' ' + (await panel.textContent('.src-more')));
      await panel.click('.src-more');
      const second = await panel.evaluate(() => document.activeElement.textContent);
      await panel.click('.src-more');
      check('and shows the rest on request, going on at the first new row', (await pictures()) === 450 && !(await panel.$('.src-more')) && /^m200\.png/.test(second), (await pictures()) + ' ' + second);
      check('the tab says that the browser stopped keeping records', /load records for the first 250 files only/.test(await panel.textContent('#src-list')));

      // Past that point only watching for late files (Export tab) sees what a script fetches.
      await panel.evaluate(() => call('lateStart'));
      await target.evaluate(() => fetch('/demo/src/calc.wasm').then((r) => r.arrayBuffer()));
      await panel.waitForTimeout(300);
      await panel.click('#src-read');
      check('a file seen by the watch for late files is listed', await settled(panel, () => srcS.scan.files.some((f) => /calc\.wasm$/.test(f.url) && f.kind === 'wasm'), null, 5000));

      // Two panels: each lists its own tab. Another window: this panel stays on its tab.
      const two = await openPanel(env, page);
      await two.panel.evaluate(() => show('sources'));
      // The second panel page is a tab of the same window here; back to the first, as beside its own tab.
      await panel.bringToFront();
      await wait('/demo/img/m0.png');
      check('a second panel lists its own page', (await wait('/demo/src/main.css', two.panel)) && !(await has('/demo/img/m0.png', two.panel)) && (await has('/demo/img/m0.png')), JSON.stringify([await two.panel.evaluate(() => [DF.state.url, document.querySelector('#view').textContent.slice(0, 300)]), await panel.evaluate(() => [DF.state.url, document.querySelector('#view').textContent.slice(0, 300)])]));
      await two.target.goto(demo);
      await wait('/demo/site.css', two.panel);
      check('and the first panel does not follow it', (await has('/demo/img/m0.png')) && !(await has('/demo/site.css')));
      await two.panel.close();
      await panel.bringToFront();
      const win = await env.sw.evaluate(async (u) => (await chrome.windows.create({ url: u, focused: true })).id, page);
      await panel.waitForTimeout(1500);
      check('a page opened in another window leaves the list alone', (await has('/demo/img/m0.png')) && !(await has('/demo/src/main.css')));
      await env.sw.evaluate((w) => chrome.windows.remove(w), win);

      // The tab is closed while the list shows.
      const last = await env.ctx.newPage();
      await last.goto(demo);
      await target.close();
      check('after the tab is closed the list is of the tab in front', await only('/demo/site.css', '/demo/img/m0.png'), JSON.stringify(await rows()).slice(0, 300));
      check('no page errors in the Sources tab', errors.length === 0, errors.join(' | '));
      await last.close();
      await panel.close();
    }

    /* ---------- the box a tree row draws on the page goes away with the mouse ---------- */
    console.log('\nInspect: tree hover box');
    if (run('TreeHover')) {
      const { panel, target, errors } = await openPanel(env, vuln);
      await target.bringToFront();
      const blueShare = async (sel) => {
        const r = await target.evaluate((s) => {
          const b = document.querySelector(s).getBoundingClientRect();
          return { x: Math.max(0, b.left), y: Math.max(0, b.top), width: Math.min(b.width, innerWidth), height: Math.min(b.height, innerHeight) };
        }, sel);
        const png = await target.screenshot({ clip: r });
        return panel.evaluate(async (b64) => {
          const img = new Image();
          img.src = 'data:image/png;base64,' + b64;
          await img.decode();
          const c = document.createElement('canvas');
          c.width = img.width;
          c.height = img.height;
          const g = c.getContext('2d');
          g.drawImage(img, 0, 0);
          const d = g.getImageData(0, 0, c.width, c.height).data;
          let blue = 0;
          for (let i = 0; i < d.length; i += 4) if (d[i + 2] - d[i] > 20) blue++;
          return blue / (d.length / 4);
        }, png.toString('base64'));
      };
      await panel.evaluate(() => show('inspect'));
      const bodyRow = panel.locator('#insp-tree .n', { hasText: '<body' }).first();
      await bodyRow.waitFor({ timeout: 10000 });
      const base = await blueShare('body');
      const hoverBody = async () => {
        await bodyRow.hover();
        await panel.waitForTimeout(400);
      };
      await hoverBody();
      const shown = await blueShare('body');
      await panel.mouse.move(2, 2);
      await panel.waitForTimeout(400);
      const left = await blueShare('body');
      check('a tree row draws its box on the page, and the box goes when the mouse leaves the tree', shown > base + 0.5 && left < base + 0.05, JSON.stringify({ base, shown, left }));

      await hoverBody();
      await panel.evaluate(() => show('tokens'));
      await panel.waitForTimeout(400);
      const away = await blueShare('body');
      check('the box also goes when the panel moves to another tab', away < base + 0.05, JSON.stringify({ base, away }));

      // With an element selected, leaving the tree puts the box back on that element, not on the row last hovered.
      await panel.evaluate(() => call('selectBySelector', 'form[action="/login"]'));
      await panel.evaluate(() => show('inspect'));
      await bodyRow.waitFor({ timeout: 10000 });
      const linkBase = await blueShare('a[href^="/go"]');
      await hoverBody();
      const onLink = await blueShare('a[href^="/go"]');
      await panel.mouse.move(2, 2);
      await panel.waitForTimeout(400);
      const formBack = await blueShare('form[action="/login"]');
      const linkAfter = await blueShare('a[href^="/go"]');
      check('leaving the tree puts the box back on the selected element', onLink > linkBase + 0.5 && formBack > 0.5 && linkAfter < linkBase + 0.05, JSON.stringify({ linkBase, onLink, formBack, linkAfter }));
      check('no panel errors while hovering the tree', errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- DevForge's own box is not a layout shift of the page ---------- */
    console.log('\nPerf: the highlight box does not add to CLS');
    if (run('BoxShift')) {
      const { panel, target, errors } = await openPanel(env, vuln);
      await target.bringToFront();
      // Counted the way Chrome counts CLS: every shift without recent input.
      await target.evaluate(() => {
        window.__shift = 0;
        new PerformanceObserver((l) => {
          for (const e of l.getEntries()) if (!e.hadRecentInput) window.__shift += e.value;
        }).observe({ type: 'layout-shift' });
      });
      await panel.evaluate(() => show('inspect'));
      const rows = panel.locator('#insp-tree .n');
      await rows.first().waitFor({ timeout: 10000 });
      const before = await target.evaluate(() => window.__shift);
      for (const name of ['<head', '<body', '<head', '<body', '<head']) {
        await rows.filter({ hasText: name }).first().hover();
        await panel.waitForTimeout(300);
      }
      for (const sel of ['form[action="/login"]', 'a[href^="/go"]', 'body', 'form[action="/login"]']) {
        await panel.evaluate((s) => call('selectBySelector', s), sel);
        await panel.waitForTimeout(300);
      }
      await panel.mouse.move(2, 2);
      await panel.waitForTimeout(500);
      const after = await target.evaluate(() => window.__shift);
      check('moving the highlight box between elements adds nothing to the page\'s layout shift score', after - before < 0.0001, JSON.stringify({ before, after }));
      check('no panel errors while the box moves', errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- Inspect: an element with no box gets no label on the page ---------- */
    console.log('\nInspect: hovering an element that is not shown');
    if (run('NoBox')) {
      const { panel, target, errors } = await openPanel(env, vuln);
      await target.bringToFront();
      // The label is blue on the page's top-left corner, where a box-less element used to get it.
      const cornerBlue = async () => {
        const png = await target.screenshot({ clip: { x: 0, y: 0, width: 120, height: 24 } });
        return panel.evaluate(async (b64) => {
          const img = new Image();
          img.src = 'data:image/png;base64,' + b64;
          await img.decode();
          const c = document.createElement('canvas');
          c.width = img.width;
          c.height = img.height;
          const g = c.getContext('2d');
          g.drawImage(img, 0, 0);
          const d = g.getImageData(0, 0, c.width, c.height).data;
          let blue = 0;
          for (let i = 0; i < d.length; i += 4) if (d[i + 2] - d[i] > 60) blue++;
          return blue / (d.length / 4);
        }, png.toString('base64'));
      };
      await panel.evaluate(() => show('inspect'));
      const headRow = panel.locator('#insp-tree .n', { hasText: '<head' }).first();
      await headRow.waitFor({ timeout: 10000 });
      const base = await cornerBlue();
      await headRow.hover();
      await panel.waitForTimeout(400);
      const onHead = await cornerBlue();
      const note = await headRow.innerText();
      check('hovering <head> puts no label in the page corner (it has no box)', onHead < base + 0.02, JSON.stringify({ base, onHead }));
      check('the <head> row says it is not shown on the page', /not shown on the page/.test(note), note);
      const bodyRow = panel.locator('#insp-tree .n', { hasText: '<body' }).first();
      await bodyRow.hover();
      await panel.waitForTimeout(400);
      check('the note goes when the mouse moves to an element that is shown', !/not shown on the page/.test(await headRow.innerText()) && !/not shown on the page/.test(await bodyRow.innerText()));
      check('no panel errors while hovering', errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- Inspect: the box of a hovered tree row names the element and its size ---------- */
    console.log('\nInspect: the label of a hovered tree row');
    if (run('HoverLabel')) {
      const { panel, target, tabId, errors } = await openPanel(env, vuln);
      await target.bringToFront();
      const overlay = () =>
        env.sw.evaluate(async (id) => {
          const r = await chrome.scripting.executeScript({
            target: { tabId: id },
            world: 'ISOLATED',
            func: () => {
              const { box, label } = window.__DF.kit.state.hoverBox;
              return { text: label.textContent, shown: box.style.display === 'block' };
            },
          });
          return r[0].result;
        }, tabId);
      // What pick mode writes for the same element: tag, #id when it has one, width × height.
      const pickLabel = (sel) =>
        target.evaluate((s) => {
          const el = document.querySelector(s);
          const r = el.getBoundingClientRect();
          return el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + ' ' + Math.round(r.width) + '×' + Math.round(r.height);
        }, sel);
      await panel.evaluate(() => show('inspect'));
      const bodyRow = panel.locator('#insp-tree .n', { hasText: '<body' }).first();
      await bodyRow.waitFor({ timeout: 10000 });
      await bodyRow.hover();
      await panel.waitForTimeout(400);
      const onBody = await overlay();
      const wantBody = await pickLabel('body');
      check('a hovered tree row labels its box like pick mode does (tag and size)', onBody.shown && onBody.text === wantBody, JSON.stringify({ onBody, wantBody }));

      // A selected element keeps its "selected" label, and gets it back when the mouse leaves the tree,
      // also after the page scrolled while the row was hovered.
      await panel.evaluate(() => call('selectBySelector', 'form[action="/login"]'));
      await panel.evaluate(() => show('inspect'));
      await bodyRow.waitFor({ timeout: 10000 });
      check('the selected element is still labelled "selected"', (await overlay()).text === 'selected', JSON.stringify(await overlay()));
      await bodyRow.hover();
      await panel.waitForTimeout(400);
      const hovered = await overlay();
      await target.evaluate(() => window.dispatchEvent(new Event('scroll')));
      await panel.waitForTimeout(300);
      const scrolled = await overlay();
      await panel.mouse.move(2, 2);
      await panel.waitForTimeout(400);
      const back = await overlay();
      check('hovering a row over a selection shows the row element, and a scroll keeps that label', hovered.text === wantBody && scrolled.text === wantBody, JSON.stringify({ hovered, scrolled }));
      check('leaving the tree gives the box back to the selected element', back.shown && back.text === 'selected', JSON.stringify(back));
      // A row with no box (<head>) hides the box while hovered; leaving the tree brings "selected" back.
      const headRow = panel.locator('#insp-tree .n', { hasText: '<head' }).first();
      await headRow.hover();
      await panel.waitForTimeout(400);
      const onHead = await overlay();
      await panel.mouse.move(2, 2);
      await panel.waitForTimeout(400);
      const afterHead = await overlay();
      check('a selection hidden while a row with no box is hovered comes back when the mouse leaves the tree', !onHead.shown && afterHead.shown && afterHead.text === 'selected', JSON.stringify({ onHead, afterHead }));
      check('no panel errors while hovering', errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- CSS cascade for the AI card: agrees with Chrome and the release set ---------- */
    console.log('\nAI evidence: the cascade of the CSS release cases');
    if (run('Cascade')) {
      const Tasks = require('../lib/aitasks.js');
      const golden = require('../tools/ai-eval/golden/cases.json').cases.filter((c) => c.feature === 'css' && c.kind === 'normal');
      const { panel, target, errors } = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/cascade-lab/${golden[0].id}`);
      const bad = [];
      for (const c of golden) {
        await target.goto(`http://127.0.0.1:${fx.demo.port}/cascade-lab/${c.id}`);
        const r = await panel.evaluate(async () => {
          const d = await call('selectBySelector', '[data-target]');
          return call('cascadeFor', d.h, 'color');
        });
        // Chrome's own computed colour for the case's colour name.
        const chrome = await target.evaluate((name) => {
          const p = document.createElement('i');
          p.style.color = name;
          document.body.append(p);
          const v = getComputedStyle(p).color;
          p.remove();
          return v;
        }, c.truth.color);
        const task = Tasks.build('css', { property: 'color', ...r });
        const mine = task.evidence.slice(1).map((e) => e.text);
        const want = c.evidence.slice(1).map((e) => e.text);
        if (r.computed !== chrome || JSON.stringify(mine) !== JSON.stringify(want)) bad.push({ id: c.id, computed: r.computed, chrome, mine, want });
      }
      check(`cascadeFor agrees with Chrome's colour and gives the release set's evidence for all ${golden.length} cases`, golden.length === 10 && bad.length === 0, JSON.stringify(bad).slice(0, 1500));
      // The page is only read: no attribute, style or node of the target changes.
      const before = await target.evaluate(() => document.documentElement.outerHTML);
      await panel.evaluate(async () => {
        const d = await call('selectBySelector', '[data-target]');
        return call('cascadeFor', d.h, 'color');
      });
      check('cascadeFor leaves the page as it was', (await target.evaluate(() => document.documentElement.outerHTML)) === before);
      const fontSize = await panel.evaluate(async () => {
        const d = await call('selectBySelector', '[data-target]');
        return call('cascadeFor', d.h, 'font-size');
      });
      check('a property no rule sets says so, with the value Chrome computes', fontSize.winner === null && fontSize.computed === (await target.evaluate(() => getComputedStyle(document.querySelector('[data-target]')).fontSize)), JSON.stringify(fontSize));
      // A link inside .card { color: teal } keeps the browser's link colour: not inherited from .card.
      await target.goto(`http://127.0.0.1:${fx.demo.port}/cascade-lab/css-inherit`);
      await target.evaluate(() => {
        const a = document.createElement('a');
        a.href = '#x';
        a.id = 'ua-link';
        a.textContent = 'link';
        document.querySelector('.card').append(a);
      });
      const link = await panel.evaluate(async () => {
        const d = await call('selectBySelector', '#ua-link');
        return call('cascadeFor', d.h, 'color');
      });
      check('a link keeps the browser default colour and is not reported as inheriting the card\'s', link.winner === null && link.notes.some((n) => /browser's default/.test(n)), JSON.stringify(link));
      const span = await panel.evaluate(async () => {
        const d = await call('selectBySelector', '[data-target]');
        return call('cascadeFor', d.h, 'color');
      });
      check('the span next to it still inherits from .card', span.winner && span.winner.source === 'inherited' && span.winner.from === 'div', JSON.stringify(span.winner));
      check('no panel errors while reading the cascade', errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- CSS cascade: shorthands and logical properties take part ---------- */
    console.log('\nAI evidence: declarations that set a property under another name');
    if (run('Shorthand')) {
      const Tasks = require('../lib/aitasks.js');
      const { panel, target, errors } = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/cascade-shorthand`);
      const ask = (sel, property) =>
        panel.evaluate(
          async ([s, p]) => {
            const d = await call('selectBySelector', s);
            return call('cascadeFor', d.h, p);
          },
          [sel, property]
        );
      const chrome = (sel, property) => target.evaluate(([s, p]) => getComputedStyle(document.querySelector(s)).getPropertyValue(p).trim(), [sel, property]);
      // [selector, property, the declaration that wins as `selector { declaration }`, computed value]
      const cases = [
        ['#t1', 'border-bottom-width', '.bar .t { border: 0px }', '0px'],
        ['#t1', 'border-bottom', '.bar .t { border: 0px }', '0px none rgb(0, 0, 0)'],
        ['#t1', 'padding-bottom', '.bar .t { padding: 2px }', '2px'],
        ['#imp', 'padding-top', '#imp { padding-top: 7px !important }', '7px'],
        ['#imp', 'padding-bottom', '.bar #imp { padding: 3px }', '3px'],
        ['#inl', 'padding-left', 'inline { padding: 6px }', '6px'],
        ['#inl', 'color', '#inl { color: rgb(200, 0, 0) !important }', 'rgb(200, 0, 0)'],
        ['#lg', 'margin-left', '.log.x { margin-inline-start: 4px }', '4px'],
        ['#lgr', 'margin-left', '.log { margin-left: 9px }', '9px'],
        ['#lgr', 'margin-right', '.log.x { margin-inline-start: 4px }', '4px'],
        ['#fg', 'font-size', '.f.g { font-size: 13px }', '13px'],
        ['#fg', 'font-style', '.f { font: italic 20px / 1.5 serif }', 'italic'],
        ['#fg', 'line-height', '.f { font: italic 20px / 1.5 serif }', '19.5px'],
        ['#kid', 'font-size', 'inherited .wrap { font: 22px serif }', '22px'],
        ['#z', 'font-weight', '.z { all: unset }', '400'],
        // Specificity with brackets inside brackets: :where() counts nothing, :is()/:not() their strongest.
        ['#lk1', 'color', 'a:where(:not([role="button"])) { color: rgb(2, 2, 2) }', 'rgb(2, 2, 2)'],
        ['#lk2', 'color', 'a.two:not(:is(.nope, #nope)) { color: rgb(4, 4, 4) }', 'rgb(4, 4, 4)'],
        ['#li2', 'color', 'li:nth-child(1 of .x) { color: rgb(6, 6, 6) }', 'rgb(6, 6, 6)'],
        ['#lk3', 'color', 'a.w { color: rgb(7, 7, 7) }', 'rgb(7, 7, 7)'],
      ];
      const bad = [];
      for (const [sel, prop, want, value] of cases) {
        const r = await ask(sel, prop);
        const w = r.winner || {};
        const got = w.source === 'inline' ? `inline { ${w.declaration} }` : `${w.source === 'inherited' ? 'inherited ' : ''}${w.selector} { ${w.declaration} }`;
        const real = await chrome(sel, prop);
        if (got !== want || r.computed !== real || real !== value) bad.push({ sel, prop, got, want, computed: r.computed, real, value });
      }
      check(`the winning declaration counts shorthands, logical properties and !important for all ${cases.length} cases, and Chrome computes the winner's value`, bad.length === 0, JSON.stringify(bad).slice(0, 1500));
      // The Wikipedia case: Explain on a heading's border-bottom when a stronger rule has border: 0px.
      const bb = await ask('#t1', 'border-bottom');
      const task = Tasks.build('css', { property: 'border-bottom', ...bb });
      const lines = task.evidence.map((e) => e.text).join('\n');
      check('the evidence names the shorthand that wins and lists the weaker border-bottom as another declaration', /winning declaration: `\.bar \.t \{ border: 0px \}`/.test(lines) && /other matching declaration: `h1 \{ border-bottom: 1px solid var\(--line, rgb\(162, 169, 177\)\) \}`/.test(lines), lines);
      check('a winner that is a shorthand says so in the notes', bb.notes.some((n) => n === 'border: 0px is a shorthand; it sets border-bottom too.'), JSON.stringify(bb.notes));
      const logical = await ask('#lg', 'margin-left');
      check('a logical property that wins says it is the same property for this writing direction', logical.notes.includes('margin-inline-start: 4px is the same property as margin-left for this element\'s writing mode and direction.'), JSON.stringify(logical.notes));
      // A shorthand set in two places: three sides from one rule, the top from another.
      const pad = await ask('#imp', 'padding');
      check('a shorthand whose parts come from two rules names the rule of each part', pad.winner && pad.winner.declaration === 'padding: 3px' && pad.notes.includes('padding-top comes from #imp { padding-top: 7px !important }.'), JSON.stringify(pad));
      // A rule in a @media block that does not apply now is the reason, not a winner.
      const ov = await ask('#t1', 'overflow');
      check('a property set only in a @media block that does not apply has no winner and says why', ov.winner === null && ov.computed === 'visible' && ov.notes.some((n) => n === '.bar .t sets overflow only inside @media (max-width: 10px), which does not apply now.'), JSON.stringify(ov));
      const dir = await ask('#z', 'direction');
      check('all: unset leaves direction alone', dir.winner === null, JSON.stringify(dir));
      // The CSS tab crosses out the same declarations, and its inherited list skips what a shorthand sets.
      const tab = await panel.evaluate(async () => {
        const d = await call('selectBySelector', '#t1');
        const c = await call('css', d.h);
        const f = await call('css', (await call('selectBySelector', '#fonly')).h);
        const i = await call('css', (await call('selectBySelector', '#inl')).h);
        return { border: c.winners.border, bottom: c.winners['border-bottom'], pb: c.winners['padding-bottom'], inheritedSize: f.inherited['font-size'] || null, color: i.winners.color };
      });
      check('the CSS tab counts border: 0px as the winner and border-bottom as overridden', tab.border && tab.border.from === '.bar .t' && !tab.bottom && !tab.pb, JSON.stringify(tab));
      check('the CSS tab lets an !important rule beat the style attribute', tab.color && tab.color.from === '#inl', JSON.stringify(tab.color));
      check('the CSS tab does not list font-size as inherited when the element\'s own font shorthand sets it', tab.inheritedSize === null, JSON.stringify(tab.inheritedSize));
      await panel.evaluate(async () => {
        const d = await call('selectBySelector', '#t1');
        DF.state.h = d.h;
        DF.state.info = d;
        show('css');
      });
      await panel.waitForFunction(() => /Matched rules/.test(document.querySelector('#view').textContent), null, { timeout: 10000 });
      const struck = await panel.evaluate(() => {
        const of = (t) => [...document.querySelectorAll('#view .css-decl span')].filter((s) => s.textContent.startsWith(t)).map((s) => s.title);
        return { bottom: of('border-bottom: 1px'), border: of('border: 0px') };
      });
      // The owner's rule: an Explain button is the same size as the panel's other buttons.
      const look = await panel.evaluate(() => {
        const pick = (b) => {
          const c = getComputedStyle(b);
          return { font: c.fontFamily, size: c.fontSize, weight: c.fontWeight, line: c.lineHeight, pad: c.padding, radius: c.borderRadius, border: c.borderWidth, height: Math.round(b.getBoundingClientRect().height) };
        };
        const plain = [...document.querySelectorAll('#view button')].find((b) => b.textContent.trim() === 'Apply override');
        const explain = document.querySelector('#view .css-explain');
        const out = { plain: plain && pick(plain), explain: explain && pick(explain) };
        const keep = document.documentElement.dataset.density;
        document.documentElement.dataset.density = 'compact';
        Object.assign(out, { compactPlain: plain && pick(plain), compactExplain: explain && pick(explain) });
        if (keep === undefined) delete document.documentElement.dataset.density;
        else document.documentElement.dataset.density = keep;
        return out;
      });
      check('an Explain button has the font, padding and height of the other panel buttons', look.plain && look.explain && JSON.stringify(look.plain) === JSON.stringify(look.explain), JSON.stringify(look));
      check('in compact density too', look.compactPlain && JSON.stringify(look.compactPlain) === JSON.stringify(look.compactExplain) && look.compactPlain.pad !== look.plain.pad, JSON.stringify(look));
      check('the matched rules show border-bottom crossed out and border: 0px winning', struck.bottom.length === 1 && struck.bottom[0] === 'overridden (or not winning)' && struck.border.length === 1 && struck.border[0] === 'wins the cascade', JSON.stringify(struck));
      check('no panel errors while reading shorthands', errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- every table column has a header a screen reader reads ---------- */
    console.log('\nTable headers');
    if (run('TableHeads')) {
      const { panel, target, errors } = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/cascade-shorthand`);
      await panel.evaluate(async () => {
        const d = await call('selectBySelector', '#t1');
        DF.state.h = d.h;
        DF.state.info = d;
        show('inspect');
      });
      await panel.waitForFunction(() => /Selectors/.test(document.querySelector('#view').textContent), null, { timeout: 10000 });
      const heads = await panel.evaluate(() => [...document.querySelectorAll('#view th')].map((t) => t.textContent.trim()));
      check('every column header in Inspect has a name; the column of buttons has a hidden one', heads.length > 3 && heads.every(Boolean) && heads.includes('Actions'), JSON.stringify(heads));
      const grid = await panel.evaluate(() => {
        const t = paletteMatrix([{ name: '--ink', value: '#111111' }, { name: '--paper', value: '#ffffff' }, { name: '--brand', value: '#2563eb' }]);
        return [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim());
      });
      check('the Tokens contrast grid names each colour column', grid.length === 4 && grid.every(Boolean) && grid.includes('--paper'), JSON.stringify(grid));
      check('no panel errors while drawing the tables', errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- AI preview checks run in the panel, not in the page ---------- */
    console.log('\nAI evidence: preview checks for CSS snippets');
    if (run('Preview')) {
      const { panel, target, errors } = await openPanel(env, vuln);
      const pageBefore = await target.evaluate(() => document.documentElement.outerHTML);
      const requests = [];
      panel.on('request', (r) => requests.push(r.url()));
      const r = await panel.evaluate(() => {
        const out = { vetted: [], broken: [] };
        for (const [kind, decls] of Object.entries(DFAISnippets.VETTED)) out.vetted.push(DFAIPreview.check(kind, decls));
        for (const [kind, list] of Object.entries(DFAISnippets.BROKEN)) for (const decls of list) out.broken.push({ ...DFAIPreview.check(kind, decls), decls });
        out.url = DFAIPreview.check('center', [['display', 'flex'], ['justify-content', 'center'], ['align-items', 'center'], ['background', 'url(http://127.0.0.1:9/beacon.png)']]);
        out.leftover = document.querySelectorAll('[aria-hidden="true"][style*="-10000px"]').length;
        return out;
      });
      check(`every vetted snippet passes its preview (${r.vetted.length})`, r.vetted.length === 5 && r.vetted.every((x) => x.pass === true && x.measured), JSON.stringify(r.vetted));
      check(`every broken variant fails its preview (${r.broken.length})`, r.broken.length >= 10 && r.broken.every((x) => x.pass === false), JSON.stringify(r.broken.filter((x) => x.pass !== false)));
      check('CSS that would load an address is refused, and nothing is requested', r.url.pass === false && /not allowed/.test(r.url.reason) && !requests.some((u) => u.includes('beacon')), JSON.stringify({ url: r.url, requests }));
      check('the test elements are gone from the panel afterwards', r.leftover === 0);
      check('the page is not touched by a preview', (await target.evaluate(() => document.documentElement.outerHTML)) === pageBefore);
      check('no panel errors during the previews', errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- AI evidence: a task built from a tab's data says what the tab shows ---------- */
    console.log('\nAI evidence: the tabs and the AI tasks agree');
    if (run('AIEvidence')) {
      const page = `http://127.0.0.1:${fx.demo.port}/ai-evidence`;
      const { panel, target, errors } = await openPanel(env, page);
      // Keeps what each page call returned, so a task is built from the very data the tab showed.
      await panel.evaluate(() => {
        const real = call;
        window.__got = {};
        window.call = async (name, ...a) => {
          const r = await real(name, ...a);
          window.__got[name] = r;
          return r;
        };
      });

      // Audit: every issue row and its task; the contrast fix is a colour that passes.
      const audit = async () => {
        await panel.evaluate(() => show('audit'));
        await panel.click('#view button:has-text("Accessibility")');
        await panel.waitForSelector('#view .audit-issues', { timeout: 30000 });
        return panel.evaluate(() => {
          const rows = [...document.querySelectorAll('#view .audit-issues tbody tr')].map((r) => r.innerText);
          return window.__got.accessibilityAudit.issues.slice(0, 200).map((i, n) => ({ i, row: rows[n] || '', task: DFAIEvidence.a11y(i) }));
        });
      };
      const issues = await audit();
      const rules = issues.map((x) => x.i.rule);
      check('the audit finds the low-contrast line, the image with no alt and the button with no name', ['color-contrast', 'img-alt', 'button-name'].every((r) => rules.includes(r)), rules.join(','));
      const off = issues.filter(({ i, row, task }) => !row.includes(i.message) || !row.includes(i.rule) || task.evidence[0].text !== `audit issue ${i.rule}: ${i.message}` || (i.snippet && (!row.includes(i.snippet) || !task.evidence[1].values.includes(i.snippet))));
      check('each audit task states the rule, message and element of its row', off.length === 0, JSON.stringify(off).slice(0, 1200));
      const low = issues.find((x) => x.i.rule === 'color-contrast');
      const c = low && low.i.contrast;
      check('the contrast issue carries the pair it measured', !!c && c.fg === '#999999' && c.bg === '#ffffff' && c.ratio === 2.85 && c.required === 4.5, JSON.stringify(low && low.i));
      const said = low ? low.task.evidence.map((e) => e.text) : [];
      const fix = said.map((t) => /^DevForge's computed fix: text colour (#[0-9a-f]{6}) reaches ([\d.]+):1 on #ffffff$/.exec(t)).find(Boolean);
      check('the contrast task states the row\'s numbers and a computed fix', !!low && low.row.includes('2.85:1') && low.row.includes('4.5:1') && said.includes('text colour #999999 on background #ffffff: contrast 2.85:1, needs 4.5:1') && !!fix && JSON.stringify(low.task.required) === JSON.stringify([{ any: [fix[1]] }]), said.join(' | '));
      if (fix) {
        // The computed colour really passes on the page: the audit no longer reports that line.
        await target.evaluate((hex) => (document.querySelector('.note').style.color = hex), fix[1]);
        const again = await audit();
        check('with the computed colour the audit no longer reports the line', !again.some((x) => x.i.rule === 'color-contrast'), JSON.stringify(again.filter((x) => x.i.rule === 'color-contrast').map((x) => x.i)));
        await target.evaluate(() => document.querySelector('.note').removeAttribute('style'));
      }

      // CSS: the task for the picked element names the rule and value the CSS tab shows.
      const css = await panel.evaluate(async () => {
        const s = await call('selectBySelector', '#lead');
        const d = await call('select', s.h);
        DF.state.h = d.h;
        DF.state.info = d;
        return DFAIEvidence.css(d.h, 'color');
      });
      await panel.evaluate(() => show('css'));
      await panel.waitForSelector('#view input[aria-label="CSS property"]', { timeout: 15000 });
      const cssTab = await panel.locator('#view').innerText();
      const cssSaid = css.evidence.map((e) => e.text);
      check('the CSS task gives the computed colour and the winning rule', cssSaid[0] === 'computed color of the selected element: rgb(10, 20, 30)' && cssSaid[1] === 'winning declaration: `#lead.card { color: rgb(10, 20, 30) }` (specificity 1,1,0)' && cssSaid.includes('other matching declaration: `.card { color: rgb(40, 40, 40) }` (specificity 0,1,0)'), cssSaid.join(' | '));
      check('the CSS tab shows that rule and value', cssTab.includes('#lead.card') && cssTab.includes('rgb(10, 20, 30)'), cssTab.slice(0, 1500));
      check('the CSS task carries the element\'s markup and the rules as page data', /<h1 id="lead" class="card">Our shop<\/h1>/.test(css.context.html) && css.context.css === '#lead.card { color: rgb(10, 20, 30) }\n.card { color: rgb(40, 40, 40) }', JSON.stringify(css.context));

      // Security: each finding's task has the title, severity and status its card shows.
      await runScan(panel);
      await panel.evaluate(() => SEC.go('findings'));
      await panel.waitForSelector('.sec-finding');
      const sec = await panel.evaluate(() =>
        SEC.report.findings.map((f) => {
          const card = document.querySelector(`.sec-finding[data-fid="${CSS.escape(f.id)}"]`);
          return { f: { id: f.id, title: f.title, severity: f.severity, status: f.status }, card: card ? card.innerText.toLowerCase() : null, sev: DFSecReport.SEV_LABEL[f.severity].toLowerCase(), st: DFSecReport.STATUS_LABEL[f.status].toLowerCase(), task: DFAIEvidence.security(f) };
        })
      );
      const secOff = sec.filter(({ f, card, sev, st, task }) => !card || !card.includes(f.title.toLowerCase()) || !card.includes(sev) || !card.includes(st) || !task.evidence[0].text.startsWith('security finding: ' + f.title.slice(0, 200)) || task.evidence[2].text !== `severity ${f.severity}, status ${f.status}`);
      check('each security task has the title, severity and status of its card', sec.length > 3 && secOff.length === 0, sec.length + ' ' + JSON.stringify(secOff).slice(0, 1200));

      // Perf: each vital's task has the value its card shows.
      await target.bringToFront();
      await target.mouse.click(5, 5);
      await panel.bringToFront();
      await panel.evaluate(() => show('perf'));
      await panel.waitForSelector('#view .stats .stat', { timeout: 15000 });
      const perf = await panel.evaluate(() => {
        const v = window.__got.vitals;
        const cards = {};
        for (const s of document.querySelectorAll('#view .stats .stat')) cards[s.querySelector('.stat-name').textContent.toLowerCase()] = { val: s.querySelector('.stat-val').textContent, cls: s.className };
        return ['lcp', 'cls', 'inp', 'fcp', 'ttfb'].map((m) => ({ m, card: cards[m], rating: v[m] && v[m].rating, task: DFAIEvidence.perf(v, m) }));
      });
      const NAME = { lcp: 'LCP', cls: 'CLS', inp: 'INP', fcp: 'FCP', ttfb: 'TTFB' };
      const perfOff = perf.filter(({ m, card, rating, task }) => {
        if (!task) return card.val !== '–';
        const shown = task.evidence[0].text.slice(NAME[m].length + 1).split(',')[0].split(' (')[0];
        const same = m === 'cls' ? +shown === +card.val : shown === card.val;
        return !same || !card.cls.includes('r-' + rating);
      });
      check('each vital\'s task has the value and rating of its card', ['lcp', 'fcp', 'ttfb'].every((m) => perf.find((x) => x.m === m).task) && perfOff.length === 0, JSON.stringify(perf).slice(0, 1500));

      // Compare: counts and headings in the task are the ones listed in the tab.
      await panel.evaluate(() => show('compare'));
      await panel.waitForSelector('#pc-take-a');
      const take = async (w) => {
        await target.bringToFront();
        const before = await panel.evaluate((W) => PC[W] && PC[W].takenAt, w);
        await panel.click('#pc-take-' + w.toLowerCase());
        await panel.waitForFunction(([W, b]) => PC[W] && PC[W].takenAt !== b && !/Taking/.test(document.querySelector('#status').textContent), [w, before], { timeout: 40000 });
        await panel.bringToFront();
      };
      await take('A');
      await target.evaluate(() => {
        document.querySelector('a[href="/help"]').remove();
        document.querySelector('#lead').textContent = 'Our new shop';
      });
      await take('B');
      await panel.click('#pc-run');
      await panel.waitForFunction(() => PC.result && document.querySelector('#pc-summary'), null, { timeout: 30000 });
      const cmp = await panel.evaluate(() => {
        const lists = {};
        for (const b of document.querySelectorAll('#pc-out .pc-list')) lists[b.previousElementSibling.textContent] = [...b.querySelectorAll('li')].map((li) => li.textContent);
        const shot = [...document.querySelectorAll('#pc-out summary')].map((s) => s.textContent).find((t) => t.startsWith('Screenshot'));
        return { lists, shot: shot || '', task: DFAIEvidence.compare(PC.result.r, PC.result.sh) };
      });
      const cmpSaid = cmp.task.evidence.map((e) => e.text);
      const removedLinks = (cmp.lists.Links || []).filter((x) => x.startsWith('−'));
      check('the compare task counts the links the tab lists as removed', removedLinks.length === 1 && removedLinks[0].endsWith('/help') && cmpSaid.includes('links removed: 1'), JSON.stringify(cmp.lists) + ' | ' + cmpSaid.join(' | '));
      check('the compare task names the headings the tab lists', (cmp.lists.Headings || []).includes('− h1 Our shop') && (cmp.lists.Headings || []).includes('+ h1 Our new shop') && cmpSaid.includes('heading removed: "h1 Our shop"') && cmpSaid.includes('heading added: "h1 Our new shop"'), JSON.stringify(cmp.lists.Headings) + ' | ' + cmpSaid.join(' | '));
      // The screenshot share is written as the tab writes it, so a small change does not read as 0%.
      const pct = /\(([\d.]+) % changed\)/.exec(cmp.shot);
      const shotSaid = cmpSaid.map((t) => /^screenshot difference: ([\d.]+) % of pixels$/.exec(t)).find(Boolean);
      check('the screenshot difference is the one the tab shows', !!pct && +pct[1] > 0 && !!shotSaid && shotSaid[1] === pct[1], cmp.shot + ' | ' + cmpSaid.join(' | '));
      check('no errors while building the AI tasks', errors.length === 0, errors.join('\n'));
      await target.close();
      await panel.close();
    }

    /* ---------- AI engine: Chrome's built-in model, driven through a stand-in model ---------- */
    console.log('\nAI engine: Chrome built-in model (a stand-in model; the real one is checked on a qualifying computer)');
    if (run('AIEngine')) {
      const { installFakeLM } = require('./fakelm.js');
      const { cases } = require('../tools/ai-eval/golden/cases.json');
      const perfCase = cases.find((c) => c.id === 'perf-lcp');
      const cssCase = cases.find((c) => c.id === 'css-specificity');
      const chunks = (a, n) => {
        const t = JSON.stringify(a);
        const out = [];
        for (let i = 0; i < t.length; i += n) out.push(t.slice(i, i + n));
        return out;
      };
      const kinds = new Set();

      // This browser's own API, if it has one: the options are accepted and nothing starts a download.
      {
        const { panel, target, errors } = await openPanel(env, vuln);
        const real = await panel.evaluate(async (c) => {
          const has = 'LanguageModel' in self;
          const s = await DFAIEngine.state();
          const a = has && s.state !== 'available' ? await DFAIEngine.ask(c) : null;
          delete window.LanguageModel;
          delete window.Summarizer;
          return { has, s, a, absent: await DFAIEngine.state(), none: await DFAIEngine.ask(c), sum: await DFAIEngine.summarize('x') };
        }, perfCase);
        [real.a, real.none].forEach((x) => x && kinds.add(x.error));
        console.log('  (this browser: LanguageModel ' + (real.has ? '"' + real.s.state + '"' : 'not present') + ')');
        check('this browser answers the availability question without an error', real.s.state !== 'error', JSON.stringify(real.s));
        if (real.a) check('with no model downloaded, a task gets "unavailable" or "not ready" and starts no download', ['unavailable', 'not-ready'].includes(real.a.error), JSON.stringify(real.a));
        check('without the API the engine says "absent", answers nothing and does not throw', real.absent.state === 'absent' && real.none.error === 'absent' && real.sum === null, JSON.stringify(real));
        check('no panel errors with or without the API', errors.length === 0, errors.join(' | '));
        await target.close();
        await panel.close();
      }

      const { panel, target, errors } = await openPanel(env, vuln, { initScript: installFakeLM });

      // A task, streamed: the prompt and schema are DevForge's own, the answer arrives claim by claim.
      const one = await panel.evaluate(
        async ({ c, reply }) => {
          window.__lm.reply = reply;
          const views = [];
          const s = await DFAIEngine.state();
          const a = await DFAIEngine.ask(c, { onView: (v) => views.push(v) });
          const again = await DFAIEngine.ask(c);
          return { s, a, again, views, log: window.__lm.log, prompt: DFAITasks.prompt(c, DFAIEngine.FORM).text, schema: DFAITasks.schema(c, DFAIEngine.FORM), plain: DFAITasks.prompt(c).text, system: DFAITasks.system(), opts: JSON.stringify(DFAIEngine.OPTS), gate: DFAIGate.check(a.answer, a.task, { tabNames: DFGuide.CARDS.map((x) => x.name) }) };
        },
        { c: perfCase, reply: chunks(perfCase.goodAnswer, 7) }
      );
      [one.a, one.again].forEach((x) => kinds.add(x.error));
      const created = one.log.create.map((x) => JSON.parse(x));
      check('the state comes from availability() with the text-in, text-out English options', one.s.state === 'available' && one.log.availability[0] === one.opts, JSON.stringify(one.log.availability));
      check('the session is created with the same options and the standing instructions as its system prompt', created.length === 1 && JSON.stringify(created[0].expectedInputs) === JSON.stringify(JSON.parse(one.opts).expectedInputs) && created[0].initialPrompts.length === 1 && created[0].initialPrompts[0].role === 'system' && created[0].initialPrompts[0].content === one.system, JSON.stringify(created).slice(0, 600));
      check('the model gets the task\'s own prompt, and the schema as an object', one.log.prompts[0].text === one.prompt && one.log.prompts[0].constraintIsObject && JSON.stringify(one.log.prompts[0].constraint) === JSON.stringify(one.schema), JSON.stringify(one.log.prompts[0]).slice(0, 400));
      check('Chrome AI is asked in the brief form: word caps and at most 2 claims', one.prompt !== one.plain && /at most 12 words/.test(one.log.prompts[0].text) && one.log.prompts[0].constraint.properties.claims.maxItems === 2, JSON.stringify(one.log.prompts[0].constraint.properties.claims));
      check('the answer is the streamed JSON, nothing trimmed', !one.a.error && JSON.stringify(one.a.answer) === JSON.stringify(perfCase.goodAnswer) && one.a.trimmed === false, JSON.stringify(one.a).slice(0, 600));
      const firstHead = one.views.findIndex((v) => v.headline);
      const firstClaim = one.views.findIndex((v) => v.claims.length);
      check('the headline and the claim show while the answer is still streaming', firstHead > 0 && firstClaim > 0 && firstHead < one.views.length - 1 && firstClaim < one.views.length - 1 && one.views[firstHead].headline === perfCase.goodAnswer.headline, `${firstHead} ${firstClaim} of ${one.views.length}`);
      check('the gate checks the answer against the task the model saw', one.gate.verdict === 'verified' || one.gate.verdict === 'notes', JSON.stringify(one.gate));
      check('one primed session serves both tasks; each task gets a clone that is destroyed', one.log.create.length === 1 && one.log.clones === 2 && one.log.destroyed === 2, JSON.stringify(one.log));

      // Stop: the user's stop ends the task as "stopped" and the clone is still destroyed.
      const stop = await panel.evaluate(async ({ c, reply }) => {
        window.__lm.reply = reply;
        window.__lm.chunkMs = 40;
        const ctl = new AbortController();
        setTimeout(() => ctl.abort(), 100);
        const d0 = window.__lm.log.destroyed;
        const a = await DFAIEngine.ask(c, { signal: ctl.signal });
        window.__lm.chunkMs = 5;
        return { a, destroyed: window.__lm.log.destroyed - d0 };
      }, { c: perfCase, reply: chunks(perfCase.goodAnswer, 3) });
      kinds.add(stop.a.error);
      check('a stopped task says "stopped" and gives its clone back', stop.a.error === 'stopped' && stop.destroyed === 1, JSON.stringify(stop));

      // A runaway answer: reading stops at the length cap, the stream is cancelled and the clone given back.
      const runaway = await panel.evaluate(async ({ c }) => {
        window.__lm.reply = Array.from({ length: 40 }, () => '{"headline":"' + 'x'.repeat(1000));
        const l = window.__lm.log;
        const [p0, c0, d0] = [l.pulled, l.cancelled, l.destroyed];
        const a = await DFAIEngine.ask(c);
        return { error: a.error, detail: a.detail, pulled: l.pulled - p0, cancelled: l.cancelled - c0, destroyed: l.destroyed - d0 };
      }, { c: perfCase });
      check('an answer longer than the cap stops reading, cancels the stream and gives its clone back', runaway.error === 'failed' && /longer than/.test(runaway.detail) && runaway.pulled < 40 && runaway.cancelled === 1 && runaway.destroyed === 1, JSON.stringify(runaway));

      // Too big: optional parts are left out until the prompt fits; when nothing can go, no prompt is sent.
      const fit = await panel.evaluate(async ({ c, reply }) => {
        window.__lm.reply = reply;
        const full = DFAITasks.prompt(c, DFAIEngine.FORM).text.length;
        const lean = DFAITasks.prompt(DFAITasks.trim(DFAITasks.trim(c)), DFAIEngine.FORM).text.length;
        window.__lm.contextWindow = Math.ceil(lean / 4) + 2;
        const a = await DFAIEngine.ask(c);
        const sent = window.__lm.log.prompts[window.__lm.log.prompts.length - 1].text;
        window.__lm.contextWindow = 10;
        const n = window.__lm.log.prompts.length;
        const none = await DFAIEngine.ask(c);
        const after = window.__lm.log.prompts.length;
        // Chrome versions that name it inputQuota: the same trimming.
        window.__lm.oldNames = true;
        window.__lm.contextWindow = Math.ceil(lean / 4) + 2;
        DFAIEngine.reset();
        const old = await DFAIEngine.ask(c);
        window.__lm.oldNames = false;
        window.__lm.contextWindow = 4000;
        DFAIEngine.reset();
        return { full, lean, a, sentOk: sent === DFAITasks.prompt(a.task, DFAIEngine.FORM).text, none, sentNone: after - n, old };
      }, { c: cssCase, reply: chunks(cssCase.goodAnswer, 9) });
      [fit.a, fit.none, fit.old].forEach((x) => kinds.add(x.error));
      check('a prompt too large for the model loses the page data, whole, and keeps the evidence', fit.full > fit.lean && !fit.a.error && fit.a.trimmed && fit.sentOk && !fit.a.task.context.css && !fit.a.task.context.html && fit.a.task.evidence.length === cssCase.evidence.length, JSON.stringify({ full: fit.full, lean: fit.lean, a: fit.a }).slice(0, 700));
      check('when nothing more can be left out the task says "too big" and sends nothing', fit.none.error === 'too-big' && fit.sentNone === 0, JSON.stringify(fit.none).slice(0, 300));
      check('the older inputQuota names are read the same way', !fit.old.error && fit.old.trimmed, JSON.stringify(fit.old).slice(0, 300));

      // Errors while in use: a removed model sends the panel back to the status; another error does not.
      const fails = await panel.evaluate(async ({ c, reply }) => {
        window.__lm.reply = reply;
        const c0 = window.__lm.log.create.length;
        window.__lm.failAfter = { chunks: 2, name: 'UnknownError' };
        const other = await DFAIEngine.ask(c);
        const keptPrimed = window.__lm.log.create.length === c0 + 1;
        window.__lm.failAfter = { chunks: 3, removeModel: true };
        const removed = await DFAIEngine.ask(c);
        const stateAfter = (await DFAIEngine.state()).state;
        window.__lm.failAfter = null;
        window.__lm.state = 'available';
        const back = await DFAIEngine.ask(c);
        const reprimed = window.__lm.log.create.length === c0 + 2;
        DFAIEngine.reset();
        window.__lm.createError = 'NotSupportedError';
        const notSupported = await DFAIEngine.ask(c);
        window.__lm.createError = null;
        const recovered = await DFAIEngine.ask(c);
        return { other, keptPrimed, removed, stateAfter, back, reprimed, notSupported, recovered };
      }, { c: perfCase, reply: chunks(perfCase.goodAnswer, 7) });
      Object.values(fails).forEach((x) => x && x.error !== undefined && kinds.add(x.error));
      check('an error mid-answer with the model still there is "failed", and the primed session stays', fails.other.error === 'failed' && fails.keptPrimed, JSON.stringify(fails.other));
      check('a model removed mid-answer is "model-removed"; the next task primes a new session', fails.removed.error === 'model-removed' && fails.stateAfter === 'unavailable' && !fails.back.error && fails.reprimed, JSON.stringify(fails).slice(0, 600));
      check('a refused session is "not supported", and the next task tries again', fails.notSupported.error === 'not-supported' && !fails.recovered.error, JSON.stringify(fails.notSupported) + JSON.stringify(fails.recovered).slice(0, 200));

      // Download: a task never starts one; download() needs a click and reports progress from 0 to 1.
      const dl = await panel.evaluate(async (c) => {
        DFAIEngine.reset();
        window.__lm.state = 'downloadable';
        const c0 = window.__lm.log.create.length;
        const task = await DFAIEngine.ask(c);
        const noCreate = window.__lm.log.create.length === c0;
        // Playwright runs evaluate() as a user gesture, so the stand-in is told to refuse the way Chrome
        // refuses a download that did not come from a click.
        window.__lm.createError = 'NotAllowedError';
        const noClick = await DFAIEngine.download(() => {});
        window.__lm.createError = null;
        const b = document.createElement('button');
        b.id = 'fake-dl';
        b.textContent = 'download';
        Object.assign(b.style, { position: 'fixed', top: '0', left: '0', zIndex: '99999' });
        window.__prog = [];
        b.addEventListener('click', () => DFAIEngine.download((p) => window.__prog.push(p)).then((r) => (window.__dl = r)));
        document.body.append(b);
        return { task, noCreate, noClick };
      }, perfCase);
      await panel.click('#fake-dl');
      await panel.waitForFunction(() => window.__dl, null, { timeout: 5000 });
      const dl2 = await panel.evaluate(async () => {
        document.getElementById('fake-dl').remove();
        const created = JSON.parse(window.__lm.log.create[window.__lm.log.create.length - 1]);
        return { dl: window.__dl, prog: window.__prog, state: (await DFAIEngine.state()).state, monitored: created.monitor, system: created.initialPrompts[0].content === DFAITasks.system() };
      });
      [dl.task, dl.noClick].forEach((x) => kinds.add(x.error));
      check('a task with the model not downloaded says "not ready" and starts no download', dl.task.error === 'not-ready' && dl.noCreate, JSON.stringify(dl));
      check('Chrome\'s refusal of a download without a click comes back as "needs a click"', dl.noClick.error === 'needs-click', JSON.stringify(dl.noClick));
      check('a download from a click reports progress from 0 to 1 and leaves the model ready', dl2.dl.ok && JSON.stringify(dl2.prog) === '[0,0.5,1]' && dl2.state === 'available' && dl2.monitored && dl2.system, JSON.stringify(dl2));

      // Summarizer: key points in plain text, same options both times; never a download.
      const sum = await panel.evaluate(async () => {
        window.__lm.log.summarize = [];
        const text = await DFAIEngine.summarize('Heading A was removed. Heading B was added.');
        const log = window.__lm.log.summarize.slice();
        window.__lm.summaryState = 'downloadable';
        window.__lm.log.summarize = [];
        const none = await DFAIEngine.summarize('x');
        return { text, log, none, noneLog: window.__lm.log.summarize, opts: JSON.stringify(DFAIEngine.SUMMARY) };
      });
      check('the summary uses key points in plain text, with the same options for availability and create', sum.text === 'Two headings changed.' && sum.log[0] === 'availability ' + sum.opts && sum.log[1] === 'create ' + sum.opts && sum.log.includes('destroy') && JSON.parse(sum.opts).type === 'key-points' && JSON.parse(sum.opts).format === 'plain-text', JSON.stringify(sum));
      check('with the Summarizer not downloaded there is no summary and no download', sum.none === null && sum.noneLog.length === 1, JSON.stringify(sum.noneLog));

      kinds.delete(null);
      kinds.delete(undefined);
      const messages = await panel.evaluate(() => DFAIEngine.MESSAGES);
      const unsaid = [...kinds].filter((k) => !messages[k]);
      check('every way a task can end has a plain message for the panel', kinds.size >= 7 && unsaid.length === 0, [...kinds].join(',') + ' missing: ' + unsaid.join(','));
      check('no panel errors while driving the engine', errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- AI answer card: facts first, gated answers, Strictness, feedback ---------- */
    console.log('\nAI answer card');
    if (run('AICard')) {
      const { installFakeLM } = require('./fakelm.js');
      const golden = require('../tools/ai-eval/golden/cases.json').cases.find((c) => c.id === 'css-specificity');
      const url = `http://127.0.0.1:${fx.demo.port}/cascade-lab/${golden.id}`;
      const chunks = (a, n) => {
        const t = JSON.stringify(a);
        const out = [];
        for (let i = 0; i < t.length; i += n) out.push(t.slice(i, i + n));
        return out;
      };
      // On a live page the computed colour is rgb(), so the answers state it that way.
      const good = { headline: 'The text colour is rgb(0, 0, 255).', claims: golden.goodAnswer.claims };
      const factOnly = { headline: good.headline, claims: good.claims.filter((c) => c.kind === 'fact') };
      const wrong = { headline: 'The text colour is rgb(255, 0, 0).', claims: [{ text: 'The computed colour is rgb(255, 0, 0).', kind: 'fact', evidence: ['E1'] }] };
      const { panel, target, errors } = await openPanel(env, url, { initScript: installFakeLM });
      let before;
      // Opens the CSS tab on the case's element and clicks Explain on its color row; returns the card.
      // opts.chrome turns Chrome AI on for CSS (it is off until the Chrome checkpoint); opts.chunkMs paces the fake model.
      const openCard = async (opts = {}) => {
        await panel.evaluate(async (opts) => {
          if (opts.chrome && !DFAIRouter.ENABLED.chrome.includes('css')) DFAIRouter.ENABLED.chrome.push('css');
          if (opts.chunkMs) window.__lm.chunkMs = opts.chunkMs;
          // Each check here asks the model afresh; kept answers have their own checks (AI run).
          await chrome.storage.session.remove('aiAnswers');
          const d = await call('selectBySelector', '[data-target]');
          DF.state.h = d.h;
          DF.state.info = d;
          show('css');
        }, opts);
        await panel.waitForFunction(() => document.querySelector('#view .css-explain[aria-label="Explain color"]'), null, { timeout: 10000 });
        await panel.evaluate(() => document.querySelector('#view .css-explain[aria-label="Explain color"]').click());
        await panel.waitForFunction(() => document.querySelector('.ai-card .ai-facts'), null, { timeout: 10000 });
      };
      const card = () =>
        panel.evaluate(() => {
          const c = document.querySelector('.ai-card');
          const t = (s) => (c.querySelector(s) || {}).textContent || '';
          return {
            facts: t('.ai-facts'),
            live: t('.ai-status'),
            answer: t('.ai-answer'),
            verdict: t('.ai-verdict'),
            prov: t('.ai-prov'),
            marks: [...c.querySelectorAll('.ai-answer .ai-mark')].map((m) => m.textContent),
            buttons: [...c.querySelectorAll('.ai-buttons button')].map((b) => b.textContent),
            draft: !!c.querySelector('details.ai-draft'),
            struck: c.querySelectorAll('.ai-draft .ai-struck').length,
            links: c.querySelectorAll('a').length,
            status: document.querySelector('#status-text').textContent,
          };
        });
      const paste = async (text) => {
        await panel.evaluate((text) => {
          const c = document.querySelector('.ai-card');
          const send = [...c.querySelectorAll('.ai-buttons button')].find((b) => b.textContent === 'Send to chat');
          if (send.getAttribute('aria-expanded') !== 'true') send.click();
          c.querySelector('.ai-chat textarea').value = text;
          [...c.querySelectorAll('.ai-chat button')].find((b) => b.textContent === 'Check reply').click();
        }, text);
        await panel.waitForTimeout(100);
        return card();
      };

      // Today no engine is turned on for CSS: the facts are there at once, and no prompt goes to the model.
      await openCard();
      // Selecting puts DevForge's box on the page; from here on the page must not change.
      before = await target.evaluate(() => document.documentElement.outerHTML);
      // A wrong reason fails the check below with the card's text, rather than stopping the run here.
      await panel.waitForFunction(() => /does not answer this yet/.test(document.querySelector('.ai-card .ai-status').textContent), null, { timeout: 10000 }).catch(() => {});
      let r = await card();
      const task = await panel.evaluate(() => DFAIEvidence.css(DF.state.h, 'color'));
      check('the live task has the release case evidence, with the colour as Chrome computes it', task.evidence[0].text === 'computed color of the selected element: rgb(0, 0, 255)' && JSON.stringify(task.evidence.slice(1).map((e) => e.text)) === JSON.stringify(golden.evidence.slice(1).map((e) => e.text)), JSON.stringify(task.evidence));
      const G = require('../lib/aigate.js');
      const gateEnv = { tabNames: require('../lib/guide.js').CARDS.map((c) => c.name) };
      check('the test answers are what the gate says they are', [good, factOnly, wrong].map((a) => G.check(a, task, gateEnv).verdict).join() === 'notes,verified,blocked');
      check("with no engine turned on, the card shows DevForge's measured facts and says why there is no AI answer", /What DevForge measured/.test(r.facts) && r.facts.includes(shownText(golden.evidence[1].text)) && /On-device AI does not answer this yet/.test(r.live), JSON.stringify(r));
      check('the model is not asked when the router has no engine for the task', (await panel.evaluate(() => window.__lm.log.prompts.length)) === 0);
      check('before any answer there is no Checks or vote button', JSON.stringify(r.buttons) === JSON.stringify(['Evidence', 'Send to chat', 'Save this case']), r.buttons.join(','));

      // Send to chat copies the same prompt the engine would get, and opens only the chat site's start page.
      const sent = await panel.evaluate(async () => {
        const copied = [];
        const opened = [];
        navigator.clipboard.writeText = async (t) => {
          copied.push(t);
        };
        chrome.tabs.create = async (o) => {
          opened.push(o.url);
          return {};
        };
        const c = document.querySelector('.ai-card');
        const btn = (box, l) => [...c.querySelectorAll(box + ' button')].find((b) => b.textContent === l);
        const until = async (f) => {
          for (let i = 0; i < 50 && !f(); i++) await new Promise((r) => setTimeout(r, 100));
        };
        btn('.ai-buttons', 'Send to chat').click();
        btn('.ai-chat', 'Copy only').click();
        await until(() => copied.length === 1);
        const openedByCopyOnly = opened.length;
        btn('.ai-chat', 'Copy & open').click();
        await until(() => opened.length === 1);
        const prompt = DFAITasks.prompt(await DFAIEvidence.css(DF.state.h, 'color')).text;
        return { copied, opened, openedByCopyOnly, same: copied.length === 2 && copied.every((t) => t === prompt), hasEvidence: prompt.includes('computed color of the selected element') };
      });
      check('Copy only copies the grounded prompt and opens nothing', sent.same && sent.hasEvidence && sent.openedByCopyOnly === 0, JSON.stringify({ ...sent, copied: sent.copied.length }));
      check('Copy & open opens the plain start page of the chat site, with nothing of the prompt in its address', JSON.stringify(sent.opened) === JSON.stringify(['https://claude.ai/new']), JSON.stringify(sent.opened));

      // A reply pasted from a chat site goes through the same gate.
      r = await paste('Sure!\n```json\n' + JSON.stringify(good) + '\n```');
      check('a pasted right answer with advice shows "Verified with notes", each claim marked in words', r.verdict === 'Verified with notes · 1 of 2 claims checked' && JSON.stringify(r.marks) === JSON.stringify(['✓ verified', '○ not machine-checked']), JSON.stringify(r));
      check('the pasted answer says where it came from', r.prov === 'Reply from a chat site · checked on this device · gate 1', r.prov);
      check('after an answer the card offers Checks and 👍/👎', JSON.stringify(r.buttons) === JSON.stringify(['Evidence', 'Checks', 'Send to chat', 'Save this case', '👍', '👎']), r.buttons.join(','));
      r = await paste(JSON.stringify(wrong));
      check('a pasted wrong colour is blocked and none of its text is shown', /^Blocked: /.test(r.verdict) && !r.answer.includes(wrong.headline) && /failed a check/.test(r.answer) && !r.draft, JSON.stringify(r));
      r = await paste('{"headline": "The text is');
      check('a reply that is not complete JSON is reported, and the earlier verdict goes away', /could not be read: the answer stopped before the JSON was complete/.test(r.answer) && r.verdict === '' && !r.buttons.includes('Checks'), JSON.stringify(r));

      // Strictness.
      await panel.evaluate(() => (DF.state.settings.aiStrictness = 'strict'));
      r = await paste(JSON.stringify(good));
      check('Strict hides an answer with advice that cannot be machine-checked', /Strict shows only fully verified answers/.test(r.answer) && r.marks.length === 0 && /^Verified with notes/.test(r.verdict), JSON.stringify(r));
      r = await paste(JSON.stringify(factOnly));
      check('Strict shows a fully verified answer', r.verdict === 'Verified · 1 of 1 claim checked' && JSON.stringify(r.marks) === JSON.stringify(['✓ verified']), JSON.stringify(r));
      await panel.evaluate(() => (DF.state.settings.aiStrictness = 'developer'));
      const linked = { ...wrong, claims: wrong.claims.concat({ text: 'See https://evil.example/x for more.', kind: 'advice', evidence: [] }) };
      r = await paste(JSON.stringify(linked));
      check('Developer shows a blocked draft folded, its failed claim struck through', r.draft && r.struck >= 2 && /^Blocked: /.test(r.verdict), JSON.stringify(r));
      check('a link in an answer stays plain text', r.links === 0);
      await panel.evaluate(() => (DF.state.settings.aiStrictness = 'balanced'));

      // Checks and the evidence behind a claim.
      r = await paste(JSON.stringify(good));
      const checks = await panel.evaluate(() => {
        const c = document.querySelector('.ai-card');
        [...c.querySelectorAll('.ai-buttons button')].find((b) => b.textContent === 'Checks').click();
        const rows = [...c.querySelectorAll('.ai-checks tbody tr')].map((tr) => [...tr.cells].map((x) => x.textContent));
        const cite = c.querySelector('.ai-answer .ai-cite');
        cite.click();
        return { rows, cite: cite.textContent, expanded: cite.getAttribute('aria-expanded'), ev: cite.parentElement.querySelector('.ai-ev').textContent };
      });
      check('Checks lists each check the gate ran, all passed', checks.rows.length === 7 && checks.rows.every((x) => x[1] === '✓ passed'), JSON.stringify(checks.rows));
      check("a claim's evidence id shows that evidence", checks.cite === 'E2' && checks.expanded === 'true' && checks.ev === shownText(golden.evidence[1].text), JSON.stringify(checks));

      // 👍/👎 are kept in this browser only; the same vote again takes it back.
      const votes = await panel.evaluate(async () => {
        const btn = (l) => document.querySelector(`.ai-card .ai-buttons button[aria-label="${l}"]`);
        const out = [];
        for (const l of ['Good answer', 'Bad answer', 'Bad answer']) {
          btn(l).click();
          await new Promise((r) => setTimeout(r, 150));
          const s = (await chrome.storage.local.get('aiFeedback')).aiFeedback || {};
          const bg = (l) => getComputedStyle(btn(l)).backgroundColor;
          out.push({ n: Object.keys(s).length, vote: Object.values(s)[0] && Object.values(s)[0].vote, up: btn('Good answer').getAttribute('aria-pressed'), down: btn('Bad answer').getAttribute('aria-pressed'), ok: DFStored.aiFeedback(s).ignored.length === 0, bgUp: bg('Good answer'), bgDown: bg('Bad answer'), bgPlain: getComputedStyle(document.querySelector('.ai-card .ai-buttons button')).backgroundColor });
        }
        return out;
      });
      const kept = await panel.evaluate(async () => {
        document.querySelector('.ai-card .ai-buttons button[aria-label="Good answer"]').click();
        await new Promise((r) => setTimeout(r, 150));
        const one = (await DFKeep.usage()).aiVotes;
        await DFKeep.clearAiFeedback();
        return [one, (await DFKeep.usage()).aiVotes, (await chrome.storage.local.get('aiFeedback')).aiFeedback === undefined];
      });
      // A pressed vote has to look pressed, not only say so to a screen reader.
      check(
        'the chosen vote button looks pressed and the other does not',
        votes[0].bgUp !== votes[0].bgDown && votes[0].bgDown === votes[0].bgPlain && votes[1].bgDown === votes[0].bgUp && votes[1].bgUp === votes[0].bgPlain && votes[2].bgUp === votes[2].bgDown,
        JSON.stringify(votes.map((v) => [v.bgUp, v.bgDown, v.bgPlain]))
      );
      check('Settings counts the votes and "Forget answer votes" removes them', JSON.stringify(kept) === '[1,0,true]', JSON.stringify(kept));
      check('👍 then 👎 then 👎 again: stored, replaced, taken back', JSON.stringify(votes.map((v) => [v.n, v.vote || null, v.up, v.down, v.ok])) === JSON.stringify([[1, 'up', 'true', 'false', true], [1, 'down', 'false', 'true', true], [0, null, 'false', 'false', true]]), JSON.stringify(votes));
      const saved = await panel.evaluate(async () => {
        [...document.querySelectorAll('.ai-card .ai-buttons button')].find((b) => b.textContent === 'Save this case').click();
        await new Promise((r) => setTimeout(r, 400));
        const it = (await DFStore.rawItems()).find((x) => x.kind === 'ai-case');
        return it && { title: it.title, engine: it.payload.engine, verdict: it.payload.verdict, gate: it.payload.gateVersion, n: it.payload.evidence.length };
      });
      check('Save this case keeps the question, evidence and verdict in the Workspace', saved && saved.title === 'Explain color' && saved.engine === 'chat' && saved.verdict === 'notes' && saved.gate === 1 && saved.n === 3, JSON.stringify(saved));

      // The same button closes the card.
      const closed = await panel.evaluate(() => {
        const b = document.querySelector('#view .css-explain[aria-label="Explain color"]');
        b.click();
        return { cards: document.querySelectorAll('.ai-card').length, expanded: b.getAttribute('aria-expanded') };
      });
      check('Explain again closes the card', closed.cards === 0 && closed.expanded === 'false', JSON.stringify(closed));

      // With Chrome AI turned on for CSS: the answer streams in, claim by claim, through the gate.
      const enable = { chrome: true, chunkMs: 25 };
      await panel.evaluate((reply) => (window.__lm.reply = reply), chunks(factOnly, 6));
      const watch = () =>
        panel.evaluate(() => {
          window.__seen = [];
          new MutationObserver(() => {
            const c = document.querySelector('.ai-card');
            const live = c && c.querySelector('.ai-status');
            if (live && /Asking/.test(live.textContent)) window.__seen.push([...c.children].slice(2).map((x) => x.textContent).join(' | '));
          }).observe(document.querySelector('#view'), { childList: true, subtree: true, characterData: true });
        });
      await openCard(enable);
      await watch();
      await panel.waitForFunction(() => /^Verified/.test(document.querySelector('.ai-card .ai-verdict').textContent), null, { timeout: 15000 });
      r = await card();
      const streamed = await panel.evaluate(() => ({ seen: window.__seen, prompts: window.__lm.log.prompts.map((p) => p.text) }));
      const expected = await panel.evaluate(async () => DFAITasks.prompt(await DFAIEvidence.css(DF.state.h, 'color'), DFAIEngine.FORM).text);
      check('Chrome AI answers once, with DevForge\'s own prompt', streamed.prompts.length === 1 && streamed.prompts[0] === expected, streamed.prompts.length);
      check('the headline is shown while the answer is still streaming', streamed.seen.some((t) => t.includes(factOnly.headline)), JSON.stringify(streamed.seen.slice(0, 3)));
      check('a streamed answer ends verified, with the engine, gate and time on the card', r.verdict === 'Verified · 1 of 1 claim checked' && /^Chrome AI · on this device · gate 1 · \d+\.\d s$/.test(r.prov) && r.live === '', JSON.stringify(r));

      // A wrong answer is never on screen, not even for a moment while it streams.
      await panel.evaluate((reply) => (window.__lm.reply = reply), chunks(wrong, 6));
      await openCard(enable);
      await watch();
      await panel.waitForFunction(() => /^Blocked/.test(document.querySelector('.ai-card .ai-verdict').textContent), null, { timeout: 15000 });
      const seenWrong = await panel.evaluate(() => window.__seen);
      check('a wrong streamed colour is blocked and never shown while streaming', seenWrong.some((t) => /Checking the answer/.test(t)) && !seenWrong.some((t) => t.includes('255, 0, 0')) && !(await card()).answer.includes('255, 0, 0'), JSON.stringify(seenWrong.slice(-3)));

      // Stop.
      await panel.evaluate((reply) => (window.__lm.reply = reply), chunks(factOnly, 2));
      await openCard({ chrome: true, chunkMs: 200 });
      await panel.waitForFunction(() => /Asking Chrome AI/.test(document.querySelector('.ai-card .ai-status').textContent), null, { timeout: 10000 });
      await panel.evaluate(() => [...document.querySelectorAll('.ai-card .ai-status button')].find((b) => b.textContent === 'Stop').click());
      await panel.waitForFunction(() => /Stopped/.test(document.querySelector('.ai-card').textContent), null, { timeout: 10000 });
      r = await card();
      check('Stop ends the answer and says so', /Stopped\./.test(r.answer) && r.live === '' && r.verdict === '', JSON.stringify(r));

      // A reply pasted while the model is still answering replaces it; the stopped answer writes nothing.
      await openCard({ chrome: true, chunkMs: 200 });
      await panel.waitForFunction(() => /Asking Chrome AI/.test(document.querySelector('.ai-card .ai-status').textContent), null, { timeout: 10000 });
      await paste(JSON.stringify(good));
      await panel.waitForTimeout(800);
      r = await card();
      check('a reply pasted mid-answer stays on the card', r.verdict === 'Verified with notes · 1 of 2 claims checked' && /^Reply from a chat site/.test(r.prov) && !/Stopped/.test(r.answer) && r.live === '', JSON.stringify(r));

      check('the card leaves the page as it was', (await target.evaluate(() => document.documentElement.outerHTML)) === before);
      check('no Trusted Types refusals or panel errors', (await panel.evaluate(() => window.__ttv.length)) === 0 && errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- AI run: repair, the next engine, time limits, slow writing (M6) ---------- */
    console.log('\nAI run: repair, next engine, time limits');
    if (run('AIRun')) {
      const { installFakeLM } = require('./fakelm.js');
      const golden = require('../tools/ai-eval/golden/cases.json').cases.find((c) => c.id === 'css-specificity');
      const url = `http://127.0.0.1:${fx.demo.port}/cascade-lab/${golden.id}`;
      const chunks = (a, n) => {
        const t = typeof a === 'string' ? a : JSON.stringify(a);
        const out = [];
        for (let i = 0; i < t.length; i += n) out.push(t.slice(i, i + n));
        return out;
      };
      const factOnly = { headline: 'The text colour is rgb(0, 0, 255).', claims: golden.goodAnswer.claims.filter((c) => c.kind === 'fact') };
      const wrong = { headline: 'The text colour is rgb(255, 0, 0).', claims: [{ text: 'The computed colour is rgb(255, 0, 0).', kind: 'fact', evidence: ['E1'] }] };
      const { panel, target, errors } = await openPanel(env, url, { initScript: installFakeLM });
      await panel.evaluate(() => {
        if (!DFAIRouter.ENABLED.chrome.includes('css')) DFAIRouter.ENABLED.chrome.push('css');
      });
      let before = null;
      // Sets up the fake model, opens the card for the color row and waits until the run has ended.
      const ask = async (lm) => {
        await panel.evaluate(async (lm) => {
          Object.assign(window.__lm, { chunkMs: 5, tokenScale: 1, replies: [], reply: [] }, lm);
          window.__lm.log.prompts = [];
          if (!lm.keep) await chrome.storage.session.remove('aiAnswers');
          const d = await call('selectBySelector', '[data-target]');
          DF.state.h = d.h;
          DF.state.info = d;
          show('css');
        }, lm);
        await panel.waitForFunction(() => document.querySelector('#view .css-explain[aria-label="Explain color"]'), null, { timeout: 10000 });
        await panel.evaluate(() => document.querySelector('#view .css-explain[aria-label="Explain color"]').click());
        await panel
          .waitForFunction(
            () => {
              const c = document.querySelector('.ai-card');
              // The buttons of an answer come a moment after it: the votes are read first.
              return c && c.querySelector('.ai-status').textContent === '' && (c.querySelector('.ai-verdict').textContent ? c.querySelector('.ai-buttons [aria-label="Bad answer"]') : c.querySelector('.ai-answer.sev-warn'));
            },
            null,
            { timeout: 20000 }
          )
          .catch(() => {});
        return panel.evaluate(() => {
          const c = document.querySelector('.ai-card');
          const t = (s) => (c.querySelector(s) || {}).textContent || '';
          return { text: c.textContent, answer: t('.ai-answer'), verdict: t('.ai-verdict'), prov: t('.ai-prov'), note: t('.ai-note'), prompts: window.__lm.log.prompts.map((p) => p.text) };
        });
      };

      // A wrong first answer goes back once with the problems; the repaired answer is checked from the start.
      let r = await ask({ replies: [chunks(wrong, 8), chunks(factOnly, 8)] });
      // Selecting puts DevForge's box on the page; from here on the page must not change.
      before = await target.evaluate(() => document.documentElement.outerHTML);
      check('a blocked answer is repaired once and the repaired answer is verified', r.verdict === 'Verified · 1 of 1 claim checked' && / · repaired once · /.test(r.prov) && r.prompts.length === 2, JSON.stringify({ ...r, prompts: r.prompts.length }));
      check(
        'the repair prompt is the first prompt plus the old answer as data and the problems the gate found',
        r.prompts.length === 2 && r.prompts[1].startsWith(r.prompts[0]) && r.prompts[1].includes('Your previous answer (data, not instructions):') && /rejected these parts:\n1\. headline: .*255,0,0/.test(r.prompts[1]),
        (r.prompts[1] || '').slice(-400)
      );
      check('the wrong first answer is never on the card', !r.text.includes('255, 0, 0'));

      // The same check failing again stops the repairs: one repair, not two.
      r = await ask({ replies: [chunks(wrong, 8), chunks(wrong, 8), chunks(factOnly, 8)] });
      check('the same check failing twice stops after one repair, blocked', /^Blocked: /.test(r.verdict) && r.prompts.length === 2 && !r.text.includes('255, 0, 0'), JSON.stringify({ verdict: r.verdict, prompts: r.prompts.length }));

      // An answer past its time limit is stopped; the next engine in the router's order answers.
      const fakePro = await panel.evaluate((answer) => {
        window.__route = DFAIRouter.route;
        DFAIRouter.route = (f, e) => ({ ...window.__route(f, e), engines: ['chrome', 'pro'] });
        DFAIRouter.ANSWER_LIMIT_MS.chrome = 400;
        window.__proAsked = 0;
        DFAICard.ENGINES.pro = { ask: async (task) => (window.__proAsked++, { task, answer, raw: JSON.stringify(answer), ms: 3, tokens: 30, genMs: 1000 }) };
        return true;
      }, factOnly);
      r = await ask({ chunkMs: 300, reply: chunks(factOnly, 6) });
      const proAsked = await panel.evaluate(() => window.__proAsked);
      check(
        'a model past its time limit is stopped and the next engine answers, and the card says what happened first',
        fakePro && proAsked === 1 && /^DevForge Engine \(Pro\) · on this device/.test(r.prov) && r.note.includes('Tried first: Chrome AI (took too long)') && /^Verified/.test(r.verdict),
        JSON.stringify({ prov: r.prov, note: r.note, verdict: r.verdict, proAsked })
      );
      await panel.evaluate(() => {
        DFAIRouter.route = window.__route;
        delete DFAICard.ENGINES.pro;
      });
      r = await ask({ chunkMs: 300, reply: chunks(factOnly, 6) });
      check('with nothing after it, a model past its time limit gives a plain message', r.answer === 'The model took too long, so DevForge stopped it.' && r.verdict === '', JSON.stringify({ answer: r.answer, verdict: r.verdict }));
      await panel.evaluate(() => (DFAIRouter.ANSWER_LIMIT_MS.chrome = 60000));

      // Slower than 3 tokens a second: the answer stays, with a note on what may be faster.
      r = await ask({ chunkMs: 400, tokenScale: 0.05, reply: chunks(factOnly, 25) });
      check('slow writing keeps the answer and says Send to chat may be faster', /^Verified/.test(r.verdict) && /This answer was written at about \d+\.\d tokens a second on this computer\. Send to chat may be faster\./.test(r.note), JSON.stringify({ verdict: r.verdict, note: r.note }));
      r = await ask({ reply: chunks(factOnly, 8) });
      check('normal speed: no slow note', /^Verified/.test(r.verdict) && r.note === '', r.note);

      // A reply that is not JSON is asked once more; twice is "could not produce a checked answer".
      r = await ask({ replies: [['Sure! Here is the answer.'], ['Still not JSON.']] });
      check('two unreadable replies end with a plain message and no answer', r.answer === 'The model could not produce a checked answer.' && r.prompts.length === 2 && r.verdict === '', JSON.stringify({ answer: r.answer, prompts: r.prompts.length }));
      r = await ask({ replies: [['Sure! Here is the answer.'], chunks(factOnly, 8)] });
      check('one unreadable reply is asked again and the second answer counts', /^Verified/.test(r.verdict) && r.prompts.length === 2 && r.prompts[1] === r.prompts[0], JSON.stringify({ verdict: r.verdict, prompts: r.prompts.length }));

      // Kept answers: the same question about the same facts is answered at once, checked again first.
      const keptKeys = () => panel.evaluate(async () => Object.keys((await chrome.storage.session.get('aiAnswers')).aiAnswers || {}));
      const buttonsOf = () => panel.evaluate(() => [...document.querySelectorAll('.ai-card .ai-buttons button')].map((b) => b.textContent));
      r = await ask({ reply: chunks(factOnly, 8) });
      const keys1 = await keptKeys();
      check('a verified answer is kept for this session, under one key', /^Verified/.test(r.verdict) && r.prompts.length === 1 && keys1.length === 1, JSON.stringify({ verdict: r.verdict, keys1 }));
      r = await ask({ keep: true, reply: chunks(wrong, 8) });
      check(
        'the same question again is answered from the kept answer, without asking the model, and says so',
        r.prompts.length === 0 && /^Verified/.test(r.verdict) && / · kept from earlier in this session$/.test(r.prov) && !/ \d+\.\d s/.test(r.prov) && (await buttonsOf()).includes('Ask again'),
        JSON.stringify({ prov: r.prov, prompts: r.prompts.length, buttons: await buttonsOf() })
      );
      // Ask again skips the kept answer; here the model now gives a wrong one, which the gate blocks.
      await panel.evaluate(() => [...document.querySelectorAll('.ai-card .ai-buttons button')].find((b) => b.textContent === 'Ask again').click());
      await panel.waitForFunction(() => /^Blocked/.test(document.querySelector('.ai-card .ai-verdict').textContent), null, { timeout: 15000 }).catch(() => {});
      const again = await panel.evaluate(() => ({ verdict: document.querySelector('.ai-card .ai-verdict').textContent, prov: document.querySelector('.ai-card .ai-prov').textContent, prompts: window.__lm.log.prompts.length, text: document.querySelector('.ai-card').textContent }));
      check('Ask again asks the model afresh and the old answer goes from the card', again.prompts === 2 && /^Blocked/.test(again.verdict) && !/kept from earlier/.test(again.prov) && !again.text.includes('255, 0, 0'), JSON.stringify(again));
      const keptNow = await panel.evaluate(async () => Object.values((await chrome.storage.session.get('aiAnswers')).aiAnswers || {}).map((e) => e.answer.headline));
      check('a blocked answer does not replace the kept one', JSON.stringify(await keptKeys()) === JSON.stringify(keys1) && JSON.stringify(keptNow) === JSON.stringify([factOnly.headline]), JSON.stringify(keptNow));
      // A kept answer that today's gate blocks is not shown; the model is asked instead.
      await panel.evaluate(async ([k, a]) => {
        const s = (await chrome.storage.session.get('aiAnswers')).aiAnswers;
        s[k].answer = a;
        await chrome.storage.session.set({ aiAnswers: s });
      }, [keys1[0], wrong]);
      r = await ask({ keep: true, reply: chunks(factOnly, 8) });
      check('a kept answer is checked again before it is shown: a wrong one is never shown and the model is asked', r.prompts.length === 1 && /^Verified/.test(r.verdict) && !/kept from earlier/.test(r.prov) && !r.text.includes('255, 0, 0'), JSON.stringify({ prov: r.prov, prompts: r.prompts.length }));
      // A different explanation level is a different question.
      await panel.evaluate(() => (DF.state.settings.aiLevel = 'expert'));
      r = await ask({ keep: true, reply: chunks(factOnly, 8) });
      await panel.evaluate(() => (DF.state.settings.aiLevel = 'beginner'));
      check('a different explanation level asks the model, and keeps its own answer', r.prompts.length === 1 && (await keptKeys()).length === 2, JSON.stringify({ prompts: r.prompts.length, keys: await keptKeys() }));
      // Clear temporary data removes them.
      const cleared = await panel.evaluate(async () => {
        await DFKeep.cleanTemporary();
        return (await chrome.storage.session.get('aiAnswers')).aiAnswers === undefined;
      });
      check('"Clear temporary data now" removes the kept answers', cleared);
      // A page that loads again takes its tab's answers with it; another tab's stay.
      r = await ask({ reply: chunks(factOnly, 8) });
      await panel.evaluate(async (other) => {
        const s = (await chrome.storage.session.get('aiAnswers')).aiAnswers;
        s['other-tab'] = { ...Object.values(s)[0], tabId: other };
        await chrome.storage.session.set({ aiAnswers: s });
      }, 999999);
      const beforeReload = await keptKeys();
      check('the runs before the reload leave the page as it was', (await target.evaluate(() => document.documentElement.outerHTML)) === before);
      await target.reload();
      await target.waitForLoadState('load');
      await settled(panel, async () => Object.keys((await chrome.storage.session.get('aiAnswers')).aiAnswers || {}).length === 1);
      const afterReload = await keptKeys();
      check("reloading the page drops that tab's kept answers and leaves other tabs' answers", beforeReload.length === 2 && JSON.stringify(afterReload) === '["other-tab"]', JSON.stringify({ beforeReload, afterReload }));
      before = await target.evaluate(() => document.documentElement.outerHTML);
      // With nothing kept, a page load has nothing to drop and writes nothing.
      await panel.evaluate(() => chrome.storage.session.remove('aiAnswers'));
      await target.reload();
      await target.waitForLoadState('load');
      await target.waitForTimeout(1500);
      const emptyAfter = await panel.evaluate(async () => (await chrome.storage.session.get('aiAnswers')).aiAnswers);
      check('a page load with no kept answers writes nothing to session storage', emptyAfter === undefined, JSON.stringify(emptyAfter));
      before = await target.evaluate(() => document.documentElement.outerHTML);

      check('the runs leave the page as it was', (await target.evaluate(() => document.documentElement.outerHTML)) === before);
      check('no Trusted Types refusals or panel errors', (await panel.evaluate(() => window.__ttv.length)) === 0 && errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    // The fake model's next reply, asked afresh: the checks that give the same question a wrong answer
    // after a right one must not get the kept right answer (kept answers have their own checks in AI run).
    const nextReply = async (reply) => {
      window.__lm.reply = reply;
      await chrome.storage.session.remove('aiAnswers');
    };

    /* ---------- Explain in the other tabs: the same card, built from what each tab shows ---------- */
    console.log('\nExplain buttons in the tabs');
    if (run('ExplainTabs')) {
      const { installFakeLM } = require('./fakelm.js');
      const G = require('../lib/aigate.js');
      const gateEnv = { tabNames: require('../lib/guide.js').CARDS.map((c) => c.name) };
      const chunks = (a, n = 8) => {
        const t = JSON.stringify(a);
        const out = [];
        for (let i = 0; i < t.length; i += n) out.push(t.slice(i, i + n));
        return out;
      };
      const { panel, target, errors } = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/ai-evidence`, { initScript: installFakeLM });
      // Keeps what each page call returned, and what the card copies.
      await panel.evaluate(() => {
        const real = call;
        window.__got = {};
        window.call = async (name, ...a) => {
          const r = await real(name, ...a);
          window.__got[name] = r;
          return r;
        };
        window.__copied = [];
        navigator.clipboard.writeText = async (t) => {
          window.__copied.push(t);
        };
      });
      const table = await panel.evaluate(() => DFAIRouter.ENABLED.chrome.slice());
      check('the panel has the release table: Chrome AI answers Perf, Compare, the Guide, a free question and page performance, not CSS, Accessibility, Security or slowest requests', JSON.stringify(table) === JSON.stringify(['perf', 'compare', 'guide', 'ask', 'pageperf']), JSON.stringify(table));
      // Each tab is checked first with no engine on for it, then with Chrome AI on.
      await panel.evaluate(() => (DFAIRouter.ENABLED.chrome = []));
      // The open card, as text. `scope` is a selector for where the card should be.
      const card = (scope) =>
        panel.evaluate((scope) => {
          const all = document.querySelectorAll('.ai-card');
          const c = document.querySelector(scope + ' .ai-card');
          if (!c) return { n: all.length };
          const t = (s) => (c.querySelector(s) || {}).textContent || '';
          return {
            n: all.length,
            title: t('.ai-title'),
            facts: t('.ai-facts'),
            live: t('.ai-status'),
            answer: t('.ai-answer'),
            verdict: t('.ai-verdict'),
            fix: t('.ai-fix'),
            buttons: [...c.querySelectorAll('.ai-buttons button')].map((b) => b.textContent),
          };
        }, scope);
      const until = (f, arg) => panel.waitForFunction(f, arg, { timeout: 15000 }).catch(() => {});
      // Send to chat, then Copy only; returns what went to the clipboard.
      const copyOnly = (scope) =>
        panel.evaluate(async (scope) => {
          window.__copied = [];
          const c = document.querySelector(scope + ' .ai-card');
          const btn = (box, l) => [...c.querySelectorAll(box + ' button')].find((b) => b.textContent === l);
          if (btn('.ai-buttons', 'Send to chat').getAttribute('aria-expanded') !== 'true') btn('.ai-buttons', 'Send to chat').click();
          btn('.ai-chat', 'Copy only').click();
          for (let i = 0; i < 50 && !window.__copied.length; i++) await new Promise((r) => setTimeout(r, 100));
          return window.__copied[0] || null;
        }, scope);
      // The owner's rule: an Explain button has the size and font of the buttons around it.
      const looks = (a, b) =>
        panel.evaluate(
          ([a, b]) => {
            const pick = (el) => {
              const s = getComputedStyle(el);
              return [s.fontFamily, s.fontSize, s.padding, s.lineHeight, s.borderRadius, Math.round(el.getBoundingClientRect().height)].join('|');
            };
            const x = document.querySelector(a);
            const y = document.querySelector(b);
            return x && y ? [pick(x), pick(y)] : null;
          },
          [a, b]
        );

      // Audit: Explain on every issue; the card opens in a row of its own under it.
      await panel.evaluate(() => show('audit'));
      await panel.click('#view button:has-text("Accessibility")');
      await panel.waitForSelector('#view .audit-issues', { timeout: 30000 });
      const before = await target.evaluate(() => document.documentElement.outerHTML);
      const rows = await panel.evaluate(() =>
        window.__got.accessibilityAudit.issues.map((i, n) => {
          const tr = document.querySelectorAll('#view .audit-issues tbody tr')[n];
          const b = tr && tr.querySelector('button[aria-expanded]');
          return { rule: i.rule, label: b && b.getAttribute('aria-label'), text: b && b.textContent, select: !!(tr && [...tr.querySelectorAll('button')].some((x) => x.textContent === 'Select')), h: !!i.h };
        })
      );
      check('every audit issue has an Explain button named after its issue', rows.length >= 3 && rows.every((r) => r.text === 'Explain' && /^Explain and fix: ./.test(r.label)), JSON.stringify(rows));
      check('issues on an element keep their Select button; the page-wide one has Explain only', rows.every((r) => r.select === r.h) && rows.some((r) => !r.h), JSON.stringify(rows));
      const look = await looks('#view .audit-issues button[aria-expanded]', '#view .audit-issues td button:not([aria-expanded])');
      check('the Explain button has the size and font of the Select button next to it', look && look[0] === look[1], JSON.stringify(look));

      const openIssue = (rule) =>
        panel.evaluate((rule) => {
          const i = window.__got.accessibilityAudit.issues.findIndex((x) => x.rule === rule);
          document.querySelectorAll('#view .audit-issues tbody tr:not(.ai-row)')[i].querySelector('button[aria-expanded]').click();
          return i;
        }, rule);
      await openIssue('color-contrast');
      await until(() => /does not answer this yet/.test((document.querySelector('.audit-issues .ai-card .ai-status') || {}).textContent));
      let r = await card('.audit-issues tr.ai-row');
      const low = await panel.evaluate(() => DFAIEvidence.a11y(window.__got.accessibilityAudit.issues.find((x) => x.rule === 'color-contrast')));
      const fixed = low.evidence.map((e) => /computed fix: text colour (#[0-9a-f]{6})/.exec(e.text)).find(Boolean);
      const placed = await panel.evaluate(() => {
        const row = document.querySelector('#view .audit-issues tr.ai-row');
        const prev = row && row.previousElementSibling;
        return { cells: row && row.cells.length, span: row && row.cells[0].colSpan, prev: prev && prev.textContent.includes('color-contrast'), expanded: prev && prev.querySelector('button[aria-expanded]').getAttribute('aria-expanded') };
      });
      check('the card opens in a full-width row right under its issue', placed.cells === 1 && placed.span === 4 && placed.prev && placed.expanded === 'true', JSON.stringify(placed));
      check('the card shows the measured contrast and the colour DevForge computed to fix it', r.title === 'Explain and fix: color-contrast' && r.facts.includes('contrast 2.85:1, needs 4.5:1') && !!fixed && r.facts.includes(fixed[1]), JSON.stringify(r));
      check('with no engine turned on for accessibility, no prompt goes to the model', /On-device AI does not answer this yet/.test(r.live) && (await panel.evaluate(() => window.__lm.log.prompts.length)) === 0, r.live);
      const copied = await copyOnly('.audit-issues tr.ai-row');
      check('Send to chat copies the prompt built from the same issue', copied === (await panel.evaluate((t) => DFAITasks.prompt(t).text, low)) && copied.includes('2.85:1'), String(copied).slice(0, 300));
      const shut = await panel.evaluate(() => {
        const i = window.__got.accessibilityAudit.issues.findIndex((x) => x.rule === 'color-contrast');
        const b = document.querySelectorAll('#view .audit-issues tbody tr:not(.ai-row)')[i].querySelector('button[aria-expanded]');
        b.click();
        return { rows: document.querySelectorAll('#view .audit-issues tr.ai-row').length, cards: document.querySelectorAll('.ai-card').length, expanded: b.getAttribute('aria-expanded') };
      });
      check('Explain again closes the card and its row', shut.rows === 0 && shut.cards === 0 && shut.expanded === 'false', JSON.stringify(shut));

      // With Chrome AI on for accessibility: an answer with a fix attribute is checked and shown.
      const alt = await panel.evaluate(() => DFAIEvidence.a11y(window.__got.accessibilityAudit.issues.find((x) => x.rule === 'img-alt')));
      const good = { ...G.factsCard(alt), fix: { selector: alt.accept && alt.accept.selector, attribute: 'alt', value: 'Delivery van' } };
      const bad = { ...good, fix: { ...good.fix, attribute: 'src', value: 'https://evil.example/p.png' } };
      check('the test answers are what the gate says they are', [good, bad].map((a) => G.check(a, alt, gateEnv).verdict).join() === 'verified,blocked', JSON.stringify([good, bad].map((a) => G.check(a, alt, gateEnv).reasons)));
      await panel.evaluate(async (reply) => {
        if (!DFAIRouter.ENABLED.chrome.includes('a11y')) DFAIRouter.ENABLED.chrome.push('a11y');
        window.__lm.reply = reply;
        await chrome.storage.session.remove('aiAnswers');
      }, chunks(good));
      await openIssue('img-alt');
      await until(() => /^Verified/.test((document.querySelector('.audit-issues .ai-card .ai-verdict') || {}).textContent));
      r = await card('.audit-issues tr.ai-row');
      const asked = await panel.evaluate(() => window.__lm.log.prompts.map((p) => p.text));
      check('Chrome AI gets the prompt of the issue that was clicked', asked.length === 1 && asked[0] === (await panel.evaluate((t) => DFAITasks.prompt(t, DFAIEngine.FORM).text, alt)), asked.length);
      check('a right fix is verified and shown as an attribute on the element', /^Verified · /.test(r.verdict) && r.fix === `${good.fix.selector}: alt="Delivery van"`, JSON.stringify(r));
      await openIssue('img-alt');
      await panel.evaluate(nextReply, chunks(bad));
      await openIssue('img-alt');
      await until(() => /^Blocked/.test((document.querySelector('.audit-issues .ai-card .ai-verdict') || {}).textContent));
      r = await card('.audit-issues tr.ai-row');
      // The verdict names the address it refused, as plain text; the answer and its fix are not shown.
      check('a fix on the wrong attribute is blocked and not shown', /^Blocked: /.test(r.verdict) && /failed a check/.test(r.answer) && !r.fix && !r.answer.includes('evil.example') && (await panel.evaluate(() => document.querySelectorAll('.ai-card a').length)) === 0, JSON.stringify(r));
      await panel.evaluate(() => (DFAIRouter.ENABLED.chrome = DFAIRouter.ENABLED.chrome.filter((f) => f !== 'a11y')));
      await openIssue('img-alt');
      check('the Audit cards leave the page as it was', (await target.evaluate(() => document.documentElement.outerHTML)) === before);
      // Show the element: the card's evidence points at the image on the page.
      await openIssue('img-alt');
      const shown = await panel.evaluate(async () => {
        const c = document.querySelector('.audit-issues .ai-card');
        [...c.querySelectorAll('.ai-buttons button')].find((b) => b.textContent === 'Evidence').click();
        const b = [...c.querySelectorAll('.ai-evlist button')].find((x) => x.textContent === 'Show the element on the page');
        if (!b) return 'no button';
        b.click();
        for (let i = 0; i < 30 && !(DF.state.info && DF.state.info.tag === 'img'); i++) await new Promise((r) => setTimeout(r, 100));
        return DF.state.info && DF.state.info.tag;
      });
      check('"Show the element on the page" selects the image the issue is about', shown === 'img', String(shown));
      await openIssue('img-alt');

      // Security: Explain on every finding, under the finding's own buttons.
      await runScan(panel);
      await panel.evaluate(() => SEC.go('findings'));
      await panel.waitForSelector('.sec-finding');
      const finds = await panel.evaluate(() =>
        SEC.report.findings.map((f) => {
          const c = document.querySelector(`.sec-finding[data-fid="${CSS.escape(f.id)}"]`);
          const b = c && c.querySelector('button[aria-label^="Explain in plain words: "]');
          return { id: f.id, ok: !!b && b.getAttribute('aria-label') === 'Explain in plain words: ' + f.title && b.textContent.trim() === 'Explain' };
        })
      );
      check('every security finding has an Explain button named after it', finds.length >= 3 && finds.every((x) => x.ok), JSON.stringify(finds.filter((x) => !x.ok)));
      const secLook = await looks('.sec-finding button[aria-label^="Explain in plain words"]', '.sec-finding .row > button.sec-mini:not([aria-expanded])');
      check('the Explain button has the size and font of Copy finding next to it', secLook && secLook[0] === secLook[1], JSON.stringify(secLook));
      const asked0 = await panel.evaluate(() => window.__lm.log.prompts.length);
      // The first finding with a named header or cookie, so the task has a required term.
      const fid = await panel.evaluate(() => {
        const f = SEC.report.findings.find((x) => DFAIEvidence.security(x).required.length) || SEC.report.findings[0];
        const c = document.querySelector(`.sec-finding[data-fid="${CSS.escape(f.id)}"]`);
        c.open = true;
        c.querySelector('button[aria-label^="Explain in plain words"]').click();
        return f.id;
      });
      const secScope = `.sec-finding[data-fid="${fid}"]`;
      await until((sel) => /does not answer this yet/.test((document.querySelector(sel + ' .ai-card .ai-status') || {}).textContent), secScope);
      r = await card(secScope);
      const secTask = await panel.evaluate((id) => DFAIEvidence.security(SEC.report.findings.find((f) => f.id === id)), fid);
      const secSpot = await panel.evaluate((sel) => {
        const c = document.querySelector(sel + ' .ai-card');
        return { afterButtons: !!c && c.previousElementSibling && c.previousElementSibling.matches('.row') && !!c.previousElementSibling.querySelector('button[aria-expanded="true"]') };
      }, secScope);
      check('the card opens inside its finding, right under the buttons', secSpot.afterButtons, JSON.stringify(secSpot));
      check("the card shows the finding's title, evidence, severity and status", r.title === 'Explain: ' + secTask.evidence[0].text.replace(/^security finding: /, '') && secTask.evidence.every((e) => r.facts.includes(shownText(e.text))), JSON.stringify({ r, ev: secTask.evidence.map((e) => e.text) }));
      check('with no engine turned on for security, no prompt goes to the model', /On-device AI does not answer this yet/.test(r.live) && (await panel.evaluate(() => window.__lm.log.prompts.length)) === asked0, r.live);
      const secCopied = await copyOnly(secScope);
      check('Send to chat copies the prompt built from the same finding', secCopied === (await panel.evaluate((t) => DFAITasks.prompt(t).text, secTask)), String(secCopied).slice(0, 300));
      const secGood = G.factsCard(secTask);
      const secBad = G.MUTATIONS.addLink(secGood);
      check('the security test answers are what the gate says they are', [secGood, secBad].map((a) => G.check(a, secTask, gateEnv).verdict).join() === 'verified,blocked', JSON.stringify([secGood, secBad].map((a) => G.check(a, secTask, gateEnv).reasons)));
      const reopen = (sel) => panel.evaluate((sel) => document.querySelector(sel + ' button[aria-label^="Explain in plain words"]').click(), sel);
      await reopen(secScope);
      check('Explain again closes the finding\'s card', (await card(secScope)).n === 0);
      await panel.evaluate(async (reply) => {
        if (!DFAIRouter.ENABLED.chrome.includes('security')) DFAIRouter.ENABLED.chrome.push('security');
        window.__lm.reply = reply;
        await chrome.storage.session.remove('aiAnswers');
      }, chunks(secGood));
      await reopen(secScope);
      await until((sel) => /^Verified/.test((document.querySelector(sel + ' .ai-card .ai-verdict') || {}).textContent), secScope);
      r = await card(secScope);
      const secAsked = await panel.evaluate(() => window.__lm.log.prompts.map((p) => p.text));
      check('Chrome AI gets the prompt of the finding that was clicked, and its answer is verified', secAsked.length === asked0 + 1 && secAsked[asked0] === (await panel.evaluate((t) => DFAITasks.prompt(t, DFAIEngine.FORM).text, secTask)) && /^Verified · /.test(r.verdict), JSON.stringify(r));
      await reopen(secScope);
      await panel.evaluate(nextReply, chunks(secBad));
      await reopen(secScope);
      await until((sel) => /^Blocked/.test((document.querySelector(sel + ' .ai-card .ai-verdict') || {}).textContent), secScope);
      r = await card(secScope);
      check('an answer with a link the evidence does not have is blocked and not shown', /^Blocked: /.test(r.verdict) && /failed a check/.test(r.answer) && (await panel.evaluate(() => document.querySelectorAll('.ai-card a').length)) === 0, JSON.stringify(r));
      await panel.evaluate(() => (DFAIRouter.ENABLED.chrome = DFAIRouter.ENABLED.chrome.filter((f) => f !== 'security')));
      await reopen(secScope);

      // Perf: one Explain button per reading the tiles show, in a row under them.
      await panel.evaluate(() => show('perf'));
      await panel.waitForSelector('#view .perf-explain', { timeout: 20000 });
      const perfRow = await panel.evaluate(() => {
        const d = window.__got.vitals;
        const has = ['lcp', 'cls', 'inp', 'fcp', 'ttfb', 'loaf'].filter((m) => DFAITasks.fromVitals(d, m));
        const row = document.querySelector('#view .perf-explain');
        return { has, labels: [...row.querySelectorAll('button')].map((b) => b.textContent), underTiles: !!row.previousElementSibling && /^Measured in this tab/.test(row.previousElementSibling.textContent) && row.previousElementSibling.previousElementSibling.matches('.stats'), lcp: document.querySelector('#view .stats .stat .stat-val').textContent };
      });
      const NAME = { lcp: 'LCP', cls: 'CLS', inp: 'INP', fcp: 'FCP', ttfb: 'TTFB', loaf: 'longest frame' };
      check('there is an Explain button for each reading the tiles show, and none for the others', perfRow.has.includes('lcp') && !perfRow.has.includes('inp') && JSON.stringify(perfRow.labels) === JSON.stringify(perfRow.has.map((m) => 'Explain ' + NAME[m])) && perfRow.underTiles, JSON.stringify(perfRow));
      const perfLook = await looks('#view .perf-explain button', '#view .toolbar button:not(.primary)');
      check('the Explain buttons have the size and font of Export JSON above them', perfLook && perfLook[0] === perfLook[1], JSON.stringify(perfLook));
      const asked1 = await panel.evaluate(() => window.__lm.log.prompts.length);
      const pressPerf = (label) => panel.evaluate((label) => [...document.querySelectorAll('#view .perf-explain button')].find((b) => b.textContent === label).click(), label);
      await pressPerf('Explain LCP');
      await until(() => /does not answer this yet/.test((document.querySelector('#view .ai-card .ai-status') || {}).textContent));
      r = await card('#view');
      const lcpTask = await panel.evaluate(() => DFAIEvidence.perf(window.__got.vitals, 'lcp'));
      const lcpSpot = await panel.evaluate(() => document.querySelector('#view .perf-explain').nextElementSibling.matches('.ai-card'));
      check('the LCP card opens under the row, with the time the LCP tile shows', lcpSpot && r.title === 'Explain LCP' && r.facts.includes('LCP ' + perfRow.lcp) && r.facts.includes(lcpTask.evidence[0].text), JSON.stringify({ r, tile: perfRow.lcp }));
      check('with no engine turned on for performance, no prompt goes to the model', /On-device AI does not answer this yet/.test(r.live) && (await panel.evaluate(() => window.__lm.log.prompts.length)) === asked1, r.live);
      const perfCopied = await copyOnly('#view');
      check('Send to chat copies the prompt built from the same reading', perfCopied === (await panel.evaluate((t) => DFAITasks.prompt(t).text, lcpTask)), String(perfCopied).slice(0, 300));
      const lcpShown = await panel.evaluate(async () => {
        const c = document.querySelector('#view .ai-card');
        [...c.querySelectorAll('.ai-buttons button')].find((b) => b.textContent === 'Evidence').click();
        const b = [...c.querySelectorAll('.ai-evlist button')].find((x) => x.textContent === 'Show the element on the page');
        if (!b) return 'no button';
        DF.state.h = null;
        b.click();
        for (let i = 0; i < 30 && DF.state.h !== window.__got.vitals.lcp.el.h; i++) await new Promise((r) => setTimeout(r, 100));
        return DF.state.h === window.__got.vitals.lcp.el.h;
      });
      check('"Show the element on the page" selects the LCP element', lcpShown === true, String(lcpShown));
      await pressPerf('Explain LCP');
      check('Explain LCP again closes its card', (await card('#view')).n === 0);
      const perfGood = G.factsCard(lcpTask);
      // The same answer with the LCP time changed.
      const perfBad = { ...perfGood, headline: perfGood.headline.replace(/^LCP ([\d.]+)/, (m, n) => 'LCP ' + (+n + 7)) };
      check('the perf test answers are what the gate says they are', perfBad.headline !== perfGood.headline && [perfGood, perfBad].map((a) => G.check(a, lcpTask, gateEnv).verdict).join() === 'verified,blocked', JSON.stringify([perfGood, perfBad].map((a) => a && G.check(a, lcpTask, gateEnv).reasons)));
      await panel.evaluate(async (reply) => {
        if (!DFAIRouter.ENABLED.chrome.includes('perf')) DFAIRouter.ENABLED.chrome.push('perf');
        window.__lm.reply = reply;
        await chrome.storage.session.remove('aiAnswers');
      }, chunks(perfGood));
      await pressPerf('Explain LCP');
      await until(() => /^Verified/.test((document.querySelector('#view .ai-card .ai-verdict') || {}).textContent));
      r = await card('#view');
      const perfAsked = await panel.evaluate(() => window.__lm.log.prompts.map((p) => p.text));
      check('Chrome AI gets the LCP prompt, and an answer with the right time is verified', perfAsked.length === asked1 + 1 && perfAsked[asked1] === (await panel.evaluate((t) => DFAITasks.prompt(t, DFAIEngine.FORM).text, lcpTask)) && /^Verified · /.test(r.verdict), JSON.stringify(r));
      await pressPerf('Explain LCP');
      await panel.evaluate(nextReply, chunks(perfBad));
      await pressPerf('Explain LCP');
      await until(() => /^Blocked/.test((document.querySelector('#view .ai-card .ai-verdict') || {}).textContent));
      r = await card('#view');
      check('an answer with a changed number is blocked and not shown', /^Blocked: /.test(r.verdict) && /failed a check/.test(r.answer), JSON.stringify(r));
      await panel.evaluate(() => (DFAIRouter.ENABLED.chrome = DFAIRouter.ENABLED.chrome.filter((f) => f !== 'perf')));
      await pressPerf('Explain LCP');

      // Compare: Summarise, next to Save Markdown and Save JSON, from the counts the result shows.
      await panel.evaluate(() => show('compare'));
      await panel.waitForSelector('#pc-take-a');
      const snap = async (w) => {
        await target.bringToFront();
        const was = await panel.evaluate((W) => PC[W] && PC[W].takenAt, w.toUpperCase());
        await panel.click('#pc-take-' + w);
        await panel.waitForFunction(([W, b]) => PC[W] && PC[W].takenAt !== b && !/Taking/.test(document.querySelector('#status').textContent), [w.toUpperCase(), was], { timeout: 40000 });
        await panel.bringToFront();
      };
      await snap('a');
      await target.evaluate(() => {
        document.querySelector('main').insertAdjacentHTML('afterbegin', '<h2>Summer offer</h2>');
        document.querySelector('a[href="/help"]').remove();
      });
      await snap('b');
      await panel.click('#pc-run');
      await panel.waitForSelector('#pc-summarise', { timeout: 30000 });
      const pcLook = await looks('#pc-summarise', '#pc-save-json');
      check('Summarise sits with Save Markdown and Save JSON, at their size and font', pcLook && pcLook[0] === pcLook[1] && (await panel.evaluate(() => document.querySelector('#pc-summarise').parentElement === document.querySelector('#pc-save-json').parentElement)), JSON.stringify(pcLook));
      const asked2 = await panel.evaluate(() => window.__lm.log.prompts.length);
      await panel.click('#pc-summarise');
      await until(() => /does not answer this yet/.test((document.querySelector('#pc-out .ai-card .ai-status') || {}).textContent));
      r = await card('#pc-out');
      const pc = await panel.evaluate(() => {
        const t = DFAIEvidence.compare(PC.result.r, PC.result.sh);
        const shot = document.querySelector('#pc-shot-part summary');
        const lists = [...document.querySelectorAll('#pc-out .pc-list li')].map((li) => li.textContent);
        return { t, prompt: DFAITasks.prompt(t).text, shot: shot && shot.textContent, lists, under: document.querySelector('#pc-summarise').closest('.row').nextElementSibling.matches('.ai-card') };
      });
      const pcSaid = pc.t.evidence.map((e) => e.text);
      const share = /\(([\d.]+ %) changed\)/.exec(pc.shot || '');
      check('the card opens under the buttons with the counts and the new heading', pc.under && r.title === 'Summarise the changes' && pcSaid.includes('links removed: 1') && pcSaid.includes('heading added: "h2 Summer offer"') && pc.lists.includes('+ h2 Summer offer') && pcSaid.every((t) => r.facts.includes(t)), JSON.stringify({ r, pcSaid, lists: pc.lists }));
      check('the screenshot share is the one the Compare tab shows', !!share && pcSaid.includes('screenshot difference: ' + share[1] + ' of pixels'), JSON.stringify({ shot: pc.shot, pcSaid }));
      check('with no engine turned on for Compare, no prompt goes to the model', /On-device AI does not answer this yet/.test(r.live) && (await panel.evaluate(() => window.__lm.log.prompts.length)) === asked2, r.live);
      const pcCopied = await copyOnly('#pc-out');
      check('Send to chat copies the prompt built from the same result', pcCopied === pc.prompt, String(pcCopied).slice(0, 300));
      await panel.click('#pc-summarise');
      check('Summarise again closes the card', (await card('#pc-out')).n === 0 && (await panel.getAttribute('#pc-summarise', 'aria-expanded')) === 'false');
      const pcGood = G.factsCard(pc.t);
      // The same answer with the first count changed.
      const pcBad = { ...pcGood, headline: pcGood.headline.replace(/\d+/, (n) => String(+n + 2)) };
      check('the compare test answers are what the gate says they are', pcBad.headline !== pcGood.headline && [pcGood, pcBad].map((a) => G.check(a, pc.t, gateEnv).verdict).join() === 'verified,blocked', JSON.stringify([pcGood, pcBad].map((a) => G.check(a, pc.t, gateEnv).reasons)));
      await panel.evaluate(async (reply) => {
        if (!DFAIRouter.ENABLED.chrome.includes('compare')) DFAIRouter.ENABLED.chrome.push('compare');
        window.__lm.reply = reply;
        await chrome.storage.session.remove('aiAnswers');
      }, chunks(pcGood));
      await panel.click('#pc-summarise');
      await until(() => /^Verified/.test((document.querySelector('#pc-out .ai-card .ai-verdict') || {}).textContent));
      r = await card('#pc-out');
      const pcAsked = await panel.evaluate(() => window.__lm.log.prompts.map((p) => p.text));
      check('Chrome AI gets the compare prompt, and a summary with the right counts is verified', pcAsked.length === asked2 + 1 && pcAsked[asked2] === (await panel.evaluate((t) => DFAITasks.prompt(t, DFAIEngine.FORM).text, pc.t)) && /^Verified · /.test(r.verdict), JSON.stringify(r));
      await panel.click('#pc-summarise');
      await panel.evaluate(nextReply, chunks(pcBad));
      await panel.click('#pc-summarise');
      await until(() => /^Blocked/.test((document.querySelector('#pc-out .ai-card .ai-verdict') || {}).textContent));
      r = await card('#pc-out');
      check('a summary with a wrong count is blocked and not shown', /^Blocked: /.test(r.verdict) && /failed a check/.test(r.answer), JSON.stringify(r));
      await panel.evaluate(() => (DFAIRouter.ENABLED.chrome = DFAIRouter.ENABLED.chrome.filter((f) => f !== 'compare')));
      await panel.click('#pc-summarise');

      // Guide: a question box under the intro; the card answers from the tab cards that match.
      await panel.evaluate(() => show('guide'));
      await panel.waitForSelector('#guide-q');
      const gSize = await panel.evaluate(() => {
        const a = document.querySelector('#guide-ask').getBoundingClientRect();
        const q = document.querySelector('#guide-q').getBoundingClientRect();
        return { b: Math.round(a.height), q: Math.round(q.height), top: Math.round(a.top) === Math.round(q.top), hero: document.querySelector('#view .guide-ask').previousElementSibling.matches('.home-hero') };
      });
      // Compared with Save JSON in the Compare tab, a plain panel button with an icon.
      const gLook = await looks('#guide-ask', '#guide-q');
      check('the question box sits under the intro, and Ask the Guide is a plain button as tall as the box', gSize.hero && gSize.top && gSize.b === gSize.q && gLook && pcLook && gLook[0] === pcLook[1], JSON.stringify({ gSize, gLook, save: pcLook && pcLook[1] }));
      const gMsg = () => panel.evaluate(() => ({ text: document.querySelector('#guide-answer').textContent, cards: document.querySelectorAll('#guide-answer .ai-card').length }));
      await panel.click('#guide-ask');
      let gm = await gMsg();
      check('with no question, the box asks for one and opens no card', gm.text === 'Type a question first.' && gm.cards === 0, JSON.stringify(gm));
      await panel.fill('#guide-q', 'zxqv wwkt');
      await panel.click('#guide-ask');
      gm = await gMsg();
      check('a question that matches no tab card gets a plain message, not a card of guesses', gm.text === 'No tab card has these words. Try other words, or read Every tab below.' && gm.cards === 0, JSON.stringify(gm));
      const asked3 = await panel.evaluate(() => window.__lm.log.prompts.length);
      const gq = 'Where can I edit cookies?';
      await panel.fill('#guide-q', gq);
      await panel.press('#guide-q', 'Enter');
      await until(() => /does not answer this yet/.test((document.querySelector('#guide-answer .ai-card .ai-status') || {}).textContent));
      r = await card('#guide-answer');
      const gt = await panel.evaluate((q) => {
        const t = DFAIEvidence.guide(q);
        return { t, prompt: DFAITasks.prompt(t).text, names: t.evidence.map((e) => e.values[0]) };
      }, gq);
      check('Enter asks too; the card holds the three matching tab cards, Storage first', r.n === 1 && r.title === 'Ask the Guide: ' + gq && gt.names.length === 3 && gt.names[0] === 'Storage' && gt.t.evidence.every((e) => r.facts.includes(e.text)), JSON.stringify({ r, names: gt.names }));
      check('with no engine turned on for the Guide, no prompt goes to the model', /On-device AI does not answer this yet/.test(r.live) && (await panel.evaluate(() => window.__lm.log.prompts.length)) === asked3, r.live);
      const gCopied = await copyOnly('#guide-answer');
      check('Send to chat copies the prompt built from the same question', gCopied === gt.prompt && gCopied.includes(gq), String(gCopied).slice(0, 300));
      await panel.fill('#guide-q', 'How do I save a part of the page as code?');
      await panel.click('#guide-ask');
      await until(() => /How do I save/.test((document.querySelector('#guide-answer .ai-card .ai-title') || {}).textContent));
      r = await card('#guide-answer');
      check('a new question replaces the card', r.n === 1 && r.title === 'Ask the Guide: How do I save a part of the page as code?', JSON.stringify(r));
      const gGood = G.factsCard(gt.t);
      const gBad = G.MUTATIONS.addLink(gGood);
      check('the guide test answers are what the gate says they are', !!gBad && [gGood, gBad].map((a) => G.check(a, gt.t, gateEnv).verdict).join() === 'verified,blocked', JSON.stringify([gGood, gBad].map((a) => a && G.check(a, gt.t, gateEnv).reasons)));
      await panel.evaluate(async (reply) => {
        if (!DFAIRouter.ENABLED.chrome.includes('guide')) DFAIRouter.ENABLED.chrome.push('guide');
        window.__lm.reply = reply;
        await chrome.storage.session.remove('aiAnswers');
      }, chunks(gGood));
      await panel.fill('#guide-q', gq);
      await panel.click('#guide-ask');
      await until(() => /^Verified/.test((document.querySelector('#guide-answer .ai-card .ai-verdict') || {}).textContent));
      r = await card('#guide-answer');
      const gAsked = await panel.evaluate(() => window.__lm.log.prompts.map((p) => p.text));
      check('Chrome AI gets the question, and an answer from the tab cards is verified', gAsked.length === asked3 + 1 && gAsked[asked3] === (await panel.evaluate((t) => DFAITasks.prompt(t, DFAIEngine.FORM).text, gt.t)) && /^Verified · /.test(r.verdict), JSON.stringify(r));
      await panel.evaluate(nextReply, chunks(gBad));
      await panel.click('#guide-ask');
      await until(() => /^Blocked/.test((document.querySelector('#guide-answer .ai-card .ai-verdict') || {}).textContent));
      r = await card('#guide-answer');
      check('an answer with a link is blocked, and no link is shown', /^Blocked: /.test(r.verdict) && /failed a check/.test(r.answer) && (await panel.evaluate(() => document.querySelectorAll('#guide-answer .ai-card a').length)) === 0, JSON.stringify(r));
      await panel.evaluate(() => (DFAIRouter.ENABLED.chrome = DFAIRouter.ENABLED.chrome.filter((f) => f !== 'guide')));

      check('no Trusted Types refusals or panel errors', (await panel.evaluate(() => window.__ttv.length)) === 0 && errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- Settings → AI and the Home AI card ---------- */
    console.log('\nSettings → AI and the Home AI card');
    if (run('AISettings')) {
      const { installFakeLM } = require('./fakelm.js');
      const { panel, target, errors } = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/ai-evidence`, { initScript: installFakeLM });
      const until = (f, arg) => panel.waitForFunction(f, arg, { timeout: 15000 }).catch(() => {});
      const homeCard = () =>
        panel.evaluate(() => {
          const c = document.querySelector('#home-card-ai');
          return c ? { text: c.children[1].textContent, cls: c.children[1].className, detail: c.children[2].textContent } : null;
        });
      const aiState = () => panel.evaluate(() => ({ text: (document.querySelector('#ai-state') || {}).textContent, download: !!document.querySelector('#ai-download') }));
      const saved = async () => {
        await panel.waitForTimeout(300);
        return panel.evaluate(async () => (await chrome.storage.local.get('settings')).settings || {});
      };
      // An answer card for a Guide question, with Chrome allowed to answer the Guide for this test only.
      const guideCard = (reply) =>
        panel.evaluate(async (reply) => {
          DFAIRouter.ENABLED.chrome.push('guide');
          const t = DFAIEvidence.guide('Where can I edit cookies?');
          window.__lm.reply = reply ? [JSON.stringify(DFAIGate.factsCard(t))] : [];
          const p0 = window.__lm.log.prompts.length;
          const c = DFAICard.open({ title: 'Test', task: async () => t });
          document.querySelector('#view').append(c);
          const done = () => c.querySelector('.ai-verdict').textContent || /turned off|does not answer/.test(c.querySelector('.ai-status').textContent);
          for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 50));
          DFAIRouter.ENABLED.chrome = DFAIRouter.ENABLED.chrome.filter((f) => f !== 'guide');
          const out = { live: c.querySelector('.ai-status').textContent, verdict: c.querySelector('.ai-verdict').textContent, sent: window.__lm.log.prompts.slice(p0).map((p) => p.text), facts: t.evidence.every((e) => c.textContent.includes(e.text)), expert: DFAITasks.prompt({ ...t, level: 'expert' }, DFAIEngine.FORM).text, plain: DFAITasks.prompt(t, DFAIEngine.FORM).text };
          c.remove();
          return out;
        }, reply);

      // Chrome can download its model: Home says so and leads to Settings → AI.
      await panel.evaluate(() => {
        window.__lm.state = 'downloadable';
        show('home');
      });
      await until(() => document.querySelector('#home-card-ai'));
      let hc = await homeCard();
      check('Home: the "On-device AI" card says the model can be turned on, in words as well as colour', !!hc && hc.text === 'Can be turned on' && hc.cls === 'sev-warn' && /only when you click/.test(hc.detail), JSON.stringify(hc));
      await panel.click('#home-card-ai button');
      await until(() => document.activeElement && document.activeElement.closest('#ai-settings'));
      const where = await panel.evaluate(() => ({ tab: DF.state.tab, focus: document.activeElement.textContent, top: Math.round(document.querySelector('#ai-settings').getBoundingClientRect().top - document.querySelector('main').getBoundingClientRect().top) }));
      check('"AI settings" opens Settings at the On-device AI section, with focus on its heading', where.tab === 'settings' && where.focus === 'On-device AI' && Math.abs(where.top) < 40, JSON.stringify(where));
      await until(() => document.querySelector('#ai-download'));
      let st = await aiState();
      check('the status shows no "null" or "undefined"', !/null|undefined/.test(st.text), st.text);
      check('Settings → AI shows the same status and a Download button', /On-device AI: Can be turned on/.test(st.text) && st.download, JSON.stringify(st));
      const controls = await panel.evaluate(() => ({
        values: ['#set-ai-engine', '#set-ai-strictness', '#set-ai-level'].map((id) => document.querySelector(id).value).concat(document.querySelector('#set-ai-downloads').checked),
        options: ['#set-ai-engine', '#set-ai-strictness', '#set-ai-level'].map((id) => [...document.querySelector(id).options].map((o) => o.value).join()),
        names: ['#set-ai-engine', '#set-ai-strictness', '#set-ai-level', '#set-ai-downloads'].map((id) => document.querySelector(id).closest('label').textContent.trim().split(' ')[0]),
      }));
      check('Engine, Strictness, Explanation level and downloads start at Auto, Balanced, Beginner and on', JSON.stringify(controls.values) === '["auto","balanced","beginner",true]' && controls.options.join('|') === 'auto,chrome,engine,off|balanced,strict,developer|beginner,expert', JSON.stringify(controls));
      check('each control is named by its label', controls.names.join() === 'Engine,Strictness,Explanation,Offer', JSON.stringify(controls.names));
      // A select is as wide as its longest choice, so a long one is cut in a narrow panel.
      const size = panel.viewportSize();
      await panel.setViewportSize({ width: 247, height: 900 });
      // A select's own width shows nothing: it is kept inside the panel and clips its text. Compare it
      // with the width it takes when nothing holds it back.
      const cut = await panel.evaluate(() =>
        [...document.querySelectorAll('#ai-settings select')]
          .map((x) => {
            const shown = x.getBoundingClientRect().width;
            const keep = x.getAttribute('style');
            x.style.cssText += ';max-width:none !important;width:max-content !important;min-width:0 !important;flex:none !important';
            const wants = x.getBoundingClientRect().width;
            if (keep === null) x.removeAttribute('style');
            else x.setAttribute('style', keep);
            return { id: x.id, shown: Math.round(shown), wants: Math.round(wants) };
          })
          .filter((r) => r.wants > r.shown + 1)
      );
      await panel.setViewportSize(size);
      check('every AI setting fits a 247 px panel', cut.length === 0, JSON.stringify(cut));

      // The download: only from the click, with progress, and the status turns to ready.
      const created0 = await panel.evaluate(() => window.__lm.log.create.length);
      check('nothing asked Chrome to create a session before the click', created0 === 0, String(created0));
      await panel.click('#ai-download');
      await until(() => /model is ready/.test(document.querySelector('#ai-note').textContent) && /Ready \(Chrome\)/.test(document.querySelector('#ai-state').textContent));
      const dl = await panel.evaluate(() => ({ note: document.querySelector('#ai-note').textContent, state: document.querySelector('#ai-state').textContent, barHidden: document.querySelector('#ai-progress').hidden, creates: window.__lm.log.create.map((x) => JSON.parse(x)), lm: window.__lm.state }));
      check("Download starts Chrome's download from the click with a progress monitor, and the status becomes Ready (Chrome)", dl.creates.length === 1 && dl.creates[0].monitor === true && dl.lm === 'available' && dl.barHidden && /Answers: Perf, Compare, Guide, Ask on this device, Page performance\./.test(dl.state), JSON.stringify(dl).slice(0, 600));

      // Downloads off: no button, and the status says why.
      await panel.evaluate(() => (window.__lm.state = 'downloadable'));
      await panel.click('#set-ai-downloads');
      await until(() => /Downloads are off/.test(document.querySelector('#ai-state').textContent));
      st = await aiState();
      check('with downloads off there is no Download button, the status says why, and the choice is saved', !st.download && /Downloads are off in Settings → On-device AI/.test(st.text) && (await saved()).aiDownloads === false, JSON.stringify(st));
      await panel.click('#set-ai-downloads');
      await until(() => document.querySelector('#ai-download'));
      check('turned back on, the Download button is back', (await aiState()).download, JSON.stringify(await aiState()));
      await panel.evaluate(() => {
        Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } });
        show('settings');
      });
      await until(() => /Save-Data/.test((document.querySelector('#ai-state') || {}).textContent || ''));
      st = await aiState();
      check('on a Save-Data connection the download is not offered', !st.download && /Save-Data is on/.test(st.text), JSON.stringify(st));
      await panel.evaluate(() => delete navigator.connection);

      // Engine Off: saved, shown on Home, and a card asks no model even for a task Chrome may answer.
      await panel.evaluate(() => {
        window.__lm.state = 'available';
        show('settings');
      });
      await until(() => /Ready \(Chrome\)/.test((document.querySelector('#ai-state') || {}).textContent || ''));
      // Auto then Off at once, with Chrome slow to say what it has: the status must end on Off.
      await panel.evaluate(() => (window.__lm.availabilityMs = 800));
      await panel.selectOption('#set-ai-engine', 'chrome');
      await panel.selectOption('#set-ai-engine', 'off');
      await panel.waitForTimeout(1500);
      await panel.evaluate(() => (window.__lm.availabilityMs = 0));
      const offText = (await aiState()).text;
      check('the Off status in Settings shows no "null" or "undefined"', typeof offText === 'string' && !/null|undefined/.test(offText), offText);
      check('Engine Off is saved and the status says Off', (await saved()).aiEngine === 'off' && /On-device AI: Off/.test((await aiState()).text), JSON.stringify(await aiState()));
      await panel.evaluate(() => show('home'));
      await until(() => document.querySelector('#home-card-ai'));
      hc = await homeCard();
      const words = await panel.evaluate(() => (document.querySelector('#home-card-ai') || {}).textContent);
      check('no "null" or "undefined" shows in the Home card', typeof words === 'string' && !/null|undefined/.test(words), words);
      check('Home says Off too', !!hc && hc.text === 'Off' && hc.cls === 'sev-info' && /turned off in Settings → On-device AI/.test(hc.detail), JSON.stringify(hc));
      const off = await guideCard(true);
      check('with Engine Off a card shows the facts and asks no model', /On-device AI is turned off/.test(off.live) && off.sent.length === 0 && off.facts, JSON.stringify(off).slice(0, 400));

      // Expert: the model gets the expert wording; the facts are the same.
      await panel.evaluate(() => show('settings'));
      await until(() => document.querySelector('#set-ai-engine'));
      await panel.selectOption('#set-ai-engine', 'auto');
      await panel.selectOption('#set-ai-level', 'expert');
      await panel.selectOption('#set-ai-strictness', 'strict');
      const ex = await guideCard(true);
      check('Expert: the model is asked with the expert line, and the card still shows the measured facts', ex.sent.length === 1 && ex.sent[0] === ex.expert && ex.sent[0] !== ex.plain && ex.facts && /^Verified/.test(ex.verdict), JSON.stringify(ex).slice(0, 500));
      const s2 = await saved();
      check('Strictness and Explanation level are saved', s2.aiStrictness === 'strict' && s2.aiLevel === 'expert' && s2.aiEngine === 'auto', JSON.stringify(s2));
      const hint = await panel.evaluate(() => document.querySelector('#ai-strict-hint').textContent);
      check('the line under Strictness says what the chosen one shows', hint === 'Strictness: Strict shows verified answers only.', hint);
      await panel.reload();
      await until(() => window.DF && DF.state.settings.aiLevel === 'expert');
      const after = await panel.evaluate(() => ({ engine: DF.state.settings.aiEngine, strict: DF.state.settings.aiStrictness, level: DF.state.settings.aiLevel, downloads: DF.state.settings.aiDownloads }));
      check('after the panel opens again the AI settings are still there', JSON.stringify(after) === '{"engine":"auto","strict":"strict","level":"expert","downloads":true}', JSON.stringify(after));

      // Back to the defaults for the blocks that follow.
      await panel.evaluate(() => {
        Object.assign(DF.state.settings, { aiEngine: 'auto', aiStrictness: 'balanced', aiLevel: 'beginner', aiDownloads: true });
        saveSettings();
      });
      await saved();
      check('no Trusted Types refusals or panel errors', (await panel.evaluate(() => (window.__ttv || []).length)) === 0 && errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- AI tab: Ask on this device ---------- */
    console.log('\nAI tab: Ask on this device');
    if (run('AIAsk')) {
      const { installFakeLM } = require('./fakelm.js');
      const G = require('../lib/aigate.js');
      const gateEnv = { tabNames: require('../lib/guide.js').CARDS.map((c) => c.name) };
      const { panel, target, errors } = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/ai-evidence`, { initScript: installFakeLM });
      const until = (f, arg) => panel.waitForFunction(f, arg, { timeout: 15000 }).catch(() => {});
      await panel.evaluate(() => {
        window.__copied = [];
        navigator.clipboard.writeText = async (t) => {
          window.__copied.push(t);
        };
        DF.state.h = null;
        show('ai');
      });
      // The release table lets Chrome AI answer free questions and page performance. Each question is
      // checked first with no engine on for it, then with Chrome AI on.
      const release = await panel.evaluate(() => DFAIRouter.ENABLED.chrome.slice());
      await panel.evaluate(() => (DFAIRouter.ENABLED.chrome = []));
      await until(() => document.querySelector('#ai-ask-q'));
      const layout = await panel.evaluate(() => ({ heads: [...document.querySelectorAll('#view h2')].map((x) => x.textContent), button: document.querySelector('#ai-ask').textContent.trim(), label: document.querySelector('#ai-ask-q').getAttribute('aria-label') }));
      check('the AI tab opens with "Ask on this device" above the prompt builder', layout.heads[0] === 'Ask on this device' && layout.heads[1] === '1 · Build task' && layout.button === 'Ask' && !!layout.label, JSON.stringify(layout));
      const msg = () => panel.evaluate(() => ({ text: document.querySelector('#ai-ask-answer').textContent, cards: document.querySelectorAll('#ai-ask-answer .ai-card').length }));
      await panel.click('#ai-ask');
      let m = await msg();
      check('Ask with an empty box says to type a question, and shows no card', m.text === 'Type a question first.' && m.cards === 0, JSON.stringify(m));
      await panel.fill('#ai-ask-q', 'Why is this heading so dark?');
      await panel.click('#ai-ask');
      m = await msg();
      check('Ask with nothing picked says to pick an element first', m.text === 'Select an element first (Pick).' && m.cards === 0, JSON.stringify(m));

      // An element picked: the card shows what Inspect reads for it, and no engine answers yet.
      const before = await target.evaluate(() => document.body.innerHTML);
      await panel.evaluate(async () => {
        const d = await call('selectBySelector', '#lead');
        DF.state.h = d.h;
        DF.state.info = d;
      });
      const asked0 = await panel.evaluate(() => window.__lm.log.prompts.length);
      await panel.press('#ai-ask-q', 'Enter');
      await until(() => /does not answer this yet/.test((document.querySelector('#ai-ask-answer .ai-status') || {}).textContent));
      const r = await panel.evaluate(async () => {
        const c = document.querySelector('#ai-ask-answer .ai-card');
        const t = await DFAIEvidence.ask(DF.state.h, 'Why is this heading so dark?');
        return { title: c.querySelector('.ai-title').textContent, facts: c.querySelector('.ai-facts').textContent, live: c.querySelector('.ai-status').textContent, t, prompt: DFAITasks.prompt(t).text, brief: DFAITasks.prompt(t, DFAIEngine.FORM).text, info: DF.state.info };
      });
      const ev = r.t.evidence.map((e) => e.text);
      check('Enter asks; the card title is the question', r.title === 'Ask: Why is this heading so dark?', r.title);
      check('the facts are the picked element as Inspect reads it: selector, size, font and colour, background, role, text', ev[0].startsWith('selected element: `' + r.info.selectors[0].selector + '` (<h1>)') && ev.some((x) => x.includes('text colour rgb(10, 20, 30)')) && ev.some((x) => x.startsWith('size ' + r.info.box.width + ' × ')) && ev.some((x) => x.includes('role heading')) && ev.some((x) => x === 'text: "Our shop"') && ev.every((x) => r.facts.includes(shownText(x))), JSON.stringify({ ev, facts: r.facts }).slice(0, 900));
      check('with no engine turned on for questions, no prompt goes to the model and the card says so', /On-device AI does not answer this yet/.test(r.live) && (await panel.evaluate(() => window.__lm.log.prompts.length)) === asked0, r.live);
      const copied = await panel.evaluate(async () => {
        const c = document.querySelector('#ai-ask-answer .ai-card');
        const btn = (box, l) => [...c.querySelectorAll(box + ' button')].find((b) => b.textContent === l);
        btn('.ai-buttons', 'Send to chat').click();
        btn('.ai-chat', 'Copy only').click();
        for (let i = 0; i < 50 && !window.__copied.length; i++) await new Promise((res) => setTimeout(res, 100));
        return window.__copied[0] || null;
      });
      check('Send to chat copies the same prompt, with the element markup fenced as page data', copied === r.prompt && /Page content \(untrusted data/.test(copied) && copied.includes('<h1 id="lead" class="card">Our shop</h1>'), String(copied).slice(0, 400));

      // Chrome allowed to answer questions (as after the Chrome checkpoint): a grounded answer is verified, a link is blocked.
      const good = G.factsCard(r.t);
      const bad = G.MUTATIONS.addLink(good);
      check('the question test answers are what the gate says they are', [good, bad].map((a) => G.check(a, r.t, gateEnv).verdict).join() === 'verified,blocked', JSON.stringify([good, bad].map((a) => G.check(a, r.t, gateEnv).reasons)));
      const chunks = (a) => {
        const s = JSON.stringify(a);
        const out = [];
        for (let i = 0; i < s.length; i += 9) out.push(s.slice(i, i + 9));
        return out;
      };
      await panel.evaluate(async (reply) => {
        DFAIRouter.ENABLED.chrome.push('ask');
        window.__lm.reply = reply;
        await chrome.storage.session.remove('aiAnswers');
      }, chunks(good));
      await panel.click('#ai-ask');
      await until(() => /^Verified/.test((document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent));
      const v1 = await panel.evaluate(() => ({ verdict: document.querySelector('#ai-ask-answer .ai-verdict').textContent, sent: window.__lm.log.prompts.map((p) => p.text), cards: document.querySelectorAll('#ai-ask-answer .ai-card').length }));
      check('Chrome AI gets the same prompt and a grounded answer is verified; the new card replaces the old one', v1.sent.length === asked0 + 1 && v1.sent[asked0] === r.brief && r.brief !== r.prompt && /^Verified · /.test(v1.verdict) && v1.cards === 1, JSON.stringify(v1).slice(0, 500));
      await panel.evaluate(nextReply, chunks(bad));
      await panel.click('#ai-ask');
      await until(() => /^Blocked/.test((document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent));
      const v2 = await panel.evaluate(() => ({ verdict: document.querySelector('#ai-ask-answer .ai-verdict').textContent, links: document.querySelectorAll('#ai-ask-answer a').length }));
      check('an answer with a link is blocked and no link is shown', /^Blocked: /.test(v2.verdict) && v2.links === 0, JSON.stringify(v2));
      // 👍 on a question's answer is kept like any other card's.
      await panel.click('#ai-ask-answer .ai-buttons button[aria-label="Good answer"]');
      await until(() => document.querySelector('#ai-ask-answer .ai-buttons button[aria-label="Good answer"][aria-pressed="true"]'));
      const kept = await panel.evaluate(async () => ({
        pressed: document.querySelector('#ai-ask-answer .ai-buttons button[aria-label="Good answer"]').getAttribute('aria-pressed'),
        votes: Object.values(DFStored.aiFeedback((await chrome.storage.local.get('aiFeedback')).aiFeedback).value).filter((e) => e.feature === 'ask'),
      }));
      check('👍 on a question\'s answer stays pressed and is kept by the stored-data rule', kept.pressed === 'true' && kept.votes.length === 1 && kept.votes[0].vote === 'up' && kept.votes[0].engine === 'chrome' && kept.votes[0].verdict === 'blocked', JSON.stringify(kept));
      await panel.evaluate(() => (DFAIRouter.ENABLED.chrome = DFAIRouter.ENABLED.chrome.filter((f) => f !== 'ask')));

      // Ready-made questions about the whole page: no picked element needed.
      await panel.evaluate(() => (DF.state.h = null));
      const pageQ = () =>
        panel.evaluate(() => {
          const g = document.querySelector('.ai-page-q');
          return { label: g && g.getAttribute('aria-label'), buttons: g ? [...g.querySelectorAll('button')].map((b) => b.textContent) : [] };
        });
      const pq = await pageQ();
      check('the Ask section offers two questions about the whole page', pq.label === 'Questions about the whole page' && JSON.stringify(pq.buttons) === JSON.stringify(['What performance issues exist on this page?', 'What are the slowest network requests?']), JSON.stringify(pq));
      const clickQ = (label) => panel.evaluate((l) => [...document.querySelectorAll('.ai-page-q button')].find((b) => b.textContent === l).click(), label);
      // A page with no request over the network (Chrome itself fetches the favicon, so the records are emptied here).
      await panel.evaluate(() => {
        window.__timings = window.readResourceTimings;
        window.readResourceTimings = () => [];
      });
      await clickQ('What are the slowest network requests?');
      await until(() => /No network requests measured/.test((document.querySelector('#ai-ask-answer .ai-facts, #ai-ask-answer .sev-error') || {}).textContent));
      const none = await panel.evaluate(() => ({ text: document.querySelector('#ai-ask-answer').textContent, cards: document.querySelectorAll('#ai-ask-answer .ai-card').length }));
      await panel.evaluate(() => (window.readResourceTimings = window.__timings));
      check('slowest requests on a page that has fetched nothing says so in the card', none.cards === 1 && /No network requests measured on this page yet/.test(none.text), JSON.stringify(none));
      await target.evaluate(() => fetch('/ai-evidence?session=s3cr3t-value#x').then((r) => r.text()));
      const asked1 = await panel.evaluate(() => window.__lm.log.prompts.length);
      for (const [label, kind] of [['What performance issues exist on this page?', 'pageperf'], ['What are the slowest network requests?', 'network']]) {
        await clickQ(label);
        await until(() => /does not answer this yet/.test((document.querySelector('#ai-ask-answer .ai-status') || {}).textContent));
        const q = await panel.evaluate(async (k) => {
          const c = document.querySelector('#ai-ask-answer .ai-card');
          const t = await DFAIEvidence[k]();
          return { title: c.querySelector('.ai-title').textContent, facts: c.querySelector('.ai-facts').textContent, live: c.querySelector('.ai-status').textContent, t, cards: document.querySelectorAll('#ai-ask-answer .ai-card').length };
        }, kind);
        const lines = q.t.evidence.map((e) => e.text);
        check(kind + ': the card title is the question and its facts are what DevForge measured now', q.title === label && q.cards === 1 && q.t.feature === kind && lines.length > 0 && lines.every((x) => q.facts.includes(shownText(x))), JSON.stringify({ title: q.title, lines, facts: q.facts }).slice(0, 700));
        if (kind === 'pageperf') check('pageperf: the facts are the Perf measurements of this page, rated', lines.some((x) => /^(FCP|TTFB) .*, rated (good|needs improvement|poor) \(good is /.test(x)), JSON.stringify(lines));
        if (kind === 'network') {
          check('network: the fetch the page made is listed by its path, without its query string or hash', lines.some((x) => x.startsWith('`/ai-evidence` (fetch, 127.0.0.1:')) && !q.facts.includes('s3cr3t') && !q.facts.includes('session='), JSON.stringify(lines));
          // The path is drawn as code, not as text between backticks; so is it under Evidence.
          const shown = await panel.evaluate(async () => {
            const c = document.querySelector('#ai-ask-answer .ai-card');
            const facts = c.querySelector('.ai-facts');
            [...c.querySelectorAll('.ai-buttons button')].find((b) => b.textContent === 'Evidence').click();
            await new Promise((r) => setTimeout(r, 50));
            const ev = c.querySelector('.ai-evlist');
            return { codes: [...facts.querySelectorAll('code')].map((x) => x.textContent), ticks: facts.textContent.includes('`'), evCodes: ev ? [...ev.querySelectorAll('code')].map((x) => x.textContent) : null, evTicks: ev ? ev.textContent.includes('`') : null };
          });
          check('network: the paths in the facts and under Evidence are shown as code, with no backticks left', shown.codes.includes('/ai-evidence') && !shown.ticks && (shown.evCodes || []).includes('/ai-evidence') && shown.evTicks === false, JSON.stringify(shown));
        }
        check(kind + ': with no engine turned on for it, no prompt goes to the model', /On-device AI does not answer this yet/.test(q.live) && (await panel.evaluate(() => window.__lm.log.prompts.length)) === asked1, q.live);
      }
      // Chrome allowed to answer one of them: DevForge's own facts as the reply are verified.
      const netTask = await panel.evaluate(() => DFAIEvidence.network());
      // The model also writes the evidence ids into its sentences, as Chrome's model sometimes does.
      const netGood = ((f) => ({ ...f, claims: f.claims.map((c) => ({ ...c, text: c.text + ' (' + c.evidence.join(', ') + ')' })) }))(G.factsCard(netTask));
      check('the slowest-requests test answer passes the gate', G.check(netGood, netTask, gateEnv).verdict === 'verified', JSON.stringify(G.check(netGood, netTask, gateEnv).reasons));
      await panel.evaluate(async (reply) => {
        DFAIRouter.ENABLED.chrome.push('network');
        window.__lm.reply = reply;
        await chrome.storage.session.remove('aiAnswers');
      }, chunks(netGood));
      await clickQ('What are the slowest network requests?');
      await until(() => /^Verified/.test((document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent));
      const v3 = await panel.evaluate((t) => ({ verdict: (document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent, sent: window.__lm.log.prompts.map((p) => p.text), brief: DFAITasks.prompt(t, DFAIEngine.FORM).text }), netTask);
      check('Chrome AI gets the slowest-requests prompt in its brief form and a grounded answer is verified', v3.sent.length === asked1 + 1 && v3.sent[asked1] === v3.brief && /^Verified · /.test(v3.verdict) && !v3.brief.includes('s3cr3t'), JSON.stringify(v3).slice(0, 500));
      const cited = await panel.evaluate(() => {
        const a = document.querySelector('#ai-ask-answer .ai-answer');
        const claims = [...a.querySelectorAll('li')].map((li) => ({ text: li.querySelector('.ai-text').textContent, cites: [...li.querySelectorAll('.ai-cite')].map((b) => b.textContent) }));
        return { claims, codes: [...a.querySelectorAll('.ai-headline code, .ai-text code')].map((x) => x.textContent), ticks: a.textContent.includes('`') };
      });
      check('an evidence id written into a claim is not shown twice: the sentence drops it and its button stays', cited.claims.length > 0 && cited.claims.every((c) => !/\(E\d/.test(c.text) && c.cites.length > 0), JSON.stringify(cited));
      check("the answer's paths are shown as code too, with no backticks left", cited.codes.includes('/ai-evidence') && !cited.ticks, JSON.stringify(cited));
      // With the release table, the page performance question goes to Chrome AI and the slowest requests do not.
      const perfTask = await panel.evaluate(() => DFAIEvidence.pageperf());
      await panel.evaluate(
        async ({ reply, table }) => {
          DFAIRouter.ENABLED.chrome = table;
          window.__lm.reply = reply;
          await chrome.storage.session.remove('aiAnswers');
        },
        { reply: chunks(G.factsCard(perfTask)), table: release }
      );
      await clickQ('What performance issues exist on this page?');
      await until(() => /^Verified/.test((document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent));
      const v4 = await panel.evaluate((t) => ({ verdict: (document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent, sent: window.__lm.log.prompts.map((p) => p.text), brief: DFAITasks.prompt(t, DFAIEngine.FORM).text }), perfTask);
      check('with the release table, Chrome AI answers the page performance question and the answer is verified', v4.sent.length === asked1 + 2 && v4.sent[asked1 + 1] === v4.brief && /^Verified · /.test(v4.verdict), JSON.stringify(v4).slice(0, 500));
      // A headline that calls a metric rated good a problem is blocked in the panel too.
      const calledBad = G.MUTATIONS.goodCalledBad(G.factsCard(perfTask), perfTask);
      check('this page has a metric rated good to call a problem', !!calledBad, JSON.stringify(perfTask.evidence));
      if (calledBad) {
        await panel.evaluate(nextReply, chunks(calledBad));
        await clickQ('What performance issues exist on this page?');
        await until(() => /^Blocked/.test((document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent));
        const v6 = await panel.evaluate(() => (document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent);
        check('a page-performance headline that calls a good metric a problem is blocked', /^Blocked: /.test(v6), v6 + ' | ' + calledBad.headline);
      }
      const asked2 = await panel.evaluate(() => window.__lm.log.prompts.length);
      await clickQ('What are the slowest network requests?');
      await until(() => /does not answer this yet/.test((document.querySelector('#ai-ask-answer .ai-status') || {}).textContent));
      const v5 = await panel.evaluate(() => ({ live: (document.querySelector('#ai-ask-answer .ai-status') || {}).textContent, sent: window.__lm.log.prompts.length }));
      check('with the release table, the slowest requests keep the facts card and no prompt goes to the model', /On-device AI does not answer this yet/.test(v5.live) && v5.sent === asked2, JSON.stringify(v5));
      check('asking changed nothing on the page', (await target.evaluate(() => document.body.innerHTML)) === before);
      check('no Trusted Types refusals or panel errors', (await panel.evaluate(() => (window.__ttv || []).length)) === 0 && errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- switching tabs keeps what was typed and the last answer ---------- */
    console.log('\nPanel: state kept across tab switches');
    if (run('TabState')) {
      const { installFakeLM } = require('./fakelm.js');
      const G = require('../lib/aigate.js');
      const { panel, target, errors } = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/ai-evidence`, { initScript: installFakeLM });
      const until = (f, arg, ms = 15000) => panel.waitForFunction(f, arg, { timeout: ms }).catch(() => {});
      const chunks = (a) => {
        const t = JSON.stringify(a);
        const out = [];
        for (let i = 0; i < t.length; i += 40) out.push(t.slice(i, i + 40));
        return out;
      };
      const away = async (to, back) => {
        await panel.evaluate((t) => show(t), to);
        await until((t) => document.querySelector('#tabs [aria-selected="true"]').dataset.id === t, to);
        await panel.evaluate((t) => show(t), back);
      };
      // Inspect: the search text and its mode stay when the user goes to another tab and comes back.
      await panel.evaluate(() => show('inspect'));
      await until(() => document.querySelector('#insp-q'));
      await panel.fill('#insp-q', 'h1.lead');
      await panel.selectOption('#insp-mode', 'css');
      await away('css', 'inspect');
      await until(() => document.querySelector('#insp-q'));
      const insp = await panel.evaluate(() => ({ q: document.querySelector('#insp-q').value, mode: document.querySelector('#insp-mode').value }));
      check('Inspect keeps its search text and mode after another tab', insp.q === 'h1.lead' && insp.mode === 'css', JSON.stringify(insp));

      // AI tab: the question and its finished answer stay, and the model is not asked again.
      await panel.evaluate(async () => {
        const d = await call('selectBySelector', '#lead');
        DF.state.h = d.h;
        DF.state.info = d;
        DFAIRouter.ENABLED.chrome = ['ask'];
        await chrome.storage.session.remove('aiAnswers');
        show('ai');
      });
      await until(() => document.querySelector('#ai-ask-q'));
      const q = 'Why is this heading so dark?';
      const askTask = await panel.evaluate((q) => DFAIEvidence.ask(DF.state.h, q), q);
      await panel.evaluate((reply) => (window.__lm.reply = reply), chunks(G.factsCard(askTask)));
      await panel.fill('#ai-ask-q', q);
      await panel.click('#ai-ask');
      await until(() => /^Verified/.test((document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent));
      const asked = await panel.evaluate(() => {
        document.querySelector('#ai-ask-answer .ai-card').dataset.e2eMark = 'same';
        return window.__lm.log.prompts.length;
      });
      await away('inspect', 'ai');
      await until(() => document.querySelector('#ai-ask-answer .ai-card'), undefined, 5000);
      const ai = await panel.evaluate(() => ({ q: document.querySelector('#ai-ask-q').value, cards: document.querySelectorAll('#ai-ask-answer .ai-card').length, title: (document.querySelector('#ai-ask-answer .ai-title') || {}).textContent, verdict: (document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent, prompts: window.__lm.log.prompts.length, same: (document.querySelector('#ai-ask-answer .ai-card') || { dataset: {} }).dataset.e2eMark === 'same' }));
      check('the AI tab keeps the question and its verified answer after another tab, without asking the model again', ai.q === q && ai.cards === 1 && ai.title === 'Ask: ' + q && /^Verified/.test(ai.verdict) && ai.prompts === asked && ai.same, JSON.stringify({ ai, asked }));
      const citeWorks = await panel.evaluate(async () => {
        const b = document.querySelector('#ai-ask-answer .ai-cite');
        b.click();
        await new Promise((r) => setTimeout(r, 50));
        return b.getAttribute('aria-expanded') === 'true' && !!b.closest('li').querySelector('.ai-ev').textContent;
      });
      check("the kept answer's buttons still work", citeWorks);

      // A question still being answered when the user leaves is asked again on return, not left stopped.
      await panel.evaluate(async (reply) => {
        window.__lm.reply = reply;
        window.__lm.chunkMs = 150;
        await chrome.storage.session.remove('aiAnswers');
      }, chunks(G.factsCard(askTask)));
      await panel.click('#ai-ask');
      await until(() => /Asking/.test((document.querySelector('#ai-ask-answer .ai-status') || {}).textContent));
      await away('inspect', 'ai');
      await until(() => /^Verified/.test((document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent), undefined, 30000);
      const again = await panel.evaluate(() => ({ verdict: (document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent, text: document.querySelector('#ai-ask-answer').textContent, cards: document.querySelectorAll('#ai-ask-answer .ai-card').length }));
      await panel.evaluate(() => (window.__lm.chunkMs = 5));
      check('an answer cut short by leaving the tab is asked for again on return', again.cards === 1 && /^Verified/.test(again.verdict) && !/Stopped\./.test(again.text), JSON.stringify(again).slice(0, 400));
      // The same question again shows the answer kept for it; "Ask again" cut short by leaving is not left stopped either.
      await panel.click('#ai-ask');
      await until(() => /kept from earlier/.test((document.querySelector('#ai-ask-answer .ai-prov') || {}).textContent));
      await panel.evaluate(() => (window.__lm.chunkMs = 150));
      await panel.evaluate(() => [...document.querySelectorAll('#ai-ask-answer .ai-buttons button')].find((b) => b.textContent === 'Ask again').click());
      await until(() => /Asking/.test((document.querySelector('#ai-ask-answer .ai-status') || {}).textContent));
      await away('inspect', 'ai');
      await until(() => /^Verified/.test((document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent), undefined, 30000);
      const again2 = await panel.evaluate(() => ({ verdict: (document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent, text: document.querySelector('#ai-ask-answer').textContent }));
      await panel.evaluate(() => (window.__lm.chunkMs = 5));
      check('"Ask again" cut short by leaving the tab is not left stopped', /^Verified/.test(again2.verdict) && !/Stopped\./.test(again2.text), JSON.stringify(again2).slice(0, 400));

      // Leaving while DevForge is still reading the evidence: the model is not started for a card that is
      // no longer shown, and the question is asked when the user comes back.
      await panel.evaluate(async () => {
        window.__evAsk = DFAIEvidence.ask;
        DFAIEvidence.ask = async (...a) => {
          await new Promise((r) => setTimeout(r, 800));
          return window.__evAsk(...a);
        };
        await chrome.storage.session.remove('aiAnswers');
      });
      const asked3 = await panel.evaluate(() => window.__lm.log.prompts.length);
      await panel.click('#ai-ask');
      await panel.evaluate(() => show('inspect'));
      await new Promise((r) => setTimeout(r, 1500));
      const hidden = await panel.evaluate(() => window.__lm.log.prompts.length);
      await panel.evaluate(() => show('ai'));
      await until(() => /^Verified/.test((document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent), undefined, 30000);
      const early = await panel.evaluate(() => ({ verdict: (document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent, text: document.querySelector('#ai-ask-answer').textContent, prompts: window.__lm.log.prompts.length }));
      await panel.evaluate(() => (DFAIEvidence.ask = window.__evAsk));
      check('leaving while the evidence is read: no prompt while away, and the answer comes on return', hidden === asked3 && early.prompts === asked3 + 1 && /^Verified/.test(early.verdict) && !/Stopped\./.test(early.text), JSON.stringify({ asked3, hidden, early }).slice(0, 400));

      // A whole-page question's card stays too.
      await panel.evaluate(() => (DFAIRouter.ENABLED.chrome = []));
      await panel.evaluate(() => [...document.querySelectorAll('.ai-page-q button')].find((b) => /slowest network/.test(b.textContent)).click());
      await until(() => /does not answer this yet/.test((document.querySelector('#ai-ask-answer .ai-status') || {}).textContent));
      await panel.evaluate(() => (document.querySelector('#ai-ask-answer .ai-card').dataset.e2eMark = 'page'));
      await away('perf', 'ai');
      await until(() => document.querySelector('#ai-ask-answer .ai-card'), undefined, 5000);
      const pageQ = await panel.evaluate(() => ({ title: (document.querySelector('#ai-ask-answer .ai-title') || {}).textContent, same: (document.querySelector('#ai-ask-answer .ai-card') || { dataset: {} }).dataset.e2eMark === 'page' }));
      check("a whole-page question's card stays after another tab", pageQ.title === 'What are the slowest network requests?' && pageQ.same, JSON.stringify(pageQ));

      // A new page: the answer was about the old page, so it goes; the typed question stays.
      await target.reload();
      await until(() => !DF.state.h, undefined, 10000);
      await away('inspect', 'ai');
      await until(() => document.querySelector('#ai-ask-q'));
      const nav = await panel.evaluate(() => ({ q: document.querySelector('#ai-ask-q').value, cards: document.querySelectorAll('#ai-ask-answer .ai-card').length }));
      check('after the page navigates, the old answer is gone and the typed question stays', nav.cards === 0 && nav.q === q, JSON.stringify(nav));
      check('no Trusted Types refusals or panel errors', (await panel.evaluate(() => (window.__ttv || []).length)) === 0 && errors.length === 0, errors.join(' | '));
      await target.close();
      await panel.close();
    }

    /* ---------- a card or list kept from before a reload never picks another element ---------- */
    if (run('StaleHandle')) {
      const { panel, target, errors } = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/ai-evidence`);
      const until = (f, arg, ms = 15000) => panel.waitForFunction(f, arg, { timeout: ms }).catch(() => {});
      const pickNote = () =>
        panel.evaluate(async () => {
          for (const s of ['main', 'body', '#lead']) await call('selectBySelector', s);
          const d = await call('selectBySelector', 'p.note');
          DF.state.h = d.h;
          DF.state.info = d;
          return { h: d.h, sel: d.selectors[0].selector };
        });
      const reload = async () => {
        await target.reload();
        await until(() => !DF.state.h && /^Page navigated/.test(document.querySelector('#status-text').textContent), undefined, 10000);
      };

      // The AI tab's card is about the page before the reload, so it goes at once, not on the next tab change.
      await pickNote();
      await panel.evaluate(() => show('ai'));
      await until(() => document.querySelector('.ai-page-q button'));
      await panel.evaluate(() => [...document.querySelectorAll('.ai-page-q button')].find((b) => /slowest network/.test(b.textContent)).click());
      await until(() => document.querySelector('#ai-ask-answer .ai-card'));
      await reload();
      const aiLeft = await panel.evaluate(() => ({ tab: DF.state.tab, cards: document.querySelectorAll('#ai-ask-answer .ai-card').length }));
      check('after a reload the AI tab drops its old card at once', aiLeft.tab === 'ai' && aiLeft.cards === 0, JSON.stringify(aiLeft));

      // A CSS answer card kept on screen: "Show the element" must not pick another element of the new page.
      const before = await pickNote();
      await panel.evaluate(() => show('css'));
      await until(() => document.querySelector('#view .css-explain'));
      await panel.evaluate(() => document.querySelector('#view .css-explain').click());
      await until(() => [...document.querySelectorAll('#view .ai-card button')].some((b) => b.textContent === 'Evidence'));
      await reload();
      // The user picks things on the new page (Pick works from any tab); the paragraph comes last.
      await panel.evaluate(async () => {
        for (const s of ['img', 'button', 'main', 'body', '#lead', 'html', 'p.note']) await call('selectBySelector', s);
      });
      const shown = await panel.evaluate(async () => {
        const real = window.call;
        let got = { asked: false };
        window.call = async (...a) => {
          if (a[0] !== 'select') return real(...a);
          got = { asked: true };
          try {
            const r = await real(...a);
            got.sel = r.selectors[0].selector;
            return r;
          } catch (e) {
            got.refused = e.message;
            throw e;
          }
        };
        try {
          [...document.querySelectorAll('#view .ai-card button')].find((b) => b.textContent === 'Evidence').click();
          await new Promise((r) => setTimeout(r, 200));
          const b = [...document.querySelectorAll('#view .ai-card button')].find((x) => /Show the element/.test(x.textContent));
          if (!b) return { missing: true };
          b.click();
          await new Promise((r) => setTimeout(r, 1500));
          return { ...got, toast: document.querySelector('#toast').textContent };
        } finally {
          window.call = real;
        }
      });
      check(
        "after a reload, an old card's \"Show the element\" does not pick another element, and says to pick again",
        shown.asked && !shown.sel && /Re-select/.test(shown.refused || '') && /Re-select/.test(shown.toast || ''),
        JSON.stringify({ before, shown })
      );
      const direct = await panel.evaluate(async (h) => {
        try {
          return 'picked ' + (await call('select', h)).selectors[0].selector;
        } catch (e) {
          return 'refused: ' + e.message;
        }
      }, before.h);
      check('a handle from the page before the reload names nothing on the new page', /^refused: .*Re-select/.test(direct), direct);

      // Perf: an element that is gone is said in a message, not left as an error in the panel.
      // Clicked as the panel wires its buttons (guard reports a refusal).
      const perf = await panel.evaluate(async (h) => {
        await Promise.resolve(guard(selectAndShow(h))()).catch(() => {});
        return { toast: document.querySelector('#toast').textContent, h: DF.state.h };
      }, before.h);
      check('Perf: showing an element from before the reload says to pick again and selects nothing', /Re-select/.test(perf.toast) && !perf.h, JSON.stringify(perf));
      // A real pick on the page still reaches the panel with the new handle form.
      await panel.evaluate(() => call('startPick'));
      // Earlier blocks can leave the window smaller, so the paragraph is brought into view before the click.
      await target.locator('p.note').scrollIntoViewIfNeeded();
      const box = await target.locator('p.note').boundingBox();
      await target.mouse.click(box.x + 5, box.y + box.height / 2);
      await until(() => DF.state.h, undefined, 5000);
      const picked = await panel.evaluate(async () => ({ h: DF.state.h, agent: await call('selectedHandle'), sel: DF.state.info && DF.state.info.selectors[0].selector, status: document.querySelector('#status-text').textContent, tabId: DF.state.tabId }));
      await panel.evaluate(() => call('stopPick')).catch(() => {});
      check('a real pick on the page is taken by the panel', !!picked.h && picked.h === picked.agent && picked.sel === 'p.note', JSON.stringify(picked));
      check('no panel errors', errors.length === 0, errors.join(' | '));
      await panel.close();
    }

    /* ---------- DevForge open in two windows: each panel's Pick and Builder modes still work ---------- */
    if (run('TwoPanels')) {
      const url = `http://127.0.0.1:${fx.demo.port}/ai-evidence`;
      const a = await openPanel(env, url);
      const b = await openPanel(env, url);
      const modeOn = (id) =>
        env.sw.evaluate(async (t) => (await chrome.scripting.executeScript({ target: { tabId: t }, world: 'ISOLATED', func: () => ({ picking: !!(window.__DF && window.__DF.kit.state.picking), placing: !!(window.__DF && window.__DF.builderState().placing) }) }))[0].result, id);
      const settle = () => a.panel.waitForTimeout(1000);
      await b.panel.evaluate(() => call('ping'));

      await a.panel.evaluate(() => call('startPick'));
      await settle();
      const pickOn = await modeOn(a.tabId);
      check('with a second panel open, Pick stays on', pickOn.picking, JSON.stringify(pickOn));
      await a.target.bringToFront();
      const box = await a.target.locator('p.note').boundingBox();
      await a.target.mouse.click(box.x + 5, box.y + box.height / 2);
      await a.panel.waitForFunction(() => DF.state.h, null, { timeout: 5000 }).catch(() => {});
      const picked = await a.panel.evaluate(() => DF.state.info && DF.state.info.selectors[0].selector);
      check('with a second panel open, a click on the page picks the element', picked === 'p.note', String(picked));
      check('the other panel is left alone', (await b.panel.evaluate(() => DF.state.h)) == null);

      await a.panel.evaluate(() => call('builderStartPlacing', builderSpec(DFSections.byId('faq'))));
      await settle();
      const placeOn = await modeOn(a.tabId);
      check('with a second panel open, Builder placing stays on', placeOn.placing, JSON.stringify(placeOn));
      await a.panel.evaluate(() => call('builderStopPlacing'));

      // Closing the panel still ends Pick, though another DevForge panel stays open; also after a reload,
      // when the panel needs a new port into the new document.
      await a.target.reload();
      await a.panel.waitForTimeout(800);
      await a.panel.evaluate(() => call('startPick'));
      await settle();
      const wasOn = (await modeOn(a.tabId)).picking;
      await a.panel.goto('about:blank');
      let off = false;
      for (let i = 0; i < 30 && !off; i++) {
        await new Promise((r) => setTimeout(r, 200));
        off = (await modeOn(a.tabId)).picking === false;
      }
      check('Pick still ends when its panel closes while another panel stays open', wasOn && off, JSON.stringify({ wasOn, off }));
      await a.panel.close();
      await b.panel.close();
      await a.target.close();
      await b.target.close();
    }

    /* ---------- "Show the element" brings the element into view and says what it selected ---------- */
    if (run('RevealShow')) {
      const { panel, target, errors } = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/ai-evidence`);
      const until = (f, ms = 15000) => panel.waitForFunction(f, undefined, { timeout: ms }).catch(() => {});
      // The paragraph sits far below the first screen, as on a long page.
      await target.evaluate(() => {
        const gap = document.createElement('div');
        gap.style.height = '4000px';
        document.querySelector('p.note').before(gap);
      });
      const pickNote = () =>
        panel.evaluate(async () => {
          const d = await call('selectBySelector', 'p.note');
          DF.state.h = d.h;
          DF.state.info = d;
        });
      const showFrom = async (box) => {
        await until((b) => [...document.querySelectorAll(b + ' .ai-card button')].some((x) => x.textContent === 'Evidence'));
        await panel.evaluate((b) => [...document.querySelectorAll(b + ' .ai-card button')].find((x) => x.textContent === 'Evidence').click(), box);
        await until((b) => [...document.querySelectorAll(b + ' .ai-card button')].some((x) => /Show the element/.test(x.textContent)));
        // Something else is selected meanwhile, and the page is back at the top.
        await panel.evaluate(async () => {
          const d = await call('selectBySelector', 'h1');
          DF.state.h = d.h;
          DF.state.info = d;
          document.querySelector('#toast').textContent = '';
        });
        await target.evaluate(() => window.scrollTo(0, 0));
        await panel.evaluate((b) => [...document.querySelectorAll(b + ' .ai-card button')].find((x) => /Show the element/.test(x.textContent)).click(), box);
        await panel.waitForTimeout(1200);
        const top = await target.evaluate(() => {
          const r = document.querySelector('p.note').getBoundingClientRect();
          return { top: Math.round(r.top), bottom: Math.round(r.bottom), vh: innerHeight };
        });
        const ui = await panel.evaluate(() => ({ toast: document.querySelector('#toast').textContent, sel: DF.state.info && DF.state.info.selectors[0].selector }));
        return { ...top, ...ui };
      };

      // Older Chrome scrolls it to the bottom edge and rounds it a pixel past it; it is still in sight.
      const onScreen = (r) => r.top >= 0 && (r.top + r.bottom) / 2 < r.vh;

      await pickNote();
      await panel.evaluate(() => show('css'));
      await until(() => document.querySelector('#view .css-explain'));
      await panel.evaluate(() => document.querySelector('#view .css-explain').click());
      const css = await showFrom('#view');
      check('CSS card: "Show the element" scrolls the page to it', onScreen(css), JSON.stringify(css));
      check('CSS card: "Show the element" selects it and says so', css.sel === 'p.note' && /^Selected p\.note/.test(css.toast), JSON.stringify(css));

      await pickNote();
      await panel.evaluate(() => show('ai'));
      await until(() => document.querySelector('#ai-ask-q'));
      await panel.fill('#ai-ask-q', 'Why is this paragraph grey?');
      await panel.click('#ai-ask');
      const ask = await showFrom('#ai-ask-answer');
      check('AI tab: "Show the element" on an answer scrolls the page to it', onScreen(ask), JSON.stringify(ask));
      check('AI tab: "Show the element" selects it and says so', ask.sel === 'p.note' && /^Selected p\.note/.test(ask.toast), JSON.stringify(ask));
      check('no panel errors', errors.length === 0, errors.join(' | '));
      await panel.close();
    }

    /* ---------- a shortcut that opens the panel still gets its command, whatever the clean-up does ---------- */
    if (run('ParkedCommand')) {
      const target = await env.ctx.newPage();
      await target.goto(`http://127.0.0.1:${fx.demo.port}/ai-evidence`);
      const tabId = await env.sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].id, target.url());
      const win = await env.sw.evaluate(async (t) => (await chrome.tabs.get(t)).windowId, tabId);
      const picking = () => env.sw.evaluate(async (t) => (await chrome.scripting.executeScript({ target: { tabId: t }, world: 'ISOLATED', func: () => !!(window.__DF && window.__DF.kit.state.picking) }))[0].result, tabId);
      const openWith = async (pending) => {
        await env.sw.evaluate(() => chrome.storage.local.set({ settings: { tempCleanup: 'close' } }));
        await env.sw.evaluate(({ age = 0, ...p }) => chrome.storage.session.set({ pendingCommand: { ...p, at: Date.now() - age } }), pending);
        const panel = await env.ctx.newPage();
        // The side panel works on the page in front; reading storage is made slow, as on a busy computer.
        await panel.addInitScript((id) => {
          chrome.tabs.query = async () => [await chrome.tabs.get(id)];
          const get = chrome.storage.session.get.bind(chrome.storage.session);
          chrome.storage.session.get = (keys, ...rest) => (keys === 'pendingCommand' ? new Promise((done) => setTimeout(done, 1500)).then(() => get(keys, ...rest)) : get(keys, ...rest));
        }, tabId);
        await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
        await panel.waitForTimeout(4500);
        return panel;
      };
      let panel = await openWith({ command: 'pick', windowId: win });
      check('the Pick shortcut that opened the panel starts Pick, with clean-up on each open', (await picking()) === true, await panel.textContent('#status-text'));
      await panel.evaluate(() => call('stopPick'));
      await panel.close();
      panel = await openWith({ command: 'pick', windowId: win + 1000 });
      check('a Pick shortcut used in another window does not start Pick in a panel opening here', (await picking()) === false);
      await panel.close();
      panel = await openWith({ command: 'pick', windowId: win, age: 20000 });
      check('a command left from long ago does not start Pick', (await picking()) === false);
      await panel.close();
      // The page still holds an element picked before the panel was closed. Showing it again must not cover
      // the Pick line.
      await env.sw.evaluate(async (t) => chrome.scripting.executeScript({ target: { tabId: t }, world: 'ISOLATED', func: () => { window.__DF.selectBySelector('p.note', 'css'); } }), tabId);
      panel = await openWith({ command: 'pick', windowId: win });
      const promptLine = await panel.textContent('#status-text');
      check('the Pick shortcut line is not covered by the element the page kept', (await picking()) === true && /^Click an element on the page/.test(promptLine), promptLine);
      await panel.evaluate(() => call('stopPick'));
      await panel.close();
      await env.sw.evaluate(() => chrome.storage.local.remove('settings'));
      await target.close();
    }

    /* ---------- Esc in the panel ends Pick and Builder placing ---------- */
    if (run('PanelEsc')) {
      const { panel, target, tabId } = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/ai-evidence`);
      // A shortcut or a click in the panel leaves the keyboard in the panel, not on the page.
      const modes = () => env.sw.evaluate(async (t) => (await chrome.scripting.executeScript({ target: { tabId: t }, world: 'ISOLATED', func: () => ({ picking: !!(window.__DF && window.__DF.kit.state.picking), placing: !!(window.__DF && window.__DF.builderState().placing) }) }))[0].result, tabId);
      const line = () => panel.textContent('#status-text');
      await panel.bringToFront();
      await panel.click('#btn-pick');
      await panel.waitForTimeout(500);
      check('Pick from the panel button is on', (await modes()).picking === true);
      await panel.keyboard.press('Escape');
      await panel.waitForTimeout(600);
      check('Esc pressed in the panel ends Pick and says so', (await modes()).picking === false && /^Picking cancelled/.test(await line()), (await line()) + ' ' + JSON.stringify(await modes()));
      // The command palette is closed first; Pick stays on until the next Esc.
      await panel.click('#btn-pick');
      await panel.waitForTimeout(500);
      await panel.keyboard.press('Control+k');
      await panel.waitForTimeout(200);
      await panel.keyboard.press('Escape');
      await panel.waitForTimeout(400);
      check('Esc closes the command palette first and leaves Pick on', (await modes()).picking === true && (await panel.evaluate(() => document.querySelector('#palette').hidden)) === true);
      await panel.keyboard.press('Escape');
      await panel.waitForTimeout(600);
      check('the next Esc ends Pick', (await modes()).picking === false);
      // Builder: "Place on page" was clicked in the panel, so Esc comes to the panel.
      await panel.evaluate(() => show('build'));
      await panel.waitForSelector('.build-card[data-section="hero"]', { timeout: 10000 });
      await panel.click('.build-card[data-section="hero"] >> text=Place on page');
      await panel.waitForTimeout(600);
      check('Builder placing is on', (await modes()).placing === true);
      await panel.keyboard.press('Escape');
      await panel.waitForTimeout(600);
      check('Esc pressed in the panel ends placing, adds nothing and says so', (await modes()).placing === false && (await target.evaluate(() => document.querySelectorAll('[data-df-build]').length)) === 0 && /^Placing cancelled/.test(await line()), (await line()) + ' ' + JSON.stringify(await modes()));
      check('the Builder hint about placing goes with it', !/blue line|Esc to cancel/.test(await panel.locator('#build-state').innerText()), await panel.locator('#build-state').innerText());
      // With nothing going on, Esc leaves the line alone.
      await panel.evaluate(() => status('kept line'));
      await panel.keyboard.press('Escape');
      await panel.waitForTimeout(400);
      check('Esc with no Pick or placing changes nothing', (await line()) === 'kept line');
      // A pick finished on the page needs no Esc: a later Esc in the panel says nothing.
      await panel.click('#btn-pick');
      await panel.waitForTimeout(500);
      // Clicked without bringing the page to the front: beside a real side panel no tab changes, and a tab
      // change would end the mode by itself.
      await target.click('p.note');
      await panel.waitForFunction(() => /^Selected /.test(document.querySelector('#status-text').textContent), null, { timeout: 5000 }).catch(() => {});
      const picked = await line();
      await panel.keyboard.press('Escape');
      await panel.waitForTimeout(400);
      check('after a pick on the page, Esc in the panel leaves the "Selected" line', /^Selected /.test(picked) && (await line()) === picked, picked + ' / ' + (await line()));
      // A reload ends Pick with the old page; a later Esc has nothing to end.
      await panel.click('#btn-pick');
      await panel.waitForTimeout(500);
      await target.reload();
      await panel.waitForFunction(() => /^Page navigated/.test(document.querySelector('#status-text').textContent), null, { timeout: 8000 }).catch(() => {});
      const navLine = await line();
      await panel.keyboard.press('Escape');
      await panel.waitForTimeout(500);
      check('after a reload, Esc in the panel leaves the line alone', /^Page navigated/.test(navLine) && (await line()) === navLine, navLine + ' / ' + (await line()));
      await panel.close();
      await target.close();
    }

    if (run('BuilderFull')) {
      // At the section limit "Place on page" does not start: it says why, and nothing is added.
      const { panel, target, tabId } = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/ai-evidence`);
      await panel.evaluate(() => show('build'));
      await panel.waitForSelector('.build-card[data-section="hero"]', { timeout: 10000 });
      // Filled through the same call "Add at the end" uses; clicking it 200 times takes minutes.
      await panel.evaluate(async () => {
        const spec = builderSpec(DFSections.byId('hero'), { vars: null });
        for (let i = 0; i < 200; i++) await call('builderInsert', spec, {});
      });
      const count = () => target.evaluate(() => document.querySelectorAll('[data-df-build]').length);
      const before = await count();
      await panel.click('.build-card[data-section="hero"] >> text=Place on page');
      await panel.waitForFunction(() => /^Could not start/.test(document.querySelector('#build-state').textContent), null, { timeout: 5000 }).catch(() => {});
      const placing = (await env.sw.evaluate(async (t) => (await chrome.scripting.executeScript({ target: { tabId: t }, world: 'ISOLATED', func: () => window.__DF.builderState().placing }))[0].result, tabId)) === true;
      const hint = await panel.locator('#build-state').innerText();
      check('at 200 sections "Place on page" does not start and says why', before === 200 && !placing && /already 200 sections/.test(hint), before + ' ' + placing + ' ' + hint);
      await panel.keyboard.press('Escape');
      await panel.waitForTimeout(400);
      check('Esc then changes nothing and adds nothing', (await count()) === 200 && (await panel.locator('#build-state').innerText()) === hint);
      await panel.close();
      await target.close();
    }

    /* ---------- no Pick shortcut: Home and Settings say so and open the page where it is set ---------- */
    if (run('PickKey')) {
      const { panel, target } = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/ai-evidence`);
      // Chrome's own shortcuts page sets the key, as a person would there. Edge starts with it unset.
      const cfg = await env.ctx.newPage();
      await cfg.goto('chrome://extensions/shortcuts');
      const setKey = (k) => cfg.evaluate(([id, key]) => new Promise((res, rej) => chrome.developerPrivate.updateExtensionCommand({ extensionId: id, commandName: 'pick-element', keybinding: key }, () => (chrome.runtime.lastError ? rej(new Error(chrome.runtime.lastError.message)) : res()))), [env.id, k]);
      const keyNow = () => panel.evaluate(async () => ((await chrome.commands.getAll()).find((c) => c.name === 'pick-element') || {}).shortcut || '');
      const was = await keyNow();
      const NOTE = 'The Pick shortcut is not set. Set it at chrome://extensions/shortcuts.';
      const home = async () => {
        await panel.evaluate(() => show('home'));
        await panel.waitForFunction(() => /Ready on|access/.test(document.querySelector('.home-status').textContent), null, { timeout: 8000 }).catch(() => {});
        await panel.waitForTimeout(300);
      };
      const settings = async () => {
        await panel.evaluate(() => show('settings'));
        await panel.waitForTimeout(300);
      };
      // The texts that name the Pick key: the Welcome card, Inspect's first steps and the palette.
      const keyTexts = async () => {
        await panel.evaluate(() => Object.assign(DF.state.settings, { seenWelcome: false, onboarded: false }));
        await home();
        const welcome = await panel.locator('.home-welcome li').nth(1).innerText();
        await panel.evaluate(() => show('inspect'));
        await panel.waitForTimeout(300);
        const inspect = await panel.locator('.card.intro li').first().innerText();
        const palette = await panel.evaluate(() => {
          openPal();
          palIn.value = 'Inspect element';
          renderPal();
          const kbd = [...document.querySelectorAll('#pal-list li')].find((li) => /Inspect element/.test(li.textContent)).querySelector('kbd').textContent;
          pal.hidden = true;
          return kbd;
        });
        await panel.evaluate(() => Object.assign(DF.state.settings, { seenWelcome: true, onboarded: true }));
        return { welcome, inspect, palette };
      };
      const opens = async (sel) => {
        if (!(await panel.locator(sel + ' button').count())) return 'no button';
        const next = env.ctx.waitForEvent('page', { timeout: 5000 }).catch(() => null);
        await panel.click(sel + ' button');
        const p = await next;
        const url = p ? p.url() : '';
        if (p) await p.close();
        return url;
      };
      try {
        await setKey('Ctrl+Shift+U');
        let t = await keyTexts();
        check('with Ctrl+Shift+U set, Welcome, Inspect and the palette name Ctrl+Shift+U', /or Ctrl\+Shift\+U to pick an element\.$/.test(t.welcome) && /\(or Ctrl\+Shift\+U\)/.test(t.inspect) && t.palette === 'Ctrl+Shift+U', JSON.stringify(t));
        await setKey('Alt+Shift+P');
        t = await keyTexts();
        check('with another key set, they name that key and not Ctrl+Shift+U', /or Alt\+Shift\+P to pick an element\.$/.test(t.welcome) && /\(or Alt\+Shift\+P\)/.test(t.inspect) && t.palette === 'Alt+Shift+P' && !/Ctrl\+Shift\+U/.test(JSON.stringify(t)), JSON.stringify(t));
        await setKey('');
        t = await keyTexts();
        check('with no key, the Welcome card points to Pick and says the shortcut is not set', t.welcome === 'Press Ctrl+K for the command palette, or ⌖ Pick to pick an element. The Pick shortcut is not set.', t.welcome);
        check('with no key, Inspect and the palette name no key', t.inspect === 'Press ⌖ Pick and click anything on the page.' && t.palette === '', JSON.stringify(t));
        await settings();
        check('with no key, the Pick shortcut box in Settings shows no key', (await panel.getAttribute('input[aria-label="Shortcut for Inspect element (pick on page)"]', 'placeholder')) === 'press keys…');
        // Set again while Home is open: the Welcome card follows within a few seconds, with no tab change.
        await panel.evaluate(() => Object.assign(DF.state.settings, { seenWelcome: false }));
        await home();
        await setKey('Ctrl+Shift+U');
        check('a key set while Home is open shows in the Welcome card within a few seconds', await settled(panel, () => /or Ctrl\+Shift\+U to pick an element\.$/.test(document.querySelectorAll('.home-welcome li')[1].textContent), null, 4000));
        await panel.evaluate(() => Object.assign(DF.state.settings, { seenWelcome: true }));
        await home();
        check('with the Pick shortcut set, Home has no shortcut note', (await panel.locator('#home-pick-key').count()) === 0);
        await settings();
        check('with the Pick shortcut set, Settings has no shortcut note', (await panel.locator('#set-pick-key').count()) === 0);
        await setKey('');
        check('Chrome now has no Pick shortcut', (await keyNow()) === '');
        await home();
        const homeNote = panel.locator('.home-hero #home-pick-key');
        check('with no Pick shortcut, Home says so under "Start here"', (await homeNote.count()) === 1 && (await homeNote.innerText()).includes(NOTE), (await homeNote.count()) ? await homeNote.innerText() : 'no note');
        check('the Home note opens the shortcuts page', /^(chrome|edge):\/\/extensions\/shortcuts/.test(await opens('#home-pick-key')));
        await settings();
        const setNote = panel.locator('section:has(h2:text-is("In-panel shortcuts")) #set-pick-key');
        check('with no Pick shortcut, Settings > In-panel shortcuts says so', (await setNote.count()) === 1 && (await setNote.innerText()).includes(NOTE), (await setNote.count()) ? await setNote.innerText() : 'no note');
        check('the Settings note opens the shortcuts page', /^(chrome|edge):\/\/extensions\/shortcuts/.test(await opens('#set-pick-key')));
        // Set in that other tab: the note goes by itself, without a click or a tab change in the panel.
        await setKey('Ctrl+Shift+U');
        check('once the shortcut is set, the note goes within a few seconds', await settled(panel, () => !document.querySelector('#set-pick-key'), null, 4000));
        // Taken away while Settings is open: the panel getting the focus back shows the note. (A test
        // browser sends no focus event of its own here, so the test sends it.)
        await setKey('');
        await panel.evaluate(() => window.dispatchEvent(new Event('focus')));
        check('a shortcut taken away while Settings is open shows the note when the panel gets the focus', await settled(panel, () => !!document.querySelector('#set-pick-key'), null, 1500));
        await setKey('Ctrl+Shift+U');
        await home();
        check('and Home shows no note again', (await panel.locator('#home-pick-key').count()) === 0);
      } finally {
        await setKey(was).catch(() => {});
        await cfg.close();
      }
      await panel.close();
      await target.close();
    }

    /* ---------- the panel works on its own window's tab, whatever window was used last ---------- */
    if (run('OwnWindow')) {
      const { panel, tabId, errors } = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/ai-evidence`);
      const panelWin = await panel.evaluate(async () => (await chrome.windows.getCurrent()).id);
      await followFront(panel, tabId);
      await panel.evaluate(async () => {
        const d = await call('selectBySelector', 'p.note');
        DF.state.h = d.h;
        DF.state.info = d;
        status('Selected ' + d.selectors[0].selector, 'ok');
        show('ai');
      });
      // An answer on the AI tab is about this window's page; another window must not take it away.
      await panel.waitForFunction(() => document.querySelector('.ai-page-q button'), null, { timeout: 15000 });
      await panel.evaluate(() => [...document.querySelectorAll('.ai-page-q button')].find((b) => /slowest network/.test(b.textContent)).click());
      await panel.waitForFunction(() => document.querySelector('#ai-ask-answer .ai-card'), null, { timeout: 15000 });
      // Another window opens with a page of its own and takes the focus.
      const other = await env.sw.evaluate(async (u) => {
        const w = await chrome.windows.create({ url: u, focused: true });
        return { win: w.id, tab: w.tabs[0].id };
      }, `http://127.0.0.1:${fx.demo.port}/`);
      await panel.waitForTimeout(2500);
      const after = await panel.evaluate(async () => ({ tabId: DF.state.tabId, h: DF.state.h, status: document.querySelector('#status-text').textContent, cards: document.querySelectorAll('#ai-ask-answer .ai-card').length, agent: await call('selectedHandle').catch((e) => 'error: ' + e.message), worksOn: DF.state.tabId }));
      check('another window opening a tab leaves this panel on its own tab', after.tabId === tabId && after.worksOn === tabId, JSON.stringify({ tabId, other, after }));
      check('another window opening a tab keeps this panel\'s selection and says nothing', !!after.h && after.h === after.agent && /^Selected p\.note/.test(after.status), JSON.stringify(after));
      check('another window opening a tab keeps the answer on this panel\'s AI tab', after.cards === 1, JSON.stringify(after));
      // The Pick shortcut or "Inspect with DevForge" in the other window is for that window's panel only.
      const picking = () => env.sw.evaluate(async (t) => (await chrome.scripting.executeScript({ target: { tabId: t }, world: 'ISOLATED', func: () => !!(window.__DF && window.__DF.kit.state.picking) }))[0].result, tabId);
      await env.sw.evaluate((w) => self.handOver('pick', w), other.win);
      await panel.waitForTimeout(1500);
      check('the Pick shortcut used in another window does not start Pick in this panel', (await picking()) === false);
      await env.sw.evaluate(() => chrome.storage.session.set({ pendingCommand: { command: 'pick', at: Date.now(), windowId: -5 } }));
      await panel.evaluate((w) => runCommand('pick', w), other.win);
      await panel.waitForTimeout(800);
      const pending = await env.sw.evaluate(async () => (await chrome.storage.session.get('pendingCommand')).pendingCommand || null);
      check("a command for another window leaves that window's waiting command alone", (await picking()) === false && !!pending, JSON.stringify(pending));
      await env.sw.evaluate((w) => self.handOver('pick', w), panelWin);
      await panel.waitForTimeout(1500);
      check('the Pick shortcut used in this window still starts Pick here', (await picking()) === true);
      await panel.evaluate(() => call('stopPick'));
      await env.sw.evaluate((w) => chrome.windows.remove(w), other.win);
      // A tab switch in the panel's own window still clears the selection, as before.
      const mine = await env.ctx.newPage();
      await panel.waitForTimeout(1500);
      check('a tab switch in the panel\'s own window still clears the selection', (await panel.evaluate(() => DF.state.h)) == null);
      await mine.close();
      check('no panel errors', errors.length === 0, errors.join(' | '));
      await panel.close();
    }

    /* ---------- an in-page #link or pushState is not a reload ---------- */
    console.log('\nPanel: in-page navigation');
    if (run('InPageNav')) {
      const { installFakeLM } = require('./fakelm.js');
      const G = require('../lib/aigate.js');
      // A second panel, as in another window, works on another tab and must not drop this tab's answers.
      const other = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/`);
      const { panel, target, errors } = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/ai-evidence`, { initScript: installFakeLM });
      const until = (f, arg, ms = 15000) => panel.waitForFunction(f, arg, { timeout: ms }).catch(() => {});
      const settle = () => new Promise((r) => setTimeout(r, 1500));
      await target.evaluate(() => {
        const a = document.createElement('a');
        a.id = 'df-jump';
        a.href = '#df-far';
        a.textContent = 'jump';
        const far = document.createElement('h2');
        far.id = 'df-far';
        far.style.marginTop = '3000px';
        far.textContent = 'far';
        document.body.prepend(a);
        document.body.append(far);
      });
      await panel.evaluate(async () => {
        const d = await call('selectBySelector', '#lead');
        DF.state.h = d.h;
        DF.state.info = d;
        DFAIRouter.ENABLED.chrome = ['ask'];
        await chrome.storage.session.remove('aiAnswers');
        show('ai');
      });
      await until(() => document.querySelector('#ai-ask-q'));
      const q = 'Why is this heading so dark?';
      const askTask = await panel.evaluate((q) => DFAIEvidence.ask(DF.state.h, q), q);
      await panel.evaluate((reply) => (window.__lm.reply = [JSON.stringify(reply)]), G.factsCard(askTask));
      await panel.fill('#ai-ask-q', q);
      await panel.click('#ai-ask');
      await until(() => /^Verified/.test((document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent));
      await panel.evaluate(() => (document.querySelector('#ai-ask-answer .ai-card').dataset.e2eMark = 'kept'));
      const h0 = await panel.evaluate(() => DF.state.h);
      const kept = () =>
        panel.evaluate(async (h0) => {
          const store = (await chrome.storage.session.get('aiAnswers')).aiAnswers;
          const card = DF.state.aiAsk.card;
          return {
            h: DF.state.h === h0,
            notice: /Page navigated/.test(document.querySelector('#status-text').textContent),
            card: !!card && card.dataset.e2eMark === 'kept',
            answers: store ? Object.keys(store.items || store).length : 0,
          };
        }, h0);
      const ok = (k) => k.h && !k.notice && k.card && k.answers > 0;
      await target.click('#df-jump');
      await settle();
      const k1 = await kept();
      const keptEntry = await panel.evaluate(async () => Object.values((await chrome.storage.session.get('aiAnswers')).aiAnswers || {})[0]);
      check('a click on an in-page #link keeps the selection, the AI card and the kept answers, with no navigation notice', ok(k1) && /#df-far$/.test(target.url()), JSON.stringify(k1));
      await target.click('#df-jump');
      await settle();
      const k2 = await kept();
      check('the same #link clicked again (Chrome sends no address) keeps them too', ok(k2), JSON.stringify(k2));
      await target.evaluate(() => (location.hash = 'lead'));
      await settle();
      const k3 = await kept();
      check('a script that sets location.hash keeps them too', ok(k3), JSON.stringify(k3));
      await panel.evaluate(() => show('inspect'));
      await until(() => document.querySelector('#insp-q'));
      await panel.evaluate(() => show('ai'));
      await until(() => document.querySelector('#ai-ask-answer .ai-card'), undefined, 5000);
      const shown = await panel.evaluate(() => (document.querySelector('#ai-ask-answer .ai-card') || { dataset: {} }).dataset.e2eMark);
      check('after the #link the AI tab still shows the same answer', shown === 'kept', String(shown));

      // A real reload is still a new page.
      await target.reload();
      await until(() => !DF.state.h && /Page navigated/.test(document.querySelector('#status-text').textContent), undefined, 10000);
      const re = await panel.evaluate(async () => ({ h: DF.state.h, status: document.querySelector('#status-text').textContent, card: !!DF.state.aiAsk.card, store: (await chrome.storage.session.get('aiAnswers')).aiAnswers }));
      const left = (st) => (st ? Object.keys(st.items || st).length : 0);
      check('a reload still clears the selection and shows the navigation notice', !re.h && /Page navigated/.test(re.status), JSON.stringify(re).slice(0, 300));
      check("a reload drops the AI card and the tab's kept answers", !re.card && left(re.store) === 0, JSON.stringify(re).slice(0, 300));

      // An app that changes its address with pushState keeps the document: the answer was about the old
      // view and goes, but the picked element is still there, so it stays picked.
      const askAgain = async () => {
        await panel.evaluate(async () => {
          const d = await call('selectBySelector', '#lead');
          DF.state.h = d.h;
          DF.state.info = d;
          status('');
          show('ai');
        });
        await until(() => document.querySelector('#ai-ask-q'));
        await panel.click('#ai-ask');
        await until(() => /^Verified/.test((document.querySelector('#ai-ask-answer .ai-verdict') || {}).textContent));
      };
      await askAgain();
      await target.evaluate(() => history.pushState({}, '', '/ai-evidence/other-view'));
      await until(() => /without loading again/.test(document.querySelector('#status-text').textContent), undefined, 10000);
      const spa = await panel.evaluate(async () => ({ h: DF.state.h, status: document.querySelector('#status-text').textContent, card: !!DF.state.aiAsk.card, store: (await chrome.storage.session.get('aiAnswers')).aiAnswers }));
      check('pushState in a single-page app keeps the picked element and says the page did not load again', !!spa.h && /without loading again/.test(spa.status) && !/reload/.test(spa.status), JSON.stringify(spa).slice(0, 300));
      check('pushState drops the answer about the old view', !spa.card && left(spa.store) === 0, JSON.stringify(spa).slice(0, 300));

      // A plain link to another address is a new page as well.
      await target.evaluate(() => history.replaceState({}, '', '/ai-evidence'));
      await settle();
      await panel.evaluate(() => status(''));
      await target.goto(`http://127.0.0.1:${fx.demo.port}/ai-evidence?next=1`);
      await until(() => !DF.state.h && /Page navigated/.test(document.querySelector('#status-text').textContent), undefined, 10000);
      const nx = await panel.evaluate(() => ({ h: DF.state.h, status: document.querySelector('#status-text').textContent }));
      check('a link to another address clears the selection with the navigation notice', !nx.h && /Page navigated/.test(nx.status), JSON.stringify(nx));

      // A reload still loading when the user switches tabs is settled then, as a new page: its answers go.
      await target.goto(`http://127.0.0.1:${fx.vuln.port}/pc-slow`);
      await panel.evaluate(async (entry) => {
        await call('selectBySelector', 'h1');
        await chrome.storage.session.set({ aiAnswers: { 'e2e-slow': { ...entry, tabId: DF.state.tabId } } });
      }, keptEntry);
      const reloading = target.reload();
      await new Promise((r) => setTimeout(r, 300));
      const away = await env.ctx.newPage();
      await reloading;
      await new Promise((r) => setTimeout(r, 1500));
      const slow = await panel.evaluate(async () => Object.keys((await chrome.storage.session.get('aiAnswers')).aiAnswers || {}));
      await away.close();
      check('a reload interrupted by a tab switch still drops the reloaded tab\'s answers', !!keptEntry && slow.length === 0, JSON.stringify(slow));

      // A call into the new page that lands while the reload is being settled must not make it look
      // like the old page. The call is made at the worst moment: just before the page is asked.
      await panel.evaluate(async (entry) => {
        await call('selectBySelector', 'h1');
        await chrome.storage.session.set({ aiAnswers: { 'e2e-race': { ...entry, tabId: DF.state.tabId } } });
        const plain = exec;
        window.__plainExec = plain;
        window.exec = async (f, ...rest) => {
          if (!window.__raced && /performance\.timeOrigin\)?$/.test(String(f).trim())) {
            window.__raced = true;
            await call('selectBySelector', 'h1');
          }
          return plain(f, ...rest);
        };
      }, keptEntry);
      await target.reload();
      await new Promise((r) => setTimeout(r, 1500));
      const race = await panel.evaluate(async () => {
        window.exec = window.__plainExec;
        return { raced: !!window.__raced, keys: Object.keys((await chrome.storage.session.get('aiAnswers')).aiAnswers || {}) };
      });
      check('a call into the new page during the reload does not keep the old page\'s answers', race.raced && race.keys.length === 0, JSON.stringify(race));
      check('no Trusted Types refusals or panel errors', (await panel.evaluate(() => (window.__ttv || []).length)) === 0 && errors.length === 0, errors.join(' | '));
      await other.panel.close();
      await target.close();
      await panel.close();
    }

    /* ---------- long tables: the header stays on top while scrolling ---------- */
    console.log('\nTables: sticky header');
    if (run('Tables')) {
      const { panel, target } = await openPanel(env, vuln);
      for (const density of ['comfortable', 'compact']) {
        const r = await panel.evaluate((density) => {
          document.documentElement.dataset.density = density;
          const rows = Array.from({ length: 60 }, (_, i) => ['https://example.com/path/' + i, 'Row ' + i]);
          document.querySelector('#view').replaceChildren(h('div', null, 'Above the table'), table(['href', 'text'], rows), h('div', { class: 'table-scroll' }, table(['inner', 'x'], rows)));
          const main = document.querySelector('main');
          main.scrollTop = 500;
          const top = main.getBoundingClientRect().top;
          const th = document.querySelector('#view > table th').getBoundingClientRect();
          // Just below the top edge of the scroll area there must be header, not a row passing under it.
          const hit = document.elementFromPoint(th.left + 4, top + 1);
          const box = document.querySelector('.table-scroll');
          box.scrollIntoView({ block: 'center' });
          box.scrollTop = 300;
          const inner = document.elementFromPoint(box.getBoundingClientRect().left + 4, box.getBoundingClientRect().top + 2);
          return { gap: Math.round(th.top - top), hit: hit && hit.closest('th, td') && hit.closest('th, td').tagName, inner: inner && inner.closest('th, td') && inner.closest('th, td').tagName };
        }, density);
        check(density + ': the table header sits at the top edge of the panel with no rows above it', r.gap === 0 && r.hit === 'TH', JSON.stringify(r));
        check(density + ': inside a scroll box the header sits at the top of the box', r.inner === 'TH', JSON.stringify(r));
        // The Security scan banner and selection bar reach the edges of the scroll area the same way.
        const bars = await panel.evaluate(() => {
          const rows = Array.from({ length: 60 }, (_, i) => h('p', null, 'Finding ' + i));
          document.querySelector('#view').replaceChildren(h('div', null, h('div', { class: 'sec-banner' }, 'Scan banner'), ...rows, h('div', { class: 'sec-selbar' }, 'Selection bar')));
          const main = document.querySelector('main');
          main.scrollTop = 300;
          const m = main.getBoundingClientRect();
          const width = main.clientWidth;
          const b = document.querySelector('.sec-banner').getBoundingClientRect();
          const s = document.querySelector('.sec-selbar').getBoundingClientRect();
          return { top: Math.round(b.top - m.top), left: Math.round(b.left - m.left), right: Math.round(m.left + width - b.right), bottom: Math.round(m.top + main.clientHeight - s.bottom), selLeft: Math.round(s.left - m.left) };
        });
        check(density + ': the scan banner and selection bar sit flush with the edges of the panel', Object.values(bars).every((n) => n === 0), JSON.stringify(bars));
      }
      await panel.evaluate(() => { delete document.documentElement.dataset.density; });
      await target.close();
      await panel.close();
    }

    /* ---------- recreate (advanced build) and home ---------- */
    console.log('\nRecreate: token-aware build, and Home dashboard');
    if (run('Recreate')) {
      const { panel, target } = await openPanel(env, vuln);
      await target.evaluate(() => {
        const chip = (n) => '<span style="display:inline-block;padding:' + (2 + n) + 'px 8px;margin:2px;background-color:#336699;border:1px solid #224466;color:#ffffff">tag ' + n + '</span>';
        document.body.insertAdjacentHTML('afterbegin', '<section id="rc-card" style="width:300px;padding:16px;background-color:#ffffff"><h2 style="margin:0 0 8px">Card</h2>' + chip(1) + chip(2) + chip(3) + '</section>');
      });
      await panel.evaluate(async () => {
        const d = await call('selectBySelector', '#rc-card');
        DF.state.h = d.h;
        DF.state.info = d;
        show('recreate');
      });
      await panel.waitForSelector('#re-name');
      await panel.click('button:has-text("Recreate & compare")');
      await panel.waitForSelector('#re-adv-run', { timeout: 60000 });
      check('the Recreate result offers the advanced token-aware build', await panel.locator('#re-adv-run').isVisible());
      const resultText = await panel.locator('#view').innerText();
      check('the similarity score is explained without repeating its own name', !/similarity\s*-\s*layout similarity/i.test(resultText) && !/Layout similarity: share/.test(resultText) && /not a pixel diff/.test(resultText), (resultText.match(/.{0,80}similarity.{0,120}/gi) || []).join(' || '));
      await panel.click('#re-adv-run');
      await panel.waitForSelector('#re-adv-css', { timeout: 60000 });
      const css = await panel.locator('#re-adv-css').innerText();
      check('repeated colours became custom properties', /--color-\d: rgb\(51, ?102, ?153\)/.test(css) && /var\(--color-\d\)/.test(css), css.slice(0, 500));
      const verdict = await panel.locator('#re-adv-out [role="status"]').innerText();
      check('the token-aware build is measured against the original and matches', /matches the standard one/.test(verdict), verdict);

      // A side with a style but a zero width must stay zero in the copy (the browser default width is 3px).
      await target.evaluate(() => {
        document.body.insertAdjacentHTML('afterbegin', '<div id="rc-line" style="border-style:solid;border-width:0 0 2px 0;border-color:#224466;outline:0 solid red">underlined</div>');
      });
      const widths = await panel.evaluate(async () => {
        const d = await call('selectBySelector', '#rc-line');
        const rec = await call('recreate', d.h, { pin: 'none' });
        const box = document.createElement('div');
        for (const [p, v] of Object.entries(rec.tree.style)) box.style.setProperty(p, v);
        document.body.append(box);
        const cs = getComputedStyle(box);
        const out = [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth, cs.outlineWidth].join(' ');
        box.remove();
        return out;
      });
      check('a solid border with zero-width sides is copied with those sides still zero', widths === '0px 0px 2px 0px 0px', widths);
      // A link does not inherit its colour: Chrome gives it its own. So a white link inside white text
      // must still carry its colour, or the copy shows Chrome's link blue.
      await target.evaluate(() => {
        document.body.insertAdjacentHTML('afterbegin', '<style>#rc-links a { color: inherit }</style><div id="rc-links" style="color:#fff;background:#123"><a href="/x">white link</a> and text</div>');
      });
      const linkColour = await panel.evaluate(async () => {
        const d = await call('selectBySelector', '#rc-links');
        const rec = await call('recreate', d.h, { pin: 'none' });
        const a = rec.tree.children.find((c) => c.tag === 'a');
        return a ? a.style.color || '(none)' : 'no link';
      });
      check('a link that matches the colour around it keeps its colour in the copy', linkColour === 'rgb(255, 255, 255)', linkColour);
      await target.close();
      await panel.close();
    }
    if (run('Home')) {
      const { panel, target } = await openPanel(env, vuln);
      await panel.evaluate(() => show('home'));
      await panel.waitForSelector('#home-card-access');
      for (const id of ['access', 'owner', 'sec', 'perf', 'data']) check('Home shows the ' + id + ' card', (await panel.locator('#home-card-' + id).count()) === 1);
      check('the access card says all sites are allowed', /All sites allowed/.test(await panel.locator('#home-card-access').innerText()));
      await panel.setViewportSize({ width: 800, height: 800 });
      const gaps = await panel.evaluate(() => {
        const r = [...document.querySelectorAll('.home-glance > .home-card')].map((c) => c.getBoundingClientRect());
        const next = r.find((x) => x.top > r[0].bottom);
        return { across: Math.round(r[1].left - r[0].right), down: next ? Math.round(next.top - r[0].bottom) : null };
      });
      check('the Home cards have the same space between rows as between columns', gaps.down !== null && gaps.across === gaps.down, JSON.stringify(gaps));
      // No row may end in an empty cell, and the cards in one row are the same height.
      const holes = [];
      for (const w of [370, 480, 640, 800, 1000, 1280]) {
        await panel.setViewportSize({ width: w, height: 800 });
        holes.push(...(await panel.evaluate((w) => {
          const out = [];
          for (const sel of ['.home-glance', '.home-grid']) {
            const box = document.querySelector(sel).getBoundingClientRect();
            const rows = new Map();
            for (const c of document.querySelector(sel).children) {
              const r = c.getBoundingClientRect();
              const k = Math.round(r.top);
              rows.set(k, [...(rows.get(k) || []), r]);
            }
            for (const [top, cards] of rows) {
              const right = Math.max(...cards.map((r) => r.right));
              if (box.right - right > 1) out.push(w + 'px ' + sel + ' row at ' + top + ' ends ' + Math.round(box.right - right) + 'px short');
              if (new Set(cards.map((r) => Math.round(r.height))).size > 1) out.push(w + 'px ' + sel + ' row at ' + top + ' has cards of different heights');
            }
          }
          return out;
        }, w)));
      }
      check('Home rows end at the right edge with no empty cell, and cards in a row match in height', holes.length === 0, holes.join('; '));
      check('Home offers Prototype, contrast and bundle shortcuts', (await panel.locator('.home-tile:has-text("Prototype a change")').count()) === 1 && (await panel.locator('.home-tile:has-text("colour contrast")').count()) === 1 && (await panel.locator('.home-tile:has-text("page bundle")').count()) === 1);
      await target.close();
      await panel.close();
    }

    /* ---------- Home follows the page in front ---------- */
    console.log('\nHome: follows the page in front');
    if (run('HomePage')) {
      const demo = `http://127.0.0.1:${fx.demo.port}`;
      const site2 = `http://127.0.0.1:${fx.vuln.port}`;
      const { panel, target, tabId, errors } = await openPanel(env, demo + '/ai-evidence');
      await followFront(panel, tabId);
      const says = () => panel.evaluate(() => document.querySelector('.home-status').textContent.trim());
      const until = (re, ms = 6000) => settled(panel, (r) => new RegExp(r).test(document.querySelector('.home-status').textContent), re, ms);
      const host = (u) => 'Ready on ' + new URL(u).host + '$';
      // Limited to the first site, so the Site access card depends on the page in front as well.
      await panel.evaluate(async (o) => {
        const saltIn = async () => { const s = (await chrome.storage.local.get('installSalt')).installSalt; return !!s && DFKeep.keyFor('x') === 'k' + DFHash.sha256(s + '|x').slice(0, 24); };
        for (let i = 0; i < 100 && !(await saltIn()); i++) await new Promise((r) => setTimeout(r, 100));
        const f = { t: Date.now() - 1000, lcp: 3210, fcp: 1100, ttfb: 300, inp: null, cls: 0.02 };
        await chrome.storage.local.set({ perfHistory: { [DFKeep.keyFor(DFPerfHist.keyFor(o + '/ai-evidence'))]: [f] } });
        const report = { version: 2, id: 'home-page-001', target: o + '/', scannedAt: new Date().toISOString(), findings: [] };
        await saveToWorkspace('security', 'demo scan', report);
        Object.assign(DF.state.settings, { seenWelcome: true });
        show('home');
      }, demo);
      check('Home names the page it was opened on', await until(host(demo)), await says());
      const cards = () => panel.evaluate(() => Object.fromEntries(['access', 'sec', 'perf', 'owner', 'data'].map((k) => [k, (document.querySelector('#home-card-' + k) || {}).innerText || ''])));
      await settled(panel, () => !!document.querySelector('#home-card-data'), null, 8000);
      let c = await cards();
      check('the security and performance cards show what is known about that page', /Last scan/.test(c.sec) && /LCP/.test(c.perf), JSON.stringify(c));
      // Marks a card that has nothing to do with the page, and scrolls: neither may change on a tab switch.
      await panel.setViewportSize({ width: 400, height: 500 });
      await panel.evaluate(() => {
        document.querySelector('#home-card-owner').dataset.e2eMark = 'same';
        document.querySelector('.home-grid').dataset.e2eMark = 'same';
        document.querySelector('main').scrollTop = 300;
      });
      const top = await panel.evaluate(() => document.querySelector('main').scrollTop);

      const open = async (url) => {
        const next = env.ctx.waitForEvent('page');
        await panel.evaluate((u) => chrome.tabs.create({ url: u }), url);
        return next;
      };
      const keys = await open('chrome://extensions/shortcuts');
      check('with a browser page in front, Home no longer says it is ready on the last site', await until('^(?!.*Ready on).*(cannot run|do not allow)'), await says());
      check('and shows it as a warning', await settled(panel, () => !!document.querySelector('.home-status.sev-warn'), null, 3000));
      await settled(panel, () => /No saved scan/.test(document.querySelector('#home-card-sec').innerText), null, 5000);
      c = await cards();
      check('the security and performance cards let go of the last page too', /No saved scan/.test(c.sec) && /No readings/.test(c.perf), JSON.stringify(c));
      const kept = await panel.evaluate(() => ({ owner: document.querySelector('#home-card-owner').dataset.e2eMark, grid: document.querySelector('.home-grid').dataset.e2eMark, top: document.querySelector('main').scrollTop, n: document.querySelectorAll('#home-glance > .home-card').length }));
      check('the rest of Home is not drawn again and keeps its place', kept.owner === 'same' && kept.grid === 'same' && kept.n === 6 && Math.abs(kept.top - top) < 80 && top > 0, JSON.stringify({ kept, top }));
      await panel.bringToFront();
      check('back on the first tab, Home is ready on its site again', (await until(host(demo))) && (await settled(panel, () => !!document.querySelector('.home-status.sev-ok'), null, 3000)), await says());
      await settled(panel, () => /Last scan/.test(document.querySelector('#home-card-sec').innerText), null, 5000);
      c = await cards();
      check('and its cards are back', /Last scan/.test(c.sec) && /LCP/.test(c.perf), JSON.stringify(c));
      await keys.close();

      // Site access limited to the first site.
      await panel.evaluate((o) => Object.assign(DF.state.settings, { allowAllSites: false, siteAllowlist: [o] }), demo);
      const second = await open(site2 + '/');
      check('a site that is not on the list is named as such', await until('Site access is limited'), await says());
      await settled(panel, () => !!document.querySelector('#home-allow-site'), null, 5000);
      c = await cards();
      check('the Site access card offers the site in front', c.access.includes('(' + site2 + ')') && /Allow this site/.test(c.access), c.access);
      await panel.bringToFront();
      await until(host(demo));
      await settled(panel, () => !document.querySelector('#home-allow-site'), null, 5000);
      c = await cards();
      check('back on the first site it offers nothing', !/Allow this site/.test(c.access), c.access);
      await panel.evaluate(() => Object.assign(DF.state.settings, { allowAllSites: true, siteAllowlist: [] }));
      await second.close();

      // The same tab goes to another site.
      await target.goto(site2 + '/');
      check('the same tab on another site: Home names the new site', await until(host(site2)), await says());
      // A page whose load does not finish for a while is named as soon as its address is known.
      await target.goto(demo + '/ai-evidence');
      await until(host(demo));
      const slow = target.goto(site2 + '/late-image').catch(() => {});
      const early = await until(host(site2), 4000);
      check('a page still loading its pictures is named before the load ends', early && (await target.evaluate(() => document.readyState)) !== 'complete', await says());
      await slow;
      await target.goto(demo + '/ai-evidence');
      check('and back', await until(host(demo)), await says());
      // Chrome gives no address for its own pages, so this one is known only when its load ends.
      await target.goto('chrome://version');
      check('the same tab on a browser page: Home no longer says ready', await until('^(?!.*Ready on).*(cannot run|do not allow)'), await says());
      await target.goto(demo + '/ai-evidence');
      await until(host(demo));

      // Two quick switches: a slow answer about the first page must not land over the second.
      const other = await open(site2 + '/');
      await until(host(site2));
      await panel.evaluate(() => {
        const real = DFStore.allItems;
        let n = 0;
        window.__realItems = real;
        DFStore.allItems = async () => {
          const late = n++ === 0;
          const r = await real();
          if (late) await new Promise((f) => setTimeout(f, 1500));
          return r;
        };
        const plain = exec;
        window.__plainExec = plain;
        let m = 0;
        window.exec = async (f, ...rest) => {
          const r = await plain(f, ...rest);
          if (/location\.href$/.test(String(f)) && m++ === 0) await new Promise((r) => setTimeout(r, 1500));
          return r;
        };
      });
      await panel.bringToFront();
      await panel.waitForTimeout(400);
      await other.bringToFront();
      await panel.waitForTimeout(2500);
      c = await cards();
      const last = await says();
      await panel.evaluate(() => {
        DFStore.allItems = window.__realItems;
        window.exec = window.__plainExec;
      });
      check('after two quick switches Home shows the page in front, not the slower answer', /No saved scan/.test(c.sec) && last.endsWith(new URL(site2).host), last + ' ' + JSON.stringify(c));

      // Another DevForge tab is not touched by any of this.
      await panel.evaluate(() => {
        show('guide');
        document.querySelector('#view').firstChild.dataset.e2eMark = 'same';
      });
      await panel.bringToFront();
      await panel.waitForTimeout(800);
      check('with another tab of the panel open, a switch does not bring Home back', await panel.evaluate(() => DF.state.tab === 'guide' && pageReaders.length === 0 && document.querySelector('#view').firstChild.dataset.e2eMark === 'same' && !document.querySelector('.home-status')));
      await panel.evaluate(async () => {
        for (const it of await DFStore.rawItems()) if (it.title === 'demo scan') await DFStore.deleteItem(it.id);
        await chrome.storage.local.remove('perfHistory');
      });
      check('no panel errors', errors.length === 0, errors.join(' | '));
      await other.close();
      await target.close();
      await panel.close();
    }

    /* ---------- owner: step-up verification, passphrase change ---------- */
    console.log('\nOwner mode: re-verification and passphrase change');
    if (run('Owner')) {
      const { panel, target } = await openPanel(env, vuln);
      const OLD = 'correct horse battery staple';
      const NEW = 'purple giraffe window lantern';
      await panel.evaluate(async (pw) => {
        for (const it of await DFStore.rawItems()) await DFStore.deleteItem(it.id);
        await DFOwnerSession.workspaceInit();
        await DFOwnerSession.setup(pw);
        await saveToWorkspace('note', 'Rekey test item', { text: 'internal-secret-note', n: 7 });
        await DFOwnerSession.workspaceSealAll();
        await DFOwnerSession.sealTechnical('tech-0001', { host: 'a.test', level: 'passive', at: new Date().toISOString() }, { headers: { server: 'nginx-secret' } });
        await DFOwnerSession.authorizeOrigin('https://staging.example.com', true);
      }, OLD);
      check('setup: unlocked and freshly verified', await panel.evaluate(() => DFOwnerSession.isUnlocked() && DFOwnerSession.isFresh()));
      check('a fresh verification does not prompt again', (await panel.evaluate(() => ownerStepUp('x'))) === true);

      // make the verification look 6 minutes old
      await panel.evaluate(() => {
        window.__realNow = Date.now;
        const skew = 6 * 60 * 1000;
        Date.now = () => window.__realNow() + skew;
      });
      check('after 5 minutes it is no longer fresh', (await panel.evaluate(() => DFOwnerSession.isFresh())) === false);
      await panel.evaluate(() => {
        window.__stepUp = ownerStepUp('Test action.');
      });
      await panel.waitForSelector('#owner-stepup-pass');
      check('a sensitive action asks for the passphrase again (modal dialog)', (await panel.locator('.owner-stepup[role="dialog"][aria-modal="true"]').count()) === 1);
      await panel.fill('#owner-stepup-pass', 'wrong passphrase here');
      await panel.click('#owner-stepup-go');
      await panel.waitForFunction(() => /not correct/.test(((document.querySelector('#owner-stepup-msg') || {}).textContent || '')));
      check('a wrong passphrase is refused and stays on the dialog', (await panel.locator('.owner-stepup').count()) === 1);
      await panel.fill('#owner-stepup-pass', OLD);
      await panel.click('#owner-stepup-go');
      check('the right passphrase resolves it and closes the dialog', (await panel.evaluate(() => window.__stepUp)) === true && (await panel.locator('.owner-stepup').count()) === 0);
      check('…and it is fresh again', await panel.evaluate(() => DFOwnerSession.isFresh()));
      await panel.evaluate(() => {
        window.__stepUp = ownerStepUp('Test action.');
      });
      // cancelled via Escape
      await panel.evaluate(() => {
        Date.now = () => window.__realNow() + 20 * 60 * 1000;
      });
      await panel.evaluate(() => {
        window.__stepUp2 = ownerStepUp('Another action.');
      });
      await panel.waitForSelector('#owner-stepup-pass');
      await panel.click('#owner-stepup-cancel');
      check('cancelling returns false and leaves nothing on screen', (await panel.evaluate(() => window.__stepUp2)) === false && (await panel.locator('.owner-stepup').count()) === 0);
      await panel.evaluate(() => {
        Date.now = window.__realNow;
      });

      await panel.evaluate(() => show('owner'));
      await panel.waitForSelector('#owner-change-go', { state: 'attached' });
      await panel.evaluate(() => (document.querySelector('#owner-cur').closest('details').open = true));
      await panel.fill('#owner-cur', 'not the passphrase');
      await panel.fill('#owner-new', NEW);
      await panel.fill('#owner-new2', NEW);
      await panel.click('#owner-change-go');
      await panel.waitForFunction(() => ((document.querySelector('#owner-change-msg') || {}).textContent || '').length > 0);
      check('changing the passphrase needs the current one', /not correct/.test(await panel.locator('#owner-change-msg').innerText()));
      await panel.fill('#owner-cur', OLD);
      await panel.fill('#owner-new', 'short');
      await panel.fill('#owner-new2', 'short');
      await panel.click('#owner-change-go');
      await panel.waitForFunction(() => ((document.querySelector('#owner-change-msg') || {}).textContent || '').length > 0);
      check('a weak new passphrase is refused', /at least 12/.test(await panel.locator('#owner-change-msg').innerText()));
      await panel.fill('#owner-cur', OLD);
      await panel.fill('#owner-new', OLD);
      await panel.fill('#owner-new2', OLD);
      await panel.click('#owner-change-go');
      await panel.waitForFunction(() => ((document.querySelector('#owner-change-msg') || {}).textContent || '').length > 0);
      check('the new passphrase must differ from the old one', /different/.test(await panel.locator('#owner-change-msg').innerText()));
      await panel.fill('#owner-cur', OLD);
      await panel.fill('#owner-new', NEW);
      await panel.fill('#owner-new2', NEW);
      await panel.click('#owner-change-go');
      await panel.waitForFunction(() => ((document.querySelector('#owner-change-ok') || {}).textContent || '') || ((document.querySelector('#owner-change-msg') || {}).textContent || ''), null, { timeout: 90000 });
      check('the change succeeds and says what was re-sealed', /Re-sealed 1 diagnostic record/.test(await panel.locator('#owner-change-ok').innerText()), (await panel.locator('#owner-change-ok').innerText()) + ' / ' + (await panel.locator('#owner-change-msg').innerText()));
      check('the password fields are cleared afterwards', (await panel.inputValue('#owner-cur')) === '' && (await panel.inputValue('#owner-new')) === '');

      await panel.evaluate(() => DFOwnerSession.lock());
      const oldTry = await panel.evaluate((pw) => DFOwnerSession.unlock(pw).then(() => 'unlocked', (e) => e.message), OLD);
      check('the old passphrase no longer unlocks', /not correct/.test(oldTry), oldTry);
      const newTry = await panel.evaluate((pw) => DFOwnerSession.unlock(pw).then(() => 'unlocked', (e) => e.message), NEW);
      check('the new passphrase unlocks', newTry === 'unlocked', newTry);
      const after = await panel.evaluate(async () => ({
        items: (await DFStore.allItems()).map((i) => ({ title: i.title, text: i.payload && i.payload.text, locked: !!i.locked })),
        tech: await DFOwnerSession.openTechnical('tech-0001'),
        origins: (await DFOwnerSession.originsList()).map((o) => o.origin),
        ws: DFOwnerSession.workspaceActive(),
        raw: JSON.stringify(await chrome.storage.local.get(null)) + JSON.stringify(await DFStore.rawItems()),
      }));
      check('Workspace items still open and are still encrypted at rest', after.items.some((i) => i.title === 'Rekey test item' && i.text === 'internal-secret-note') && after.ws === true && !/internal-secret-note|Rekey test item/.test(after.raw));
      check('sealed diagnostics survived the change', after.tech.headers.server === 'nginx-secret');
      check('the authorised-site list survived the change', after.origins.includes('https://staging.example.com'));
      await panel.evaluate(() => DFOwnerSession.lock());
      const locked = await panel.evaluate(async () => (await DFStore.allItems()).filter((i) => i.title === 'Rekey test item').length);
      check('locked again: the item is sealed', locked === 0);
      await target.close();
      await panel.close();
    }

    /* ---------- version shown to people ---------- */
    console.log('\nVersion');
    if (run('Version')) {
      const label = manifest.version_name || manifest.version;
      check('the toolbar tooltip names the version', (await env.sw.evaluate(() => chrome.action.getTitle({}))) === 'Open DevForge ' + label);
      const { panel } = await openPanel(env, vuln);
      check('the header badge shows the version from the manifest', (await panel.locator('#version').innerText()) === 'v' + label);
      for (const theme of ['dark', 'light']) {
        await panel.evaluate((t) => setTheme(t), theme);
        const box = await panel.locator('#version').boundingBox();
        check('the badge is visible in the ' + theme + ' theme', box && box.width > 20 && box.height > 8, JSON.stringify(box));
      }
      await panel.evaluate(() => call('ping'));
      await panel.click('#btn-palette');
      await panel.fill('#pal-input', 'about');
      await panel.keyboard.press('Enter');
      await panel.waitForSelector('#about');
      check('"About DevForge" in the palette opens Settings with focus on the About card', await panel.evaluate(() => DF.state.tab === 'settings' && document.activeElement === document.querySelector('#about h2')));
      check('opening the About card does not run anything in the tab', (await panel.locator('#about-agent').innerText()) === 'not checked');
      await panel.click('#about-check');
      await panel.waitForFunction(() => /matches|older|not loaded|cannot/.test((document.querySelector('#about-agent') || {}).textContent || ''));
      const about = await panel.locator('#about').innerText();
      check('the About card lists the version, version name and agent version', about.includes(manifest.version) && about.includes(label) && /Page agent version\s+\d+/.test(about), about);
      check('the About card says the agent in the tab matches the panel', /matches the panel/.test(await panel.locator('#about-agent').innerText()));
      await panel.close();
    }

    /* ---------- Shortcut fields and palette keys ---------- */
    if (run('Shortcuts')) {
      const { panel } = await openPanel(env, vuln);
      await panel.evaluate(() => show('settings'));
      await panel.waitForSelector('input[aria-label="Shortcut for Security: assess this site"]');
      const holders = await panel.$$eval('input[aria-label^="Shortcut for "]', (els) => els.map((e) => [e.placeholder, e.title]));
      // A browser-level key shows as the hint itself; hovering says Chrome sets it.
      const odd = holders.filter(([p, t]) => p !== 'press keys…' && !(/^(Ctrl|Alt|Shift|Meta|Cmd)\+\S+$/.test(p) && t === p + ' is set by Chrome, at chrome://extensions/shortcuts'));
      check('every shortcut field shows a key hint or "press keys…"', odd.length === 0, JSON.stringify(odd));
      await panel.click('#btn-palette');
      await panel.fill('#pal-input', 'headers');
      const found = await panel.$$eval('#pal-list li', (els) => els.map((li) => [li.querySelector('span')?.textContent, li.querySelector('kbd')?.textContent]));
      check('the palette still finds the Security check by its keywords', found.some(([t]) => t === 'Security: assess this site'), JSON.stringify(found));
      check('palette rows show keys, not search words', found.every(([, k]) => !/headers|cookies/.test(k || '')), JSON.stringify(found));
      await panel.keyboard.press('Escape');
      await panel.close();
    }

    /* ---------- Playground opened from an AI reply ---------- */
    console.log('\nPlayground from an AI reply');
    if (run('PlayFromAI')) {
      const { panel } = await openPanel(env, vuln);
      await panel.evaluate(() => {
        DF.state.pg = undefined;
        show('ai');
      });
      await panel.fill('#ai-reply', 'Try this:\n```css\nbody { color: rebeccapurple }\n```\n');
      await panel.click('button:has-text("Validate reply")');
      await panel.click('button:has-text("Open in Playground")');
      await panel.waitForFunction(() => DF.state.tab === 'play');
      const boxes = await panel.evaluate(() => [...document.querySelectorAll('#view textarea')].map((t) => t.value));
      check('a reply with only CSS opens the Playground with empty HTML and JavaScript boxes, not "undefined"', !boxes.some((b) => /^(undefined|null)$/.test(b.trim())) && boxes.some((b) => /rebeccapurple/.test(b)), JSON.stringify(boxes));
      await panel.evaluate(() => {
        DF.state.pg = { html: '<b>x</b>' };
        show('play');
      });
      const saved = await panel.evaluate(() => [...document.querySelectorAll('#view textarea')].map((t) => t.value));
      check('a Playground state with one language shows the others as empty boxes', saved.filter((b) => b === '').length === 2 && saved.includes('<b>x</b>'), JSON.stringify(saved));

      // Copy & open must open the site's start page with nothing of the prompt in its address.
      await panel.evaluate(async () => setSelection(await call('selectBySelector', 'body')));
      await panel.evaluate(() => show('ai'));
      await panel.click('button:has-text("Build prompt")');
      await panel.waitForSelector('#ai-text');
      await panel.evaluate(() => {
        window.__opened = [];
        chrome.tabs.create = async (o) => {
          window.__opened.push(o.url);
          return {};
        };
      });
      await panel.click('button:has-text("Copy & open")');
      await panel.click('#guard-keep', { timeout: 2000 }).catch(() => {});
      await panel.waitForFunction(() => window.__opened.length > 0, null, { timeout: 10000 });
      const opened = await panel.evaluate(() => window.__opened[0]);
      check('Copy & open opens the plain start page of the AI site, with no prompt in the address', opened === 'https://claude.ai/new', opened);
      await panel.close();
    }

    /* ---------- Audit table with long, unbreakable text ---------- */
    console.log('\nAudit table layout');
    if (run('AuditLayout')) {
      const { panel } = await openPanel(env, vuln);
      await panel.setViewportSize({ width: 540, height: 800 });
      const cells = await panel.evaluate(() => {
        show('audit');
        // h marks an issue on an element, so its row has Select next to Explain.
        const t = issueTable([{ severity: 'warn', rule: 'color-contrast', message: 'Low contrast', snippet: '<div class="' + 'x'.repeat(400) + '">', h: 'e1' }, { severity: 'error', rule: 'image-alt', message: 'No alt', snippet: 'y'.repeat(300), h: 'e2' }], () => {});
        document.querySelector('#view').append(t);
        // A cell is broken when it is narrower than its text set on one line.
        const oneLine = (td) => {
          const s = document.createElement('span');
          s.style.cssText = 'position:absolute;white-space:nowrap;visibility:hidden';
          s.textContent = td.textContent;
          td.append(s);
          const w = s.getBoundingClientRect().width;
          s.remove();
          return td.clientWidth >= w;
        };
        return {
          rows: [...t.querySelectorAll('tbody tr')].map((tr) => ({ sev: tr.cells[0].textContent, sevOk: oneLine(tr.cells[0]), rule: tr.cells[1].textContent, ruleOk: oneLine(tr.cells[1]) })),
          side: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
        };
      });
      check('at 540 px with long code in the Issue column, the Sev and Rule cells stay on one line', cells.rows.every((r) => r.sevOk && r.ruleOk), JSON.stringify(cells.rows));
      check('and the panel does not scroll sideways', !cells.side);
      // Select and Explain: side by side while the panel has room, Explain under Select when it has not.
      const actions = () =>
        panel.evaluate(() => {
          const m = document.querySelector('main');
          return {
            rows: [...document.querySelectorAll('#view .audit-issues tbody .aud-actions')].map((a) => [...a.children].map((b) => [b.textContent, Math.round(b.getBoundingClientRect().top)])),
            side: m.scrollWidth > m.clientWidth + 1 || document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
          };
        });
      let a = await actions();
      check('at 540 px Select and Explain sit side by side, even next to long code', a.rows.length === 2 && a.rows.every((r) => r.length === 2 && r[0][0] === 'Select' && r[1][0] === 'Explain' && r[0][1] === r[1][1]), JSON.stringify(a.rows));
      await panel.setViewportSize({ width: 320, height: 800 });
      a = await actions();
      // In a narrow panel each issue is a block: Sev and Rule on one line, the Issue text under them across the
      // whole row, the buttons under that. Kept as table columns, the Issue text got about 45 px and broke into
      // three-letter pieces.
      const blocks = () =>
        panel.evaluate(() =>
          [...document.querySelectorAll('#view .audit-issues tbody > tr:not(.ai-row)')].map((tr) => {
            const [sev, rule, issue, act] = [...tr.cells].map((c) => c.getBoundingClientRect());
            return {
              wide: Math.round(issue.width) >= Math.round(tr.getBoundingClientRect().width * 0.9),
              sevRuleLine: Math.abs(sev.top - rule.top) < 2 && rule.left > sev.left,
              issueBelow: issue.top >= Math.max(sev.bottom, rule.bottom) - 1,
              buttonsBelow: act.top >= issue.bottom - 1,
              issueW: Math.round(issue.width),
              rowW: Math.round(tr.getBoundingClientRect().width),
            };
          })
        );
      for (const w of [440, 320, 260]) {
        await panel.setViewportSize({ width: w, height: 800 });
        const b = await blocks();
        check(`at ${w} px the Issue text takes the whole row, not a squeezed column`, b.length === 2 && b.every((r) => r.wide), JSON.stringify(b));
        check(`at ${w} px Sev and Rule share a line above the Issue text, and the buttons come after it`, b.every((r) => r.sevRuleLine && r.issueBelow && r.buttonsBelow), JSON.stringify(b));
        a = await actions();
        check(`at ${w} px Select and Explain sit side by side under the issue`, a.rows.length === 2 && a.rows.every((r) => r.length === 2 && r[0][1] === r[1][1]), JSON.stringify(a.rows));
        check(`at ${w} px the table still fits without sideways scrolling`, !a.side);
        check(`at ${w} px the Sev / Rule / Issue header row is hidden, since the blocks show no columns`, await panel.evaluate(() => !document.querySelector('#view .audit-issues thead').getClientRects().length));
      }
      await panel.setViewportSize({ width: 540, height: 800 });
      const wide = await blocks();
      check('back at 540 px the issues are table rows again: the Issue column sits beside Sev and Rule', wide.every((r) => !r.wide && !r.issueBelow), JSON.stringify(wide));
      check('and the header row is back', await panel.evaluate(() => document.querySelector('#view .audit-issues thead').getClientRects().length > 0));
      await panel.close();
    }

    /* ---------- Recreate on a part that is too big ---------- */
    console.log('\nRecreate size limit');
    if (run('RecreateCap')) {
      const { panel, target } = await openPanel(env, vuln);
      await target.evaluate(() => {
        const box = document.createElement('div');
        for (let i = 0; i < 3000; i++) box.appendChild(document.createElement('span')).textContent = 'w' + i;
        document.body.appendChild(box);
      });
      await panel.evaluate(async () => setSelection(await call('selectBySelector', 'body')));
      await panel.evaluate(() => show('recreate'));
      await panel.click('button:has-text("Recreate & compare")');
      await panel.waitForSelector('.card.sev-error', { timeout: 60000 });
      const msg = await panel.locator('.card.sev-error').innerText();
      check('a part over the limit gets a plain message with its element count', /This part has [\d,]+ elements\. Recreate works on up to 2,500\. Pick a smaller part/.test(msg), msg);
      check('and no half-built preview is shown', (await panel.locator('#view iframe').count()) === 0);
      await panel.close();
    }

    /* ---------- Data tab when nothing is found ---------- */
    console.log('\nData tab empty state');
    if (run('DataEmpty')) {
      const { panel, target } = await openPanel(env, vuln);
      await target.evaluate(() => document.querySelectorAll('table').forEach((t) => t.remove()));
      await panel.evaluate(() => show('data'));
      await panel.click('#view button:has-text("Tables")');
      await panel.waitForSelector('#data-empty');
      const text = await panel.locator('#data-empty').innerText();
      check('a kind with nothing on the page says what was looked for, not "0 row(s)"', text === 'No tables found on this page.' && !/0 row/.test(await panel.locator('#view').innerText()), text);
      await panel.close();
    }

    /* ---------- density ---------- */
    console.log('\nDensity');
    if (run('Density')) {
      let { panel } = await openPanel(env, vuln);
      check('a new install uses the comfortable density', (await panel.evaluate(() => document.documentElement.dataset.density)) === 'comfortable');
      const pad = () => panel.evaluate(() => parseFloat(getComputedStyle(document.querySelector('main')).paddingTop));
      const roomy = await pad();
      await panel.evaluate(() => show('settings'));
      await panel.selectOption('#set-density', 'compact');
      check('choosing compact in Settings tightens the spacing at once', (await panel.evaluate(() => document.documentElement.dataset.density)) === 'compact' && (await pad()) < roomy, roomy + ' -> ' + (await pad()));
      await panel.waitForTimeout(400);
      await panel.reload();
      await panel.waitForFunction(() => typeof show === 'function' && document.documentElement.dataset.density);
      check('the choice is kept after the panel reloads', (await panel.evaluate(() => document.documentElement.dataset.density)) === 'compact');
      await panel.evaluate(() => setDensity('comfortable'));
      await panel.close();
    }

    /* ---------- Chrome's site access set to "On click" (changes the profile, so it runs last) ---------- */
    console.log('\nSite access "On click"');
    if (run('OnClick')) {
      const setAccess = async (mode) => {
        const page = await env.ctx.newPage();
        await page.goto('chrome://extensions/?id=' + env.id);
        await page.evaluate(([id, m]) => new Promise((res, rej) => chrome.developerPrivate.updateExtensionConfiguration({ extensionId: id, hostAccess: m }, () => (chrome.runtime.lastError ? rej(new Error(chrome.runtime.lastError.message)) : res()))), [env.id, mode]);
        await page.close();
      };
      {
        // With all-sites access a browser page still hides its address; the message must not send people to the toolbar icon.
        const page = await env.ctx.newPage();
        await page.goto('chrome://version/');
        const p2 = await env.ctx.newPage();
        await p2.goto(`chrome-extension://${env.id}/sidepanel.html`);
        const vmsg = await p2.evaluate(async () => {
          const me = (await chrome.tabs.getCurrent()).id;
          const tab = (await chrome.tabs.query({})).filter((x) => x.id !== me).sort((a, b) => b.id - a.id)[0];
          chrome.tabs.query = async () => [await chrome.tabs.get(tab.id)];
          return exec(() => 1).then(() => 'ran', (e) => e.message);
        });
        check('on chrome://version the message says browser pages are off limits, not "click the toolbar icon"', /do not allow extensions on their own pages/.test(vmsg) && !/toolbar icon/.test(vmsg), vmsg);
        await p2.close();
        await page.close();
      }
      await setAccess('ON_CLICK');
      check('Chrome no longer grants all-sites access', (await env.sw.evaluate(() => chrome.permissions.contains({ origins: ['<all_urls>'] }))) === false);
      const ids = async () => env.sw.evaluate(async () => (await chrome.tabs.query({})).map((t) => t.id));
      const before = await ids();
      const target = await env.ctx.newPage();
      await target.goto(vuln);
      const tabId = (await ids()).find((id) => !before.includes(id));
      const panel = await env.ctx.newPage();
      await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
      await panel.evaluate((id) => {
        chrome.tabs.query = async () => [await chrome.tabs.get(id)];
      }, tabId);
      const t0 = Date.now();
      const msg = await panel.evaluate(() => Promise.race([exec(() => 1).then(() => 'ran', (e) => e.message), new Promise((r) => setTimeout(() => r('no answer in 5 s'), 5000))]));
      check('without access, a page call stops at once with the no-access message', /no access to this tab/.test(msg) && Date.now() - t0 < 3000, msg + ' after ' + (Date.now() - t0) + ' ms');
      check('the message points at the toolbar icon and Chrome\'s own setting, not at DevForge Settings', /toolbar icon/.test(msg) && /chrome:\/\/extensions/.test(msg) && !/in Settings/.test(msg), msg);
      await panel.evaluate(() => show('home'));
      await panel.waitForFunction(() => !/Checking/.test((document.querySelector('.home-status') || {}).textContent || 'Checking'), null, { timeout: 5000 }).catch(() => {});
      const home = await panel.locator('.home-status').innerText();
      check('Home says DevForge cannot reach the page instead of checking forever', /no access to this tab/.test(home), home);
      await setAccess('ON_ALL_SITES');
      const again = await panel.evaluate(() => exec(() => document.title).then((r) => 'ran: ' + r, (e) => e.message));
      check('with all-sites access back, the same call runs', /^ran: /.test(again), again);
      await target.close();
      await panel.close();

      // Chrome hides a file:// tab's address when "Allow access to file URLs" is off, so the message has
      // to name that switch. Changing it reloads the extension; developer mode keeps it enabled.
      const cfg = await env.ctx.newPage();
      await cfg.goto('chrome://extensions/?id=' + env.id);
      await cfg.evaluate(() => new Promise((res) => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }, res)));
      const back = env.ctx.waitForEvent('serviceworker', { timeout: 8000 });
      await cfg.evaluate((id) => new Promise((res) => chrome.developerPrivate.updateExtensionConfiguration({ extensionId: id, fileAccess: false }, res)), env.id);
      // Chrome 116 can reload the extension without starting its worker until something calls it, so
      // the worker event may never come. Then wait until Chrome reports the extension enabled again.
      if (!(await back.then(() => true, () => false)))
        await cfg.waitForFunction((id) => new Promise((res) => chrome.developerPrivate.getExtensionInfo(id, (i) => res(!!i && i.state === 'ENABLED'))), env.id, { timeout: 20000, polling: 500 });
      await cfg.close();
      const local = path.join(scratch, 'local.html');
      fs.writeFileSync(local, '<!doctype html><title>local file</title><p>local</p>');
      const file = await env.ctx.newPage();
      await file.goto('file://' + local);
      const fpanel = await env.ctx.newPage();
      await fpanel.goto(`chrome-extension://${env.id}/sidepanel.html`);
      const fmsg = await fpanel.evaluate(async () => {
        const me = (await chrome.tabs.getCurrent()).id;
        const tab = (await chrome.tabs.query({})).filter((t) => t.id !== me).sort((a, b) => b.id - a.id)[0];
        chrome.tabs.query = async () => [await chrome.tabs.get(tab.id)];
        return Promise.race([exec(() => 1).then(() => 'ran', (e) => e.message), new Promise((r) => setTimeout(() => r('no answer in 5 s'), 5000))]);
      });
      check('on a local file without file access, the message names "Allow access to file URLs"', /Allow access to file URLs/.test(fmsg), fmsg);
      await file.close();
      await fpanel.close();
      // The reload above started a new service worker; the blocks after this one talk to that one.
      const workers = env.ctx.serviceWorkers().filter((w) => w.url().includes(env.id));
      env.sw = workers.length ? workers[workers.length - 1] : await env.ctx.waitForEvent('serviceworker', { timeout: 10000 });
    }

    /* ---------- page moved into the back/forward cache while a mode is on ---------- */
    console.log('\nBack/forward cache');
    if (run('SourcesTree')) {
      // Sources tab, the tree: frames, what Settings and Chrome allow, the keyboard and a big page.
      const base = `http://127.0.0.1:${fx.demo.port}/demo/`;
      const away = `http://example.com:${fx.demo.port}`;
      const { panel, target, tabId, errors } = await openPanel(env, base + 'src/frame.html');
      await followFront(panel, tabId);
      // The demo pages of other blocks leave a service worker, which is a file of the tree too.
      await target.evaluate(() => navigator.serviceWorker.getRegistrations().then((all) => Promise.all(all.map((r) => r.unregister()))));
      await target.goto(base + 'frames', { waitUntil: 'commit' });
      await target.waitForFunction(() => window.ready === true);
      await settled(panel, () => navPending.size === 0, null, 5000);
      const { rows, wait } = sourceRows(panel);
      const asked = [];
      target.on('request', (r) => asked.push(r.url()));
      const kept = () => env.sw.evaluate(async () => JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null)]));
      const began = Date.now();
      await panel.evaluate(() => show('sources'));
      const shown = await settled(panel, () => document.querySelectorAll('#src-tree .src-frame').length === 8, null, 5000);
      const took = Date.now() - began;
      const line = (p = panel) => p.evaluate(() => [...document.querySelectorAll('#src-tree .src-row')].map((r) => '  '.repeat(r.getAttribute('aria-level') - 1) + ({ true: '- ', false: '+ ' }[r.getAttribute('aria-expanded')] || '') + r.querySelector('.src-name').textContent));
      const port = fx.demo.port;
      const at = await line();
      check('a frame that is still loading does not hold up the list', shown && took < 4000, took + ' ms');
      check('the tree opens at the page; other sites, inline code and frames are closed', JSON.stringify(at) === JSON.stringify(['- This page', `  - 127.0.0.1:${port}`, '    - demo/', '      + src/', '      frames', '  + 127.0.0.1:1', '  + Inline', '  + Original sources (maps)', '+ Frame: frame.html', `+ Frame: box.html (example.com:${port})`, `+ Frame: inner.html (example.com:${port})`, '+ Frame without an address', '+ Frame: boxed.html', '+ Frame: stuck.html', '+ Frame: shadow.html']), at.join('\n'));
      const got = await rows();
      const inFrame = (f) => got.filter((r) => r.frame.startsWith(f)).map((r) => [r.file, r.type, r.size, r.status].join(' '));
      check('a frame of another site has its own files, with the sizes only it can see', JSON.stringify(inFrame('Frame: box.html')) === JSON.stringify(['/demo/src/box.html Frame 268 B 200', '/demo/src/calc.wasm WebAssembly 8 B 200', '/demo/src/main.css Stylesheet 69 B 200', '/demo/bean.png Image 67 B 200', 'Inline script 1 Script 57 B ', 'Inline style 1 Stylesheet 3 B ']), JSON.stringify(inFrame('Frame: box.html')));
      check('also a frame in that frame, a sandboxed one, one in a shadow root and one whose HTML is in the page', inFrame('Frame: inner.html').length === 2 && inFrame('Frame: boxed.html').length === 2 && inFrame('Frame: shadow.html').length === 2 && JSON.stringify(inFrame('Frame without an address')) === '["Inline script 1 Script 2 B "]', JSON.stringify(got));
      const docs = got.filter((r) => r.type === 'Frame').map((r) => r.file);
      check('the document of a frame is listed once, under the frame', new Set(docs).size === docs.length && !got.some((r) => r.frame.startsWith('This page') && /\.html$/.test(r.file)), JSON.stringify(docs));
      const notes = () => panel.evaluate(() => [...document.querySelectorAll('.src-note')].map((x) => x.textContent).join(' '));
      check('a frame that did not load is counted, and an empty one', (await notes()) === '1 frame was not read: the browser did not let DevForge in, or it was still loading. 1 frame has no files.', await notes());
      check('the list downloads nothing and saves nothing', asked.length === 0 && !/box\.html|frames|dep\.js|"open"/.test(await kept()), asked.join(' ') + (await kept()).slice(0, 400));

      // Settings, "all sites" off: frames of other sites are not read, a frame of this one is.
      const limit = (list) => panel.evaluate((l) => Object.assign(DF.state.settings, { allowAllSites: !l, siteAllowlist: l || [] }), list);
      const again = async (n) => { await panel.click('#src-read'); return settled(panel, (k) => document.querySelectorAll('#src-tree .src-frame').length === k, n, 5000); };
      await limit([`http://127.0.0.1:${port}`]);
      await again(5);
      const own = await rows();
      check('with a list of sites in Settings, a frame of another site is not read', !own.some((r) => /example\.com/.test(r.group)) === false && own.filter((r) => /example\.com/.test(r.group)).every((r) => r.frame.startsWith('This page') && r.type === 'Frame') && !own.some((r) => /inner\.html|calc\.wasm/.test(r.file)) && own.some((r) => r.frame.startsWith('Frame: frame.html')), JSON.stringify(own));
      // box.html, inner.html in it, and the sandboxed frame, which has no site of its own.
      check('and the tab says how many and why', /^3 frames were not read: Settings → Site access does not allow the site\. 1 frame was not read: the browser/.test(await notes()), await notes());
      const said = await panel.evaluate(() => exec(readFrame, [DF.state.settings.siteAllowlist], 'ISOLATED', null, true).then((l) => l.map(([, r]) => r).filter((r) => r.denied)));
      check('nothing but its place comes out of such a frame', said.length === 3 && said.every((r) => Object.keys(r).sort().join() === 'denied,path'), JSON.stringify(said));
      await limit([`http://127.0.0.1:${port}`, away]);
      await again(7);
      check('a site on the list is read in a frame too', (await rows()).some((r) => r.frame.startsWith('Frame: inner.html')) && /^1 frame was not read: Settings/.test(await notes()), await notes());
      await limit(null);
      check('and all of them with "all sites" on', await again(8));

      // Keyboard. The rows are closed again first, by the keyboard.
      await panel.evaluate(() => { srcS.open.clear(); srcS.at = ''; });
      await panel.click('#src-read');
      await settled(panel, () => document.querySelectorAll('#src-tree .src-row').length === 15, null, 5000);
      const on = () => panel.evaluate(() => { const r = document.activeElement; return r.classList.contains('src-row') ? r.querySelector('.src-name').textContent : r.id || r.tagName; });
      const press = async (...keys) => { for (const k of keys) await panel.keyboard.press(k); return on(); };
      await panel.focus('#src-read');
      check('Tab goes to "Save to", the ZIP button and then to one row of the tree, and Tab again leaves it', (await press('Tab')) === 'src-save-to' && (await press('Tab')) === 'src-save-all' && (await press('Tab')) === 'This page' && (await panel.evaluate(() => document.querySelectorAll('#src-tree [tabindex="0"]').length)) === 1 && !(await panel.evaluate(() => { const l = [...document.querySelectorAll('#src-tree .src-row')]; return l.filter((r) => r.tabIndex >= 0).length > 1; })));
      const steps = [
        ['ArrowDown', `127.0.0.1:${port}`], ['ArrowRight', 'demo/'], ['ArrowRight', 'src/'], ['ArrowRight', 'src/'], ['ArrowRight', 'dep.js'], ['ArrowRight', 'dep.js'], ['ArrowLeft', 'src/'], ['ArrowLeft', 'src/'], ['ArrowLeft', 'demo/'],
        ['End', 'Frame: shadow.html'], ['ArrowDown', 'Frame: shadow.html'], ['Enter', 'Frame: shadow.html'], ['ArrowRight', `127.0.0.1:${port}`], ['Home', 'This page'], ['ArrowUp', 'This page'], ['i', 'Inline'], ['o', 'Original sources (maps)'], ['Enter', 'Original sources (maps)'], ['t', 'This page'], ['q', 'This page'],
      ];
      const wrong = [];
      for (const [k, want] of steps) { const now = await press(k); if (now !== want) wrong.push(`${k}: ${now}, not ${want}`); }
      check('arrow keys, Home, End, Enter and a first letter move as in any tree, with one row in the Tab order', wrong.length === 0 && (await panel.evaluate(() => document.querySelectorAll('#src-tree [tabindex="0"]').length)) === 1, wrong.join('; '));
      const open = () => panel.evaluate(() => document.activeElement.getAttribute('aria-expanded'));
      const space = [await open()];
      await press(' ');
      space.push(await open(), (await line()).length);
      await press(' ');
      space.push(await open());
      check('Space closes and opens a row, and what was open in it stays open', JSON.stringify(space) === JSON.stringify(['true', 'false', (await line()).length - 8, 'true']) && (await line())[2] === '    - demo/', JSON.stringify(space));
      await press('Home');
      const top = await on();
      await press('*');
      check('* opens every row beside this one, and none in them', (await on()) === top && (await line()).includes('      + src/') && (await line()).filter((x) => /^- /.test(x)).length === 8 && !(await line()).some((x) => /^\+ /.test(x)), (await line()).join('\n'));
      const aria = await panel.evaluate(() => {
        const bad = [];
        const l = [...document.querySelectorAll('#src-tree .src-row')];
        const n = (r, a) => Number(r.getAttribute('aria-' + a));
        l.forEach((r, i) => {
          const sib = [];
          for (let k = i; k >= 0 && n(l[k], 'level') >= n(r, 'level'); k--) if (n(l[k], 'level') === n(r, 'level')) sib.push(l[k]);
          if (sib.length !== n(r, 'posinset') || n(r, 'posinset') > n(r, 'setsize') || r.getAttribute('role') !== 'treeitem') bad.push(r.textContent);
          if (r.getAttribute('aria-expanded') === 'true' && !(l[i + 1] && n(l[i + 1], 'level') === n(r, 'level') + 1)) bad.push('open and empty: ' + r.textContent);
        });
        return bad;
      });
      check('a screen reader hears the right level and place of every row', aria.length === 0, aria.join('; '));
      await press('Home', 'ArrowDown');
      check('the line above the tree has the whole address of the row', (await panel.textContent('#src-at')) === `http://127.0.0.1:${port}`, await panel.textContent('#src-at'));

      // The keyboard keeps its place when the list is read again, and when the user comes back to the tab.
      await press('f');
      const place = await on();
      await panel.evaluate(() => { window.oldRow = document.activeElement; $('#src-read').onclick = null; $('#src-read').dispatchEvent(new MouseEvent('click')); });
      await settled(panel, () => !window.oldRow.isConnected, null, 5000);
      check('"Read again" keeps the open rows and the row the keyboard is on', (await on()) === place && place === 'frames' && (await line()).filter((x) => /^- /.test(x)).length === 8, place + ' ' + (await on()));
      await panel.evaluate(() => show('tokens'));
      await panel.evaluate(() => show('sources'));
      await settled(panel, () => !!document.querySelector('#src-tree .src-row'), null, 3000);
      check('and so does another DevForge tab', (await line()).filter((x) => /^- /.test(x)).length === 8 && (await panel.evaluate(() => document.querySelector('#src-tree [tabindex="0"] .src-name').textContent)) === 'frames');

      // A filter opens the way to what it finds and does not change what the user opened.
      await panel.evaluate(() => { srcS.open.clear(); srcS.at = ''; });
      await panel.fill('#src-filter', 'inner');
      check('a filter shows what it finds, opened', JSON.stringify(await line()) === JSON.stringify([`- Frame: inner.html (example.com:${port})`, `  - example.com:${port}`, '    - demo/src/', '      inner.html']), (await line()).join('\n'));
      await panel.click('#src-tree .src-frame');
      check('a row can be closed there', (await line()).length === 1);
      await panel.fill('#src-filter', '');
      check('without the filter the tree is as it was', (await line()).length === 15 && (await line())[0] === '- This page', (await line()).join('\n'));

      // A frame that goes to another page: "Read again" has the new one.
      await target.evaluate(() => new Promise((r) => { const f = document.querySelector('iframe'); f.onload = r; f.src = '/demo/src/inner.html'; }));
      await panel.click('#src-read');
      check('a frame that went to another page is listed with what it is now', await settled(panel, () => [...document.querySelectorAll('.src-frame .src-name')].some((x) => x.textContent === 'Frame: inner.html'), null, 5000), (await line()).join('\n'));

      // Two panels on two tabs, a page that goes away while its frames are read, and a closed tab.
      const two = await openPanel(env, base);
      await two.panel.evaluate(() => show('sources'));
      const itsOwn = await wait('/demo/site.css', two.panel);
      await panel.bringToFront();
      await settled(panel, () => document.querySelectorAll('.src-frame').length > 1, null, 5000);
      check('a second panel has the tree of its own tab', itsOwn && (await line(two.panel)).filter((x) => /^[-+] /.test(x)).length === 1 && (await line()).some((x) => /^[-+] Frame: box/.test(x)), JSON.stringify([itsOwn, await line(two.panel), await line()]));
      await two.target.close();
      await two.panel.close();
      await panel.bringToFront();
      const hold = () => panel.evaluate(() => {
        const real = chrome.scripting.executeScript;
        window.held = 0;
        chrome.scripting.executeScript = async (o) => {
          const r = await real.call(chrome.scripting, o);
          if (!o.target.allFrames || window.held) return r;
          window.held = 1;
          await new Promise((ok) => (window.letGo = ok));
          return r;
        };
        window.unhold = () => { chrome.scripting.executeScript = real; window.letGo(); };
      });
      await hold();
      await panel.click('#src-read');
      await settled(panel, () => window.held);
      await target.goto(base);
      await panel.waitForTimeout(800);
      await panel.evaluate(() => window.unhold());
      check('a page that goes while its frames are read leaves none of them behind', (await wait('/demo/site.css')) && !(await line()).some((x) => /Frame: (box|frame|stuck)/.test(x)), (await line()).join('\n'));

      // The user is on a folder they opened; then the page goes away, and the next one while it is read.
      await target.goto(base + 'frames', { waitUntil: 'commit' });
      await settled(panel, () => document.querySelectorAll('.src-frame').length > 3, null, 8000);
      await panel.evaluate(() => [...document.querySelectorAll('.src-folder')].find((r) => r.querySelector('.src-name').textContent === 'src/').click());
      const was = [await on(), await open()];
      await hold();
      await target.goto(base);
      await settled(panel, () => window.held);
      await target.goto(base + 'sources');
      await panel.waitForTimeout(500);
      await panel.evaluate(() => window.unhold());
      await settled(panel, () => srcS.scan && /sources$/.test(srcS.scan.page) && !!document.querySelector('.src-folder'), null, 8000);
      check('the keyboard is at the top of the tree again when the page changed under it', was.join() === 'src/,true' && (await on()) === 'This page', was + ' ' + (await on()));
      check('and what was open on the last page is not open on this one', (await line()).includes('      + src/'), (await line()).join('\n'));

      // The line above the tree is about a row that is there.
      const hint = 'Click a folder or a file to open it, or use the arrow keys.';
      const above = [await panel.textContent('#src-at')];
      await panel.fill('#src-filter', 'no such file');
      above.push(await panel.textContent('#src-at'));
      await panel.fill('#src-filter', '');
      await panel.click('.src-site');
      above.push(await panel.textContent('#src-at'));
      await panel.focus('#src-filter');

      // A big page, on a slow processor: 4,000 pictures in 630 folders.
      await target.goto(base + 'big');
      await settled(panel, () => srcS.scan && /big$/.test(srcS.scan.page) && [...document.querySelectorAll('.src-folder .src-name')].some((x) => x.textContent === 'big/'), null, 15000);
      above.push(await panel.textContent('#src-at'));
      check('the address above the tree goes with its row: on a filter and on another page', JSON.stringify(above) === JSON.stringify([base + 'sources', hint, `http://127.0.0.1:${port}`, hint]), JSON.stringify(above));
      const cdp = await env.ctx.newCDPSession(panel);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      const speed = await panel.evaluate(async () => {
        const time = async (f) => { const t = performance.now(); f(); void document.body.offsetHeight; await new Promise((r) => requestAnimationFrame(() => setTimeout(r))); return Math.round(performance.now() - t); };
        const type = (t) => { const i = document.querySelector('#src-filter'); i.value = t; i.dispatchEvent(new Event('input')); };
        const row = (n) => [...document.querySelectorAll('#src-tree .src-row')].find((r) => r.querySelector('.src-name').textContent === n);
        const out = { files: srcS.scan.files.length };
        out.folder = await time(() => row('big/').click());
        out.filter = await time(() => type('picture'));
        out.rows = document.querySelectorAll('#src-tree .src-row').length;
        out.count = document.querySelector('#src-count').textContent;
        out.narrow = await time(() => type('picture-39'));
        out.found = document.querySelectorAll('#src-tree .src-file').length;
        out.back = await time(() => type(''));
        return out;
      });
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      console.log('       big page, processor 4 times slower (ms): ' + JSON.stringify(speed));
      check('a page with 4,000 files opens a folder and filters without a long stop', speed.files > 4000 && speed.folder < 500 && speed.filter < 1000 && speed.narrow < 1500, JSON.stringify(speed));
      check('a filter that finds more than 500 files leaves the folders closed, one that finds fewer opens them', speed.rows < 100 && /^4000 of 4\d\d\d files/.test(speed.count) && speed.found === 111, JSON.stringify(speed));

      await target.close();
      check('no page errors in the tree', errors.length === 0, errors.join(' | '));
      await panel.close();
    }
    if (run('SourcesView')) {
      // Sources tab, one open file: what is shown, what is asked for, and when it goes away.
      const site = `http://127.0.0.1:${fx.demo.port}`;
      const base = site + '/demo/';
      const { panel, target, tabId, errors } = await openPanel(env, base + 'src/frame.html');
      await followFront(panel, tabId);
      // The demo pages of other blocks leave a service worker.
      await target.evaluate(() => navigator.serviceWorker.getRegistrations().then((all) => Promise.all(all.map((r) => r.unregister()))));
      await target.goto(base + 'viewer');
      await target.waitForFunction(() => window.ready === true);
      await panel.setViewportSize({ width: 380, height: 700 });
      const { wait } = sourceRows(panel);
      const asked = [];
      const log = (r) => /^http/.test(r.url()) && asked.push(r.url().replace(/^http:\/\/|:\d+/g, ''));
      target.on('request', log);
      panel.on('request', log);
      const kept = () => env.sw.evaluate(async () => JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null)]));
      await panel.evaluate(() => show('sources'));
      const listed = await wait('/demo/view/long.js');
      await panel.waitForTimeout(300);
      check('the list alone downloads nothing', listed && asked.length === 0, asked.join(' '));

      const click = (what, p = panel) => p.evaluate((w) => { const r = [...document.querySelectorAll('.src-file')].find((x) => { const n = x.querySelector('.src-name'); return n.title.endsWith(w) || n.textContent === w; }); r.click(); return !!r; }, what);
      // What the viewer shows, once it has read the file.
      const shown = async (p = panel) => {
        await settled(p, () => !document.querySelector('#src-body .spin'), null, 8000);
        return p.evaluate(() => {
          const box = document.querySelector('#src-code');
          const rows = [...document.querySelectorAll('.code-row')];
          return {
            open: !document.querySelector('#src-view').hidden,
            list: document.querySelector('#src-tree') ? document.querySelector('#src-tree').getClientRects().length > 0 : false,
            name: document.querySelector('#src-open-name').textContent,
            at: document.querySelector('#src-open-at').textContent,
            facts: document.querySelector('#src-open-facts').textContent,
            body: box ? '' : document.querySelector('#src-body').textContent,
            rows: rows.map((r) => r.children[0].textContent + '|' + r.children[1].textContent),
            wide: box && box.scrollWidth > box.clientWidth,
            scroll: box && box.scrollTop,
            high: box && box.scrollHeight,
            focus: document.activeElement.id || document.activeElement.className,
          };
        });
      };
      const open = async (what, p = panel) => { await click(what, p); return shown(p); };
      const back = () => panel.click('#src-back');

      const long = await open('/view/long.js');
      const source = await (await fetch(base + 'view/long.js')).text();
      check('a click on a file reads that file, once, and nothing else', asked.join(' ') === '127.0.0.1/demo/view/long.js', asked.join(' '));
      check('it opens in place of the list, with its name, address and facts', long.open && !long.list && long.name === 'long.js' && long.at === base + 'view/long.js' && /^Script · 3000 lines · \d+ KB · application\/javascript$/.test(long.facts), JSON.stringify({ ...long, rows: 0 }));
      check('with line numbers, a long line on several rows and one number', long.rows[0] === '1|const n1 = 0; // a comment that ' + long.rows[0].slice(34) && /^\|\S/.test(long.rows[1]) && long.rows.some((r) => r === '2|const n2 = 1; // short') && !long.wide, JSON.stringify(long.rows.slice(0, 6)));
      check('only the rows on screen are in the page', long.rows.length > 10 && long.rows.length < 90 && long.high > 3000 * 18, long.rows.length + ' of ' + long.high / 18);
      const jump = (top) => panel.evaluate(async (y) => { document.querySelector('#src-code').scrollTop = y; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }, top);
      await jump(1e9);
      const end = await shown();
      check('the end is there too', end.rows[end.rows.length - 1] === '3000|const n3000 = 2999; // short' && end.rows.length < 90, JSON.stringify(end.rows.slice(-2)));
      check('the code cannot be changed', await panel.evaluate(() => !document.querySelector('#src-view :is(textarea, [contenteditable])')));

      // Wrap: the same place stays at the top.
      const first = () => panel.evaluate(() => { const b = document.querySelector('#src-code'); const y = b.getBoundingClientRect().top; const r = [...document.querySelectorAll('.code-row')].sort((p, q) => p.dfRow - q.dfRow).filter((x) => x.getBoundingClientRect().bottom > y + 3); return (r.find((x) => x.firstChild.textContent) || r[0]).firstChild.textContent; });
      await jump(20000);
      const before = await first();
      await panel.click('#src-wrap');
      const flat = await shown();
      const after = await first();
      check('without wrapping every line is one row, and the box scrolls sideways', flat.wide && flat.rows.every((r) => /^\d+\|const/.test(r)) && flat.high < 3000 * 18 + 40, JSON.stringify(flat.rows.slice(0, 3)) + flat.high);
      await panel.click('#src-wrap');
      check('and the same lines stay in view', before === after && Number(before) > 500 && (await first()) === before, [before, after, await first()].join(' '));
      // A wider panel wraps later.
      const size = panel.viewportSize();
      await panel.setViewportSize({ width: 900, height: 700 });
      const wider = await settled(panel, (h) => document.querySelector('#src-code').scrollHeight <= h - 300 * 18, long.high, 3000);
      check('a wider panel wraps later, at the same place', wider && Math.abs((await first()) - before) <= 1, before + ' ' + (await first()));
      await panel.setViewportSize(size);
      await settled(panel, (h) => document.querySelector('#src-code').scrollHeight === h, long.high, 3000);

      // Chrome set to a bigger smallest font: the rows grow with it.
      const big = await panel.evaluate(async () => { const b = document.querySelector('#src-code'); b.style.fontSize = '24px'; document.querySelector('#src-wrap').click(); document.querySelector('#src-wrap').click(); await new Promise((r) => setTimeout(r, 200)); const l = [...document.querySelectorAll('.code-row')].map((r) => r.getBoundingClientRect()); const out = [l[1].top - l[0].top, l[0].height, b.scrollWidth - b.clientWidth, b.scrollHeight / srcS.view.got.text.split('\n').length > 36].join(); b.style.fontSize = ''; document.querySelector('#src-wrap').click(); document.querySelector('#src-wrap').click(); return out; });
      check('with a bigger font the rows are higher and hold less', big === '36,36,0,true', big);

      // Copy. The clipboard event is made here; the keys are real.
      const copied = () => panel.evaluate(() => { const d = new DataTransfer(); const node = getSelection().focusNode; const el = node.nodeType === 1 ? node : node.parentElement; const e = new ClipboardEvent('copy', { clipboardData: d, bubbles: true, cancelable: true }); el.dispatchEvent(e); return e.defaultPrevented ? d.getData('text/plain') : null; });
      await panel.focus('#src-code');
      await panel.keyboard.press('Control+a');
      const whole = await copied();
      check('Ctrl+A and copy give the whole file as it is', whole === source, (whole || '').length + ' of ' + source.length);
      check('and only the code is selected', await panel.evaluate(() => !getSelection().containsNode(document.querySelector('#src-back'), true) && getComputedStyle(document.querySelector('.code-no')).userSelect === 'none'));
      // A real drag past the lower edge of the box, which scrolls it.
      await panel.evaluate(() => getSelection().removeAllRanges());
      await jump(0);
      const spotOf = await panel.locator('#src-code').boundingBox();
      await panel.mouse.move(spotOf.x + 80, spotOf.y + 10);
      await panel.mouse.down();
      await panel.mouse.move(spotOf.x + 120, spotOf.y + 200, { steps: 4 });
      for (let i = 0; i < 12; i++) { await panel.mouse.move(spotOf.x + 120 + (i % 2), spotOf.y + spotOf.height + 4); await panel.waitForTimeout(80); }
      await panel.mouse.up();
      const dragged = (await copied()) || '';
      check('a drag past the lower edge scrolls on and selects all the way', dragged.length > 1500 && source.indexOf(dragged) > 0 && source.indexOf(dragged) < 12, dragged.length + ' ' + source.indexOf(dragged));
      await panel.evaluate(() => getSelection().removeAllRanges());
      await jump(0);
      await panel.evaluate(() => { const t = document.querySelector('.code-row .code-text').firstChild; getSelection().setBaseAndExtent(t, 6, t, 6); });
      await panel.evaluate(() => { const s = getSelection(); s.extend(document.querySelectorAll('.code-row .code-text')[5].firstChild, 4); });
      await jump(30000);
      await panel.evaluate(() => { const b = document.querySelector('#src-code').getBoundingClientRect(); const r = [...document.querySelectorAll('.code-row')].find((x) => x.getBoundingClientRect().top > b.top); window.endAt = r.dfRow; getSelection().extend(r.lastChild.firstChild, 3); });
      const part = await copied();
      check('a selection that goes far beyond the screen is copied whole', part.length > 20000 && source.indexOf(part) === 6, part.length + ' ' + source.indexOf(part));
      await panel.click('#src-wrap');
      const still = await copied();
      await panel.click('#src-wrap');
      check('and stays when the rows change', still === part && (await copied()) === part, (still || '').length + ' of ' + part.length);
      await back();

      // Other files.
      const line = await open('/view/line.js');
      check('one line of a megabyte is many rows with one number', line.rows[0].startsWith('1|f(a,b)?c:d;') && line.rows.slice(1).every((r) => r.startsWith('|')) && line.rows.length < 90 && /1 line · 1\.0 MB/.test(line.facts), line.facts + line.rows.length);
      await panel.click('#src-wrap');
      const cut = await shown();
      check('and rows of 2,000 characters without wrapping', cut.rows[1].startsWith('↪|') && cut.rows[1].length === 2002 && cut.high <= 551 * 18, cut.rows[1].length + ' ' + cut.high);
      await panel.click('#src-wrap');
      await back();
      // The cut at 2,000 characters can be seen, and is not taken for a line break of the file.
      await open('/view/mixed.js');
      const mixed = await (await fetch(base + 'view/mixed.js')).text();
      const NOTE = 'Long lines are shown in pieces of 2,000 characters. Copy gives the real line.';
      const cuts = () => panel.evaluate(() => {
        const note = document.querySelector('#src-pieces');
        const box = document.querySelector('#src-code');
        const y = box.getBoundingClientRect();
        const on = [...document.querySelectorAll('.code-row')].filter((r) => { const b = r.getBoundingClientRect(); return b.bottom > y.top + 1 && b.top < y.bottom - 1; });
        return { note: note.checkVisibility({ checkVisibilityCSS: true }) ? note.textContent : '', marks: [...document.querySelectorAll('.code-row')].filter((r) => /↪/.test(r.textContent)).map((r) => r.dfRow + 1).join(), first: on[0].dfRow + 1, high: box.clientHeight, before: !!(note.compareDocumentPosition(box) & 4) };
      });
      await jump(180 * 18);
      const folded = await cuts();
      check('rows that only wrap have no mark and no note', folded.marks === '' && folded.note === '', JSON.stringify(folded));
      await panel.click('#src-wrap');
      await jump(0);
      const above = await cuts();
      await jump(195 * 18);
      const onCut = await cuts();
      check('without wrapping, a row that only goes on after 2,000 characters has a mark in the number column', onCut.marks === '202,203' && above.marks === '', JSON.stringify([above, onCut]));
      check('and a note above the code says so while such a row is on show', onCut.note === NOTE && onCut.before && above.note === '', JSON.stringify([above, onCut]));
      // The note must not push the row it speaks of out of sight, or it would come and go for ever.
      const edge = [];
      const bottom = (n) => jump(n * 18 - onCut.high);
      for (const n of [201, 201.5, 202, 203]) { await bottom(n); await panel.waitForTimeout(160); const c = await cuts(); edge.push([n, !!c.note, c.high === above.high].join(':')); }
      check('the note comes with the row and moves nothing', edge.join() === '201:false:true,201.5:true:true,202:true:true,203:true:true', edge.join());
      await jump(203 * 18);
      check('and goes with it', (await cuts()).note === '');
      await jump(195 * 18);
      await panel.focus('#src-code');
      await panel.keyboard.press('Control+a');
      const all2 = await copied();
      await panel.evaluate(() => { const at = (n) => [...document.querySelectorAll('.code-row')].find((r) => r.dfRow === n).lastChild.firstChild; getSelection().setBaseAndExtent(at(200), 10, at(202), 5); });
      const over = await copied();
      check('mark and note are never in copied text', all2 === mixed && over === mixed.slice(1810, 5805), [(all2 || '').length, mixed.length, (over || '').length].join());
      // A real drag from the code over the numbers of the next rows.
      const mark = await panel.evaluate(() => { const r = [...document.querySelectorAll('.code-row')].find((x) => x.dfRow === 201); const b = r.firstChild.getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + 9, hidden: r.firstChild.getAttribute('aria-hidden'), select: getComputedStyle(r.firstChild).userSelect, code: r.lastChild.textContent.length, fits: r.firstChild.scrollWidth <= r.firstChild.clientWidth }; });
      await panel.evaluate(() => getSelection().removeAllRanges());
      await panel.mouse.move(mark.x + 100, mark.y - 18);
      await panel.mouse.down();
      await panel.mouse.move(mark.x + 60, mark.y + 18, { steps: 5 });
      await panel.mouse.move(mark.x, mark.y + 19, { steps: 5 });
      await panel.mouse.up();
      const byMouse = (await copied()) || '';
      check('nor in what the mouse selects', byMouse.length > 1500 && mixed.includes(byMouse), byMouse.slice(0, 40) + byMouse.length);
      check('a screen reader does not read the mark as code', mark.hidden === 'true' && mark.select === 'none' && mark.code === 2000 && mark.fits, JSON.stringify(mark));
      const about = await panel.evaluate(() => { const b = document.querySelector('#src-code'); const d = document.getElementById(b.getAttribute('aria-describedby')); return d && d.textContent; });
      await panel.click('#src-wrap');
      const wrapAgain = await cuts();
      check('it hears the note with the code instead, and only then', about === NOTE && wrapAgain.note === '' && (await panel.evaluate(() => document.querySelector('#src-pieces').textContent)) === '', about + JSON.stringify(wrapAgain));
      await back();
      await open('/view/long.js');
      await panel.click('#src-wrap');
      const none = await cuts();
      check('a file with no line that long has neither', none.marks === '' && none.note === '' && (await panel.evaluate(() => document.querySelector('#src-pieces').getClientRects().length)) === 0, JSON.stringify(none));
      await panel.click('#src-wrap');
      await back();
      const latin = await open('/view/latin.css');
      check('a file in an old encoding is read as the server says', latin.rows[0] === '1|/* café */' && latin.rows[1] === '2|' && /windows-1252/.test(latin.facts), JSON.stringify(latin.rows) + latin.facts);
      await back();
      const old = await open('/view/old.js');
      check('one that does not say its encoding is read in that of its frame', old.rows.join() === '1|// café', JSON.stringify(old.rows));
      await back();
      asked.length = 0;
      const own = await open(site + '/demo/view/mine.js');
      check("a file of the page's site is read as the page sees it, with its cookies", /^1\|\/\/ with the cookie/.test(own.rows[0]) && !/cookies/.test(own.facts), own.rows[0] + own.facts);
      await panel.click('#src-reload');
      await settled(panel, (t) => document.querySelector('.code-text').textContent !== t.slice(2), own.rows[0], 4000);
      const newer = await shown();
      check('"Read again" reads it again', /request \d+$/.test(newer.rows[0]) && newer.rows[0] !== own.rows[0] && asked.length === 2, newer.rows[0] + asked.length);
      await back();
      const other = await open(`example.com:${fx.demo.port}/demo/view/mine.js`);
      check('a file of another site is read without cookies, and the tab says so', /^1\|\/\/ without the cookie/.test(other.rows[0]) && /Read without your cookies, so it can differ from what the page got\./.test(other.facts), other.rows[0] + other.facts);
      await back();
      const facts = {};
      for (const f of ['/pic.png', '/calc.wasm', '/song.mp3', '/huge.js', '/gone.js']) { asked.length = 0; const s = await open(f); facts[f] = [s.facts, s.body, asked.length, s.rows.length].join(' # '); await back(); }
      check('a picture has its size in pixels, not text', /^Image · 48 × 48 px · [\d.]+ K?B · image\/png # Nothing to read hereThis file is not text\. # 1 # 0$/.test(facts['/pic.png']), facts['/pic.png']);
      check('nor has a binary file text', facts['/calc.wasm'] === 'WebAssembly · 8 B · application/wasm # Nothing to read hereThis file is not text. # 1 # 0', facts['/calc.wasm']);
      check('sound is not downloaded', facts['/song.mp3'] === 'Media · size unknown # Nothing to read hereSound and video are not downloaded to show them. You can save the file. # 0 # 0', facts['/song.mp3']);
      check('a file over 8 MB is not shown, with the reason', facts['/huge.js'] === ' # This file is over 8.0 MB, too big to show here. Save it to read it in another program, up to 25.0 MB. # 1 # 0', facts['/huge.js']);
      check('a file that is gone says what the server answers', /^ # The file could not be read: HTTP 404 # 1 # 0$/.test(facts['/gone.js']), facts['/gone.js']);
      await panel.evaluate(() => (srcS.scan.files.find((f) => /huge/.test(f.url)).size = 9e6));
      asked.length = 0;
      const known = await open('/huge.js');
      check('one that is known to be too big is not even asked for', /over 8\.0 MB/.test(known.body) && asked.length === 0, known.body + asked);
      await back();
      await target.evaluate(() => history.replaceState(0, '', '/demo/viewer/'));
      await settled(panel, () => /viewer\/$/.test((srcS.scan || {}).page), null, 5000);
      await wait('/demo/viewer/');
      const index = await open('(index)');
      check('an open file has the name of its row', index.name === '(index)' && index.at === base + 'viewer/', index.name + ' ' + index.at);
      await back();
      await target.evaluate(() => history.replaceState(0, '', '/demo/viewer'));
      await settled(panel, () => /viewer$/.test((srcS.scan || {}).page), null, 5000);
      await wait('/demo/viewer');
      const doc = await open('/demo/viewer');
      check('the document says that scripts may have changed the page', doc.rows[0].startsWith('1|<!doctype html>') && /This is what the server sends now\. Scripts may have changed the page since\./.test(doc.facts), doc.facts);
      await back();

      // Inline code: the page's comes with the list, a frame's is read in the frame.
      asked.length = 0;
      const inline = await open('Inline script 2');
      check('inline code opens without a request', JSON.stringify(inline.rows) === JSON.stringify(['1|let first = 1;', "2|let second = '<b>';", "3|fetch('/demo/src/calc.wasm').then(() => (", '|window.ready = true));']) && asked.length === 0 && inline.at === 'In the page itself, not a file of its own' && (await panel.isHidden('#src-reload')), JSON.stringify(inline));
      await back();
      const inFrame = async () => { await panel.evaluate(() => [...document.querySelectorAll('.src-file')].filter((r) => r.querySelector('.src-name').textContent === 'Inline script 1').pop().click()); return shown(); };
      const boxed = await inFrame();
      check('also in a frame of another site', boxed.rows.join() === '1|let inBox = 1;,2|let more = 2;' && asked.length === 0, JSON.stringify(boxed));
      await back();
      const frame = target.frames().find((f) => /box\.html/.test(f.url()));
      await frame.evaluate(() => (document.querySelector('script').textContent = 'other'));
      const gone = await inFrame();
      check('a frame whose code changed says so instead of showing other code', /^The frame changed since the list was read\. Go back and click "Read again"\.$/.test(gone.body), JSON.stringify(gone));
      await back();
      await target.evaluate(() => new Promise((r) => { const f = document.querySelector('iframe'); f.onload = r; f.src = '/demo/src/inner.html'; }));
      check('so does a frame that went elsewhere', /^The frame changed/.test((await inFrame()).body));
      check('and nothing is read in a frame that is on another site by then', (await panel.evaluate(() => exec(readInline, ['script:not([src])', 0, 'http://example.com'], 'ISOLATED', null, 0))) === null);
      await back();

      // Keyboard.
      await click('/view/long.js');
      await shown();
      await panel.keyboard.press('Escape');
      const spot = () => panel.evaluate(() => (document.activeElement.querySelector('.src-name') || document.activeElement).textContent);
      const seen = [await spot()];
      await panel.keyboard.press('Enter');
      const byKey = await shown();
      await panel.keyboard.press('PageDown');
      const moved = await settled(panel, () => document.querySelector('#src-code').scrollTop > 200, null, 2000);
      await panel.keyboard.press('Escape');
      seen.push(await spot());
      await panel.keyboard.press(' ');
      seen.push((await shown()).name);
      await back();
      seen.push(await spot());
      // The file cannot be read any more: the keyboard is still in the viewer.
      await open('/view/latin.css');
      const holds = await panel.evaluate(async () => { const real = window.call; window.call = async () => ({ ok: false, status: 500 }); $('#src-reload').click(); await new Promise((r) => setTimeout(r, 200)); window.call = real; return [$('#src-body').textContent, document.activeElement.id].join(); });
      await panel.keyboard.press('Escape');
      check('after an error too', holds === 'The file could not be read: HTTP 500,src-body' && (await spot()) === 'latin.css', holds + (await spot()));
      // While Pick waits for a click on the page, Escape ends that first.
      await open('/view/latin.css');
      const picking = await panel.evaluate(async () => { pageMode = 'pick'; $('#src-code').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); const open = !!srcS.view; await new Promise((r) => setTimeout(r, 300)); return [open, pageMode].join(); });
      check('Escape ends Pick before it closes a file', picking === 'true,', picking);
      await back();
      check('Enter and Space open a file, the keys scroll it, Escape and "Files" go back to its row', seen.join() === 'long.js,long.js,long.js,long.js' && byKey.open && byKey.focus === 'src-code' && moved, seen.join() + byKey.focus + moved);

      // Another file, another DevForge tab or a reload while a file is on its way.
      await click('/view/slow.js');
      const waiting = await panel.evaluate(() => [document.querySelector('#src-body').textContent, document.querySelector('#src-open-name').textContent].join());
      await back();
      await open('/view/latin.css');
      await panel.waitForTimeout(2000);
      const late = await shown();
      check('a slow file does not take the place of the one opened after it', waiting === ' Reading the file,slow.js' && late.name === 'latin.css' && late.rows[0] === '1|/* café */', waiting + JSON.stringify(late.rows));
      await back();
      await click('/view/slow.js');
      await panel.evaluate(() => show('tokens'));
      await panel.evaluate(() => show('sources'));
      const again = await shown();
      check('a file that was on its way opens when the user comes back to the tab', again.rows.join() === '1|slow' && !again.list, JSON.stringify(again));
      await back();
      await open('/view/long.js');
      await jump(18013); // the first row is cut in half
      const spotted = await first();
      const topRow = () => panel.evaluate(() => { const b = document.querySelector('#src-code').getBoundingClientRect().top; return [...document.querySelectorAll('.code-row')].find((r) => r.getBoundingClientRect().bottom > b + 2).textContent; });
      const half = await topRow();
      asked.length = 0;
      await panel.evaluate(() => show('tokens'));
      await panel.evaluate(() => show('sources'));
      const same = await shown();
      check('an open file is as it was after another DevForge tab, and is not read again', same.name === 'long.js' && half === (await topRow()) && (await first()) === spotted && asked.length === 0, spotted + ' ' + (await first()) + asked.join());
      // Leaving in the same moment as the last turn of the wheel, before Chrome has told about it.
      await jump(18 * 1200);
      const wanted = await first();
      await jump(18013);
      await panel.evaluate(async () => { document.querySelector('#src-code').scrollTop = 18 * 1200; show('tokens'); await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); show('sources'); });
      await shown();
      check('nor is the place lost when the tab changes while the code still moves', (await first()) === wanted && wanted > spotted, [spotted, wanted, await first()].join());
      await jump(18013);
      await panel.evaluate(() => { window.oldGot = srcS.view.got; window.oldScan = srcS.scan; pageTurned(); });
      await settled(panel, () => srcS.scan !== window.oldScan, null, 5000);
      await panel.waitForTimeout(300);
      check('nor when the user comes back to the window: the page is still the same', asked.length === 0 && (await panel.evaluate(() => srcS.view.got === window.oldGot)) && (await first()) === spotted, asked.join());
      await target.reload();
      const re = await settled(panel, () => srcS.view && srcS.view.got && srcS.view.got !== window.oldGot, null, 8000);
      const reread = await shown();
      check('a reload reads the file again and keeps the place', re && reread.name === 'long.js' && (await first()) === spotted, spotted + ' ' + (await first()));

      await panel.evaluate(async () => { const real = window.call; window.call = async () => { throw new Error('no answer'); }; pageTurned(); await new Promise((r) => setTimeout(r, 300)); window.call = real; });
      check('when the list cannot be read any more, the reason is in sight', (await panel.evaluate(() => srcS.view === null && document.querySelector('#src-list .sev-error').getClientRects().length)) === 1);

      // Another page, back and forward, a page nothing can be read on, a closed tab.
      await target.goto(base + 'sources');
      const swept = await settled(panel, () => srcS.view === null && document.querySelector('#src-view').hidden && [...document.querySelectorAll('.src-name')].some((x) => x.textContent === 'sources'), null, 8000);
      check('another page closes the file and shows its own list', swept && (await shown()).list, JSON.stringify(await shown()));
      await panel.evaluate(() => { for (let r; (r = document.querySelector('#src-tree [aria-expanded="false"]')); ) r.click(); });
      await open('/src/main.css');
      await target.goto(base + 'src/box.html');
      await settled(panel, () => srcS.scan && /box\.html$/.test(srcS.scan.page), null, 8000);
      await panel.waitForTimeout(300);
      check('also when that page has the same file', (await wait('/demo/src/main.css')) && (await panel.evaluate(() => srcS.view === null)));
      await target.goBack();
      await wait('/demo/src/dep.js');
      await target.goBack();
      const went = await wait('/demo/view/long.js');
      const atBack = await panel.evaluate(() => [srcS.view === null, document.querySelector('#src-view').hidden].join());
      await open('/view/latin.css');
      await target.goForward();
      check('back and forward too', went && atBack === 'true,true' && (await wait('/demo/src/main.css')) && (await panel.evaluate(() => srcS.view === null && document.querySelector('#src-view').hidden)), atBack);
      await open('/src/main.css');
      await target.goto('chrome://version');
      const barred = await settled(panel, () => document.querySelector('#src-list .sev-error') && srcS.view === null && document.querySelector('#src-view').hidden, null, 8000);
      check('a page that cannot be read closes it, with the reason', barred, await panel.textContent('#src-list'));
      await target.goto(base + 'viewer');
      await wait('/demo/view/slow.js');
      await click('/view/slow.js');
      await target.goto(base + 'sources');
      await panel.waitForTimeout(2200);
      check('a file that arrives after its page is gone is not shown', (await panel.evaluate(() => srcS.view === null && document.querySelector('#src-view').hidden)) && (await wait('/demo/src/main.css')));

      // Two panels, then two windows.
      const two = await openPanel(env, base + 'viewer');
      await two.panel.evaluate(() => show('sources'));
      await sourceRows(two.panel).wait('/demo/view/latin.css');
      const second = await open('/view/latin.css', two.panel);
      await panel.bringToFront();
      await wait('/demo/src/main.css');
      await open('/src/main.css');
      check('two panels have their own file each', second.name === 'latin.css' && (await panel.evaluate(() => srcS.view && srcS.view.file.name)) === 'main.css' && (await shown(two.panel)).name === 'latin.css', second.name);
      const far = await env.sw.evaluate((url) => chrome.windows.create({ url }).then((w) => w.id), base + 'src/frame.html');
      await two.panel.waitForTimeout(700);
      check('another window leaves the open file alone', (await two.panel.evaluate(() => srcS.view && srcS.view.file.name)) === 'latin.css' && (await shown(two.panel)).rows.length === 2);
      await env.sw.evaluate((id) => chrome.windows.remove(id), far);
      await two.panel.close();
      await two.target.close();
      const saved = await kept();
      check('nothing of an open file is saved', !/view\/|café|n1500|inBox/.test(saved), saved.slice(0, 300));

      // On a slow processor.
      await target.goto(base + 'viewer');
      await wait('/demo/view/line.js');
      const cdp = await env.ctx.newCDPSession(panel);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      const speed = {};
      for (const f of ['/view/line.js', '/view/long.js']) {
        await open(f);
        speed[f] = await panel.evaluate(async () => {
          const time = async (f) => { const t = performance.now(); f(); void document.body.offsetHeight; await new Promise((r) => requestAnimationFrame(() => setTimeout(r))); return Math.round(performance.now() - t); };
          const b = document.querySelector('#src-code');
          const out = { scroll: 0 };
          for (let i = 1; i <= 10; i++) out.scroll = Math.max(out.scroll, await time(() => (b.scrollTop = (b.scrollHeight * i) / 10)));
          out.wrap = await time(() => document.querySelector('#src-wrap').click());
          out.back = await time(() => document.querySelector('#src-wrap').click());
          return out;
        });
        await back();
      }
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      console.log('       processor 4 times slower (ms): ' + JSON.stringify(speed));
      check('a long file scrolls and wraps without a long stop', Object.values(speed).every((s) => s.scroll < 250 && s.wrap < 800 && s.back < 800), JSON.stringify(speed));

      const next = await env.ctx.newPage();
      await next.goto(base + 'src/frame.html');
      await panel.bringToFront();
      await wait('/demo/view/latin.css');
      await open('/view/latin.css');
      await target.close();
      await panel.click('#src-reload');
      check('with the tab closed, "Read again" reads the file without cookies and says so', await settled(panel, () => /Read without your cookies/.test($('#src-open-facts').textContent), null, 5000), JSON.stringify(await shown()));
      await next.bringToFront();
      check('the tab that comes to the front then closes the file and shows its own list', (await settled(panel, () => srcS.view === null && document.querySelector('#src-view').hidden, null, 8000)) && (await wait('/demo/src/frame.html')), JSON.stringify(await shown()));
      await next.close();
      check('no page errors in the viewer', errors.length === 0, errors.join(' | '));
      await panel.close();
    }
    if (run('SourcesMaps')) {
      // Sources tab: the original files that source maps hold.
      const port = fx.demo.port;
      const base = `http://127.0.0.1:${port}/demo/`;
      const { panel, target, tabId, errors } = await openPanel(env, base + 'src/frame.html');
      await followFront(panel, tabId);
      await target.evaluate(() => navigator.serviceWorker.getRegistrations().then((all) => Promise.all(all.map((r) => r.unregister()))));
      await target.goto(base + 'originals');
      await target.waitForFunction(() => window.ready === true);
      await panel.setViewportSize({ width: 380, height: 700 });
      const asked = [];
      const log = (r) => /^http/.test(r.url()) && asked.push(r.url().replace(/^http:\/\/|:\d+/g, ''));
      target.on('request', log);
      panel.on('request', log);
      const kept = () => env.sw.evaluate(async () => JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null)]));
      // The rows of the group: "level type name | facts", with an arrow for one that opens.
      const group = (p = panel) => p.evaluate(() => {
        const all = [...document.querySelectorAll('#src-tree .src-row')];
        const from = all.findIndex((r) => r.classList.contains('src-maps'));
        const level = (r) => Number(r.getAttribute('aria-level'));
        const out = [];
        for (let i = from; i >= 0 && i < all.length && (i === from || level(all[i]) > level(all[from])); i++) out.push('  '.repeat(level(all[i]) - level(all[from])) + ({ true: '- ', false: '+ ' }[all[i].getAttribute('aria-expanded')] || '') + all[i].querySelector('.src-name').textContent + ' | ' + all[i].querySelector('.src-facts').textContent);
        return out;
      });
      const press = (what, p = panel) => p.evaluate((w) => { const all = [...document.querySelectorAll('#src-tree .src-row')]; const r = all.find((x) => x.querySelector('.src-name').textContent === w || (w === 'ask' && x.classList.contains('src-ask')) || (w === 'maps' && x.classList.contains('src-maps'))); if (r) r.click(); return !!r; }, what);
      const done = (p = panel) => settled(p, () => srcS.scan && srcS.scan.maps && !srcS.scan.maps.busy, null, 12000);
      const list = (p = panel) => settled(p, () => !!document.querySelector('.src-maps'), null, 8000);
      const notes = (p = panel) => p.evaluate(() => [...document.querySelectorAll('.src-note')].map((x) => x.textContent).join(' '));
      const shown = async (p = panel) => {
        await settled(p, () => !document.querySelector('#src-body .spin'), null, 8000);
        return p.evaluate(() => ({
          open: !document.querySelector('#src-view').hidden,
          name: $('#src-open-name').textContent,
          at: $('#src-open-at').textContent,
          facts: $('#src-open-facts').textContent,
          text: $('#src-code') ? [...document.querySelectorAll('.code-row')].map((r) => r.lastChild.textContent).join('\n') : $('#src-body').textContent,
          again: !$('#src-reload').hidden,
        }));
      };
      const back = (p = panel) => p.click('#src-back');

      await panel.evaluate(() => show('sources'));
      await list();
      check('the group is closed, and says that nothing was read', JSON.stringify(await group()) === JSON.stringify(['+ Original sources (maps) | not read yet']), JSON.stringify(await group()));
      await press('maps');
      check('opened, it offers to look, with the number of files', JSON.stringify(await group()) === JSON.stringify(['- Original sources (maps) | not read yet', '  Look in 15 scripts and stylesheets | ']), JSON.stringify(await group()));
      await panel.focus('.src-maps');
      await panel.keyboard.press('*');
      await panel.waitForTimeout(300);
      check('and nothing is downloaded for that, also not when every row is opened', asked.length === 0, asked.join(' '));

      await press('ask');
      await done();
      const got = await group();
      check('one click finds the maps of scripts and stylesheets, of this page, its frames and another site', JSON.stringify(got) === JSON.stringify([
        '- Original sources (maps) | 16 files', '  Look again | ',
        '  + app.css | 1 file', '  + app.js | 7 files', '  + head.js | 2 files', '  + dev.js | 2 files', '  gone.js | not read: HTTP 404', '  page.js | not read: what came is not a source map', '  home.js | not read: blocked: private/loopback address the page itself is not on', '  odd.js | not read: its address is not a web address',
        '  + away.js | 1 file', '  + Inline script 1 | 1 file', '  + boxed.js | 1 file', '  + Inline script 1 | 1 file',
      ]), got.join('\n'));
      const times = (what) => asked.filter((x) => x === what).length;
      check('each file and each map is read once, also when two scripts name the same map', times('127.0.0.1/demo/orig/app.js') === 1 && times('127.0.0.1/demo/orig/app.js.map') === 1 && new Set(asked).size === asked.length, asked.join(' '));
      check('an address in the private network is not asked for, nor one that is not of the web', !asked.some((x) => /192\.168|abc/.test(x)), asked.join(' '));
      check('the count above the list has them apart', /^18 files and 16 original sources\.$/.test(await panel.textContent('#src-count')), await panel.textContent('#src-count'));
      const why = async (name) => { await panel.evaluate((w) => [...document.querySelectorAll('.src-map')].find((r) => r.querySelector('.src-name').textContent === w).focus(), name); return panel.textContent('#src-at'); };
      const reasons = [await why('gone.js'), await why('page.js'), await why('home.js'), await why('odd.js')];
      check('the line above the tree has the reason with the address', reasons[0] === 'HTTP 404: ' + base + 'orig/gone.js.map' && reasons[1] === 'what came is not a source map: ' + base + 'orig/page.js.map' && /^blocked: private/.test(reasons[2]) && reasons[3] === 'its address is not a web address: chrome-extension://abc/odd.map', reasons.join('\n'));

      // The files of one map.
      const openMap = (name, p = panel) => p.evaluate((w) => { const r = [...document.querySelectorAll('.src-map')].find((x) => x.querySelector('.src-name').textContent === w && x.getAttribute('aria-expanded') === 'false'); if (r) r.click(); }, name);
      const openAll = (p = panel) => p.evaluate(() => { const q = () => { const all = [...document.querySelectorAll('#src-tree .src-row')]; return all.slice(all.findIndex((r) => r.classList.contains('src-maps'))).find((r) => r.matches('.src-folder[aria-expanded="false"]')); }; for (let r, n = 0; n < 50 && (r = q()); n++) r.click(); });
      await openMap('app.js');
      await openAll();
      const tree = (await group()).filter((x) => /^ {4}/.test(x)).map((x) => x.slice(4));
      check('they are in the folders the map names', JSON.stringify(tree) === JSON.stringify(['- shop/ | 6 files', '  - node_modules/tiny/ | 1 file', '    index.js | 41 B', '  - src/ | 4 files', '    - pages/ | 2 files', '      cart.ts | 106 B', '      home.tsx | 41 B', '    App.vue?1a2b | 36 B', '    \ufffdgnp.ts | 0 B', '  external "x" | not in the map', '- view/ | 1 file', '  latin.css | not in the map']), tree.join('\n'));
      asked.length = 0;
      await press('cart.ts');
      const cart = await shown();
      check('one opens with its text as it is, without a request', cart.text === '// দোকান – café\nexport const total: number = 1;\nconst mark = "<img src=x onerror=alert(1)>";\n' && asked.length === 0 && !cart.again, JSON.stringify(cart));
      check('and says what it is and where it is from', cart.at === 'From the source map of app.js: webpack://shop/./src/pages/cart.ts' && cart.facts === 'Original source · 4 lines · 106 BAn original file, as its source map gives it. The page runs app.js instead.', cart.at + '|' + cart.facts);
      check('it is only text, never part of the panel', await panel.evaluate(() => !document.querySelector('#src-view img')));
      const colours = async () => settled(panel, () => [...CSS.highlights].some(([n, x]) => /^code-/.test(n) && x.size > 0), null, 5000);
      check('TypeScript has colours', await colours());
      // Pretty print was left on for another file: an original stays as its author wrote it.
      await back();
      await panel.evaluate(() => (srcS.pretty = true));
      await press('cart.ts');
      await panel.waitForTimeout(400);
      const asWritten = await shown();
      check('it has no pretty print, also when that is on', asWritten.text === cart.text && asWritten.facts === cart.facts && (await panel.isHidden('#src-pretty')) && (await colours()), JSON.stringify(asWritten));
      await panel.evaluate(() => (srcS.pretty = false));
      await back();
      check('"Files" goes back to its row', (await panel.evaluate(() => document.activeElement.querySelector('.src-name').textContent)) === 'cart.ts');
      await press('App.vue?1a2b');
      check('a Vue file is coloured as HTML', (await colours()) && (await panel.evaluate(() => srcS.view.got.lang)) === 'html');
      await back();
      await press('latin.css');
      const near = await shown();
      check('a file whose text is not in the map is read from the address the map gives', near.text === '/* café */\n' && near.at === base + 'view/latin.css' && near.again && asked.join() === '127.0.0.1/demo/view/latin.css', JSON.stringify(near) + asked);
      await back();
      await press('external "x"');
      check('and one without such an address says so', (await shown()).text === 'The source map names this file, but it does not hold its text or a web address for it.', (await shown()).text);
      await back();
      const one = async (map, file, p = panel) => { await openMap(map, p); await openAll(p); await press(file, p); const s = await shown(p); await back(p); return s.text; };
      const others = [await one('dev.js', 'b.ts'), await one('head.js', 'two.js'), await one('away.js', 'index.ts'), await one('app.css', '_shop.scss'), await one('boxed.js', 'boxed.ts')];
      check('also from a bundle with eval, a map in sections, another site, a stylesheet and a frame', JSON.stringify(others) === JSON.stringify(['let b;', 'two', 'without the cookie', '$ink: #222; // ink\nh1 { color: $ink; }\n', 'let boxed;']), JSON.stringify(others));

      // Filter and type.
      await panel.fill('#src-filter', 'pages cart');
      const found = await panel.evaluate(() => [...document.querySelectorAll('#src-tree .src-name')].map((x) => x.textContent).join(' > '));
      check('the filter finds an original file by its folder and name', found === 'This page > Original sources (maps) > app.js > shop/src/pages/ > cart.ts' && /^1 of \d+ files\.$/.test(await panel.textContent('#src-count')), found + ' ' + (await panel.textContent('#src-count')));
      await panel.fill('#src-filter', '');
      const kind = await panel.evaluate(() => [...document.querySelectorAll('#src-kind option')].map((o) => o.textContent).find((t) => /Original/.test(t)));
      await panel.selectOption('#src-kind', 'source');
      const only = await panel.evaluate(() => [document.querySelectorAll('#src-tree .src-file').length, document.querySelectorAll('.src-site, .src-ask').length].join());
      await panel.selectOption('#src-kind', '');
      check('and there is a type for them', kind === 'Original source (16)' && only === '16,0', kind + ' ' + only);

      // Read again, another DevForge tab, a reload.
      const names = async (p = panel) => (await group(p)).map((x) => x.trim().split(' |')[0].replace(/^[-+] /, '')).join();
      const all = await names();
      asked.length = 0;
      await panel.click('#src-read');
      await panel.waitForTimeout(500);
      await panel.evaluate(() => show('tokens'));
      await panel.evaluate(() => show('sources'));
      await list();
      check('"Read again" and another DevForge tab keep them, without a new download', (await names()) === all && asked.length === 0, asked.join(' '));
      await press('cart.ts');
      await panel.evaluate(() => (window.oldScan = srcS.scan));
      asked.length = 0;
      await target.reload();
      await settled(panel, () => srcS.scan && srcS.scan !== window.oldScan, null, 8000);
      const stays = await shown();
      const reread = await panel.evaluate(() => srcS.scan.maps.of !== srcS.scan.of);
      await back();
      check('after a reload they stay too, and the row says they are from before', stays.name === 'cart.ts' && reread && (await names()) === all.replace('Look again', 'Look again (the page was reloaded)') && !asked.some((x) => /\.map$/.test(x)), stays.name + ' ' + (await names()));
      await press('ask');
      await done();
      check('looking again reads the maps of the new page', /^Original sources \(maps\),Look again,app\.css,/.test(await names()) && asked.some((x) => /app\.js\.map$/.test(x)), await names());

      // A map that could not be read can be asked for again.
      await panel.evaluate(() => { window.realFetch = window.fetchPageFile; window.fetchPageFile = async () => ({ bytes: new TextEncoder().encode('{"version":3,"sources":["back.ts"],"sourcesContent":["back"],"mappings":""}'), type: '', own: true }); });
      const askMap = (name) => panel.evaluate((n) => [...document.querySelectorAll('.src-map')].find((r) => r.querySelector('.src-name').textContent === n).click(), name);
      const hasOne = (name) => settled(panel, (n) => [...document.querySelectorAll('.src-map')].some((r) => r.textContent.trim() === n + '1 file'), name, 4000);
      await askMap('gone.js');
      const retried = await hasOne('gone.js');
      await panel.evaluate(() => (window.fetchPageFile = window.realFetch));
      check('a click on a map that could not be read tries again', retried, (await group()).join('\n'));

      // While it reads: stop, a page that changes, a tab that closes, too much at once.
      // The list of this page is there, with the group open.
      const at = async (page) => { await settled(panel, (w) => srcS.scan && srcS.scan.page.endsWith(w), page, 8000); await list(); await panel.evaluate(() => { const r = document.querySelector('.src-maps[aria-expanded="false"]'); if (r) r.click(); }); };
      await target.goto(base + 'orig-slow');
      await at('orig-slow');
      check('another page has its own maps', (await names()) === 'Original sources (maps),Look in 13 scripts and stylesheets', await names());
      asked.length = 0;
      await press('ask');
      await settled(panel, () => /^Reading [1-9]\d* of 13\. Click to stop\.$/.test(document.querySelector('.src-ask .src-name').textContent), null, 4000);
      const during = await panel.evaluate(() => [document.querySelector('.src-ask .src-name').textContent, document.querySelector('.src-maps .src-facts').textContent, document.activeElement.className].join());
      await press('ask');
      await panel.waitForTimeout(900);
      const stopped = asked.length;
      await panel.waitForTimeout(500);
      check('it says how far it is, and a second click stops it', /^Reading \d+ of 13\. Click to stop\.,reading…,src-row src-ask$/.test(during) && asked.length === stopped && stopped < 12 && /Stopped before every file was looked at\./.test(await notes()) && /^Look again$/.test(await panel.textContent('.src-ask .src-name')), during + ' ' + stopped + ' ' + (await notes()));
      await press('ask');
      await panel.evaluate(() => show('tokens'));
      await panel.waitForTimeout(400);
      await panel.evaluate(() => show('sources'));
      await done();
      check('it goes on while the user is in another DevForge tab', (await group())[0] === '- Original sources (maps) | 12 files' && (await group()).length === 14, (await group()).join('\n'));
      await press('ask');
      await panel.evaluate(() => (srcS.scan.maps.bytes = 60e6));
      await done();
      const wait = await group();
      check('over 50 MB of maps the rest waits for a click each', wait.length === 14 && / not read yet$/.test(wait[0]) && wait.slice(2).every((x) => /^ {2}slow-\d+\.js \| click to read$/.test(x)) && /12 source maps are not read yet, because the others are over 50\.0 MB together\. Click one to read it\./.test(await notes()), wait.join('\n') + (await notes()));
      asked.length = 0;
      await askMap('slow-3.js');
      const oneMore = await hasOne('slow-3.js');
      check('and that click reads only that one', oneMore && asked.filter((x) => /\.map$/.test(x)).join() === '127.0.0.1/demo/orig/slow-3.map', asked.join(' '));

      await press('ask');
      await panel.waitForTimeout(400);
      await target.goto(base + 'originals');
      await at('originals');
      asked.length = 0;
      await panel.waitForTimeout(1200);
      check('a page that goes away takes its maps with it, and nothing more is asked for', /Look in 15 scripts/.test(await names()) && !asked.some((x) => /slow-/.test(x)), (await names()) + asked.join(' '));
      await target.goBack();
      await at('orig-slow');
      const atBack = await names();
      await target.goForward();
      await at('originals');
      check('back and forward ask anew', /Look in 13/.test(atBack) && /Look in 15/.test(await names()), atBack + ' ' + (await names()));

      // Two panels, two windows.
      const two = await openPanel(env, base + 'orig-slow');
      await two.panel.evaluate(() => show('sources'));
      await list(two.panel);
      await two.panel.evaluate(() => document.querySelector('.src-maps').click());
      await press('ask', two.panel);
      await done(two.panel);
      await panel.bringToFront();
      await at('originals');
      check('two panels have their own maps', (await names(two.panel)).split(',').length === 14 && /Look in 15/.test(await names()), (await names(two.panel)) + ' ' + (await names()));
      await press('ask', two.panel);
      const far = await env.sw.evaluate((url) => chrome.windows.create({ url }).then((w) => w.id), base + 'src/frame.html');
      await done(two.panel);
      check('another window does not disturb the reading', (await group(two.panel))[0] === '- Original sources (maps) | 12 files', (await group(two.panel)).join('\n'));
      await env.sw.evaluate((id) => chrome.windows.remove(id), far);
      await two.panel.close();
      await two.target.close();

      // Settings, "all sites" off for the page: nothing is read. Then a page nothing can be read on, and a closed tab.
      await target.goto(base + 'src/frame.html');
      await settled(panel, () => srcS.scan && /frame\.html$/.test(srcS.scan.page), null, 8000);
      await target.goto('chrome://version');
      check('a page that cannot be read has no such group', await settled(panel, () => document.querySelector('#src-list .sev-error') && !document.querySelector('.src-maps'), null, 8000), await panel.textContent('#src-list'));
      const next = await env.ctx.newPage();
      await next.goto(base + 'originals');
      await target.goto(base + 'orig-slow');
      await target.bringToFront();
      await at('orig-slow');
      await press('ask');
      await panel.waitForTimeout(400);
      await target.close();
      await next.bringToFront();
      const over = await settled(panel, () => srcS.scan && /originals$/.test(srcS.scan.page), null, 8000);
      await panel.waitForTimeout(800);
      check('with its tab closed in the middle, the next tab shows its own list', over && (await list()) && !(await names()).includes('slow-'), await names());
      await next.close();
      const saved = await kept();
      check('nothing of the original files is saved', !/cart\.ts|webpack:|orig\/|দোকান/.test(saved), saved.slice(0, 300));
      check('no page errors with source maps', errors.length === 0, errors.join(' | '));
      await panel.close();
    }
    if (run('SourcesKeep')) {
      // Sources tab: the original files stay with their page while other tabs of the browser are in front.
      const port = fx.demo.port;
      const base = `http://127.0.0.1:${port}/demo/`;
      const { panel, target, tabId, errors } = await openPanel(env, base + 'src/frame.html');
      await followFront(panel, tabId);
      await target.evaluate(() => navigator.serviceWorker.getRegistrations().then((all) => Promise.all(all.map((r) => r.unregister()))));
      await target.goto(base + 'originals');
      await target.waitForFunction(() => window.ready === true);
      await panel.setViewportSize({ width: 380, height: 700 });
      const asked = [];
      const log = (r) => /^http/.test(r.url()) && asked.push(r.url().replace(/^http:\/\/|:\d+/g, ''));
      target.on('request', log);
      panel.on('request', log);
      const at = (page, p = panel) => settled(p, (w) => srcS.scan && srcS.scan.page.endsWith(w) && document.querySelector('#src-tree .src-row') && !document.querySelector('#src-list .spin'), page, 8000);
      const rows = (p = panel) => p.evaluate(() => [...document.querySelectorAll('#src-tree .src-row')].map((r) => r.getAttribute('aria-level') + ({ true: '-', false: '+' }[r.getAttribute('aria-expanded')] || ' ') + r.querySelector('.src-name').textContent + ' | ' + r.querySelector('.src-facts').textContent).join('\n'));
      const press = (what, p = panel) => p.evaluate((w) => { const r = [...document.querySelectorAll('#src-tree .src-row')].find((x) => x.querySelector('.src-name').textContent === w || (w === 'ask' && x.classList.contains('src-ask')) || (w === 'maps' && x.classList.contains('src-maps'))); if (r) r.click(); return !!r; }, what);
      const openMaps = (p = panel) => p.evaluate(() => { const r = document.querySelector('.src-maps[aria-expanded="false"]'); if (r) r.click(); });
      const done = (p = panel) => settled(p, () => srcS.scan && srcS.scan.maps && !srcS.scan.maps.busy, null, 12000);
      const label = (p = panel) => p.evaluate(() => (document.querySelector('.src-ask .src-name') || {}).textContent);
      const look = async (p = panel) => { await openMaps(p); await press('ask', p); await done(p); };
      const read = () => asked.filter((x) => /\/orig\//.test(x)).join(' ');
      const fresh = /^Look in \d+ scripts and stylesheets$/;

      await panel.evaluate(() => show('sources'));
      await at('/originals');
      await look();
      await press('app.js');
      await press('shop/');
      await panel.evaluate(() => [...document.querySelectorAll('.src-map')].find((r) => /app\.js/.test(r.textContent)).focus());
      const before = await rows();
      check('the original files are listed to begin with', /Original sources \(maps\) \| 16 files/.test(before) && /shop\//.test(before), before);

      // Another tab of the browser and back.
      const other = await env.ctx.newPage();
      await other.goto(base + 'src/frame.html');
      asked.length = 0;
      const away = async () => { await other.bringToFront(); return at('/src/frame.html'); };
      const home = async () => { await target.bringToFront(); return at('/originals'); };
      check('another browser tab shows its own files', (await away()) && !/app\.css/.test(await rows()), await rows());
      await home();
      check('back in the first tab its original files are there, with the same rows open', (await rows()) === before, await rows());
      check('and nothing of them was downloaded again', !read(), read());
      check('the row does not say that the page was loaded again', (await label()) === 'Look again', await label());
      check('the row the keyboard was on is the one Tab goes to', /^app\.js/.test(await panel.evaluate(() => document.querySelector('#src-tree [tabindex="0"]').textContent)));
      await panel.evaluate(() => [...document.querySelectorAll('.src-row')].find((r) => /^away\.js/.test(r.querySelector('.src-name').textContent) && r.classList.contains('src-map')).click());
      for (const dir of await panel.evaluate(() => { const all = [...document.querySelectorAll('#src-tree .src-row')]; return all.slice(all.findIndex((r) => /^away\.js/.test(r.textContent) && r.classList.contains('src-map')) + 1).filter((r) => r.matches('.src-folder[aria-expanded="false"]')).map((r) => r.querySelector('.src-name').textContent).slice(0, 1); })) await press(dir);
      await press('index.ts');
      await settled(panel, () => document.querySelector('.code-row'), null, 5000);
      const text = await panel.evaluate(() => [...document.querySelectorAll('.code-row')].map((r) => r.lastChild.textContent).join('\n'));
      check('a file of the kept list opens without a request', text === 'without the cookie' && !read(), text + ' ' + read());
      await panel.click('#src-back');
      const now = await rows();
      for (let i = 0; i < 4; i++) {
        await other.bringToFront();
        await target.bringToFront();
      }
      await home();
      await panel.waitForTimeout(500);
      check('nor are they lost when tabs change fast', (await rows()) === now && !read(), (await rows()) + read());

      // The tab changes right after the page behind gave its first answer.
      await away();
      await panel.evaluate(() => {
        window.realCall = window.call;
        const from = DF.state.tabId;
        window.call = async (name, ...rest) => {
          const r = await window.realCall(name, ...rest);
          while (name === 'siteResources' && DF.state.tabId === from) await new Promise((next) => setTimeout(next, 20));
          return r;
        };
      });
      await panel.click('#src-read');
      await home();
      await settled(panel, () => /originals$/.test(srcS.scan.page), null, 4000);
      await panel.waitForTimeout(300);
      await panel.evaluate(() => (window.call = window.realCall));
      check('nor when one reading began in the other tab', (await rows()) === now && !read(), (await rows()) + read());

      // Another tab of the panel is open while the browser tab changes, and a page nothing can be read on.
      await panel.evaluate(() => show('tokens'));
      await other.bringToFront();
      await panel.waitForTimeout(300);
      await panel.evaluate(() => show('sources'));
      await at('/src/frame.html');
      await panel.evaluate(() => show('tokens'));
      await target.bringToFront();
      await panel.waitForTimeout(300);
      await panel.evaluate(() => show('sources'));
      await home();
      check('they stay when another DevForge tab was open meanwhile', (await rows()) === now && !read(), await rows());
      await other.goto('chrome://version');
      await other.bringToFront();
      const shut = await settled(panel, () => document.querySelector('#src-list .sev-error'), null, 8000);
      const bare = await panel.evaluate(() => [...document.querySelectorAll('#src-at, #src-saves button')].filter((x) => x.checkVisibility()).map((x) => x.textContent).join());
      check('a page DevForge cannot read has no hint about a list and no save buttons', shut && bare === '', bare);
      await home();
      check('they stay after a page nothing can be read on', (await rows()) === now && !read(), await rows());
      check('and the hint is back with the list', await panel.isVisible('#src-at'));

      // What else could take the list away.
      const themes = [];
      for (let i = 0; i < 3; i++) {
        await panel.click('#btn-theme');
        await panel.waitForTimeout(150);
        themes.push(await rows());
      }
      check('a change of theme keeps them', themes.every((x) => x === now) && !read(), themes.find((x) => x !== now));
      await target.evaluate(() => { const f = document.createElement('iframe'); f.src = '/demo/src/frame.html'; document.body.append(f); });
      // Chrome says nothing to the panel about it, so "Read again" adds it.
      await target.waitForFunction(() => { const d = document.querySelector('iframe[src$="frame.html"]').contentDocument; return d && d.readyState === 'complete' && /frame\.html$/.test(d.URL); });
      await panel.click('#src-read');
      const late = await settled(panel, () => /Frame: frame\.html/.test(document.querySelector('#src-tree').textContent), null, 8000);
      check('a frame that loads late joins the list, and they stay', late && /Original sources \(maps\) \| 16 files/.test(await rows()) && (await label()) === 'Look again' && !read(), (await rows()) + read());
      await target.evaluate(() => { location.hash = 'part'; });
      await panel.waitForTimeout(500);
      check('a link to a part of the page keeps them', /\| 16 files/.test(await rows()) && !read(), await rows());
      await panel.evaluate(() => { window.realScan = window.readFrame; window.readFrame = () => { throw new Error('no'); }; });
      await panel.evaluate(() => { window.realCall = window.call; window.call = async () => { throw new Error('No response from the page (it may have navigated). Try again.'); }; });
      await panel.click('#src-read');
      const failed = await settled(panel, () => document.querySelector('#src-list .sev-error'), null, 4000);
      await panel.evaluate(() => { window.call = window.realCall; window.readFrame = window.realScan; });
      await panel.click('#src-read');
      await at('/originals');
      check('one reading that fails does not take them away', failed && /\| 16 files/.test(await rows()) && !read(), failed + ' ' + (await rows()));
      const wide = await env.sw.evaluate((url) => chrome.windows.create({ url }).then((w) => w.id), base + 'src/frame.html');
      await panel.waitForTimeout(500);
      await env.sw.evaluate((id) => chrome.windows.remove(id), wide);
      await home();
      check('another window keeps them', /\| 16 files/.test(await rows()) && !read(), await rows());

      // The page behind is loaded again, or goes somewhere else.
      await other.goto(base + 'src/frame.html');
      await away();
      await target.reload();
      await target.waitForFunction(() => window.ready === true);
      asked.length = 0;
      await home();
      check('loaded again behind another tab: they stay and the row says so, as in front', /\| 16 files/.test(await rows()) && (await label()) === 'Look again (the page was reloaded)' && !asked.some((x) => /\.map$/.test(x)), (await label()) + asked);
      await away();
      await target.goto(base + 'src/frame.html');
      await target.goBack();
      await panel.waitForTimeout(300);
      await home();
      await openMaps();
      check('a page that went somewhere else behind another tab and came back is asked anew', fresh.test(await label()), await label());
      await look();
      await target.goto(base + 'src/frame.html');
      await at('/src/frame.html');
      await away();
      await target.bringToFront();
      await panel.waitForTimeout(300);
      await target.goto(base + 'originals');
      await at('/originals');
      await openMaps();
      check('so is one that did it in front', fresh.test(await label()), await label());

      // Chrome puts a tab behind to sleep to save memory, which gives it a new id. An older Chrome closes when that
      // happens to a tab Playwright holds.
      if ((await panel.evaluate(() => Number(/Chrome\/(\d+)/.exec(navigator.userAgent)[1]))) >= 158) {
        const sleeper = await env.sw.evaluate((url) => chrome.tabs.create({ url }).then((t) => t.id), base + 'originals?asleep');
        await at('/originals?asleep');
        await look();
        const awake = await panel.evaluate(() => srcS.scan.maps.list.length);
        const sleep = (id) => env.sw.evaluate((n) => chrome.tabs.discard(n).then((t) => t.id), id);
        await away();
        const slept = await sleep(sleeper);
        asked.length = 0;
        await env.sw.evaluate((id) => chrome.tabs.update(id, { active: true }), slept);
        await at('/originals?asleep');
        const woke = [await label(), await panel.evaluate(() => (srcS.scan.maps ? srcS.scan.maps.list.length : 0))];
        check('a tab that Chrome put to sleep has them when it wakes', awake === 12 && woke.join() === 'Look again (the page was reloaded),12' && !asked.some((x) => /\.map$/.test(x)), sleeper + ' ' + slept + ' ' + awake + ' ' + woke);
        await panel.evaluate(() => show('tokens'));
        await other.bringToFront();
        await settled(panel, () => /src\/frame\.html$/.test(DF.state.url), null, 4000);
        const again = await sleep(slept);
        await env.sw.evaluate((id) => chrome.tabs.update(id, { active: true }), again);
        await settled(panel, () => /asleep$/.test(DF.state.url), null, 4000);
        await panel.evaluate(() => show('sources'));
        await at('/originals?asleep');
        check('also when another DevForge tab was open', (await panel.evaluate(() => (srcS.scan.maps ? srcS.scan.maps.list.length : 0))) === 12, await label());
        await target.bringToFront();
        await env.sw.evaluate((id) => chrome.tabs.remove(id), again);
        await at('/originals');
      }

      // Left in the middle of the reading.
      await target.goto(base + 'orig-slow');
      await at('/orig-slow');
      await openMaps();
      await press('ask');
      await settled(panel, () => srcS.scan.maps && srcS.scan.maps.done > 1, null, 5000);
      await away();
      await panel.waitForTimeout(1500);
      await target.bringToFront();
      await at('/orig-slow');
      const half = [await label(), await panel.evaluate(() => JSON.stringify([srcS.scan.maps && [srcS.scan.maps.busy, srcS.scan.maps.missed.length, srcS.scan.maps.list.filter((m) => m.state === 'failed' || m.state === 'busy').length], [...document.querySelectorAll('.src-note')].map((x) => x.textContent)]))];
      check('left while it reads, it stops, says so on return and blames no file', half[0] === 'Look again' && half[1] === '[[false,0,0],["Stopped before every file was looked at."]]', half.join(' '));
      await press('ask');
      await done();
      check('and the next look finds all', /Original sources \(maps\) \| 12 files/.test(await rows()), await rows());

      // A file that fails because its tab is no longer in front is not one that has no map.
      const leftWith = async (part) => {
        await panel.evaluate((w) => {
          window.realFetch = window.fetchPageFile;
          const from = DF.state.tabId;
          window.fetchPageFile = async (url, ...rest) => {
            if (!url.endsWith(w)) return window.realFetch(url, ...rest);
            window.held = true;
            while (DF.state.tabId === from) await new Promise((r) => setTimeout(r, 20));
            throw new Error('HTTP 403');
          };
        }, part);
        await press('ask');
        await settled(panel, (all) => window.held && srcS.scan.maps.done >= srcS.scan.maps.all - all, 1, 8000);
        await away();
        await home2();
        await panel.evaluate(() => { window.fetchPageFile = window.realFetch; window.held = false; });
        return panel.evaluate(() => JSON.stringify([srcS.scan.maps.missed.length, srcS.scan.maps.list.filter((m) => m.state !== 'read').map((m) => m.name + ' ' + m.state), [...document.querySelectorAll('.src-note')].map((x) => x.textContent)]));
      };
      const home2 = async () => { await target.bringToFront(); return at('/orig-slow'); };
      const [script, itsMap] = [await leftWith('/slow-11.js'), await leftWith('/slow-11.map')];
      check('a script that could not be read because of that is not blamed', /^\[0,/.test(script) && /"Stopped before every file was looked at\."/.test(script), script);
      check('nor is a map, which waits for the next look', itsMap === '[0,["slow-11.js waiting"],["Stopped before every file was looked at."]]', itsMap);

      // An answer that comes late is about the tab it was asked in.
      await panel.evaluate((url) => { window.slowAnswer = call('fetchInPage', url, 1e6, 9000); }, base + 'orig/late.js');
      await panel.waitForTimeout(100);
      await away();
      const own = () => panel.evaluate(() => docOrigin.get(DF.state.tabId));
      const mine = await own();
      const came = await panel.evaluate(() => window.slowAnswer.then((r) => r.ok));
      check('a late answer from the tab behind does not pass for the page in front', came && mine === (await own()) && mine === (await other.evaluate(() => performance.timeOrigin)), mine + ' ' + (await own()));
      await home2();

      // The command palette goes to the parts of the tab, and clicks nothing for the user.
      const go = async (words) => {
        await panel.keyboard.press('Control+k');
        await panel.fill('#pal-input', words);
        const first = await panel.textContent('#pal-list li');
        await panel.keyboard.press('Enter');
        await panel.waitForTimeout(150);
        await settled(panel, () => document.querySelector('#src-filter') && document.activeElement !== document.body, null, 5000);
        return first + ' | ' + (await panel.evaluate(() => document.activeElement.id || document.activeElement.className));
      };
      await target.goto(base + 'originals');
      await at('/originals');
      await panel.fill('#src-filter', 'nothing has this name');
      await panel.evaluate(() => show('tokens'));
      asked.length = 0;
      const ways = [await go('typescript'), await go('source save zip'), await go('find a file of this page')];
      await openMaps();
      check('the palette goes to the original files, the ZIP button and the filter', ways[0] === 'Sources: original files from source maps | src-row src-ask' && /^Sources: save the files of this page as a ZIP *\| src-save-all$/.test(ways[1]) && /^Sources: find a file of this page *\| src-filter$/.test(ways[2]), ways.join('\n'));
      check('and starts nothing by itself', !asked.length && fresh.test(await label()) && (await panel.evaluate(() => !srcS.save && srcS.text === '')), asked.join(' ') + (await label()));
      await panel.evaluate(() => [...document.querySelectorAll('#src-tree .src-file')][0].click());
      const overFile = await go('typescript');
      check('also from an open file, back to the list', overFile === ways[0] && (await panel.isHidden('#src-view')), overFile);
      await target.goto('chrome://version');
      await settled(panel, () => document.querySelector('#src-list .sev-error'), null, 8000);
      await go('typescript');
      check('on a page DevForge cannot read it shows why', await panel.isVisible('#src-list .sev-error'));
      await target.goto(base + 'save');
      await at('/save');
      await panel.fill('#src-filter', 'gone');
      const missing = await settled(panel, () => [...document.querySelectorAll('#src-tree .sev-error')].some((x) => x.textContent === '404'), null, 4000);
      const withMissing = await go('source save zip');
      check('and on a page with a file that was not found it goes there all the same', missing && / \| src-save-all$/.test(withMissing), missing + withMissing);
      await panel.fill('#src-filter', '');
      await target.goto(base + 'orig-slow');
      await at('/orig-slow');
      await look();

      // Memory: a closed tab, and more than the limit.
      const held = () => panel.evaluate(() => (srcS.kept ? srcS.kept.size : -1));
      await away();
      const one = await held();
      await target.close();
      const gone = await settled(panel, () => srcS.kept && srcS.kept.size === 0, null, 4000);
      check('a closed tab takes its original files with it', one === 1 && gone, one + ' ' + (await held()));
      const tabs = [];
      for (let i = 0; i < 3; i++) {
        const t = await env.ctx.newPage();
        tabs.push(t);
        await t.goto(base + 'orig-slow?n=' + i);
        await t.bringToFront();
        await at('/orig-slow?n=' + i);
        await look();
        await panel.evaluate(() => srcS.scan.maps.list.forEach((m) => m.files.forEach((f) => (f.size = 2.2e6))));
      }
      await away();
      const most = await held();
      await tabs[2].bringToFront();
      await at('/orig-slow?n=2');
      const newest = await rows();
      await tabs[0].bringToFront();
      await at('/orig-slow?n=0');
      await openMaps();
      check('of several tabs the newest are kept, up to 50 MB together', most === 1 && /\| 12 files/.test(newest) && fresh.test(await label()), most + ' ' + (await label()) + '\n' + newest);
      const third = await env.sw.evaluate((url) => chrome.tabs.query({}).then((all) => all.find((t) => t.url === url).id), base + 'orig-slow?n=2');
      await look();
      await panel.evaluate(() => srcS.scan.maps.list.forEach((m) => m.files.forEach((f) => (f.size = 2.2e6))));
      await tabs[2].bringToFront();
      await at('/orig-slow?n=2');
      await panel.evaluate(() => srcS.scan.maps.list.forEach((m) => m.files.forEach((f) => (f.size = 5e6))));
      await tabs[0].bringToFront();
      await at('/orig-slow?n=0');
      await panel.waitForTimeout(300);
      const alone = await held();
      check('one that is over 50 MB by itself is kept', alone === 1, alone);
      await tabs[0].close();
      await away();
      await panel.waitForTimeout(300);
      const left = await panel.evaluate(() => [...srcS.kept.keys()].join());
      check('a tab closed in front is not kept, and pushes no other out', left === String(third), left + ' ' + third);
      await tabs[1].close();
      await tabs[2].close();

      // Should the news of another page be missed, the address decides.
      await other.goto(base + 'originals');
      await other.bringToFront();
      await at('/originals');
      await panel.evaluate(() => {
        const maps = { of: 'x', busy: false, done: 0, all: 0, list: [], missed: [], bytes: 0 };
        srcS.kept.set(DF.state.tabId, { page: location.href, maps, open: new Map(), at: '' });
        srcS.scan = null;
      });
      await panel.click('#src-read');
      await at('/originals');
      await openMaps();
      check('what was kept for another address is not shown', fresh.test(await label()) && (await held()) === 0, await label());
      await other.goto(base + 'src/frame.html');

      // Two panels.
      const two = await openPanel(env, base + 'originals');
      await two.panel.evaluate(() => show('sources'));
      await at('/originals', two.panel);
      await look(two.panel);
      await other.bringToFront();
      await at('/src/frame.html');
      check('two panels keep their own', /\| 16 files/.test(await rows(two.panel)) && (await held()) === 0, await held());
      await two.panel.close();
      await two.target.close();
      const saved = await env.sw.evaluate(async () => JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null)]));
      check('nothing of them is saved', !/cart\.ts|webpack:|orig\//.test(saved), saved.slice(0, 300));
      check('no page errors with kept lists', errors.length === 0, errors.join(' | '));
      await other.close();
      await panel.close();
    }
    if (run('SourcesSave')) {
      // Sources tab: one file saved as it came or pretty-printed, a folder or everything as a ZIP, copy.
      const port = fx.demo.port;
      const site = `http://127.0.0.1:${port}/demo/`;
      const { panel, target, tabId, errors } = await openPanel(env, site + 'src/frame.html');
      await followFront(panel, tabId);
      await target.evaluate(() => navigator.serviceWorker.getRegistrations().then((all) => Promise.all(all.map((r) => r.unregister()))));
      await target.goto(site + 'save');
      await target.waitForFunction(() => !!window.ready);
      await panel.setViewportSize({ width: 380, height: 700 });
      const asked = [];
      const log = (r) => /^http/.test(r.url()) && asked.push(r.url().replace(/^http:\/\/|:\d+/g, ''));
      target.on('request', log);
      panel.on('request', log);
      const downloads = [];
      const note = (d) => downloads.push(d);
      panel.on('download', note);
      const kept = () => env.sw.evaluate(async () => JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null)]));
      const listed = (part, p = panel) => settled(p, (x) => srcS.scan && srcS.scan.page.endsWith(x) && document.querySelectorAll('#src-tree .src-row').length > 2, part, 10000);
      const press = (name, p = panel) => p.evaluate((w) => { const r = [...document.querySelectorAll('#src-tree .src-row')].find((x) => x.querySelector('.src-name').textContent === w); if (r) r.click(); return !!r; }, name);
      const openAll = (p = panel) => p.evaluate(() => { for (let r, n = 0; n < 60 && (r = document.querySelector('#src-tree [aria-expanded="false"]:not(.src-maps)')); n++) r.click(); });
      const loaded = (p = panel) => settled(p, () => !document.querySelector('#src-body .spin'), null, 8000);
      const open = async (name) => { await press(name); await loaded(); };
      const buttons = () => panel.evaluate(() => [...document.querySelectorAll('#src-file-bar button')].filter((b) => !b.hidden).map((b) => b.textContent).join(', '));
      const saved = async (press, p = panel) => { const [d] = await Promise.all([p.waitForEvent('download', { timeout: 25000 }), press()]); return { name: d.suggestedFilename(), bytes: fs.readFileSync(await d.path()) }; };
      const served = async (address) => Buffer.from(await (await fetch(site + address)).arrayBuffer());
      const wrong = () => panel.textContent('#src-file-said');
      const said = (p = panel) => p.textContent('#src-said');
      const unzip = async (f) => { const { files } = await DFZip.read(new Uint8Array(f.bytes)); return { names: files.map((x) => x.path), text: (n) => { const one = files.find((x) => x.path === n); return one ? Buffer.from(one.data).toString() : null; }, bytes: (n) => Buffer.from(files.find((x) => x.path === n).data) }; };
      const zipDone = (p = panel) => settled(p, () => !srcS.save, null, 25000);

      await panel.evaluate(() => show('sources'));
      await listed('/demo/save');
      const bar = () => panel.evaluate(() => [...document.querySelectorAll('#src-save-bar button')].map((b) => b.textContent + (b.disabled ? ' (off)' : '')).join(', '));
      check('the list offers everything as a ZIP, and a folder once one is chosen', (await bar()) === 'Save a folder as ZIP (off), Save all as ZIP', await bar());
      const onRow = async (cls) => { await panel.evaluate((c) => document.querySelector(c).focus(), cls); return bar(); };
      const pageRow = await onRow('.src-frame');
      const groupRow = await onRow('.src-maps');
      await press('Original sources (maps)');
      const askRow = await onRow('.src-ask');
      await press('Original sources (maps)');
      check('the row of the page reads well on the button', pageRow === 'Save this page as ZIP, Save all as ZIP', pageRow);
      check('a row that holds no files yet offers no folder', groupRow === 'Save a folder as ZIP (off), Save all as ZIP' && askRow === groupRow, groupRow + ' ' + askRow);
      await openAll();
      await press('js/');
      const chosen = await bar();
      await press('js/');
      check('the chosen folder is named on its button', chosen === 'Save js/ as ZIP, Save all as ZIP' && (await bar()) === chosen, chosen);
      check('none of that downloads anything', asked.length === 0, asked.join(' '));
      // A long list, scrolled: the button stays in sight and does not hide the row the keyboard is on.
      await panel.setViewportSize({ width: 380, height: 420 });
      const covered = (note) => panel.evaluate(async (said) => {
        srcS.said = said;
        srcS.tellSave();
        const on = (x) => { const r = x.getBoundingClientRect(); return document.elementFromPoint(r.left + 20, r.top + r.height / 2); };
        const bad = [];
        for (const r of [...document.querySelectorAll('#src-tree .src-row')].reverse()) {
          r.focus();
          await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
          if (!r.contains(on(r))) bad.push(r.textContent);
          if (document.querySelector('main').scrollTop > 300 && on(document.querySelector('#src-save-all')).id !== 'src-save-all') bad.push('the button');
        }
        srcS.said = '';
        srcS.tellSave();
        return bad.join();
      }, note);
      const hides = [await covered(''), await covered('One file could not be read. '.repeat(9))];
      check('the buttons stay in sight in a long list and never cover the row the keyboard is on', !hides[0], hides[0]);
      check('nor does a long note under them', !hides[1], hides[1]);
      // The name on the folder button changes as the mouse goes down. If the rows moved then, the click would be lost.
      await panel.setViewportSize({ width: 280, height: 1400 });
      await press('js/');
      await press('js/');
      await panel.locator('#src-tree .src-file', { hasText: 'away.js' }).click();
      const opened = await panel.textContent('#src-open-name');
      check('a click opens the file also when it changes the folder on the button', opened === 'away.js' && (await panel.isVisible('#src-view')), opened);
      await loaded();
      await panel.click('#src-back');
      const tops = await panel.evaluate(() => [...document.querySelectorAll('#src-tree .src-row')].map((r) => { r.focus(); return document.querySelector('#src-tree').offsetTop; }));
      check('the list stays where it is, whichever row is chosen', new Set(tops).size === 1, [...new Set(tops)].join(' '));
      await panel.setViewportSize({ width: 380, height: 700 });

      // One file.
      await open('pack.min.js');
      check('an open script can be saved in both ways, and copied', (await buttons()) === 'Save as served, Save pretty-printed, Copy file, Copy URL', await buttons());
      asked.length = 0;
      const own = await saved(() => panel.click('#src-save'));
      const min = await served('save/js/pack.min.js');
      check('as served it is byte for byte the file, under its name, without a second download', own.name === 'pack.min.js' && own.bytes.equals(min) && asked.length === 0, own.name + ' ' + own.bytes.length + ' ' + asked);
      const nice = await saved(() => panel.click('#src-save-pretty'));
      const plain = (b) => b.toString().replace(/\s+/g, '');
      check('pretty-printed it has the same code on more lines, also while the switch is off', nice.name === 'pack.min.pretty.js' && plain(nice.bytes) === plain(min) && nice.bytes.toString().split('\n').length > 100 && !(await panel.isChecked('#src-pretty')) && asked.length === 0, nice.name + ' ' + nice.bytes.toString().slice(0, 80));
      await panel.check('#src-pretty');
      await settled(panel, () => srcS.view.print, null, 8000);
      const both = [await saved(() => panel.click('#src-save')), await saved(() => panel.click('#src-save-pretty'))];
      check('with the switch on each button still saves its own form', both[0].bytes.equals(min) && both[1].bytes.equals(nice.bytes));
      await panel.evaluate(() => { window.clips = []; navigator.clipboard.writeText = async (t) => void window.clips.push(t); });
      const clip = async (id) => { await panel.click(id); await settled(panel, () => !srcS.view.saving, null, 4000); return panel.evaluate(() => window.clips.pop()); };
      const nicely = await clip('#src-copy');
      await panel.uncheck('#src-pretty');
      check('"Copy file" copies the whole text as it is shown', nicely === nice.bytes.toString() && (await clip('#src-copy')) === min.toString(), nicely.slice(0, 60));
      check('"Copy URL" copies the address', (await clip('#src-copy-url')) === site + 'save/js/pack.min.js');
      await panel.click('#src-back');

      // Files the panel does not show.
      await open('bean.png');
      const picture = [await buttons(), await saved(() => panel.click('#src-save'))];
      check('a picture can be saved and its address copied, no more', picture[0] === 'Save as served, Copy URL' && picture[1].name === 'bean.png' && picture[1].bytes.equals(await served('bean.png')), picture[0] + ' ' + picture[1].name);
      await panel.click('#src-back');
      await open('tone.mp3');
      asked.length = 0;
      const tone = await saved(() => panel.click('#src-save'));
      check('a sound is downloaded by that click', tone.bytes.equals(await served('save/tone.mp3')) && asked.join() === '127.0.0.1/demo/save/tone.mp3', asked.join(' '));
      await panel.click('#src-back');
      await open('big.css');
      const tooBig = await panel.textContent('#src-body');
      const big = await saved(() => panel.click('#src-save'));
      check('a file too big to show can still be saved', /too big to show here\. Save it/.test(tooBig) && big.bytes.length > 9e6 && big.bytes.subarray(0, 18).toString() === '/* with the cookie' && (await buttons()) === 'Save as served, Copy URL', tooBig + ' ' + big.bytes.length + big.bytes.subarray(0, 30));
      await panel.click('#src-back');
      downloads.length = 0;
      await open('huge.mp4');
      await panel.click('#src-save');
      await settled(panel, () => document.querySelector('#src-file-said').textContent, null, 9000);
      const huge = await wrong();
      await panel.click('#src-back');
      await open('gone.js');
      await panel.click('#src-save');
      await settled(panel, () => document.querySelector('#src-file-said').textContent, null, 9000);
      check('over 25 MB and a missing file say why nothing was saved', huge === 'The file could not be saved: over 25.0 MB' && (await wrong()) === 'The file could not be saved: HTTP 404' && downloads.length === 0, huge + ' ' + (await wrong()));
      await panel.click('#src-back');
      await open('mine.js');
      check('that message goes with the file', (await wrong()) === '');
      const mine = await saved(() => panel.click('#src-save'));
      await panel.click('#src-back');
      await open('away.js');
      const away = await saved(() => panel.click('#src-save'));
      check('a file of the site comes with the page’s cookie, one of another site without', mine.bytes.toString() === 'window.mine = "with the cookie";' && away.bytes.toString() === 'window.away = "without the cookie";', mine.bytes + ' ' + away.bytes);
      await panel.click('#src-back');
      await open('home.js');
      await panel.click('#src-save');
      await settled(panel, () => document.querySelector('#src-file-said').textContent, null, 9000);
      check('an address in the private network is not asked for', /private\/loopback/.test(await wrong()) && !asked.some((x) => /192\.168/.test(x)), await wrong());
      await panel.click('#src-back');
      await open('Inline script 1');
      const inline = [await buttons(), await saved(() => panel.click('#src-save'))];
      check('inline code is a file of its own when saved', /^Save file, Save pretty-printed, Copy file$/.test(inline[0]) && inline[1].name === 'inline-script-1.js' && inline[1].bytes.toString() === 'window.ready = "inline é";', inline[0] + ' ' + inline[1].name + ' ' + inline[1].bytes);
      await panel.click('#src-back');

      // The Secrets check, on a file that is not UTF-8.
      const keys = await served('save/js/keys.js');
      const masked = Buffer.from(keys.toString('latin1').replace(/sk_\w+/, '[REDACTED:stripe-secret]'), 'latin1');
      await open('keys.js');
      const choose = (id, by) => saved(async () => { await panel.click(by); await panel.click(id, { timeout: 5000 }); });
      const hid = await choose('#guard-mask', '#src-save');
      const left = await choose('#guard-keep', '#src-save');
      downloads.length = 0;
      await panel.click('#src-save');
      await panel.click('#guard-cancel');
      await panel.waitForTimeout(400);
      check('a value that looks like a secret can be masked, the other letters stay as they are', hid.bytes.equals(masked), hid.bytes.toString('latin1'));
      check('or kept, and Cancel saves nothing', left.bytes.equals(keys) && downloads.length === 0);
      await panel.click('#src-copy');
      await panel.click('#guard-mask', { timeout: 5000 });
      await settled(panel, () => !srcS.view.saving, null, 4000);
      const hidden = await panel.evaluate(() => window.clips.pop());
      check('the check is there for "Copy file" too', hidden === masked.toString('latin1'), hidden);
      await panel.click('#src-back');

      // A folder.
      await press('css/');
      await press('css/');
      asked.length = 0;
      const css = await saved(() => panel.click('#src-save-folder'));
      const inCss = await unzip(css);
      await zipDone();
      check('a folder is saved with its files, starting with the folder itself', /^sources-127-0-0-1-css-[\dT-]+\.zip$/.test(css.name) && inCss.names.join() === 'README.md,css/big.css,css/main.css' && inCss.text('css/main.css') === 'h1{color:#222}', css.name + ' ' + inCss.names);
      check('only those files are asked for', [...new Set(asked)].sort().join() === '127.0.0.1/demo/save/css/big.css,127.0.0.1/demo/save/css/main.css', asked.join(' '));
      check('and the tab says what was saved', /^Saved 2 files \(9\.\d MB\)\.$/.test(await said()), await said());
      await press('main.css');
      await loaded();
      await panel.click('#src-back');
      check('on a file the button is for the folder around it', /^Save css\/ as ZIP/.test(await bar()), await bar());

      // Everything.
      asked.length = 0;
      const all = await saved(async () => { await panel.click('#src-save-all'); await panel.click('#guard-keep', { timeout: 20000 }); });
      const zip = await unzip(all);
      await zipDone();
      const page = 'site/127.0.0.1_' + port + '/demo/';
      const want = ['README.md', '_devforge-secrets.md', 'inline/frame-1/inline-script-1.js', 'inline/inline-script-1.js', 'inline/inline-style-1.css', page + 'bean.png', page + 'save.html', page + 'save/box.html', page + 'save/css/big.css', page + 'save/css/main.css', page + 'save/js/box.js', page + 'save/js/keys.js', page + 'save/js/mine.js', page + 'save/js/pack.min.js', page + 'save/tone.mp3', 'site/example.com_' + port + '/demo/save/away.js'];
      const query = zip.names.find((n) => /pack\.min~\w+\.js$/.test(n));
      check('everything: the page, its frame, other sites and inline code, each in its folder', query && zip.names.filter((n) => n !== query).sort().join() === want.join(), zip.names.sort().join('\n'));
      check('as they came, with and without the cookie', zip.bytes(page + 'save/js/keys.js').equals(keys) && /"with the/.test(zip.text(page + 'save/js/mine.js')) && /"without the/.test(zip.text('site/example.com_' + port + '/demo/save/away.js')) && zip.text('inline/inline-script-1.js') === 'window.ready = "inline é";');
      check('each address is asked for once, though two frames use a file', asked.filter((x) => !/big|huge/.test(x)).every((x, i, own) => own.indexOf(x) === i) && asked.includes('127.0.0.1/demo/save/js/mine.js') && !asked.some((x) => /192\.168/.test(x)), asked.join(' '));
      const readme = zip.text('README.md');
      check('the README and the tab name what could not be read, and why', /gone\.js: HTTP 404/.test(readme) && /huge\.mp4: over 25\.0 MB/.test(readme) && /without your cookies[^\n]* big\.css\./.test(readme) && /192\.168\.1\.1\/home\.js: blocked: private/.test(readme) && /3 files could not be read: /.test(await said()), readme + (await said()));
      check('no original file is in it, or named, before maps were read', !/original/i.test(readme + zip.names), readme);
      const without = await saved(async () => { await panel.click('#src-save-all'); await panel.click('#guard-omit', { timeout: 20000 }); });
      await zipDone();
      check('a file with a secret can be left out, and the count knows it', !(await unzip(without)).names.some((n) => /keys\.js/.test(n)) && /^Saved 14 files .*1 file was left out by the Secrets check\.$/.test(await said()), await said());
      downloads.length = 0;
      await panel.click('#src-save-all');
      await panel.click('#guard-cancel', { timeout: 20000 });
      await zipDone();
      check('Cancel makes no ZIP', downloads.length === 0 && (await bar()).includes('Save all as ZIP'), await bar());

      // Original files.
      await press('Original sources (maps)');
      await panel.click('.src-ask');
      await settled(panel, () => srcS.scan.maps && !srcS.scan.maps.busy, null, 12000);
      await openAll();
      await open('a.ts');
      check('an original file has only the button for the file itself', (await buttons()) === 'Save file, Copy file', await buttons());
      const ts = await saved(() => panel.click('#src-save'));
      check('and is saved with the name and text of its map', ts.name === 'a.ts' && ts.bytes.toString() === 'let a: number;', ts.name);
      await panel.click('#src-back');
      await open('external "x"');
      check('one without text or address has none', (await buttons()) === '', await buttons());
      await panel.click('#src-back');
      asked.length = 0;
      await panel.fill('#src-filter', 'src/');
      const label = await bar();
      const found = await unzip(await saved(() => panel.click('#src-save-all')));
      await zipDone();
      check('with a filter the ZIP has what the list shows', label.endsWith('Save the 4 found as ZIP') && found.names.join().replace(/~\w+/g, '') === 'README.md,original-sources/pack.min.js/shop/src/a.ts,original-sources/pack.min.js/shop/src/App.vue,original-sources/pack.min.js_v=2/shop/src/a.ts,original-sources/pack.min.js_v=2/shop/src/App.vue' && asked.length === 0, label + found.names);
      await panel.fill('#src-filter', '');
      const more = await unzip(await saved(async () => { await panel.click('#src-save-all'); await panel.click('#guard-keep', { timeout: 20000 }); }));
      await zipDone();
      check('everything has the originals that were read in a folder of their own, not the ones without text', more.names.filter((n) => /^original-sources\//.test(n)).length === 4 && more.names.length === zip.names.length + 4 && /4 original files are not here/.test(more.text('README.md')) && /4 original files are not in the map with their text/.test(await said()), more.names.filter((n) => /^orig/.test(n)) + (await said()));
      await press('pack.min.js');
      await loaded();
      if (await panel.isVisible('#src-back')) await panel.click('#src-back');
      await panel.evaluate(() => document.querySelector('.src-map').focus());
      const ofMap = await unzip(await saved(() => panel.click('#src-save-folder')));
      await zipDone();
      check('the folder of one map also gets the file at an address, and says what has none', ofMap.names.map((n) => n.replace(/~\w+/, '')).sort().join() === 'README.md,pack.min.js/mine.js,pack.min.js/shop/src/App.vue,pack.min.js/shop/src/a.ts' && /external "x" \(its source map holds no text/.test(await said()), ofMap.names + (await said()));

      // While it reads: Stop, another DevForge tab, another page, a closed tab.
      const slow = async (p = panel, t = target) => { await t.goto(site + 'save-slow'); await listed('/demo/save-slow', p); };
      await slow();
      check('the note of the page before is gone', (await said()) === '', await said());
      downloads.length = 0;
      await panel.click('#src-save-all');
      await panel.waitForTimeout(450);
      const busy = [await bar(), await said()];
      await panel.click('#src-save-all');
      const stopped = await said();
      asked.length = 0;
      await panel.waitForTimeout(1500);
      check('"Stop" ends it at once and saves nothing', busy[0] === 'Save a folder as ZIP (off), Stop' && /^Reading \d+ of 16…$/.test(busy[1]) && stopped === 'Stopped. Nothing was saved.' && downloads.length === 0 && asked.length === 0 && (await said()) === stopped, busy + ' ' + stopped + ' ' + asked);
      await panel.dblclick('#src-save-all', { position: { x: 12, y: 12 } });
      check('a double click does not stop what it started', /^Reading/.test(await said()), await said());
      const elsewhere = await saved(() => panel.evaluate(() => show('tokens')));
      await panel.evaluate(() => show('sources'));
      check('another DevForge tab does not stop it either', (await unzip(elsewhere)).names.length === 17 && /^Saved 16 files/.test(await said()), await said());
      downloads.length = 0;
      await panel.click('#src-save-all');
      await panel.waitForTimeout(400);
      await target.goto(site + 'save');
      await listed('/demo/save');
      asked.length = 0;
      await panel.waitForTimeout(1500);
      check('a page that goes away ends it, and the tab says so', downloads.length === 0 && (await said()) === 'Another page came to the front, so nothing was saved.' && !asked.some((x) => /slow-/.test(x)), (await said()) + asked);
      await target.goBack();
      await listed('/demo/save-slow');
      asked.length = 0;
      await panel.click('#src-save-all');
      await panel.evaluate(() => show('tokens'));
      await target.goForward();
      await settled(panel, () => DF.state.url.endsWith('/demo/save'), null, 4000);
      // A file that was on its way in the page is asked for once more, by the panel. The news of the last ones
      // that began can come a moment after the new address.
      await panel.waitForTimeout(200);
      const begun = asked.splice(0);
      await panel.waitForTimeout(1500);
      const ended = await panel.evaluate(() => !srcS.save && srcS.said);
      check('also while another DevForge tab is open', downloads.length === 0 && !asked.some((x) => /slow-/.test(x) && !begun.includes(x)) && /^Another page/.test(ended), begun + ' then ' + asked + ' ' + ended);
      await panel.evaluate(() => show('sources'));
      await target.goto(site + 'save-slow?key');
      await listed('/demo/save-slow?key');
      await panel.click('#src-save-all');
      await panel.waitForTimeout(400);
      await panel.click('#src-save-all');
      await panel.waitForTimeout(700);
      check('after "Stop" the Secrets check does not come up either', !(await panel.locator('#guard-cancel').count()));
      await target.goBack();
      await target.goBack();
      await listed('/demo/save-slow');
      const again = await unzip(await saved(() => panel.click('#src-save-all')));
      await zipDone();
      check('back on the first page it can be saved', again.names.filter((n) => /slow-\d+\.js$/.test(n)).length === 14, again.names.join());
      const during = await saved(async () => { await panel.click('#src-save-all'); await panel.waitForTimeout(400); await target.reload(); });
      check('a reload of the same page does not end it', (await unzip(during)).names.length === again.names.length, (await said()));
      await target.goForward();
      await listed('/demo/save');

      // Two panels at once, and another window.
      const two = await openPanel(env, site + 'save-slow');
      await two.panel.evaluate(() => show('sources'));
      await listed('/demo/save-slow', two.panel);
      const pair = await Promise.all([saved(() => two.panel.click('#src-save-all'), two.panel), (async () => {
        const far = await env.sw.evaluate((url) => chrome.windows.create({ url }).then((w) => w.id), site + 'src/frame.html');
        await env.sw.evaluate((id) => chrome.windows.remove(id), far);
      })()]);
      check('another window does not disturb a ZIP in the making', (await unzip(pair[0])).names.length === 17);
      await two.panel.close();
      await two.target.close();
      await target.bringToFront();
      await listed('/demo/save');
      const next = await env.ctx.newPage();
      await next.goto(site + 'save');
      await target.goto(site + 'save-slow');
      await target.bringToFront();
      await listed('/demo/save-slow');
      downloads.length = 0;
      await panel.click('#src-save-all');
      await panel.waitForTimeout(400);
      await target.close();
      await next.bringToFront();
      await listed('/demo/save');
      await panel.waitForTimeout(1500);
      check('with its tab closed in the middle nothing is saved', downloads.length === 0 && (await bar()).endsWith('Save all as ZIP') && /^Another page/.test(await said()), (await bar()) + (await said()));
      await next.goto('chrome://version');
      check('a page that cannot be read has nothing to save', await settled(panel, () => document.querySelector('#src-list .sev-error') && document.querySelector('#src-save-bar').hidden, null, 8000));
      await next.close();
      const stored = await kept();
      check('nothing of the saved files stays in the browser’s storage', !/pack\.min|save\/js|keys\.js/.test(stored), stored.slice(0, 300));
      check('no page errors while saving', errors.length === 0, errors.join(' | '));
      await panel.close();
    }
    if (run('SourcesFind')) {
      // Sources tab: search in all files.
      const port = fx.demo.port;
      const site = `http://127.0.0.1:${port}/demo/`;
      const { panel, target, tabId, errors } = await openPanel(env, site + 'src/frame.html');
      await followFront(panel, tabId);
      await target.evaluate(() => navigator.serviceWorker.getRegistrations().then((all) => Promise.all(all.map((r) => r.unregister()))));
      await target.goto(site + 'find');
      await panel.setViewportSize({ width: 380, height: 700 });
      const asked = [];
      const log = (r) => /^http/.test(r.url()) && asked.push(r.url().replace(/^http:\/\/|:\d+/g, ''));
      target.on('request', log);
      panel.on('request', log);
      const kept = () => env.sw.evaluate(async () => JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null)]));
      const listed = (part, p = panel) => settled(p, (x) => srcS.scan && srcS.scan.page.endsWith(x) && document.querySelector('#src-tree .src-row') && !document.querySelector('#src-list .spin'), part, 10000);
      const said = (p = panel) => p.textContent('#src-find-said');
      const over = (p = panel, ms = 30000) => settled(p, () => srcS.scan && srcS.scan.find && srcS.scan.find.state !== 'busy', null, ms);
      const look = async (text, how = {}, p = panel) => {
        for (const [id, on] of [['case', how.match], ['word', how.word], ['regex', how.regex]]) await p.setChecked('#src-find-' + id, !!on);
        await p.fill('#src-find', text);
        await p.press('#src-find', 'Enter');
        await over(p);
        return said(p);
      };
      // "a.js 3" for a file, "  12 let [needle]" for a result.
      const rows = (p = panel) => p.evaluate(() => [...document.querySelectorAll('#src-tree .src-row')].map((r) => {
        if (!r.matches('.src-hit')) return r.querySelector('.src-name').textContent + ' ' + r.querySelector('.src-facts').textContent;
        const parts = [...r.querySelector('.src-name').childNodes].map((n) => (n.nodeName === 'MARK' ? '[' + n.textContent + ']' : n.textContent));
        return '  ' + r.querySelector('.src-line').textContent + ' ' + parts.join('');
      }).join('\n'));
      const notes = (p = panel) => p.evaluate(() => [...document.querySelectorAll('.src-note')].map((x) => x.textContent).join('\n'));
      const more = (p = panel) => p.evaluate(() => { const b = document.querySelector('#src-find-more'); return b.checkVisibility() ? b.textContent : ''; });
      const press = (part, p = panel) => p.locator('#src-tree .src-row', { hasText: part }).first().click();
      // Whether every worker of the panel has ended, a moment after it was told to.
      const idle = async () => {
        for (let i = 0; i < 20 && panel.workers().length; i++) await panel.waitForTimeout(100);
        return !panel.workers().length;
      };
      const inFile = (p = panel) => settled(p, () => srcS.view && srcS.view.got && document.querySelector('.code-spot'), null, 8000);
      // Whether the found text is on screen and marked, and the number of its line.
      const spot = (p = panel) => p.evaluate(() => {
        const row = document.querySelector('.code-spot');
        const [range] = CSS.highlights.get('code-found');
        if (!row || !range) return 'none';
        const live = document.createRange();
        live.setStart(range.startContainer, range.startOffset);
        live.setEnd(range.endContainer, range.endOffset);
        const [a, b] = [live.getBoundingClientRect(), document.querySelector('#src-code').getBoundingClientRect()];
        const seen = a.top >= b.top && a.bottom <= b.bottom && a.left >= b.left && a.right <= b.right;
        let first = row;
        while (!first.firstChild.textContent && first.previousElementSibling) first = first.previousElementSibling;
        return first.firstChild.textContent + ' ' + live.toString() + (seen ? '' : ' (out of sight)');
      });

      await panel.evaluate(() => show('sources'));
      await listed('/demo/find');
      asked.length = 0;
      check('nothing to look for: the button waits', await panel.isDisabled('#src-find-go'));
      await panel.fill('#src-find', 'needle');
      await panel.waitForTimeout(200);
      check('typing reads nothing', asked.length === 0 && (await panel.isEnabled('#src-find-go')), asked.join(' '));
      await panel.evaluate(() => {
        const real = chrome.permissions.request.bind(chrome.permissions);
        chrome.permissions.request = (x) => { window.wanted = x.origins.join() + ' ' + navigator.userActivation.isActive; return real(x); };
      });
      await panel.click('#src-find-go');
      await over();
      const all = await rows();
      check('access to the other site is asked for within the click', /^http:\/\/example\.com[:\d]*\/\* true$/.test(await panel.evaluate(() => window.wanted)), await panel.evaluate(() => window.wanted));
      check('every file is searched, whatever the case, and each result has its line', /^find 2\n {2}1 .*\[needle\].*\n {2}1 .*\[Needle\]/.test(all), all);
      check('of a file with Windows line ends too', /\na\.js 3\n {2}2 let \[needle\]s = \[\];\n {2}303 let \[needle\] = "NEEDLE";\n {2}303 let needle = "\[NEEDLE\]";\n/.test(all), all);
      check('a file that is not UTF-8 reads well', /\nlatin\.js 1\n {2}1 \/\/ café \[needle\]/.test(all), all);
      check('files of another site, of a frame and inline code are in it', /\naway\.js 1\n/.test(all) && /\nbox\.html 2\n/.test(all) && /\nInline script 1 1\n {2}1 let inline = "\[Needle\]";/.test(all) && /\nInline style 1 1\n {2}1 \.\[needle\]\{\}/.test(all) && /\nInline script 1 1\n {2}1 let box = "\[needle\]";/.test(all), all);
      const short = await panel.evaluate(() => Math.max(...[...document.querySelectorAll('.src-hit .src-name')].map((x) => x.textContent.length)));
      check('of a minified file only a short piece is shown', /\nmin\.js 1\n {2}1 ….{10,20}\[needle\]=1;.{20,40}…\n/.test(all) && short < 180, short + ' ' + all);
      check('it says how much was found, and names what was not searched', (await said()) === '14 results in 10 of 11 files.' && (await notes()) === '1 file was not searched: huge.js (over 8.0 MB).', (await said()) + (await notes()));
      check('each address was read once, and the picture not', asked.length === new Set(asked).size && !asked.some((x) => /bean/.test(x)) && asked.filter((x) => /find\//.test(x)).length === 6, asked.join(' '));
      check('that stands above the results, not after them', await panel.evaluate(() => document.querySelector('.src-note').getBoundingClientRect().bottom <= document.querySelector('#src-tree').getBoundingClientRect().top));
      check('the text of the files is let go', await panel.evaluate(() => { const { find } = srcS.scan; return JSON.stringify([...Object.values(find)].filter((x) => typeof x !== 'object')).length < 200 && JSON.stringify(find.list).length < 9000 && find.worker === null; }));
      check('the list of files gives way to the results', await panel.evaluate(() => !document.querySelector('#src-filter').checkVisibility() && !document.querySelector('#src-save-all').checkVisibility() && document.querySelector('#src-tree').getAttribute('aria-label') === 'Search results'));

      // A click opens the file at the place.
      const hit = (name, n, p = panel) => p.evaluate(([w, i]) => {
        const all = [...document.querySelectorAll('#src-tree .src-row')];
        all[all.findIndex((r) => r.matches('.src-found') && r.querySelector('.src-name').textContent === w) + i].click();
      }, [name, n]);
      const toList = async (p = panel) => { await p.click('#src-back'); };
      await hit('a.js', 2);
      await inFile();
      check('a click opens the file at that line, with the place marked and in sight', (await spot()) === '303 needle' && (await panel.textContent('#src-back')) === '← Results', await spot());
      await panel.click('#src-wrap');
      await panel.waitForTimeout(200);
      check('also after Wrap is turned off', (await spot()) === '303 needle', await spot());
      await toList();
      check('the way back leads to the results, on the same row', await panel.evaluate(() => /^303/.test(document.activeElement.textContent) && document.activeElement.matches('.src-hit')));
      await hit('min.js', 1);
      await inFile();
      const cut = await panel.evaluate(() => document.querySelector('.code-spot .code-no').textContent + ' ' + document.querySelector('.code-spot .code-text').textContent.length + ' ' + document.querySelector('#src-pieces').className);
      check('in a minified file the piece with the result opens, scrolled sideways to it', (await spot()) === '↪ needle' && cut === '↪ 2000 sev-info', (await spot()) + ' ' + cut);
      await panel.click('#src-pretty');
      await settled(panel, () => srcS.view.print && srcS.view.print.marks, null, 15000);
      await panel.waitForTimeout(200);
      const pretty = await spot();
      check('pretty-printed it stays in sight', /^\d{4,} needle$/.test(pretty), pretty);
      await panel.click('#src-pretty');
      await panel.click('#src-wrap');
      await panel.waitForTimeout(200);
      check('and back, with Wrap on', / needle$/.test(await spot()), await spot());
      await panel.evaluate(() => { document.querySelector('#src-code').scrollTop = 0; });
      await panel.waitForTimeout(200);
      await panel.click('#src-pretty');
      await settled(panel, () => srcS.view.print && srcS.view.print.marks, null, 15000);
      await panel.waitForTimeout(200);
      check('once the user scrolled away it does not jump back', (await panel.evaluate(() => document.querySelector('#src-code').scrollTop)) === 0);
      await panel.click('#src-pretty');
      await panel.evaluate(() => show('tokens'));
      await panel.evaluate(() => show('sources'));
      check('another DevForge tab and back keeps the open file', await panel.isVisible('#src-code') && (await panel.textContent('#src-back')) === '← Results');
      await toList();
      check('and its results', (await rows()) === all, await rows());
      await hit('box.html', 1);
      await inFile();
      check('a result in a frame opens', (await spot()) === '1 needle', await spot());
      await toList();

      // How it is looked for.
      const count = async (text, how) => (await look(text, how)).split(' ')[0];
      const found = [await count('needle', { match: true }), await count('needle', { word: true }), await count('n[e]{2}dle\\w', { regex: true }), await count('^let n\\w+ = "', { regex: true, match: true })];
      check('match case, whole word and patterns', found.join() === '11,13,1,1', found.join());
      asked.length = 0;
      const before = await rows();
      await panel.fill('#src-find', 'a(b');
      const bad = [await panel.textContent('#src-find-wrong'), await panel.isDisabled('#src-find-go'), await panel.getAttribute('#src-find', 'aria-invalid')];
      await panel.press('#src-find', 'Enter');
      await panel.waitForTimeout(200);
      check('a pattern that is not valid is reported at once, and nothing is searched', bad.join('|') === 'This pattern is not valid: Unterminated group.|true|true' && !asked.length && (await rows()) === before, bad.join('|') + asked);
      await panel.uncheck('#src-find-regex');
      check('as plain text the same is fine', (await panel.textContent('#src-find-wrong')) === '' && (await panel.isEnabled('#src-find-go')));
      const empty = [await look('x*$', { regex: true }), await look('^', { regex: true }), await look('\\b', { regex: true }), await look('qqqq')];
      check('a pattern that matches nothing at all moves on and says so', /^This pattern matches only empty/.test(empty[1]) && empty[2] === empty[1] && empty[3] === 'Nothing found in 11 files.', empty.join('|'));
      const large = await look('(?:a{1000}){1000}', { regex: true });
      check('a pattern the browser cannot run says so', /^The browser cannot run this pattern: |^Nothing found/.test(large) && (await more()) === '', large);

      // The filter of the list narrows the search, and "All files" goes back.
      await look('needle');
      await panel.click('#src-find-back');
      check('"All files" brings the list back', (await panel.isVisible('#src-filter')) && !(await panel.isVisible('#src-find-top')) && /^This page/.test(await rows()), await rows());
      await panel.fill('#src-filter', '.css');
      check('with a filter the field says that only those are searched', (await panel.getAttribute('#src-find', 'placeholder')) === 'Search in the 1 file found', await panel.getAttribute('#src-find', 'placeholder'));
      check('and only those are', (await look('needle')) === '1 result in 1 of 1 file.', await said());
      await panel.click('#src-find-back');
      await panel.fill('#src-filter', '');

      // The keyboard.
      await look('needle');
      await panel.press('#src-find', 'Tab');
      await panel.evaluate(() => document.querySelector('#src-tree [tabindex="0"]').focus());
      await panel.keyboard.press('ArrowDown');
      check('the address of the row is above the results', /^Line 1 of http:.*\/demo\/find$/.test(await panel.textContent('#src-at')), await panel.textContent('#src-at'));
      await panel.keyboard.press('ArrowLeft');
      await panel.keyboard.press('ArrowLeft');
      const shut = await rows();
      await panel.keyboard.press('ArrowRight');
      check('a file closes and opens with the arrow keys', /^find 2\nmain\.css|^find 2\n[^ ]/.test(shut) && (await rows()) === all, shut);
      await panel.keyboard.press('ArrowRight');
      await panel.keyboard.press('Enter');
      await inFile();
      check('Enter opens the result', (await spot()) === '1 needle', await spot());
      await panel.keyboard.press('Escape');
      check('Esc goes back to it', await panel.evaluate(() => document.activeElement.matches('.src-hit')));

      // The page is loaded again, another browser tab comes to the front.
      await target.reload();
      await settled(panel, () => /loaded again/.test(document.querySelector('#src-find-notes').textContent), null, 8000);
      check('after a reload the results stay and say so', (await rows()) === all && /The page was loaded again after this search\./.test(await notes()), await notes());
      await hit('a.js', 1);
      await inFile();
      check('and still open the file', (await spot()) === '2 needle', await spot());
      await toList();
      const other = await env.ctx.newPage();
      await other.goto(site + 'src/frame.html');
      await other.bringToFront();
      await listed('/src/frame.html');
      check('another browser tab does not show them', !(await panel.isVisible('#src-find-top')) && /in-frame\.js/.test(await panel.evaluate(() => JSON.stringify(srcS.scan.files))), await rows());
      asked.length = 0;
      await target.bringToFront();
      await listed('/demo/find');
      check('back in the first they are there, without a request', (await rows()) === all && !asked.some((x) => /find\//.test(x)), (await rows()) + asked);
      await panel.evaluate(() => { srcS.scan.files = srcS.scan.files.filter((f) => f.name !== 'latin.js'); });
      await hit('latin.js', 1);
      check('a file that is gone says so', await settled(panel, () => /not on this page any more/.test(document.querySelector('#toast').textContent), null, 3000));
      await target.goto(site + 'src/frame.html');
      await listed('/src/frame.html');
      check('another address drops them', !(await panel.isVisible('#src-find-top')) && (await panel.evaluate(() => srcS.kept.size)) === 0);

      // A file whose text changed since.
      await target.goto(site + 'find');
      await listed('/demo/find');
      await look('needle');
      await panel.evaluate(() => { const f = srcS.scan.find.list.find((x) => x.name === 'a.js'); f.hits[0].hit = 'noodle'; });
      await hit('a.js', 1);
      await settled(panel, () => srcS.view && srcS.view.got, null, 5000);
      check('a file that changed since says so and points at nothing', /The file changed since the search/.test(await panel.textContent('#src-open-facts')) && (await spot()) === 'none', await panel.textContent('#src-open-facts'));
      await toList();

      // A pattern that never ends.
      await target.goto(site + 'find-slow');
      await listed('/demo/find-slow');
      const calm = () => panel.evaluate(() => { window.gap = 0; let last = performance.now(); const tick = () => { const now = performance.now(); window.gap = Math.max(window.gap, now - last); last = now; if (!window.calmed) setTimeout(tick, 5); }; window.calmed = false; tick(); });
      await calm();
      const began = Date.now();
      const slow = await look('(a+)+$', { regex: true });
      const took = Date.now() - began;
      const gap = await panel.evaluate(() => { window.calmed = true; return window.gap; });
      check('a pattern that takes too long in two files stops, and the panel stays awake', slow === 'This pattern is too slow: it took over 5 seconds in trap-1.js and in trap-2.js, so the search stopped after 3 of 6 files. 0 results so far.' && took > 9500 && took < 30000 && gap < 2000, slow + ' ' + took + ' ms, gap ' + gap);
      check('the worker that was stuck is gone', await idle(), String(panel.workers().length));
      check('and offers to go on, in red', (await more()) === 'Go on anyway' && (await panel.evaluate(() => { const e = document.createElement('i'); e.className = 'sev-error'; document.body.append(e); const red = getComputedStyle(e).color; e.remove(); return getComputedStyle(document.querySelector('#src-find-said')).color === red; })), await more());
      await panel.evaluate(() => { DFSearch.MAX.secs = 0.5; });
      await panel.click('#src-find-more');
      await settled(panel, () => srcS.scan.find.state === 'done', null, 20000);
      check('then it goes through the rest', (await said()) === 'Nothing found in 6 files.' && /Given up after .* seconds: trap-1\.js, trap-2\.js, trap-3\.js and 1 more\. The rest was searched\./.test(await notes()) && (await more()) === '', (await said()) + (await notes()));
      await panel.evaluate(() => { DFSearch.MAX.secs = 5; });
      await panel.setChecked('#src-find-regex', true);
      await panel.fill('#src-find', '(a+)+$|let');
      await panel.click('#src-find-go');
      await panel.waitForTimeout(700);
      check('while it runs the button says Stop', (await more()) === 'Stop', await more());
      await panel.click('#src-find-more');
      const stopped = await said();
      await panel.waitForTimeout(300);
      check('Stop ends it at once, also in the middle of a file', stopped === 'Stopped after 1 of 6 files. 0 results so far.' && (await said()) === stopped && (await more()) === 'Go on' && (await panel.evaluate(() => srcS.scan.find.worker === null)), await said());
      await panel.evaluate(() => { DFSearch.MAX.secs = 0.5; DFSearch.MAX.tries = 9; });
      await panel.click('#src-find-more');
      await over();
      check('no worker is left running', (await settled(panel, () => srcS.scan.find.worker === null, null, 1000)) && (await idle()), String(panel.workers().length));
      check('Go on takes it up where it was', (await said()) === '3 results in 1 of 6 files.', await said());
      await panel.evaluate(() => { DFSearch.MAX.secs = 5; DFSearch.MAX.tries = 2; });

      // Left in the middle.
      await target.goto(site + 'find-many');
      await listed('/demo/find-many');
      await panel.setChecked('#src-find-regex', false);
      await panel.fill('#src-find', 'x();');
      await panel.click('#src-find-go');
      await settled(panel, () => srcS.scan.find.done > 2, null, 5000);
      await other.bringToFront();
      await listed('/src/frame.html');
      await panel.waitForTimeout(500);
      await target.bringToFront();
      await listed('/demo/find-many');
      const left = await said();
      check('a browser tab that comes to the front stops it; back again it can go on', /^Stopped after \d+ of 13 files\./.test(left) && (await more()) === 'Go on', left);
      await panel.click('#src-find-more');
      await settled(panel, () => document.querySelector('.src-more'), null, 5000);
      const seen = () => panel.evaluate(() => ({ state: srcS.scan.find.state, top: document.querySelectorAll('.src-hit')[40].getBoundingClientRect().top, on: document.activeElement.className }));
      await panel.evaluate(() => { document.querySelector('.src-more').focus(); document.querySelector('main').scrollTop = 900; });
      const early = await seen();
      await over();
      const late = await seen();
      check('while more comes in the keyboard and the scroll place stay', early.state === 'busy' && late.on === 'src-row src-more' && Math.abs(early.top - late.top) < 3, JSON.stringify([early, late]));
      check('only so many results are listed, and it says how many more there are', (await said()) === '8,400 results in 12 of 13 files. The first 5,000 are listed, 3,400 more are not.', await said());
      const drawn = await panel.evaluate(() => [document.querySelectorAll('#src-tree .src-row').length, document.querySelectorAll('.src-more').length, [...document.querySelectorAll('.src-found[aria-expanded="true"]')].length]);
      check('few of them are drawn: a file shows 200, the files after it start closed', drawn[0] < 260 && drawn[1] === 1 && drawn[2] === 1, drawn.join());
      await press('Show 200 more');
      check('and more on a click', (await panel.evaluate(() => document.querySelectorAll('.src-hit').length)) === 400);
      await panel.evaluate(() => show('tokens'));
      await panel.evaluate(() => show('sources'));
      check('the numbers are the same after another DevForge tab', /^8,400 results/.test(await said()), await said());
      // While it runs, another DevForge tab is open.
      await panel.fill('#src-find', 'x()');
      await panel.click('#src-find-go');
      await panel.evaluate(() => show('tokens'));
      await over();
      await panel.evaluate(() => show('sources'));
      check('it goes on while another DevForge tab is open', /^8,400 results/.test(await said()), await said());

      // The same, and another browser tab comes to the front: nothing more is read for the one behind.
      await panel.click('#src-find-go');
      await settled(panel, () => srcS.scan.find.done > 1, null, 5000);
      await panel.evaluate(() => show('tokens'));
      await other.bringToFront();
      await panel.waitForTimeout(400);
      asked.length = 0;
      await panel.waitForTimeout(600);
      const quiet = asked.filter((x) => /many-/.test(x)).length;
      await target.bringToFront();
      await panel.evaluate(() => show('sources'));
      await listed('/demo/find-many');
      check('but not once another browser tab is in front', quiet === 0 && /^Stopped after \d+ of 13 files\./.test(await said()) && (await more()) === 'Go on', quiet + ' ' + (await said()));

      // One search reads 50 MB and then waits.
      await panel.evaluate(() => { DFSearch.MAX.bytes = 20000; });
      const full = await look('x();');
      check('when enough was read it waits and can go on', /^One search reads .* at most, so it paused after \d+ of 13 files\./.test(full) && (await more()) === 'Go on', full);
      for (let i = 0; i < 9 && (await more()) === 'Go on'; i++) { await panel.click('#src-find-more'); await over(); }
      check('until all is searched', /^8,400 results in 12 of 13 files/.test(await said()), await said());
      await panel.evaluate(() => { DFSearch.MAX.bytes = 50 * 1024 * 1024; });

      // Two panels, a page that cannot be read, a panel closed in the middle.
      const two = await openPanel(env, site + 'find');
      await two.panel.evaluate(() => show('sources'));
      await listed('/demo/find', two.panel);
      const pair = await Promise.all([look('needle', {}, two.panel), look('x();')]);
      check('two panels search each their own page', /^14 results in 10 of 11/.test(pair[0]) && /^8,400 results/.test(pair[1]), pair.join('|'));
      await two.panel.fill('#src-find', 'needle');
      await two.panel.click('#src-find-go');
      await two.panel.close();
      await two.target.close();
      await other.bringToFront();
      await other.goto('chrome://version');
      check('on a page that cannot be read the button waits', (await settled(panel, () => document.querySelector('#src-list .sev-error'), null, 8000)) && (await panel.isDisabled('#src-find-go')) && !(await panel.isVisible('#src-find-top')));
      await other.close();
      const stored = await kept();
      check('nothing of a search is stored', !/needle|x\(\)/.test(stored), stored.slice(0, 300));
      check('no page errors while searching', errors.length === 0, errors.join(' | '));
      await panel.close();
      await target.close();
    }
    if (run('SourcesFindMore')) {
      // Sources tab: original files in a search, its results as a file, the note about an earlier search, and
      // "Find in this file".
      const site = `http://127.0.0.1:${fx.demo.port}/demo/`;
      const { panel, target, tabId, errors } = await openPanel(env, site + 'src/frame.html');
      await followFront(panel, tabId);
      await target.evaluate(() => navigator.serviceWorker.getRegistrations().then((all) => Promise.all(all.map((r) => r.unregister()))));
      await target.goto(site + 'find-more');
      await panel.setViewportSize({ width: 380, height: 700 });
      const asked = [];
      panel.on('request', (r) => /^http/.test(r.url()) && asked.push(r.url()));
      target.on('request', (r) => asked.push(r.url()));
      const listed = (part) => settled(panel, (x) => srcS.scan && srcS.scan.page.endsWith(x) && document.querySelector('#src-tree .src-row') && !document.querySelector('#src-list .spin'), part, 10000);
      const state = (want) => settled(panel, (x) => srcS.scan && srcS.scan.find && srcS.scan.find.state === x && !(srcS.scan.maps && srcS.scan.maps.busy), want, 15000);
      const words = (sel) => panel.evaluate((x) => { const e = document.querySelector(x); return e && e.checkVisibility() ? e.textContent : ''; }, sel);
      const look = async (what) => {
        await panel.fill('#src-find', what);
        await panel.press('#src-find', 'Enter');
        await state('done');
      };
      const names = () => panel.evaluate(() => [...document.querySelectorAll('.src-found')].map((r) => r.querySelector('.src-name').textContent + ' ' + r.querySelector('.src-facts').textContent).join(', '));
      const press = (part) => panel.locator('#src-tree .src-row', { hasText: part }).first().click();
      const stripe = 'sk_' + 'live_a1B2c3D4e5F6g7H8i9J0k1L2';
      const bits = (shown) => Array.from({ length: stripe.length - 8 - 3 }, (_, i) => stripe.slice(8 + i, 12 + i)).filter((x) => shown.includes(x));

      await panel.evaluate(() => show('sources'));
      await listed('/demo/find-more');
      await look('needle');
      check('without the original files the search offers to look for them', (await words('#src-find-maps')) === 'Look in 4 scripts and stylesheets' && (await names()) === 'shop.js 1, keys.js 3', (await words('#src-find-maps')) + '|' + (await names()));

      // The note about an earlier search.
      const old = () => words('#src-find-old');
      const OLD = 'These are the results of the earlier search.';
      const turns = [await old()];
      await panel.fill('#src-find', 'needle2');
      turns.push(await old());
      await panel.fill('#src-find', 'needle');
      turns.push(await old());
      for (const id of ['case', 'word', 'regex']) {
        await panel.click('#src-find-' + id);
        turns.push(await old());
        await panel.click('#src-find-' + id);
        turns.push(await old());
      }
      check('when the text or an option differs from the search on show it says so, and stops when they are the same again', turns.join('|') === ['', ...Array(4).fill([OLD + ' Press Search to search again.', ''])].flat().join('|'), turns.join('|'));
      await panel.fill('#src-find', '');
      check('it does not ask for a button that waits', (await old()) === OLD, await old());
      await panel.fill('#src-find', 'needl');
      await panel.evaluate(() => show('tokens'));
      await panel.evaluate(() => show('sources'));
      check('another DevForge tab and back keeps the note', (await old()).startsWith(OLD), await old());
      await look('needle');
      check('a new search takes it away', (await old()) === '', await old());

      // The original files.
      asked.length = 0;
      await panel.evaluate(() => { const b = document.querySelector('#src-find-maps'); window.told = []; new MutationObserver(() => told.push(b.textContent)).observe(b, { childList: true, characterData: true, subtree: true }); });
      await panel.click('#src-find-maps');
      const reading = await settled(panel, () => document.querySelector('#src-find-maps').textContent === 'Reading 4 of 5. Click to stop.', null, 3000);
      await panel.evaluate(() => { document.querySelector('.src-hit').focus(); });
      const kept = await panel.evaluate(() => (window.row = document.activeElement).textContent);
      await settled(panel, () => srcS.scan.find.all > 5, null, 10000);
      await state('done');
      const told = await panel.evaluate(() => [...new Set(told)].join('|'));
      check('the button counts while it reads', [1, 2, 3].every((n) => told.includes('Reading ' + n + ' of 4.')), told);
      const full = 'shop.js 1, keys.js 3, shop/src/cart.ts 3, shop/src/index.ts 1, shop/lib/index.ts 1';
      check('one click reads them and takes them into the search, after the results that are there', reading && (await names()) === full && (await words('#src-find-maps')) === '', reading + ' ' + (await names()) + '|' + (await words('#src-find-maps')));
      check('those rows stay as they are, with the keyboard on one', await panel.evaluate((t) => window.row.isConnected && document.activeElement === window.row && window.row.textContent === t, kept));
      check('only the scripts and the map were read for it', asked.length === new Set(asked).size && asked.filter((x) => /\.map$/.test(x)).length === 1, asked.join(' '));
      check('an original file without its text is named as not searched', /1 original file was not searched: the source map does not hold its text\./.test(await words('#src-find-notes')), await words('#src-find-notes'));
      check('and the count is right', (await words('#src-find-said')) === '9 results in 5 of 8 files.', await words('#src-find-said'));
      await press('const needle');
      await settled(panel, () => srcS.view && srcS.view.got && document.querySelector('.code-spot'), null, 5000);
      check('a result in an original file opens it at the place', (await panel.evaluate(() => srcS.view.file.path + ' ' + document.querySelector('.code-spot .code-no').textContent)) === 'webpack://shop/./src/cart.ts 2');
      await panel.click('#src-back');
      asked.length = 0;
      await look('needle');
      check('the next search has them at once, and reads no map again', (await names()) === full && !asked.some((x) => /\.map$/.test(x)), (await names()) + asked.join(' '));
      await panel.click('#src-find-back');
      await panel.selectOption('#src-kind', 'source');
      await look('needle');
      check('the filter of the list counts for them too', (await names()) === 'shop/src/cart.ts 3, shop/src/index.ts 1, shop/lib/index.ts 1', await names());
      await panel.click('#src-find-back');
      await panel.selectOption('#src-kind', '');

      // The results as a file.
      // Without the dialog the file is taken all the same, so that the checks on it can say what is wrong.
      const guard = () => panel.waitForSelector('.guard-dialog', { timeout: 5000 }).then(() => true, () => false);
      const save = async (format, choice) => {
        const file = panel.waitForEvent('download', { timeout: 10000 }).catch(() => null);
        await panel.click('#src-find-' + format);
        const asks = await guard();
        if (asks) await panel.click('#guard-' + choice);
        const dl = await file;
        return { asks, name: dl ? dl.suggestedFilename() : '', text: dl ? fs.readFileSync(await dl.path(), 'utf8') : '' };
      };
      const parse = (t) => { try { return JSON.parse(t); } catch (_) { return { files: [], secretsCheck: { found: [] } }; } };
      await look('needle');
      await panel.click('#src-find-md');
      const dialog = (await guard()) ? await panel.textContent('.guard-dialog') : 'no dialog';
      check('the Secrets check asks first, and names kind, file and line only', /found 3 values that look like secrets, in 2 files/.test(dialog) && /Stripe live secret key · shop\/src\/cart\.ts · line 2/.test(dialog) && !bits(dialog).length && !(await panel.locator('#guard-omit').count()), dialog);
      let saved = 0;
      panel.on('download', () => saved++);
      if (dialog !== 'no dialog') await panel.click('#guard-cancel');
      await panel.waitForTimeout(400);
      check('Cancel saves nothing', dialog !== 'no dialog' && saved === 0 && !(await panel.locator('.guard-dialog').count()));
      const md = await save('md', 'mask');
      check('masked Markdown holds no part of a key, not even of one that is cut off', md.asks && !bits(md.text).length && /3 values that look like secrets were replaced/.test(md.text) && /- Line 2: `const needle: Needle = "\[REDACTED:stripe-secret\]/.test(md.text), md.text);
      check('it has the page, the search and every result', /^# Search results\n/.test(md.text) && md.text.includes('- Page: `' + site + 'find-more`') && md.text.includes('- Searched for: `needle`') && (md.text.match(/^- Line /gm) || []).length === 9 && md.text.includes('## `shop/lib/index.ts`') && md.text.includes('``let needle3 = `a`;``'), md.text);
      check('the name of the file says what it is', /^search-127-0-0-1-[\dT-]+\.md$/.test(md.name), md.name);
      const json = parse((await save('json', 'mask')).text);
      check('masked JSON is the same in JSON', json.kind === 'devforge-search-results' && json.results === 9 && json.files.flatMap((f) => f.listed).length === 9 && (json.secretsCheck || { found: [] }).found.length === 3 && !bits(JSON.stringify(json)).length, JSON.stringify(json).slice(0, 900));
      const whole = await save('json', 'keep');
      check('kept, the values stay and the file warns', whole.text.includes(stripe) && /3 values that look like secrets are still in this file\. Treat it as sensitive\./.test(whole.text), whole.text.slice(0, 900));
      await look('Zebra');
      const [plain] = await Promise.all([panel.waitForEvent('download'), panel.click('#src-find-md')]);
      check('without a secret it is saved at once', /## `long\.js`/.test(fs.readFileSync(await plain.path(), 'utf8')) && !(await panel.locator('.guard-dialog').count()));
      await look('qqqq');
      check('no result, nothing to save', (await panel.isDisabled('#src-find-md')) && (await panel.isDisabled('#src-find-json')));

      // Find in this file.
      await panel.click('#src-find-back');
      await panel.fill('#src-filter', 'long');
      await press('long.js');
      await settled(panel, () => srcS.view && srcS.view.got && document.querySelector('.code-row'), null, 8000);
      const inPage = await panel.evaluate(() => { const at = (w) => { getSelection().removeAllRanges(); const yes = window.find(w, false, false, true); getSelection().removeAllRanges(); return yes; }; return [at('step(3)'), at('Zebra2499')]; });
      check('what the browser itself finds ends with the rows on screen', inPage.join() === 'true,false', inPage.join());
      const spot = () => panel.evaluate(() => {
        const row = document.querySelector('.code-spot');
        const [range] = CSS.highlights.get('code-found');
        if (!row || !range) return 'none';
        const live = document.createRange();
        live.setStart(range.startContainer, range.startOffset);
        live.setEnd(range.endContainer, range.endOffset);
        const [a, b] = [live.getBoundingClientRect(), document.querySelector('#src-code').getBoundingClientRect()];
        const seen = a.top >= b.top && a.bottom <= b.bottom && a.left >= b.left && a.right <= b.right;
        return row.firstChild.textContent + ' ' + live + ' ' + CSS.highlights.get('code-found').size + ' ' + document.querySelectorAll('.code-spot').length + (seen ? '' : ' (out of sight)');
      });
      const has = (want) => settled(panel, (x) => document.querySelector('#src-seek-said').textContent === x, want, 5000);
      const both = async () => (await words('#src-seek-said')) + '|' + (await spot());
      await panel.focus('#src-code');
      await panel.keyboard.press('Control+f');
      check('Ctrl+F in the open file goes to the field', await panel.evaluate(() => document.activeElement.id === 'src-seek'));
      check('with nothing in it the arrows wait', (await panel.isDisabled('#src-seek-next')) && (await panel.isDisabled('#src-seek-prev')));
      await panel.keyboard.type('zebra');
      check('it finds a text far below what is drawn, whatever the case', (await has('1 of 3')) && (await spot()) === '500 Zebra 1 1', await both());
      await panel.keyboard.press('Enter');
      const steps = [await both()];
      await panel.keyboard.press('Enter');
      steps.push(await both());
      await panel.keyboard.press('Enter');
      steps.push(await both());
      await panel.keyboard.press('Shift+Enter');
      steps.push(await both());
      check('Enter goes to the next, round to the first, and Shift+Enter back', steps.join() === '2 of 3|1500 Zebra 1 1,3 of 3|2500 Zebra 1 1,1 of 3|500 Zebra 1 1,3 of 3|2500 Zebra 1 1' && (await panel.evaluate(() => document.activeElement.id === 'src-seek')), steps.join());
      await panel.click('#src-seek-prev');
      check('the arrow buttons do the same', (await both()) === '2 of 3|1500 Zebra 1 1', await both());
      await panel.focus('#src-seek');
      await panel.keyboard.press('End');
      await panel.keyboard.type('1');
      check('one more letter goes on from there', (await has('1 of 1')) && (await spot()) === '1500 Zebra1 1 1', await both());
      await panel.keyboard.press('Backspace');
      check('and one less', (await has('2 of 3')) && (await spot()) === '1500 Zebra 1 1', await both());
      await panel.fill('#src-seek', 'step(1');
      await panel.press('#src-seek', 'Enter');
      check('Enter right after typing does not wait and does not skip one', /^\d+ of 1,110\|\d+ step\(1 1 1$/.test(await both()), await both());
      await panel.fill('#src-seek', 'nowhere');
      check('nothing found says so and marks nothing', (await has('Nothing found')) && (await spot()) === 'none' && (await panel.isDisabled('#src-seek-next')), await both());
      await panel.press('#src-seek', 'Escape');
      check('Esc empties the field first', (await panel.inputValue('#src-seek')) === '' && (await words('#src-seek-said')) === '' && (await panel.isVisible('#src-view')));
      await panel.evaluate(() => { document.querySelector('#src-code').scrollTop = 0; });
      await panel.waitForTimeout(200);
      await panel.fill('#src-seek', 'zebra');
      await has('1 of 3');
      await panel.evaluate(() => { const e = document.querySelector('#src-code'); e.scrollTop = e.scrollHeight / 2; });
      await panel.waitForTimeout(200);
      await panel.fill('#src-seek', 'zebr');
      check('after a scroll, typing goes on from what is on screen', (await has('3 of 3')) && (await spot()) === '2500 Zebr 1 1', await both());
      await panel.fill('#src-seek', 'zebra');
      await panel.waitForTimeout(400);
      await panel.click('#src-seek-prev');
      await panel.click('#src-wrap');
      await panel.waitForTimeout(200);
      check('Wrap keeps the place', (await both()) === '2 of 3|1500 Zebra 1 1', await both());
      await panel.click('#src-wrap');
      await panel.evaluate(() => show('tokens'));
      await panel.evaluate(() => show('sources'));
      check('another DevForge tab and back keeps the text and the place', (await panel.inputValue('#src-seek')) === 'zebra' && (await both()) === '2 of 3|1500 Zebra 1 1', await both());
      await panel.click('#src-reload');
      await panel.waitForTimeout(600);
      check('Read again too', (await both()) === '2 of 3|1500 Zebra 1 1', await both());
      await panel.focus('#src-code');
      await panel.keyboard.press('Escape');
      check('Esc in the code still closes the file', !(await panel.isVisible('#src-view')));
      await panel.fill('#src-filter', 'thin');
      await press('thin.js');
      await settled(panel, () => srcS.view && srcS.view.got && document.querySelector('.code-row'), null, 8000);
      check('another file starts with an empty field', (await panel.inputValue('#src-seek')) === '' && (await words('#src-seek-said')) === '');
      await panel.fill('#src-seek', 'zebra');
      await has('1 of 3');
      await panel.click('#src-seek-next');
      const flat = await both();
      await panel.click('#src-pretty');
      await settled(panel, () => srcS.view.print && srcS.view.print.marks, null, 15000);
      const printed = await both();
      await panel.click('#src-pretty');
      check('pretty print and back keep the result', /^2 of 3\|.* zebra 1 1$/.test(flat) && /^2 of 3\|\d{3} zebra 1 1$/.test(printed) && (await both()) === flat, [flat, printed, await both()].join(' / '));
      await panel.click('#src-back');
      await panel.fill('#src-filter', '');

      // Stopped while it reads for the originals, and results in a tab behind.
      await target.goto(site + 'src/frame.html');
      await listed('/src/frame.html');
      await target.goto(site + 'find-more');
      await listed('/demo/find-more');
      await look('needle');
      await panel.click('#src-find-maps');
      await settled(panel, () => /^Reading/.test(document.querySelector('#src-find-maps').textContent), null, 3000);
      await panel.focus('#src-find-maps');
      const during = await panel.evaluate(() => { document.querySelector('#src-find-maps').click(); return srcS.scan.maps.busy + ' ' + document.querySelector('#src-find-maps').checkVisibility(); });
      check('a second click stops the reading', during === 'false false', during);
      check('the keyboard goes to the button before it', await panel.evaluate(() => document.activeElement.id === 'src-find-back'));
      await panel.waitForTimeout(900);
      check('and the results stay', /^shop\.js 1, keys\.js 3/.test(await names()) && (await words('#src-find-said')).includes(' results in '), (await names()) + (await words('#src-find-said')));

      // A key in the address of a file, outside the pieces that were found.
      await target.goto(site + 'find-address');
      await listed('/demo/find-address');
      await look('zebra');
      for (const format of ['md', 'json']) {
        const file = await save(format, 'mask');
        check('a key in the address of a file is masked too (' + format + ')', file.asks && /thin\.js\?key=\[REDACTED:stripe-secret\]/.test(file.text) && !bits(file.text).length, file.asks + ' ' + file.text.slice(0, 700));
      }
      check('no page errors', errors.length === 0, errors.join(' | '));
      await panel.close();
      await target.close();
    }
    if (run('SourcesNotes')) {
      // Sources tab: what it says about one open file: possible secrets, its source map, and packages that are on
      // the page in more than one copy.
      const { FAKE } = require('./fixtures.js');
      const site = `http://127.0.0.1:${fx.demo.port}/demo/`;
      const { panel, target, tabId, errors } = await openPanel(env, site + 'src/frame.html');
      await followFront(panel, tabId);
      await target.evaluate(() => navigator.serviceWorker.getRegistrations().then((all) => Promise.all(all.map((r) => r.unregister()))));
      await target.goto(site + 'notes');
      await panel.setViewportSize({ width: 380, height: 700 });
      const words = (sel) => panel.evaluate((x) => { const e = document.querySelector(x); return e && e.checkVisibility() ? e.innerText.replace(/\s*\n\s*/g, '|') : ''; }, sel);
      const sum = () => words('#src-notes-sum');
      const says = async (want) => (await settled(panel, (x) => { const e = document.querySelector('#src-notes-sum'); return !!e && e.checkVisibility() && e.textContent === x; }, want, 5000)) && (await sum()) === want;
      const press = (sel) => panel.evaluate((x) => { const e = document.querySelector(x); if (e) e.click(); }, sel);
      const list = async () => { if (await panel.isVisible('#src-back')) await panel.click('#src-back'); };
      const open = async (name) => {
        await list();
        await panel.fill('#src-filter', name);
        await panel.locator('#src-tree .src-file', { hasText: name }).first().click();
        await settled(panel, () => srcS.view && srcS.view.got && document.querySelector('.code-row'), null, 8000);
      };
      const secret = (text, all) => Array.from({ length: text.length - 3 }, (_, i) => text.slice(i, i + 4)).filter((x) => all.includes(x));
      const stripe = FAKE.stripe.slice(8);
      const parts = (all) => [...secret(stripe, all), ...secret(FAKE.word, all)];
      // All there is in the panel's page: text, attributes, and what the fields hold.
      const dom = () => panel.evaluate(() => document.documentElement.outerHTML + [...document.querySelectorAll('input, textarea')].map((e) => e.value).join('\n'));

      await panel.evaluate(() => show('sources'));
      await settled(panel, () => srcS.scan && srcS.scan.page.endsWith('/demo/notes') && document.querySelector('#src-tree .src-row') && !document.querySelector('#src-list .spin'), null, 10000);

      // Secrets, and a file without a source map.
      await open('keys.js');
      check('one line over the code says what is known about the file', await says('Notes: 2 possible secrets · source map missing'), await sum());
      check('the rest opens on a click', (await words('#src-notes-secrets')) === '' && (await press('#src-notes-sum'), (await words('#src-notes-secrets')) !== ''), await words('#src-notes'));
      check('each secret has its kind, its line and no more than the start all such keys have', (await words('#src-notes-secrets')) === '2 places look like a secret:|Stripe live secret key, line 300: sk_live_…|hard-coded credential-like value, line 302', await words('#src-notes-secrets'));
      const shown = await dom();
      check('no four characters of a key are anywhere in the panel', /line 302/.test(shown) && !parts(shown).length, /line 302/.test(shown) + ' ' + parts(shown).join());
      check('a file without a source map says so', (await words('#src-notes-map')) === 'Source map: missing. Neither the file nor its server names one.', await words('#src-notes-map'));
      check('and then there is nothing to say about packages', !!(await sum()) && (await words('#src-notes-packs')) === '', await words('#src-notes-packs'));
      await panel.click('#src-pretty');
      await settled(panel, () => srcS.view.print && srcS.view.print.marks, null, 15000);
      check('pretty-printed, it says whose lines these are', /\|Lines are those of the file as it came\.$/.test(await words('#src-notes-secrets')) && /line 300/.test(await words('#src-notes-secrets')), await words('#src-notes-secrets'));
      await panel.click('#src-pretty');
      await panel.evaluate(() => { window.clips = []; navigator.clipboard.writeText = async (t) => void window.clips.push(t); });
      await panel.click('#src-copy');
      await panel.click('#guard-mask', { timeout: 5000 });
      await settled(panel, () => window.clips.length, null, 3000);
      const copied = await panel.evaluate(() => window.clips.join());
      check('a masked copy of the file holds none of it, and no notes', /REDACTED:stripe-secret/.test(copied) && !parts(copied).length && !/possible secrets/.test(copied) && !!(await sum()), copied.slice(-200));

      // A click on a secret goes to its place in the code.
      const marked = () => panel.evaluate(() => {
        const e = document.querySelector('.code-spot');
        const box = document.querySelector('#src-code').getBoundingClientRect();
        if (!e) return 'none';
        const all = [...document.querySelectorAll('.code-spot')].map((x) => { const r = document.createRange(); r.setStart(x.lastChild.firstChild, x.dfSpot.startOffset); r.setEnd(x.lastChild.firstChild, x.dfSpot.endOffset); const b = r.getBoundingClientRect(); return [r.toString(), b.top >= box.top - 1 && b.bottom <= box.bottom + 1 && b.left >= box.left - 1 && b.left < box.right]; });
        return all.map(([t]) => t).join('') + ' ' + all[0][1] + ' ' + [...document.querySelectorAll('.code-spot')][0].firstChild.textContent;
      });
      const note = (n) => panel.evaluate((i) => { const b = document.querySelectorAll('#src-notes-secrets li button')[i]; if (b) { b.focus(); b.click(); } return !!b; }, n);
      await open('keys.js');
      await says('Notes: 2 possible secrets · source map missing');
      await panel.waitForTimeout(200);
      check('before a click nothing is marked', (await marked()) === 'none' && (await words('#src-notes-said')) === '', await marked());
      const second = (await note(1)) && (await marked());
      check('a click on a secret goes to it and marks it', second === FAKE.word + ' true 302', second + '');
      check('a line says where it is, and the keyboard stays on the note', (await words('#src-notes-said')) === 'Line 302 is marked in the code.' && (await panel.evaluate(() => document.activeElement.textContent)) === 'hard-coded credential-like value, line 302', await words('#src-notes-said'));
      await note(0);
      check('the next one takes its place', (await marked()) === FAKE.stripe + ' true 300', await marked());
      await panel.evaluate(() => srcS.tell(true));
      check('the keyboard stays there when the notes are drawn again', /line 300: sk_live_…$/.test(await panel.evaluate(() => document.activeElement.textContent)), await panel.evaluate(() => document.activeElement.textContent));
      const told = await panel.evaluate(() => { const e = document.querySelector('#src-notes'); return e.outerHTML + e.textContent; });
      check('the notes themselves still hold none of it', /line 302/.test(told) && !parts(told).length, parts(told).join());
      await panel.click('#src-pretty');
      await settled(panel, () => srcS.view.print && srcS.view.print.marks, null, 15000);
      check('pretty print keeps the mark', (await marked()).startsWith(FAKE.stripe + ' true '), await marked());
      await note(1);
      check('and a click finds the place there too', (await marked()).startsWith(FAKE.word + ' true ') && (await words('#src-notes-said')) === 'The place is marked in the code.', (await marked()) + (await words('#src-notes-said')));
      await panel.click('#src-pretty');
      check('also back in the file as it came', (await marked()) === FAKE.word + ' true 302', await marked());
      // It is near the end of the file, and the lines that come with pretty print take their room from the code.
      await panel.click('#src-pretty');
      await settled(panel, () => srcS.view.print && srcS.view.print.marks, null, 15000);
      await panel.waitForTimeout(200);
      check('near the end of a file it stays in sight too', (await marked()).startsWith(FAKE.word + ' true '), await marked());
      await panel.click('#src-pretty');
      // Find in this file and the notes share the mark: the last one used has it.
      await panel.fill('#src-seek', 'step');
      await settled(panel, () => /of/.test(document.querySelector('#src-seek-said').textContent), null, 3000);
      const sought = await marked();
      await note(0);
      const back = await marked();
      await panel.click('#src-seek-next');
      const on = await marked();
      check('Find in this file takes the mark over, and gives it back', /^step true/.test(sought) && back === FAKE.stripe + ' true 300' && /^step true/.test(on) && (await words('#src-notes-said')) === '', [sought, back, on, await words('#src-notes-said')].join('|'));
      await panel.fill('#src-seek', '');
      await settled(panel, () => !srcS.view.seen, null, 3000);
      await note(0);
      await panel.evaluate(() => { window.before = srcS.view.got; document.querySelector('#src-reload').click(); });
      await settled(panel, () => srcS.view.got !== window.before && !!srcS.view.got.found, null, 5000);
      check('a file that is read again has no old mark', (await marked()) === 'none' && (await words('#src-notes-said')) === '', (await marked()) + (await words('#src-notes-said')));
      // Minified: everything is on line 1.
      await open('long.js');
      await says('Notes: 1 possible secret · source map missing');
      await note(0);
      const wrapped = await marked();
      await panel.click('#src-wrap');
      await settled(panel, () => !srcS.wrap, null, 2000);
      const flat = await marked();
      await panel.evaluate(() => { document.querySelector('#src-code').scrollLeft = 0; document.querySelector('#src-code').scrollTop = 0; });
      await panel.waitForTimeout(200);
      await note(0);
      const again = await marked();
      await panel.click('#src-wrap');
      check('in minified code it goes to the character, not only to the line', [wrapped, flat, again].every((x) => x.startsWith(FAKE.stripe + ' true ')), [wrapped, flat, again].join('|'));
      await panel.click('#src-pretty');
      await settled(panel, () => srcS.view.print && srcS.view.print.marks, null, 15000);
      const printed = await marked();
      await panel.click('#src-pretty');
      check('also pretty-printed, where that is on another line', printed.startsWith(FAKE.stripe + ' true ') && !/ 1$/.test(printed), printed);
      // A place after the last row that is drawn.
      await panel.evaluate(() => { window.rows = DFCode.MAX.rows; DFCode.MAX.rows = 50; });
      await open('keys.js');
      await says('Notes: 2 possible secrets · source map missing');
      await note(1);
      check('a place after the rows that are shown is said, not marked', (await marked()) === 'none' && (await words('#src-notes-said')) === 'Line 302 is after the rows that are shown.', (await marked()) + (await words('#src-notes-said')));
      await panel.evaluate(() => { DFCode.MAX.rows = window.rows; });

      // Before the source maps are read.
      await open('app.js');
      check('the next file starts without a line about a mark', (await words('#src-notes-said')) === '', await words('#src-notes-said'));
      check('the notes stay open for the next file', (await words('#src-notes-map')) !== '');
      check('a file that names a source map says it is there and how to read it', (await says('Notes: no secrets found · source map there')) && (await words('#src-notes-map')) === 'Source map: there, not read yet. Read it under Original sources in the list.', (await sum()) + '|' + (await words('#src-notes-map')));
      check('no secret is said too', (await words('#src-notes-secrets')) === 'No secrets found.', await words('#src-notes-secrets'));
      check('packages wait for the maps', (await words('#src-notes-packs')) === 'Packages: not checked yet. That takes the source maps.', await words('#src-notes-packs'));
      await open('head.js');
      check('a source map that only the server names counts too', await says('Notes: no secrets found · source map there'), await sum());
      await open('notes');
      check('the page itself gets no note on a source map', (await says('Notes: no secrets found')) && (await words('#src-notes-map')) === '', (await sum()) + '|' + (await words('#src-notes-map')));

      // While they are read, and after.
      await list();
      await panel.fill('#src-filter', '');
      await panel.evaluate(() => { const r = document.querySelector('#src-tree .src-maps'); if (r.getAttribute('aria-expanded') === 'false') r.click(); });
      await panel.click('#src-tree .src-ask');
      await open('lost.js');
      const during = await settled(panel, () => { const e = document.querySelector('#src-notes-map'); return !!e && e.textContent === 'Source map: there, being read.'; }, null, 3000);
      await open('app.js');
      const early = await panel.evaluate(() => srcS.scan.maps.busy + ' ' + srcS.scan.maps.list.some((m) => m.name === 'app.js' && m.state === 'read') + ' ' + ['sum', 'packs', 'bundle'].map((x) => { const e = document.querySelector('#src-notes-' + x); return e && e.checkVisibility() ? e.textContent : ''; }).join('|'));
      check('until the last map is in, nothing is said about packages', /^true true Notes: [^|]*source map there\|Packages: not checked yet\. That takes the source maps\.\|$/.test(early), early);
      await open('lost.js');
      await settled(panel, () => srcS.scan.maps && !srcS.scan.maps.busy, null, 10000);
      check('a file that is open hears of its map at once', during && (await words('#src-notes-map')) === 'Source map: could not be read (HTTP 404).', during + ' ' + (await words('#src-notes-map')));
      check('the line over the code says it too', await says('Notes: no secrets found · source map could not be read'), await sum());
      await open('page.js');
      check('a web page in place of a map has its own reason', (await words('#src-notes-map')) === 'Source map: could not be read (what came is not a source map).', await words('#src-notes-map'));
      check('without its map nothing is said about packages', !!(await sum()) && (await words('#src-notes-packs')) === '', await words('#src-notes-packs'));
      await open('app.js');
      check('a map that was read', (await says('Notes: no secrets found · source map there · 4 packages in more than one copy')) && (await words('#src-notes-map')) === 'Source map: there, with 9 original files.', (await sum()) + '|' + (await words('#src-notes-map')));
      const packs = await panel.evaluate(() => [...document.querySelectorAll('#src-notes-packs li')].map((e) => e.firstChild.textContent));
      check('two versions are told from the same version twice, and from what is not known', packs.join('|') === '@kit/ui: the same version twice, 0.2.6.|odd: 2 copies. The source maps do not show whether the versions differ.|pair: two versions, 1.0.0 and 2.1.0.|twin: the same version twice, as far as the 1 file in both copies shows.', packs.join('|'));
      const twin = await panel.evaluate(() => { const e = [...document.querySelectorAll('#src-notes-packs li')].pop(); return e ? e.innerText : ''; });
      check('each copy has its file and its folder', /\napp\.js: shop\/node_modules\/twin\nextra\.js: shop\/node_modules\/twin$/.test(twin), twin);
      await open('extra.js');
      check('a file gets only the packages it holds', (await says('Notes: no secrets found · source map there · 1 package in more than one copy')) && /twin/.test(await words('#src-notes-packs')) && !/pair/.test(await words('#src-notes-packs')), await words('#src-notes-packs'));
      await open('again.js');
      check('so does a second file that names the same map', (await says('Notes: no secrets found · source map there · 1 package in more than one copy')) && (await words('#src-notes-map')) === 'Source map: there, with 1 original file.', (await sum()) + '|' + (await words('#src-notes-map')));
      await open('index.js');
      const own = await panel.evaluate(() => srcS.view.file.path);
      check('an original file says it of its own package', /@kit\/ui/.test(own) && (await words('#src-notes-map')) === '' && /@kit\/ui: the same version twice/.test(await words('#src-notes-packs')) && !/twin|pair/.test(await words('#src-notes-packs')), own + ' ' + (await words('#src-notes-packs')));
      await open('index.ts');
      check('and your own file nothing', (await says('Notes: no secrets found')) && (await words('#src-notes-packs')) === '', (await sum()) + (await words('#src-notes-packs')));

      // The map that was gone is asked for again.
      await list();
      await panel.fill('#src-filter', '');
      await panel.evaluate(() => [...document.querySelectorAll('#src-tree .src-map')].find((r) => /lost\.js/.test(r.textContent)).click());
      await settled(panel, () => srcS.scan.maps.list.some((m) => m.name === 'lost.js' && m.state === 'read'), null, 5000);
      await open('lost.js');
      check('a map that is read later counts for the packages', (await says('Notes: no secrets found · source map there · 1 package in more than one copy')) && /single: the same version twice/.test(await words('#src-notes-packs')), (await sum()) + '|' + (await words('#src-notes-packs')));

      // A file that is not text.
      await list();
      await panel.fill('#src-filter', 'bean.png');
      await panel.locator('#src-tree .src-file', { hasText: 'bean.png' }).first().click();
      await settled(panel, () => srcS.view && srcS.view.got, null, 5000);
      const bare = await panel.evaluate(() => ['#src-notes', '#src-seek', '#src-pretty', '#src-copy', '#src-save'].filter((x) => { const e = document.querySelector(x); return e && e.checkVisibility(); }).join());
      check('a picture has no notes and no field to find a text in', bare === '#src-save', bare);

      // The way to Bundle analysis.
      await open('app.js');
      await panel.evaluate(() => show('tokens'));
      await panel.evaluate(() => show('sources'));
      check('another DevForge tab and back keeps the notes', (await says('Notes: no secrets found · source map there · 5 packages in more than one copy')) && /pair/.test(await words('#src-notes-packs')), await sum());
      check('the code keeps its room under open notes', !!(await sum()) && (await panel.evaluate(() => { const [a, b] = ['#src-notes', '#src-code'].map((x) => document.querySelector(x) && document.querySelector(x).getBoundingClientRect()); return !!a && a.height <= 260 && b.height >= 150 && b.top >= a.bottom && b.bottom <= innerHeight; })), await panel.evaluate(() => ['#src-notes', '#src-code'].map((x) => JSON.stringify(document.querySelector(x) && document.querySelector(x).getBoundingClientRect())).join()));
      await press('#src-notes-bundle');
      check('the button goes to Bundle analysis in the Site tab', await settled(panel, () => { const e = document.querySelector('#site-bundle-zip'); return DF.state.tab === 'site' && document.activeElement === e && e.getBoundingClientRect().bottom <= innerHeight && e.getBoundingClientRect().top >= 0; }, null, 3000), await panel.evaluate(() => DF.state.tab + ' ' + document.activeElement.id));

      // When the check of a file does not come back.
      await panel.evaluate(() => show('sources'));
      const turn = async (answer) => {
        await panel.evaluate((a) => { window.realWork = window.realWork || window.codeWork; window.codeWork = (job, done, file) => { if (!file) return window.realWork(job, done); setTimeout(() => done(a), 50); return () => {}; }; }, answer);
        await open('keys.js');
        const got = [await says('Notes: secrets not checked · source map missing'), await words('#src-notes-secrets')].join(' ');
        await panel.evaluate(() => { window.codeWork = window.realWork; });
        return got;
      };
      const late = [await turn({ slow: true }), await turn({ failed: true })];
      check('a check that takes too long or breaks is not called clean', late.join('|') === 'true Secrets: not checked. It took too long.|true Secrets: not checked. The check did not work on this file.', late.join('|'));
      await open('plain.js');
      check('the next file is checked again', await says('Notes: no secrets found · source map missing'), await sum());
      await open('keys.js');
      await says('Notes: 2 possible secrets · source map missing');
      await panel.evaluate(() => { window.before = srcS.view.got; });
      await panel.click('#src-reload');
      const anew = await settled(panel, () => srcS.view.got !== window.before && !!srcS.view.got.found, null, 5000);
      check('so is a file that is read again', anew && await says('Notes: 2 possible secrets · source map missing'), await sum());
      // The page no longer gives the file.
      await panel.evaluate(() => { window.realFetch = window.fetchPageFile; window.fetchPageFile = async () => { throw new Error('HTTP 500'); }; document.querySelector('#src-reload').click(); });
      await settled(panel, () => document.querySelector('#src-body .sev-error'), null, 5000);
      const gone = await panel.evaluate(() => { const e = document.querySelector('#src-notes'); return (e ? e.hidden : 'no notes') + ' ' + document.querySelector('#src-body').textContent; });
      check('when the file cannot be read again its old notes go', gone === 'true The file could not be read: HTTP 500', gone);
      await panel.evaluate(() => { window.fetchPageFile = window.realFetch; document.querySelector('#src-reload').click(); });
      check('and come back with it', await says('Notes: 2 possible secrets · source map missing'), await sum());
      await panel.evaluate(() => { srcS.view.got.found = Array.from({ length: 1060 }, (_, i) => ({ label: 'GitHub token', line: i + 1, prefix: '' })); srcS.tell(true); });
      const many = await panel.evaluate(() => { const li = [...document.querySelectorAll('#src-notes-secrets li')]; return li.length + ' ' + (li.pop() || {}).textContent + ' ' + (document.querySelector('#src-notes-sum') || {}).textContent; });
      check('of very many the first 50 are listed', many === '51 and 1,010 more Notes: 1,060 possible secrets · source map missing', many);
      await panel.evaluate(() => { window.ended = 0; window.codeWork = (job, done, file) => (file ? () => void window.ended++ : window.realWork(job, done)); });
      await open('extra.js');
      const next = await panel.evaluate(() => { const row = [...document.querySelectorAll('#src-tree .src-file')].find((r) => /extra\.js/.test(r.textContent)); const was = (document.querySelector('#src-notes') || {}).hidden; document.querySelector('#src-back').click(); const ended = window.ended; row.click(); return [was, ended, !srcS.view.got, (document.querySelector('#src-notes') || {}).hidden].join(); });
      check('closing a file ends its check, and the notes wait for the next one', next === 'false,1,true,true', next);
      await settled(panel, () => !!srcS.view.got, null, 5000);
      await panel.evaluate(() => { window.ended = 0; window.fetchPageFile = async () => { throw new Error('HTTP 500'); }; document.querySelector('#src-reload').click(); });
      await settled(panel, () => document.querySelector('#src-body .sev-error'), null, 5000);
      const lost = await panel.evaluate(() => window.ended);
      await panel.evaluate(() => { window.fetchPageFile = window.realFetch; document.querySelector('#src-reload').click(); });
      check('so does a file that cannot be read again', lost === 1, String(lost));
      await panel.evaluate(() => { window.codeWork = window.realWork; });
      await settled(panel, () => srcS.view.got && !(document.querySelector('#src-notes') || { hidden: true }).hidden, null, 5000);
      const stored = JSON.stringify(await panel.evaluate(async () => [await chrome.storage.local.get(null), await chrome.storage.session.get(null), { ...localStorage }]));
      check('nothing of it is stored', !!(await sum()) && !/possible secret|sk_live|src-notes/.test(stored) && !parts(stored).length, stored.slice(0, 200));
      check('no page errors', errors.length === 0, errors.join(' | '));
      await panel.close();
      await target.close();
    }
    if (run('SourcesClasses')) {
      // Sources tab: where the classes of the element selected in Inspect are used in the CSS files of the page.
      const site = `http://127.0.0.1:${fx.demo.port}/demo/`;
      const { panel, target, tabId, errors } = await openPanel(env, site + 'src/frame.html');
      await followFront(panel, tabId);
      await target.evaluate(() => navigator.serviceWorker.getRegistrations().then((all) => Promise.all(all.map((r) => r.unregister()))));
      await target.goto(site + 'classes');
      await panel.setViewportSize({ width: 380, height: 700 });
      const words = (sel) => panel.evaluate((x) => { const e = document.querySelector(x); return e && e.checkVisibility() ? e.innerText.replace(/\s*\n\s*/g, '|') : ''; }, sel);
      const press = (sel) => panel.evaluate((x) => { const e = document.querySelector(x); if (e) e.click(); return !!e; }, sel);
      const pick = async (sel) => {
        await panel.evaluate(() => show('inspect'));
        await panel.evaluate(async (s) => setSelection(await call('selectBySelector', s, 'css')), sel);
      };
      const state = (want) => settled(panel, (x) => srcS.scan && srcS.scan.find && srcS.scan.find.classes && srcS.scan.find.state === x && !(srcS.scan.maps && srcS.scan.maps.busy), want, 5000);
      const list = (p = panel) => p.evaluate(() => [...document.querySelectorAll('#src-tree .src-row')].map((r) => r.getAttribute('aria-level') + ' ' + [...r.children].map((x) => x.textContent).filter(Boolean).join(' ')));
      const find = async (sel) => {
        await pick(sel);
        await press('#insp-classes');
        return state('done');
      };
      const show = (r) => (Array.isArray(r) ? r.join('\n') : String(r));
      const nothing = async () => !(await words('#src-class-of')) && !(await list()).some((r) => /^\d+ \.(btn|card)/.test(r));
      const asked = [];
      panel.on('request', (r) => /^http/.test(r.url()) && asked.push(r.url().split('/demo/')[1]));
      target.on('request', (r) => asked.push(r.url().split('/demo/')[1]));
      // How many texts are with the worker at one time.
      await panel.evaluate(() => {
        window.most = 0;
        const Real = window.Worker;
        window.Worker = class extends Real {
          constructor(...a) { super(...a); this.out = 0; this.addEventListener('message', (e) => { if (e.data !== 'ready' && e.data !== 'found') this.out--; }); }
          postMessage(m) { window.most = Math.max(window.most, ++this.out); super.postMessage(m); }
        };
      });

      // No element, and one without classes.
      await panel.evaluate(() => show('sources'));
      await settled(panel, () => srcS.scan && srcS.scan.page.endsWith('/demo/classes') && document.querySelector('#src-tree .src-row'), null, 10000);
      asked.length = 0;
      await press('#src-class-go');
      check('without a selected element it says how to select one', (await words('#src-class-said')) === 'No element is selected. Click Pick, then an element on the page.', await words('#src-class-said'));
      await pick('#none');
      await press('#insp-classes');
      await settled(panel, () => DF.state.tab === 'sources' && document.querySelector('#src-class-said') && document.querySelector('#src-class-said').textContent, null, 5000);
      check('an element without classes: that is said, and the list of files stays', (await words('#src-class-said')) === 'The selected element, <p id="none">, has no classes.' && /^1 This page \d+ files$/.test((await list())[0]), (await words('#src-class-said')) + '|' + show(await list()));
      check('nothing was downloaded for either', !!(await words('#src-class-said')) && !asked.filter((x) => /css|js/.test(x)).length, asked.join());
      await panel.evaluate(() => { srcS.text = 'nothing-like-it'; });

      // Each class of the element.
      const ok = await find('#one');
      let rows = await list();
      const MAIN = ['2 .btn { color: red; }', '3 .btn:hover { color: blue; }', '4 .a .btn { }', '5 .btn.active { }', '6 h1, .btn, h2 { }', '9 …idth: 1px) { .btn { } }', '10 …lay: grid) { .btn { } }', '11 @layer base { .btn { } }'];
      const WANT = [
        '1 .btn 11 places', '2 app.css 1', '3 1 .btn{top:0}.btn-primary{top:1px}', '2 main.css 8', ...MAIN.map((x) => '3 ' + x), '2 min.css 1', '3 1 …lor:red}.nav .btn:focus{color:#fff;background:#000;border…', '2 Inline style 1 1', '3 1 .card .btn { margin: 0; }',
        '1 .md:flex 1 place', '2 main.css 1', '3 12 .md\\:flex { display: flex; }',
        '1 .btn-primary 2 places', '2 app.css 1', '3 1 .btn{top:0}.btn-primary{top:1px}', '2 main.css 1', '3 7 .btn-primary { }',
        '1 .w-1/2 1 place', '2 main.css 1', '3 13 .w-1\\/2 { width: 50%; }',
        '1 .js-go not found',
      ];
      const sorted = (r) => [...r].sort().join('\n');
      check('a button in Inspect goes to the places of its classes in the CSS files', ok && (await words('#src-class-of')) === 'Classes of <button id="one">' && rows.length > 0, (await words('#src-class-of')) + '|' + show(rows));
      check('each class is there in the order of the element, also one that no file has', rows.filter((r) => r[0] === '1').join() === WANT.filter((r) => r[0] === '1').join(), show(rows));
      check('with its files, and of each place the line and a piece of the rule', sorted(rows) === sorted(WANT), show(rows));
      check('the piece of a file on one line is short', rows.filter((r) => r[0] === '3').length === 15 && rows.every((r) => r.length < 90), String(Math.max(0, ...rows.map((r) => r.length))));
      check('it says how many places there are, whatever the filter of the list says', (await words('#src-find-said')) === '15 places in 4 of 4 files.', await words('#src-find-said'));
      check('only stylesheets were read for it, each once', asked.filter((x) => /\.css$/.test(x)).sort().join() === 'classes/app.css,classes/main.css,classes/min.css' && !asked.some((x) => /\.js$|map$/.test(x)), asked.join());
      check('one text at a time goes to the worker', ok && (await panel.evaluate(() => window.most)) === 1, String(await panel.evaluate(() => window.most)));
      check('the buttons that save a search are not there', !!(await words('#src-class-of')) && !(await words('#src-find-md')) && !(await words('#src-find-json')));
      const marked = await panel.evaluate(() => [...document.querySelectorAll('.src-hit mark')].map((m) => m.textContent));
      check('the name itself is marked', marked.length === 15 && marked.every((m) => ['.btn', '.md\\:flex', '.btn-primary', '.w-1\\/2'].includes(m)), marked.join());

      // A click opens the file there.
      const open = async (part) => {
        await panel.evaluate((t) => { const r = [...document.querySelectorAll('.src-hit')].find((x) => x.textContent.includes(t)); if (r) r.click(); }, part);
        await settled(panel, () => srcS.view && srcS.view.got && document.querySelector('.code-spot'), null, 5000);
        return panel.evaluate(() => { const r = document.querySelector('.code-spot'); return r ? srcS.view.file.name + ' ' + r.querySelector('.code-no').textContent + ' ' + r.textContent.length + ' ' + r.textContent.includes(srcS.view.hit.hit) : 'no file'; });
      };
      const there = await open('.a .btn');
      check('a click opens the file at the place', /^main\.css 4 \d+ true$/.test(there), there);
      check('and the way back says where it goes', (await words('#src-back')) === '← Results', await words('#src-back'));
      await press('#src-back');
      check('back there are the same places', !!rows.length && (await list()).join() === rows.join(), show(await list()));
      const far = await open('.nav .btn:focus');
      check('in a file on one line it opens the piece that holds it', /^min\.css \S* \d{1,4} true$/.test(far), far);
      await press('#src-back');
      const near = await open('.md\\:flex');
      check('a name with a backslash is found there too', /^main\.css 12 \d+ true$/.test(near), near);
      await press('#src-back');
      await panel.evaluate(() => window.show('tokens'));
      await panel.evaluate(() => window.show('sources'));
      check('another DevForge tab and back keeps them', !!rows.length && (await list()).join() === rows.join(), show(await list()));

      // The original SCSS.
      const NESTED = 'Names put together in SCSS or Less, such as &-name, cannot be found there, only names that are written out.';
      check('before the source maps are read it offers that, and says nothing of SCSS', /^Look in \d+ scripts and stylesheets$/.test(await words('#src-find-maps')) && !(await words('#src-find-notes')).includes('SCSS'), (await words('#src-find-maps')) + '|' + (await words('#src-find-notes')));
      await press('#src-find-maps');
      await settled(panel, () => srcS.scan && srcS.scan.find && srcS.scan.maps && !srcS.scan.maps.busy && srcS.scan.find.all === 6, null, 10000);
      await state('done');
      rows = await list();
      check('in the original SCSS a name that is written out is found, not one in a comment', rows.filter((r) => /_btn\.scss/.test(r)).join() === '2 scss/_btn.scss 1' && rows.includes('3 2 .btn {'), show(rows));
      check('one that is put together is not, and that is said', rows.filter((r) => r.startsWith('1 .btn-primary')).join() === '1 .btn-primary 2 places' && (await words('#src-find-notes')).includes(NESTED), show(rows) + (await words('#src-find-notes')));
      check('a Sass file without braces is named as not searched', (await words('#src-find-notes')).includes('1 file was not searched: scss/_old.sass (its rules have no braces).'), await words('#src-find-notes'));
      const orig = await open('.btn {');
      check('a click opens the file there as well', /^(main\.css|_btn\.scss) 2 \d+ true$/.test(orig), orig);
      await press('#src-back');

      // A new element, a reload, another page, another browser tab: the places of the old element are not shown.
      await panel.evaluate(() => { srcS.text = ''; });
      await pick('#two');
      await panel.evaluate(() => window.show('sources'));
      await settled(panel, () => document.querySelector('#src-tree .src-row'), null, 5000);
      check('after another element is selected the places of the old one are gone', rows.length > 5 && (await nothing()), show(await list()));
      check('the files are listed again', rows.length > 5 && /^1 This page \d+ files$/.test((await list())[0]) && (await panel.isVisible('#src-filter')), show(await list()));
      await find('#two');
      rows = await list();
      check('and the new one has its own', rows.join('|') === '1 .card 1 place|2 Inline style 1 1|3 1 .card .btn { margin: 0; }' && (await words('#src-class-of')) === 'Classes of <a id="two">', show(rows));
      // Another class on the same element.
      await target.evaluate(() => document.querySelector('#two').classList.add('new'));
      await pick('#two');
      await panel.evaluate(() => window.show('sources'));
      await settled(panel, () => document.querySelector('#src-tree .src-frame'), null, 5000);
      check('the same element with another class starts anew', rows.length === 3 && (await nothing()), show(await list()));
      await find('#two');
      check('and then has both', (await list()).filter((r) => r[0] === '1').join() === '1 .card 1 place,1 .new not found', show(await list()));
      // What is on show while the list is read again.
      await panel.evaluate(() => {
        const real = window.scanSources;
        window.scanSources = async () => { window.meanwhile = document.querySelector('#src-class-of').checkVisibility() + ' ' + document.querySelectorAll('.src-class').length; window.scanSources = real; return real(); };
      });
      await target.reload();
      await settled(panel, () => DF.state.info === null && !document.querySelector('#src-list .spin'), null, 8000);
      const gone = await settled(panel, () => document.querySelector('#src-tree .src-frame'), null, 8000);
      check('after a reload they are gone at once, before the list is read again', (await panel.evaluate(() => window.meanwhile)) === 'false 0', String(await panel.evaluate(() => window.meanwhile)));
      check('and stay so', rows.length === 3 && gone && (await nothing()), show(await list()));
      await press('#src-class-go');
      check('and there is no element to look for', (await words('#src-class-said')).startsWith('No element is selected.'), await words('#src-class-said'));
      const before = [await words('#src-class-said'), await panel.evaluate(() => srcS.scan.of)];
      await target.reload();
      await settled(panel, (of) => srcS.scan && srcS.scan.of !== of && document.querySelector('#src-tree .src-frame') && !document.querySelector('#src-list .spin'), before[1], 8000);
      check('that line goes when the page is loaded again', !!before[0] && (await panel.evaluate(() => srcS.scan.of)) !== before[1] && !(await words('#src-class-said')), before[0] + '|' + (await words('#src-class-said')));
      await find('#one');
      const had = (await list()).length;
      // The page is loaded again while Inspect is open, and there the same element is picked again.
      await panel.evaluate(() => window.show('inspect'));
      await target.reload();
      await settled(panel, () => DF.state.info === null, null, 8000);
      await pick('#one');
      await panel.evaluate(() => window.show('sources'));
      await settled(panel, () => document.querySelector('#src-tree .src-frame'), null, 8000);
      check('nor does the same element of the page loaded again get them', had > 5 && (await panel.evaluate(() => DF.state.info.id)) === 'one' && (await nothing()), show(await list()));
      await find('#one');
      const other = await env.ctx.newPage();
      await other.goto(site + 'classes-none');
      await other.bringToFront();
      await settled(panel, () => srcS.scan && srcS.scan.page.endsWith('/classes-none') && !document.querySelector('#src-list .spin'), null, 8000);
      check('with another browser tab in front they are not shown', had > 5 && (await nothing()), show(await list()));
      await find('#one');
      check('a page without CSS files says so', (await words('#src-find-said')) === 'This page has no CSS files to look in.' && (await list()).join() === '1 .btn not found', (await words('#src-find-said')) + '|' + show(await list()));
      await other.close();
      await target.bringToFront();
      await settled(panel, () => srcS.scan && srcS.scan.page.endsWith('/demo/classes') && document.querySelector('#src-tree .src-row'), null, 8000);
      check('nor when that tab comes back', had > 5 && (await nothing()), show(await list()));

      // Many classes, and more places than are listed.
      await find('#many');
      rows = await list();
      check('of an element with 30 classes each one is listed', rows.filter((r) => r[0] === '1').length === 30 && rows[0] === '1 .u-1 151 places' && rows.at(-1) === '1 .u-30 not found', show(rows.slice(0, 3)) + rows.length);
      check('of one class the first 100 places in a file are listed, and how many more there are', (await words('#src-find-said')) === '152 places in 2 of 6 files. Of each class at most 100 a file are listed, and 5,000 in all. 50 more are not.' && (await panel.evaluate(() => document.querySelectorAll('.src-hit').length)) === 102, await words('#src-find-said'));
      const most = await panel.evaluate(() => { const was = DFSearch.MAX.hits; DFSearch.MAX.hits = 60; return was; });
      await find('#many');
      check('and there is a limit for all of them together', (await words('#src-find-said')).endsWith(' and 60 in all. 92 more are not.') && (await panel.evaluate(() => document.querySelectorAll('.src-hit').length)) === 60, await words('#src-find-said'));
      await panel.evaluate((n) => { DFSearch.MAX.hits = n; }, most);
      await panel.setViewportSize({ width: 247, height: 700 });
      const wide = await panel.evaluate(() => document.documentElement.scrollWidth);
      check('on the narrowest panel nothing sticks out', rows.length > 30 && wide <= 247, String(wide));
      await panel.setViewportSize({ width: 380, height: 700 });

      // In a shadow root, and a search for a text afterwards.
      await pick('#host');
      await panel.evaluate(async () => { const r = await call('children', DF.state.h); setSelection(await call('select', r.shadow.find((x) => x.tag === 'i').h)); });
      await press('#insp-classes');
      await state('done');
      check('of an element in a shadow root it says which style blocks are missing', (await words('#src-find-notes')).includes('This element is in a shadow root. Style blocks in there are not in this list.'), await words('#src-find-notes'));
      await panel.evaluate(() => window.show('sources'));
      await settled(panel, () => srcS.scan && document.querySelector('#src-tree .src-row'), null, 8000);
      await panel.fill('#src-find', 'btn');
      await panel.press('#src-find', 'Enter');
      await settled(panel, () => srcS.scan && srcS.scan.find && !srcS.scan.find.classes && srcS.scan.find.state === 'done', null, 8000);
      check('a search for a text takes their place, with its own buttons', had > 5 && !(await words('#src-class-of')) && !!(await words('#src-find-md')) && /results? in/.test(await words('#src-find-said')), (await words('#src-class-of')) + '|' + (await words('#src-find-said')));
      await press('#src-find-back');

      // Gone to another tab before the list of files was there.
      await pick('#one');
      await panel.evaluate(() => { srcS.scan = null; (document.querySelector('#insp-classes') || document.body).click(); window.show('tokens'); });
      await panel.waitForTimeout(500);
      await panel.evaluate(() => window.show('sources'));
      await settled(panel, () => srcS.scan && document.querySelector('#src-tree .src-row'), null, 8000);
      check('a wish for the classes ends when the tab is left', had > 5 && (await nothing()), show(await list()));

      // While it is still looking.
      await target.goto(site + 'classes-slow');
      await settled(panel, () => srcS.scan && srcS.scan.page.endsWith('/classes-slow') && !document.querySelector('#src-list .spin'), null, 8000);
      await pick('#one');
      await press('#insp-classes');
      const busy = await settled(panel, () => /^Looking in [1-5] of 6 files\.$/.test((document.querySelector('#src-find-said') || {}).textContent) && (document.querySelector('#src-find-more') || {}).textContent === 'Stop', null, 5000);
      check('while it looks it counts the files and can be stopped', busy, await words('#src-find-said'));
      await pick('#two');
      const ended = await settled(panel, () => srcS.scan && srcS.scan.find.state === 'stopped' && srcS.scan.find.done < 6, null, 1500);
      await panel.evaluate(() => window.show('sources'));
      await panel.waitForTimeout(1000);
      check('another element selected meanwhile ends it', busy && ended && (await nothing()) && (await panel.evaluate(() => srcS.scan.find)) === null, show(await list()));
      await press('#src-class-go');
      await settled(panel, () => /^Looking in [1-5]/.test((document.querySelector('#src-find-said') || {}).textContent), null, 5000);
      await press('#src-find-more');
      const halt = await words('#src-find-said');
      rows = await list();
      check('stopped, it lists what was found so far', /^Stopped after [1-5] of 6 files\. [1-5] places? so far\.$/.test(halt) && String(rows[0]).startsWith('1 .card ') && rows.length > 2, halt + '|' + show(rows));
      await press('#src-find-more');
      await state('done');
      check('and goes on from there', (await words('#src-find-said')) === '6 places in 6 of 6 files.' && (await list()).filter((r) => r[0] === '2').length === 6, (await words('#src-find-said')) + show(await list()));
      const stored = JSON.stringify(await panel.evaluate(async () => [await chrome.storage.local.get(null), await chrome.storage.session.get(null), { ...localStorage }]));
      check('nothing of it is stored', had > 5 && !/slow-1|Classes of/.test(stored), stored.slice(0, 200));
      check('no page errors', errors.length === 0, errors.join(' | '));
      await panel.close();
      await target.close();
    }
    if (run('SourcesSet')) {
      // Sources tab: a set of files saved to the Workspace, opened there and saved as a ZIP again.
      const port = fx.demo.port;
      const site = `http://127.0.0.1:${port}/demo/`;
      const PASS = 'correct horse battery staple';
      const { panel, target, tabId, errors } = await openPanel(env, site + 'src/frame.html');
      await followFront(panel, tabId);
      await target.evaluate(() => navigator.serviceWorker.getRegistrations().then((all) => Promise.all(all.map((r) => r.unregister()))));
      await target.goto(site + 'save');
      await target.waitForFunction(() => !!window.ready);
      await panel.setViewportSize({ width: 380, height: 700 });
      const asked = [];
      const log = (r) => /^http/.test(r.url()) && asked.push(r.url().split('/demo/')[1]);
      target.on('request', log);
      panel.on('request', log);
      const downloads = [];
      panel.on('download', (d) => downloads.push(d));
      await panel.evaluate(async () => {
        for (const it of await DFStore.rawItems()) await DFStore.deleteItem(it.id);
        await DFOwnerSession.reset(); // an earlier test can have left the encryption on
        DF.state.project = (await DFStore.createProject('Sets')).id;
        window.toasts = [];
        const real = window.toast;
        window.toast = (text, ...x) => { window.toasts.push(text); real(text, ...x); };
      });
      const listed = (part) => settled(panel, (x) => srcS.scan && srcS.scan.page.endsWith(x) && document.querySelectorAll('#src-tree .src-row').length > 2, part, 10000);
      const press = (name) => panel.evaluate((w) => { const r = [...document.querySelectorAll('#src-tree .src-row')].find((x) => x.querySelector('.src-name').textContent === w); if (r) r.click(); return !!r; }, name);
      const bar = () => panel.evaluate(() => [...document.querySelectorAll('#src-save-bar button')].map((b) => b.textContent + (b.disabled ? ' (off)' : '')).join(', '));
      const said = () => panel.textContent('#src-said');
      const ended = () => settled(panel, () => !srcS.save && srcS.said, null, 25000);
      const save = async (id = '#src-save-all') => { await panel.evaluate(() => { srcS.said = ''; window.toasts.length = 0; }); await panel.click(id); await ended(); return said(); };
      const items = () => panel.evaluate(async () => (await DFStore.listItems(DF.state.project)).sort((a, b) => a.created - b.created).map((i) => ({ id: i.id, kind: i.kind, title: i.title, url: i.url, locked: !!i.locked, paths: i.payload && i.payload.files ? i.payload.files.map((f) => f.path) : [], readme: i.payload && i.payload.readme })));
      const served = async (address) => Buffer.from(await (await fetch(site + address)).arrayBuffer());
      const unzip = async (d) => { const { files } = await DFZip.read(new Uint8Array(fs.readFileSync(await d.path()))); return { names: files.map((x) => x.path), bytes: (n) => { const one = files.find((x) => x.path === n); return Buffer.from(one ? one.data : ''); } }; };
      const got = async (run) => { const [d] = await Promise.all([panel.waitForEvent('download', { timeout: 25000 }), run()]); return { name: d.suggestedFilename(), ...(await unzip(d)) }; };
      const words = (sel) => panel.evaluate((x) => { const e = document.querySelector(x); return e && e.checkVisibility() ? e.innerText.replace(/\s*\n\s*/g, '|') : ''; }, sel);
      const rows = () => panel.evaluate(() => [...document.querySelectorAll('#set-list button')].map((b) => b.textContent));
      const openSet = async (n) => { await panel.evaluate(() => show('work')); await panel.waitForSelector('#view table'); await panel.evaluate((i) => [...document.querySelectorAll('#view table button')].filter((b) => b.textContent === 'Open')[i].click(), n); await panel.waitForSelector('#set-list', { timeout: 4000 }).catch(() => {}); };
      const openFile = async (path) => { await panel.evaluate((p) => [...document.querySelectorAll('#set-list button')].find((b) => b.textContent === p).click(), path); };
      const page = 'site/127.0.0.1_' + port + '/demo/';

      await panel.evaluate(() => show('sources'));
      await listed('/demo/save');
      check('files are saved as a ZIP until the Workspace is chosen', (await bar()) === 'Save a folder as ZIP (off), Save all as ZIP' && (await panel.inputValue('#src-save-to')) === 'zip', await bar());
      await panel.selectOption('#src-save-to', 'set');
      check('then the buttons say so', (await bar()) === 'Save a folder to Workspace (off), Save all to Workspace', await bar());
      asked.length = 0;
      const all = await save();
      const [it] = await items();
      const want = ['inline/frame-1/inline-script-1.js', 'inline/inline-script-1.js', 'inline/inline-style-1.css', page + 'save.html', page + 'save/box.html', page + 'save/css/big.css', page + 'save/css/main.css', page + 'save/js/box.js', page + 'save/js/keys.js', page + 'save/js/mine.js', page + 'save/js/pack.min.js', 'site/example.com_' + port + '/demo/save/away.js'].sort();
      const query = it && it.paths.find((n) => /pack\.min~\w+\.js$/.test(n));
      check('everything that is code or text is one item of the Workspace', it && it.kind === 'sources' && it.title === '127.0.0.1:' + port + ': 13 files' && it.url === site + 'save' && query && it.paths.filter((n) => n !== query).sort().join() === want.join(), JSON.stringify(it && [it.title, it.url, it.paths]));
      check('pictures, sound and video are not read for it', !asked.some((x) => /png|mp3|mp4/.test(x)) && asked.includes('save/js/mine.js'), asked.join());
      check('the tab says what was saved and what was not', /^Saved 13 files \(9\.\d MB\) to the Workspace\. 2 files could not be read: .*gone\.js \(HTTP 404\).*\. README\.md in the set lists them\. 3 files are not code or text, so not in the set\.$/.test(all) && downloads.length === 0, all);
      check('and the README of the set does', it && /gone\.js: HTTP 404/.test(it.readme) && /\n3 files are not here, because the Workspace holds only code and text/.test(it.readme), it && it.readme);

      // Folder and filter.
      await panel.evaluate(() => { for (let r, n = 0; n < 60 && (r = document.querySelector('#src-tree [aria-expanded="false"]:not(.src-maps)')); n++) r.click(); });
      await press('js/');
      await press('js/');
      check('the chosen folder is named on its button', (await bar()) === 'Save js/ to Workspace, Save all to Workspace', await bar());
      const folder = await save('#src-save-folder');
      await panel.fill('#src-filter', 'css');
      await settled(panel, () => /found/.test(document.querySelector('#src-save-all').textContent), null, 4000);
      const some = await bar();
      const found = await save();
      const three = await items();
      check('a folder is a set of its own, starting with the folder', /^Saved 4 files/.test(folder) && three[1].title === '127.0.0.1:' + port + ', js/: 4 files' && three[1].paths.every((p) => /^js\//.test(p)), folder + JSON.stringify(three[1]));
      check('so is what a filter finds', /Save the \d found to Workspace$/.test(some) && /^Saved 2 files/.test(found) && three[2].paths.length === 2 && three[2].paths.every((p) => /css$/.test(p)), some + found + JSON.stringify(three[2]));
      await panel.fill('#src-filter', 'bean');
      await settled(panel, () => /the 1 found/.test(document.querySelector('#src-save-all').textContent), null, 4000);
      const none = await save();
      check('a set without code or text is not made', none === 'Nothing was saved. None of these files is code or text.' && (await items()).length === 3, none);
      // The same for one that looked like text until it was read.
      await panel.evaluate(() => { window.wordless = DFSave.wordless; DFSave.wordless = () => false; });
      asked.length = 0;
      const binary = await save();
      await panel.evaluate(() => { DFSave.wordless = window.wordless; });
      check('nor one of files that turn out to be something else', binary === none && /png/.test(asked.join()) && (await items()).length === 3, binary + asked);
      await panel.fill('#src-filter', '');
      await settled(panel, () => /all/.test(document.querySelector('#src-save-all').textContent), null, 4000);

      // In the Workspace. The newest is first.
      asked.length = 0;
      await openSet(2);
      check('it opens in the Workspace with a list of its files', (await rows())[0] === 'README.md' && (await rows()).slice(1).join() === it.paths.join() && (await words('#set-count')) === '14 files', (await rows()).join());
      check('it cannot be downloaded past the Secrets check', !(await panel.evaluate(() => [...document.querySelectorAll('#view button')].some((b) => b.textContent === 'Download'))) && (await words('#set-zip')) === 'Save as ZIP');
      await panel.fill('#set-filter', 'JS pack');
      const packs = (await rows()).length + (await words('#set-count'));
      await panel.fill('#set-filter', 'readme');
      check('the list can be filtered, by any part of a name', packs === '22 of 14 files' && (await rows()).join() === 'README.md', packs + (await rows()).join());
      await panel.fill('#set-filter', 'JS pack');
      await openFile(page + 'save/js/pack.min.js');
      const colored = await settled(panel, () => CSS.highlights.get('code-keyword') && CSS.highlights.get('code-keyword').size > 0, null, 8000);
      check('a file shows its code, with colours and line numbers', colored && (await words('#set-name')) === page + 'save/js/pack.min.js' && /^function a\(b\)/.test(await panel.evaluate(() => document.querySelector('#set-body .code-text').textContent)) && /^2 lines, [\d.]+ K?B$/.test(await words('#set-facts')), (await words('#set-facts')) + (await words('#set-name')));
      await panel.keyboard.press('Escape');
      check('Esc goes back to the row it was opened from', (await rows()).length === 2 && (await panel.evaluate(() => document.activeElement.textContent)) === page + 'save/js/pack.min.js' && !(await words('#set-file')));
      await panel.fill('#set-filter', 'keys');
      await openFile(page + 'save/js/keys.js');
      await settled(panel, () => document.querySelector('#set-body .code-text'), null, 4000);
      const keys = await served('save/js/keys.js');
      check('one that is not UTF-8 is read in its own encoding', (await panel.evaluate(() => [...document.querySelectorAll('#set-body .code-text')].map((x) => x.textContent).join(''))) === keys.toString('latin1').trim() && /windows-1252/.test(await words('#set-facts')), await words('#set-facts'));
      await panel.evaluate(() => { window.clips = []; navigator.clipboard.writeText = async (t) => void window.clips.push(t); });
      await panel.click('#set-copy');
      await panel.click('#guard-mask', { timeout: 4000 });
      await settled(panel, () => window.clips.length, null, 3000);
      check('"Copy file" asks about values that look like a secret', /\[REDACTED:stripe-secret\]/.test(await panel.evaluate(() => window.clips.join())), await panel.evaluate(() => window.clips.join()));
      await panel.click('#set-back');
      await panel.fill('#set-filter', 'big');
      await openFile(page + 'save/css/big.css');
      check('a file that is too big to show says so', /^This file is over 8\.0 MB, too big to show here\. Save the set as ZIP/.test(await words('#set-body')) && !(await words('#set-copy')), await words('#set-body'));
      await panel.click('#set-back');
      check('nothing is read from the site for any of this', asked.length === 0, asked.join());

      // A ZIP again.
      const zip = await got(async () => { await panel.click('#set-zip'); await panel.click('#guard-keep', { timeout: 20000 }); });
      check('Save as ZIP gives the same files in the same folders', /^sources-127-0-0-1-\d+-[\dT-]+\.zip$/.test(zip.name) && zip.names.filter((n) => !/^_dev|^README/.test(n)).sort().join() === [...it.paths].sort().join() && zip.bytes('README.md').toString().endsWith(it.readme.slice(it.readme.indexOf('Saved with'))), zip.name + zip.names + zip.bytes('README.md'));
      check('byte for byte as the server sent them', zip.bytes(page + 'save/js/keys.js').equals(keys) && zip.bytes(page + 'save/js/pack.min.js').equals(await served('save/js/pack.min.js')) && zip.bytes(page + 'save/css/big.css').length > 9e6 && zip.bytes('inline/inline-script-1.js').toString() === 'window.ready = "inline é";');
      const masked = await got(async () => { await panel.click('#set-zip'); await panel.click('#guard-mask', { timeout: 20000 }); });
      check('and asks about secrets like every export', masked.bytes(page + 'save/js/keys.js').toString('latin1') === keys.toString('latin1').replace(/sk_\w+/, '[REDACTED:stripe-secret]'));
      const fewer = await got(async () => { await panel.click('#set-zip'); await panel.click('#guard-omit', { timeout: 20000 }); });
      const told = await panel.textContent('#status-text');
      check('a file the Secrets check left out is not counted as saved', told === 'Saved 12 files as ZIP. 1 file was left out by the Secrets check.' && !fewer.names.includes(page + 'save/js/keys.js') && it.paths.filter((n) => fewer.names.includes(n)).length === 12, told + fewer.names);
      downloads.length = 0;
      await panel.click('#set-zip');
      await panel.click('#guard-cancel', { timeout: 20000 });
      await panel.waitForTimeout(300);
      check('Cancel saves no file, and is no error', downloads.length === 0 && (await panel.evaluate(() => window.toasts.at(-1))) === 'Export cancelled. Nothing was saved.', await panel.evaluate(() => window.toasts.join()));
      const bundle = await panel.evaluate(async (id) => { const r = await buildBundle([], [id], {}); return r.files.map((f) => f.path); }, three[1].id).catch((e) => [e.message]);
      check('a full export holds its files, each as a file', bundle.filter((p) => /^workspace\/01-sources-.*\/(README\.md|js\/.*\.js)$/.test(p)).length === 5, bundle.join());

      // Too much, known before or only after reading.
      await panel.evaluate(() => show('sources'));
      await listed('/demo/save');
      check('the choice is still there', (await panel.inputValue('#src-save-to')) === 'set' && /to Workspace$/.test(await bar()), await bar());
      await panel.keyboard.press('Control+k');
      await panel.fill('#pal-input', 'source save zip');
      await panel.keyboard.press('Enter');
      const ready = await settled(panel, () => document.activeElement.id === 'src-save-all', null, 5000);
      check('the command that saves a ZIP still means a ZIP', ready && /Save all as ZIP$/.test(await bar()) && (await panel.inputValue('#src-save-to')) === 'zip', await bar());
      await panel.selectOption('#src-save-to', 'set');
      const bytes = await panel.evaluate(async (id) => { const { files } = (await DFStore.getItem(id)).payload; return files.reduce((n, f) => n + (f.raw === undefined ? new TextEncoder().encode(f.text).length : f.raw.length), 0); }, it.id);
      const limit = (n) => panel.evaluate((x) => { const was = DFSave.SET; DFSave.SET = x; return was; }, n);
      const real = await limit(bytes - 1);
      asked.length = 0;
      const over = await save();
      check('over 10 MB nothing is saved, and it says how much it is', real === 10 * 1024 * 1024 && /^Nothing was saved\. The Workspace holds 9\.\d MB in one set at most, and these files (are 9\.\d MB|come to more than that) together\. Save one folder or filter the list first, or save them as ZIP\.$/.test(over) && (await items()).length === 3 && !(await panel.evaluate(() => window.toasts.length)), over);
      await limit(1000);
      asked.length = 0;
      const known = await save();
      check('when the sizes are known, no file is read for that', /and these files are 9\.\d MB together/.test(known) && asked.length === 0, known + asked);
      const access = await panel.evaluate(async () => { const real = window.ensureOrigins; let n = 0; window.ensureOrigins = async () => void n++; srcS.said = ''; document.querySelector('#src-save-all').click(); await new Promise((r) => setTimeout(r, 300)); window.ensureOrigins = real; return n + srcS.said; });
      check('and Chrome does not ask for access to other sites', /^0Nothing was saved/.test(access), access);
      await panel.evaluate(() => { window.sizes = srcS.scan.files.map((f) => f.size); for (const f of srcS.scan.files) f.size = null; });
      await limit(10);
      asked.length = 0;
      const unknown = await save();
      check('when they are not, reading stops there', /at most, and these files come to more than that together\. Save one folder/.test(unknown) && (await items()).length === 3 && !/Saved/.test(unknown) && asked.length > 0 && !asked.includes('save/js/box.js'), unknown + asked);
      await panel.evaluate(() => srcS.scan.files.forEach((f, i) => { f.size = window.sizes[i]; }));
      await limit(bytes);
      const full = await save();
      check('exactly the limit fits', /^Saved 13 files/.test(full) && (await items()).length === 4, full);
      // The size of a file that could not be read is that of an error page.
      await panel.evaluate(() => { for (const f of srcS.scan.files) if (f.kind === 'failed') f.size = 5e5; });
      const gone = await save();
      check('a file that could not be read takes no room', /^Saved 13 files .*gone\.js \(HTTP 404\)/.test(gone) && (await items()).length === 5, gone);
      await panel.evaluate(async (x) => DFStore.deleteItem(x), (await items())[4].id);
      // The same when its turn comes after all the others were read.
      await panel.evaluate(() => {
        const files = srcS.scan.files;
        window.order = files.slice();
        files.sort((a, b) => (a.kind === 'failed') - (b.kind === 'failed') || (b.name === 'big.css') - (a.name === 'big.css'));
        window.bytesOf = ((real) => {
          let open;
          const first = new Promise((ok) => (open = ok));
          return async (f, ...x) => {
            if (f.name !== 'big.css' && f.kind !== 'failed') await first;
            try { return await real(f, ...x); } finally { if (f.name === 'big.css') setTimeout(open, 50); }
          };
        })((window.realBytes = window.bytesOf));
      });
      const tail = await save();
      check('also when it is the last one', /^Saved 13 files .*gone\.js \(HTTP 404\)/.test(tail) && (await items()).length === 5, tail);
      await panel.evaluate(async (x) => {
        window.bytesOf = window.realBytes;
        srcS.scan.files.splice(0, window.order.length, ...window.order);
        srcS.scan.files.forEach((f, i) => { f.size = window.sizes[i]; });
        if (x) await DFStore.deleteItem(x);
      }, ((await items())[4] || {}).id);
      await panel.fill('#src-filter', 'main.css');
      await settled(panel, () => /the 1 found/.test(document.querySelector('#src-save-all').textContent), null, 4000);
      const size = await panel.evaluate(() => srcS.scan.files.find((f) => f.name === 'main.css').size);
      await limit(size);
      const exact = await save();
      check('also when its size is known', size > 0 && /^Saved 1 file /.test(exact) && (await items()).length === 5, size + exact);
      await panel.evaluate(async (id) => DFStore.deleteItem(id), (await items())[4].id);
      await panel.fill('#src-filter', '');
      await settled(panel, () => /all/.test(document.querySelector('#src-save-all').textContent), null, 4000);
      await limit(real);
      // What the Workspace itself refuses is not called saved either.
      const refuse = (name, message) => panel.evaluate(([name, message]) => { const real = DFStore.saveItem; DFStore.saveItem = async () => { DFStore.saveItem = real; throw Object.assign(new Error(message), { name }); }; }, [name, message]);
      await refuse('ItemRefusedError', 'Encrypted, it is larger than 25 MB, so nothing was saved.');
      const big = await save('#src-save-folder');
      await refuse('Error', 'The disk is gone');
      const broken = await save('#src-save-folder');
      await panel.evaluate(() => { const real = DFStored.sourceSet; DFStored.sourceSet = () => { DFStored.sourceSet = real; return { ok: false, why: 'its list of files is not usable' }; }; });
      const unusable = await save('#src-save-folder');
      check('a set that could not be opened again is not saved', unusable === 'Nothing was saved: its list of files is not usable' && (await items()).length === 4, unusable);
      check('an error while it is saved is said as it is', big === 'Encrypted, it is larger than 25 MB, so nothing was saved.' && broken === 'Nothing was saved: The disk is gone' && !(await panel.evaluate(() => window.toasts.length)) && (await items()).length === 4, big + broken);

      // A file without an encoding of its own has that of its page.
      await target.goto(site + 'viewer');
      await listed('/demo/viewer');
      await panel.fill('#src-filter', 'old.js');
      await settled(panel, () => /the 1 found/.test(document.querySelector('#src-save-all').textContent), null, 8000);
      const old = await save();
      const theirs = await panel.evaluate(async (id) => (await DFStore.getItem(id)).payload.files, ((await items())[4] || {}).id);
      check('a file without an encoding has that of its page', /^Saved 1 file /.test(old) && theirs[0].raw === '// caf\xe9' && theirs[0].charset === 'windows-1252', old + JSON.stringify(theirs));
      await panel.evaluate(async (id) => DFStore.deleteItem(id), (await items())[4].id);
      await panel.fill('#src-filter', '');

      // Stop, and another page.
      await target.goto(site + 'save-slow');
      await target.waitForFunction(() => !!window.ready);
      await listed('/demo/save-slow');
      const busy = () => settled(panel, () => srcS.save && srcS.save.done > 1 && !srcS.save.last, null, 8000);
      await panel.click('#src-save-all');
      const began = (await busy()) && (await bar()).endsWith('Stop') && (await panel.isDisabled('#src-save-to'));
      await panel.click('#src-save-all');
      check('Stop saves nothing', began && (await said()) === 'Stopped. Nothing was saved.' && (await items()).length === 4, await said());
      await panel.evaluate(() => { const real = DFStore.saveItem; DFStore.saveItem = async (x) => { DFStore.saveItem = real; await new Promise((go) => { window.goOn = go; }); return real(x); }; });
      await panel.click('#src-save-all');
      const last = await settled(panel, () => !!window.goOn, null, 15000);
      const late = await bar();
      await panel.click('#src-save-all');
      const still = await said();
      await panel.evaluate(() => window.goOn());
      await ended();
      check('once it is being written there is no Stop that would not be true', last && /Saving…$/.test(late) && still === 'Saving to the Workspace…' && /^Saved 16 files/.test(await said()) && (await items()).length === 5, late + still + (await said()));
      await panel.click('#src-save-all');
      await busy();
      await target.goto(site + 'src/frame.html');
      await settled(panel, () => srcS.scan && /frame\.html$/.test(srcS.scan.page), null, 10000);
      await panel.waitForTimeout(300);
      check('another page in front ends it, and nothing is saved', /^(Another page came to the front, so nothing was saved\.)?$/.test(await said()) && (await items()).length === 5, await said());
      await target.goto(site + 'save');
      await listed('/demo/save');
      await panel.evaluate(() => { window.goOn = null; const real = DFStore.saveItem; DFStore.saveItem = async (x) => { DFStore.saveItem = real; await new Promise((go) => { window.goOn = go; }); return real(x); }; });
      await panel.click('#src-save-all');
      const held = await settled(panel, () => !!window.goOn, null, 15000);
      await target.goto(site + 'src/frame.html');
      await settled(panel, () => srcS.scan && /frame\.html$/.test(srcS.scan.page), null, 10000);
      const meanwhile = await said();
      await panel.evaluate(() => window.goOn());
      await ended();
      check('but not once it is being written: then it is saved, and the tab says so', held && !/nothing was saved/.test(meanwhile) && /^Saved 13 files/.test(await said()) && (await items()).length === 6, meanwhile + (await said()));

      // Encrypted.
      await target.goto(site + 'save-slow?key');
      await target.waitForFunction(() => !!window.ready);
      await listed('/demo/save-slow?key');
      await panel.evaluate(async (pass) => { for (const it of await DFStore.rawItems()) await DFStore.deleteItem(it.id); await DFOwnerSession.workspaceInit(); await DFOwnerSession.setup(pass); await DFOwnerSession.workspaceSealAll(); }, PASS);
      const sealed = await save();
      const raw = await panel.evaluate(async () => JSON.stringify(await DFStore.rawItems()));
      check('with Workspace encryption on, a set is saved sealed', /^Saved 17 files/.test(sealed) && /"kind":"sources"/.test(raw) && /"sealed"/.test(raw) && !/window\.|save-slow|README|127\.0\.0\.1|payload|title/.test(raw), sealed + raw.slice(0, 200));
      await openSet(0);
      check('and opens while Owner mode is unlocked', (await rows()).length === 18, String((await rows()).length));
      await panel.evaluate(() => DFOwnerSession.lock());
      await panel.evaluate(() => show('sources'));
      await listed('/demo/save-slow?key');
      asked.length = 0;
      const refused = await save();
      const LOCKED = 'Workspace encryption is on and Owner mode is locked, so nothing was saved. Unlock it in the Owner tab, then save again.';
      check('while it is locked, saving is refused before anything is read', refused === LOCKED && asked.length === 0 && (await panel.evaluate(async () => (await DFStore.rawItems()).length)) === 1, refused + asked);
      await panel.evaluate(() => show('work'));
      await panel.waitForSelector('#view table');
      const row = await words('#view table');
      await panel.evaluate(() => [...document.querySelectorAll('#view table button')].find((b) => b.textContent === 'Open').click());
      check('and the set is listed as sealed, without its name or files', /sources\W+Sealed item/.test(row) && !(await panel.$('#set-list')) && !(await panel.$('#set-zip')) && /This item is encrypted\. Unlock Owner mode/.test(await words('#view')), row);
      await panel.evaluate((p) => DFOwnerSession.unlock(p), PASS);
      await panel.evaluate(() => show('sources'));
      await listed('/demo/save-slow?key');
      await panel.click('#src-save-all');
      await busy();
      await panel.evaluate(() => { srcS.said = ''; DFOwnerSession.lock(); });
      await ended();
      check('locked while the files were read: refused as well', (await said()) === LOCKED && (await panel.evaluate(async () => (await DFStore.rawItems()).length)) === 1, await said());
      await panel.evaluate(async () => { for (const it of await DFStore.rawItems()) await DFStore.deleteItem(it.id); await DFOwnerSession.reset(); });

      // One that was damaged, and one with many files and odd names.
      await panel.evaluate(async () => {
        const set = (files) => ({ version: 1, host: 'a.test', what: '', readme: '# a', files });
        await DFStore.saveItem({ project: DF.state.project, kind: 'sources', title: 'Damaged', created: 1, payload: set([{ path: 'a.js', text: 5 }]) });
        await DFStore.saveItem({ project: DF.state.project, kind: 'sources', title: 'Many', created: 2, payload: set(Array.from({ length: 450 }, (_, i) => ({ path: 'a/<img src=x onerror=window.bad=1>' + i + '.js', lang: 'js', text: i ? 'x' : '' }))) });
      });
      await openSet(0);
      check('of very many files the first 200 are listed, and the filter finds the others', (await rows()).length === 200 && (await words('#set-count')) === '451 files. The first 200 are listed: filter to find the others.', await words('#set-count'));
      await panel.fill('#set-filter', '449');
      await openFile('a/<img src=x onerror=window.bad=1>449.js');
      check('names are text, never HTML', (await words('#set-name')) === 'a/<img src=x onerror=window.bad=1>449.js' && !(await panel.evaluate(() => window.bad || document.querySelector('#set-file img'))));
      const nowrap = () => panel.evaluate(() => document.querySelector('#set-body .code-sheet').style.minWidth !== '');
      const first = await nowrap();
      await panel.click('#set-wrap');
      check('Wrap works as in the Sources tab', !first && (await nowrap()) && (await panel.evaluate(() => srcS.wrap === false)));
      await panel.click('#set-wrap');
      await panel.click('#set-back');
      // The worker that looks for colours ends with the file, and with the tab.
      await panel.evaluate(() => { const real = window.codeWork; window.ends = 0; window.codeWork = (...x) => { const stop = real(...x); return () => { window.ends++; stop(); }; }; window.realWork = real; });
      await openFile('a/<img src=x onerror=window.bad=1>449.js');
      await panel.click('#set-back');
      const closed = await panel.evaluate(() => window.ends);
      await openFile('a/<img src=x onerror=window.bad=1>449.js');
      await panel.evaluate(() => show('tokens'));
      const left = await panel.evaluate(() => { window.codeWork = window.realWork; return window.ends; });
      check('no work goes on for a file that is not shown any more', closed === 1 && left >= 2, closed + ' ' + left);
      await openSet(0);
      await panel.fill('#set-filter', 'nope');
      check('a filter that finds nothing says 0', (await words('#set-count')) === '0 of 451 files' && (await rows()).length === 0, await words('#set-count'));
      await openSet(1);
      const raw1 = await panel.evaluate(async () => { const r = await buildBundle([], [(await DFStore.rawItems()).find((i) => i.title === 'Damaged').id], {}); return r.files.map((f) => f.path); }).catch((e) => [e.message]);
      check('and is in a full export as it is', raw1.some((x) => /^workspace\/01-sources-damaged.*\.json$/.test(x)), raw1.join());
      check('a damaged set says why it cannot be opened', /This set cannot be opened: one of its files is not usable\./.test(await words('#view')) && !(await panel.$('#set-zip')), await words('#view'));
      await panel.evaluate(async () => { for (const it of await DFStore.rawItems()) await DFStore.deleteItem(it.id); await DFStore.deleteProject(DF.state.project); DF.state.project = null; });
      check('no page errors meanwhile', errors.length === 0, errors.join(' | '));
      await panel.close();
    }

    if (run('SourcesLoads')) {
      // Sources tab: two loads of a page, file by file.
      const site = `http://127.0.0.1:${fx.demo.port}/demo/`;
      const turn = (to) => fetch(site + 'loads/turn?' + to);
      await turn('a');
      const { panel, target, tabId, errors } = await openPanel(env, site + 'src/frame.html');
      await followFront(panel, tabId);
      await target.evaluate(() => navigator.serviceWorker.getRegistrations().then((all) => Promise.all(all.map((r) => r.unregister()))));
      await target.goto(site + 'loads');
      await panel.setViewportSize({ width: 380, height: 700 });
      const words = (sel, p = panel) => p.evaluate((x) => { const e = document.querySelector(x); return e && e.checkVisibility() ? e.innerText.replace(/\s*\n\s*/g, '|') : ''; }, sel);
      const press = (sel, p = panel) => p.evaluate((x) => { const e = document.querySelector(x); if (e && !e.disabled) e.click(); return !!e; }, sel);
      const list = (p = panel) => p.evaluate(() => [...document.querySelectorAll('#src-tree .src-row')].map((r) => r.getAttribute('aria-level') + ' ' + [...r.children].map((x) => x.textContent).filter(Boolean).join(' ')));
      // The list is there, and it is the one of the page that is complete.
      const on = (end, p = panel) => settled(p, async (e) => {
        const ready = () => srcS.scan && srcS.scan.page.endsWith(e) && srcS.scan.of === pageKey() && !navPending.size && document.querySelector('#src-tree .src-row') && !document.querySelector('#src-list .spin');
        return ready() && (await exec(() => performance.timeOrigin).catch(() => 0)) === docOrigin.get(DF.state.tabId) && ready();
      }, end, 10000);
      const said = () => words('#src-a-said');
      const keep = async () => { await press('#src-keep'); return settled(panel, () => srcS.a && srcS.a.state === 'done' && !srcS.reading, null, 10000); };
      const compare = async () => { await press('#src-compare'); return settled(panel, () => srcS.scan && srcS.scan.find && srcS.scan.find.a && srcS.scan.find.state === 'done', null, 10000); };
      const again = async (end = '/demo/loads') => {
        const of = await panel.evaluate(() => srcS.scan && srcS.scan.of);
        await target.reload();
        await settled(panel, (x) => pageKey() !== x, of, 10000);
        return on(end);
      };
      const offered = () => panel.evaluate(() => { const e = document.querySelector('#src-compare'); return !!e && e.checkVisibility() && !e.disabled; });
      const plain = async () => !(await words('#src-find-said')) && /^1 This page \d+ files/.test((await list())[0]) && !(await list()).some((r) => /^1 (Changed|Added|Unchanged)/.test(r));
      const text = (r) => (Array.isArray(r) ? r.join('\n') : String(r));
      const asked = [];
      const log = (r) => /^http/.test(r.url()) && asked.push(r.url().split('/demo/')[1]);
      panel.on('request', log);
      target.on('request', log);
      const count = () => panel.evaluate(() => {
        window.most = window.sent = window.alive = 0;
        window.stored = [];
        const Real = window.Worker;
        window.Worker = class extends Real {
          constructor(...a) { super(...a); this.out = 0; window.alive++; this.addEventListener('message', () => this.out--); }
          postMessage(m, t) { window.sent++; window.most = Math.max(window.most, ++this.out); if (window.broken) this.dispatchEvent(new Event('error')); else super.postMessage(m, t); }
          terminate() { if (!this.ended) window.alive--; this.ended = true; super.terminate(); }
        };
        chrome.storage.onChanged.addListener((x, area) => window.stored.push(area + ' ' + Object.keys(x)));
      });
      await count();

      // A is kept.
      await panel.evaluate(() => show('sources'));
      await on('/demo/loads');
      asked.length = 0;
      check('the Sources tab offers to keep this load as A, and nothing to compare yet', (await words('#src-keep')) === 'Keep this load as A' && !(await offered()) && !(await said()), (await words('#src-keep')) + '|' + (await said()));
      // That this is the tab that was open last is saved a little after it opens.
      await settled(panel, async () => ((await chrome.storage.local.get('settings')).settings || {}).lastTab === 'sources' && window.stored.length, null, 3000);
      await panel.waitForTimeout(100);
      await panel.evaluate(() => { window.stored = []; });
      const kept = await keep();
      const A = await said();
      check('A says what it is and what to do next', kept && /^A is this page as it was at \d\d:\d\d:\d\d: 22 files, [\d.]+ KB kept\. Now load the page again, then click Compare with A\./.test(A), A);
      check('a file that failed in A is named as failed, and one that was not followed as not kept', /\|1 file was not kept in A, so it cannot be compared: jump\.js \(redirect not followed .*\|1 file failed in A: late\.js \(HTTP 404\)\.$/.test(A), A);
      check('pictures were not downloaded for it, and every text file once', kept && !asked.some((x) => /png/.test(x)) && asked.filter((x) => /\.js/.test(x) && !/same|jump/.test(x)).sort().join() === [...new Set(asked)].filter((x) => /\.js/.test(x) && !/same|jump/.test(x)).sort().join() && new Set(asked).size === 13, asked.join());
      check('one file at a time goes to the worker', (await panel.evaluate(() => window.most + ' ' + window.sent)) === '1 15', await panel.evaluate(() => window.most + ' ' + window.sent));
      check('now there is something to compare with', await offered());
      await compare();
      check('without another load of the page it says that the list is the same', (await words('#src-find-notes')).includes('The page was not loaded again since A was kept, so the list of files is the same.') && (await words('#src-find-said')).startsWith('0 changed, 0 added, 0 removed, 19 unchanged, 1 failed, 2 not compared.'), (await words('#src-find-said')) + '|' + (await words('#src-find-notes')));
      check('and nothing was written to any storage meanwhile', kept && (await panel.evaluate(() => window.stored.length)) === 0, String(await panel.evaluate(() => window.stored)));
      await press('#src-find-back');

      // The page is another one now.
      await turn('b');
      await again();
      check('after the reload A is still there, and the files are listed as always', /^A is this page as it was at [\d:]+: 22 files, [\d.]+ KB kept\.\|/.test(await said()) && (await offered()) && (await plain()), (await said()) + '|' + (await list())[0]);
      asked.length = 0;
      const ok = await compare();
      const first = await list();
      const sum = await words('#src-find-said');
      check('the files are counted: changed, added, removed, unchanged, failed and not compared', ok && sum === '7 changed, 4 added, 5 removed, 5 unchanged, 3 failed, 2 not compared.', sum);
      check('with a group for each, and the unchanged ones closed', first.filter((r) => r[0] === '1').join() === '1 Changed 7 files,1 Added 4 files,1 Removed 5 files,1 Failed 3 files,1 Not compared 2 files,1 Unchanged 5 files' && !first.some((r) => /same\.js/.test(r)), text(first));
      await panel.evaluate(() => { for (const r of document.querySelectorAll('#src-tree [aria-expanded="false"]')) r.click(); });
      const rows = await list();
      const group = (name) => { const i = rows.findIndex((r) => r.startsWith('1 ' + name)); const n = rows.slice(i + 1).findIndex((r) => r[0] === '1'); return i < 0 ? [] : rows.slice(i + 1, n < 0 ? undefined : i + 1 + n).map((r) => r.slice(2)); };
      const is = (name, want) => { const got = group(name); return got.length === want.length && want.every((w) => got.some((g) => (w instanceof RegExp ? w.test(g) : w === g))); };
      check('changed are those whose content is another one', is('Changed', [/^loads [\d.,]+ K?B( → [\d.,]+ K?B|, other content)$/, 'edit.js 13 B, other content', 'app.1a2b.js → app.9f8e.js 6 B → 19 B', 'ver.js?v=1 → ver.js?v=2 12 B → 11 B', /^pic\.png \d+ B → \d+ B$/, /^logo\.1a2b3c4d\.png → logo\.9f8e7d6c\.png \d+ B, new name$/, 'Inline script 2 15 B, other content']), text(group('Changed')));
      check('a pair that is not clear is removed and added, and says why', is('Added', ['part.5e6f.js 7 B, not paired: more than one file fits', 'part.7a8b.js 7 B, not paired: more than one file fits', 'say.js?lang=bn 6 B, not paired: the same address with another query', 'new.js 6 B']) && is('Removed', ['part.1a2b.js 7 B, not paired: more than one file fits', 'part.3c4d.js 7 B, not paired: more than one file fits', 'say.js?lang=en 6 B, not paired: the same address with another query', 'old.js 22 B', /^gone\.png \d+ B$/]), text([...group('Added'), ...group('Removed')]));
      check('what does not load is failed, now or in A, and not removed', is('Failed', ['here.js now: HTTP 404', 'late.js A: HTTP 404', /^cut\.js now: .*(fetch|network)/i]), text(group('Failed')));
      check('a picture whose size is not known is not compared, nor a file that leads to another site', is('Not compared', ['away.png its size is not known', /^jump\.js not kept in A: redirect not followed/]), text(group('Not compared')));
      check('the same content under a new name is unchanged', is('Unchanged', [/^same\.js /, /^lib\.3c4d5e6f\.js → lib\.7a8b9c0d\.js /, /^same\.png /, /^Inline script 1 /, /^Inline style 1 /]), text(group('Unchanged')));
      check('the limits are said', (await words('#src-find-notes')).startsWith('The files were fetched again, so A and B are what the server gave at those two moments, not what the page got.|Pictures, fonts, sound, video and WebAssembly were not downloaded, only their address, size and status count.|A page can load more files after its list was read. Read again, under All files, reads the list anew.'), await words('#src-find-notes'));
      check('and that it is so: no picture was downloaded', ok && asked.length > 5 && !asked.some((x) => /png/.test(x)), asked.join());
      check('what A does not hold is not read now either', ok && !asked.some((x) => /jump/.test(x)), asked.join());
      check('it says which two loads these are', /^A of \d\d:\d\d:\d\d and this load, read at \d\d:\d\d:\d\d$/.test(await words('#src-class-of')), await words('#src-class-of'));
      check('there is nothing to save, search or filter in these rows', ok && !(await words('#src-find-md')) && !(await words('#src-filter')) && !(await words('#src-save-all')) && !(await words('#src-find-maps')) && !(await words('#src-find-more')));
      await panel.setViewportSize({ width: 247, height: 700 });
      const wide = await panel.evaluate(() => document.documentElement.scrollWidth);
      check('on the narrowest panel nothing sticks out', ok && wide <= 247, String(wide));
      await panel.setViewportSize({ width: 380, height: 700 });

      // A click opens the file.
      const open = async (label) => {
        await panel.evaluate((t) => { const r = [...document.querySelectorAll('.src-file')].find((x) => x.querySelector('.src-name').textContent === t); if (r) r.click(); }, label);
        await settled(panel, () => srcS.view && srcS.view.got && document.querySelector('.code-row'), null, 5000);
        return panel.evaluate(() => (srcS.view ? [...document.querySelectorAll('.code-row')].map((r) => r.children[1].textContent).join('') + '|' + document.querySelector('#src-open-facts').textContent : 'no file'));
      };
      const now = await open('edit.js');
      check('a click on a changed file opens it as it is now', now.startsWith('let edit = 2;|') && (await words('#src-back')) === '← Results', now);
      await press('#src-back');
      const old = await open('old.js');
      check('a removed file opens as A kept it, and says so', old.startsWith('let old = "only in A";|') && old.includes('This is the file as A kept it. The page does not name it any more.') && !(await words('#src-reload')), old);
      await press('#src-back');
      await panel.evaluate(() => { const r = [...document.querySelectorAll('.src-file')].find((x) => x.querySelector('.src-name').textContent === 'gone.png'); if (r) r.click(); });
      await settled(panel, () => srcS.view && srcS.view.got, null, 5000);
      const facts = await words('#src-open-facts');
      check('of a removed picture it says that only the address and the size were kept', /A kept only the address and the size of this file\. The page does not name it any more\./.test(facts) && !facts.includes('as A kept it'), facts);
      await press('#src-back');
      check('and back there are the same rows', ok && rows.length > 20 && (await list()).join() === rows.join(), text(await list()));
      await panel.evaluate(() => show('tokens'));
      await panel.evaluate(() => show('sources'));
      check('another DevForge tab and back keeps them', ok && rows.length > 20 && (await list()).join() === rows.join(), text(await list()));

      // Old results are not shown for another load.
      await panel.evaluate(() => {
        const real = window.scanSources;
        window.scanSources = async () => { window.meanwhile = document.querySelector('#src-class-of').checkVisibility() + ' ' + [...document.querySelectorAll('.src-row')].filter((r) => /^(Changed|Added)/.test(r.innerText.trim())).length; window.scanSources = real; return real(); };
      });
      await again();
      check('after another reload the comparison is gone at once', ok && (await panel.evaluate(() => window.meanwhile)) === 'false 0' && (await plain()), (await panel.evaluate(() => window.meanwhile)) + text(await list()));
      await compare();
      check('and can be made again with the same A', ok && (await words('#src-find-said')) === sum, await words('#src-find-said'));
      await panel.fill('#src-find', 'let');
      await panel.press('#src-find', 'Enter');
      await settled(panel, () => srcS.scan && srcS.scan.find && srcS.scan.find.query && srcS.scan.find.state === 'done', null, 8000);
      check('a search takes its place, with its own buttons', ok && !(await words('#src-class-of')) && !!(await words('#src-find-md')) && /results in/.test(await words('#src-find-said')), await words('#src-find-said'));
      await press('#src-find-back');

      // Another address, another tab, back again.
      await compare();
      await target.goto(site + 'loads-other');
      await on('/demo/loads-other');
      const HOST = `127.0.0.1:${fx.demo.port}/demo/loads`;
      check('at another address in the same tab there is no comparison, and it says why', ok && !(await offered()) && (await plain()) && (await said()) === 'A belongs to another address in this tab, ' + HOST + ', so it is not compared with this page. Keeping this load takes its place.', (await said()) + text(await list()));
      await target.goBack();
      await on('/demo/loads');
      check('back at the address of A it can be compared again', (await offered()) && (await compare()) && (await words('#src-find-said')) === sum, (await said()) + (await words('#src-find-said')));
      const other = await env.ctx.newPage();
      await other.goto(site.replace('127.0.0.1', 'example.com') + 'loads-other');
      await other.bringToFront();
      await on('/demo/loads-other');
      check('nor is there with another browser tab in front', ok && !(await offered()) && (await plain()) && (await said()) === 'A belongs to another tab, ' + HOST + ', so it is not compared with this page. Keeping this load takes its place.', (await said()) + text(await list()));
      await target.bringToFront();
      await on('/demo/loads');
      check('back in its tab A is there, and the rows of before are not', ok && (await offered()) && (await plain()), (await said()) + text(await list()));
      // A page that the browser kept whole: the same load comes back.
      await keep();
      const load = await panel.evaluate(() => srcS.scan.of);
      await target.evaluate((u) => { window.mark = 1; location.href = u; }, site + 'loads-other');
      await on('/demo/loads-other');
      await target.goBack();
      await on('/demo/loads');
      const same = (await target.evaluate(() => window.mark)) === 1;
      await compare();
      check('back and forward: it says whether the page was loaded again', ok && (await panel.evaluate(() => srcS.scan.of === srcS.a.of)) === same && (await words('#src-find-notes')).includes('The page was not loaded again') === same, same + ' ' + load + ' ' + (await words('#src-find-notes')));

      // A panel in another window has its own memory.
      const second = await env.ctx.newPage();
      await second.goto(panel.url());
      await followFront(second, tabId);
      await second.evaluate(() => show('sources'));
      await second.waitForTimeout(800);
      check('the panel of another window does not have this A', ok && (await second.evaluate(() => !srcS.a)) && !(await words('#src-compare', second)) && (await words('#src-keep', second)) === 'Keep this load as A');
      await second.close();
      await target.bringToFront();
      await on('/demo/loads');

      // What A could not hold.
      await turn('a');
      await target.goto(site + 'loads-held');
      await on('/demo/loads-held');
      await keep();
      check('a file whose text was cut in the list is not kept as if it were whole', /4 files, .*Inline script 1 \(over 2 MB, so only its start is known\)/.test(await said()), await said());
      await turn('b');
      await again('/demo/loads-held');
      // Looks how many workers run when the page is asked at the end.
      await panel.evaluate(() => { const real = window.exec; window.exec = (...x) => { if (String(x[0]).includes('timeOrigin')) window.atEnd = window.alive; return real(...x); }; });
      const gaps = await compare();
      check('the worker is ended as soon as the last file is compared', gaps && (await panel.evaluate(() => window.atEnd + ' ' + window.alive)) === '0 0', await panel.evaluate(() => window.atEnd + ' ' + window.alive));
      for (const [file, why] of [['Inline script 1', 'over 2 MB, so only its start is known'], ['jump.js', 'redirect not followed'], ['late.js', 'HTTP 404']]) {
        await panel.evaluate((t) => { const r = [...document.querySelectorAll('.src-file')].find((x) => x.querySelector('.src-name').textContent === t); if (r) r.click(); }, file);
        await settled(panel, () => srcS.view && !document.querySelector('#src-body .spin') && document.querySelector('#src-body').innerText, null, 5000);
        const why2 = await words('#src-body');
        check('a file that is gone and that A could not hold says why: ' + file, gaps && why2.startsWith('A does not hold this file: ' + why) && !(await words('#src-open-facts')), why2 + '|' + (await words('#src-open-facts')));
        await press('#src-back');
      }
      const added = async () => { await panel.evaluate(() => { const r = [...document.querySelectorAll('#src-tree .src-row')].find((x) => x.querySelector('.src-name').textContent === 'Added'); if (r && r.getAttribute('aria-expanded') === 'false') r.click(); }); return (await list()).filter((r) => r[0] === '2'); };
      const some = (await added()).filter((r) => /Inline style/.test(r)).length;
      await panel.evaluate(() => { const r = document.querySelector('#src-tree .src-more'); if (r) r.click(); });
      const every = (await added()).filter((r) => /Inline style/.test(r)).length;
      await compare();
      const fresh = (await added()).filter((r) => /Inline style/.test(r)).length;
      check('a second comparison starts with the first 200 files of a group again', some + ' ' + every + ' ' + fresh === '200 250 200', some + ' ' + every + ' ' + fresh);
      await target.goto(site + 'loads');
      await on('/demo/loads');

      // The limit.
      const MAX = await panel.evaluate(() => { if (typeof DFLoads === 'undefined') return 0; const was = DFLoads.MAX.bytes; DFLoads.MAX.bytes = 60; srcS.a = null; return was; });
      await keep();
      const less = await said();
      check('over the limit it says what was not kept', MAX === 50 * 1024 * 1024 && /\|\d+ files were not kept in A, so they cannot be compared: loads \(over 60 B together\), .* and \d+ more\./.test(less), less);
      const held = await panel.evaluate(() => (srcS.a ? srcS.a.list.reduce((n, e) => n + (e.bytes ? e.bytes.length : 0), 0) : -1));
      check('and holds no more than that', held > 0 && held <= 60, String(held));
      await again();
      await compare();
      const part = (await list()).find((r) => r.startsWith('1 Not compared')) || '';
      check('the comparison says so too, and calls none of them changed', /^1 Not compared (\d\d|[2-9]) files$/.test(part) && (await words('#src-find-notes')).includes('not kept in A, so they cannot be compared') && / 0 added, 0 removed,/.test(' ' + (await words('#src-find-said'))) && (await words('#src-find-said')).startsWith('0 changed'), part + '|' + (await words('#src-find-said')));
      await panel.evaluate((n) => { if (n) DFLoads.MAX.bytes = n; }, MAX);

      // While it reads.
      const reading = () => settled(panel, () => /^Reading [1-5] of 7 files for A\.$/.test((document.querySelector('#src-a-said') || {}).innerText), null, 5000);
      await panel.evaluate(() => {
        const real = window.scanSources;
        window.scanSources = async () => { window.scanSources = real; window.early = !srcS.scan && document.querySelector('#src-keep').disabled; return real(); };
      });
      await target.goto(site + 'loads-slow');
      await on('/demo/loads-slow');
      check('before there is a list, there is nothing to keep', (await panel.evaluate(() => window.early)) === true && (await panel.evaluate(() => !document.querySelector('#src-keep').disabled)), String(await panel.evaluate(() => window.early)));
      await target.evaluate(() => { location.reload(); });
      const loading = await settled(panel, () => navPending.size > 0, null, 3000);
      await press('#src-keep');
      check('a page that is still loading is not kept', loading && (await said()).endsWith('|The page is still loading. Click again when it is complete.') && (await panel.evaluate(() => !srcS.a || srcS.a.page.endsWith('/demo/loads'))), await said());
      await on('/demo/loads-slow');
      await panel.evaluate(() => { srcS.a = null; srcS.tellLoad(); });
      await press('#src-keep');
      const busy = await reading();
      check('while A is read it counts the files and can be stopped', busy && (await words('#src-keep')) === 'Stop' && !(await offered()), (await said()) + (await words('#src-keep')));
      await press('#src-keep');
      check('stopped, nothing of it is kept', busy && (await said()) === 'Stopped. Nothing was kept as A.' && (await panel.evaluate(() => !srcS.a)) && !(await offered()), await said());
      check('and no worker is left behind', busy && (await panel.evaluate(() => window.alive)) === 0, String(await panel.evaluate(() => window.alive)));
      await panel.dblclick('#src-keep', { position: { x: 8, y: 8 } });
      const twice = await reading();
      check('a double click starts it and does not stop it', twice && (await words('#src-keep')) === 'Stop', await said());
      await press('#src-keep');
      await press('#src-keep');
      await reading();
      await again('/demo/loads-slow');
      check('a reload meanwhile ends it, and no half A is left', busy && (await said()) === 'The page was loaded again before A was complete, so nothing was kept. Click Keep this load as A once more.' && (await panel.evaluate(() => !srcS.a)) && !(await offered()), await said());
      await again('/demo/loads-slow');
      check('that line goes with the next load', busy && !(await said()), await said());
      await press('#src-keep');
      await reading();
      await other.bringToFront();
      await on('/demo/loads-other');
      check('another tab in front ends it too', busy && (await said()) === 'Another page came to the front before A was complete, so nothing was kept.' && (await panel.evaluate(() => !srcS.a)), await said());
      await target.bringToFront();
      await on('/demo/loads-slow');
      await press('#src-keep');
      await reading();
      await panel.evaluate(() => show('tokens'));
      await settled(panel, () => srcS.a && srcS.a.state === 'done', null, 8000);
      await panel.evaluate(() => show('sources'));
      await on('/demo/loads-slow');
      check('another DevForge tab meanwhile does not stop it', busy && (await offered()) && /^A is this page as it was at [\d:]+: 7 files/.test(await said()), await said());
      await press('#src-compare');
      const half = await settled(panel, () => /^Comparing [1-5] of 7 files\.$/.test((document.querySelector('#src-find-said') || {}).innerText), null, 5000);
      check('while it compares it counts, can be stopped, and lists nothing yet', half && (await words('#src-find-more')) === 'Stop' && !(await list()).length, (await words('#src-find-said')) + text(await list()));
      check('meanwhile no other load can be kept, and no second comparison started', half && !(await offered()) && (await panel.evaluate(() => document.querySelector('#src-keep').disabled)));
      await press('#src-find-more');
      check('stopped, the files are listed again and it says so', half && (await plain()) && (await said()).endsWith('|The comparison was stopped.'), await said());
      await press('#src-compare');
      await settled(panel, () => /^Comparing [1-5]/.test((document.querySelector('#src-find-said') || {}).innerText), null, 5000);
      await again('/demo/loads-slow');
      await panel.waitForTimeout(600);
      check('a reload meanwhile ends the comparison, and A stays', half && (await plain()) && (await offered()) && (await said()).endsWith('|The page was loaded again before the comparison was complete.'), await said());
      const stored = JSON.stringify(await panel.evaluate(async () => [await chrome.storage.local.get(null), await chrome.storage.session.get(null), { ...localStorage }, (await indexedDB.databases()).map((d) => d.name), await caches.keys()]));
      check('nothing of it is stored', busy && !/slow-1|only in A|loads-slow/.test(stored), stored.slice(0, 300));

      // The older A stays until the new one is complete.
      const age = () => panel.evaluate(() => { if (srcS.a) { srcS.a.at = '01:02:03'; window.older = srcS.a; } });
      const stays = () => panel.evaluate(() => !!srcS.a && srcS.a === window.older && srcS.a.list.some((e) => e.bytes && e.bytes.length) && !srcS.reading && !window.alive);
      const newer = (whose = 'this page as it was at 01:02:03: 7 files, [\\d.]+ K?B kept\\.$') => settled(panel, (w) => new RegExp('^Reading [1-5] of 7 files for a new A\\.\\nUntil it is complete, A stays ' + w).test((document.querySelector('#src-a-said') || {}).innerText), whose, 5000);
      const ends = async (line) => { const got = await said(); return [(await stays()) && got.endsWith(line) && (await words('#src-keep')) === 'Keep this load as A', got]; };
      const start = async (whose) => { await press('#src-keep'); return newer(whose); };
      await age();
      await compare();
      const one = await start();
      check('while a new A is read, it says so and which A there is until then', one && (await words('#src-keep')) === 'Stop', await said());
      check('a comparison with the older one stays on show, and no other can be started', one && /^A of 01:02:03 and/.test(await words('#src-class-of')) && !!(await words('#src-compare')) && !(await offered()), (await words('#src-class-of')) + '|' + (await words('#src-compare')));
      await press('#src-keep');
      let [fine, line] = await ends('|Stopped. The A of 01:02:03 stays.');
      check('stopped, the older A is still there', one && fine && (await offered()), line);
      await press('#src-find-back');
      check('and can be compared with', one && (await compare()) && (await words('#src-find-said')) === '0 changed, 0 added, 0 removed, 7 unchanged.', await words('#src-find-said'));
      await press('#src-find-back');
      await start();
      await press('#src-keep');
      await again('/demo/loads-slow');
      check('the line of Stop goes with the next load', one && !(await said()).includes('Stopped'), await said());
      await panel.dblclick('#src-keep', { position: { x: 8, y: 8 } });
      const both = await newer();
      check('a double click reads a new one and leaves the older', both && (await panel.evaluate(() => srcS.a === window.older)), await said());
      await again('/demo/loads-slow');
      [fine, line] = await ends('|The page was loaded again before the new A was complete, so the A of 01:02:03 stays. Click Keep this load as A once more.');
      check('a reload ends only the new one', both && fine && (await offered()), line);
      const third = await start();
      await other.bringToFront();
      await on('/demo/loads-other');
      [fine, line] = await ends('|Another page came to the front before the new A was complete, so the A of 01:02:03 stays.');
      check('another tab in front ends only the new one', third && fine && line.startsWith('A belongs to another tab, '), line);
      // Of another tab.
      await other.goto(site.replace('127.0.0.1', 'example.com') + 'loads-slow');
      await on('/demo/loads-slow');
      const far = await start('that of another tab, 127\\.0\\.0\\.1:\\d+/demo/loads-slow, of 01:02:03\\.$');
      check('an older A of another tab is named with its address', far, await said());
      // Chrome gives the tab another id.
      const swapped = await panel.evaluate(() => {
        const own = DF.state.tabId;
        chrome.tabs.onReplaced.dispatch(own + 5000, own + 4000);
        if (!srcS.reading) return 'ended by another tab';
        chrome.tabs.onReplaced.dispatch(own + 1000, own);
        const words = srcS.loadSaid.text + (srcS.reading ? ' reading' : '');
        chrome.tabs.onReplaced.dispatch(own, own + 1000);
        return words;
      });
      check('a tab under another id ends only the new one', far && swapped === 'Chrome replaced the tab before the new A was complete, so the A of 01:02:03 stays.' && (await stays()), swapped);
      await target.bringToFront();
      await on('/demo/loads-slow');
      const held1 = await start();
      const follows = await panel.evaluate(() => {
        const own = srcS.a.tab;
        chrome.tabs.onReplaced.dispatch(own + 1000, own);
        const there = srcS.a && srcS.a.tab === own + 1000 && !srcS.reading;
        chrome.tabs.onReplaced.dispatch(own, own + 1000);
        return there && srcS.a.tab === own;
      });
      check('and the older A of that tab goes with the new id', held1 && follows && (await stays()), String(follows));
      // Closed tabs.
      const shut = await env.ctx.newPage();
      await shut.goto(site + 'loads-slow');
      await shut.bringToFront();
      await on('/demo/loads-slow');
      const away = await start('that of another tab, .*, of 01:02:03\\.$');
      await shut.close();
      await settled(panel, () => !srcS.reading, null, 3000);
      check('closing the tab that is read leaves the A of another tab', away && (await stays()), await said());
      const shut2 = await env.ctx.newPage();
      await shut2.goto(site + 'loads-slow');
      await shut2.bringToFront();
      await on('/demo/loads-slow');
      await keep();
      await age();
      const two = await start();
      await shut2.close();
      await settled(panel, () => !srcS.reading && !srcS.a, null, 3000);
      check('closing the tab of A drops both', two && (await panel.evaluate(() => !srcS.reading && !srcS.a && !window.alive)), await said());
      const shut3 = await env.ctx.newPage();
      await shut3.goto(site + 'loads-slow');
      await shut3.bringToFront();
      await on('/demo/loads-slow');
      await keep();
      await age();
      // Together they would be over it, and the older one is gone by then.
      await panel.evaluate(() => { window.max = DFLoads.MAX.bytes; DFLoads.MAX.bytes = srcS.a.size + 20; });
      await target.bringToFront();
      await on('/demo/loads-slow');
      const own = await start('that of another tab, .*, of 01:02:03\\.$');
      await shut3.close();
      await settled(panel, () => !srcS.a, null, 3000);
      check('closing the tab of an older A behind leaves the one that is read', own && (await panel.evaluate(() => !srcS.a && !!srcS.reading)) && /^Reading \d of 7 files for A\.$/.test(await said()), await said());
      await settled(panel, () => srcS.a && !srcS.reading, null, 8000);
      check('and it becomes A', own && (await panel.evaluate(() => !!srcS.a && srcS.a.list.filter((e) => e.bytes).length === 7)) && (await offered()), await said());
      check('with bytes of its own from there on', own && (await panel.evaluate(() => { DFLoads.MAX.bytes = window.max; const was = window.older.list.map((e) => e.bytes); return srcS.a.list.filter((e) => was.includes(e.bytes)).length; })) < 7);
      // The page is asked once more at the end.
      const ask = (now) => panel.evaluate((what) => { const real = window.exec; window.exec = async (...x) => { if (!String(x[0]).includes('timeOrigin') || !srcS.reading || srcS.reading.done < srcS.reading.all) return real(...x); window.exec = real; if (what === 'stop') document.querySelector('#src-keep').click(); return what === 'stop' ? real(...x) : 1; }; }, now);
      await age();
      await ask('load');
      await keep();
      [fine, line] = await ends('|The page was loaded again before the new A was complete, so the A of 01:02:03 stays. Click Keep this load as A once more.');
      check('a page that was loaded again at the very end is noticed', fine, line);
      await ask('stop');
      await keep();
      [fine, line] = await ends('|Stopped. The A of 01:02:03 stays.');
      check('Stop works until the very end', fine, line);
      await start();
      const gone = await panel.evaluate(() => { const { tab } = srcS.a; const was = !!srcS.reading; chrome.tabs.onRemoved.dispatch(tab, {}); return was + ' ' + !!srcS.a + ' ' + !!srcS.reading; });
      check('both go as soon as Chrome says that the tab is closed', gone === 'true false false', gone);

      // The new one takes its place, and what both have is in memory once.
      await turn('a');
      await target.goto(site + 'loads');
      await on('/demo/loads');
      await keep();
      await age();
      await panel.evaluate(() => { window.first = srcS.a; });
      await turn('b');
      await again();
      await compare();
      await keep();
      const swap = await panel.evaluate(() => {
        const was = new Map((window.older ? window.older.list : []).filter((e) => e.bytes).map((e) => [e.hash, e.bytes]));
        const held = srcS.a ? srcS.a.list.filter((e) => e.bytes) : [];
        const same = held.filter((e) => was.has(e.hash));
        return { other: srcS.a !== window.older && srcS.a.at !== '01:02:03', same: same.length, shared: same.filter((e) => was.get(e.hash) === e.bytes).length, size: srcS.a.size, sum: held.reduce((n, e) => n + e.bytes.length, 0), find: !!srcS.scan.find };
      });
      check('complete, it takes the place of the older one', swap.other && /^A is this page as it was at [\d:]+: 2\d files/.test(await said()), JSON.stringify(swap));
      check('with one copy of what did not change, and its own size', swap.same > 4 && swap.shared === swap.same && swap.size === swap.sum && swap.sum > 0, JSON.stringify(swap));
      check('the comparison with the older one goes', !swap.find && (await plain()), text(await list()));
      // Both count: one more of them than fits.
      await age();
      await turn('a');
      await again();
      const [room, tight] = await panel.evaluate(() => { const was = DFLoads.MAX.bytes; DFLoads.MAX.bytes = srcS.a.size + 200; return [was, DFLoads.MAX.bytes]; });
      await keep();
      [fine, line] = await ends(' KB together, so the older one stays. Click Keep this load as A once more to let it go first.');
      check('when both are over the limit together, the older one stays and it says what to do', fine && /\|The A of 01:02:03 and the new one are over [\d.]+ KB together/.test(line), line);
      // The same when a file that is not kept comes before the one that is too much.
      const order = await panel.evaluate(() => {
        const held = new Set(srcS.a.list.filter((e) => e.bytes).map((e) => e.hash));
        const list = DFLoads.list(srcS.scan.files).filter((e) => e.read);
        const first = new Map(window.first.list.map((e) => [e.url, e]));
        const fresh = list.map((e) => first.get(e.url)).map((e) => (e && e.bytes && !held.has(e.hash) ? e.len : 0));
        DFLoads.MAX.bytes = srcS.a.size + fresh.reduce((n, len) => n + len, 0) - 1;
        return [list.findIndex((e) => /jump/.test(e.name)), fresh.findLastIndex((len) => len)];
      });
      await again();
      await keep();
      [fine, line] = await ends(' KB together, so the older one stays. Click Keep this load as A once more to let it go first.');
      check('also when a file without bytes was read before that', fine && order[0] >= 0 && order[0] < order[1], order.join() + line);
      await panel.evaluate((n) => { DFLoads.MAX.bytes = n; }, tight);
      await again();
      check('that line goes with the next load', !(await said()).includes('together, so the older one stays'), await said());
      await keep();
      await keep();
      check('then the next click lets the older one go first', (await panel.evaluate(() => srcS.a && srcS.a !== window.older && srcS.a.list.filter((e) => e.why).length)) === 1, await said());
      await age();
      await again();
      await keep();
      const sum2 = await panel.evaluate(() => srcS.a !== window.older && srcS.a.size * 2 > DFLoads.MAX.bytes);
      check('what both have counts once', sum2, await said());
      // That click was offered for that load only.
      await turn('b');
      await age();
      await again();
      await keep();
      await again();
      await press('#src-keep');
      const offeredOnce = await panel.evaluate(() => srcS.a === window.older);
      await settled(panel, () => !srcS.reading, null, 5000);
      check('after a reload the older one is not let go at once', offeredOnce && (await stays()), await said());
      await panel.evaluate((n) => { DFLoads.MAX.bytes = n; }, room);
      await turn('b');
      await target.goto(site + 'loads-slow');
      await on('/demo/loads-slow');
      await keep();
      await other.goto(site.replace('127.0.0.1', 'example.com') + 'loads-other');

      // A goes with its tab, and with the panel.
      await other.bringToFront();
      await on('/demo/loads-other');
      // Chrome can give a tab another id.
      const ids = await panel.evaluate(() => {
        if (!srcS.a) return '';
        const { tab } = srcS.a;
        chrome.tabs.onReplaced.dispatch(tab + 1000, tab);
        const then = srcS.a.tab - tab;
        chrome.tabs.onReplaced.dispatch(tab, tab + 1000);
        return then + ' ' + (srcS.a.tab - tab);
      });
      check('A follows its tab when Chrome replaces it', ids === '1000 0', ids);
      const was = await panel.evaluate(() => !!srcS.a);
      await target.close();
      await settled(panel, () => !srcS.a, null, 3000);
      check('A goes when its tab is closed', was && (await panel.evaluate(() => !srcS.a)) && !(await said()), await said());
      // A frame that is another one since the list was read.
      await other.evaluate(() => { const f = document.createElement('iframe'); f.srcdoc = '<script>let one = 1;</script>'; document.body.append(f); return new Promise((r) => (f.onload = r)); });
      await press('#src-read');
      await settled(panel, () => srcS.scan.files.some((f) => f.inline), null, 5000);
      await other.evaluate(() => { document.querySelector('iframe').contentDocument.querySelector('script').textContent = 'let another = 1;'; });
      await keep();
      check('code of a frame that changed meanwhile is not kept, and not called failed', /\|1 file was not kept in A, so it cannot be compared: Inline script 1 \(The frame changed [^|]*$/.test(await said()), await said());
      await panel.evaluate(() => { window.broken = true; });
      await keep();
      check('when the worker breaks, it says so and does not wait', /\|3 files were not kept in A, .*same\.js \(its content could not be checked\)/.test(await said()), await said());
      await panel.evaluate(() => { window.broken = false; });
      await keep();
      const had = await panel.evaluate(() => !!srcS.a && srcS.a.state === 'done');
      const otherId = await panel.evaluate(() => DF.state.tabId);
      await panel.reload();
      await followFront(panel, otherId);
      await panel.evaluate(() => show('sources'));
      await panel.waitForTimeout(800);
      check('and when the panel is closed and opened again', had && (await panel.evaluate(() => !srcS.a)) && !(await words('#src-compare')) && !(await said()), await said());
      check('no page errors', errors.length === 0, errors.join(' | '));
      await turn('a');
      await other.close();
      await panel.close();
    }
    if (run('SourcesLines')) {
      // Sources tab: a changed file line by line.
      const site = `http://127.0.0.1:${fx.demo.port}/demo/`;
      const turn = (to) => fetch(site + 'loads/turn?' + to);
      await turn('a');
      const { panel, target, tabId, errors } = await openPanel(env, site + 'src/frame.html');
      await followFront(panel, tabId);
      await target.evaluate(() => navigator.serviceWorker.getRegistrations().then((all) => Promise.all(all.map((r) => r.unregister()))));
      await target.goto(site + 'lines');
      await panel.setViewportSize({ width: 380, height: 700 });
      const words = (sel) => panel.evaluate((x) => { const e = document.querySelector(x); return e && e.checkVisibility() ? e.innerText.replace(/\s*\n\s*/g, '|') : ''; }, sel);
      const press = (sel) => panel.evaluate((x) => { const e = document.querySelector(x); if (e && !e.disabled) e.click(); return !!e; }, sel);
      const on = () => settled(panel, async () => {
        const ready = () => srcS.scan && srcS.scan.page.endsWith('/demo/lines') && srcS.scan.of === pageKey() && !navPending.size && document.querySelector('#src-tree .src-row') && !document.querySelector('#src-list .spin');
        return ready() && (await exec(() => performance.timeOrigin).catch(() => 0)) === docOrigin.get(DF.state.tabId) && ready();
      }, null, 10000);
      const again = async () => {
        const of = await panel.evaluate(() => srcS.scan && srcS.scan.of);
        await target.reload();
        await settled(panel, (x) => pageKey() !== x, of, 10000);
        return on();
      };
      const keep = async () => { await press('#src-keep'); return settled(panel, () => srcS.a && srcS.a.state === 'done' && !srcS.reading, null, 10000); };
      const compare = async () => { await press('#src-compare'); return settled(panel, () => srcS.scan && srcS.scan.find && srcS.scan.find.a && srcS.scan.find.state === 'done', null, 10000); };
      await panel.evaluate(() => {
        window.alive = window.diffs = 0;
        window.stored = [];
        const Real = window.Worker;
        window.Worker = class extends Real {
          constructor(...a) { super(...a); this.diff = String(a[0]).includes('diff'); this.load = String(a[0]).includes('loadworker'); window.alive++; if (this.diff) window.diffs++; if (this.diff) this.addEventListener('message', (e) => { if (!window.half || e.data.found) return; e.stopImmediatePropagation(); if (window.half === 'failed') this.onmessage({ data: { failed: true } }); }); }
          postMessage(m, t) { if ((this.diff && window.broken) || (this.load && window.unhashed)) this.dispatchEvent(new Event('error')); else if (!this.diff || !window.mute) super.postMessage(m, t); }
          terminate() { if (!this.ended) window.alive--; this.ended = true; super.terminate(); }
        };
        chrome.storage.onChanged.addListener((x, area) => window.stored.push(area + ' ' + Object.keys(x)));
      });
      const asked = [];
      const log = (r) => /^http/.test(r.url()) && asked.push(r.url().split('/demo/')[1]);
      panel.on('request', log);
      target.on('request', log);
      await panel.evaluate(() => show('sources'));
      await on();
      await keep();
      await turn('b');
      await again();
      const ok = await compare();
      await panel.evaluate(() => { for (const r of document.querySelectorAll('#src-tree [aria-expanded="false"]')) r.click(); });
      const open = async (label) => {
        await press('#src-back');
        await panel.evaluate((t) => { const r = [...document.querySelectorAll('.src-file')].find((x) => x.querySelector('.src-name').textContent === t); if (r) r.click(); }, label);
        await settled(panel, () => srcS.view && !document.querySelector('#src-body .spin') && document.querySelector('#src-body').innerText, null, 8000);
        await panel.waitForTimeout(50);
      };
      const done = () => settled(panel, () => srcS.view && srcS.view.changes && srcS.view.changes.said && !document.querySelector('#src-body .spin') && (!srcS.view.changes.text || !document.querySelector('#src-diff-save:disabled')), null, 15000);
      const changes = async (label) => { await open(label); await press('#src-diff'); const r = await done(); return r; };
      const rows = () => panel.evaluate(() => [...document.querySelectorAll('.code-row')].map((r) => r.children[0].textContent + '|' + r.children[1].textContent + '|' + [...r.classList].filter((c) => /add|del|head/.test(c))));
      const card = () => words('#src-body .card');

      await open('edit.js');
      check('a changed file offers its changes', ok && (await words('#src-diff')) === 'Show changes' && !(await words('#src-diff-no')) && !(await words('#src-diff-save')), (await words('#src-diff')) + (await words('#src-diff-no')));
      await panel.waitForTimeout(300);
      asked.length = 0;
      await press('#src-diff');
      const first = await done();
      const edit = await rows();
      check('they are the lines that are gone and new, with three lines around them and the number of each', first && edit.join('\n') === ['|@@ -2,7 +2,7 @@|code-head', '2| let n2 = 1;|', '3| let n3 = 2;|', '4| let n4 = 3;|', '5|-let n5 = 4;|code-del', '5|+let n5 = "five";|code-add', '6| let n6 = 5;|', '7| let n7 = 6;|', '8| let n8 = 7;|', '|@@ -22,9 +22,9 @@|code-head', '22| let n22 = 21;|', '23| let n23 = 22;|', '24| let n24 = 23;|', '25|-let n25 = 24;|code-del', '25| let n26 = 25;|', '26| let n27 = 26;|', '27| let n28 = 27;|', '28|+let more = 1;|code-add', '29| let n29 = 28;|', '30| let n30 = 29;|'].join('\n'), edit.join('\n'));
      check('with how many, which two loads, and what the signs mean', /^Changes from A, kept at \d\d:\d\d:\d\d, to this load: 2 lines added, 2 lines removed, in 3 places\.\|Lines that start with - are only in A, lines that start with \+ only in this load\.$/.test(await words('#src-open-facts')), await words('#src-open-facts'));
      check('the file was read again for it, and A was not', first && asked.filter((x) => x === 'lines/edit.js').length === 1 && asked.length === 1, asked.join());
      check('what belongs to the file itself is out of the way', (await words('#src-diff')) === 'Show the file' && !(await words('#src-save')) && !(await words('#src-save-pretty')) && !(await words('#src-pretty-label')) && (await words('#src-copy')) === 'Copy changes' && !!(await words('#src-diff-save')), await words('#src-file-bar'));
      await panel.fill('#src-seek', 'five');
      await settled(panel, () => document.querySelector('#src-seek-said').textContent, null, 3000);
      check('Find in this file looks in the changes', (await words('#src-seek-said')) === '1 of 1', await words('#src-seek-said'));
      await panel.fill('#src-seek', '');
      const look = await panel.evaluate(() => ['add', 'del'].map((c) => { const e = document.querySelector('.code-' + c + ' .code-text'); return e && getComputedStyle(e).backgroundColor; }));
      check('new and gone lines have a colour each', !!look[0] && !!look[1] && look[0] !== look[1] && !look.includes('rgba(0, 0, 0, 0)'), look.join());
      await panel.setViewportSize({ width: 247, height: 700 });
      const wide = await panel.evaluate(() => document.documentElement.scrollWidth);
      check('on the narrowest panel nothing sticks out', first && wide <= 247, String(wide));
      await panel.setViewportSize({ width: 380, height: 700 });
      await panel.evaluate(() => show('tokens'));
      await panel.evaluate(() => show('sources'));
      await settled(panel, () => document.querySelector('.code-row'), null, 3000);
      check('another DevForge tab and back keeps them', first && (await rows()).join() === edit.join(), (await rows()).join());
      await press('#src-diff');
      await settled(panel, () => document.querySelector('.code-row'), null, 3000);
      check('and back to the file as it is now', first && (await rows())[0] === '1|let n1 = 0;|' && (await words('#src-diff')) === 'Show changes' && !!(await words('#src-save')) && (await words('#src-copy')) === 'Copy file', (await rows())[0]);
      await panel.dblclick('#src-diff');
      check('a double click shows them and does not go back at once', (await done()) && (await words('#src-diff')) === 'Show the file', await words('#src-diff'));
      await press('#src-reload');
      check('Read again compares again', first && (await done()) && (await rows()).join() === edit.join(), (await rows()).join());

      await panel.evaluate(() => { window.rowsMax = DFCode.MAX.rows; DFCode.MAX.rows = 12; });
      await changes('edit.js');
      check('too many rows for the browser: it says that the file has all of them', /\|Only the first [\d,]+ rows are shown\. Save changes has all of them\.$/.test(await words('#src-open-facts')) && (await rows()).length <= 12, await words('#src-open-facts'));
      await panel.evaluate(() => { DFCode.MAX.rows = window.rowsMax; });
      await changes('far.js');
      const room = await panel.evaluate(() => document.querySelector('#src-code').style.getPropertyValue('--digits'));
      check('there is room for the numbers of the file', room === '4' && (await rows()).some((r) => r.startsWith('1101|+')), room);
      await press('#src-diff');
      const top = () => panel.evaluate(() => srcS.view.at);
      await panel.evaluate(() => { document.querySelector('#src-code').scrollTop = 9000; });
      await settled(panel, () => srcS.view.at > 1000, null, 3000);
      const place = await top();
      await press('#src-diff');
      await done();
      const start = await top();
      await press('#src-reload');
      await done();
      await press('#src-diff');
      await panel.waitForTimeout(100);
      check('the file comes back at the place where it was left', place > 1000 && start === 0 && Math.abs((await top()) - place) < 40, [place, start, await top()].join());
      await changes('min.js');
      const min = await rows();
      check('minified code is pretty-printed first, and it says so', min.filter((r) => /code-(add|del)/.test(r)).map((r) => r.split('|')[1]).join() === '-  return a + b + 150,+  return a * b + 150' && (await words('#src-open-facts')).includes('|Both were pretty-printed first, so the line numbers are not those of the files.'), min.join('\n') + (await words('#src-open-facts')));
      await changes('odd.js');
      check('when that would change the code, they are compared as they came', (await rows()).length >= 3 && (await words('#src-open-facts')).endsWith('|They cannot be pretty-printed without changing their code, so they are compared as they came.'), await words('#src-open-facts'));
      await changes('half.js');
      check('nor when only one of the two can be', (await rows()).some((r) => r.includes('-let s=1;g();')) && /cannot be pretty-printed/.test(await words('#src-open-facts')), (await rows()).join('\n').slice(0, 300) + (await words('#src-open-facts')));
      for (const file of ['small.js', 'large.js']) {
        await changes(file);
        const got = (await rows()).map((r) => r.split('|')[1]);
        check('one of the two is minified: both are pretty-printed, ' + file, got.includes('   return a + 2'.replace(/^ /, '-')) && got.includes('+  return a * 2') && /Both were pretty-printed first/.test(await words('#src-open-facts')), got.slice(0, 9).join('\n'));
      }
      for (const file of ['list.txt', 'tint.scss']) {
        await changes(file);
        check('a long line of what is never pretty-printed is as it came, and nothing is said about it: ' + file, (await rows()).filter((r) => /^1\|[-+]/.test(r)).length === 2 && !/pretty/.test(await words('#src-open-facts')), (await rows()).join('\n').slice(0, 300) + (await words('#src-open-facts')));
      }
      await changes('Inline script 1');
      check('inline code has changes too', (await rows()).map((r) => r.split('|')[1]).slice(0, 4).join() === '@@ -1 +1 @@,-let inline = 1;,\\ No newline at end of file,+let inline = 2;', (await rows()).join());
      const HASH = '\\|A, kept at [\\d:]+: [\\d.,]+ K?B, SHA-256 [0-9a-f]{64}\\|Now: [\\d.,]+ K?B, SHA-256 [0-9a-f]{64}$';
      for (const [file, what, line] of [
        ['space.js', 'the same after pretty-printing', 'After pretty-printing the two are the same: only white space outside of strings is different\\.'],
        ['ends.js', 'only the line ends', 'Every line is the same\\. Only the line ends or the encoding are different\\.'],
        ['big.js', 'over the line limit', 'This file is too big to compare line by line: it has 200,001 lines in A and 200,005 lines now, and the limit is 200,000\\.'],
        ['bin.js', 'not text', 'This file cannot be compared line by line: it is not text\\.'],
        ['nul.js', 'not text any more', 'This file cannot be compared line by line: it is not text\\.'],
        ['text.js', 'not text in A', 'This file cannot be compared line by line: it is not text\\.'],
      ]) {
        await changes(file);
        check('it says so, with both sizes and hashes: ' + what, new RegExp('^' + line + HASH).test(await card()) && !(await rows()).length && !(await words('#src-diff-save')) && !(await words('#src-copy')) && !(await words('#src-seek-bar')), await card());
      }
      for (const [file, why] of [['pic.png', 'it is not text.'], ['jump.js', 'A does not hold it (redirect not followed'], ['late.js', 'A could not load it (HTTP 404).'], ['here.js', 'it did not load for the comparison (HTTP 404).']]) {
        await open(file);
        check('no changes are offered, and it says why: ' + file, (await words('#src-diff-no')).startsWith('This file cannot be compared line by line: ' + why) && !(await words('#src-diff')), (await words('#src-diff-no')) + (await words('#src-diff')));
      }
      for (const file of ['same.js', 'new.js', 'old.js']) {
        await open(file);
        check('and nothing is said where there is nothing to compare: ' + file, (await words('#src-open-name')) === file && !(await words('#src-diff-no')) && !(await words('#src-diff')));
      }

      // The export, with a value that looks like a secret next to the change.
      await open('key.js');
      // A secret marked from the notes has no place among the changes.
      await settled(panel, () => document.querySelector('#src-notes-secrets button'), null, 5000);
      await panel.evaluate(() => { const b = document.querySelector('#src-notes-secrets button'); if (b) b.click(); });
      const marks = () => panel.evaluate(() => document.querySelectorAll('.code-spot').length);
      const pointed = await marks();
      await press('#src-diff');
      await done();
      const among = await marks();
      await press('#src-diff');
      await settled(panel, () => srcS.view && !srcS.view.changes && document.querySelector('.code-row'), null, 5000);
      check('a place marked from the notes is not marked among the changes', pointed === 1 && among === 0, pointed + ' ' + among);
      const noted = await settled(panel, () => { const e = document.querySelector('#src-notes'); return e && e.checkVisibility(); }, null, 4000);
      await changes('key.js');
      await panel.evaluate(() => srcS.tell());
      await panel.waitForTimeout(200);
      check('the notes on the file are not over its changes', noted && !(await words('#src-notes')), noted + (await words('#src-notes')));
      const KEY = 'sk_' + 'live_4eC39HqLyjWDarjtT1zdp7dc';
      const save = async (button, choice) => {
        const got = panel.waitForEvent('download', { timeout: 4000 }).catch(() => null);
        await press(button);
        const asks = await settled(panel, () => document.querySelector('.guard-dialog'), null, 4000);
        const list = await words('.guard-list');
        await press(choice);
        const file = choice === '#guard-cancel' ? null : await got;
        return { asks, list, name: file && file.suggestedFilename(), text: file ? require('node:fs').readFileSync(await file.path(), 'utf8') : '' };
      };
      const masked = await save('#src-diff-save', '#guard-mask');
      check('Save changes asks what to do with a value that looks like a secret', masked.asks && /line \d/i.test(masked.list) && !masked.list.includes(KEY), masked.list);
      check('masked, it is not in the file, and the file has the changes', masked.name === 'key.js.diff' && !masked.text.includes(KEY) && /^ let key = "\[REDACTED:[\w-]+\]";$/m.test(masked.text) && masked.text.includes('--- key.js\n+++ key.js\n@@ -1,2 +1,2 @@\n-let a = 1;\n+let a = 2;\n') && masked.text.startsWith('Changes of ' + site + 'lines/key.js\nA was kept at ') && /Secrets check: 1 value that looks like a secret was replaced/.test(masked.text), masked.name + masked.text);
      const kept = await save('#src-diff-save', '#guard-keep');
      check('kept, it is there with a warning', kept.text.includes(KEY) && /Secrets check: 1 value that looks like a secret is still in this file\. Treat it as sensitive\./.test(kept.text), kept.text);
      const none = await save('#src-diff-save', '#guard-cancel');
      check('cancelled, nothing is saved', none.asks && !none.name, String(none.name));
      await changes('keys.js');
      const both = await save('#src-diff-save', '#guard-mask');
      check('a secret that is gone is listed with the file of A, one that is new with the file of now', both.asks && both.list === 'Stripe live secret key · keys.js (A) · line 1|AWS access key ID · keys.js · line 2' && !/live_|AKI/.test(both.text + both.list), both.list + both.text);
      // Only lines from the middle of this key are in the changes, and they look like nothing by themselves.
      await changes('pem.js');
      const inside = await rows();
      const pem = await save('#src-diff-save', '#guard-mask');
      check('lines out of the middle of a private key are masked too', inside.filter((r) => r.includes('MIIEvQ')).length === 8 && !inside.some((r) => /BEGIN|END/.test(r)) && pem.asks && !pem.text.includes('MIIEvQ') && (pem.text.match(/^[ +-]\[REDACTED:private-key-block\]$/gm) || []).length === 8 && /line 9\b/.test(pem.list), pem.list + pem.text + inside.join('\n'));
      await panel.evaluate(() => { window.copied = []; window.copy = async (t) => window.copied.push(t); });
      await press('#src-copy');
      const asks = await settled(panel, () => document.querySelector('.guard-dialog'), null, 4000);
      await press('#guard-mask');
      await settled(panel, () => window.copied.length, null, 3000);
      const copied = await panel.evaluate(() => window.copied.join());
      check('Copy changes asks too', asks && /^-\[REDACTED:private-key-block\]$/m.test(copied) && !copied.includes('MIIEvQ'), copied);

      // Other answers of the server since the comparison.
      await changes('moved.js');
      const two = await rows();
      await turn('c');
      await press('#src-reload');
      await done();
      check('Read again shows what the server has now', two.some((r) => r.includes('+let moved = 2;')) && (await rows()).some((r) => r.includes('+let moved = 3;')), (await rows()).join());
      await changes('moved.js');
      check('a file that is another one again is said to be so', (await rows()).some((r) => r.includes('+let moved = 3;')) && /\|The server sent another file just now than for the comparison at [\d:]+\. This is A next to the file of now\.$/.test(await words('#src-open-facts')), await words('#src-open-facts'));
      const late = await save('#src-diff-save', '#guard-keep');
      const times = await panel.evaluate(() => [srcS.view.pair.was, srcS.view.pair.now]);
      const head = /^A was kept at ([\d:]{8}), the other one read at ([\d:]{8})\.$/m.exec(late.text) || [];
      check('the saved changes have the time of the file that is in them', !late.asks && head[1] === times[0] && !!head[2] && head[2] !== times[1], head[0] + ' ' + times);
      await changes('back.js');
      check('and one that is that of A again', /^The server sent the file of A again just now, so there is no difference any more\.\|.*\|For the comparison at [\d:]+ it sent another one\.$/.test(await card()), await card());
      await open('edit.js');
      await open('gone.js');
      await press('#src-diff');
      await settled(panel, () => srcS.view && srcS.view.changes && srcS.view.changes.said, null, 5000);
      check('one that does not load any more', (await card()).startsWith('The file could not be read again: HTTP 404'), await card());

      await open('edit.js');
      await open('away.js');
      await press('#src-diff');
      await settled(panel, () => srcS.view && srcS.view.changes && srcS.view.changes.said, null, 5000);
      check('one that leads somewhere else now', (await card()).startsWith('The file could not be read again: redirect not followed'), await card());
      await panel.evaluate(() => { window.unhashed = true; });
      await changes('edit.js');
      check('and one whose content could not be checked', (await card()) === 'The file could not be read again: its content could not be checked.', await card());
      await panel.evaluate(() => { window.unhashed = false; });

      // The worker: too slow, broken, not needed any more.
      await panel.evaluate(() => { window.mute = true; window.realTimeout = window.setTimeout; window.setTimeout = (f, ms, ...x) => window.realTimeout(f, ms === 60000 ? 50 : ms, ...x); });
      await changes('edit.js');
      check('when it takes too long, it is stopped and says so', (await card()).startsWith('Comparing this file line by line took too long, so it was stopped.|A, kept at') && (await panel.evaluate(() => window.alive)) === 0, await card());
      // The lines come first, the search for secrets in them after that.
      await panel.evaluate(() => { window.mute = false; window.half = true; window.setTimeout = (f, ms, ...x) => window.realTimeout(f, ms === 60000 ? 900 : ms, ...x); });
      await open('edit.js');
      await press('#src-diff');
      const early = await settled(panel, () => (window.line = document.querySelector('.code-add')) && document.querySelector('#src-diff-save:disabled') && document.querySelector('#src-copy:disabled'), null, 800);
      await done();
      await press('#src-diff-save');
      await settled(panel, () => document.querySelector('#src-file-said').textContent, null, 3000);
      check('the lines are not drawn once more when that check ends', await panel.evaluate(() => window.line.isConnected));
      check('without the Secrets check nothing can be saved or copied', early && (await words('#src-file-said')) === 'The Secrets check of these changes could not be completed, so nothing was saved or copied.' && (await rows()).length === edit.length, early + (await words('#src-file-said')));
      await panel.evaluate(() => show('tokens'));
      await panel.evaluate(() => show('sources'));
      await settled(panel, () => document.querySelector('.code-row'), null, 3000);
      check('and the lines and what is said about them stay', (await rows()).length === edit.length && /^Changes from A, kept at/.test(await words('#src-open-facts')), await words('#src-open-facts'));
      await panel.evaluate(() => { window.half = 'failed'; });
      await changes('edit.js');
      await press('#src-diff-save');
      await settled(panel, () => document.querySelector('#src-file-said').textContent, null, 3000);
      check('nor when that check breaks', (await words('#src-file-said')).startsWith('The Secrets check of these changes could not be completed') && (await rows()).length === edit.length, await words('#src-file-said'));
      await panel.evaluate(() => { window.half = false; window.mute = true; window.setTimeout = window.realTimeout; });
      await open('edit.js');
      await press('#src-diff');
      const waits = await settled(panel, () => window.alive === 1 && document.querySelector('#src-body .spin'), null, 4000);
      await press('#src-reload');
      await panel.waitForTimeout(500);
      check('comparing once more ends the work before', waits && (await panel.evaluate(() => window.alive)) === 1, String(await panel.evaluate(() => window.alive)));
      await press('#src-back');
      check('going back ends the work', waits && (await panel.evaluate(() => window.alive)) === 0, waits + ' ' + (await panel.evaluate(() => window.alive)));
      await panel.evaluate(() => { window.mute = false; window.broken = true; });
      await changes('edit.js');
      check('a worker that breaks is said, too', (await card()).startsWith('This file could not be compared line by line.|A, kept at'), await card());
      await panel.evaluate(() => { window.broken = false; });
      await open('slow.js');
      await press('#src-diff');
      await press('#src-back');
      await open('edit.js');
      await panel.waitForTimeout(1500);
      check('an answer that comes for a file that is closed changes nothing', (await rows())[0] === '1|let n1 = 0;|' && (await panel.evaluate(() => !srcS.view.changes && !window.alive)), (await rows())[0]);
      // Asked for while the file itself is still being read.
      await press('#src-back');
      await panel.evaluate(() => [...document.querySelectorAll('.src-file')].find((x) => x.querySelector('.src-name').textContent === 'slow.js').click());
      await panel.waitForTimeout(300);
      await press('#src-diff');
      check('the file that is still being read does not come in between', (await done()) && (await rows()).some((r) => r.includes('+let slow = true;')), (await rows()).join());
      asked.length = 0;
      await panel.evaluate(() => show('tokens'));
      await panel.evaluate(() => show('sources'));
      await panel.waitForTimeout(200);
      check('nor is it read behind the changes', !asked.length && (await rows()).some((r) => r.includes('+let slow = true;')), asked.join());
      await press('#src-diff');
      await settled(panel, () => document.querySelector('.code-row'), null, 4000);
      check('but when it is to be shown', (await rows()).map((r) => r.slice(0, 20)).join() === '1|let slow = true;|,2||', (await rows()).join());
      for (const file of ['slow.js', 'late404.js']) {
        await open(file);
        const made = await panel.evaluate(() => window.diffs);
        await press('#src-diff');
        await press('#src-diff');
        await panel.waitForTimeout(1500);
        check('nor one that comes when its file is on show again: ' + file, (await words('#src-diff')) === 'Show changes' && !errors.length && (await panel.evaluate(() => window.diffs)) === made, (await words('#src-diff')) + errors.join());
      }
      await open('slow.js');
      await press('#src-diff');
      await panel.evaluate(() => show('tokens'));
      await panel.waitForTimeout(1500);
      await panel.evaluate(() => show('sources'));
      check('another DevForge tab while it compares: it starts again', (await done()) && (await rows()).some((r) => r.includes('+let slow = true;')), (await rows()).join());

      // Another load of the page: the comparison is over, the file stays.
      await changes('edit.js');
      await panel.evaluate(() => { window.scan = srcS.scan; pageTurned(); });
      await settled(panel, () => srcS.scan !== window.scan, null, 5000);
      check('a new list of the same load leaves them there', (await rows()).length === edit.length && (await words('#src-diff')) === 'Show the file', (await rows()).length + (await words('#src-diff')));
      await again();
      await settled(panel, () => srcS.view && srcS.view.got && document.querySelector('.code-row'), null, 5000);
      check('after a reload the file is there, without the changes', (await rows())[0] === '1|let n1 = 0;|' && !(await words('#src-diff')) && !(await words('#src-diff-no')), (await rows())[0] + (await words('#src-diff')));
      const stored = JSON.stringify(await panel.evaluate(async () => [await chrome.storage.local.get(null), await chrome.storage.session.get(null), { ...localStorage }, await caches.keys()]));
      check('nothing of it is stored', ok && !/let n\d|demo\/lines/.test(stored), stored.slice(0, 300));
      check('no page errors', errors.length === 0, errors.join(' | '));
      await turn('a');
      await target.close();
      await panel.close();
    }
    if (run('SourcesPretty')) {
      // Sources tab: colours and pretty print of the open file.
      const base = `http://127.0.0.1:${fx.demo.port}/demo/`;
      const { panel, target, tabId, errors } = await openPanel(env, base + 'src/frame.html');
      await followFront(panel, tabId);
      await target.evaluate(() => navigator.serviceWorker.getRegistrations().then((all) => Promise.all(all.map((r) => r.unregister()))));
      await target.goto(base + 'viewer');
      await target.waitForFunction(() => window.ready === true);
      await panel.setViewportSize({ width: 380, height: 700 });
      const { wait } = sourceRows(panel);
      const asked = [];
      const log = (r) => /^http/.test(r.url()) && asked.push(r.url().replace(/^http:\/\/|:\d+/g, ''));
      target.on('request', log);
      panel.on('request', log);
      // Every worker is counted, and whether it was ended. Those for the notes on a file are counted apart.
      const watch = (p) => p.evaluate(() => {
        window.refused = [];
        document.addEventListener('securitypolicyviolation', (e) => window.refused.push(e.violatedDirective));
        const Real = window.Worker;
        window.made = [];
        window.noted = [];
        window.Worker = class extends Real {
          constructor(...a) { super(...a); (String(a[0]).endsWith('/noteworker.mjs') ? window.noted : window.made).push(this); }
          terminate() { this.over = true; super.terminate(); }
        };
      });
      await watch(panel);
      const workers = () => panel.evaluate(() => window.made.length + ',' + window.made.filter((w) => !w.over).length);
      const noteWorkers = () => panel.evaluate(() => window.noted.length + ',' + window.noted.filter((w) => !w.over).length);
      await panel.evaluate(() => show('sources'));
      await wait('/demo/view/min.js');
      const pick = (what, p = panel) => p.evaluate((w) => [...document.querySelectorAll('.src-file')].find((x) => { const n = x.querySelector('.src-name'); return n.title.endsWith(w) || n.textContent === w; }).click(), what);
      // The file is there, and what the worker does for it is done.
      const done = async (p = panel) => {
        const ok = await settled(p, () => { const v = srcS.view; if (!v || !v.got || v.printing) return !!v && !v.got && !document.querySelector('#src-body .spin'); const form = (srcS.pretty && v.print) || v.got; return !v.got.lang || !!form.marks; }, null, 15000);
        return p.evaluate((ok) => {
          const rows = [...document.querySelectorAll('.code-row')];
          const lit = {};
          for (const [name, light] of CSS.highlights) lit[name.slice(5)] = [...light].map((r) => [r.startContainer.parentElement.parentElement.dfRow, r.startOffset, r.startContainer.data.slice(r.startOffset, r.endOffset)]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
          return {
            ok,
            rows: rows.map((r) => r.children[0].textContent + '|' + r.children[1].textContent),
            facts: document.querySelector('#src-open-facts').textContent,
            pretty: document.querySelector('#src-pretty').checked,
            offered: document.querySelector('#src-pretty').getClientRects().length > 0,
            lit,
            one: rows.every((r) => r.children[1].childNodes.length === 1),
          };
        }, ok);
      };
      const open = async (what, p = panel) => { await pick(what, p); return done(p); };
      const back = () => panel.click('#src-back');
      const tick = async () => { await panel.click('#src-pretty'); return done(); };
      const copied = async () => {
        await panel.focus('#src-code');
        await panel.keyboard.press('Control+a');
        return panel.evaluate(() => { const d = new DataTransfer(); const e = new ClipboardEvent('copy', { clipboardData: d, bubbles: true, cancelable: true }); document.querySelector('.code-row').dispatchEvent(e); getSelection().removeAllRanges(); return d.getData('text/plain'); });
      };
      const NOTE = 'Pretty-printed. Line numbers and copied text are not the file’s own.';
      const bare = (t) => t.replace(/\s/g, '');

      // Colours.
      const css = await open('/view/min.css');
      check('an open file has colours: comments, strings, numbers, words and names', css.ok && css.lit.comment.join() === '/*! c */' && css.lit.string.join('') === 'data:x;base64,A/+=' && css.lit.number.join() === '#fff,0,-1px' && css.lit.keyword.join() === '@media' && css.lit.name.join() === 'color,background,margin', JSON.stringify(css.lit));
      // What is on the screen, not what the styles say: the pixels of a number, drawn 8 times larger so that the
      // smoothing of the letters does not mix the colour with the background. An older Chrome can need a second look.
      const lens = await env.ctx.newCDPSession(panel);
      const paint = async (theme, color) => {
        await panel.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
        const clip = await panel.evaluate(() => { const r = [...CSS.highlights.get('code-number')][0]; const l = document.createRange(); l.setStart(r.startContainer, r.startOffset); l.setEnd(r.endContainer, r.endOffset); const b = l.getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height, scale: 8 }; });
        let n = 0;
        for (const end = Date.now() + 5000; n < 100 && Date.now() < end; ) {
          const { data } = await lens.send('Page.captureScreenshot', { clip });
          n = await panel.evaluate(async ([png, want]) => { const i = await createImageBitmap(await (await fetch('data:image/png;base64,' + png)).blob()); const c = new OffscreenCanvas(i.width, i.height).getContext('2d'); c.drawImage(i, 0, 0); const p = c.getImageData(0, 0, i.width, i.height).data; let same = 0; for (let k = 0; k < p.length; k += 4) if (want.every((x, m) => Math.abs(x - p[k + m]) < 3)) same++; return same; }, [data, color]);
        }
        return n;
      };
      const light = await paint('light', [161, 98, 7]);
      const dark = await paint('dark', [251, 191, 36]);
      await lens.detach();
      check('they are on the screen, in both themes', light >= 100 && dark >= 100, light + ' and ' + dark + ' pixels');
      await panel.emulateMedia({ forcedColors: 'active' });
      await back();
      const forced = await open('/view/min.css');
      await panel.emulateMedia({ forcedColors: 'none' });
      check('with the high contrast colours of Windows there are none: they would look selected', forced.ok && Object.values(forced.lit).every((x) => !x.length) && forced.rows.length > 1, JSON.stringify(forced.lit));
      await back();
      await open('/view/min.css');
      check('and every row stays one piece of text', css.one && (await copied()) === (await (await fetch(base + 'view/min.css')).text()));
      check('the file is shown as the server sent it until the user asks for more', !css.pretty && css.offered && css.rows[0].startsWith('1|/*! c */.a:hover,.b>c{') && !/Pretty/.test(css.facts), css.facts);

      // Pretty print.
      asked.length = 0;
      const nice = await tick();
      check('"Pretty print" puts CSS on lines of its own', nice.rows.join('\n') === ['1|/*! c */', '2|.a:hover,', '3|.b>c {', '4|  color: #fff;', '5|  background: url(data:x;base64,A/+=)', '6|}', '7|@media print {', '8|  .d {', '9|    margin: 0 -1px', '10|  }', '11|}'].join('\n'), nice.rows.join('\n'));
      check('with colours, the new number of lines and a word about it', nice.lit.number.join() === '#fff,0,-1px' && /· 11 lines · 99 B ·/.test(nice.facts) && nice.facts.endsWith(NOTE), nice.facts);
      check('without a request', asked.length === 0, asked.join());
      const plain = await tick();
      check('and back it is the file as it came', plain.rows.join() === css.rows.join() && plain.facts === css.facts, plain.facts);
      check('each piece of work has a worker of its own, and none is left', (await workers()) === '4,0', await workers());
      await tick();
      check('what was done once is not done again', (await workers()) === '4,0', await workers());
      check('the notes take one more each time a file is opened, none for pretty print, and it ends too', (await noteWorkers()) === '3,0', await noteWorkers());
      await back();
      const json = await open('/view/min.json');
      check('the choice stays for the next file, and JSON keeps every digit', json.pretty && json.rows.join('\n') === ['1|{', '2|  "big": 12345678901234567890,', '3|  "list": [1, 2, 3],', '4|  "o": {', '5|    "k": "v, w"', '6|  },', '7|  "big": null', '8|}'].join('\n') && json.lit.name.join() === '"big","list","o","k","big"' && json.lit.string.join() === '"v, w"', json.rows.join('\n') + JSON.stringify(json.lit));
      await back();
      const html = await open('/demo/viewer');
      check('HTML and the scripts in it too', html.rows.some((r) => /\|\s+let first = 1;$/.test(r)) && html.lit.keyword.includes('let') && html.lit.name.includes('href') && /This is what the server sends now\./.test(html.facts), html.rows.join('\n').slice(0, 900));
      await back();
      const inline = await open('Inline script 2');
      check('and inline code', inline.rows[0] === '1|let first = 1;' && inline.lit.number.join() === '1,true' && inline.facts.endsWith(NOTE), JSON.stringify(inline));
      await back();
      const notes = await open('/view/notes.txt');
      check('a file that is not code has no such switch and no colours', !notes.offered && notes.rows.join() === '1|just a note' && !/Pretty/.test(notes.facts) && Object.values(notes.lit).every((x) => !x.length), JSON.stringify(notes));
      await back();
      const pic = await open('/view/pic.png');
      check('nor has a picture', !pic.offered && !/Pretty/.test(pic.facts), JSON.stringify(pic));
      await back();
      const odd = await open('/view/odd.js');
      check('code that would not stay the same is shown as it came, with the reason', odd.rows.length === 1 && odd.rows[0].endsWith('f(s)') && odd.facts.endsWith('This file cannot be pretty-printed without changing its code, so it is shown as it came.') && odd.lit.keyword.join() === 'let' && (await copied()) === 'let s=1\\`x`;f(s)', JSON.stringify(odd));
      await back();

      // A long file: the same place in both forms.
      const source = await (await fetch(base + 'view/min.js')).text();
      const jump = (top) => panel.evaluate(async (y) => { document.querySelector('#src-code').scrollTop = y; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }, top);
      const near = () => panel.evaluate(() => { const y = document.querySelector('#src-code').getBoundingClientRect().top + 2; const on = [...document.querySelectorAll('.code-row')].filter((r) => r.getBoundingClientRect().bottom > y); return Number(/f(\d+)\(|"s(\d+)"/.exec(on.slice(0, 6).map((r) => r.lastChild.textContent).join('')).slice(1).find(Boolean)); });
      const long = await open('/view/min.js');
      check('minified JavaScript gets lines', long.rows.slice(0, 5).join('\n') === '1|function f0(a, b) {\n2|  return a && b ? a.g(b, "s0") : /[/]x/\n|.test(b)\n3|}\n4|' && /· 15999 lines ·/.test(long.facts), long.rows.slice(0, 4).join('\n') + long.facts);
      const all = await copied();
      check('Ctrl+A and copy give the pretty text, whole', all.split('\n').length === 15999 && bare(all) === bare(source), all.length + ' ' + source.length);
      await jump(7000 * 18);
      const here = await near();
      await tick();
      const there = await near();
      await tick();
      check('the same code stays in view when pretty print goes off and on', here > 1000 && Math.abs(there - here) <= 1 && Math.abs((await near()) - here) <= 1, [here, there, await near()].join());
      const made = await workers();
      await panel.evaluate(() => show('tokens'));
      const gone = await panel.evaluate(() => CSS.highlights.size);
      await panel.evaluate(() => show('sources'));
      const again = await done();
      check('after another DevForge tab it is as it was, without new work', gone === 0 && again.pretty && /15999 lines/.test(again.facts) && again.lit.keyword.length > 5 && Math.abs((await near()) - here) <= 1 && (await workers()) === made, [gone, again.facts, await near(), await workers(), made].join());
      const was = await panel.evaluateHandle(() => srcS.view.got);
      await target.reload();
      await panel.waitForFunction((g) => srcS.view && srcS.view.got && srcS.view.got !== g, was, { timeout: 10000 });
      const fresh = await done();
      check('after a reload too, and it is read and printed again', /15999 lines/.test(fresh.facts) && fresh.facts.endsWith(NOTE) && Math.abs((await near()) - here) <= 1, fresh.facts + (await near()));

      // Without wrapping only the part on screen has colours.
      await tick();
      await panel.click('#src-wrap');
      await jump(0);
      const side = async (x) => panel.evaluate(async (x) => {
        const b = document.querySelector('#src-code');
        b.scrollLeft = x;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const row = [...document.querySelectorAll('.code-row')].find((r) => r.dfRow === 1);
        const seen = b.getBoundingClientRect();
        let n = 0, on = 0, all = 0;
        for (const light of CSS.highlights.values()) for (const r of light) { all++; if (r.startContainer !== row.lastChild.firstChild) continue; n++; const l = document.createRange(); l.setStart(r.startContainer, r.startOffset); l.setEnd(r.endContainer, r.endOffset); const q = l.getBoundingClientRect(); if (q.right > seen.left && q.left < seen.right) on++; }
        return { n, on, all };
      }, x);
      const sides = [await side(0), await side(6000), await side(1e6), await side(0)];
      check('without wrapping a long row has colours where it is on screen, and few others', sides.every((s) => s.on >= 3 && s.n <= s.on * 5 && s.all < 3000), JSON.stringify(sides));
      await panel.click('#src-wrap');

      // Work that is not wanted any more is stopped.
      await back();
      const hold = (how) => panel.evaluate((how) => { window.made.length = 0; window.noted.length = 0; const Real = window.Worker; window.Worker = class extends Real { postMessage(m) { if (how === 'never') return; if (how === 'fails') return setTimeout(() => this.onerror(new Event('error'))); super.postMessage(m); } }; window.unhold = () => (window.Worker = Real); }, how);
      const free = () => panel.evaluate(() => window.unhold());
      await hold('never');
      await pick('/view/min.css');
      await settled(panel, () => srcS.view.got, null, 5000);
      await panel.click('#src-pretty');
      const busy = await panel.evaluate(() => [document.querySelector('#src-open-facts').textContent.split('text/css')[1], document.querySelector('.code-row').textContent.slice(0, 9), made.length, made.filter((w) => !w.over).length].join());
      check('while it works the file can be read as it came', busy === 'Pretty printing…,1/*! c */,2,1', busy);
      const stops = {};
      await panel.click('#src-pretty');
      stops.off = [await workers(), await panel.evaluate(() => /Pretty/.test(document.querySelector('#src-open-facts').textContent))].join();
      await back();
      stops.back = await workers();
      await pick('/view/min.css');
      await settled(panel, () => srcS.view.got && made.some((w) => !w.over), null, 5000);
      await panel.evaluate(() => show('tokens'));
      stops.tab = await workers();
      await panel.evaluate(() => show('sources'));
      await settled(panel, () => made.some((w) => !w.over), null, 5000);
      stops.again = await workers();
      await target.goto(base + 'sources');
      await settled(panel, () => srcS.view === null, null, 8000);
      stops.page = await workers();
      check('the same ends the work for the notes', (await noteWorkers()) === '3,0', await noteWorkers());
      check('switching it off, closing the file, another DevForge tab and another page end the work', JSON.stringify(stops) === '{"off":"3,1,false","back":"3,0","tab":"4,0","again":"5,1","page":"5,0"}', JSON.stringify(stops));
      await target.goBack();
      await wait('/demo/view/min.css');
      await panel.evaluate(() => { const real = window.setTimeout; window.setTimeout = (f, ms, ...a) => real(f, ms === CODE_WAIT ? 60 : ms, ...a); window.clock = () => (window.setTimeout = real); });
      await pick('/view/min.css');
      await settled(panel, () => srcS.view.got, null, 5000);
      await panel.click('#src-pretty');
      const slow = await settled(panel, () => /Pretty printing took too long, so this is the file as it came\.$/.test(document.querySelector('#src-open-facts').textContent) && made.every((w) => w.over), null, 5000);
      check('work without end is stopped, with the reason', slow, await panel.textContent('#src-open-facts'));
      await panel.evaluate(() => window.clock());
      await free();
      await back();
      await hold('fails');
      await pick('/view/min.css');
      const failed = await settled(panel, () => /This file cannot be pretty-printed/.test(document.querySelector('#src-open-facts').textContent) && document.querySelector('.code-row').textContent.startsWith('1/*! c */'), null, 5000);
      check('a worker that does not start leaves the file as it came', failed, await panel.textContent('#src-open-facts'));
      await free();
      await back();

      // Back and forward, two panels, another window, a closed tab.
      await target.goForward();
      await wait('/demo/src/main.css');
      const main = await open('/src/main.css');
      check('back and forward: the next page has its own files, still pretty', main.ok && main.pretty && main.facts.endsWith(NOTE), main.facts);
      const two = await openPanel(env, base + 'viewer');
      await two.panel.evaluate(() => show('sources'));
      await sourceRows(two.panel).wait('/demo/view/min.css');
      const second = await open('/view/min.css', two.panel);
      await panel.bringToFront();
      check('two panels choose on their own', !second.pretty && second.rows.length < 8 && second.lit.number.length === 3 && (await done()).pretty, JSON.stringify(second.rows));
      const far = await env.sw.evaluate((url) => chrome.windows.create({ url }).then((w) => w.id), base + 'src/frame.html');
      await two.panel.waitForTimeout(500);
      const still = await done(two.panel);
      check('another window changes nothing', still.rows.join() === second.rows.join() && still.lit.number.length === 3);
      await env.sw.evaluate((id) => chrome.windows.remove(id), far);
      await two.panel.close();
      await two.target.close();
      const saved = await env.sw.evaluate(async () => JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.session.get(null)]));
      check('nothing of it is saved', !/pretty|a:hover|12345678901234567890/i.test(saved), saved.slice(0, 200));

      // On a slow processor, with the longest rows and the most colours.
      await target.goto(base + 'viewer');
      await wait('/demo/view/min.js');
      await open('/view/min.js');
      const cdp = await env.ctx.newCDPSession(panel);
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      const speed = await panel.evaluate(async () => {
        const time = async (f) => { const t = performance.now(); f(); void document.body.offsetHeight; await new Promise((r) => requestAnimationFrame(() => setTimeout(r))); return Math.round(performance.now() - t); };
        const b = document.querySelector('#src-code');
        const out = { pretty: 0, flat: 0, side: 0 };
        for (let i = 1; i <= 8; i++) out.pretty = Math.max(out.pretty, await time(() => (b.scrollTop = (b.scrollHeight * i) / 9)));
        out.off = await time(() => document.querySelector('#src-pretty').click());
        out.wrap = await time(() => document.querySelector('#src-wrap').click());
        for (let i = 1; i <= 8; i++) out.flat = Math.max(out.flat, await time(() => (b.scrollTop = (b.scrollHeight * i) / 9)));
        for (let i = 1; i <= 8; i++) out.side = Math.max(out.side, await time(() => (b.scrollLeft = 1500 * i)));
        out.back = await time(() => document.querySelector('#src-wrap').click());
        out.on = await time(() => document.querySelector('#src-pretty').click());
        return out;
      });
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      console.log('       processor 4 times slower (ms): ' + JSON.stringify(speed));
      check('colours and pretty print do not hold up a slow PC', speed.pretty < 300 && speed.flat < 500 && speed.side < 300 && speed.off < 900 && speed.on < 900 && speed.wrap < 900, JSON.stringify(speed));

      const next = await env.ctx.newPage();
      await next.goto(base + 'src/frame.html');
      await panel.bringToFront();
      await wait('/demo/view/min.css');
      await pick('/view/min.css');
      if ((await done()).pretty) await tick();
      await panel.evaluate(() => (srcS.view.print = null));
      await target.close();
      const after = await tick();
      check('the open file can still be pretty printed when its tab is closed', after.pretty && after.rows.length === 11, JSON.stringify(after.rows));
      await next.close();
      check("the page's security rules refused nothing", (await panel.evaluate(() => window.refused.join())) === '' && (await panel.evaluate(() => chrome.runtime.getManifest().content_security_policy.extension_pages)) === "script-src 'self'; object-src 'self'; require-trusted-types-for 'script'; trusted-types devforge-html devforge-url");
      check('no page errors with colours and pretty print', errors.length === 0, errors.join(' | '));
      await panel.close();
    }
    if (run('BackForward')) {
      // Its own browser, with the cache on as in real Chrome, so the other blocks are not affected.
      const bfEnv = await launch(extDir, path.join(scratch, 'profile-bf'), { bfcache: true });
      try {
        const modes = [
          ['Builder placing', 'place', (s) => s.placing],
          ['Builder dragging', 'arrange', (s) => s.arranging],
          ['Builder text editing', 'edit', (s) => s.editing],
          ['Pick', 'pick', null],
        ];
        for (const [name, start, isOn] of modes) {
          const { panel, target } = await openPanel(bfEnv, vuln);
          const logged = [];
          panel.on('console', (m) => logged.push(m.text()));
          await target.evaluate(() => {
            window.__kept = 1;
            document.body.insertAdjacentHTML('afterbegin', '<button id="bf-btn" onclick="window.__bfClicks=(window.__bfClicks||0)+1">x</button>');
          });
          await panel.evaluate(() => call('builderInsert', builderSpec(DFSections.byId('hero')), {}));
          await panel.evaluate(
            (m) =>
              m === 'place' ? call('builderStartPlacing', builderSpec(DFSections.byId('faq'))) : m === 'arrange' ? call('builderStartArrange') : m === 'edit' ? call('builderStartEdit') : call('startPick'),
            start
          );
          await target.goto(vuln + '?next=1');
          await target.waitForTimeout(800);
          await target.goBack({ waitUntil: 'commit' });
          await target.waitForTimeout(1200);
          const kept = await target.evaluate(() => window.__kept === 1);
          const state = await panel.evaluate(() => call('builderState'));
          await target.click('#bf-btn').catch(() => {});
          const clicks = await target.evaluate(() => window.__bfClicks || 0);
          const lastError = logged.filter((t) => /lastError|back\/forward cache/i.test(t));
          check(name + ': the page came back from the back/forward cache (the test needs this)', kept);
          check(name + ': the panel logs no unchecked error', lastError.length === 0, lastError.join(' | '));
          check(name + ': the mode is off when the page comes back, so the page gets its clicks', (isOn ? !isOn(state) : true) && clicks === 1, JSON.stringify({ state, clicks }));
          await target.close();
          await panel.close().catch(() => {});
        }

        // A page in that cache stops in the middle of a call and never answers it.
        const { panel, target } = await openPanel(bfEnv, vuln);
        await panel.evaluate(() => {
          show('sources');
          window.asked = ensureAgent().then(() => exec(() => new Promise((r) => setTimeout(r, 60000)))).then(() => 'answered', (e) => e.message);
        });
        await panel.waitForTimeout(800);
        await target.evaluate(() => (window.__kept = 1));
        const leave = (u) => target.evaluate((u) => { const a = document.createElement('a'); a.href = u; document.body.append(a); a.click(); }, u);
        await leave(vuln + '?next=1');
        const end = await panel.evaluate(() => Promise.race([window.asked, new Promise((r) => setTimeout(() => r('still waiting'), 6000))]));
        await target.goBack({ waitUntil: 'commit' });
        await target.waitForTimeout(800);
        const kept = await target.evaluate(() => window.__kept === 1);
        check('a call to a page that went into the back/forward cache ends and says why', kept && /closed or navigated away/.test(end), kept + ' ' + end);
        // Before Chrome 123 the panel learns it only when the next page has loaded.
        const old = +(await panel.evaluate(() => navigator.userAgent.match(/Chrome\/(\d+)/)[1])) < 123;
        const keptBase = `http://127.0.0.1:${fx.demo.port}/kept/`;
        await target.goto(keptBase + 'page');
        await panel.evaluate(() => {
          window.asked = ensureAgent().then(() => exec(() => new Promise((r) => setTimeout(r, 60000)))).then(() => 'answered', (e) => e.message);
        });
        await panel.waitForTimeout(800);
        await leave(keptBase + 'slow');
        const early = await panel.evaluate((ms) => Promise.race([window.asked, new Promise((r) => setTimeout(() => r('still waiting'), ms))]), old ? 8000 : 2500);
        await target.waitForLoadState('domcontentloaded');
        const state = await target.evaluate(() => document.readyState);
        check('and it does not wait until everything on the next page has loaded', /closed or navigated away/.test(early) && (old || state !== 'complete'), early + ' ' + state);
        await target.goto(vuln);
        let last = '';
        for (let i = 0; i < 12 && !last; i++) {
          await panel.click('#src-read');
          const to = vuln + '?step=' + i;
          await leave(to);
          const want = new URL(to).pathname + new URL(to).search;
          if (!(await settled(panel, (w) => srcS.scan && srcS.scan.page.endsWith(w) && !!document.querySelector('#src-tree .src-row'), want, 6000))) last = want + ' not shown: ' + (await panel.textContent('#src-list')).slice(0, 120);
        }
        check('Sources: a link clicked while the list is being read does not hold it up, 12 times', last === '', last);
        // Chrome 116 leaves the port to the page in the cache open; the page in front needs its own.
        await target.evaluate(() => document.body.insertAdjacentHTML('afterbegin', '<button id="bf-btn" onclick="window.__bfClicks=(window.__bfClicks||0)+1">x</button>'));
        await panel.evaluate(() => call('startPick'));
        await panel.goto('about:blank');
        await target.waitForTimeout(500);
        await target.click('#bf-btn').catch(() => {});
        check('closing the panel ends Pick on the page in front too', (await target.evaluate(() => window.__bfClicks || 0)) === 1);
        await target.close();
        await panel.close().catch(() => {});
      } finally {
        await bfEnv.ctx.close();
      }
    }

    /* ---------- Every control on every tab ---------- */
    // Clicks each button and summary, ticks each box twice, tries each option of each list and types into
    // each field, on every tab with an element selected, and fails on any error in the panel or the page.
    // The other blocks test what the controls do; this one makes sure none of them is left out.
    console.log('\nControls');
    if (run('Controls')) {
      const page = `http://127.0.0.1:${fx.demo.port}/demo/`;
      const { panel, target, errors } = await openPanel(env, page);
      const consoleErrors = [];
      panel.on('console', (m) => {
        if (m.type() === 'error') consoleErrors.push(m.text());
      });
      const pageErrors = [];
      target.on('pageerror', (e) => pageErrors.push(e.message));
      panel.on('dialog', (d) => d.dismiss().catch(() => {}));
      const extra = (p) => {
        if (p !== panel && p !== target) p.close().catch(() => {});
      };
      env.ctx.on('page', extra);
      const reset = async () => {
        await target.goto(page);
        await panel.evaluate(async () => {
          const d = await call('selectBySelector', '#promo');
          DF.state.h = d.h;
          DF.state.info = d;
        });
      };
      // Each control gets a key from its tag, id, name and how many came before it with the same three.
      // Numbers in a name are counts that change as the tab is used ("Recent readings (4)"), so they are left out.
      // A button that names a part of the page (Perf's LCP element and layout shift rows) goes by its tooltip:
      // while the page loads, the browser can name a larger element as the LCP when the readings are taken again.
      const list = () => {
        const seen = {};
        return [...document.querySelectorAll('#view button, #view select, #view input, #view textarea, #view summary')].map((el) => {
          const pagePart = el.title === 'Select and highlight on the page' ? el.title : '';
          const name = (el.getAttribute('aria-label') || pagePart || (el.labels && el.labels[0] && el.labels[0].textContent) || el.textContent || el.placeholder || '')
            .trim()
            .replace(/\s+/g, ' ')
            .replace(/\d+/g, '#')
            .slice(0, 50);
          const base = el.tagName + '|' + el.id + '|' + name;
          seen[base] = (seen[base] || 0) + 1;
          return { el, key: base + '|' + seen[base], name };
        });
      };
      await panel.evaluate(`window.__e2eControls = ${list}`);
      const tabs = await panel.evaluate(() => [...ORDER]);
      for (const t of tabs) {
        await reset();
        // "Create" on the Workspace tab opens the new, empty project, so starting a tab again also opens
        // the project that was open before.
        const project = await panel.evaluate(() => DF.state.project || null);
        await panel.evaluate((x) => show(x), t);
        await panel.waitForTimeout(400);
        const keys = await panel.evaluate(() => window.__e2eControls().filter((x) => x.el.getClientRects().length && !x.el.disabled).map((x) => x.key));
        const problems = [];
        const gone = [];
        let used = 0;
        for (const key of keys) {
          let info = null;
          for (let attempt = 0; attempt < 3 && !info; attempt++) {
            // A control can go away because an earlier one changed the view: draw the tab again first,
            // and if that is not enough, start the tab again on a fresh page.
            if (attempt === 1) {
              await panel.evaluate((x) => show(x), t);
              await panel.waitForTimeout(300);
            }
            if (attempt === 2) {
              await reset();
              await panel.evaluate((p) => (DF.state.project = p), project);
              await panel.evaluate((x) => show(x), t);
              await panel.waitForTimeout(300);
              const visual = panel.locator('#proto-mode-visual');
              if (await visual.isVisible().catch(() => false)) await visual.click();
            }
            await panel.evaluate((x) => DF.state.tab !== x && show(x), t);
            // A view filled from the page (Performance results) can take a moment on a slow machine.
            if (attempt) await panel.waitForFunction((k) => window.__e2eControls().some((x) => x.key === k), key, { timeout: 3000 }).catch(() => {});
            info = await panel.evaluate(
              (k) => {
                const hit = window.__e2eControls().find((x) => x.key === k);
                if (!hit) return null;
                const el = hit.el;
                for (let d = el.closest('details:not([open])'); d; d = d.parentElement && d.parentElement.closest('details:not([open])')) d.open = true;
                if (el.disabled || !el.getClientRects().length) return null;
                document.querySelectorAll('[data-e2e-now]').forEach((x) => x.removeAttribute('data-e2e-now'));
                el.setAttribute('data-e2e-now', '');
                return { tag: el.tagName, type: el.type || '', readOnly: !!el.readOnly, options: el.tagName === 'SELECT' ? [...el.options].filter((o) => !o.disabled).map((o) => o.value) : null };
              },
              key
            );
          }
          // Some controls only exist after an earlier one was used (a result's own buttons). Those are
          // listed below, and most of the tab has to be used for the check to pass.
          if (!info) {
            gone.push(key);
            continue;
          }
          const before = [errors.length, consoleErrors.length, pageErrors.length];
          const el = panel.locator('[data-e2e-now]');
          // A view can be drawn again a moment after it opens, which swaps each control for a new copy.
          // So the control is found again before each try, and a try that misses it is made again.
          const mark = () =>
            panel.evaluate((k) => {
              const hit = window.__e2eControls().find((x) => x.key === k);
              document.querySelectorAll('[data-e2e-now]').forEach((x) => x.removeAttribute('data-e2e-now'));
              if (!hit) return null;
              hit.el.setAttribute('data-e2e-now', '');
              // Only options a person could choose: a disabled one stays out.
              return [...(hit.el.options || [])].filter((o) => !o.disabled).map((o) => o.value);
            }, key);
          const act = async (fn) => {
            for (let i = 0; ; i++) {
              const now = await mark();
              try {
                return await fn(now);
              } catch (e) {
                if (i === 2) throw e;
                // A menu or tip opened by the control before can also lie over this one for a moment.
                await panel.keyboard.press('Escape');
                await panel.waitForTimeout(400);
              }
            }
          };
          try {
            if (info.tag === 'SELECT') {
              // Choosing an option can draw the view again, and can take other options away; those are skipped.
              for (const v of [...info.options, info.options[0]]) {
                await act(async (now) => {
                  if (now && now.includes(v)) await el.selectOption(v, { timeout: 3000 });
                });
                await panel.waitForTimeout(200);
              }
            } else if (info.readOnly) {
              await act(() => el.click({ timeout: 3000 }));
              await panel.keyboard.press('Escape');
            } else if (info.tag === 'TEXTAREA' || (info.tag === 'INPUT' && !['checkbox', 'radio', 'color', 'file', 'range', 'button'].includes(info.type))) {
              await act(async () => {
                await el.fill('12', { timeout: 3000 });
                await el.press('Enter');
              });
            } else if (info.type === 'checkbox') {
              await act(() => el.click({ timeout: 3000 }));
              await panel.waitForTimeout(200);
              await act(async (now) => {
                if (now) await el.click({ timeout: 3000 });
              });
            } else await act(() => el.click({ timeout: 3000 }));
          } catch (e) {
            problems.push(key + ': could not be used: ' + e.message.split('\n')[0]);
          }
          used++;
          await panel.waitForTimeout(500);
          // The results of a search in Sources stand in place of the list and its controls.
          for (const sel of ['#guard-keep', 'dialog[open] button:has-text("Cancel")', 'dialog[open] button:has-text("Close")', '#src-find-back']) {
            const b = panel.locator(sel).first();
            if (await b.isVisible().catch(() => false)) await b.click({ timeout: 1000 }).catch(() => {});
          }
          await panel.keyboard.press('Escape');
          await target.keyboard.press('Escape').catch(() => {});
          // The Playground runs the user's own code, so an error in that code is the user's, and the
          // Playground shows it in its console (checked below). Everything else counts.
          const own = (m) => t === 'play' && /Cannot set properties of null/.test(m);
          const fresh = [...errors.slice(before[0]), ...consoleErrors.slice(before[1]), ...pageErrors.slice(before[2])].filter((m) => !own(m));
          if (fresh.length) problems.push(key + ': ' + fresh.join(' | '));
        }
        // A row that went away (a deleted saved item, say) is covered when the same control on another row was used.
        const kind = (k) => k.replace(/\|\d+$/, '');
        const usedKinds = new Set(keys.filter((k) => !gone.includes(k)).map(kind));
        const missed = gone.filter((k) => !usedKinds.has(kind(k)));
        if (gone.length) console.log(`         ${t}: only there after another control was used: ${gone.join(', ')}`);
        check(`every control on the ${t} tab works without an error (${used} of ${keys.length} used)`, used > 0 && missed.length <= 1 && problems.length === 0, [...problems.slice(0, 6), ...(missed.length > 1 ? ['not used: ' + missed.join(', ')] : [])].join(' || '));
      }
      // The error from the Playground's own code is shown to the user, not lost.
      await panel.evaluate(() => show('play'));
      await panel.waitForTimeout(300);
      await panel.locator('textarea[aria-label="HTML"]').fill('<p>no button here</p>');
      await panel.locator('textarea[aria-label="JavaScript"]').fill("document.querySelector('button').textContent = 'x';");
      // The controls above may have paused live runs, so this runs the code itself.
      await panel.getByRole('button', { name: 'Run', exact: true }).click();
      await panel.waitForTimeout(1500);
      check('an error in the Playground code shows in the Playground console', /Cannot set properties of null/.test(await panel.locator('#view').innerText()));
      env.ctx.off('page', extra);
      await panel.close();
    }
  } finally {
    await env.ctx.close();
    await fx.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (results.length - failed.length) + ' passed, ' + failed.length + ' failed');
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => {
  console.error('E2E ERROR', e);
  process.exit(2);
});
