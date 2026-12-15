const test = require('node:test');
const assert = require('node:assert');
const T = require('../lib/buildtree.js');
const S = require('../lib/sections.js');

// A tiny stand-in for the DOM, enough to see what build() makes.
const fakeOps = () => ({
  el: (t) => ({ t, attrs: {}, kids: [] }),
  attr: (e, k, v) => (e.attrs[k] = v),
  text: (s) => ({ text: s }),
  add: (p, c) => p.kids.push(c),
});
const flat = (n, out = []) => {
  out.push(n);
  (n.kids || []).forEach((k) => flat(k, out));
  return out;
};

test('unsafe tags are left out', () => {
  const tree = { t: 'section', k: [{ t: 'script', k: ['alert(1)'] }, { t: 'iframe', a: { src: 'https://x.test' } }, { t: 'object' }, { t: 'embed' }, { t: 'style', k: ['body{}'] }, { t: 'svg' }, { t: 'p', k: ['kept'] }] };
  const { tree: out, removed } = T.sanitize(tree);
  assert.deepStrictEqual(out.k.map((k) => k.t), ['p']);
  for (const tag of ['script', 'iframe', 'object', 'embed', 'style', 'svg']) assert.ok(removed.includes('<' + tag + '> element'), tag);
});

test('event handlers, style and id attributes are left out', () => {
  const { tree, removed } = T.sanitize({ t: 'div', a: { onclick: 'x()', ONMOUSEOVER: 'y()', style: 'color:red', id: 'main', title: 'ok', 'aria-label': 'ok', 'data-x': '1', 'data-df-build': 'b9' } });
  assert.deepStrictEqual(tree.a, { title: 'ok', 'aria-label': 'ok', 'data-x': '1' });
  assert.ok(removed.includes('event handler onclick'));
  assert.ok(removed.includes('event handler onmouseover'));
});

