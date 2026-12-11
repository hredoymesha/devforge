const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../lib/thirdparty.js');

const rows = [
  { url: 'https://www.shop.example/', cat: 'doc', transfer: 9000, size: 30000 },
  { url: 'https://cdn.shop.example/app.js', cat: 'js', transfer: 0, size: 5000 },
  { url: 'https://www.googletagmanager.com/gtm.js?id=X', cat: 'js', transfer: 0, size: 0 },
  { url: 'https://fonts.gstatic.com/s/a.woff2', cat: 'font', transfer: 2000, size: 4000 },
  { url: 'https://fonts.googleapis.com/css2?family=A', cat: 'css', transfer: 700, size: 900 },
  { url: 'https://a.tracker.co.uk/p.gif', cat: 'img', transfer: 43, size: 43 },
  { url: 'https://b.tracker.co.uk/collect', cat: 'api', transfer: null, size: 0 },
  { url: 'wss://live.chat.example/socket', cat: 'ws' },
  { url: 'data:image/png;base64,AAAA', cat: 'img', size: 3 },
  { url: 'not a url' },
];

test('requests are grouped by site, this site apart', () => {
  const t = T.summarize(rows, 'https://www.shop.example/cart');
  assert.equal(t.pageSite, 'shop.example');
  assert.equal(t.own.requests, 2);
  assert.deepEqual(t.own.hosts, ['cdn.shop.example', 'www.shop.example']);
  assert.deepEqual(t.others.map((g) => g.site).sort(), ['chat.example', 'googleapis.com', 'googletagmanager.com', 'gstatic.com', 'tracker.co.uk']);
  assert.equal(t.requests, 8);
  assert.equal(t.skipped, 2);
});

test('sizes: network bytes, else the cached size, else unknown', () => {
  const t = T.summarize(rows, 'https://www.shop.example/');
  assert.equal(t.own.bytes, 9000 + 5000);
  assert.equal(t.own.unknownSize, 0);
  const gtm = t.others.find((g) => g.site === 'googletagmanager.com');
  assert.equal(gtm.bytes, 0);
  assert.equal(gtm.unknownSize, 1);
  const tracker = t.others.find((g) => g.site === 'tracker.co.uk');
  assert.equal(tracker.requests, 2);
  assert.equal(tracker.bytes, 43);
  assert.equal(tracker.unknownSize, 1);
  assert.deepEqual(tracker.hosts, ['a.tracker.co.uk', 'b.tracker.co.uk']);
});

test('the busiest other site comes first, and kinds are named', () => {
  const t = T.summarize(rows.concat([{ url: 'https://fonts.gstatic.com/s/b.woff2', cat: 'font', transfer: 10 }]), 'https://www.shop.example/');
  assert.equal(t.others[0].site, 'gstatic.com');
  assert.equal(T.kindText({ js: 1, img: 3, api: 2 }), '3 images, 2 data calls, 1 script');
});

test('without a page address every site is another site', () => {
  const t = T.summarize(rows.slice(0, 2), '');
  assert.equal(t.own, null);
  assert.equal(t.others.length, 1);
  assert.equal(T.summarize([], 'https://a.example/').others.length, 0);
});
