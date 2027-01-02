const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/stored.js');
const gen = require('../e2e/fuzzgen.js');

const DEFAULTS = {
  theme: 'system',
  shortcuts: {},
  lastTab: 'home',
  seenWelcome: false,
  followRedirects: false,
  allowAllSites: true,
  siteAllowlist: [],
  autoSaveScans: true,
  scanRetention: 20,
  perfHistoryLimit: 30,
  tempCleanup: 'close',
  captureBodyKB: 200,
  captureTotalMB: 16,
  captureEntries: 1000,
};

/* ---------- settings ---------- */

test('nothing stored: defaults, current version, nothing to report', () => {
  for (const raw of [undefined, null]) {
    const r = S.settings(raw, DEFAULTS);
    assert.deepEqual(r.value, { ...DEFAULTS, schemaVersion: 2 });
    assert.deepEqual(r.ignored, []);
    assert.equal(r.migrated, false);
  }
});

test('settings written by 4.2.0 (no version) are read and marked as migrated', () => {
  const old = { theme: 'dark', lastTab: 'network', shortcuts: { pick: 'Ctrl+Shift+U' }, siteAllowlist: ['https://a.example'], allowAllSites: false, scanRetention: 5 };
  const r = S.settings(old, DEFAULTS);
  assert.equal(r.value.theme, 'dark');
  assert.equal(r.value.allowAllSites, false);
  assert.deepEqual(r.value.siteAllowlist, ['https://a.example']);
  assert.equal(r.value.scanRetention, 5);
  assert.equal(r.value.schemaVersion, 2);
  assert.equal(r.from, 1);
  assert.equal(r.migrated, true);
  assert.deepEqual(r.ignored, []);
  assert.equal(r.value.captureBodyKB, 200, 'a setting that was never saved keeps its default');
});

test('corrupt values fall back to the default and are named, one line each', () => {
  const r = S.settings({ theme: 'neon', lastTab: '../x', scanRetention: -4, perfHistoryLimit: 1e9, captureBodyKB: '200', shortcuts: 'Ctrl+K', siteAllowlist: 'https://a.example', allowAllSites: 'yes', tempCleanup: 7 }, DEFAULTS);
  for (const k of ['theme', 'lastTab', 'scanRetention', 'perfHistoryLimit', 'captureBodyKB', 'shortcuts', 'siteAllowlist', 'allowAllSites', 'tempCleanup']) {
    assert.deepEqual(r.value[k], DEFAULTS[k], k);
    assert.ok(r.ignored.some((l) => l.startsWith(k + ':')), k + ' is reported');
  }
});

test('a settings value that is not an object is ignored as a whole', () => {
  for (const raw of ['x', 7, true, ['theme']]) {
    const r = S.settings(raw, DEFAULTS);
    assert.deepEqual(r.value, { ...DEFAULTS, schemaVersion: 2 });
    assert.equal(r.ignored.length, 1);
  }
});

test('shortcuts and the site list are cleaned item by item', () => {
  const r = S.settings({
    shortcuts: { pick: 'Ctrl+U', 'bad key!': 'x', other: 5, __proto__x: 'a', ok2: 'Alt+1', long: 'x'.repeat(100) },
    siteAllowlist: ['https://a.example', 'https://a.example', 'javascript:alert(1)', 'https://a.example/path', 42, 'not a url', 'http://b.example:8080', 'ftp://c.example'],
  }, DEFAULTS);
  assert.deepEqual(r.value.shortcuts, { pick: 'Ctrl+U', ok2: 'Alt+1' });
  assert.deepEqual(r.value.siteAllowlist, ['https://a.example', 'http://b.example:8080']);
  assert.equal(Object.getPrototypeOf(r.value.shortcuts), Object.prototype);
});

test('a prototype-pollution key in the saved settings changes nothing', () => {
  const raw = JSON.parse('{"__proto__": {"polluted": true}, "theme": "dark", "shortcuts": {"__proto__": "Ctrl+P"}}');
  const r = S.settings(raw, DEFAULTS);
  assert.equal({}.polluted, undefined);
  assert.equal(r.value.theme, 'dark');
  assert.equal(Object.keys(r.value.shortcuts).length, 0);
});

