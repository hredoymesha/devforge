const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const P = require('../lib/pagecompare.js');
const D = require('../lib/elementdoc.js');

// Reads one Markdown table row the way GitHub does (cmark-gfm): a pipe after a backslash belongs to
// the cell, any other pipe ends it; then "\|" becomes "|", and in plain text a backslash before an
// ASCII punctuation mark is dropped and the mark kept.
const PUNCT = /[!-/:-@[-`{-~]/;
function plain(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length && PUNCT.test(s[i + 1])) out += s[++i];
    else out += s[i];
  }
  return out;
}
function cells(line) {
  const parts = [];
  let cur = '';
  const body = line.trim().replace(/^\|/, '');
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\' && body[i + 1] === '|') {
      cur += '\\|';
      i++;
    } else if (body[i] === '|') {
      parts.push(cur);
      cur = '';
    } else cur += body[i];
  }
  if (cur.trim()) parts.push(cur);
  return parts.map((c) => plain(c.trim().replace(/\\\|/g, '|')));
}

// Text a person may well have in a page: a regular expression, a Windows path, a CSS escape.
const TRICKY = ['a\\|b', '^\\d+\\.\\d$', 'C:\\temp\\', '"\\201C"', 'x | y'];

test('Page Compare Markdown: table cells show backslashes and pipes as they are', () => {
  const a = {
    url: 'https://shop.example/',
    title: 'Cart',
    viewport: { width: 1200, height: 800, dpr: 1 },
    meta: { description: 'Your cart' },
    dom: { elements: 1, tags: {}, headings: [], text: [], links: { list: [] }, images: { list: [] }, scripts: { list: [] }, stylesheets: { list: [] } },
    styles: [],
    tokens: { colors: [], variables: {} },
    perf: {},
  };
  for (const t of TRICKY) {
    const b = JSON.parse(JSON.stringify(a));
    b.title = t;
    b.meta.description = t;
    const md = P.toMarkdown(P.compare(a, b));
    const row = md.split('\n').find((l) => /^\| Title \|/.test(l));
    assert.ok(row, md);
    assert.deepEqual(cells(row), ['Title', a.title, t], row);
  }
});

test('element README: notes and collected items show backslashes and pipes as they are', () => {
  for (const t of TRICKY) {
    const part = D.partReadme({ facts: { tag: 'div', classes: [], elementCount: 1, tagCount: {}, outline: [], pageUrl: 'https://example.test/' }, css: '', files: [{ path: 'data/x.txt', note: t }], tool: 'DevForge', created: '2026-01-01T00:00:00.000Z' });
    const row = part.split('\n').find((l) => l.startsWith('| `data/x.txt`'));
    assert.equal(cells(row)[1], t.replace(/\s+/g, ' '), row);
    const page = D.pageReadme({ facts: { pageTitle: 'P', elementCount: 1, tagCount: {}, pageUrl: 'https://example.test/' }, files: [], manifest: { items: [{ item: 'Scripts', status: t, files: 1 }] }, tool: 'DevForge', created: '2026-01-01T00:00:00.000Z' });
    const prow = page.split('\n').find((l) => l.startsWith('| Scripts |'));
    assert.equal(cells(prow)[1], t.replace(/\s+/g, ' '), prow);
  }
});

test('Data tab Markdown: table cells show backslashes and pipes as they are', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'panel', 'core.js'), 'utf8');
  const start = src.indexOf('function toMD(rows) {');
  assert.ok(start >= 0, 'toMD not found in panel/core.js');
  const toMD = vm.runInNewContext('(' + src.slice(start, src.indexOf('\n}\n', start) + 2) + ')');
  for (const t of TRICKY) {
    const md = toMD([{ value: t }]);
    assert.deepEqual(cells(md.split('\n')[2]), [t], md);
  }
});
