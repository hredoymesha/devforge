const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../lib/mirror.js');

const O = 'https://example.com';

test('pageLink: only pages of the same site, without the #part', () => {
  const base = O + '/docs/intro.html';
  assert.equal(M.pageLink('guide.html#top', base, O), O + '/docs/guide.html');
  assert.equal(M.pageLink('/about', base, O), O + '/about');
  assert.equal(M.pageLink('/shop/item.php?id=3', base, O), O + '/shop/item.php?id=3');
  assert.equal(M.pageLink('../', base, O), O + '/');
  for (const bad of ['#top', '', '   ', 'mailto:a@example.com', 'javascript:alert(1)', 'tel:123', 'data:text/html,x', 'https://other.example/', 'http://example.com/', 'https://example.com:8443/', '//cdn.example.com/x', '/files/report.pdf', '/img/logo.png', '/a.zip', null])
    assert.equal(M.pageLink(bad, base, O), null, String(bad));
  assert.equal(M.pageLink('/' + 'a'.repeat(3000), base, O), null);
});

test('sameSiteFile: any file of the same site, nothing from elsewhere', () => {
  assert.equal(M.sameSiteFile('/img/logo.png', O + '/', O), O + '/img/logo.png');
  assert.equal(M.sameSiteFile('style.css#x', O + '/a/', O), O + '/a/style.css');
  assert.equal(M.sameSiteFile('https://cdn.example.net/x.js', O + '/', O), null);
  assert.equal(M.sameSiteFile('data:image/png;base64,AAAA', O + '/', O), null);
});

test('startOf: http and https pages only', () => {
  assert.deepEqual(M.startOf('https://example.com/a?b=1#c'), { url: 'https://example.com/a?b=1', origin: O });
  assert.equal(M.startOf('chrome://settings').error, 'Only http and https pages can be mirrored.');
  assert.equal(M.startOf('').error, 'Open a web page first.');
});

test('clampPages: 1 to 50, 20 when the number is not usable', () => {
  assert.equal(M.clampPages(5), 5);
  assert.equal(M.clampPages('12'), 12);
  assert.equal(M.clampPages(500), 50);
  assert.equal(M.clampPages(0), 20);
  assert.equal(M.clampPages('abc'), 20);
  assert.equal(M.clampPages(7.9), 7);
});

test('robotsRules: the DevForge group wins, else the * group; comments and blank values are ignored', () => {
  const txt = ['# rules', 'User-agent: Googlebot', 'Disallow: /', '', 'User-agent: *', 'Disallow: /private/ # no', 'Allow: /private/open', 'Disallow:', 'Crawl-delay: 3'].join('\n');
  assert.deepEqual(M.robotsRules(txt), { allow: ['/private/open'], disallow: ['/private/'], delay: 3 });
  const own = 'User-agent: *\nDisallow: /\n\nUser-agent: DevForge\nDisallow: /tmp/\n';
  assert.deepEqual(M.robotsRules(own), { allow: [], disallow: ['/tmp/'], delay: null });
  // Two agent lines share one group.
  assert.deepEqual(M.robotsRules('User-agent: a\nUser-agent: *\nDisallow: /x\n').disallow, ['/x']);
  assert.deepEqual(M.robotsRules(''), { allow: [], disallow: [], delay: null });
  assert.deepEqual(M.robotsRules('Disallow: /before-any-agent\n'), { allow: [], disallow: [], delay: null });
});

test('robotsAllows: the longest rule wins, Allow wins a tie, * and $ work', () => {
  const r = { allow: ['/private/open', '/*.html$'], disallow: ['/private/', '/search', '/*?sort=', '/p/'], delay: null };
  const ok = (p) => M.robotsAllows(r, O + p);
  assert.equal(ok('/'), true);
  assert.equal(ok('/private/x'), false);
  assert.equal(ok('/private/open/page'), true);
  assert.equal(ok('/searching'), false);
  assert.equal(ok('/list?sort=asc'), false);
  assert.equal(ok('/list?page=2'), true);
  assert.equal(ok('/p/a.html'), true); // '/*.html$' (8 characters) is longer than '/p/' (3)
  assert.equal(ok('/p/a.html?x'), false); // '$' ties it to the end
  assert.equal(ok('/private/a.html'), false); // '/private/' (9) is longer than '/*.html$' (8)
  assert.equal(M.robotsAllows(null, O + '/anything'), true);
  assert.equal(M.robotsAllows({ allow: ['/a'], disallow: ['/a'] }, O + '/a'), true);
});