test('settings from a newer version are read as far as they are understood, with a note', () => {
  const r = S.settings({ schemaVersion: 7, theme: 'light', futureThing: { a: 1 } }, DEFAULTS);
  assert.equal(r.value.theme, 'light');
  assert.ok(r.ignored.some((l) => /newer DevForge/.test(l)));
  assert.ok(r.ignored.some((l) => /1 unknown setting left out \(futureThing\)/.test(l)));
  assert.equal(r.value.futureThing, undefined);
});

test('a bad schemaVersion is reported and read as version 1', () => {
  const r = S.settings({ schemaVersion: 'two', theme: 'dark' }, DEFAULTS);
  assert.equal(r.from, 1);
  assert.equal(r.value.theme, 'dark');
  assert.ok(r.ignored.some((l) => l.startsWith('schemaVersion:')));
});

test('unknown setting names are shown in a safe form and the list is capped', () => {
  const raw = {};
  for (let i = 0; i < 30; i++) raw['<img src=x onerror=1>' + i] = 1;
  const r = S.settings(raw, DEFAULTS);
  const line = r.ignored.find((l) => /unknown setting/.test(l));
  assert.match(line, /30 unknown settings/);
  assert.ok(!/[<>]/.test(line), line);
  assert.ok(line.length < 300);
});

test('fuzz: random stored values never throw and always give a usable settings object' + ' (seed 1)', () => {
  const r = gen.rng(1);
  const junk = [null, undefined, 0, -1, 1.5, NaN, Infinity, '', 'x', 'x'.repeat(10000), true, false, [], {}, [1, 2], { a: 1 }, ['https://a.example'], () => 1];
  for (let i = 0; i < 3000; i++) {
    const raw = {};
    for (const k of [...Object.keys(DEFAULTS), 'schemaVersion', 'x']) if (r.chance(0.7)) raw[k] = r.pick(junk);
    const out = S.settings(r.chance(0.1) ? r.pick(junk) : raw, DEFAULTS);
    assert.equal(typeof out.value.theme, 'string');
    assert.ok(Array.isArray(out.value.siteAllowlist) && typeof out.value.shortcuts === 'object');
    assert.ok(Number.isInteger(out.value.scanRetention) && out.value.scanRetention >= 0);
    assert.equal(out.value.schemaVersion, 2);
    assert.ok(Array.isArray(out.ignored));
  }
});

/* ---------- interception rules ---------- */

const rule = (over = {}) => ({ match: '/api/users', regex: false, method: '*', kinds: 'any', action: 'block', ...over });

test('good rules of every action pass through unchanged', () => {
  const good = [
    rule(),
    rule({ action: 'mock', status: 201, contentType: 'application/json', body: '{"a":1}', headers: { 'x-a': 'b' } }),
    rule({ action: 'delay', delay: 1500 }),
    rule({ action: 'headers', headers: { 'x-test': '1' }, match: '' }),
    rule({ action: 'redirect', redirect: 'https://b.example/x' }),
    rule({ regex: true, match: '^https://a\\.example/' , enabled: false }),
  ];
  const r = S.rules(JSON.parse(JSON.stringify(good)));
  assert.deepEqual(r.ignored, []);
  assert.deepEqual(r.value, good);
});

test('rules that cannot work are left out, one note each, and the good ones stay', () => {
  const raw = [
    rule(),
    null,
    'x',
    rule({ action: 'explode' }),
    rule({ action: 'mock', status: 99 }),
    rule({ action: 'delay', delay: 999999 }),
    rule({ action: 'headers', headers: {} }),
    rule({ action: 'redirect', redirect: '' }),
    rule({ regex: true, match: '(' }),
    rule({ match: 5 }),
    rule({ match: 'x'.repeat(5000) }),
    rule({ action: 'delay', delay: 10 }),
  ];
  const r = S.rules(raw);
  assert.equal(r.value.length, 2);
  assert.equal(r.ignored.length, 10);
  assert.ok(r.ignored.every((l) => /^Interception rule \d+: /.test(l)));
});

test('rules: a stored value that is not a list is ignored, and the list is capped', () => {
  assert.deepEqual(S.rules({ a: 1 }).value, []);
  assert.equal(S.rules('x').ignored.length, 1);
  assert.deepEqual(S.rules(undefined), { value: [], ignored: [] });
  const many = Array.from({ length: 500 }, (_, i) => rule({ match: '/p' + i }));
  const r = S.rules(many);
  assert.equal(r.value.length, S.MAX_RULES);
  assert.match(r.ignored[0], /Only the first 200 of 500/);
});

