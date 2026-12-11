const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/pagecompare.js');

const base = () => ({
  url: 'https://shop.example/cart#top',
  title: 'Cart',
  lang: 'en',
  viewport: { width: 1200, height: 800, dpr: 1 },
  pageHeight: 2400,
  takenAt: '2026-12-05T10:00:00.000Z',
  meta: { description: 'Your cart', robots: '', viewport: 'width=device-width', canonical: '', ogTitle: '', ogImage: '', charset: 'UTF-8' },
  dom: {
    elements: 300,
    tags: { div: 100, p: 20, a: 30, img: 5 },
    headings: [{ level: 1, text: 'Your cart' }, { level: 2, text: 'Items' }],
    text: ['Your cart', 'Items', 'Free delivery', 'Free delivery'],
    textOver: 0,
    links: { list: ['https://shop.example/', 'https://shop.example/help'], over: 0 },
    images: { list: ['https://cdn.shop.example/a.png'], over: 0 },
    scripts: { list: ['https://shop.example/app.js'], over: 0 },
    inlineScripts: 2,
    stylesheets: { list: ['https://shop.example/site.css'], over: 0 },
    forms: 1,
    fields: 3,
  },
  styles: [
    { key: 'body', style: { color: 'rgb(0, 0, 0)', 'font-size': '16px' } },
    { key: 'button.buy', style: { color: 'rgb(255, 255, 255)', 'background-color': 'rgb(0, 0, 255)' } },
    { key: 'p (2)', style: { margin: '0px' } },
  ],
  tokens: { colors: ['#000000', '#0000ff'], families: ['Inter'], sizes: ['16px'], weights: ['400'], lineHeights: [], spacing: ['8px'], radii: [], shadows: [], variables: { '--brand': '#00f', '--gap': '8px' } },
  perf: { ttfb: 100, fcp: 400, lcp: 900, cls: 0.01, domContentLoaded: 500, load: 1000, tbt: 0, requests: 20, transfer: 300000, elements: 300, pageHeight: 2400 },
});

test('the same snapshot twice has no differences', () => {
  const r = P.compare(base(), base());
  assert.equal(r.summary.total, 0);
  assert.equal(r.summary.perf, 0);
  assert.equal(r.samePage, true);
  assert.match(P.toMarkdown(r), /No differences in the page, its content, styles or tokens\./);
});

test('content: counts, headings, text with repeats, links, scripts', () => {
  const a = base();
  const b = base();
  b.dom.elements = 310;
  b.dom.tags = { div: 108, p: 20, a: 31, img: 5, section: 1 };
  b.dom.headings = [{ level: 1, text: 'Your basket' }, { level: 2, text: 'Items' }];
  b.dom.text = ['Your basket', 'Items', 'Free delivery'];
  b.dom.links.list.push('https://shop.example/returns');
  b.dom.scripts.list = [];
  const r = P.compare(a, b);
  assert.deepEqual(r.dom.counts, [{ field: 'Elements', a: 300, b: 310 }]);
  assert.deepEqual(r.dom.tags.map((t) => t.tag), ['a', 'div', 'section']);
  assert.deepEqual(r.dom.headings, { added: ['h1 Your basket'], removed: ['h1 Your cart'] });
  // One of the two "Free delivery" lines went.
  assert.deepEqual(r.dom.text, { added: ['Your basket'], removed: ['Your cart', 'Free delivery'] });
  assert.deepEqual(r.dom.links.added, ['https://shop.example/returns']);
  assert.deepEqual(r.dom.scripts.removed, ['https://shop.example/app.js']);
  assert.equal(r.summary.dom, 1 + 3 + 2 + 3 + 1 + 1);
});