test('robotsMatch: many stars do not make it slow', () => {
  const t = Date.now();
  assert.equal(M.robotsMatch('/' + '*a'.repeat(200) + 'b$', '/' + 'a'.repeat(2000)), false);
  assert.ok(Date.now() - t < 1000, 'took ' + (Date.now() - t) + ' ms');
});

test('delayFor: one second, longer when robots.txt asks, at most ten', () => {
  assert.equal(M.delayFor(null), 1000);
  assert.equal(M.delayFor({ delay: 3 }), 3000);
  assert.equal(M.delayFor({ delay: 0.2 }), 1000);
  assert.equal(M.delayFor({ delay: 600 }), 10000);
  assert.equal(M.delayFor(null, 200), 200);
});

test('fileUrlFor: a file whose ending does not match its type gets the right one', () => {
  assert.equal(M.fileUrlFor(O + '/w/load.php?modules=site', 'text/css; charset=utf-8'), O + '/w/load.php.css?modules=site');
  assert.equal(M.fileUrlFor(O + '/w/load.php?only=scripts', 'text/javascript; charset=utf-8'), O + '/w/load.php.js?only=scripts');
  assert.equal(M.fileUrlFor(O + '/logo', 'image/svg+xml'), O + '/logo.svg');
  assert.equal(M.fileUrlFor(O + '/img/', 'image/png'), O + '/img/index.png');
  assert.equal(M.fileUrlFor(O + '/f/a', 'font/woff2'), O + '/f/a.woff2');
  // Already right, or a type with no fixed ending: unchanged.
  assert.equal(M.fileUrlFor(O + '/css/site.css?v=2', 'text/css'), O + '/css/site.css?v=2');
  assert.equal(M.fileUrlFor(O + '/a.MJS', 'application/javascript'), O + '/a.MJS');
  assert.equal(M.fileUrlFor(O + '/p.jpeg', 'image/jpeg'), O + '/p.jpeg');
  assert.equal(M.fileUrlFor(O + '/data.bin', 'application/octet-stream'), O + '/data.bin');
  assert.equal(M.fileUrlFor(O + '/x', ''), O + '/x');
});

test('fileUrlFor: JSON files with their own ending keep it (source maps, web app manifests)', () => {
  // Servers often send source maps as application/json. Renaming app.js.map to app.js.map.json
  // breaks the sourceMappingURL comment in the saved script.
  assert.equal(M.fileUrlFor(O + '/dist/app.js.map', 'application/json'), O + '/dist/app.js.map');
  assert.equal(M.fileUrlFor(O + '/dist/app.css.MAP?v=1', 'application/json; charset=utf-8'), O + '/dist/app.css.MAP?v=1');
  assert.equal(M.fileUrlFor(O + '/site.webmanifest', 'application/json'), O + '/site.webmanifest');
  // A JSON answer with no JSON-like ending still gets one.
  assert.equal(M.fileUrlFor(O + '/api/items', 'application/json'), O + '/api/items.json');
  assert.equal(M.fileUrlFor(O + '/map', 'application/json'), O + '/map.json');
});

test('inlineType: small SVG images and fonts are written into the stylesheet, nothing else', () => {
  assert.equal(M.inlineType('image/svg+xml; charset=utf-8', 900), 'image/svg+xml');
  assert.equal(M.inlineType('font/woff2', 40000), 'font/woff2');
  assert.equal(M.inlineType('application/font-woff', 40000), 'application/font-woff');
  assert.equal(M.inlineType('image/svg+xml', 65 * 1024), null);
  assert.equal(M.inlineType('font/woff2', 600 * 1024), null);
  assert.equal(M.inlineType('image/png', 100), null);
  assert.equal(M.inlineType('text/css', 100), null);
  assert.equal(M.inlineType('', 100), null);
});