test('rules: odd header names and values are dropped, and the total size is bounded', () => {
  const r = S.rules([rule({ action: 'mock', status: 200, body: 'ok', headers: JSON.parse('{"good-name":"v","bad name":"v","x-n":5,"__proto__":"x"}') })]);
  assert.deepEqual(r.value[0].headers, { 'good-name': 'v' });
  const big = Array.from({ length: 5 }, (_, i) => rule({ action: 'mock', status: 200, match: '/' + i, body: 'x'.repeat(900000) }));
  const b = S.rules(big);
  assert.equal(b.value.length, 2);
  assert.ok(b.ignored.some((l) => /too large/.test(l)));
});

test('fuzz: random stored rules never throw and every kept rule has a known action' + ' (seed 2)', () => {
  const r = gen.rng(2);
  const junk = [null, undefined, 0, 5, -1, NaN, '', 'x', '(', {}, [], true, 'x'.repeat(3000), { a: 1 }, 'mock', 'block', 'delay', 'headers', 'redirect', 200, 99999];
  for (let i = 0; i < 2000; i++) {
    const raw = Array.from({ length: r.int(6) }, () => (r.chance(0.2) ? r.pick(junk) : Object.fromEntries(['match', 'regex', 'method', 'kinds', 'action', 'status', 'delay', 'redirect', 'headers', 'body', 'enabled'].filter(() => r.chance(0.7)).map((k) => [k, r.pick(junk)]))));
    const out = S.rules(r.chance(0.1) ? r.pick(junk) : raw);
    for (const x of out.value) assert.ok(['block', 'mock', 'delay', 'headers', 'redirect'].includes(x.action));
  }
});

/* ---------- performance history ---------- */

const KEY = 'k' + 'a1b2c3d4e5f6a1b2c3d4e5f6';

test('a good history passes through; bad keys, points and numbers are dropped with a count', () => {
  const good = { t: 1700000000000, lcp: 1200, fcp: 800, ttfb: 100, inp: null, cls: 0.05, load: 2000 };
  const r = S.perfHistory({
    [KEY]: [good, { t: 'now', lcp: 1 }, null, { t: 1700000001000, lcp: -5, fcp: 'x' }, { t: 1700000002000, lcp: 99999999 }, { t: 1700000003000, lcp: 900 }],
    'bad key': [good],
    ['k' + 'b'.repeat(24)]: 'nope',
  });
  assert.deepEqual(r.value[KEY].map((p) => p.t), [1700000000000, 1700000003000]);
  assert.equal(r.value[KEY][1].fcp, null);
  assert.equal(Object.keys(r.value).length, 1);
  assert.equal(r.ignored.length, 2);
  assert.match(r.ignored.join(' '), /2 saved entr/);
  assert.match(r.ignored.join(' '), /4 saved readings/);
});

test('history: not an object, or too long, is handled', () => {
  assert.deepEqual(S.perfHistory([1, 2]).value, {});
  assert.equal(S.perfHistory('x').ignored.length, 1);
  assert.deepEqual(S.perfHistory(undefined), { value: {}, ignored: [] });
  const pts = Array.from({ length: 1000 }, (_, i) => ({ t: 1700000000000 + i, lcp: 100 + i }));
  assert.equal(S.perfHistory({ [KEY]: pts }).value[KEY].length, 200);
});

/* ---------- Workspace records ---------- */

test('items: a good record is kept; a missing id or project is left out; bad fields are repaired', () => {
  assert.equal(S.item({ id: 'a', project: 'p', kind: 'element', title: 'T', created: 5, payload: { html: '<b>' } }).ok, true);
  assert.equal(S.item({ project: 'p' }).ok, false);
  assert.equal(S.item({ id: 'a' }).ok, false);
  assert.equal(S.item(null).ok, false);
  assert.equal(S.item('x').ok, false);
  const fixed = S.item({ id: 'a', project: 'p', kind: 7, title: { x: 1 }, created: 'yesterday', payload: null });
  assert.deepEqual([fixed.ok, fixed.item.kind, fixed.item.title, fixed.item.created], [true, 'other', 'Untitled', 0]);
  assert.equal(S.item({ id: 'a', project: 'p', title: 'x'.repeat(900) }).item.title.length, 500);
});

