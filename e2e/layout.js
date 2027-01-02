/*
 * Layout sweep: opens every panel, plus the result views that tend to hold long text, at widths from
 * 247 px to 1280 px, and reports breakage that axe does not look for:
 *   - the panel scrolling sideways, or something sticking out past its right edge (content inside its
 *     own scroll box is fine)
 *   - an ordinary word or a short number split across two lines although it would fit on a line of
 *     its own ("declarativeNetRequ / est", "1 / 0"), which happens when a column is squeezed too narrow
 *   - a button, label or table cell whose text is cut off by its own box
 *   - two controls in a row drawn on top of each other
 *   - a one-line field whose placeholder is wider than the field, so the hint is cut off
 *   - a checkbox drawn smaller than the others because a long caption squeezed it
 * The narrowest side panel Chrome allows is about 370 px. At 125% and 150% browser zoom that is 296
 * and 247 CSS pixels, which is why those two widths are in the list.
 * Run: npm run e2e:layout (needs Playwright like the other suites).
 */
const path = require('path'), fs = require('fs'), os = require('os'), http = require('http');
const { chromium } = (() => {
  for (const id of ['playwright', process.env.PLAYWRIGHT_MODULE, '/opt/node-tools/node_modules/playwright']) {
    if (!id) continue;
    try {
      return require(id);
    } catch (_) {
      /* try the next place */
    }
  }
  throw new Error('Playwright not found. Install it or set PLAYWRIGHT_MODULE.');
})();
const { openAnswerCard } = require('./aicardview.js');
const root = path.resolve(__dirname, '..');
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
// LAYOUT_WIDTHS=247,296 runs only those widths, for a quick check while fixing something.
const WIDTHS = process.env.LAYOUT_WIDTHS ? process.env.LAYOUT_WIDTHS.split(',').map(Number) : [247, 296, 320, 370, 480, 640, 800, 1000, 1280];
// Colours do not move anything, so the light theme is checked at two widths only.
const LIGHT_WIDTHS = process.env.LAYOUT_WIDTHS ? [] : [370, 800];

// A source map with long names, and one that cannot be read.
const MAPPED = `<script>window.y = 1;
//# sourceMappingURL=data:application/json,${encodeURIComponent(JSON.stringify({ version: 3, sources: ['webpack://app/./src/components/AVeryLongComponentNameThatKeepsGoing/AVeryLongComponentNameThatKeepsGoing.stories.tsx', 'webpack://app/./src/index.ts', 'webpack://app/external "react"'], sourcesContent: ['export {};', 'export {};', null], mappings: '' })).replace(/'/g, '%27')}
</script><script>window.z = 1;
//# sourceMappingURL=ftp://files.example/z.js.map
</script>`;

// A page with a bit of everything the result views list: long links, metadata, scripts, a form, a table.
const PAGE = `<!doctype html><html lang="en"><head><title>Layout test page</title>
<meta name="description" content="A page with enough content to fill the DevForge result views">
<meta property="og:title" content="Layout test page"><meta name="twitter:card" content="summary_large_image">
<meta name="viewport" content="width=device-width, initial-scale=1">
<script src="/static/js/application-bundle.min.js"></script><script>window.x = 1;</script>${MAPPED}
</head><body><h1 id="title">Layout test page</h1>
<p>Some text with <a href="/a/really/long/path/that/keeps/going/and/going/index.html">a long link</a>.</p>
<img src="/img/photo.jpg" alt="A photo"><form action="/send" method="post"><label>Email <input name="email" type="email"></label><button>Send</button></form>
<style>#title { color: #1a1a2e; }</style>
<table><tr><th>Name</th><th>Value</th></tr><tr><td>alpha</td><td>1</td></tr></table>
<ul class="cards"><li class="card"><h3>One</h3><p>First</p></li><li class="card"><h3>Two</h3><p>Second</p></li><li class="card"><h3>Three</h3><p>Third</p></li></ul>
</body></html>`;

