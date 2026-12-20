// Every column of a panel table has a header a screen reader can read. A column of buttons gets a
// hidden one (hiddenLabel('Actions')); an empty '' header is reported by axe as empty-table-header.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const dir = path.resolve(__dirname, '..', 'panel');

// The header array of each table([...], ...) call, as written in the source.
function headers(src) {
  const out = [];
  for (const m of src.matchAll(/\btable\(\s*\[/g)) {
    let i = m.index + m[0].length;
    const start = i - 1;
    let depth = 1;
    let q = null;
    for (; i < src.length && depth; i++) {
      const c = src[i];
      if (q) {
        if (c === '\\') i++;
        else if (c === q) q = null;
        continue;
      }
      if (c === "'" || c === '"' || c === '`') q = c;
      else if ('[({'.includes(c)) depth++;
      else if ('])}'.includes(c)) depth--;
    }
    out.push({ line: src.slice(0, start).split('\n').length, text: src.slice(start, i) });
  }
  return out;
}
const empty = (text) => /(^\[|,)\s*(''|"")\s*(?=,|\]$)/.test(text);

test('no panel table has an empty column header', () => {
  const bad = [];
  let seen = 0;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    for (const t of headers(fs.readFileSync(path.join(dir, f), 'utf8'))) {
      seen++;
      if (empty(t.text)) bad.push(`panel/${f}:${t.line} ${t.text}`);
    }
  }
  assert.ok(seen > 40, `the finder sees the tables (${seen})`);
  assert.deepStrictEqual(bad, []);
});

test('the header finder catches an empty header in any place', () => {
  const found = (s) => headers(s).filter((t) => empty(t.text)).length;
  assert.strictEqual(found("table(['A', ''], rows)"), 1);
  assert.strictEqual(found("table(['', 'A'], rows)"), 1);
  assert.strictEqual(found("table(\n  ['A', \"\", 'B'],\n  rows\n)"), 1);
  assert.strictEqual(found("table(['A', hiddenLabel('Actions')], rows.map((r) => [r.a, '']))"), 0);
  assert.strictEqual(found("table(['A', 'B'], [['', '']])"), 0);
});