test('items: a record far larger than the limit is left out without being copied', () => {
  const huge = { id: 'a', project: 'p', kind: 'screenshot', title: 'big', payload: { data: 'x'.repeat(30 * 1000 * 1000) } };
  const t = Date.now();
  const r = S.item(huge);
  assert.equal(r.ok, false);
  assert.match(r.why, /larger than 25 MB/);
  const all = S.records([huge, { id: 'b', project: 'p' }, { ...huge, id: 'c', sealed: { ct: 'x' } }, { ...huge, project: undefined }, null], S.item, 'items');
  assert.deepEqual(all.large, [{ id: 'a', sealed: false }, { id: 'c', sealed: true }]);
  assert.deepEqual(all.value.map((x) => x.id), ['b']);
  assert.ok(Date.now() - t < 1000);
  assert.equal(S.item({ id: 'a', project: 'p', payload: { data: 'x'.repeat(5 * 1000 * 1000) } }).ok, true);
});

test('items: a sealed record keeps its stored fields', () => {
  const sealed = { id: 's', project: 'p', kind: 'security', created: 9, title: 'Sealed item', sealed: true, v: 1, iv: 'AAAA', ct: 'BBBB' };
  assert.deepEqual(S.item(sealed).item, sealed);
});

test('records(): filters a list and says how many were left out and why', () => {
  const list = [{ id: 'a', project: 'p' }, null, { id: 'b' }, { id: 'c', project: 'p', kind: 'data' }];
  const r = S.records(list, S.item, 'items');
  assert.equal(r.value.length, 2);
  assert.equal(r.ignored.length, 1);
  assert.match(r.ignored[0], /Workspace: 2 saved items left out \(not a record; it does not belong to a project\)/);
  assert.equal(S.records('x', S.item, 'items').ignored.length, 1);
  assert.equal(S.records([{ id: 'p1', name: 5 }, { name: 'x' }], S.project, 'projects').value[0].name, 'Untitled project');
});

test('weight() stops early on a huge value and counts bytes of binary data', () => {
  const t = Date.now();
  assert.ok(S.weight({ a: 'x'.repeat(50 * 1000 * 1000) }, 1000) > 1000);
  assert.ok(Date.now() - t < 500);
  assert.equal(S.weight({ a: new Uint8Array(100) }, 1e9), 100);
  const cyc = { a: 'x' };
  cyc.self = cyc;
  assert.ok(S.weight(cyc, 1e6) > 0, 'a self-referencing value ends instead of looping');
});

test('density: settings from 4.4 get the comfortable default, compact is kept and anything else is named', () => {
  const defaults = { ...DEFAULTS, density: 'comfortable' };
  assert.equal(S.settings({ theme: 'dark' }, defaults).value.density, 'comfortable');
  assert.equal(S.settings({ density: 'compact' }, defaults).value.density, 'compact');
  const bad = S.settings({ density: 'tiny' }, defaults);
  assert.equal(bad.value.density, 'comfortable');
  assert.ok(bad.ignored.some((l) => l.startsWith('density:')));
});

test('startTab: older settings open at Home, "last" is kept and anything else is named', () => {
  const defaults = { ...DEFAULTS, startTab: 'home' };
  assert.equal(S.settings({ theme: 'dark', lastTab: 'network' }, defaults).value.startTab, 'home');
  assert.equal(S.settings({ startTab: 'last' }, defaults).value.startTab, 'last');
  const bad = S.settings({ startTab: 'tokens' }, defaults);
  assert.equal(bad.value.startTab, 'home');
  assert.ok(bad.ignored.some((l) => l.startsWith('startTab:')));
});

