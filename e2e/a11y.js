/*
 * Accessibility sweep: runs axe-core over every panel (dark and light theme, 1280 px and 360 px) in
 * the real extension, in Chromium. Needs Playwright like the e2e suite (see README). Run: npm run a11y
 * It checks each panel's initial state against WCAG 2.x A/AA rules that axe can decide automatically;
 * it does not replace keyboard and screen-reader testing (docs/ACCESSIBILITY.md has the manual checklist).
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
const axeSrc = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');
// A source map with an original file, and one that cannot be read.
const MAPPED = ['data:application/json,' + encodeURIComponent('{"version":3,"sources":["src/a.ts"],"sourcesContent":["let a;"],"mappings":""}'), 'ftp://files.example/b.js.map'].map((ref) => '<script>window.x = 1;\n//# sourceMappingURL=' + ref + '\n</script>').join('');
(async () => {
  const srv = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end('<!doctype html><title>T</title><body id=b class=lead><h1>Test page</h1><style>#p{color:#333}</style><p id=p>hello</p><a href="/x">link</a><button>b</button>' + MAPPED); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = 'http://127.0.0.1:' + srv.address().port + '/';
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'axe-'));
  for (const f of ['manifest.json','background.js','sidepanel.html','sidepanel.css','agent.js','agent','lib','panel','netcap.js','netbridge.js','sandbox.html','sandbox.js','icons','fonts']) fs.cpSync(path.join(root,f), path.join(dest,f), {recursive:true});
  const m = JSON.parse(fs.readFileSync(path.join(dest,'manifest.json'))); m.host_permissions = ['<all_urls>']; fs.writeFileSync(path.join(dest,'manifest.json'), JSON.stringify(m));
  const ctx = await chromium.launchPersistentContext(path.join(dest,'p'), { headless:false, executablePath: process.env.CHROME_PATH || chromium.executablePath(), args:['--headless=new','--no-sandbox','--disable-extensions-except='+dest,'--load-extension='+dest]});
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const id = sw.url().split('/')[2];
  const target = await ctx.newPage(); await target.goto(url);
  const tabId = await sw.evaluate(async (p) => (await chrome.tabs.query({ url: p }))[0].id, url + '*');
  const panel = await ctx.newPage();
  await panel.goto(`chrome-extension://${id}/sidepanel.html`);
  await panel.evaluate((tid) => { chrome.tabs.query = async () => [await chrome.tabs.get(tid)]; }, tabId);
  await panel.evaluate(axeSrc); // the source is evaluated by the driver, not by page code
  const ids = await panel.evaluate(() => [...ORDER]);
  const rows = [];
  for (const theme of ['dark', 'light']) {
    await panel.evaluate((t) => { document.documentElement.setAttribute('data-theme', t); }, theme);
    for (const w of [1280, 360]) {
      await panel.setViewportSize({ width: w, height: 800 });
      for (const t of ids) {
        await panel.evaluate((x) => show(x), t); await panel.waitForTimeout(400);
        await panel.keyboard.press('Escape');
        const res = await panel.evaluate(async () => { const r = await window.axe.run(document, { resultTypes: ['violations'] }); return r.violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length, help: v.help, sample: v.nodes.slice(0, 2).map((n) => n.target.join(' ') + ' :: ' + (n.any[0] || n.all[0] || n.none[0] || {}).message) })); });
        for (const v of res) rows.push({ theme, w, tab: t, ...v });
      }
      const look = () => panel.evaluate(async () => { const r = await window.axe.run(document, { resultTypes: ['violations'] }); return r.violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length, help: v.help, sample: v.nodes.slice(0, 2).map((n) => n.html.slice(0, 150)) })); });
      // A row under the mouse has a tinted background.
      await panel.evaluate(() => show('inspect'));
      await panel.hover('#view .tree .n:has(> .t-id):has(> .t-cls)');
      for (const v of await look()) rows.push({ theme, w, tab: 'inspect > row under the mouse', ...v });
      // One file open in the Sources tab.
      await panel.evaluate(() => show('sources'));
      await panel.click('#src-tree .src-file');
      await panel.waitForSelector('#src-code .code-row');
      await panel.evaluate(() => { document.querySelector('#src-file-said').textContent = 'The file could not be saved: HTTP 404'; });
      for (const v of await look()) rows.push({ theme, w, tab: 'sources > open file', ...v });
      // Its notes, with the longest things they say.
      await panel.evaluate(() => {
        const at = (peer) => 'node_modules/.pnpm/@scope+a-rather-long-package-name@10.20.30_' + peer + '/node_modules/@scope/a-rather-long-package-name/index.js';
        const { view, scan } = srcS;
        view.file = { ...view.file, kind: 'js' };
        view.got.found = [{ label: 'hard-coded credential-like value', line: 123456, prefix: '' }, { label: 'Stripe live secret key', line: 1, prefix: 'sk_' + 'live_' }];
        scan.maps = { list: [{ id: 0, name: 'a-rather-long-file-name-that-goes-on.min.js', kind: 'js', from: [view.file.url], state: 'read', files: [{ path: at('a'), text: '' }, { path: at('b'), text: '' }] }] };
        srcS.tell(true);
        document.querySelector('#src-notes').open = true;
        document.querySelector('#src-notes-said').textContent = 'Line 123,456 is marked in the code.';
      });
      for (const v of await look()) rows.push({ theme, w, tab: 'sources > notes on a file', ...v });
      await panel.evaluate(() => { srcS.scan.maps = undefined; document.querySelector('#src-notes').open = false; });
      await panel.click('#src-pretty');
      await panel.waitForFunction(() => srcS.view.print && srcS.view.print.marks);
      // The note on long lines, which this page has none of.
      await panel.evaluate(() => { const p = document.querySelector('#src-pieces'); p.textContent = 'Long lines are shown in pieces of 2,000 characters. Copy gives the real line.'; p.classList.remove('off'); });
      for (const v of await look()) rows.push({ theme, w, tab: 'sources > pretty printed file', ...v });
      await panel.click('#src-pretty');
      await panel.click('#src-back');
      // The results of a search with a note and a button, one of them under the mouse, and one opened.
      await panel.fill('#src-find', 'e');
      await panel.click('#src-find-go');
      await panel.waitForFunction(() => srcS.scan.find.state === 'done');
      await panel.evaluate(() => { Object.assign(srcS.scan.find, { state: 'slow', slow: ['a.js', 'b.js'], of: 'before' }); srcS.tellFind(); });
      await panel.fill('#src-find', 'ee');
      await panel.hover('.src-hit');
      for (const v of await look()) rows.push({ theme, w, tab: 'sources > search results', ...v });
      await panel.click('.src-hit');
      await panel.waitForSelector('.code-spot');
      await panel.fill('#src-seek', 'e');
      await panel.waitForFunction(() => / of /.test(document.querySelector('#src-seek-said').textContent));
      for (const v of await look()) rows.push({ theme, w, tab: 'sources > opened result', ...v });
      await panel.click('#src-back');
      await panel.click('#src-find-back');
      const picked = await panel.evaluate(() => { const { h, info } = DF.state; Object.assign(DF.state, { h: null, info: null }); return { h, info }; });
      await panel.click('#src-class-go');
      for (const v of await look()) rows.push({ theme, w, tab: 'sources > no element selected', ...v });
      await panel.evaluate(() => Object.assign(DF.state, { h: 1, info: { tag: 'a', id: '', classes: ['btn', 'card'], inShadow: true } }));
      await panel.click('#src-class-go');
      await panel.waitForFunction(() => srcS.scan.find.state === 'done');
      await panel.evaluate(() => {
        const job = srcS.scan.find;
        DFClasses.add(job.classes, { id: 'x', kind: 'css', name: 'x.css', url: 'https://a.example/x.css' }, { hits: [{ name: 'btn', at: 0, end: 4, line: 12, before: '', hit: '.btn', after: '{color:red}' }], counts: { btn: 1 } });
        srcS.tellFind();
      });
      await panel.hover('.src-class');
      for (const v of await look()) rows.push({ theme, w, tab: 'sources > classes of an element', ...v });
      await panel.click('#src-find-back');
      await panel.evaluate((x) => Object.assign(DF.state, x), picked);
      // A load that was kept, and one of each kind of row.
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
      await panel.evaluate(() => { srcS.reading = { ...srcS.a, state: 'busy', done: 1, all: 2 }; srcS.tellLoad(); });
      for (const v of await look()) rows.push({ theme, w, tab: 'sources > a new load beside the kept one', ...v });
      await panel.evaluate(() => { srcS.reading = null; srcS.tellLoad(); });
      await panel.click('#src-compare');
      await panel.waitForFunction(() => srcS.scan.find && srcS.scan.find.state === 'done');
      await panel.evaluate(() => {
        const e = (name) => ({ ...srcS.a.list[0], name, size: 9, len: 9 });
        srcS.scan.find.list.push({ what: 'changed', a: e('a.1a2b.js'), b: { ...e('a.9f8e.js'), url: 'https://a.example/a.9f8e.js' } }, { what: 'added', a: null, b: e('b.js'), why: 'more than one file fits' }, { what: 'removed', a: e('c.js'), b: null }, { what: 'failed', a: null, b: { ...e('d.js'), failed: 'HTTP 404' } });
        srcS.tellFind();
      });
      await panel.hover('.src-file');
      for (const v of await look()) rows.push({ theme, w, tab: 'sources > two loads', ...v });
      for (const [n, tab, ready] of [[0, 'changed lines', '.code-add'], [1, 'no changed lines', '#src-body .card']]) {
        await panel.evaluate((i) => [...document.querySelectorAll('.src-file')].find((x) => x.querySelector('.src-name').textContent === window.pairs[i]).click(), n);
        await panel.click('#src-diff');
        await panel.waitForSelector(ready);
        for (const v of await look()) rows.push({ theme, w, tab: 'sources > ' + tab, ...v });
        await panel.click('#src-back');
      }
      await panel.click('#src-find-back');
      await panel.check('#src-find-regex');
      await panel.fill('#src-find', '(');
      for (const v of await look()) rows.push({ theme, w, tab: 'sources > wrong pattern', ...v });
      await panel.uncheck('#src-find-regex');
      await panel.fill('#src-find', '');
      // The original files its source maps hold.
      if (await panel.locator('.src-maps[aria-expanded="false"]').count()) await panel.click('.src-maps');
      await panel.hover('.src-ask');
      for (const v of await look()) rows.push({ theme, w, tab: 'sources > row under the mouse', ...v });
      await panel.evaluate(async () => {
        const click = (s) => document.querySelectorAll('#src-tree ' + s).forEach((r) => r.click());
        click('.src-ask');
        while (srcS.scan.maps.busy) await new Promise((r) => setTimeout(r, 50));
        click('.src-map[aria-expanded="false"]');
        click('.src-folder[aria-expanded="false"]');
        srcS.said = 'Saved 14 files (9.2 MB).';
        srcS.tellSave();
        document.querySelector('.src-maps').scrollIntoView();
      });
      for (const v of await look()) rows.push({ theme, w, tab: 'sources > original files', ...v });
      await panel.click('.src-maps');
      // A page that cannot be read: the reason only.
      await panel.evaluate(async () => { window.realCall = window.call; window.call = async () => { throw new Error(NO_ACCESS_MSG); }; document.querySelector('#src-read').click(); });
      await panel.waitForSelector('#src-list .sev-error');
      for (const v of await look()) rows.push({ theme, w, tab: 'sources > page that cannot be read', ...v });
      await panel.evaluate(() => { window.call = window.realCall; document.querySelector('#src-read').click(); });
      await panel.waitForSelector('.src-maps');
      // A set of files in the Workspace, and one file of it.
      await panel.selectOption('#src-save-to', 'set');
      for (const v of await look()) rows.push({ theme, w, tab: 'sources > save to the Workspace', ...v });
      await panel.selectOption('#src-save-to', 'zip');
      await panel.evaluate(async () => {
        const project = (await DFStore.createProject('Sets')).id;
        const it = await DFStore.saveItem({ project, kind: 'sources', title: 'a.test: 2 files', payload: { version: 1, host: 'a.test', what: '', readme: '# a', files: [{ path: 'site/a.test/a.js', lang: 'js', text: 'let a = "b"; // c\n' }, { path: 'site/a.test/b.css', lang: 'css', raw: 'i{}\xe9', charset: 'windows-1252' }] } });
        DF.state.project = project;
        window.madeSet = { project, id: it.id };
        show('work');
      });
      await panel.locator('#view table button', { hasText: 'Open' }).first().click();
      await panel.waitForSelector('#set-list');
      for (const v of await look()) rows.push({ theme, w, tab: 'work > set of files', ...v });
      await panel.locator('#set-list button').nth(1).click();
      await panel.waitForSelector('#set-body .code-row');
      for (const v of await look()) rows.push({ theme, w, tab: 'work > file of a set', ...v });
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
      for (const v of await look()) rows.push({ theme, w, tab: 'work > hidden items', ...v });
      await panel.evaluate(async () => { await DFStore.deleteProject(window.madeSet.project); DF.state.project = null; });
    }
  }
  // The AI answer card on the CSS tab, with a checked answer, then with its Checks list open. It needs a
  // selected element, so it runs after the panels above, which are checked without one.
  for (const theme of ['dark', 'light']) {
    await panel.evaluate((t) => { document.documentElement.setAttribute('data-theme', t); }, theme);
    for (const w of [1280, 360]) {
      await panel.setViewportSize({ width: w, height: 800 });
      for (const stage of ['answer', 'checks']) {
        await panel.evaluate(async () => { const d = await call('selectBySelector', '#p'); DF.state.h = d.h; DF.state.info = d; show('css'); });
        await panel.evaluate(openAnswerCard, stage);
        const res = await panel.evaluate(async () => { const r = await window.axe.run(document, { resultTypes: ['violations'] }); return r.violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length, help: v.help, sample: v.nodes.slice(0, 2).map((n) => n.target.join(' ') + ' :: ' + (n.any[0] || n.all[0] || n.none[0] || {}).message) })); });
        for (const v of res) rows.push({ theme, w, tab: 'css > answer card (' + stage + ')', ...v });
      }
      // The same card inside the Audit tab's issue table (the test page has no lang attribute).
      for (const stage of ['answer', 'checks']) {
        await panel.evaluate(() => show('audit'));
        await panel.locator('#view button', { hasText: 'Accessibility' }).first().click();
        await panel.waitForSelector('#view .audit-issues', { timeout: 30000 });
        await panel.evaluate(openAnswerCard, { stage, where: 'audit' });
        const res = await panel.evaluate(async () => { const r = await window.axe.run(document, { resultTypes: ['violations'] }); return r.violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length, help: v.help, sample: v.nodes.slice(0, 2).map((n) => n.target.join(' ') + ' :: ' + (n.any[0] || n.all[0] || n.none[0] || {}).message) })); });
        for (const v of res) rows.push({ theme, w, tab: 'audit > answer card (' + stage + ')', ...v });
      }
      // In the Security findings, under the Perf vitals, under the Guide's question box and in the AI tab.
      for (const [tab, go] of [['security', async () => { SEC.tab = 'findings'; await show('security'); }], ['perf', () => show('perf')], ['guide', () => show('guide')], ['ai', () => show('ai')]])
        for (const stage of ['answer', 'checks']) {
          if (tab === 'security' && !(await panel.evaluate(() => !!SEC.report))) {
            await panel.evaluate(() => { SEC.view = 'setup'; SEC.report = null; show('security'); });
            await panel.check('#sec-lv-passive');
            await panel.click('button:has-text("Start scan")');
            await panel.waitForSelector('.sec-banner', { timeout: 120000 });
          }
          await panel.evaluate(go);
          await panel.evaluate(openAnswerCard, { stage, where: tab });
          const res = await panel.evaluate(async () => { const r = await window.axe.run(document, { resultTypes: ['violations'] }); return r.violations.map((v) => ({ id: v.id, impact: v.impact, n: v.nodes.length, help: v.help, sample: v.nodes.slice(0, 2).map((n) => n.target.join(' ') + ' :: ' + (n.any[0] || n.all[0] || n.none[0] || {}).message) })); });
          for (const v of res) rows.push({ theme, w, tab: tab + ' > answer card (' + stage + ')', ...v });
        }
    }
  }
  const bad = rows.filter((r) => r.impact === 'serious' || r.impact === 'critical' || process.argv.includes('--strict'));
  for (const r of rows) console.log(`${r.impact || '?'}\t${r.id}\t${r.tab}/${r.theme}/${r.w}px\t${plural(r.n, 'node')}\t${r.sample[0] || ''}`);
  console.log(`${plural(rows.length, 'violation')} across ${ids.length} panels, an open file and the answer card (CSS, Audit, Security, Perf, Guide and AI) x 2 themes x 2 widths`);
  process.exitCode = bad.length ? 1 : 0;
  await ctx.close(); srv.close(); fs.rmSync(dest, { recursive: true, force: true });
})().catch((e) => { console.error('ERR', e); process.exit(1); });
