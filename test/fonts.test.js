// The panel uses two font families, both defined once in sidepanel.css (--font and --mono).
// A font-family written anywhere else would bring back the mix of fonts this rule removed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

// Places that show another font as content. They are not part of the panel's own type.
const ALLOWED = [
  ['panel/tokens.js', 'fontFamily: f.value'], // a sample of each font the scanned page uses
  ['panel/playground.js', 'font-family:system-ui'], // starter CSS for the user's own playground page
];

function fontRules(css) {
  const out = [];
  const body = css.replace(/@font-face\s*{[^}]*}/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const m of body.matchAll(/(?:^|[;{\s])(font-family|font)\s*:\s*([^;}]+)/g)) out.push({ prop: m[1], value: m[2].trim().replace(/\s+/g, ' ') });
  return out;
}

function badFontRules(css) {
  return fontRules(css).filter(({ value }) => !/^(inherit|var\(--font\)|var\(--mono\))$/.test(value) && !/\bvar\(--(font|mono)\)$/.test(value));
}

test('sidepanel.css sets fonts only through --font and --mono', () => {
  const css = read('sidepanel.css');
  assert.ok(/--font:\s*'Source Serif 4'/.test(css), 'the --font token is defined');
  assert.ok(/--mono:\s*ui-monospace/.test(css), 'the --mono token is defined');
  assert.ok(fontRules(css).length > 5, 'the rule finder sees the font declarations');
  assert.deepStrictEqual(badFontRules(css), []);
});

test('the font check catches a stray font-family', () => {
  assert.deepStrictEqual(badFontRules('.x { font-family: Arial, sans-serif; }').length, 1);
  assert.deepStrictEqual(badFontRules('.x { font: 12px/1.4 Arial; }').length, 1);
  assert.deepStrictEqual(badFontRules('.x { font: 11px/1.4 var(--mono); font-family: inherit; }'), []);
});

test('panel code and HTML do not set their own font family', () => {
  const files = ['sidepanel.html', ...fs.readdirSync(path.join(root, 'panel')).filter((f) => f.endsWith('.js')).map((f) => 'panel/' + f)];
  const found = [];
  for (const f of files) {
    const src = read(f);
    for (const m of src.matchAll(/fontFamily\s*:[^,}\n]*|font-family\s*:[^;'"}\n]*/g)) {
      if (ALLOWED.some(([file, text]) => file === f && m[0].startsWith(text.split(':')[0]) && src.includes(text))) continue;
      found.push(f + ': ' + m[0]);
    }
  }
  assert.deepStrictEqual(found, []);
});