test('Builder sections: a good one is kept, odd fields are dropped, a damaged one is refused with a reason', () => {
  const tree = { t: 'section', c: ['wrap'], k: ['Hi'] };
  const good = S.builderSection({ version: 1, kind: 'hero', name: 'Hero', mode: 'css', tree, extraCss: '.a{color:red}', style: { '--dfb-bg': '#112233', color: 'red', 'padding-block': '30px' }, vars: { '--dfb-font': 'Georgia', bad: 'x' } });
  assert.equal(good.ok, true);
  assert.deepEqual(good.value, { version: 1, kind: 'hero', mode: 'css', tree, name: 'Hero', extraCss: '.a{color:red}', style: { '--dfb-bg': '#112233', 'padding-block': '30px' }, vars: { '--dfb-font': 'Georgia' } });
  const tw = S.builderSection({ version: 1, kind: 'footer', mode: 'tw', tree, extraCss: '.x{}', style: { '--dfb-bg': '#000000' } });
  assert.deepEqual([tw.value.name, tw.value.extraCss, tw.value.style], ['footer', '', {}]);
  const refused = [
    [null, 'not a saved section'],
    [{ version: 2, kind: 'hero', mode: 'css', tree }, 'version'],
    [{ version: 1, kind: 'Hero"', mode: 'css', tree }, 'section name'],
    [{ version: 1, kind: 'hero', mode: 'js', tree }, 'styled'],
    [{ version: 1, kind: 'hero', mode: 'css', tree: 'x' }, 'no element'],
    [{ version: 1, kind: 'hero', mode: 'css', tree: { t: 'div', k: ['x'.repeat(500000)] } }, 'too large'],
    [{ version: 1, kind: 'hero', mode: 'css', tree, extraCss: 5 }, 'extra CSS'],
  ];
  for (const [p, why] of refused) {
    const r = S.builderSection(p);
    assert.equal(r.ok, false);
    assert.match(r.why, new RegExp(why));
  }
  const polluted = S.builderSection(JSON.parse('{"version":1,"kind":"hero","mode":"css","tree":{"t":"p"},"style":{"__proto__":{"x":1}},"vars":{"__proto__":{"y":1}}}'));
  assert.equal(polluted.ok, true);
  assert.equal({}.x, undefined);
  assert.deepEqual(polluted.value.style, {});
});

/* ---------- Page Compare snapshots ---------- */

test('Page Compare: a kept snapshot comes back with only the fields Compare reads, within limits', () => {
  const snap = {
    url: 'https://shop.example/cart',
    title: 'Cart',
    takenAt: '2026-12-05T10:00:00.000Z',
    viewport: { width: 1200, height: 800, dpr: 1 },
    pageHeight: 2400,
    meta: { description: 'x', extra: { nested: true } },
    dom: {
      elements: 10,
      tags: { div: 4, 'bad tag': 1, p: -1 },
      headings: [{ level: 1, text: 'Cart' }, { level: 9, text: 'no' }, 'no'],
      text: ['a', 5, 'x'.repeat(300)],
      links: { list: ['https://shop.example/', 7], over: 2 },
      images: 'not a list',
      forms: 1,
    },
    styles: [{ key: 'body', style: { color: 'red', bad: { x: 1 } } }, { style: {} }],
    tokens: { colors: ['#fff', 3], variables: { '--a': '1px', '--b': 2 } },
    perf: { ttfb: 80, lcp: 'slow', other: 5 },
    script: 'should not come back',
  };
  const shot = 'data:image/png;base64,iVBORw0KGgo=';
  const r = S.pageCompare({ A: snap, B: null, shots: { A: shot, B: shot } });
  assert.deepEqual(r.ignored, []);
  const a = r.value.A;
  assert.equal(a.url, 'https://shop.example/cart');
  assert.deepEqual(a.dom.tags, { div: 4 });
  assert.deepEqual(a.dom.headings, [{ level: 1, text: 'Cart' }]);
  assert.deepEqual(a.dom.text, ['a']);
  assert.deepEqual(a.dom.links, { list: ['https://shop.example/'], over: 2 });
  assert.deepEqual(a.dom.images, { list: [], over: 0 });
  assert.deepEqual(a.styles, [{ key: 'body', style: { color: 'red' } }]);
  assert.deepEqual(a.tokens.colors, ['#fff']);
  assert.deepEqual(a.tokens.variables, { '--a': '1px' });
  assert.equal(a.perf.ttfb, 80);
  assert.equal(a.perf.lcp, null);
  assert.equal('other' in a.perf, false);
  assert.deepEqual(a.meta, { description: 'x' });
  assert.equal('script' in a, false);
  assert.equal(r.value.B, null);
  // A screenshot only comes back with its snapshot.
  assert.deepEqual(Object.keys(r.value.shots), ['A']);
});

test('Page Compare: unusable snapshots and screenshots are left out with a note', () => {
  assert.deepEqual(S.pageCompare(undefined), { value: { A: null, B: null, shots: {} }, ignored: [] });
  assert.equal(S.pageCompare('x').ignored.length, 1);
  const r = S.pageCompare({
    A: { url: 'https://a.example/', takenAt: 'not a date', dom: {} },
    B: { url: 'https://b.example/', takenAt: '2026-12-05T10:00:00Z', dom: {} },
    shots: { B: 'javascript:alert(1)' },
  });
  assert.equal(r.value.A, null);
  assert.ok(r.value.B);
  assert.deepEqual(r.value.shots, {});
  assert.deepEqual(r.ignored, ['Kept snapshot A was not usable and was left out.', 'The screenshot of snapshot B was not usable and was left out.']);
});

