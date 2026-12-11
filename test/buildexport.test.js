const test = require('node:test');
const assert = require('node:assert');
const X = require('../lib/buildexport.js');
const S = require('../lib/sections.js');

const hero = (over = {}) => ({ version: 1, kind: 'hero', name: 'Hero', mode: 'css', tree: JSON.parse(JSON.stringify(S.byId('hero').tree)), extraCss: '', style: {}, vars: {}, ...over });
const count = (s, part) => s.split(part).length - 1;

test('each section keeps its own colours, style and extra CSS; shared rules appear once', () => {
  const a = hero({ vars: { '--dfb-accent': '#c2185b' }, style: { '--dfb-bg': '#112233', 'padding-block': '' }, extraCss: '.title{letter-spacing:3px}' });
  const b = hero({ extraCss: '.title{letter-spacing:9px}' });
  const css = X.cssPatch([a, b], { host: 'shop.example' });
  assert.match(css, /^\/\* Sections made with DevForge Builder on shop\.example\./);
  assert.strictEqual(count(css, S.BASE), 1);
  assert.strictEqual(count(css, S.byId('hero').css), 1);
  assert.match(css, /\.dfb\.dfb-hero\.dfb-s1\{[^}]*--dfb-accent:#c2185b[^}]*--dfb-bg:#112233/);
  assert.ok(!/padding-block/.test(css), 'an empty style value is left out');
  assert.match(css, /\.dfb\.dfb-hero\.dfb-s2\{[^}]*--dfb-accent:#4f46e5/);
  assert.match(css, /\.dfb-s1:is\(\.dfb-hero__title\),\.dfb-s1 :is\(\.dfb-hero__title\)\{letter-spacing:3px\}/);
  assert.match(css, /\.dfb-s2:is\(\.dfb-hero__title\),\.dfb-s2 :is\(\.dfb-hero__title\)\{letter-spacing:9px\}/);
});

test('the download has a page, one CSS file, and React, Vue and Web Component code per section', () => {
  const t = hero().tree;
  t.k[0].k = ['Edited <b>&'];
  const files = X.files([hero({ tree: t }), hero(), { ...hero(), kind: 'nope' }], { host: 'shop.example', date: '2026-12-05', left: 1 });
  const paths = files.map((f) => f.path);
  assert.deepStrictEqual(paths, ['index.html', 'styles.css', 'react/Hero.jsx', 'react/Hero.css', 'vue/Hero.vue', 'web-components/dfb-hero-1.js', 'react/Hero2.jsx', 'react/Hero2.css', 'vue/Hero2.vue', 'web-components/dfb-hero-2.js', 'README.md']);
  const get = (p) => files.find((f) => f.path === p).data;
  assert.match(get('index.html'), /<section class="dfb dfb-hero[^"]* dfb-s1">/);
  assert.match(get('index.html'), /dfb-s2/);
  assert.ok(get('index.html').includes('Edited &lt;b&gt;&amp;'));
  assert.ok(get('react/Hero.jsx').includes('{"Edited <b>&"}'), 'JSX text is a string literal');
  assert.match(get('react/Hero.jsx'), /className="dfb dfb-hero[^"]* dfb-s1"/);
  assert.ok(get('react/Hero.css').includes('.dfb.dfb-hero.dfb-s1{'));
  assert.ok(get('vue/Hero2.vue').includes('dfb-s2'));
  assert.match(get('web-components/dfb-hero-1.js'), /customElements\.define\('dfb-hero-1'/);
  assert.strictEqual(get('styles.css'), X.cssPatch([hero({ tree: t }), hero()], { host: 'shop.example' }));
  const readme = get('README.md');
  assert.match(readme, /^# Sections from shop\.example\n/);
  assert.match(readme, /on 2026-12-05\. 2 sections/);
  assert.match(readme, /1 section was left out, because hidden or off the page/);
  assert.ok(!/Tailwind classes have no CSS/.test(readme));
});

test('what a page could have put in a section cannot get into the code', () => {
  const t = { t: 'section', c: ['wrap'], a: { onclick: 'x()', style: 'color:red', id: 'i' }, k: [{ t: 'script', k: ['alert(1)'] }, { t: 'a', a: { href: 'javascript:alert(1)' }, k: ['</style><script>alert(2)</script>'] }, { t: 'iframe', a: { src: 'https://x.test' } }] };
  const bad = hero({ tree: t, name: 'Hero */ </style>', extraCss: 'body{color:red} .a{background:url(https://x.test/a.png)} .b{color:blue}', style: { '--dfb-bg': 'red;}body{x:y', color: 'red' }, vars: { '--dfb-accent': '#fff}body{x:y}', '--evil': 'x' } });
  const files = X.files([bad], { host: 'a*/b' });
  const all = files.map((f) => f.data).join('\n');
  // In HTML and Vue files page text is escaped; in .jsx and .js files it is a quoted string, shown as text.
  const markup = files.filter((f) => /\.(html|vue)$/.test(f.path)).map((f) => f.data).join('\n');
  assert.ok(!/<script>alert/.test(markup) && markup.includes('&lt;script&gt;alert(2)'));
  assert.ok(files.find((f) => /^react\/.*\.jsx$/.test(f.path)).data.includes('{"</style><script>alert(2)</script>"}'));
  for (const no of [/onclick/i, /<script>alert\(1/, /javascript:/i, /<iframe/i, /url\(/i, /body\{color:red/, /x:y/, /--evil/, /style="color:red"/]) assert.ok(!no.test(all), String(no));
  assert.match(all, /\.dfb-s1:is\(\.dfb-hero__b\),\.dfb-s1 :is\(\.dfb-hero__b\)\{color:blue\}/, 'the harmless part of the extra CSS is kept');
  assert.ok(!files.find((f) => f.path === 'styles.css').data.slice(0, 80).includes('a*/b'), 'the host cannot close the comment');
});

test('Tailwind sections: their classes, no CSS of their own and no web component', () => {
  const tw = { ...hero(), mode: 'tw', tree: JSON.parse(JSON.stringify(S.byId('footer').tree)), kind: 'footer', name: 'Footer' };
  const files = X.files([tw], { host: 'x' });
  const paths = files.map((f) => f.path);
  assert.ok(!paths.some((p) => p.startsWith('web-components/')));
  assert.match(files.find((f) => f.path === 'index.html').data, /<footer class="[^"]*\b(flex|grid|p[xy]?-\d|bg-)/);
  assert.match(files.find((f) => f.path === 'styles.css').data, /No section with its own CSS/);
  assert.match(files.find((f) => f.path === 'README.md').data, /need the site's Tailwind build/);
  assert.deepStrictEqual(paths.filter((p) => /^(react|vue)\//.test(p)), ['react/Footer.jsx', 'vue/Footer.vue'], 'no empty CSS file');
  assert.ok(!/import '.*\.css'/.test(files.find((f) => f.path === 'react/Footer.jsx').data), 'no import of a CSS file that is not there');
  assert.ok(!/<style/.test(files.find((f) => f.path === 'vue/Footer.vue').data), 'no empty style block');
});

test('nothing usable gives a page with no sections, not an error', () => {
  const files = X.files([null, { kind: 'hero' }, 5], {});
  assert.match(files.find((f) => f.path === 'README.md').data, /0 sections/);
});