test('inlineCss: references to inlined files become data: addresses, the rest is untouched', () => {
  const data = new Map([
    [O + '/img/menu.svg', 'data:image/svg+xml;base64,PHN2Zy8+'],
    [O + '/f/a.woff2', 'data:font/woff2;base64,d09GMg=='],
  ]);
  const css = '.m{mask-image:url(../img/menu.svg)}@font-face{src:url("/f/a.woff2#x") format("woff2")}.b{background:url(../img/bg.png)}.d{background:url(data:image/gif;base64,R0lG)}';
  const out = M.inlineCss(css, O + '/css/site.css', (u) => data.get(u));
  assert.equal(out, '.m{mask-image:url("data:image/svg+xml;base64,PHN2Zy8+")}@font-face{src:url("data:font/woff2;base64,d09GMg==") format("woff2")}.b{background:url(../img/bg.png)}.d{background:url(data:image/gif;base64,R0lG)}');
  assert.equal(M.inlineCss('a{b:c}', O + '/', () => 'data:x'), 'a{b:c}');
});

test('dataUrl: bytes become a base64 data: address', () => {
  assert.equal(M.dataUrl('image/svg+xml', new TextEncoder().encode('<svg/>')), 'data:image/svg+xml;base64,PHN2Zy8+');
  const big = new Uint8Array(70000).map((_, i) => i % 251);
  assert.deepEqual(Buffer.from(M.dataUrl('font/woff2', big).split(',')[1], 'base64'), Buffer.from(big));
});

test('pageFileUrl: a page without a page ending gets .html', () => {
  assert.equal(M.pageFileUrl(O + '/about'), O + '/about.html');
  assert.equal(M.pageFileUrl(O + '/docs/'), O + '/docs/');
  assert.equal(M.pageFileUrl(O + '/a/b.htm?x=1'), O + '/a/b.htm?x=1');
  assert.equal(M.pageFileUrl(O + '/shop/item.php?id=3'), O + '/shop/item.php.html?id=3');
});

test('indexHtml: page titles and addresses are escaped, links are encoded paths', () => {
  const html = M.indexHtml(O + '/', [
    { path: 'site/example.com/index.html', url: O + '/', title: 'Home' },
    { path: 'site/example.com/a b.html', url: O + '/a%20b', title: '<script>alert(1)</script> & "x"' },
  ]);
  assert.ok(html.includes('<a href="site/example.com/index.html">Home</a>'));
  assert.ok(html.includes('href="site/example.com/a%20b.html"'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;x&quot;'));
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('2 pages in this copy.'));
});

// panel/mirror.js runs in the side panel; its background-tab wait is taken out and run with a stand-in
// for chrome.tabs. Under load Chrome can drop the first address sent to a tab it has just made: the tab
// stays "unloaded" with no address and never loads (seen 13 times in 150 on a busy machine).
function tabLoader() {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'panel', 'mirror.js'), 'utf8');
  const start = src.indexOf('function mirrorTabLoad(');
  assert.ok(start >= 0, 'mirrorTabLoad not found in panel/mirror.js');
  const code = src.slice(start, src.indexOf('\n}\n', start) + 2);
  // Repeating timers are counted, and unref'd so one left running fails the test instead of hanging it.
  const live = new Set();
  const load = (chrome) =>
    require('node:vm').runInNewContext('(' + code + ')', {
      chrome,
      setTimeout,
      clearTimeout,
      setInterval: (fn, ms) => {
        const t = setInterval(fn, ms);
        t.unref();
        live.add(t);
        return t;
      },
      clearInterval: (t) => {
        live.delete(t);
        clearInterval(t);
      },
      Promise,
      Math,
      Error,
    });
  load.live = live;
  return load;
}
function fakeTabs({ dropFirst = 0, redirectTo = null, start = { status: 'unloaded' }, delay = 5 } = {}) {
  const listeners = { updated: [], removed: [] };
  const tab = { id: 7, ...start };
  const updates = [];
  const fire = (info) => listeners.updated.slice().forEach((f) => f(7, info, { ...tab }));
  const chrome = {
    tabs: {
      onUpdated: { addListener: (f) => listeners.updated.push(f), removeListener: (f) => (listeners.updated = listeners.updated.filter((x) => x !== f)) },
      onRemoved: { addListener: (f) => listeners.removed.push(f), removeListener: (f) => (listeners.removed = listeners.removed.filter((x) => x !== f)) },
      get: async () => ({ ...tab }),
      update: async (id, { url }) => {
        updates.push(url);
        if (updates.length <= dropFirst) return { ...tab };
        setTimeout(() => {
          Object.assign(tab, { status: 'loading', url });
          fire({ status: 'loading' });
          setTimeout(() => {
            Object.assign(tab, { status: 'complete', url: redirectTo || url });
            fire({ status: 'complete' });
          }, 10);
        }, delay);
        return { ...tab };
      },
    },
  };
  return { chrome, updates, close: () => listeners.removed.slice().forEach((f) => f(7)) };
}