test('Page Compare snapshot file: read back with its screenshot, or refused with a reason', () => {
  const P = require('../lib/pagecompare.js');
  const snap = { url: 'https://shop.example/cart', title: 'Cart', takenAt: '2026-12-05T10:00:00.000Z', dom: { elements: 10, text: ['a'] }, script: 'should not come back' };
  const shot = 'data:image/png;base64,iVBORw0KGgo=';
  const file = JSON.parse(JSON.stringify({ ...P.snapshotFile(snap), screenshot: shot }));
  const r = S.snapshotFile(file);
  assert.deepEqual(r.ignored, []);
  assert.equal(r.value.snapshot.url, 'https://shop.example/cart');
  assert.equal(r.value.snapshot.takenAt, '2026-12-05T10:00:00.000Z');
  assert.equal('script' in r.value.snapshot, false);
  assert.equal(r.value.screenshot, shot);
  // Without a screenshot.
  assert.equal(S.snapshotFile(P.snapshotFile(snap)).value.screenshot, null);
  // A bad screenshot is left out; the snapshot is still read.
  const bad = S.snapshotFile({ ...file, screenshot: 'data:text/html,<script>x</script>' });
  assert.equal(bad.value.screenshot, null);
  assert.deepEqual(bad.ignored, ['The screenshot in the file was not usable and was left out.']);
  // Not a snapshot file, a later version, a damaged snapshot.
  assert.equal(S.snapshotFile({ A: snap }).error, 'It is not a DevForge snapshot file.');
  assert.equal(S.snapshotFile(null).error, 'It is not a DevForge snapshot file.');
  assert.equal(S.snapshotFile({ ...file, version: 2 }).error, 'It was saved by a version of DevForge this one does not know.');
  assert.equal(S.snapshotFile({ ...file, snapshot: { ...snap, takenAt: 'yesterday' } }).error, 'The snapshot in it is damaged or incomplete.');
});

test('settings file: what is saved, and that it reads back to the same settings and rules', () => {
  const current = { ...DEFAULTS, theme: 'dark', density: 'compact', lastTab: 'network', seenWelcome: true, onboarded: true, shortcuts: { 'tab-css': 'Ctrl+Alt+C' }, allowAllSites: false, siteAllowlist: ['https://example.com'] };
  const rule = { match: '/api', regex: false, method: '*', kinds: 'any', action: 'block' };
  const file = S.makeSettingsFile(current, [rule], '5.0.0', '2026-12-11T10:00:00.000Z');
  assert.equal(file.format, 'devforge-settings');
  assert.equal(file.version, 1);
  for (const k of ['lastTab', 'seenWelcome', 'onboarded']) assert.equal(k in file.settings, false, k + ' belongs to this install only');
  assert.equal(file.settings.theme, 'dark');
  const back = S.settingsFile(JSON.parse(JSON.stringify(file)));
  assert.equal(back.error, undefined);
  assert.deepEqual(back.ignored, []);
  assert.deepEqual(back.value.settings, file.settings);
  assert.deepEqual(back.value.rules, [rule]);
  assert.equal(back.value.savedBy, '5.0.0');
  assert.equal(back.value.savedAt, '2026-12-11T10:00:00.000Z');
  assert.equal(S.makeSettingsFile(current, null, '5.0.0', 'x').rules, undefined, 'no rules key when rules are not included');
  assert.equal(S.settingsFile(S.makeSettingsFile(current, null, '5.0.0', 'x')).value.rules, null);
});