test('styles: changed properties per element, and elements on one side only', () => {
  const a = base();
  const b = base();
  b.styles[1].style['background-color'] = 'rgb(0, 128, 0)';
  b.styles[2] = { key: 'footer', style: {} };
  const r = P.compare(a, b);
  assert.equal(r.styles.compared, 2);
  assert.deepEqual(r.styles.changed, [{ key: 'button.buy', props: [{ prop: 'background-color', a: 'rgb(0, 0, 255)', b: 'rgb(0, 128, 0)' }] }]);
  assert.deepEqual(r.styles.onlyA, ['p (2)']);
  assert.deepEqual(r.styles.onlyB, ['footer']);
  assert.equal(r.summary.styles, 3);
});

test('tokens: added and removed values, CSS variables added, removed and changed', () => {
  const a = base();
  const b = base();
  b.tokens.colors = ['#000000', '#008000'];
  b.tokens.families = ['Inter', 'Georgia'];
  b.tokens.variables = { '--brand': '#080', '--radius': '4px' };
  const r = P.compare(a, b);
  assert.deepEqual(r.tokens.colors, { added: ['#008000'], removed: ['#0000ff'] });
  assert.deepEqual(r.tokens.families, { added: ['Georgia'], removed: [] });
  assert.deepEqual(r.tokens.variables, { added: ['--radius'], removed: ['--gap'], changed: [{ name: '--brand', a: '#00f', b: '#080' }] });
  assert.equal(r.summary.tokens, 2 + 1 + 2 + 1);
});

test('page details: title, meta and the address; #part does not make it another page', () => {
  const a = base();
  const b = base();
  b.url = 'https://shop.example/cart#bottom';
  b.title = 'Basket';
  b.meta.description = 'Your basket';
  let r = P.compare(a, b);
  assert.equal(r.samePage, true);
  assert.deepEqual(r.page.map((p) => p.field), ['Address', 'Title', 'Meta description']);
  b.url = 'https://shop.example/checkout';
  r = P.compare(a, b);
  assert.equal(r.samePage, false);
  assert.match(P.toMarkdown(r), /Two different addresses\./);
});

test('load times: only a change of 10 % or more is marked, and worse means slower or bigger', () => {
  const a = base();
  const b = base();
  b.perf.lcp = 1400; // +500 ms: worse
  b.perf.ttfb = 105; // +5 ms: not marked
  b.perf.transfer = 200000; // smaller: better
  b.perf.fcp = null;
  b.perf.pageHeight = 4000; // a longer page is not worse
  const r = P.compare(a, b);
  const m = Object.fromEntries(r.perf.map((x) => [x.key, x]));
  assert.equal(m.lcp.notable, true);
  assert.equal(m.lcp.worse, true);
  assert.equal(m.ttfb.notable, false);
  assert.equal(m.transfer.worse, false);
  assert.equal(m.fcp.delta, null);
  assert.deepEqual([m.pageHeight.delta, m.pageHeight.notable, m.pageHeight.worse], [1600, false, null]);
  assert.equal(r.summary.perf, 2);
  // Timings alone do not count as differences in the page.
  assert.equal(r.summary.total, 0);
  const md = P.toMarkdown(r);
  assert.match(md, /\| Largest Contentful Paint \| 900 ms \| 1400 ms \| \+500 ms \(worse\) \|/);
  assert.match(md, /\| Page height \| 2400 px \| 4000 px \| \+1600 px \|/);
  assert.match(md, /\| First Contentful Paint \| 400 ms \| not measured \| {2}\|/);
});

test('tokensOf and perfOf read what the Tokens and Perf modules return', () => {
  const t = P.tokensOf({
    colors: [{ value: '#fff', count: 3 }],
    typography: { families: [{ value: 'Inter', count: 9 }], sizes: [{ value: '16px' }], weights: [{ value: '400' }], lineHeights: [] },
    spacing: [{ value: '8px' }],
    radii: [],
    shadows: [],
    variables: [{ name: '--a', declared: 'var(--b)', resolved: '#000' }],
  });
  assert.deepEqual(t.colors, ['#fff']);
  assert.deepEqual(t.families, ['Inter']);
  assert.deepEqual(t.variables, { '--a': '#000' });
  assert.equal(P.tokensOf(null), null);
  const p = P.perfOf({ ttfb: { value: 80 }, fcp: null, lcp: { value: 700 }, cls: { value: 0 }, longTasks: { tbt: 30 }, nav: { domContentLoaded: 300, load: 600, transferSize: 5000 } }, { resources: { count: 9, transfer: 10000 }, dom: { elements: 50 }, pageHeight: 900 });
  assert.deepEqual(p, { ttfb: 80, fcp: null, lcp: 700, cls: 0, domContentLoaded: 300, load: 600, tbt: 30, requests: 10, transfer: 15000, elements: 50, pageHeight: 900 });
  assert.equal(P.perfOf(null, null).ttfb, null);
});