test('background tab: a page that loads at once is asked for once', async () => {
  const f = fakeTabs();
  const load = tabLoader();
  await load(f.chrome)(7, 'http://site.test/a', 1000, 20);
  assert.equal(load.live.size, 0, 'the resend timer stops when the page has loaded');
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(f.updates, ['http://site.test/a']);
});

test('background tab: an address Chrome dropped is sent again until the page starts loading', async () => {
  const f = fakeTabs({ dropFirst: 2 });
  await tabLoader()(f.chrome)(7, 'http://site.test/a', 1000, 20);
  assert.equal(f.updates.length, 3);
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(f.updates.length, 3, 'nothing is sent once the page has loaded');
});

test('background tab: a page that redirects is not asked for again', async () => {
  const f = fakeTabs({ redirectTo: 'http://site.test/a/' });
  await tabLoader()(f.chrome)(7, 'http://site.test/a', 1000, 20);
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(f.updates, ['http://site.test/a']);
});

test('background tab: the time limit still ends the wait, and nothing is sent after it', async () => {
  const f = fakeTabs({ dropFirst: 1000 });
  const load = tabLoader();
  await assert.rejects(load(f.chrome)(7, 'http://site.test/a', 150, 20), /timed out/);
  assert.equal(load.live.size, 0, 'the resend timer stops at the time limit');
  const n = f.updates.length;
  assert.ok(n > 1 && n < 20, String(n));
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(f.updates.length, n);
});

test('background tab: closing the tab ends the wait with "tab closed"', async () => {
  const f = fakeTabs({ dropFirst: 1000 });
  const load = tabLoader();
  const p = load(f.chrome)(7, 'http://site.test/a', 1000, 20);
  setTimeout(f.close, 30);
  await assert.rejects(p, /tab closed/);
  assert.equal(load.live.size, 0, 'the resend timer stops when the tab closes');
  const n = f.updates.length;
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(f.updates.length, n);
});

test('background tab: a tab that still shows the last page is not sent the next address twice while it starts', async () => {
  const f = fakeTabs({ start: { status: 'complete', url: 'http://site.test/prev' }, delay: 90 });
  await tabLoader()(f.chrome)(7, 'http://site.test/a', 1000, 20);
  assert.deepEqual(f.updates, ['http://site.test/a']);
});

test('background tab: a tab already loading before its address shows is not sent it again', async () => {
  const f = fakeTabs({ start: { status: 'loading' }, delay: 90 });
  await tabLoader()(f.chrome)(7, 'http://site.test/a', 1000, 20);
  assert.deepEqual(f.updates, ['http://site.test/a']);
});