test('settings file: bad values are named and left out; a file that is not one is refused', () => {
  const r = S.settingsFile({ format: 'devforge-settings', version: 1, savedBy: '<b>', savedAt: 'never', settings: { theme: 'neon', density: 'compact', lastTab: 'css', __proto__x: 1, scanRetention: 9999 }, rules: [null, { action: 'block', match: '/x' }] });
  assert.deepEqual(r.value.settings, { density: 'compact' });
  assert.ok(r.ignored.some((t) => /^theme:/.test(t)));
  assert.ok(r.ignored.some((t) => /^scanRetention:/.test(t)));
  assert.ok(r.ignored.some((t) => /2 unknown settings left out \(lastTab, __proto__x\)/.test(t)), r.ignored.join(' | '));
  assert.ok(r.ignored.some((t) => /^Interception rule 1:/.test(t)));
  assert.equal(r.value.rules.length, 1);
  assert.equal(r.value.savedBy, null);
  assert.equal(r.value.savedAt, null);
  assert.ok(!r.ignored.join(' ').includes('neon'), 'the bad value itself is not echoed');
  for (const bad of [null, [], 'x', { format: 'devforge-page-snapshot', version: 1 }, { format: 'devforge-settings', version: 2, settings: {} }, { format: 'devforge-settings', version: 1 }, { format: 'devforge-settings', version: 1, settings: [] }]) {
    assert.ok(S.settingsFile(bad).error, JSON.stringify(bad));
  }
  const proto = S.settingsFile(JSON.parse('{"format":"devforge-settings","version":1,"settings":{"__proto__":{"theme":"dark"}}}'));
  assert.deepEqual(proto.value.settings, {});
  assert.equal({}.theme, undefined);
});

test('settings file: random input never throws', () => {
  const r0 = gen.rng(7).next;
  const pick = (a) => a[Math.floor(r0() * a.length)];
  const any = (d) => {
    const k = r0();
    if (d > 3 || k < 0.3) return pick([null, true, false, 0, -1, 1e9, NaN, '', 'dark', 'x'.repeat(50), '__proto__', 'https://a.b']);
    if (k < 0.6) return Array.from({ length: Math.floor(r0() * 4) }, () => any(d + 1));
    const o = {};
    for (let i = 0; i < 4; i++) o[pick(['theme', 'density', 'shortcuts', 'siteAllowlist', 'scanRetention', 'action', 'match', 'zz', 'constructor'])] = any(d + 1);
    return o;
  };
  for (let i = 0; i < 500; i++) {
    const r = S.settingsFile({ format: 'devforge-settings', version: 1, settings: any(0), rules: any(0) });
    assert.ok(r.error || (r.value && typeof r.value.settings === 'object' && Array.isArray(r.ignored)));
  }
});

test('answer feedback: valid votes are kept, anything else is left out with a note', () => {
  const at = 1766200000000;
  const good = { vote: 'up', feature: 'css', engine: 'chrome', verdict: 'verified', at };
  const r = S.aiFeedback({
    'css-0a1b2c3d': good,
    'css-0a1b2c3e': { ...good, vote: 'maybe' },
    'css-0a1b2c3f': { ...good, engine: 'gpt' },
    'css-0a1b2c40': { ...good, at: -1 },
    '__proto__': good,
    'css-0a1b2c41': { ...good, extra: '<img src=x>' },
  });
  assert.deepEqual(Object.keys(r.value).sort(), ['css-0a1b2c3d', 'css-0a1b2c41']);
  assert.deepEqual(r.value['css-0a1b2c41'], good);
  assert.match(r.ignored[0], /3 saved votes were not valid/);
  assert.deepEqual(S.aiFeedback(null), { value: {}, ignored: [] });
  assert.deepEqual(S.aiFeedback([good]).value, {});
  assert.match(S.aiFeedback('x').ignored[0], /not readable/);
});

test('a vote the card writes is one the rule keeps', () => {
  const R = require('../lib/aireport.js');
  const { cases } = require('../tools/ai-eval/golden/cases.json');
  let store = {};
  for (const c of cases) store = R.vote(store, R.caseKey(c), { vote: 'down', feature: c.feature, engine: 'chrome', verdict: 'blocked', at: 1 + cases.indexOf(c) });
  assert.equal(Object.keys(S.aiFeedback(store).value).length, cases.length);
  assert.deepEqual(S.aiFeedback(store).ignored, []);
});

test('a vote on any kind of answer card, from any engine, is one the rule keeps', () => {
  const R = require('../lib/aireport.js');
  const T = require('../lib/aitasks.js');
  const engines = [...require('../lib/airouter.js').ENGINES, 'chat'];
  let store = {};
  let at = 1;
  for (const feature of T.KINDS) for (const engine of engines) store = R.vote(store, feature + '-' + (at++).toString(16).padStart(8, '0'), { vote: 'up', feature, engine, verdict: 'verified', at });
  assert.equal(Object.keys(S.aiFeedback(store).value).length, T.KINDS.length * engines.length);
  assert.deepEqual(S.aiFeedback(store).ignored, []);
});