test('links: only web, mail, phone and relative addresses survive', () => {
  const ok = ['https://example.com', 'http://example.com/a', '#top', '/about', 'page.html', 'mailto:a@b.c', 'tel:+1555'];
  const bad = ['javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'java\tscript:alert(1)', ' \njavascript:alert(1)', 'java\u0000script:x', 'data:text/html,<script>', 'vbscript:x', 'file:///etc/passwd'];
  for (const href of ok) assert.strictEqual(T.sanitize({ t: 'a', a: { href } }).tree.a.href, href, href);
  for (const href of bad) assert.strictEqual(T.sanitize({ t: 'a', a: { href } }).tree.a.href, undefined, JSON.stringify(href));
});

test('image addresses: web, relative and raster data images only', () => {
  assert.ok(T.safeSrc('https://example.com/a.png'));
  assert.ok(T.safeSrc('img/a.png'));
  assert.ok(T.safeSrc('data:image/png;base64,iVBORw0KGgo='));
  assert.ok(!T.safeSrc('data:image/svg+xml;base64,PHN2Zz4='));
  assert.ok(!T.safeSrc('javascript:alert(1)'));
  assert.strictEqual(T.sanitize({ t: 'p', a: { src: 'https://x.test/a.png' } }).tree.a.src, undefined, 'src only on img');
});

test('forms lose action and method; odd input and button types are dropped', () => {
  const { tree, removed } = T.sanitize({ t: 'form', a: { action: 'https://evil.test/collect', method: 'post' }, k: [{ t: 'input', a: { type: 'hidden', name: 'x' } }, { t: 'input', a: { type: 'email' } }, { t: 'button', a: { type: 'menu' } }] });
  assert.deepStrictEqual(tree.a, {});
  assert.ok(removed.includes('action attribute on <form>'));
  assert.deepStrictEqual(tree.k[0].a, { name: 'x' });
  assert.deepStrictEqual(tree.k[1].a, { type: 'email' });
  assert.deepStrictEqual(tree.k[2].a, {});
});

test('a link to a new tab gets rel="noopener noreferrer"', () => {
  assert.deepStrictEqual(T.sanitize({ t: 'a', a: { href: '#', target: '_blank', rel: 'opener' } }).tree.a, { href: '#', target: '_blank', rel: 'noopener noreferrer' });
  assert.strictEqual(T.sanitize({ t: 'a', a: { target: 'other' } }).tree.a.target, undefined);
});

test('odd class names are refused, and size limits hold', () => {
  assert.strictEqual(T.sanitize({ t: 'div', c: 'ok" onclick="x' }).tree.c, undefined);
  assert.strictEqual(T.sanitize({ t: 'div', tw: 'flex" onload="x' }).tree.tw, undefined);
  assert.strictEqual(T.sanitize({ t: 'div', tw: 'sm:grid-cols-2 w-[3px] hover:bg-gray-50' }).tree.tw, 'sm:grid-cols-2 w-[3px] hover:bg-gray-50');
  let deep = { t: 'div' };
  for (let i = 0; i < 100; i++) deep = { t: 'div', k: [deep] };
  const r = T.sanitize(deep);
  assert.ok(r.removed.includes('content past the size limit'));
  const wide = { t: 'div', k: Array.from({ length: 5000 }, () => ({ t: 'span' })) };
  assert.ok(T.sanitize(wide).tree.k.length < T.LIMITS.nodes);
});

test('build() makes nodes from the cleaned tree, never from a string', () => {
  const tree = { t: 'section', c: 'x', k: [{ t: 'h1', c: 'title', k: ['<img src=x onerror=alert(1)>'] }, { t: 'script', k: ['bad()'] }, { t: 'a', a: { href: 'javascript:x', onclick: 'y' }, k: ['go'] }] };
  const { root, removed } = T.build(tree, 'demo', 'css', fakeOps());
  const all = flat(root);
  assert.strictEqual(root.attrs.class, 'dfb dfb-demo dfb-demo__x');
  assert.ok(all.every((n) => n.t !== 'script'));
  assert.ok(all.some((n) => n.text === '<img src=x onerror=alert(1)>'), 'markup in text stays text');
  assert.deepStrictEqual(all.find((n) => n.t === 'a').attrs, {});
  assert.ok(removed.length >= 3);
  assert.throws(() => T.build({ t: 'script' }, 'demo', 'css', fakeOps()), /no element/);
});

test('toHtml escapes text and attributes', () => {
  const html = T.toHtml({ t: 'div', a: { title: 'a "b" <c>' }, k: ['1 < 2 & </div><script>'] }, 'x');
  assert.ok(html.includes('title="a &quot;b&quot; &lt;c&gt;"'));
  assert.ok(html.includes('1 &lt; 2 &amp; &lt;/div&gt;&lt;script&gt;'));
  assert.ok(!/<script/i.test(html));
});

test('every library section is clean, scoped and has a Tailwind version', () => {
  assert.strictEqual(S.LIBRARY.length, 9);
  const ids = new Set();
  for (const s of S.LIBRARY) {
    assert.ok(/^[a-z]+$/.test(s.id) && !ids.has(s.id), s.id);
    ids.add(s.id);
    assert.ok(s.name && s.about, s.id + ' has a name and description');
    const { tree, removed } = T.sanitize(s.tree);
    assert.deepStrictEqual(removed, [], s.id + ' needs no cleaning');
    assert.deepStrictEqual(tree, T.sanitize(tree).tree, s.id + ' is stable when cleaned again');
    // Every node that has its own class for the live insert also has Tailwind classes.
    const missing = [];
    const walk = (n) => {
      if (typeof n !== 'object') return;
      if (n.c && !n.tw) missing.push(n.t + '.' + [].concat(n.c).join('.'));
      (n.k || []).forEach(walk);
    };
    walk(s.tree);
    assert.deepStrictEqual(missing, [], s.id);
    const tw = T.toHtml(s.tree, s.id, 'tw');
    assert.ok(!/dfb/.test(tw), s.id + ': the Tailwind copy has no DevForge classes');
    assert.ok(T.tailwindClasses(s.tree).length > 5, s.id);
    // CSS: every selector is under the section's own classes, and nothing is loaded from elsewhere.
    const css = S.cssFor(s.id);
    assert.ok(!/url\(|@import|expression\(|javascript:/i.test(css), s.id + ' loads nothing');
    const selectors = css
      .replace(/\{[^}]*\}/g, '\n')
      .replace(/\([^)]*\)/g, '()')
      .split(/[\n,]/)
      .map((x) => x.trim())
      .filter(Boolean);
    const unscoped = selectors.filter((x) => !/^\.dfb(-[a-z]+)?\b/.test(x));
    assert.deepStrictEqual(unscoped, [], s.id);
    // Every class name the tree uses has a rule, or is covered by a shared rule.
    const used = [];
    const collect = (n) => {
      if (typeof n !== 'object') return;
      for (const c of [].concat(n.c || [])) used.push(c);
      (n.k || []).forEach(collect);
    };
    collect(s.tree);
    const shared = /^(inner|title|lead|grid|btn|btn--primary|btn--secondary)$/;
    // A few classes are only hooks for later edits and need no rule of their own.
    const hooks = /^(col|role|links)$/;
    const noRule = [...new Set(used)].filter((c) => !shared.test(c) && !hooks.test(c) && !css.includes('.dfb-' + s.id + '__' + c));
    assert.deepStrictEqual(noRule, [], s.id + ' classes without CSS');
  }
});

test('cssFor sets the variables and accepts site values', () => {
  const css = S.cssFor('hero', { '--dfb-accent': '#ff0000' });
  assert.ok(css.includes('.dfb-hero{') && css.includes('--dfb-accent:#ff0000') && css.includes('--dfb-text:#111827'));
  assert.strictEqual(S.cssFor('nope'), '');
});

test('values read from a page cannot break out of the CSS', () => {
  const v = S.safeVars({
    '--dfb-accent': '#123456',
    '--dfb-font': '"Inter", sans-serif',
    '--dfb-text': 'red}body{display:none',
    '--dfb-bg': 'red;color:blue',
    '--dfb-muted': 'url(https://x.test/a.png)',
    '--dfb-border': 'red /* x */',
    '--dfb-surface': '</style><script>',
    '--other': 'red',
  });
  assert.deepStrictEqual(v, { '--dfb-accent': '#123456', '--dfb-font': '"Inter", sans-serif' });
  const css = S.cssFor('hero', { '--dfb-text': 'red}body{display:none' });
  assert.ok(!css.includes('display:none') && css.includes('--dfb-text:#111827'));
});

test('buttons have their own corner value, so pill buttons do not make pill cards', () => {
  const css = S.cssFor('pricing', { '--dfb-btn-radius': '999px' });
  assert.ok(/\[class\*="__btn"\]\)\{[^}]*border-radius:var\(--dfb-btn-radius\)/.test(css));
  assert.ok(/\.dfb-pricing__plan\{[^}]*border-radius:var\(--dfb-radius\)/.test(css));
  assert.ok(css.includes('--dfb-btn-radius:999px') && css.includes('--dfb-radius:8px'));
  assert.ok(S.cssFor('hero').includes('--dfb-btn-radius:var(--dfb-radius)'));
});