// Result views worth checking beyond each panel's first screen: [tab, button text].
const ACTIONS = [
  ['audit', 'Accessibility'],
  ['audit', 'Performance'],
  ['audit', 'Scripts'],
  ['audit', 'Responsive'],
  ['data', 'Links'],
  ['data', 'Metadata'],
  ['data', 'Forms'],
  ['data', 'Repeated cards/lists'],
];

// Runs in the panel. Returns a list of problems in the current view.
function measure() {
  const problems = [];
  const main = document.querySelector('main');
  const mr = main.getBoundingClientRect();
  const right = mr.left + main.clientWidth; // the scrollbar is not part of the usable width
  const describe = (el) => {
    const t = (el.getAttribute('aria-label') || el.textContent || el.placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return el.tagName.toLowerCase() + (el.id ? '#' + el.id : el.classList.length ? '.' + [...el.classList].join('.') : '') + (t ? ' "' + t + '"' : '');
  };
  const scrolls = (el) => {
    for (let p = el.parentElement; p && p !== main; p = p.parentElement) {
      const ox = getComputedStyle(p).overflowX;
      if (ox === 'auto' || ox === 'scroll' || ox === 'hidden') return true;
    }
    return false;
  };
  const page = document.scrollingElement;
  if (page.scrollWidth > page.clientWidth + 1) problems.push('the panel scrolls sideways by ' + (page.scrollWidth - page.clientWidth) + 'px');
  if (main.scrollWidth > main.clientWidth + 1) problems.push('the main area scrolls sideways by ' + (main.scrollWidth - main.clientWidth) + 'px');
  for (const el of document.querySelectorAll('header *, nav *, #view *')) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') continue;
    const limit = main.contains(el) ? right : document.documentElement.clientWidth;
    if (r.right > limit + 1 && !scrolls(el)) problems.push('sticks out ' + Math.round(r.right - limit) + 'px: ' + describe(el));
  }
  // Ordinary words (letters only, up to 24 of them) and short numbers that were split although a line
  // could hold them.
  const walker = document.createTreeWalker(document.querySelector('#view'), NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let n = 0;
  while (walker.nextNode() && n++ < 4000) {
    const node = walker.currentNode;
    const box = node.parentElement;
    if (!box || !box.getClientRects().length || scrolls(box)) continue;
    const re = /[A-Za-z]{4,24}|\b\d{2,6}\b/g;
    let m;
    while ((m = re.exec(node.data))) {
      // Part of a long token such as a URL or an XPath: breaking it is expected.
      const start = node.data.slice(0, m.index).search(/\S*$/);
      const token = node.data.slice(start).match(/^\S*/)[0];
      if (token.length > 24 || (token.includes('/') && token.length > 12)) continue;
      range.setStart(node, m.index);
      range.setEnd(node, m.index + m[0].length);
      const rects = [...range.getClientRects()].filter((x) => x.width);
      if (rects.length < 2 || new Set(rects.map((x) => Math.round(x.top))).size < 2) continue;
      const width = rects.reduce((a, x) => a + x.width, 0);
      const block = box.closest('td, th, li, p, div, label, span, button, summary, dd, dt') || box;
      if (width <= block.clientWidth) problems.push('word split: "' + m[0] + '" in ' + describe(block));
    }
  }
  // Text cut off by its own box. Text the panel shortens with "…" itself is fine.
  for (const el of document.querySelectorAll('#view button, #view label, #view th, #view td, #view select, header button, nav button, #view .tag')) {
    if (!el.getClientRects().length) continue;
    const cs = getComputedStyle(el);
    if (cs.textOverflow === 'ellipsis' || cs.overflowX === 'visible' && el.tagName !== 'SELECT' && el.tagName !== 'BUTTON') continue;
    if (el.scrollWidth > el.clientWidth + 1 && !scrolls(el)) problems.push('text cut by ' + (el.scrollWidth - el.clientWidth) + 'px: ' + describe(el));
  }
  // Controls in one row drawn over each other.
  for (const row of document.querySelectorAll('#view .row, header')) {
    const kids = [...row.children].filter((c) => c.getClientRects().length && getComputedStyle(c).position !== 'absolute');
    for (let i = 0; i < kids.length; i++)
      for (let j = i + 1; j < kids.length; j++) {
        const a = kids[i].getBoundingClientRect(), b = kids[j].getBoundingClientRect();
        const x = Math.min(a.right, b.right) - Math.max(a.left, b.left), y = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (x > 1 && y > 1) problems.push('overlap: ' + describe(kids[i]) + ' and ' + describe(kids[j]));
      }
  }
  // Checkboxes and radio buttons squeezed by a long caption next to them.
  const boxes = [...document.querySelectorAll('#view input[type="checkbox"], #view input[type="radio"]')].filter((el) => el.getClientRects().length);
  const size = Math.max(0, ...boxes.map((el) => el.getBoundingClientRect().width));
  for (const el of boxes) if (el.getBoundingClientRect().width < size - 1) problems.push('squeezed box: ' + describe(el.closest('label') || el));
  // Placeholders wider than their field.
  const ctx = document.createElement('canvas').getContext('2d');
  for (const el of document.querySelectorAll('#view input[placeholder]')) {
    if (!el.getClientRects().length || el.value) continue;
    const cs = getComputedStyle(el);
    ctx.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    const room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    if (ctx.measureText(el.placeholder).width > room + 1) problems.push('placeholder cut: ' + describe(el));
  }
  return [...new Set(problems)];
}

(async () => {
  const srv = http.createServer((q, r) => {
    r.writeHead(200, { 'content-type': /\.js$/.test(q.url) ? 'text/javascript' : 'text/html' });
    r.end(/\.js$/.test(q.url) ? 'void 0;' : PAGE);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + srv.address().port + '/';
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'layout-'));
  for (const f of ['manifest.json', 'background.js', 'sidepanel.html', 'sidepanel.css', 'agent.js', 'agent', 'lib', 'panel', 'netcap.js', 'netbridge.js', 'sandbox.html', 'sandbox.js', 'icons', 'fonts']) fs.cpSync(path.join(root, f), path.join(dest, f), { recursive: true });
  const m = JSON.parse(fs.readFileSync(path.join(dest, 'manifest.json')));
  m.host_permissions = ['<all_urls>'];
  fs.writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify(m));
  const ctx = await chromium.launchPersistentContext(path.join(dest, 'p'), { headless: false, executablePath: process.env.CHROME_PATH || chromium.executablePath(), args: ['--headless=new', '--no-sandbox', '--disable-extensions-except=' + dest, '--load-extension=' + dest] });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const id = sw.url().split('/')[2];
  const target = await ctx.newPage();
  await target.goto(url);
  const tabId = await sw.evaluate(async (p) => (await chrome.tabs.query({ url: p }))[0].id, url + '*');
  const panel = await ctx.newPage();
  await panel.goto(`chrome-extension://${id}/sidepanel.html`);
  await panel.evaluate((tid) => {
    chrome.tabs.query = async () => [await chrome.tabs.get(tid)];
  }, tabId);
  await panel.waitForTimeout(800);
  // Inspect and the tabs after it have more to show with an element selected.
  await panel.evaluate(async () => {
    const d = await call('selectBySelector', '#title');
    DF.state.h = d.h;
    DF.state.info = d;
  });
  // One passive security scan, so the Security tab has findings with Explain buttons.
  await panel.evaluate(() => {
    SEC.view = 'setup';
    SEC.report = null;
    show('security');
  });
  await panel.check('#sec-lv-passive');
  await panel.click('button:has-text("Start scan")');
  await panel.waitForSelector('.sec-banner', { timeout: 120000 });
  const ids = await panel.evaluate(() => [...ORDER]);
  const found = new Map(); // problem -> widths it was seen at
  const note = (where, w, list) => {
    for (const p of list) {
      const k = where + ' | ' + p;
      found.set(k, [...(found.get(k) || []), w]);
    }
  };
  const settle = () => panel.evaluate(() => document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))));
  const SWEEPS = [
    ...WIDTHS.map((w) => ['comfortable', 'dark', w]),
    ...WIDTHS.map((w) => ['compact', 'dark', w]),
    ...LIGHT_WIDTHS.map((w) => ['comfortable', 'light', w]),
  ];
  let lastLook = '';
  for (const [density, theme, w] of SWEEPS) {
    const look = density + ' ' + theme;
    if (look !== lastLook) {
      await panel.evaluate(([d, t]) => {
        if (d === 'compact') document.documentElement.setAttribute('data-density', d);
        else document.documentElement.removeAttribute('data-density');
        document.documentElement.setAttribute('data-theme', t);
      }, [density, theme]);
      lastLook = look;
    }
    const tag = (density === 'compact' ? ' (compact)' : '') + (theme === 'light' ? ' (light)' : '');
    await panel.setViewportSize({ width: w, height: 800 });
    for (const t of ids) {
      await panel.evaluate((x) => show(x), t);
      await panel.waitForTimeout(400);
      await panel.keyboard.press('Escape');
      await settle();
      note(t + tag, w, await panel.evaluate(measure));
    }
    // One file open in the Sources tab.
    await panel.evaluate(() => show('sources'));
    await panel.click('#src-tree .src-file');
    await panel.waitForSelector('#src-code .code-row');
    await settle();
    note('sources > open file' + tag, w, await panel.evaluate(measure));
    // Its notes, with the longest things they say.
    await panel.evaluate(() => {
      const at = (peer) => 'node_modules/.pnpm/@scope+a-rather-long-package-name@10.20.30_' + peer + '/node_modules/@scope/a-rather-long-package-name/index.js';
      const { view, scan } = srcS;
      view.file = { ...view.file, kind: 'js' };
      view.got.found = [{ label: 'hard-coded credential-like value', line: 123456, prefix: '' }, { label: 'Stripe live secret key', line: 1, prefix: 'sk_' + 'live_' }];
      scan.maps = { list: [{ id: 0, name: 'a-rather-long-file-name-that-goes-on.min.js', kind: 'js', from: [view.file.url], state: 'read', files: [{ path: at('a'), text: '' }, { path: at('b'), text: '' }] }] };
      srcS.tell(true);
      document.querySelector('#src-notes').open = true;
      document.querySelector('#src-notes-said').textContent = 'Line 123,456 is after the rows that are shown.';
    });
    await settle();
    note('sources > notes on a file' + tag, w, await panel.evaluate(measure));
    await panel.evaluate(() => { srcS.scan.maps = undefined; document.querySelector('#src-notes').open = false; });
    await panel.click('#src-pretty');
    await panel.waitForFunction(() => srcS.view.print && srcS.view.print.marks);
    // The note on long lines, which this page has none of.
    await panel.evaluate(() => { const p = document.querySelector('#src-pieces'); p.textContent = 'Long lines are shown in pieces of 2,000 characters. Copy gives the real line.'; p.classList.remove('off'); });
    await settle();
    note('sources > pretty printed file' + tag, w, await panel.evaluate(measure));
    await panel.click('#src-pretty');
    await panel.click('#src-back');
    // The results of a search, with the longest things it says.
    await panel.fill('#src-find', 'e');
    await panel.click('#src-find-go');
    await panel.waitForFunction(() => srcS.scan.find.state === 'done');
    await panel.evaluate(() => {
      const long = 'a-rather-long-file-name-that-goes-on.min.js';
      Object.assign(srcS.scan.find, { state: 'slow', slow: [long, long], of: 'before' });
      srcS.tellFind();
    });
    // The fields ask for something else now.
    await panel.fill('#src-find', 'ee');
    await settle();
    note('sources > search results' + tag, w, await panel.evaluate(measure));
    await panel.click('.src-hit');
    await panel.waitForSelector('.code-spot');
    await panel.fill('#src-seek', 'e');
    await panel.waitForFunction(() => / of /.test(document.querySelector('#src-seek-said').textContent));
    await settle();
    note('sources > opened result' + tag, w, await panel.evaluate(measure));
    await panel.evaluate(() => { document.querySelector('#src-seek-said').textContent = '99,999 of 100,000+, after the rows that are shown'; });
    await settle();
    note('sources > find in this file' + tag, w, await panel.evaluate(measure));
    await panel.click('#src-back');
    await panel.click('#src-find-back');
    // The places of classes, and why there are none.
    const picked = await panel.evaluate(() => { const { h, info } = DF.state; Object.assign(DF.state, { h: null, info: null }); return { h, info }; });
    await panel.click('#src-class-go');
    await settle();
    note('sources > no element selected' + tag, w, await panel.evaluate(measure));
    await panel.evaluate(() => {
      const long = 'a-rather-long-class-name-that-goes-on-and-on__element--modifier';
      Object.assign(DF.state, { h: 1, info: { tag: 'section', id: long, classes: [long, 'btn'], inShadow: true } });
    });
    await panel.click('#src-class-go');
    await panel.waitForFunction(() => srcS.scan.find.state === 'done');
    await panel.evaluate(() => {
      const job = srcS.scan.find;
      DFClasses.add(job.classes, { id: 'x', kind: 'css', name: 'x.css', url: 'https://a.example/x.css' }, { hits: [{ name: 'btn', at: 0, end: 4, line: 12345, before: '', hit: '.btn', after: '{color:red;background:url(a-rather-long-name.png)}' }], counts: { btn: 99999 } });
      job.scss = true;
      srcS.tellFind();
    });
    await settle();
    note('sources > classes of an element' + tag, w, await panel.evaluate(measure));
    await panel.click('#src-find-back');
    await panel.evaluate((x) => Object.assign(DF.state, x), picked);
    // A load that was kept, and rows with the longest words.
    await panel.click('#src-keep');
    await panel.waitForFunction(() => srcS.a && srcS.a.state === 'done' && !srcS.reading);
    await panel.evaluate(() => {
      // Two scripts are made other ones in A: one has another first line, one only other line ends.
      const [one, two] = srcS.a.list.filter((e) => e.bytes && e.kind === 'js' && new TextDecoder().decode(e.bytes).includes('\n'));
      const text = (e) => new TextDecoder().decode(e.bytes);
      const set = (e, t) => Object.assign(e, { bytes: new TextEncoder().encode(t), hash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' });
      set(one, text(one).replace(/^.*\n/, 'the line before\n'));
      set(two, text(two).replace(/\n/g, '\r\n'));
      window.pairs = [one, two].map((e) => e.name);
    });
    await panel.evaluate(() => { srcS.reading = { ...srcS.a, state: 'busy', done: 1234, all: 5678 }; srcS.tellLoad(); });
    await settle();
    note('sources > a new load beside the kept one' + tag, w, await panel.evaluate(measure));
    await panel.evaluate(() => { srcS.reading = null; srcS.tellLoad(); });
    await panel.click('#src-compare');
    await panel.waitForFunction(() => srcS.scan.find && srcS.scan.find.state === 'done');
    await panel.evaluate(() => {
      const e = (name) => ({ ...srcS.a.list[0], name, size: 1234567, len: 1234567 });
      const long = 'a-rather-long-name-that-goes-on-and-on__of-a-script';
      srcS.scan.find.list.push({ what: 'changed', a: e(long + '.1a2b3c4d.js'), b: { ...e(long + '.9f8e7d6c.js'), url: 'https://a.example/x.js', len: 1234568 } }, { what: 'added', a: null, b: e(long + '.js'), why: 'the same address with another query' }, { what: 'failed', a: null, b: { ...e('d.js'), failed: 'Failed to fetch. DevForge may have no access to a-rather-long-host-name.example' } });
      srcS.a.list[0].why = 'over 50.0 MB together';
      srcS.tellFind();
      srcS.tellLoad();
    });
    await settle();
    note('sources > two loads' + tag, w, await panel.evaluate(measure));
    for (const [n, tab, ready] of [[0, 'changed lines', '.code-add'], [1, 'no changed lines', '#src-body .card']]) {
      await panel.evaluate((i) => [...document.querySelectorAll('.src-file')].find((x) => x.querySelector('.src-name').textContent === window.pairs[i]).click(), n);
      await panel.click('#src-diff');
      await panel.waitForSelector(ready);
      await settle();
      note('sources > ' + tab + tag, w, await panel.evaluate(measure));
      await panel.click('#src-back');
    }
    await panel.click('#src-find-back');
    await panel.check('#src-find-regex');
    await panel.fill('#src-find', '(');
    await settle();
    note('sources > wrong pattern' + tag, w, await panel.evaluate(measure));
    await panel.uncheck('#src-find-regex');
    await panel.fill('#src-find', '');
    // The original files its source maps hold, under the note of a ZIP that was saved.
    await panel.evaluate(async () => {
      srcS.said = 'Saved 14 files (9.2 MB). 1 file could not be read: a-rather-long-file-name.min.js (blocked: private/loopback address the page itself is not on). README.md in the ZIP lists it.';
      const click = (s) => document.querySelectorAll('#src-tree ' + s).forEach((r) => r.click());
      click('.src-maps[aria-expanded="false"]');
      click('.src-ask');
      while (srcS.scan.maps.busy) await new Promise((r) => setTimeout(r, 50));
      click('.src-map[aria-expanded="false"]');
      click('.src-folder[aria-expanded="false"]');
      document.querySelector('.src-folder').focus();
      document.querySelector('.src-map').focus();
      document.querySelector('.src-maps').scrollIntoView();
    });
    await settle();
    note('sources > original files' + tag, w, await panel.evaluate(measure));
    // The longest text of the first row, and a page that cannot be read.
    await panel.evaluate(() => { srcS.scan.maps.of = ''; srcS.tell(); document.querySelector('.src-ask').scrollIntoView(); });
    await settle();
    note('sources > page loaded again' + tag, w, await panel.evaluate(measure));
    await panel.click('.src-maps');
    await panel.evaluate(() => { window.realCall = window.call; window.call = async () => { throw new Error(NO_ACCESS_MSG); }; document.querySelector('#src-read').click(); });
    await panel.waitForSelector('#src-list .sev-error');
    await settle();
    note('sources > page that cannot be read' + tag, w, await panel.evaluate(measure));
    await panel.evaluate(() => { window.call = window.realCall; document.querySelector('#src-read').click(); });
    await panel.waitForSelector('.src-maps');
    // Saving to the Workspace, a set of files there, and one file of it.
    await panel.selectOption('#src-save-to', 'set');
    await panel.evaluate(() => { srcS.said = 'Nothing was saved. The Workspace holds 10.0 MB in one set at most, and these files are 149.9 MB together. Save one folder or filter the list first, or save them as ZIP.'; srcS.tellSave(); document.querySelector('.src-folder').focus(); });
    await settle();
    note('sources > save to the Workspace' + tag, w, await panel.evaluate(measure));
    await panel.evaluate(() => { srcS.said = ''; });
    await panel.selectOption('#src-save-to', 'zip');
    await panel.evaluate(async () => {
      const project = (await DFStore.createProject('Sets')).id;
      const path = 'site/a-rather-long-host-name.example/assets/javascripts/a-rather-long-file-name-that-goes-on-and-on.1a2b3c4d.min.js';
      await DFStore.saveItem({ project, kind: 'sources', title: 'a-rather-long-host-name.example, assets/javascripts/: 300 files', url: 'https://a-rather-long-host-name.example/', payload: { version: 1, host: 'a.test', what: '', readme: '# a', files: Array.from({ length: 300 }, (_, i) => ({ path: i ? i + path : path, lang: 'js', text: 'let a = "b"; // c\n'.repeat(i ? 1 : 40) })) } });
      window.madeSet = { project, was: DF.state.project };
      DF.state.project = project;
      show('work');
    });
    await panel.locator('#view table button', { hasText: 'Open' }).first().click();
    await panel.waitForSelector('#set-list');
    await settle();
    note('work > set of files' + tag, w, await panel.evaluate(measure));
    await panel.locator('#set-list button').nth(1).click();
    await panel.waitForSelector('#set-body .code-row');
    await settle();
    note('work > file of a set' + tag, w, await panel.evaluate(measure));
    // Items over 25 MB that no list shows.
    await panel.evaluate(async () => {
      const real = DFStore.listItems;
      DFStore.listItems = async (project, hidden) => { hidden.push({ id: 'a', sealed: false }, { id: 'b', sealed: true }); return real(project); };
      show('work');
      while (!document.querySelector('#work-hidden:not([hidden])')) await new Promise((r) => setTimeout(r, 20));
      document.querySelector('#work-hidden-said').textContent = WORK_LOCKED;
      DFStore.listItems = real;
    });
    await panel.waitForSelector('#view table');
    await settle();
    note('work > hidden items' + tag, w, await panel.evaluate(measure));
    await panel.evaluate(async () => { await DFStore.deleteProject(window.madeSet.project); DF.state.project = window.madeSet.was; });
    // The AI answer card on the CSS tab: a checked answer with the chat box open, then its Checks list.
    for (const stage of ['answer', 'checks']) {
      await panel.evaluate(() => show('css'));
      await panel.evaluate(openAnswerCard, stage);
      await settle();
      note('css > answer card (' + stage + ')' + tag, w, await panel.evaluate(measure));
    }
    // The same card inside the Audit tab's issue table.
    for (const stage of ['answer', 'checks']) {
      await panel.evaluate(() => show('audit'));
      await panel.locator('#view button', { hasText: 'Accessibility' }).first().click();
      await panel.waitForSelector('#view .audit-issues', { timeout: 30000 });
      await panel.evaluate(openAnswerCard, { stage, where: 'audit' });
      await settle();
      note('audit > answer card (' + stage + ')' + tag, w, await panel.evaluate(measure));
    }
    // And in the Security findings (the scan ran once, before the widths), under the Perf vitals,
    // under the Guide's question box and under the AI tab's Ask on this device.
    for (const [tab, go] of [['security', async () => { SEC.tab = 'findings'; await show('security'); }], ['perf', () => show('perf')], ['guide', () => show('guide')], ['ai', () => show('ai')]])
      for (const stage of ['answer', 'checks']) {
        await panel.evaluate(go);
        await panel.evaluate(openAnswerCard, { stage, where: tab });
        await settle();
        note(tab + ' > answer card (' + stage + ')' + tag, w, await panel.evaluate(measure));
      }
    for (const [t, label] of ACTIONS) {
      await panel.evaluate((x) => show(x), t);
      await panel.waitForTimeout(300);
      await panel.locator('#view button', { hasText: label }).first().click();
      await panel.waitForTimeout(1500);
      await settle();
      note(t + ' > ' + label + tag, w, await panel.evaluate(measure));
    }
  }
  for (const [k, ws] of found) console.log(k + '  @ ' + ws.join(', ') + 'px');
  console.log(`${plural(found.size, 'layout problem')} across ${ids.length} panels and ${ACTIONS.length + 23} result views at ${plural(WIDTHS.length, 'width')}, comfortable and compact` + (LIGHT_WIDTHS.length ? ` (plus the light theme at ${LIGHT_WIDTHS.join(' and ')} px)` : ''));
  process.exitCode = found.size ? 1 : 0;
  await ctx.close();
  srv.close();
  fs.rmSync(dest, { recursive: true, force: true });
})().catch((e) => {
  console.error('ERR', e);
  process.exit(1);
});
