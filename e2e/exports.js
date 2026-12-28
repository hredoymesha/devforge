#!/usr/bin/env node
/*
 * Browser tests for the Export tab (selected part, whole page, site ZIP) against the demo site:
 *   node e2e/exports.js
 * Same requirements as e2e/run.js (Playwright, Chromium, CHROME_PATH / PLAYWRIGHT_MODULE).
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const { startFixtures, FAKE } = require('./fixtures.js');
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');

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

async function launch(extDir, profile) {
  const ctx = await chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: null,
    executablePath: process.env.CHROME_PATH || chromium.executablePath(),
    args: ['--headless=new', '--no-sandbox', '--host-resolver-rules=MAP example.com 127.0.0.1', '--disable-extensions-except=' + extDir, '--load-extension=' + extDir],
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  return { ctx, sw, id: sw.url().split('/')[2] };
}

async function openPanel(env, targetUrl) {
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
    document.addEventListener('securitypolicyviolation', (e) =>
      window.__ttv.push(e.violatedDirective + ' ' + (e.sample || '') + ' [' + (e.sourceFile || 'no source') + ':' + e.lineNumber + ':' + e.columnNumber + ' blocked=' + e.blockedURI + ']')
    );
  });
  const errors = [];
  panel.on('pageerror', (e) => errors.push(e.message));
  await panel.goto(`chrome-extension://${env.id}/sidepanel.html`);
  await panel.evaluate((id) => {
    chrome.tabs.query = async () => [await chrome.tabs.get(id)];
  }, tabId);
  const close = panel.close.bind(panel);
  panel.close = async () => {
    const ttv = await panel.evaluate(() => window.__ttv || []).catch(() => []);
    // Exports parse page markup in the panel with the handler attributes renamed first, so there is
    // nothing the browser should report here.
    const failing = ttv;
    check('no Trusted Types violation in this panel session', failing.length === 0, plural(failing.length, 'refusal') + ', first 5: ' + failing.slice(0, 5).join(' | '));
    await close();
    await target.close();
  };
  return { target, panel, tabId, errors };
}


async function selectPart(panel, selector) {
  // The agent also tells the panel about a selection by message. Wait for that message to land
  // so it cannot overwrite the state set here after the test has moved on.
  const pick = () =>
    panel.evaluate(async (sel) => {
      const d = await call('selectBySelector', sel);
      DF.state.h = d.h;
      DF.state.info = d;
    }, selector);
  await pick();
  await panel.waitForTimeout(600);
  await pick();
}

async function saveDownload(panel, click, dir, name) {
  const [dl] = await Promise.all([panel.waitForEvent('download', { timeout: 60000 }), click()]);
  const file = path.join(dir, name || dl.suggestedFilename());
  await dl.saveAs(file);
  return file;
}
const zipList = (f) => execFileSync('unzip', ['-Z1', f]).toString().split('\n').filter(Boolean);
const zipRead = (f, p) => execFileSync('unzip', ['-p', f, p], { maxBuffer: 64 * 1024 * 1024 }).toString();

async function main() {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'devforge-exports-'));
  const fx = await startFixtures();
  const demo = `http://127.0.0.1:${fx.demo.port}/demo/`;
  const extDir = path.join(scratch, 'ext');
  fs.mkdirSync(extDir, { recursive: true });
  for (const f of EXT_FILES) fs.cpSync(path.join(root, f), path.join(extDir, f), { recursive: true });
  const mf = path.join(extDir, 'manifest.json');
  const m = JSON.parse(fs.readFileSync(mf, 'utf8'));
  m.host_permissions = ['<all_urls>'];
  fs.writeFileSync(mf, JSON.stringify(m));
  const env = await launch(extDir, path.join(scratch, 'profile'));
  try {
    console.log('\nExport: one part');
    const { panel, target, errors } = await openPanel(env, demo);
    await selectPart(panel, '#promo');
    // The blue selection box is hidden before a picture is taken. A scroll or a window resize during the
    // capture (the 3 widths) must not draw it again, or it shows up in preview.png.
    {
      const rect = await target.evaluate(() => {
        const r = document.querySelector('#promo').getBoundingClientRect();
        return { x: Math.max(0, r.x), y: Math.max(0, r.y), width: Math.min(r.width, 300), height: Math.min(r.height, 120) };
      });
      // Share of pixels tinted blue like the box (the test page itself has no blue in this area).
      const blueShare = (png) =>
        panel.evaluate(async (b64) => {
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
      const shown = await blueShare(await target.screenshot({ clip: rect }));
      await panel.evaluate(() => call('clearHighlight'));
      await target.waitForTimeout(150);
      await target.evaluate(() => {
        document.dispatchEvent(new Event('scroll'));
        window.dispatchEvent(new Event('resize'));
      });
      await target.waitForTimeout(250);
      const after = await blueShare(await target.screenshot({ clip: rect }));
      check('a hidden selection box stays hidden when the page scrolls or the window is resized', shown > 0.02 && after < shown / 10, JSON.stringify({ shown, after }));
    }
    await panel.evaluate(() => show('export'));
    await panel.waitForSelector('#el-zip');
    const zip = await saveDownload(panel, () => panel.click('#el-zip'), scratch);
    const names = zipList(zip);
    const has = (re) => names.some((n) => re.test(n));
    check('the ZIP holds HTML (outer, inner, standalone), CSS, JavaScript, data and a README', has(/\/README\.md$/) && has(/html\/outer\.html$/) && has(/html\/inner\.html$/) && has(/html\/standalone\.html$/) && has(/css\/styles\.css$/) && has(/css\/computed\.css$/) && has(/js\/handlers\.js$/) && has(/js\/inline-scripts\.js$/) && has(/js\/external-fragments\.js$/) && has(/data\/meta\.json$/), names.join(', '));
    const root0 = names.find((n) => /README\.md$/.test(n)).replace(/README\.md$/, '');
    const outer = zipRead(zip, root0 + 'html/outer.html');
    check('outer HTML is only the picked part, not the whole page', /id="promo"/.test(outer) && /Autumn blend/.test(outer) && !/About/.test(outer) && !/<nav/.test(outer), outer.slice(0, 300));
    const inner = zipRead(zip, root0 + 'html/inner.html');
    check('inner HTML leaves out the element itself', /promo-title/.test(inner) && !/id="promo"/.test(inner));
    const css = zipRead(zip, root0 + 'css/styles.css');
    check('CSS has the part\'s rules with their media query, animation and variables, and none of the rest', /\.promo/.test(css) && /@media/.test(css) && /@keyframes pulse/.test(css) && /--brand/.test(css) && !/\.top\b/.test(css), css.slice(0, 400));
    console.log('\nExport: generated Web Component');
    await panel.selectOption('#el-gen-target', 'webcomponent');
    const gen = await saveDownload(panel, () => panel.click('#el-gen'), scratch, 'component.zip');
    const genNames = zipList(gen);
    const genRoot = genNames.find((n) => /README\.md$/.test(n)).replace(/README\.md$/, '');
    const wcSource = zipRead(gen, genRoot + 'section-promo.js');
    check('the component ZIP holds one element file and a README that says where the code came from', /customElements\.define\('section-promo', SectionPromo\)/.test(wcSource) && /Generated by DevForge/.test(zipRead(gen, genRoot + 'README.md')), genNames.join(', '));
    const wcPage = await env.ctx.newPage();
    const wcErrors = [];
    wcPage.on('pageerror', (e) => wcErrors.push(e.message));
    await wcPage.setContent('<!doctype html><body></body>');
    await wcPage.addScriptTag({ content: wcSource });
    const shown = await wcPage.evaluate(() => {
      const el = document.querySelector('section-promo') || (document.body.append(document.createElement('section-promo')), document.querySelector('section-promo'));
      return { root: !!el.shadowRoot, text: el.shadowRoot ? el.shadowRoot.textContent.replace(/\s+/g, ' ').trim() : '' };
    });
    await wcPage.close();
    check('the Web Component draws the part in its shadow root and runs without errors', shown.root && /Autumn blend/.test(shown.text) && wcErrors.length === 0, JSON.stringify({ shown, wcErrors }));
    console.log('\nExport: three widths and media rules');
    const winSize = () => panel.evaluate(async () => {
      const w = await chrome.windows.getCurrent();
      return { width: w.width, height: w.height, state: w.state };
    });
    const sizeBefore = await winSize();
    // The side panel sits beside the active page in Chrome. In this test the panel is a tab, so the
    // demo page has to be the visible tab, or Chrome does not re-lay it out after a resize.
    await target.bringToFront();
    await panel.check('#opt-widths');
    const wz = await saveDownload(panel, () => panel.click('#el-zip'), scratch, 'widths.zip');
    await panel.uncheck('#opt-widths');
    const sizeAfter = await winSize();
    const wnames = zipList(wz);
    const wroot = wnames.find((n) => /README\.md$/.test(n)).replace(/README\.md$/, '');
    const shots = wnames.filter((n) => /preview-responsive\/\d+px\.png$/.test(n));
    check('three width previews are in the ZIP', shots.length === 3, wnames.join(', '));
    const media = JSON.parse(zipRead(wz, wroot + 'data/media-rules.json'));
    const mq = media.rules.find((r) => /max-width:\s*600px/.test(r.query));
    check('media rules list the 600px rule with its breakpoint', !!mq && mq.breakpoints[0].px === 600, JSON.stringify(media.rules));
    check('the rule is active at the narrow width and not at the wide one', media.widths && media.widths.length === 3 && media.widths[0].rulesActive.some((r) => r.query === mq.query && r.active === true) && media.widths[2].rulesActive.some((r) => r.query === mq.query && r.active === false), JSON.stringify(media.widths));
    check('the window is back to the size it had', media.window && media.window.restored === true && sizeAfter.width === sizeBefore.width && sizeAfter.height === sizeBefore.height && sizeAfter.state === sizeBefore.state, JSON.stringify({ sizeBefore, sizeAfter, window: media.window }));
    console.log('\nExport: compare two exports');
    await panel.evaluate(() => show('export'));
    await panel.setInputFiles('#cmp-a', zip);
    await panel.setInputFiles('#cmp-b', zip);
    await panel.click('#cmp-run');
    await panel.waitForSelector('#cmp-md');
    const same = await panel.textContent('#cmp-md');
    check('a ZIP compared with itself has no differences', /No differences in the compared files/.test(same) && /\| same \| \d+ \|/.test(same), same.slice(0, 300));
    await panel.setInputFiles('#cmp-a', zip);
    await panel.setInputFiles('#cmp-b', gen);
    await panel.click('#cmp-run');
    await panel.waitForFunction(() => /Compared/.test((document.querySelector('#cmp-md') || {}).textContent || ''));
    const diff = await panel.textContent('#cmp-md');
    check('two different exports list the files that were added and removed', /## Added files/.test(diff) && /## Removed files/.test(diff) && /section-promo\.js/.test(diff) && /assets\/01-hero\.png/.test(diff), diff.slice(0, 400));
    check('the comparison does not show the export time files', !/README\.md` \(text\)|- `README\.md`/.test(diff) && /Not compared \(they hold the export time\)/.test(diff), diff.slice(-300));
    console.log('\nBundle analysis');
    const DFZipNode = require('../lib/zip.js');
    const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const vlq = (n) => {
      let v = n < 0 ? (-n << 1) | 1 : n << 1;
      let out = '';
      do {
        let d = v & 31;
        v >>>= 5;
        if (v > 0) d |= 32;
        out += B64[d];
      } while (v > 0);
      return out;
    };
    // Line 0: "AAAA;BBBBBBBBB" maps 5 bytes to lodash and 9 bytes to a second lodash copy.
    // Line 1: 8 bytes of app code. Line 2 is the sourceMappingURL comment.
    // Columns restart on each line; sources, lines and columns are relative to the previous segment.
    const mappings = vlq(0) + vlq(0) + vlq(0) + vlq(0) + ',' + vlq(5) + vlq(1) + vlq(0) + vlq(0) + ';' + vlq(0) + vlq(1) + vlq(0) + vlq(0);
    const bundleCode = 'AAAA;BBBBBBBBB\nCCCCCCCC\n//# sourceMappingURL=app.bundle.js.map';
    const sources = ['node_modules/lodash/a.js', 'node_modules/x/node_modules/lodash/b.js', 'src/app.js'];
    const withText = { version: 3, sources, sourcesContent: ['a', 'b', 'c'], names: [], mappings };
    const noText = { version: 3, sources, names: [], mappings };
    const makeSite = async (map, file) => {
      const blob = DFZipNode.build([
        { path: 'site/app.bundle.js', data: bundleCode },
        { path: 'site/app.bundle.js.map', data: JSON.stringify(map) },
      ]);
      fs.writeFileSync(path.join(scratch, file), Buffer.from(await blob.arrayBuffer()));
      return path.join(scratch, file);
    };
    const siteWith = await makeSite(withText, 'site-with-text.zip');
    const siteNo = await makeSite(noText, 'site-no-text.zip');
    await panel.evaluate(() => show('site'));
    await panel.setInputFiles('#site-bundle-zip', siteWith);
    await panel.click('#site-bundle-run');
    await panel.waitForSelector('#site-bundle-out .card');
    const bundleText = await panel.textContent('#site-bundle-out');
    check('bundle analysis lists each original file with its bytes', /node_modules\/lodash\/a\.js/.test(bundleText) && /src\/app\.js/.test(bundleText) && /\b5\b/.test(bundleText) && /\b9\b/.test(bundleText), bundleText.slice(0, 400));
    check('bundle analysis reports a package in two folders as a duplicate', /Package in more than one folder/.test(bundleText) && /lodash/.test(bundleText) && /No package appears/.test(bundleText) === false, bundleText.slice(-400));
    await panel.setInputFiles('#site-bundle-zip', siteNo);
    await panel.click('#site-bundle-run');
    await panel.waitForFunction(() => /None of these source maps/.test((document.querySelector('#site-bundle-out') || {}).textContent || ''));
    const noTextOut = await panel.textContent('#site-bundle-out');
    check('a map without embedded source text is said so, and the file names still come from the map', /None of these source maps includes the original source text/.test(noTextOut) && /node_modules\/lodash\/a\.js/.test(noTextOut), noTextOut.slice(0, 300));
    // A part that does not apply (fewer than 50 files, no notes) is left out, not written as "null".
    const strayText = await panel.evaluate(() => [...document.querySelector('#site-bundle-out').childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue));
    check('bundle analysis shows no stray "null" text', strayText.length === 0 && !/\bnull\b/.test(bundleText) && !/\bnull\b/.test(noTextOut), JSON.stringify(strayText));
    await panel.evaluate(() => show('export'));
    console.log('\nExport: encrypted ZIP and the offline decrypt page');
    const PASS = 'correct horse battery';
    await panel.evaluate(() => show('export'));
    await panel.check('#opt-encrypt');
    await panel.fill('#enc-pass', 'too short');
    await panel.fill('#enc-pass2', 'too short');
    await panel.click('#el-zip');
    await new Promise((r) => setTimeout(r, 400));
    check('a passphrase shorter than 12 characters is refused before anything is written', (await panel.evaluate(() => document.querySelector('#enc-pass').value)) === 'too short');
    await panel.fill('#enc-pass', PASS);
    await panel.fill('#enc-pass2', PASS + '!');
    await panel.click('#el-zip');
    await new Promise((r) => setTimeout(r, 400));
    check('two passphrases that do not match are refused', (await panel.evaluate(() => document.querySelector('#enc-pass').value)) === PASS);
    await panel.fill('#enc-pass2', PASS);
    const [edl] = await Promise.all([panel.waitForEvent('download', { timeout: 60000 }), panel.click('#el-zip')]);
    const encFile = path.join(scratch, 'part-export.zip.devforge-enc');
    await edl.saveAs(encFile);
    const encText = fs.readFileSync(encFile, 'utf8');
    check('the encrypted ZIP is a sealed file that does not show the page or its file names', edl.suggestedFilename().endsWith('.zip.devforge-enc') && !encText.includes('README.md') && !encText.includes('Autumn blend'), edl.suggestedFilename());
    await panel.check('#opt-encrypt');
    await panel.uncheck('#opt-encrypt');
    const DFEnc = require('../lib/encexport.js');
    const DFZipE = require('../lib/zip.js');
    const plainZip = await DFZipE.read(await DFEnc.decrypt(encText, PASS));
    check('the sealed file opens with the passphrase, and the ZIP inside has the export files', plainZip.files.some((f) => /\/README\.md$/.test(f.path)) && plainZip.files.some((f) => /html\/outer\.html$/.test(f.path)), plainZip.files.map((f) => f.path).join(', ').slice(0, 200));

    const tool = await env.ctx.newPage();
    const toolRequests = [];
    tool.on('request', (r) => toolRequests.push(r.url()));
    await tool.goto('file://' + path.join(root, 'tools', 'decrypt.html'));
    await tool.setInputFiles('#file', encFile);
    await tool.fill('#pass', 'a wrong passphrase');
    await tool.click('button[type=submit]');
    await tool.waitForSelector('#error:not([hidden])', { timeout: 60000 });
    const wrongMsg = await tool.textContent('#error');
    check('the decrypt page refuses a wrong passphrase with one clear message and no file', wrongMsg === DFEnc.WRONG && (await tool.locator('#result a').count()) === 0, wrongMsg);
    await tool.fill('#pass', PASS);
    await tool.click('button[type=submit]');
    await tool.waitForSelector('#result a', { timeout: 60000 });
    const [tdl] = await Promise.all([tool.waitForEvent('download'), tool.click('#result a')]);
    const decFile = path.join(scratch, 'decrypted.zip');
    await tdl.saveAs(decFile);
    check('the decrypt page saves the original ZIP under its original name', tdl.suggestedFilename() === 'part-export.zip', tdl.suggestedFilename());
    const decBytes = fs.readFileSync(decFile);
    const origBytes = Buffer.from(await DFEnc.decrypt(encText, PASS));
    check('the decrypted bytes are the same as the sealed plaintext', decBytes.equals(origBytes));
    check('the decrypt page made no request to the network', toolRequests.every((u) => /^(file|blob|data):/.test(u)), toolRequests.filter((u) => !/^(file|blob|data):/.test(u)).join(' | '));
    await tool.close();

    console.log('\nExport: encrypted ZIP sealed with the Owner key');
    const OWNER_PASS = 'blue kettle under the stairs';
    await panel.evaluate(() => show('export'));
    await panel.check('#opt-encrypt');
    const lockedOpt = await panel.$eval('#enc-method option[value=owner]', (o) => [o.disabled, o.textContent]);
    // "with" and its choice box stay on one line in both states (the locked text is longer).
    const oneLine = () => panel.evaluate(() => { const l = document.querySelector('.enc-with'), sel = l.querySelector('select'); const r = document.createRange(); r.setStart(l.firstChild, 0); r.setEnd(l.firstChild, 4); return Math.abs(r.getBoundingClientRect().top + r.getBoundingClientRect().height / 2 - (sel.getBoundingClientRect().top + sel.getBoundingClientRect().height / 2)) < 4; });
    const vp = panel.viewportSize();
    await panel.setViewportSize({ width: 360, height: vp ? vp.height : 900 });
    const boxWidth = () => panel.evaluate(() => Math.round(document.querySelector('#enc-method').getBoundingClientRect().width));
    const lineLocked = await oneLine();
    const widthLocked = await boxWidth();
    check('with Owner mode not set up or locked, the Owner key choice is off and says why', lockedOpt[0] === true && lockedOpt[1] === 'my Owner key (unlock Owner mode first)', JSON.stringify(lockedOpt));
    await panel.evaluate((p) => DFOwnerSession.setup(p), OWNER_PASS);
    await panel.waitForFunction(() => !document.querySelector('#enc-method option[value=owner]').disabled, null, { timeout: 5000 }).catch(() => {});
    await panel.selectOption('#enc-method', 'owner');
    check('"with" and the choice box share one line, locked and unlocked', lineLocked && (await oneLine()));
    const widthOwner = await boxWidth();
    check('the choice box keeps its width when the choice changes', Math.abs(widthLocked - widthOwner) <= 1, widthLocked + ' / ' + widthOwner);
    if (vp) await panel.setViewportSize(vp);
    const ownerView = await panel.evaluate(() => [document.querySelector('#enc-pass').closest('label').hidden, document.querySelector('#enc-owner-note').hidden]);
    check('choosing the Owner key hides the passphrase boxes and says which passphrase opens the file', ownerView[0] === true && ownerView[1] === false, JSON.stringify(ownerView));
    const [odl] = await Promise.all([panel.waitForEvent('download', { timeout: 60000 }), panel.click('#el-zip')]);
    const ownerFile = path.join(scratch, 'part-owner.zip.devforge-enc');
    await odl.saveAs(ownerFile);
    const ownerText = fs.readFileSync(ownerFile, 'utf8');
    const ownerHead = JSON.parse(ownerText);
    const vault = await env.sw.evaluate(() => chrome.storage.local.get('ownerVault').then((r) => r.ownerVault.vault));
    check('the file is sealed with the Owner key: version 2, the Owner salt, no verifier, no page text', ownerHead.version === 2 && ownerHead.sealedWith === 'owner' && ownerHead.kdf.salt === vault.salt && !ownerText.includes(vault.verifier) && !ownerText.includes('README.md') && !ownerText.includes('Autumn blend'));
    const ownerZip = await DFZipE.read(await DFEnc.decrypt(ownerText, OWNER_PASS));
    check('the Owner passphrase opens it, and the ZIP inside has the export files', ownerZip.files.some((f) => /\/README\.md$/.test(f.path)), ownerZip.files.map((f) => f.path).join(', ').slice(0, 200));
    await panel.evaluate(() => DFOwnerSession.lock());
    await panel.waitForFunction(() => document.querySelector('#enc-method').value === 'passphrase', null, { timeout: 5000 }).catch(() => {});
    check('locking Owner mode switches the choice back to a passphrase', await panel.evaluate(() => document.querySelector('#enc-method').value === 'passphrase' && document.querySelector('#enc-method option[value=owner]').disabled && !document.querySelector('#enc-pass').closest('label').hidden));
    await panel.uncheck('#opt-encrypt');

    const tool2 = await env.ctx.newPage();
    const tool2Requests = [];
    tool2.on('request', (r) => tool2Requests.push(r.url()));
    await tool2.goto('file://' + path.join(root, 'tools', 'decrypt.html'));
    await tool2.setInputFiles('#file', ownerFile);
    await tool2.waitForFunction(() => /^Owner passphrase/.test(document.querySelector('#pass-label').textContent), null, { timeout: 10000 }).catch(() => {});
    check('the decrypt page asks for the Owner passphrase for such a file', /^Owner passphrase/.test(await tool2.textContent('#pass-label')));
    await tool2.fill('#pass', 'a wrong passphrase');
    await tool2.click('button[type=submit]');
    await tool2.waitForSelector('#error:not([hidden])', { timeout: 60000 });
    check('a wrong Owner passphrase gives the one message and no file', (await tool2.textContent('#error')) === DFEnc.WRONG && (await tool2.locator('#result a').count()) === 0);
    await tool2.fill('#pass', OWNER_PASS);
    await tool2.click('button[type=submit]');
    await tool2.waitForSelector('#result a', { timeout: 60000 });
    const [t2dl] = await Promise.all([tool2.waitForEvent('download'), tool2.click('#result a')]);
    const dec2 = path.join(scratch, 'decrypted-owner.zip');
    await t2dl.saveAs(dec2);
    check('the decrypt page opens it with the Owner passphrase, offline', fs.readFileSync(dec2).equals(Buffer.from(await DFEnc.decrypt(ownerText, OWNER_PASS))) && tool2Requests.every((u) => /^(file|blob|data):/.test(u)));
    await tool2.setInputFiles('#file', encFile);
    await tool2.waitForFunction(() => document.querySelector('#pass-label').textContent === 'Passphrase', null, { timeout: 10000 }).catch(() => {});
    check('for a passphrase file the label goes back to "Passphrase"', (await tool2.textContent('#pass-label')) === 'Passphrase');
    await tool2.close();
    await env.sw.evaluate(() => chrome.storage.local.remove(['ownerVault', 'ownerSealed', 'ownerOrigins']));

    console.log('\nExport: resources that load after the page');
    const late = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/late-demo/`);
    await late.panel.evaluate(() => show('export'));
    await late.panel.click('#el-late-start');
    await late.target.waitForFunction(() => window.lateRan === true, null, { timeout: 20000 });
    await late.target.click('#css');
    await late.target.click('#data');
    await new Promise((r) => setTimeout(r, 800));
    await late.target.bringToFront();
    await selectPart(late.panel, '#title');
    await late.panel.evaluate(() => show('export'));
    await late.panel.check('#opt-late');
    const [ldl] = await Promise.all([late.panel.waitForEvent('download', { timeout: 60000 }), late.panel.click('#el-zip')]);
    const lateFile = path.join(scratch, 'late-export.zip');
    await ldl.saveAs(lateFile);
    const lateNames = zipList(lateFile);
    const lateRoot = lateNames.find((n) => /README\.md$/.test(n)).replace(/README\.md$/, '');
    check('the script and the stylesheet that loaded after the first render are in the export', lateNames.some((n) => n.includes('loaded-later/js/') && /late\.js$/.test(n)) && lateNames.some((n) => n.includes('loaded-later/css/') && /late\.css$/.test(n)), lateNames.filter((n) => n.includes('loaded-later')).join(', '));
    const lateList = JSON.parse(zipRead(lateFile, lateRoot + 'data/loaded-later.json'));
    check('the list says watching was on, and that the data request is listed but not sent again', lateList.watching === true && lateList.items.some((x) => /data\.json$/.test(x.url) && /^listed, not saved: an API/.test(x.status)), JSON.stringify(lateList.items).slice(0, 300));
    check('every late resource has a status, saved or the reason it was not', lateList.items.length > 0 && lateList.items.every((x) => typeof x.status === 'string' && x.status.length > 0));
    await late.target.close();
    await late.panel.close();
    console.log('\nExport: late resources in the Site ZIP');
    const lateSite = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/late-demo/`);
    await lateSite.panel.evaluate(() => show('site'));
    await lateSite.panel.evaluate(() => call('lateStart'));
    await lateSite.target.waitForFunction(() => window.lateRan === true, null, { timeout: 20000 });
    await lateSite.target.click('#css');
    await lateSite.target.click('#data');
    await new Promise((r) => setTimeout(r, 800));
    await lateSite.panel.click('button:has-text("Scan this page")');
    await lateSite.panel.waitForSelector('#site-go', { timeout: 60000 });
    await lateSite.panel.check('label:has-text("resources that load after the page") input');
    const lsZip = await saveDownload(lateSite.panel, () => lateSite.panel.click('#site-go'), scratch, 'late-site.zip');
    const lsNames = zipList(lsZip);
    check('the Site ZIP holds the late script and stylesheet', lsNames.some((n) => /late-demo\/late\.js$/.test(n)) && lsNames.some((n) => /late-demo\/late\.css$/.test(n)), lsNames.slice(0, 12).join(', '));
    const lsReport = zipRead(lsZip, lsNames.find((n) => /_devforge\/report\.json$/.test(n)));
    const lsItems = JSON.parse(lsReport).resources || [];
    check('the Site report lists the data request from the page, as an API call that is not sent again', lsItems.some((x) => /data\.json$/.test(x.url) && x.kind === 'api' && x.status === 'skipped'), JSON.stringify(lsItems.filter((x) => /data\.json/.test(x.url))));
    await lateSite.target.close();
    await lateSite.panel.close();

    const handlers = zipRead(zip, root0 + 'js/handlers.js');
    check('inline handler attributes are saved', /onclick/.test(handlers) && /buy\(/.test(handlers));
    const inlineJs = zipRead(zip, root0 + 'js/inline-scripts.js');
    check('inline scripts: the function the handler calls and the click listener on the part', /function buy/.test(inlineJs) && /promo-title/.test(inlineJs));
    const ext = zipRead(zip, root0 + 'js/external-fragments.js');
    check('script files: only code that refers to the part is included', /highlightBuy|#promo/.test(ext) && !/formatPrice/.test(ext) && !/unrelatedHelper/.test(ext), ext.slice(0, 500));
    const svg1 = has(/html\/svg\/01\.svg$/) ? zipRead(zip, root0 + 'html/svg/01.svg') : '';
    check('inline SVG is saved as its own file, with its markup', /^<svg[^>]*aria-label="Arrow"[^>]*>\s*<path d="M3 12h18"/.test(svg1) && /<\/svg>\s*$/.test(svg1), svg1.slice(0, 120));
    const textFiles = names.filter((n) => /\.(md|html|css|js|json|txt|svg)$/.test(n));
    const objText = textFiles.filter((n) => zipRead(zip, n).includes('[object Object]'));
    check('no text file in the ZIP holds "[object Object]"', textFiles.length > 5 && !objText.length, objText.join(', '));
    check('JSON-LD of the page is not mixed into a part that does not contain it', !has(/data\/json-ld\.json$/));
    check('images are downloaded', has(/assets\/\d+-bean\.png$/), names.join(', '));
    const readme = zipRead(zip, root0 + 'README.md');
    check('README describes this part in plain words and lists the files', /#promo/.test(readme) && /Autumn blend/.test(readme) && /subscribe/.test(readme) && /html\/outer\.html/.test(readme) && /not here/i.test(readme), readme.slice(0, 600));

    const css1 = await saveDownload(panel, () => panel.click('#el-css'), scratch, 'single.css');
    check('CSS button gives the same stylesheet as the ZIP', /\.promo/.test(fs.readFileSync(css1, 'utf8')));
    const js1 = await saveDownload(panel, () => panel.click('#el-js'), scratch, 'single.js');
    check('JavaScript button combines handlers, inline scripts and script-file fragments', /function buy/.test(fs.readFileSync(js1, 'utf8')) && /highlightBuy/.test(fs.readFileSync(js1, 'utf8')));
    const doc1 = await saveDownload(panel, () => panel.click('#el-doc'), scratch, 'single.md');
    check('Documentation button gives the README', /^# /.test(fs.readFileSync(doc1, 'utf8')));
    const std = zipRead(zip, root0 + 'html/standalone.html');
    check('standalone page has no scripts or inline handlers', !/<script/i.test(std) && !/onclick=/i.test(std));
    // Opened from the unpacked ZIP with no network, the page uses the saved pictures and fonts.
    const unpacked = fs.mkdtempSync(path.join(scratch, 'unzip-'));
    execFileSync('unzip', ['-q', zip, '-d', unpacked]);
    const offline = await env.ctx.newPage();
    const asked = [];
    await offline.route('**/*', (r) => (r.request().url().startsWith('file:') ? r.continue() : (asked.push(r.request().url()), r.abort())));
    await offline.goto('file://' + path.join(unpacked, root0, 'html/standalone.html'));
    const seen = await offline.evaluate(async () => {
      // The test part does not use the font itself, so ask for it: this only works if the file is found.
      await document.fonts.load('16px Brand').catch(() => {});
      await document.fonts.ready;
      await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
      return { imgs: [...document.images].map((i) => [i.getAttribute('src'), i.naturalWidth]), fonts: [...document.fonts].map((f) => f.family.replace(/"/g, '') + ':' + f.status) };
    });
    await offline.close();
    check('standalone.html opened from the ZIP without network shows the saved picture', seen.imgs.length > 0 && seen.imgs.every((x) => x[1] > 0 && /^\.\.\/assets\//.test(x[0])), JSON.stringify(seen.imgs) + ' asked: ' + asked.slice(0, 3).join(' '));
    check('…and uses the saved web font', seen.fonts.some((f) => f === 'Brand:loaded'), seen.fonts.join(', ') + ' / ' + (css.match(/@font-face[^}]*\}/) || ['no @font-face'])[0].replace(/\s+/g, ' '));

    console.log('\nExport: shadow DOM, srcset, posters, pseudo-elements, inherited styles');
    const rich = `http://127.0.0.1:${fx.demo.port}/demo/rich`;
    const rp = await openPanel(env, rich);
    await selectPart(rp.panel, '#rich');
    await rp.panel.evaluate(() => show('export'));
    await rp.panel.waitForSelector('#el-zip');
    const rzip = await saveDownload(rp.panel, () => rp.panel.click('#el-zip'), scratch, 'rich.zip');
    const rn = zipList(rzip);
    const rroot = rn.find((n) => /README\.md$/.test(n)).replace(/README\.md$/, '');
    const rh = (re) => rn.some((n) => re.test(n));
    const shadowHtml = rh(/html\/with-shadow-dom\.html$/) ? zipRead(rzip, rroot + 'html/with-shadow-dom.html') : '';
    check('open shadow root content is written out as declarative shadow DOM', /shadowrootmode="open"/.test(shadowHtml) && /class="inner"/.test(shadowHtml) && /class="go"/.test(shadowHtml) && /Hello/.test(shadowHtml), shadowHtml.slice(0, 400));
    const shadowCss = rh(/css\/shadow-dom\.css$/) ? zipRead(rzip, rroot + 'css/shadow-dom.css') : '';
    check('styles inside the shadow root are saved separately', /\.inner/.test(shadowCss) && /shadow-bg\.png/.test(shadowCss), shadowCss.slice(0, 300));
    const std2 = zipRead(rzip, rroot + 'html/standalone.html');
    check('standalone page keeps the shadow content and still has no scripts', /shadowrootmode/.test(std2) && !/<script/i.test(std2));
    const rassets = JSON.parse(zipRead(rzip, rroot + 'data/assets.json'));
    const urls = rassets.assets.map((a) => a.url).join('\n');
    for (const [label, re] of [['every srcset candidate', /bean-2x\.png/], ['the video poster', /poster\.png/], ['an inline-style background', /badge\.png/], ['a CSS mask image', /mask\.png/], ['generated ::before content', /icon-before\.png/], ['an image inside the shadow root', /shadow-bg\.png/], ['the video source', /clip\.mp4/]])
      check('assets include ' + label, re.test(urls), urls);
    // A srcset may leave out the space after a comma, and a picture address may hold commas (image CDNs).
    check('assets read a srcset with no space after the comma, and an address with commas in it', /\/demo\/img\/tight-2x\.png$/m.test(urls) && /\/demo\/img\/w_40,h_40\/cdn\.png$/m.test(urls) && !/\d[wx],/.test(urls), urls);
    const outer2 = zipRead(rzip, rroot + 'html/outer.html');
    check('the saved HTML points both candidates of such a srcset at the saved files', /srcset="\.\.\/assets\/\d+-tight-1x\.png 1x, \.\.\/assets\/\d+-tight-2x\.png 2x"/.test(outer2) && /srcset="\.\.\/assets\/[^" ,]*cdn\.png 2x"/.test(outer2), (outer2.match(/srcset="[^"]*"/g) || []).join('\n'));
    const siteRes = await rp.panel.evaluate(() => call('siteResources').then((r) => (Array.isArray(r) ? r : r.resources || []).map((x) => x.url)));
    check('the site file list reads such a srcset the same way', siteRes.some((u) => /\/demo\/img\/tight-2x\.png$/.test(u)) && siteRes.some((u) => /\/demo\/img\/w_40,h_40\/cdn\.png$/.test(u)) && !siteRes.some((u) => /\d[wx],|\/h_40\/cdn|w_40$/.test(u) && !/w_40,h_40\/cdn\.png$/.test(u)), siteRes.filter((u) => /tight|cdn|w_40|h_40/.test(u)).join('\n'));
    check('images are downloaded into assets/ and the unreachable video is reported, not hidden', rh(/assets\/\d+-bean-2x\.png$/) && rh(/assets\/\d+-poster\.png$/) && rassets.downloads.some((d) => /clip\.mp4/.test(d.url) && /failed|HTTP/.test(d.status)), JSON.stringify(rassets.downloads).slice(0, 500));
    const pseudo = JSON.parse(zipRead(rzip, rroot + 'data/pseudo-elements.json'));
    check('generated ::before content is listed', pseudo.some((x) => x.pseudo === '::before' && /icon-before/.test(x.content)), JSON.stringify(pseudo));
    const fwa = JSON.parse(zipRead(rzip, rroot + 'data/framework-attributes.json'));
    check('framework attributes are reported and kept in the HTML', fwa['data-v-7ba5bd90'] === 1 && /data-v-7ba5bd90/.test(zipRead(rzip, rroot + 'html/outer.html')), JSON.stringify(fwa));
    const ctxHtml = zipRead(rzip, rroot + 'html/in-context.html');
    check('in-context HTML wraps the part in its ancestors', /<main>/.test(ctxHtml) && /<body/.test(ctxHtml) && /<\/main>/.test(ctxHtml) && /id="rich"/.test(ctxHtml), ctxHtml.slice(0, 300));
    const outerRich = zipRead(rzip, rroot + 'html/outer.html');
    check('formatted code is indented over several lines', outerRich.split('\n').length > 8 && /\n {2,}</.test(outerRich));
    check('selectors, accessibility info, matched rules and a preview picture are included', rh(/data\/selectors\.txt$/) && rh(/data\/accessibility\.json$/) && rh(/css\/matched-rules\.json$/) && rh(/preview\.png$/), rn.join(', '));
    check('selectors file has a CSS selector, an XPath and a JS path', /#rich/.test(zipRead(rzip, rroot + 'data/selectors.txt')) && /XPath:/.test(zipRead(rzip, rroot + 'data/selectors.txt')) && /JS path: document\.querySelector/.test(zipRead(rzip, rroot + 'data/selectors.txt')));
    const rrd = zipRead(rzip, rroot + 'README.md');
    check('README mentions shadow roots, generated content and framework attributes', /shadow root/.test(rrd) && /generated content/.test(rrd) && /framework attributes/.test(rrd), rrd.slice(0, 700));

    await selectPart(rp.panel, '.note');
    await rp.panel.evaluate(() => show('export'));
    await rp.panel.waitForSelector('#el-zip');
    const nzip = await saveDownload(rp.panel, () => rp.panel.click('#el-zip'), scratch, 'note.zip');
    const nroot = zipList(nzip).find((n) => /README\.md$/.test(n)).replace(/README\.md$/, '');
    const inh = JSON.parse(zipRead(nzip, nroot + 'css/inherited.json'));
    check('inherited styles name the ancestor that sets them', inh.some((x) => /rich/.test(x.from) && /Georgia/.test(x.set['font-family'] || '')), JSON.stringify(inh).slice(0, 400));
    check('CSS of a small part leaves out the rules of the other parts', !/unrelated-sheet-rule/.test(zipRead(nzip, nroot + 'css/styles.css')));
    check('no page errors on the rich page', rp.errors.length === 0, rp.errors.join(' | '));
    await rp.panel.close();

    // A part whose best selector holds a CSS escape (an id or a Tailwind class with a colon in it):
    // the JS path line must still find it when pasted into the console.
    console.log('\nExport: JS path for a selector with a CSS escape');
    const ep = await openPanel(env, rich);
    await ep.target.evaluate(() => {
      const d = document.createElement('div');
      d.id = 'tw:card';
      d.textContent = 'Card';
      document.body.append(d);
    });
    await selectPart(ep.panel, '#tw\\:card');
    await ep.panel.evaluate(() => show('export'));
    await ep.panel.waitForSelector('#el-zip');
    const ezip = await saveDownload(ep.panel, () => ep.panel.click('#el-zip'), scratch, 'escaped.zip');
    const esel = zipRead(ezip, zipList(ezip).find((n) => /data\/selectors\.txt$/.test(n)));
    const jsArg = (esel.match(/^JS path: document\.querySelector\((.*)\)$/m) || [])[1] || '';
    let found;
    try {
      found = await ep.target.evaluate((s) => (document.querySelector(s) || {}).id || 'nothing', vm.runInNewContext(jsArg));
    } catch (e) {
      found = String(e.message || e);
    }
    check('the JS path finds a part whose selector has a CSS escape', /\\/.test(jsArg) && found === 'tw:card', found + ' | ' + esel);
    await ep.panel.close();

    console.log('\nExport: whole page');
    await selectPart(panel, 'body');
    await panel.evaluate(() => show('export'));
    await panel.waitForSelector('#el-zip');
    const pageZip = await saveDownload(panel, () => panel.click('#el-zip'), scratch, 'page.zip');
    const pn = zipList(pageZip);
    const ph = (re) => pn.some((n) => re.test(n));
    check('selecting the whole page exports the page: HTML, scripts, styles, maps, manifest, service worker', ph(/html\/rendered\.html$/) && ph(/js\/.*app\.js$/) && ph(/js\/.*lazy\.js$/) && ph(/css\/.*site\.css$/) && ph(/sourcemaps\//) && ph(/app\/.*manifest/) && ph(/app\/.*sw/), pn.join(', '));
    const pr = zipRead(pageZip, pn.find((n) => /README\.md$/.test(n)));
    check('the page README says it covers the whole page', /whole page/i.test(pr) && /Harbor Coffee/.test(pr));

    console.log('\nExport: download all site files as a ZIP');
    await panel.evaluate(() => show('site'));
    await panel.waitForSelector('#site-go');
    const siteZip = await saveDownload(panel, () => panel.click('#site-go'), scratch, 'site.zip');
    const sn = zipList(siteZip);
    const sh = (re) => sn.some((n) => re.test(n));
    check('site ZIP has the rendered page, the original HTML, scripts, styles, fonts/images and a report', sh(/^index\.html$/) && sh(/^_original\/page\.html$/) && sh(/app\.js$/) && sh(/lazy\.js$/) && sh(/site\.css$/) && sh(/bean\.png$/) && sh(/^_devforge\/report\.json$/), sn.join(', '));
    check('site ZIP has every inline script and style as a file', sh(/^inline\/script-001\.js$/) && sh(/^inline\/style-001\.css$/));
    check('site ZIP recovers original sources from source maps', sh(/^_sourcemaps\//), sn.filter((n) => /map/i.test(n)).join(', '));
    check('site ZIP has the web app manifest and the service worker script', sh(/manifest/) && sh(/sw\.js$/), sn.filter((n) => /manifest|sw/.test(n)).join(', '));
    check('site ZIP has page data, structured data, README.md and an overview', sh(/^data\/page\.json$/) && sh(/^data\/json-ld\.json$/) && sh(/^README\.md$/) && sh(/^docs\/OVERVIEW\.md$/), sn.join(', '));
    const verbose = execFileSync('unzip', ['-v', siteZip]).toString();
    check('the Site ZIP deflates text files and stores images and fonts as they are', /Defl:N\s.*\.js\b/.test(verbose) && /Stored\s.*\.png\b/.test(verbose) && /Stored\s.*\.woff2\b/.test(verbose), verbose.slice(0, 600));
    check('the compressed Site ZIP passes the system integrity test', (() => { try { execFileSync('unzip', ['-tq', siteZip]); return true; } catch (_) { return false; } })());
    const siteReadme = zipRead(siteZip, 'README.md');
    check('site README names the real counts and layout', /Harbor Coffee/.test(siteReadme) && /Saved: \d+ files/.test(siteReadme) && /docs\/OVERVIEW\.md/.test(siteReadme), siteReadme.slice(0, 500));
    const idx = zipRead(siteZip, 'index.html');
    // The panel renames handler attributes while it reads the page; the copy has to get them back as they were.
    check('index.html in the ZIP keeps the inline handler as the page had it', idx.includes(`onclick="buy('autumn')"`) && !/df-muted/.test(idx), (idx.match(/<button[^>]*>/g) || []).join(' '));
    check('index.html in the ZIP points at the local copy of the stylesheet', /href="[^"]*site\.css/.test(idx) && !/href="http:\/\/127\.0\.0\.1:\d+\/demo\/site\.css"/.test(idx), (idx.match(/<link[^>]*>/g) || []).join(' '));

    console.log('\nSite ZIP when the page agent returns nothing for the page');
    await panel.evaluate(async () => {
      await ensureAgent();
      await exec(() => {
        const real = window.__DF.elementFacts;
        window.__DF.elementFacts = (h) => (h === '@page' ? undefined : real(h));
      });
    });
    const bareZip = await saveDownload(panel, () => panel.click('#site-go'), scratch, 'site-no-facts.zip');
    const bn = zipList(bareZip);
    const bareReport = JSON.parse(zipRead(bareZip, '_devforge/report.json'));
    const pageData = bareReport.resources.filter((r) => r.kind === 'page-data');
    check('the report says why the page data is missing', pageData.length === 1 && pageData[0].status === 'failed' && /^The page agent returned nothing for this page/.test(pageData[0].reason), JSON.stringify(pageData));
    check('the page data and overview files are left out, the rest of the ZIP is still made', !bn.includes('data/page.json') && !bn.includes('docs/OVERVIEW.md') && bn.includes('index.html') && bn.includes('README.md') && bn.some((n) => /app\.js$/.test(n)), bn.join(', '));
    const bareReadme = zipRead(bareZip, 'README.md');
    check('the README falls back to the host name and lists the reason', /^# 127\.0\.0\.1/.test(bareReadme) && /The page agent returned nothing for this page/.test(bareReadme), bareReadme.slice(0, 300));

    check('no page errors in the panel', errors.length === 0, errors.join(' | '));
    await target.close();
    await panel.close();

    /* ---------- original files from maps written inside the script or stylesheet ---------- */
    console.log('\nInline source maps: Site ZIP, bundle analysis, page bundle');
    const im = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/demo/maps`);
    await im.panel.evaluate(() => show('site'));
    await im.panel.waitForSelector('#site-go');
    const mapSite = await saveDownload(im.panel, () => im.panel.click('#site-go'), scratch, 'inline-maps.zip');
    const mapNames = zipList(mapSite);
    for (const f of ['shop.ts', 'shop.scss', 'plain.ts']) {
      const at = mapNames.find((n) => n.startsWith('_sourcemaps/') && n.endsWith('/src/' + f));
      const body = at ? zipRead(mapSite, at) : 'not in the ZIP';
      check('the Site ZIP holds the original ' + f + ' from its inline map, letters intact', body.startsWith('// দোকান – café ' + f + '\n') && body.length > 3000, body.slice(0, 80));
    }
    check('an original file named by an external map is still there', mapNames.some((n) => /^_sourcemaps\/.*\/src\/app\.js$/.test(n)), mapNames.filter((n) => /map/.test(n)).join(', '));
    const mapRep = JSON.parse(zipRead(mapSite, '_devforge/report.json')).resources.filter((r) => r.kind === 'sourcemap');
    check('the report says which inline map could not be read', mapRep.filter((r) => r.status === 'extracted').length === 4 && mapRep.some((r) => r.status === 'failed' && /broken\.js/.test(r.url)), JSON.stringify(mapRep));
    check('the scripts themselves are saved as they came', zipRead(mapSite, mapNames.find((n) => /\/maps\/shop\.js$/.test(n))).startsWith('window.shop = 1;\n//# sourceMappingURL=data:application/json;charset=utf-8;base64,'));
    await im.panel.setInputFiles('#site-bundle-zip', mapSite);
    await im.panel.click('#site-bundle-run');
    await im.panel.waitForSelector('#site-bundle-out .card');
    const mapBundle = await im.panel.textContent('#site-bundle-out');
    check('bundle analysis reads the inline maps in that ZIP', /src\/shop\.ts/.test(mapBundle) && /src\/plain\.ts/.test(mapBundle) && /src\/app\.js/.test(mapBundle), mapBundle.slice(0, 400));
    await im.panel.evaluate(() => show('export'));
    await im.panel.waitForSelector('#bundle-maps');
    await im.panel.check('#bundle-maps');
    const mapPage = await saveDownload(im.panel, () => im.panel.click('#bundle-zip'), scratch, 'inline-maps-bundle.zip');
    const pageMaps = zipList(mapPage).filter((n) => /^sourcemaps\//.test(n)).map((n) => zipRead(mapPage, n));
    const readMap = (t) => { try { return JSON.parse(t); } catch (_) { return { sources: [], sourcesContent: ['not JSON'] }; } };
    for (const f of ['shop.ts', 'shop.scss', 'plain.ts']) {
      const mine = pageMaps.map(readMap).find((x) => x.sources[0] === 'src/' + f);
      check('the page bundle holds the inline map of ' + f + ', letters intact', !!mine && mine.sourcesContent[0].startsWith('// দোকান – café ' + f), mine ? mine.sourcesContent[0].slice(0, 60) : pageMaps.length + ' maps');
    }
    const mapItem = JSON.parse(zipRead(mapPage, '_manifest.json')).items.find((x) => x.id === 'maps');
    check('the page bundle lists the map it could not read and keeps the external one', pageMaps.length === 4 && mapItem.problems.length === 1 && /broken\.js/.test(mapItem.problems[0]), JSON.stringify(mapItem));
    check('no page errors with inline source maps', im.errors.length === 0, im.errors.join(' | '));
    await im.panel.close();

    /* ---------- preview on a page with smooth scrolling ---------- */
    // The part is scrolled into view before the picture. With "scroll-behavior: smooth" the scroll can
    // still be moving when the picture is taken, so the export has to wait until it stops.
    console.log('\nExport: preview on a page with smooth scrolling');
    const sm = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/demo/smooth`);
    const darkIn = (png) =>
      sm.panel.evaluate(async (b64) => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + b64;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const x = c.getContext('2d');
        x.drawImage(img, 0, 0);
        const px = x.getImageData(0, 0, img.width, img.height).data;
        let dark = 0;
        for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] < 200) dark++;
        return dark / (img.width * img.height);
      }, png.toString('base64'));
    for (const id of ['far', 'inner']) {
      // Back to the top at once (behavior 'instant' works in scrollTo on every version tested).
      await sm.target.evaluate(() => { scrollTo({ top: 0, behavior: 'instant' }); document.querySelector('#box').scrollTo({ top: 0, behavior: 'instant' }); });
      await selectPart(sm.panel, '#' + id);
      await sm.panel.evaluate(() => show('export'));
      await sm.panel.waitForSelector('#el-zip:not([disabled])');
      await sm.target.bringToFront();
      // Picking scrolls the page smoothly. Start that scroll again from the top and download at once,
      // while it is still moving.
      await sm.target.evaluate(() => { scrollTo({ top: 0, behavior: 'instant' }); document.querySelector('#box').scrollTo({ top: 0, behavior: 'instant' }); });
      await sm.panel.evaluate(async (sel) => { const d = await call('selectBySelector', sel); DF.state.h = d.h; DF.state.info = d; }, '#' + id);
      const smZip = await saveDownload(sm.panel, () => sm.panel.click('#el-zip'), scratch, 'smooth-' + id + '.zip');
      const pv = zipList(smZip).find((n) => /\/preview\.png$/.test(n));
      const share = pv ? await darkIn(execFileSync('unzip', ['-p', smZip, pv], { maxBuffer: 1 << 26 })) : 0;
      check(`the preview shows the heading on a smooth-scrolling ${id === 'far' ? 'page' : 'box'}`, share > 0.05, pv ? 'dark share ' + share.toFixed(3) : 'no preview.png');
    }
    // The page scrolls by itself while the picture is taken: the panel waits until it stands still.
    await selectPart(sm.panel, '#far');
    await sm.target.bringToFront();
    await sm.target.evaluate(() => window.glide());
    const glidePng = await sm.panel.evaluate(async () => {
      const png = await elpkgPreview(DF.state.h);
      return png ? btoa(String.fromCharCode(...png)) : '';
    });
    const glideShare = glidePng ? await darkIn(Buffer.from(glidePng, 'base64')) : 0;
    check('the preview waits for a page that is still scrolling by itself', glideShare > 0.05, 'dark share ' + glideShare.toFixed(3));
    // The Screenshot buttons wait the same way: the selected element, and the full page in slices.
    const shotShare = (mode, crop) =>
      sm.panel.evaluate(async ([m, c]) => {
        await sleep(150);
        await shot(m);
        const img = document.querySelector('#shot-out img');
        if (!img) return -1;
        await img.decode();
        const cv = document.createElement('canvas');
        const r = c || { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight };
        cv.width = r.w;
        cv.height = r.h;
        const x = cv.getContext('2d');
        x.drawImage(img, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
        const px = x.getImageData(0, 0, r.w, r.h).data;
        let dark = 0;
        for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] < 200) dark++;
        return dark / (r.w * r.h);
      }, [mode, crop]);
    await sm.target.evaluate(() => window.glide());
    const elShot = await shotShare('element');
    check('Screenshot, Selected element: waits for a page that is still scrolling', elShot > 0.05, 'dark share ' + elShot.toFixed(3));
    // Full page from far down: the first slice is at the top, and a smooth scroll there takes a while.
    // A slice taken before the page arrives shows the wrong part (here: no "Top Offers").
    await sm.target.evaluate(() => scrollTo({ top: 4000, behavior: 'instant' }));
    await sm.panel.evaluate(() => sleep(700));
    const tops = await sm.target.evaluate(() => ['#top', '#far'].map((s) => Math.round(document.querySelector(s).getBoundingClientRect().top + scrollY)));
    const topShot = await shotShare('full', { x: 250, y: tops[0], w: 224, h: 34 });
    check('Screenshot, Full page: the first slice waits until the page has scrolled to the top', topShot > 0.05, 'dark share in the top heading ' + topShot.toFixed(3));
    await sm.panel.evaluate(() => sleep(700));
    await sm.target.evaluate(() => window.glide());
    const fullShot = await shotShare('full', { x: 250, y: tops[1], w: 224, h: 34 });
    check('Screenshot, Full page: the slices line up while the page scrolls by itself', fullShot > 0.05, 'dark share in the heading area ' + fullShot.toFixed(3));
    // The window's scroll bar is not part of the page: a stitched picture would show a piece of it at the
    // right edge of every slice. The page background is #fff7f0 all the way to the right, except beside the
    // page's own scrolling box #box, whose scroll bar is part of the page.
    const boxRows = await sm.target.evaluate(() => { const r = document.querySelector('#box').getBoundingClientRect(); return [r.top + scrollY, r.bottom + scrollY, document.documentElement.clientWidth]; });
    const edge = await sm.panel.evaluate(async ([top, bottom, cw]) => {
      const img = document.querySelector('#shot-out img');
      await img.decode();
      const cv = document.createElement('canvas');
      cv.width = 3;
      cv.height = img.naturalHeight;
      const x = cv.getContext('2d');
      x.drawImage(img, img.naturalWidth - 3, 0, 3, img.naturalHeight, 0, 0, 3, img.naturalHeight);
      const px = x.getImageData(0, 0, 3, img.naturalHeight).data;
      const k = img.naturalWidth / cw;
      let off = 0;
      for (let i = 0; i < px.length; i += 4) {
        const row = Math.floor(i / 4 / 3) / k;
        if (row >= top - 1 && row <= bottom + 1) continue;
        if (Math.abs(px[i] - 255) + Math.abs(px[i + 1] - 247) + Math.abs(px[i + 2] - 240) > 12) off++;
      }
      return { off, n: px.length / 4, w: img.naturalWidth };
    }, boxRows);
    const bar = await sm.target.evaluate(() => innerWidth - document.documentElement.clientWidth);
    check('Screenshot, Full page: no piece of the scroll bar at the right edge', edge.off === 0, `${edge.off} of ${edge.n} edge pixels are not the page background; picture ${edge.w} px wide; scroll bar ${bar} px`);
    const leftover = await sm.target.evaluate(() => [document.documentElement.getAttribute('style'), document.body.getAttribute('style'), document.querySelector('#box').getAttribute('style'), getComputedStyle(document.documentElement).scrollBehavior]);
    check('the page keeps its own smooth scrolling and gets no style attribute from DevForge', leftover[0] === null && leftover[1] === null && leftover[2] === null && leftover[3] === 'smooth', JSON.stringify(leftover));
    await sm.panel.close();

    /* ---------- more files than an export downloads ---------- */
    console.log('\nExport: a part with more files than the download limit');
    const sz = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/demo/sizes`);
    await selectPart(sz.panel, '#many');
    await sz.panel.evaluate(() => show('export'));
    await sz.panel.waitForSelector('#el-zip:not([disabled])');
    await sz.target.bringToFront();
    const szZip = await saveDownload(sz.panel, () => sz.panel.click('#el-zip'), scratch, 'sizes.zip');
    const szNames = zipList(szZip);
    const szRoot = szNames.find((n) => /README\.md$/.test(n)).replace(/README\.md$/, '');
    const szAssets = JSON.parse(zipRead(szZip, szRoot + 'data/assets.json')).downloads;
    const limited = szAssets.filter((d) => /limit of 80 files/.test(d.status));
    check('the web font is saved even when the picture offers more sizes than the limit', szNames.some((n) => /assets\/\d+-brand\.woff2$/.test(n)), szNames.filter((n) => /assets\//.test(n)).slice(0, 5).join(', '));
    const shownSrc = await sz.target.evaluate(() => document.querySelector('#many img[srcset]').currentSrc.split('/').pop());
    check('the picture the page shows is saved before the other sizes', szNames.some((n) => n.endsWith('/assets/02-' + shownSrc)), shownSrc + ' / ' + szNames.filter((n) => /assets\/0[12]-/.test(n)).join(', '));
    check('80 files are saved and every one left out is listed with the reason', szNames.filter((n) => /\/assets\//.test(n)).length === 80 && limited.length === szAssets.length - 80 && limited.length > 0, szNames.filter((n) => /\/assets\//.test(n)).length + ' saved, ' + limited.length + ' listed as over the limit, ' + szAssets.length + ' in all');
    const szOuter = zipRead(szZip, szRoot + 'html/outer.html');
    check('an address with & in it (written &amp; in HTML) points at the saved file', /src="\.\.\/assets\/\d+-q\.png"/.test(szOuter) && !/q\.png\?w=48/.test(szOuter), (szOuter.match(/<img[^>]*q\.png[^>]*>/) || ['no img'])[0]);
    check('the README shows the files left out', /not downloaded: the limit of 80 files per export was reached/.test(zipRead(szZip, szRoot + 'README.md')));
    await sz.panel.close();
    await sz.target.close();

    /* ---------- full page with a fixed bar and a tall sticky box ---------- */
    console.log('\nScreenshot, Full page: fixed bar and sticky side box');
    const st = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/demo/sticky`);
    await st.target.bringToFront();
    await st.panel.evaluate(() => show('export'));
    await st.panel.waitForSelector('#shot-out', { state: 'attached' });
    const stRows = await st.panel.evaluate(async () => {
      await shot('full');
      const img = document.querySelector('#shot-out img');
      await img.decode();
      const cv = document.createElement('canvas');
      cv.width = img.naturalWidth;
      cv.height = img.naturalHeight;
      const x = cv.getContext('2d');
      x.drawImage(img, 0, 0);
      const k = img.naturalWidth / (await exec(() => document.documentElement.clientWidth));
      // For each page row (in CSS pixels): is the pixel at x=100 (the side box) green, at x=400 blue?
      const rows = [];
      for (let y = 0; y < img.naturalHeight / k; y += 5) {
        const a = x.getImageData(Math.round(100 * k), Math.round(y * k), 1, 1).data;
        const b = x.getImageData(Math.round(400 * k), Math.round(y * k), 1, 1).data;
        rows.push({ y, green: a[1] > 120 && a[0] < 60 && a[2] < 60, blue: b[2] > 200 && b[0] < 60 && b[1] < 60 });
      }
      return rows;
    });
    const blueBelow = stRows.filter((r) => r.y > 45 && r.blue).length;
    const side = stRows.filter((r) => r.y >= 45 && r.y <= 1335);
    const greenShare = side.filter((r) => r.green).length / side.length;
    check('the fixed bar shows once, at the top', stRows.some((r) => r.y < 35 && r.blue) && blueBelow === 0, blueBelow + ' rows of the bar further down');
    check('a sticky box taller than the window comes out whole', greenShare > 0.98, (greenShare * 100).toFixed(1) + '% of its rows');
    await st.panel.close();
    await st.target.close();

    /* ---------- one file per font face ---------- */
    console.log('\nExport: a font offered in several formats and weights');
    const ft = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/demo/fonts`);
    await ft.target.evaluate(() => document.fonts.ready);
    await selectPart(ft.panel, '#part');
    await ft.panel.evaluate(() => show('export'));
    await ft.panel.waitForSelector('#el-zip:not([disabled])');
    await ft.target.bringToFront();
    const ftZip = await saveDownload(ft.panel, () => ft.panel.click('#el-zip'), scratch, 'fonts.zip');
    const ftNames = zipList(ftZip);
    const ftRoot = ftNames.find((n) => /README\.md$/.test(n)).replace(/README\.md$/, '');
    const ftData = JSON.parse(zipRead(ftZip, ftRoot + 'data/assets.json'));
    const fontFiles = ftNames.filter((n) => /assets\/.*brand-\d+\./.test(n)).map((n) => n.split('/').pop());
    check('only the woff2 of each font face is downloaded, not the older formats', fontFiles.length === 2 && fontFiles.every((n) => /\.woff2$/.test(n)) && !ftData.downloads.some((d) => /brand-\d+\.(woff|ttf)$/.test(d.url)), fontFiles.join(', '));
    const used = ftData.assets.find((a) => /brand-400\.woff2$/.test(a.url)), unused = ftData.assets.find((a) => /brand-900\.woff2$/.test(a.url));
    // Saved files are numbered in the order they were downloaded (01-, 02-, …).
    const order = (w) => parseInt(fontFiles.find((n) => n.includes('brand-' + w)) || 'NaN', 10);
    check('a weight the page never loaded is marked so and saved after the used one', !!used && !!unused && used.via === '@font-face' && /not loaded/.test(unused.via) && order(400) < order(900), JSON.stringify({ used, unused, fontFiles }));
    const ftCss = zipRead(ftZip, ftRoot + 'css/styles.css');
    check('the exported CSS still lists every format, the woff2 pointing at the saved file', /brand-400\.woff"/.test(ftCss) && /brand-400\.ttf"/.test(ftCss) && /url\("\.\.\/assets\/\d+-brand-400\.woff2"\)/.test(ftCss), (ftCss.match(/@font-face[^}]*brand-400[^}]*}/) || ['no @font-face'])[0].slice(0, 300));
    await ft.panel.close();
    await ft.target.close();

    /* ---------- a page that will not scroll ---------- */
    console.log('\nExport: a part the page will not scroll to');
    const held = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/demo/locked`);
    await selectPart(held.panel, '#far');
    await held.panel.evaluate(() => show('export'));
    await held.panel.waitForSelector('#el-zip:not([disabled])');
    await held.target.bringToFront();
    const heldZip = await saveDownload(held.panel, () => held.panel.click('#el-zip'), scratch, 'locked.zip');
    const heldNames = zipList(heldZip);
    const heldRoot = heldNames.find((n) => /README\.md$/.test(n)).replace(/README\.md$/, '');
    const heldNote = (zipRead(heldZip, heldRoot + 'README.md').match(/^- preview\.png: .*$/m) || ['no preview note'])[0];
    check('without a preview, the README says the page did not scroll to the part and what to close', !heldNames.includes(heldRoot + 'preview.png') && /did not scroll/.test(heldNote) && /cookie/.test(heldNote), heldNote);
    // The Screenshot button on the same part says the same, not that the part is empty.
    await held.panel.evaluate(() => shot('element'));
    const heldShot = await held.panel.evaluate(() => ({ text: document.querySelector('#status-text').textContent, img: !!document.querySelector('#shot-out img') }));
    check('Screenshot, Selected element: on a page that will not scroll, says so and what to close', !heldShot.img && /did not scroll/.test(heldShot.text) && /cookie/.test(heldShot.text), JSON.stringify(heldShot));
    // A part hidden after it was picked has no box at all (0 x 0 at the corner): that is no size, not a page held still.
    await held.target.evaluate(() => (document.querySelector('#far').style.display = 'none'));
    await held.panel.evaluate(() => shot('element'));
    const goneText = await held.panel.evaluate(() => document.querySelector('#status-text').textContent);
    check('Screenshot, Selected element: a hidden part is reported as having no size', /no size/.test(goneText) && !/cookie/.test(goneText), goneText);
    // The green line under the tabs names the selected part. A part chosen with the Inspect search is
    // named there too, and a selection made on another browser tab is not shown on this one.
    const other = await env.ctx.newPage();
    await other.goto(`http://127.0.0.1:${fx.demo.port}/demo/rich`);
    const otherId = await env.sw.evaluate(async (u) => {
      for (const t of (await chrome.tabs.query({ url: u })).sort((a, b) => b.id - a.id)) if (await chrome.tabs.get(t.id).then(() => true, () => false)) return t.id;
    }, `http://127.0.0.1:${fx.demo.port}/demo/rich`);
    await held.target.bringToFront();
    // Let the panel finish its own work for the tab change before searching.
    await new Promise((r) => setTimeout(r, 1000));
    await held.panel.evaluate(() => show('inspect'));
    await held.panel.fill('#insp-q', 'body');
    await held.panel.selectOption('#insp-mode', 'select-css');
    await held.panel.click('button:text-is("Go")');
    await held.panel.waitForFunction(() => DF.state.info && DF.state.info.tag === 'body', null, { timeout: 5000 }).catch(() => {});
    const searchLine = await held.panel.evaluate(() => document.querySelector('#status-text').textContent);
    check('a part chosen with the Inspect search is named on the status line', /^Selected .*body/.test(searchLine), searchLine);
    await held.panel.evaluate((id) => {
      chrome.tabs.query = async () => [await chrome.tabs.get(id)];
    }, otherId);
    await env.sw.evaluate((id) => chrome.tabs.update(id, { active: true }), otherId);
    await held.panel.waitForFunction((id) => DF.state.tabId === id, otherId, { timeout: 5000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 1000));
    const otherLine = await held.panel.evaluate(() => (document.querySelector('#status').hidden ? '' : document.querySelector('#status-text').textContent));
    const onOther = await held.panel.evaluate((id) => DF.state.tabId === id, otherId);
    check('after moving to another browser tab, the status line no longer names the part on the first tab', onOther && !/Selected/.test(otherLine), otherLine);
    await other.close();
    await held.panel.close();
    await held.target.close();

    /* ---------- files sent only to requests from the site ---------- */
    console.log('\nExport: pictures a site sends only with its own Referer');
    const gd = await openPanel(env, `http://127.0.0.1:${fx.demo.port}/demo/guarded`);
    const pageShows = await gd.target.evaluate(async () => {
      await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
      return [...document.images].filter((i) => i.naturalWidth > 0).length;
    });
    await selectPart(gd.panel, '#g');
    await gd.panel.evaluate(() => show('export'));
    await gd.panel.waitForSelector('#el-zip:not([disabled])');
    await gd.target.bringToFront();
    fx.referers.length = 0;
    const gdZip = await saveDownload(gd.panel, () => gd.panel.click('#el-zip'), scratch, 'guarded.zip');
    const gdNames = zipList(gdZip);
    check('the page itself shows both pictures', pageShows === 2, pageShows + ' of 2');
    check('the export saves a picture from the site that needs its Referer', gdNames.some((n) => /assets\/\d+-guarded\.png$/.test(n)) && gdNames.filter((n) => /assets\/\d+-guarded/.test(n)).length === 2, gdNames.filter((n) => /assets\//.test(n)).join(', '));
    // What DevForge sent: the site's address only (as a browser does for another site), not the page path.
    const sent = fx.referers.filter((r) => r.dest !== 'image').map((r) => r.ref);
    const origin = `http://127.0.0.1:${fx.demo.port}/`;
    check('DevForge sends only the site address as Referer, not the page path', sent.length >= 2 && sent.every((r) => r === origin), JSON.stringify(fx.referers));
    await gd.panel.close();
    await gd.target.close();

    /* ---------- secrets check before an export ---------- */
    console.log('\nExport: secrets check');
    const leaky = `http://127.0.0.1:${fx.demo.port}/demo/leaky`;
    const everything = (zip) => execFileSync('unzip', ['-p', zip], { maxBuffer: 64 * 1024 * 1024 }).toString();
    // What the documents in a ZIP say about its files, compared with the files that are in it.
    const wrongIn = (zip) => {
      const all = zipList(zip);
      const root = all.includes('README.md') || all.includes('_manifest.json') || all.includes('manifest.json') ? '' : all[0].split('/')[0] + '/';
      const names = all.map((n) => n.slice(root.length));
      const text = (p) => (names.includes(p) ? zipRead(zip, root + p) : '');
      const there = (p) => names.some((n) => (/[/<]/.test(p.slice(-1)) || p.includes('<') ? n.startsWith(p.split('<')[0]) : n === p));
      const bad = [];
      for (const doc of ['README.md', 'docs/OVERVIEW.md']) {
        const t = text(doc);
        for (const [, first] of t.matchAll(/^\| (`[^|]+) \|/gm)) for (const [, p] of first.matchAll(/`([^`]+)`/g)) if (/[./]/.test(p) && !/^https?:/.test(p) && !there(p)) bad.push(doc + ' lists ' + p);
        const [, note, rest] = /^> Secrets check: .*? left out of this ZIP: (.*)$([^]*)/m.exec(t) || ['', '', ''];
        for (const [name] of note.replace(/ See `[^`]*`\.$/, '').matchAll(/`[^`]+`/g)) for (const after of rest.split(name).slice(1)) if (!after.startsWith(' (left out')) bad.push(doc + ' sends the reader to ' + name);
        if (/the rendered HTML/.test(t) && !names.some((n) => /^(index|html\/rendered)\.html$/.test(n))) bad.push(doc + ' says the rendered HTML is there');
        if (t && names.includes('_devforge-secrets.md') && !/^> Secrets check: /m.test(t)) bad.push(doc + ' does not mention the secrets check');
      }
      const json = (p) => JSON.parse(text(p) || '{}');
      const own = /^(README\.md|_manifest\.json|manifest\.json|_devforge-secrets\.md)$/;
      for (const r of json('_devforge/report.json').resources || []) if (r.status === 'saved' && !there(r.path)) bad.push('report.json saved ' + r.path);
      const m = json('_manifest.json');
      if (m.files) {
        const real = names.filter((n) => !own.test(n));
        if (m.files.map((f) => f.path).sort().join() !== real.sort().join()) bad.push('_manifest.json lists ' + m.files.map((f) => f.path) + ' for ' + real);
        for (const f of m.files) if (there(f.path) && f.bytes !== +execFileSync('unzip', ['-Zl', zip, root + f.path]).toString().trim().split(/\s+/)[3]) bad.push('_manifest.json size of ' + f.path);
        const n = m.items.reduce((x, i) => x + i.files, 0);
        if (n !== real.length) bad.push('_manifest.json counts ' + n + ' for ' + real.length);
      }
      for (const e of json('manifest.json').entries || []) if (e.file && !there(e.file)) bad.push('manifest.json lists ' + e.file);
      for (const d of [...(json('data/assets.json').downloads || []), ...(json('data/loaded-later.json').items || [])]) if (/^saved as /.test(d.status) && !there(d.status.slice(9))) bad.push('says ' + d.status);
      return bad;
    };
    const lk = await openPanel(env, leaky);
    await selectPart(lk.panel, '#cfg');
    await lk.panel.evaluate(() => show('export'));
    await lk.panel.waitForSelector('#el-zip');
    await lk.panel.click('#el-zip');
    await lk.panel.waitForSelector('.guard-dialog');
    const dialogText = await lk.panel.locator('.guard-dialog').innerText();
    check('a secret in the part stops the export and asks first', /Secrets check/.test(dialogText) && /Stripe live secret key/.test(dialogText));
    check('the dialog names the kind, the file and the line, and never the value', /line \d+/.test(dialogText) && !dialogText.includes(FAKE.stripe));
    await lk.panel.click('#guard-cancel');
    const stray = await lk.panel.waitForEvent('download', { timeout: 1500 }).then(() => true, () => false);
    check('Cancel saves nothing', !stray);

    const maskedZip = await saveDownload(lk.panel, async () => {
      await lk.panel.click('#el-zip');
      await lk.panel.waitForSelector('.guard-dialog');
      await lk.panel.click('#guard-mask');
    }, scratch, 'leaky-mask.zip');
    const maskedAll = everything(maskedZip);
    check('Mask: the key is gone from every file in the ZIP and a marker is there', !maskedAll.includes(FAKE.stripe) && /\[REDACTED:stripe-secret\]/.test(maskedAll));
    const mroot = zipList(maskedZip).find((n) => /README\.md$/.test(n)).replace(/README\.md$/, '');
    const mrep = zipRead(maskedZip, mroot + '_devforge-secrets.md');
    check('Mask: the ZIP carries a report with the kind and line, and no value', /Stripe live secret key/.test(mrep) && /\| \d+ \|/.test(mrep) && !mrep.includes(FAKE.stripe));
    check('Mask: the ZIP is still a valid archive', (() => { try { execFileSync('unzip', ['-tq', maskedZip]); return true; } catch (_) { return false; } })());

    const keptZip = await saveDownload(lk.panel, async () => {
      await lk.panel.click('#el-zip');
      await lk.panel.waitForSelector('.guard-dialog');
      await lk.panel.click('#guard-keep');
    }, scratch, 'leaky-keep.zip');
    const says = () => lk.panel.textContent('#status-text');
    const keptSays = await says();
    check('Keep: the status counts the files in the ZIP, with the added note', keptSays === `Part export: ${zipList(keptZip).length} files. Start with README.md.`, zipList(keptZip).length + ' ' + keptSays);
    check('Keep: the file is unchanged and the report is added', everything(keptZip).includes(FAKE.stripe) && zipList(keptZip).some((n) => /_devforge-secrets\.md$/.test(n)));

    const omitZip = await saveDownload(lk.panel, async () => {
      await lk.panel.click('#el-zip');
      await lk.panel.waitForSelector('.guard-dialog');
      await lk.panel.click('#guard-omit');
    }, scratch, 'leaky-omit.zip');
    const omitSays = await says();
    check('Leave out: the status counts the files in the ZIP', zipList(omitZip).length < zipList(keptZip).length && omitSays === `Part export: ${zipList(omitZip).length} files. Start with README.md.`, zipList(omitZip).length + ' ' + omitSays);
    check('Leave out: no file with the key is in the ZIP, and the report says which', !everything(omitZip).includes(FAKE.stripe) && zipList(omitZip).some((n) => /_devforge-secrets\.md$/.test(n)));

    for (const [how, zip] of [['mask', maskedZip], ['keep', keptZip], ['omit', omitZip]]) check(`the README of a part names the files that are in the ZIP (${how})`, wrongIn(zip).length === 0, wrongIn(zip).join('; '));

    const one = await lk.panel.evaluate(async (k) => {
      const p = guardText('Why does this fail?\nconst key = "' + k + '";', 'prompt');
      await new Promise((r) => setTimeout(r, 200));
      document.querySelector('#guard-mask').click();
      return p;
    }, FAKE.stripe);
    check('an AI prompt is checked too, and Mask removes the key from the text', one && !one.includes(FAKE.stripe) && one.includes('[REDACTED:stripe-secret]'));
    const dropped = await lk.panel.evaluate(async (k) => {
      const p = guardText('const key = "' + k + '";', 'prompt');
      await new Promise((r) => setTimeout(r, 200));
      document.querySelector('#guard-cancel').click();
      return p;
    }, FAKE.stripe);
    check('Cancel on a prompt returns nothing to copy', dropped === null);

    await lk.panel.evaluate(() => show('site'));
    await lk.panel.waitForSelector('#site-go');
    const leakySite = await saveDownload(lk.panel, async () => {
      await lk.panel.click('#site-go');
      await lk.panel.waitForSelector('.guard-dialog', { timeout: 60000 });
      await lk.panel.click('#guard-mask');
    }, scratch, 'leaky-site.zip');
    const siteAll = everything(leakySite);
    check('the Site ZIP is checked too: both keys are masked, the report is in the ZIP', !siteAll.includes(FAKE.stripe) && !siteAll.includes(FAKE.aws) && zipList(leakySite).some((n) => /_devforge-secrets\.md$/.test(n)));
    // The line under the button is about the ZIP that was saved, whatever was chosen in the check.
    const line = () => lk.panel.evaluate(() => (document.querySelector('#view').textContent.match(/Saved \d+ files?.*?ZIP: \d+ entr(ies|y)\./) || ['no line'])[0]);
    const lines = { mask: [await line(), leakySite] };
    for (const how of ['keep', 'omit']) {
      const file = await saveDownload(lk.panel, async () => {
        await lk.panel.click('#site-go');
        await lk.panel.waitForSelector('.guard-dialog', { timeout: 60000 });
        await lk.panel.click('#guard-' + how);
      }, scratch, 'leaky-site-' + how + '.zip');
      await lk.panel.waitForFunction(() => !siteS.running);
      lines[how] = [await line(), file];
    }
    for (const [how, [said, file]] of Object.entries(lines)) {
      const names = zipList(file);
      const loaded = names.filter((n) => /^(site|app|_original)\//.test(n)).length;
      check(`README, OVERVIEW and report.json of the Site ZIP name the files that are in it (${how})`, wrongIn(file).length === 0, wrongIn(file).join('; '));
      const readme = zipRead(file, 'README.md');
      const rep = JSON.parse(zipRead(file, '_devforge/report.json')).summary;
      const inPanel = said.match(/^Saved (\d+ files?) \((.+?)\)/) || [];
      const byKind = (readme.match(/^Saved: \d+ files? \(([^)]*)\)/m) || ['', ''])[1].split(', ').reduce((n, x) => n + (parseInt(x, 10) || 0), 0);
      check(`and count them as the panel does (${how})`, readme.includes(`Saved: ${inPanel[1]} (`) && readme.includes(`), ${inPanel[2]} in total.`) && byKind === loaded && rep.counts.saved === loaded, [inPanel[0], (readme.match(/^Saved: .*?total\./m) || [])[0], JSON.stringify(rep.counts)].join(' ; '));
      check(`the Site tab counts what is in the ZIP (${how})`, said.startsWith(`Saved ${loaded} file${loaded === 1 ? '' : 's'} (`) && said.endsWith(`ZIP: ${names.length} entries.`), names.length + ' ' + loaded + ' ' + said);
    }
    const left = JSON.parse(zipRead(lines.omit[1], '_devforge/report.json'));
    check('report.json gives the files that were left out with the reason', left.resources.some((r) => r.status === 'left out' && /leaky\.js/.test(r.url) && r.reason === 'left out by the Secrets check') && left.summary.secretsCheck.choice === 'left out' && left.summary.secretsCheck.files.includes('index.html'), JSON.stringify(left.summary));
    check('the README says at the top what the check did', /^# .*\n\n> Secrets check: .*left out.*`index\.html`/.test(zipRead(lines.omit[1], 'README.md')) && /^# .*\n\n> Secrets check: .*replaced with \[REDACTED:type\]/.test(zipRead(lines.mask[1], 'README.md')) && /^# .*\n\n> Secrets check: .*still in this ZIP/.test(zipRead(lines.keep[1], 'README.md')), zipRead(lines.omit[1], 'README.md').slice(0, 500));
    const sizeOf = (file) => JSON.parse(zipRead(file, '_devforge/report.json')).resources.filter((r) => r.status === 'saved' && zipList(file).includes(r.path)).reduce((n, r) => n + (r.bytes || 0), 0);
    const [allBytes, leftBytes] = [sizeOf(lines.keep[1]), sizeOf(lines.omit[1])];
    check('the size is that of the files in the ZIP', leftBytes < allBytes && lines.keep[0].includes(`(${allBytes} B)`) && lines.omit[0].includes(`(${leftBytes} B)`), [allBytes, leftBytes, lines.keep[0], lines.omit[0]].join(' ; '));
    const saved = (how) => JSON.parse(zipRead(lines[how][1], '_devforge/report.json'));
    const inZip = (how, p) => +execFileSync('unzip', ['-Zl', lines[how][1], p]).toString().trim().split(/\s+/)[3];
    const shrunk = saved('mask').resources.filter((r) => r.status === 'saved').map((r) => ({ path: r.path, said: r.bytes - saved('keep').resources.find((k) => k.path === r.path).bytes, real: inZip('mask', r.path) - inZip('keep', r.path) }));
    const less = shrunk.reduce((n, x) => n + x.real, 0);
    check('with the values masked the sizes are those of the masked files', shrunk.some((x) => x.real !== 0) && shrunk.every((x) => x.said === x.real) && saved('mask').summary.totalBytes - saved('keep').summary.totalBytes === less && lines.mask[0].includes(`(${allBytes + less} B)`), JSON.stringify([shrunk, lines.mask[0]]));
    const out = zipList(lines.keep[1]).length - zipList(lines.omit[1]).length;
    check('and says how many files the check left out', out > 0 && lines.omit[0].includes(`${out} left out by the Secrets check.`) && !/left out/.test(lines.keep[0] + lines.mask[0]), out + ' ' + lines.omit[0]);
    await lk.panel.evaluate(() => show('export'));
    await lk.target.evaluate((k) => {
      const p = document.createElement('p');
      p.id = 'note';
      p.textContent = 'const key = "' + k + '";';
      document.body.append(p);
    }, FAKE.stripe);
    await selectPart(lk.panel, '#note');
    await lk.panel.evaluate(() => show('export'));
    await lk.panel.waitForSelector('#el-gen-target');
    const component = await saveDownload(lk.panel, async () => {
      await lk.panel.click('#el-gen');
      await lk.panel.waitForSelector('.guard-dialog');
      await lk.panel.click('#guard-keep');
    }, scratch, 'leaky-component.zip');
    const componentSays = await says();
    check('a generated component counts what is in the ZIP too', componentSays.startsWith(`Component written: ${zipList(component).length} files.`), zipList(component).length + ' ' + componentSays);
    await lk.panel.waitForSelector('#bundle-html');
    for (const id of ['html', 'js']) await lk.panel.check('#bundle-' + id);
    const omitBundle = await saveDownload(lk.panel, async () => {
      await lk.panel.click('#bundle-zip');
      await lk.panel.waitForSelector('.guard-dialog');
      await lk.panel.click('#guard-omit');
    }, scratch, 'leaky-bundle.zip');
    const parts = zipList(omitBundle).filter((n) => !/^(README\.md|_manifest\.json|_devforge-secrets\.md)$/.test(n)).length;
    const bundleSays = await says();
    check('README and _manifest.json of the bundle describe the files that are in it', wrongIn(omitBundle).length === 0, wrongIn(omitBundle).join('; '));
    const maskBundle = await saveDownload(lk.panel, async () => {
      await lk.panel.click('#bundle-zip');
      await lk.panel.waitForSelector('.guard-dialog');
      await lk.panel.click('#guard-mask');
    }, scratch, 'leaky-bundle-mask.zip');
    check('also with the values masked: the sizes are those of the masked files', wrongIn(maskBundle).length === 0, wrongIn(maskBundle).join('; '));
    await selectPart(lk.panel, 'html');
    await lk.panel.evaluate(() => show('export'));
    await lk.panel.waitForSelector('#el-zip');
    const omitPage = await saveDownload(lk.panel, async () => {
      await lk.panel.click('#el-zip');
      await lk.panel.waitForSelector('.guard-dialog');
      await lk.panel.click('#guard-omit');
    }, scratch, 'leaky-page.zip');
    check('README and _manifest.json of a whole-page export describe the files that are in it', wrongIn(omitPage).length === 0, wrongIn(omitPage).join('; '));
    check('the page bundle counts what is in the ZIP too', bundleSays.startsWith(`${parts} file${parts === 1 ? '' : 's'} exported`), parts + ' ' + bundleSays);

    // A key in a picture of the part, in a script that loads later, in the name of the part itself and
    // in one of two Workspace items.
    const leaveOut = (name, go) => saveDownload(lk.panel, async () => {
      await go();
      await lk.panel.waitForSelector('.guard-dialog', { timeout: 60000 });
      await lk.panel.click('#guard-omit');
    }, scratch, name);
    await lk.target.goto(leaky + '-part');
    await lk.panel.evaluate(() => show('export'));
    await lk.panel.click('#el-late-start');
    await lk.panel.waitForTimeout(500);
    await lk.target.evaluate(() => new Promise((r) => { const s = document.createElement('script'); s.src = '/demo/leaky.js'; s.onload = r; document.body.append(s); }));
    await selectPart(lk.panel, '#box');
    await lk.panel.evaluate(() => show('export'));
    await lk.panel.check('#opt-late');
    const iconZip = await leaveOut('leaky-icon.zip', () => lk.panel.click('#el-zip'));
    const inIcon = (p) => JSON.parse(zipRead(iconZip, zipList(iconZip).find((n) => n.endsWith(p))));
    const gone = 'left out by the Secrets check';
    const statuses = [inIcon('data/assets.json').downloads.map((d) => d.status), inIcon('data/loaded-later.json').items.filter((d) => /leaky\.js/.test(d.url)).map((d) => d.status)];
    check('a picture and a late script that were left out are not called saved', wrongIn(iconZip).length === 0 && JSON.stringify(statuses) === JSON.stringify([[gone], [gone]]), wrongIn(iconZip).join('; ') + JSON.stringify(statuses));
    await selectPart(lk.panel, 'p');
    await lk.panel.evaluate(() => show('export'));
    const namedZip = await leaveOut('leaky-name.zip', () => lk.panel.click('#el-zip'));
    const namedSays = await says();
    check('a README that was left out is not what to start with', !zipList(namedZip).some((n) => /README\.md$/.test(n)) && namedSays === `Part export: ${zipList(namedZip).length} files.`, namedSays + ' ' + zipList(namedZip).join(' '));

    await lk.panel.evaluate(async (k) => {
      const p = await DFStore.createProject('Leaky');
      DF.state.project = p.id;
      await DFStore.saveItem({ project: p.id, kind: 'data', title: 'Clean', payload: { html: '<b>1</b>', css: 'b{}' } });
      await DFStore.saveItem({ project: p.id, kind: 'data', title: 'Key', payload: { html: '<b>1</b>', note: k } });
      show('tokens');
      show('export');
    }, FAKE.stripe);
    await lk.panel.waitForFunction(() => document.querySelectorAll('.bundle-ws').length === 2);
    await lk.panel.evaluate(() => document.querySelectorAll('.bundle-ws').forEach((b) => b.click()));
    const wsZip = await leaveOut('leaky-ws-bundle.zip', () => lk.panel.click('#bundle-zip'));
    const wsItems = JSON.parse(zipRead(wsZip, '_manifest.json')).items.filter((i) => /^ws:/.test(i.id)).map((i) => [i.item, i.status, i.files]);
    check('the page bundle counts the files of a Workspace item, less the ones left out', wrongIn(wsZip).length === 0 && JSON.stringify(wsItems.sort()) === JSON.stringify([['Workspace: Clean', 'ok', 3], ['Workspace: Key', 'partial', 1]]), wrongIn(wsZip).join('; ') + JSON.stringify(wsItems));
    const projectZip = await leaveOut('leaky-project.zip', () => lk.panel.click('button:text("Current workspace project (ZIP)")'));
    const project = JSON.parse(zipRead(projectZip, 'project.json'));
    check('project.json counts the items that are in the ZIP', project.count === 1 && project.secretsCheck.choice === 'left out', JSON.stringify(project));

    await lk.target.goto(leaky + '-map');
    await lk.panel.evaluate(() => show('site'));
    const mapZip = await saveDownload(lk.panel, async () => {
      await lk.panel.click('#site-go');
      await lk.panel.waitForSelector('.guard-dialog', { timeout: 60000 });
      await lk.panel.click('#guard-omit');
    }, scratch, 'leaky-map.zip');
    await lk.panel.waitForFunction(() => !siteS.running);
    const originals = zipList(mapZip).filter((n) => /^_sourcemaps\//.test(n));
    const mapReadme = zipRead(mapZip, 'README.md');
    check('nor in the README of that ZIP', /1 original source file came back from source maps/.test(mapReadme) && wrongIn(mapZip).length === 0, wrongIn(mapZip).join('; ') + mapReadme.slice(0, 700));
    check('an original source file that was left out is not counted', originals.length === 1 && /plain\.ts$/.test(originals[0]) && / 1 original source file from source maps,/.test(await line()), originals.join(' ') + ' ' + (await line()));
    check('no page errors during the secrets check', lk.errors.length === 0, lk.errors.join(' | '));
    await lk.panel.close();
  } finally {
    await env.ctx.close();
    await fx.close();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  const failed = results.filter((r) => !r.ok);
  console.log('\n' + (results.length - failed.length) + ' of ' + results.length + ' checks passed');
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