test('on the page every selector carries extra weight, the rules of a kind more than the shared ones; copied CSS stays plain', () => {
  for (const s of S.LIBRARY) {
    const plain = S.cssFor(s.id, { '--dfb-accent': '#36c' });
    const page = S.pageCssFor(s.id, { '--dfb-accent': '#36c' });
    assert.ok(!plain.includes('dfb-none'));
    assert.strictEqual(page.replace(/(:not\(#dfb-none\))+/g, ''), plain, s.id + ': only the selectors change');
    for (const rule of page.match(/[^{}]+\{/g)) {
      for (const sel of rule.slice(0, -1).split(/,(?![^(]*\))/)) assert.ok(/^\s*\.[\w-]+:not\(#dfb-none\):not\(#dfb-none\)/.test(sel), s.id + ': ' + sel);
    }
  }
  // A comma inside :where() is part of one selector, not a second one.
  assert.ok(S.pageCssFor('hero').includes('.dfb:not(#dfb-none):not(#dfb-none) :where(h1,h2,h3,p,ul,ol,figure,blockquote){margin:0}'));
  // The shared rules of a kind placed later cannot undo another kind's own rules.
  const twice = S.pageCssFor('hero') + '\n' + S.pageCssFor('pricing');
  assert.ok(twice.includes('.dfb-hero:not(#dfb-none):not(#dfb-none):not(#dfb-none){padding:80px 20px}'));
  assert.ok(/\.dfb:not\(#dfb-none\):not\(#dfb-none\)\{[^}]*padding:48px 20px/.test(twice) && !/\.dfb:not\(#dfb-none\):not\(#dfb-none\):not\(#dfb-none\)\{/.test(twice));
});

test('the style panel can only set known names to checked values', () => {
  const v = T.cleanStyle({
    '--dfb-bg': '#AABBCC',
    '--dfb-text': 'red',
    '--dfb-accent': '#123456;color:red',
    '--dfb-radius': '12',
    'padding-block': '80px',
    'padding-inline': '121',
    'text-align': 'CENTER',
    color: '#000000',
    background: 'url(https://x.test/a.png)',
    '--dfb-width': '1px',
  });
  assert.deepStrictEqual(v, { '--dfb-bg': '#aabbcc', '--dfb-radius': '12px', 'padding-block': '80px', 'text-align': 'center' });
  assert.deepStrictEqual(T.cleanStyle({ '--dfb-bg': '', 'padding-block': null }), { '--dfb-bg': '', 'padding-block': '' });
  assert.deepStrictEqual(T.cleanStyle({ 'padding-block': '-1' }), {});
  assert.deepStrictEqual(T.cleanStyle({ 'padding-block': '1e2' }), {});
  assert.deepStrictEqual(T.cleanStyle({ 'text-align': 'justify' }), {});
  assert.deepStrictEqual(T.cleanStyle({ __proto__: { '--dfb-bg': '#000000' } }), {});
  assert.deepStrictEqual(T.cleanStyle(null), {});
  assert.deepStrictEqual(T.cleanStyle('padding-block:9px'), {});
});

// A stand-in reader for fromDom(): nodes are { type, tag, attrs, kids } or { type: 3, text }.
const fakeRead = {
  type: (n) => n.type,
  kids: (n) => n.kids || [],
  tag: (n) => n.tag,
  names: (n) => Object.keys(n.attrs || {}),
  attr: (n, a) => n.attrs[a],
  text: (n) => n.text,
};
const E = (tag, attrs, ...kids) => ({ type: 1, tag, attrs: attrs || {}, kids: kids.map((k) => (typeof k === 'string' ? { type: 3, text: k } : k)) });

test('reading a placed section back keeps its short class names and leaves out what the page added', () => {
  const live = E('SECTION', { class: 'dfb dfb-hero dfb-hero__wrap site-x', 'data-df-build': 'b1', style: 'color:red', contenteditable: 'true' }, E('h1', { class: 'dfb-hero__title' }, 'Hi ', E('font', { style: 'x' }, E('font', {}, 'there'))), E('a', { href: '/x', class: 'dfb-card__a' }, 'Go'));
  const tree = T.fromDom(live, { kind: 'hero', scoped: true }, fakeRead);
  assert.deepStrictEqual(tree, { t: 'section', a: {}, k: [{ t: 'h1', a: {}, k: ['Hi ', 'there'], c: ['title'] }, { t: 'a', a: { href: '/x' }, k: ['Go'] }], c: ['wrap'] });
});

test('typed HTML: indents are dropped, spaces in a line and text in <pre> are kept', () => {
  const typed = E('div', { class: 'box big' }, '\n  ', E('p', {}, '\n    Hello ', E('b', {}, 'you'), '\n  '), '\n  ', E('pre', {}, '  a\n  b'), '\n');
  const tree = T.fromDom(typed, { kind: 'hero', scoped: false }, fakeRead);
  assert.deepStrictEqual(tree, { t: 'div', a: {}, c: ['box', 'big'], k: [{ t: 'p', a: {}, k: [' Hello ', { t: 'b', a: {}, k: ['you'] }] }, { t: 'pre', a: {}, k: ['  a\n  b'] }] });
});

test('extra CSS stays inside its section', () => {
  const scope = '[data-df-build="b3"]:not(#dfb-none):not(#dfb-none):not(#dfb-none)';
  const r = T.scopeCss('.title{color:red}\n& {padding:4px}\n@media (max-width:600px){p{margin:0}}', 'hero', 'b3');
  assert.strictEqual(r.css, [scope + ':is(.dfb-hero__title),' + scope + ' :is(.dfb-hero__title){color:red}', scope + '{padding:4px}', '@media (max-width:600px){' + scope + ':is(p),' + scope + ' :is(p){margin:0}}'].join('\n'));
  assert.deepStrictEqual(r.removed, []);
  const pseudo = T.scopeCss('.title::before{content:"*"}', 'hero', 'b3').css;
  assert.ok(pseudo.startsWith(scope + ':is(.dfb-hero__title)::before,'), pseudo);
});

test('extra CSS cannot load anything or reach the rest of the page', () => {
  const bad = [
    '@import url(https://x.test/a.css);',
    '.a{background:url(https://x.test/p.png)}',
    '.a{background:URL( "https://x.test/p.png" )}',
    '.a{background:image-set("x.png" 1x)}',
    '.a{background:u\\72l(https://x.test)}',
    '@font-face{font-family:x;src:url(x.woff)}',
    'a), body *:is(b{color:red}',
    '.x{color:"abc\n } body{color:red} }',
    '.x{color:red"}',
    '.y{width:calc((1px)}',
    'body{margin:0}',
    'html .a{margin:0}',
    ':root{--x:1}',
    '.a{.b{color:red}}',
    '@media screen{@media print{.a{color:red}}}',
    '@media (url(x)){.a{color:red}}',
    '.a{width:expression(alert(1))}',
  ];
  for (const css of bad) {
    const r = T.scopeCss(css, 'hero', 'b3');
    assert.ok(!/url|image-set|expression|@import|@font-face/i.test(r.css), css + ' => ' + r.css);
    for (const rule of r.css.split('\n').filter(Boolean)) {
      const sels = rule.replace(/^@media[^{]*\{/, '').split('{')[0];
      for (const sel of sels.split(/,(?![^(]*\))/)) assert.ok(sel.startsWith('[data-df-build="b3"]'), css + ' => ' + sel);
    }
    assert.ok(r.removed.length > 0, css);
  }
  // A comment cannot join a word back into url(.
  assert.ok(!/url\(/i.test(T.scopeCss('.a{background:u/**/rl(https://x.test)}', 'hero', 'b3').css));
  assert.deepStrictEqual(T.scopeCss('.a{color:red}', 'hero', 'x"]{}').css, '');
  assert.deepStrictEqual(T.scopeCss('.a{color:red}', 'He"ro', 'b1').css, '');
  const long = T.scopeCss('.a{color:red}' + ' '.repeat(30000), 'hero', 'b1');
  assert.ok(long.removed.some((x) => x.includes('characters')));
});

test('typed HTML has its on... attributes renamed before parsing, and named again when read back', () => {
  const cases = [
    ['<img src=x onerror=a()>', '<img src=x df-muted-onerror=a()>'],
    ['<a title="say onion" onclick="x">on top</a>', '<a title="say onion" df-muted-onclick="x">on top</a>'],
    ['<p a="x"onclick="y">t</p>', '<p a="x"df-muted-onclick="y">t</p>'],
    ['<b/onmouseover=1>', '<b/df-muted-onmouseover=1>'],
    ['<input value="a>b onclick=x" ONFOCUS = f>', '<input value="a>b onclick=x" df-muted-ONFOCUS = f>'],
    ['a < b <3 <!-- x --> text', 'a < b <3 <!-- x --> text'],
  ];
  for (const [input, want] of cases) assert.strictEqual(T.muteHandlers(input), want, input);
  const read = T.fromDom(E('img', { 'df-muted-onerror': 'a()', src: 'x.png' }), { kind: 'hero', scoped: false }, fakeRead);
  const { tree, removed } = T.sanitize(read);
  assert.deepStrictEqual(tree.a, { src: 'x.png' });
  assert.ok(removed.includes('event handler onerror'), removed.join());
});

test('the Site copy can take its own handler prefix out again and get the page back as it was', () => {
  const p = 'df-muted-k3x9-';
  assert.strictEqual(T.muteHandlers('<a onclick="go()">x</a>', p), '<a df-muted-k3x9-onclick="go()">x</a>');
  const pages = [
    '<!doctype html><body onload="init()"><button ONCLICK=buy(1) class=b>Buy</button></body>',
    '<script>if (a<b && onReady) x = "<div onclick=\'y\'>"</script><style>a{b:c}</style>',
    '<textarea><i onfocus=1></textarea><!-- <img onerror=x> --><p title="a>b onclick=x" onmouseover = f>t',
    '<svg><a xlink:href="#" onbegin=1/></svg><input value=x onchange=y',
  ];
  for (const html of pages) {
    const muted = T.muteHandlers(html, p);
    assert.ok(!/\son[a-z]+\s*=/i.test(muted.replace(/<script>[\s\S]*?<\/script>|<!--[\s\S]*?-->|"[^"]*"/g, '')), muted);
    assert.strictEqual(muted.split(p).join(''), html);
  }
});

test('a placed Tailwind section is read back with its utility classes as they are', () => {
  const live = E('section', { class: 'px-6 py-12 md:py-20', 'data-df-build': 'b2' }, E('h2', { class: 'text-3xl font-bold' }, 'Plans'), E('p', {}, 'x'));
  const tree = T.fromDom(live, { kind: 'pricing', scoped: true, tw: true }, fakeRead);
  assert.deepStrictEqual(tree, { t: 'section', a: {}, tw: 'px-6 py-12 md:py-20', k: [{ t: 'h2', a: {}, tw: 'text-3xl font-bold', k: ['Plans'] }, { t: 'p', a: {}, k: ['x'] }] });
  assert.ok(T.toHtml(tree, 'pricing', 'tw').includes('class="text-3xl font-bold"'));
});

test('copied extra CSS is scoped to the section class and still cannot escape', () => {
  const r = T.scopeCss('.title{color:red}& {padding:4px}', 'hero', null, { copy: true });
  assert.ok(r.css.includes('.dfb-hero:is(.dfb-hero__title),.dfb-hero :is(.dfb-hero__title){color:red}'), r.css);
  assert.ok(r.css.includes('.dfb-hero{padding:4px}'), r.css);
  assert.ok(!r.css.includes('data-df-build'));
  assert.ok(!r.css.includes('dfb-none'));
  for (const bad of ['body{color:red}', '.a{background:url(https://x.test/a.png)}', 'a), body *:is(b{color:red}']) {
    const out = T.scopeCss(bad, 'hero', null, { copy: true }).css;
    assert.ok(!/body|url\(/.test(out), bad + ' -> ' + out);
  }
  assert.deepStrictEqual(T.scopeCss('.a{color:red}', 'hero', null).css, '');
});