test('AI settings: engine, strictness, explanation level and downloads keep valid values and name the rest', () => {
  const R = require('../lib/aireport.js');
  const defaults = { ...DEFAULTS, aiEngine: 'auto', aiStrictness: 'balanced', aiLevel: 'beginner', aiDownloads: true };
  const keys = ['aiEngine', 'aiStrictness', 'aiLevel', 'aiDownloads'];
  const ok = S.settings({ aiEngine: 'off', aiStrictness: 'strict', aiLevel: 'expert', aiDownloads: false }, defaults);
  assert.deepEqual(keys.map((k) => ok.value[k]), ['off', 'strict', 'expert', false]);
  assert.deepEqual(ok.ignored, []);
  // The engine choices are the router's settings; the strictness choices are the card's.
  for (const v of ['auto', 'chrome', 'engine', 'off']) assert.equal(S.settings({ aiEngine: v }, defaults).value.aiEngine, v);
  for (const v of R.STRICTNESS) assert.equal(S.settings({ aiStrictness: v }, defaults).value.aiStrictness, v);
  const bad = S.settings({ aiEngine: 'gpt', aiStrictness: 'loose', aiLevel: 3, aiDownloads: 'yes' }, defaults);
  assert.deepEqual(keys.map((k) => bad.value[k]), ['auto', 'balanced', 'beginner', true]);
  for (const k of keys) assert.ok(bad.ignored.some((l) => l.startsWith(k + ':')), k);
  // Settings from before 5.1 get the defaults without a note.
  const old = S.settings({ theme: 'dark' }, defaults);
  assert.deepEqual(keys.map((k) => old.value[k]), ['auto', 'balanced', 'beginner', true]);
  assert.deepEqual(old.ignored, []);
  // They travel in a settings file, and a bad one in a file is named there too.
  for (const k of keys) assert.ok(S.SETTINGS_FILE_KEYS.includes(k), k);
  const f = S.settingsFile({ format: 'devforge-settings', version: 1, savedBy: '5.1.0', savedAt: '2026-12-22', settings: { aiEngine: 'chrome', aiLevel: 'nope' } });
  assert.equal(f.value.settings.aiEngine, 'chrome');
  assert.ok(!('aiLevel' in f.value.settings));
  assert.ok(f.ignored.some((l) => l.startsWith('aiLevel:')));
});

test('a set of files from the Sources tab is used only when every part of it is usable', () => {
  const file = { path: 'site/a.test/a.js', lang: 'js', text: 'a' };
  const set = (more = {}, files = [file]) => ({ version: 1, host: 'a.test', what: '', readme: '# a', files, ...more });
  const raw = { path: 'b.css', lang: null, raw: '\0\xff', charset: 'windows-1252' };
  assert.deepEqual(S.sourceSet(set({ x: 1 }, [{ ...file, y: 2 }, raw])), { ok: true, value: set({}, [file, raw]) });
  assert.equal(S.sourceSet(set({}, [{ ...file, lang: 'vb' }])).value.files[0].lang, null);
  assert.deepEqual(S.sourceSet(set({}, [{ ...file, raw: 'b', charset: 'utf-8' }])).value.files[0], file);
  const why = (p) => {
    const r = S.sourceSet(p);
    return r.ok ? 'ok' : r.why;
  };
  for (const p of [null, 'x', [], 5]) assert.equal(why(p), 'it is not a saved set of files');
  assert.equal(why(set({ version: 2 })), 'it was saved by a version this one does not know');
  for (const more of [{ host: 5 }, { host: 'a'.repeat(301) }, { what: null }, { what: 'a'.repeat(1001) }, { readme: {} }, { readme: 'a'.repeat(1000001) }]) assert.equal(why(set(more)), 'it does not say where its files are from');
  for (const files of [null, {}, [], new Array(50001).fill(file)]) assert.equal(why({ ...set(), files }), 'its list of files is not usable');
  for (const f of [null, 'x', {}, { ...file, path: '' }, { ...file, path: 5 }, { ...file, path: 'a'.repeat(4001) }, { ...file, text: 5 }, { ...raw, raw: 5 }, { ...raw, raw: '\u0100' }, { ...raw, charset: undefined }, { ...raw, charset: 'no-such' }, { ...raw, charset: 'utf-8' + ' '.repeat(40) }])
    assert.equal(why(set({}, [file, f])), 'one of its files is not usable', JSON.stringify(f));
  assert.equal(why(set({}, new Array(50000).fill(file))), 'ok');
});