test('pixelDiff counts the pixels that moved past the threshold and marks them', () => {
  const img = (vals) => ({ width: 2, height: 2, data: Uint8ClampedArray.from(vals.flatMap((v) => [v, v, v, 255])) });
  const a = img([0, 0, 0, 0]);
  const b = img([0, 5, 200, 255]);
  const mask = new Uint8ClampedArray(16);
  const r = P.pixelDiff(a, b, { mask });
  assert.deepEqual({ comparable: r.comparable, changed: r.changed, total: r.total }, { comparable: true, changed: 2, total: 4 });
  assert.equal(r.ratio, 0.5);
  assert.deepEqual([...mask.slice(8, 12)], [255, 40, 80, 255]);
  assert.equal(mask[7], 70);
  assert.equal(P.pixelDiff(a, { width: 1, height: 4, data: a.data }).comparable, false);
});

test('Markdown: long lists are cut, and page text cannot break the tables or code spans', () => {
  const a = base();
  const b = base();
  b.title = 'A | B `x`';
  b.dom.links.list = Array.from({ length: 45 }, (_, i) => 'https://shop.example/p' + i);
  const md = P.toMarkdown(P.compare(a, b), { screenshot: { comparable: false, reason: 'Only one snapshot, or neither, has a screenshot.' } });
  assert.match(md, /\| Title \| Cart \| A \\\| B `x` \|/);
  assert.match(md, /Added links \(45\):/);
  assert.match(md, /- and 15 more/);
  assert.match(md, /## Screenshot\n\nOnly one snapshot, or neither, has a screenshot\./);
  assert.throws(() => P.compare(a, null), /Two snapshots/);
});

test('checkAddress: web addresses only; a bare host gets https, a host and port is not a scheme', () => {
  assert.deepEqual(P.checkAddress('  en.wikipedia.org/wiki/Web_page '), { url: 'https://en.wikipedia.org/wiki/Web_page' });
  assert.deepEqual(P.checkAddress('localhost:3000/a'), { url: 'https://localhost:3000/a' });
  assert.deepEqual(P.checkAddress('http://127.0.0.1:8080/x?y=1#z'), { url: 'http://127.0.0.1:8080/x?y=1#z' });
  for (const bad of ['javascript:alert(1)', 'JavaScript:void 0', 'data:text/html,x', 'file:///etc/passwd', 'chrome://settings', 'ftp://files.example/', 'view-source:https://a.example/', 'mailto:a@b.com', 'blob:https://a.example/1', 'about:blank', 'edge://settings', 'chrome-extension://abc/x.html', 'vbscript:msgbox(1)'])
    assert.equal(P.checkAddress(bad).error, 'Only http and https addresses can be opened here.', bad);
  assert.equal(P.checkAddress('').error, 'Type the address to open first.');
  assert.equal(P.checkAddress(null).error, 'Type the address to open first.');
  assert.equal(P.checkAddress('exa mple.com').error, 'That is not a web address.');
  assert.equal(P.checkAddress('https://').error, 'That is not a web address.');
});

test('snapshotFile: the format name and version that the panel and DFStored agree on', () => {
  const s = { url: 'https://a.example/' };
  assert.deepEqual(P.snapshotFile(s), { format: 'devforge-page-snapshot', version: 1, snapshot: s });
  assert.equal(P.FILE_FORMAT, 'devforge-page-snapshot');
});
