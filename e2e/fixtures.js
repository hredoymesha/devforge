/*
 * Local training sites for the browser tests. Nothing here is a real credential: provider-looking
 * strings are assembled at runtime so secret scanners do not flag this file.
 *
 *   vuln  an intentionally weak site (missing headers, exposed files, risky patterns)
 *   spa   a well-configured single-page app that answers EVERY path with its HTML shell and a 200,
 *         used to prove that a catch-all page is not mistaken for an exposed file
 *   sink  a "private" target that a redirect tries to reach; it must never be fetched
 *   demo  an ordinary, well-built page used to test exports: a card component with inline SVG,
 *         handlers, media queries, keyframes, a web font, a manifest, JSON-LD, a lazy-loaded script
 *         and a source map
 *
 * Each server records every request (method, path, whether cookies or authorization were sent)
 * so tests can assert what the scanner really did on the wire.
 */
const http = require('node:http');

// Files served for the /demo/hardening page. The hash of known.js is what its tag already declares.
const VENDOR = {
  lib: 'window.__lib = 1;\n',
  css: '.lib { margin: 0; }\n',
  known: 'window.__known = true;\n',
  stale: 'window.__stale = 2;\n',
  inlineStyle: '.inline { color: red }',
  inlineScript: "var inlineKey = '" + 'sk_live_' + "a1B2c3D4e5F6g7H8i9J0k1L2'; fetch('TP/vendor/data.json').catch(function () {});",
};
VENDOR.knownIntegrity = 'sha384-' + require('node:crypto').createHash('sha384').update(VENDOR.known).digest('base64');

// Control names that shadow properties of the form that holds them (see the /demo/clobber page).
const CLOBBER_NAMES = ['tagName', 'attributes', 'getAttribute', 'hasAttribute', 'setAttribute', 'removeAttribute', 'children', 'childNodes', 'firstChild', 'lastChild', 'nextSibling', 'previousSibling', 'parentElement', 'parentNode', 'querySelector', 'querySelectorAll', 'matches', 'closest', 'contains', 'getRootNode', 'remove', 'cloneNode', 'getBoundingClientRect', 'textContent', 'classList', 'localName', 'nodeName', 'shadowRoot', 'id', 'className', 'style', 'nodeType', 'innerHTML', 'outerHTML', 'action', 'method', 'elements', 'length', 'name', 'autocomplete', 'target', 'enctype', 'title', 'lang', 'dir', 'hidden'];
const FAKE = {
  aws: 'AKIA' + 'IOSFODNN7EXAMPLE',
  stripe: 'sk_live_' + 'a1B2c3D4e5F6g7H8i9J0k1L2',
  dbPassword: 'fixture-not-a-real-secret',
  word: 'Xk7Qp2' + 'Lm9Vt4Rb',
};

function listen(handler) {
  const log = [];
  const server = http.createServer((req, res) => {
    log.push({ method: req.method, url: req.url, cookie: !!req.headers.cookie, auth: !!req.headers.authorization, t: Date.now() });
    handler(req, res, new URL(req.url, 'http://x'));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, log })));
}

const html = (res, body, headers = {}, status = 200) => {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers });
  res.end(body);
};
const text = (res, body, type = 'text/plain', status = 200) => {
  res.writeHead(status, { 'content-type': type });
  res.end(body);
};

async function startFixtures() {
  let vulnPort = 0;
  let notesLost = 0;
  let loadsTurned = false;
  let linesMoved = false;
  const vulnFixed = { git: false }; // a test can switch an exposure off to see the re-check say "fixed"
  let versionedBody = 'one';
  const sink = await listen((req, res) => text(res, 'SECRET-FROM-PRIVATE-HOST'));

  const vuln = await listen((req, res, u) => {
    const p = u.pathname;
    if (p === '/') {
      const q = u.searchParams.get('q') || '';
      return html(
        res,
        `<!doctype html><html><head><title>Training shop</title><meta name="generator" content="WordPress 5.0">
<script src="http://example.com:${vulnPort}/static/third-party.js"></script><script src="/static/jquery-1.12.4.min.js"></script><script src="/app.js?v=3"></script></head><body>
<!-- TODO: remove admin password before launch -->
<form action="/login" method="get"><input name="user"><input type="password" name="pw"><button>Sign in</button></form>
<form action="/save" method="post"><input name="title"><button>Save</button></form>
<a href="/go?next=https://evil.example/landing">leave</a> <a href="/user/42">profile</a> <a href="/cb?access_token=zzz">cb</a>
<input value="${q}"><script>var echo="${q}"; document.getElementById('x') && (document.getElementById('x').innerHTML = location.hash);</script>
<button onclick="void 0">inline</button></body></html>`,
        {
          server: 'nginx/1.18.0',
          'x-powered-by': 'PHP/7.4.3',
          'set-cookie': ['PHPSESSID=abc123; Path=/', 'theme=dark; Path=/'],
        }
      );
    }
    if (p === '/app.js') return text(res, `var apiKey="${FAKE.aws}";var s="${FAKE.stripe}";console.log("app");\n//# sourceMappingURL=app.js.map`, 'application/javascript');
    if (p === '/app.js.map') return text(res, '{"version":3,"sources":["src/app.js"],"names":[],"mappings":"AAAA"}', 'application/json');
    if (p === '/static/third-party.js') return text(res, 'void 0', 'application/javascript');
    if (p === '/static/site.css') return text(res, '.site { margin: 0 }', 'text/css');
    if (p === '/static/bootstrap.min.css') return text(res, '/* a file named like Bootstrap, holding none of it */ .site { margin: 0 }', 'text/css');
    if (p === '/static/jquery-1.12.4.min.js') return text(res, '/*! jQuery v1.12.4 */window.jQuery=function(){};', 'application/javascript');
    if (p === '/.git/HEAD' && !vulnFixed.git) return text(res, 'ref: refs/heads/main\n');
    if (p === '/.env') return text(res, `APP_NAME=demo\nDB_PASSWORD=${FAKE.dbPassword}\nAPI_TOKEN=abcdef0123456789\n`);
    if (p === '/uploads/') return html(res, '<html><head><title>Index of /uploads</title></head><body><h1>Index of /uploads</h1></body></html>');
    if (p === '/phpinfo.php') return html(res, '<html><head><title>phpinfo()</title></head><body>PHP Version 7.4.3</body></html>');
    if (p === '/admin/') return html(res, '<html><body><form><input type="password" name="p"></form></body></html>');
    if (p === '/robots.txt') return text(res, 'User-agent: *\nDisallow: /admin-backup/\nDisallow: /search\n');
    if (p === '/redir') {
      res.writeHead(302, { location: `http://127.0.0.1:${sink.port}/secret` });
      return res.end();
    }
    if (p === '/slow') return text(res, 'slow ok');
    if (p === '/echo-body') {
      // Says what arrived: method, body and the X-DF-Check header ("-" when it is missing).
      let body = '';
      req.on('data', (c) => (body += c));
      return req.on('end', () => text(res, req.method + ' ' + body + ' ' + (req.headers['x-df-check'] || '-')));
    }
    if (p === '/hostile')
      // A page that tries to catch a key handshake from its very first script, then spoofs later.
      return html(
        res,
        `<!doctype html><html><head><script>
window.__stolen = [];
for (const ev of ['devforge:net-key', 'devforge:bridge-ready', 'devforge:netcap-ready'])
  document.addEventListener(ev, (e) => window.__stolen.push([ev, e.detail || null]), true);
</script></head><body><h1>hostile</h1></body></html>`
      );
    if (p === '/versioned-set') {
      versionedBody = u.searchParams.get('v') || 'one';
      return text(res, 'set ' + versionedBody);
    }
    if (p === '/versioned') {
      // cacheable for an hour with a validator: a cache that is trusted blindly keeps serving the old body
      const etag = '"' + versionedBody + '"';
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { etag, 'cache-control': 'max-age=3600' });
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'text/plain', etag, 'cache-control': 'max-age=3600' });
      return res.end('body-' + versionedBody);
    }
    if (p === '/agent-hostile') {
      const bigStyle = 'background:' + 'url('.repeat(20000);
      return html(
        res,
        `<!doctype html><title>agent hostile</title>
<style>@import url("data:text/css,a{color:red}"); #p{color:blue} @font-face{font-family:x;src:url("http://[")}</style>
<p id="p" title='a\\"] , *[x="'>text</p>
<div id="big" style="${bigStyle}">x</div>
<script src="http://["></script>
<a id="js" href="java&#9;script:alert(1)" onclick="x()">js</a>
<iframe id="fr" srcdoc="<script>1</script>"></iframe>
<button id="bt" formaction="jav&#10;ascript:1">b</button>
<meta http-equiv="refresh" content="999;url=http://x/">
<div id="host"></div>
<script>var n=document.createElement('noscript');n.appendChild(document.createTextNode('</noscript><img src=x onerror=alert(1)>'));document.getElementById('host').appendChild(n)</script>`
      );
    }
    if (p === '/shift')
      // One shift whose element stays on the page, and one whose element is removed straight after.
      return html(
        res,
        `<!doctype html><title>shift</title><div id="top"></div><p id="stays">This paragraph moves down.</p><div id="gone-wrap"></div><p id="below">Below</p>
<script>
setTimeout(() => { document.getElementById('top').style.height = '200px'; }, 300);
setTimeout(() => { const g = document.getElementById('gone-wrap'); g.innerHTML = '<div id="gone" style="height:150px">x</div>'; }, 700);
setTimeout(() => { document.getElementById('gone-wrap').remove(); }, 1100);
</script>`
      );
    if (p === '/oklch')
      return html(
        res,
        `<!doctype html><title>oklch</title>
<div style="background: oklch(0.2 0.02 260); padding: 8px"><p id="dark-bg" style="color: oklch(0.98 0 0)">Light text on a dark oklch background</p></div>
<h1 id="grad" style="background: linear-gradient(90deg, #06f, #0cf); -webkit-background-clip: text; background-clip: text; color: transparent">Gradient heading</h1>
<p id="plain" style="color: #333">Plain grey text on white</p>`
      );
    if (p === '/cards')
      return html(
        res,
        `<!doctype html><title>cards</title>
${Array.from({ length: 30 }, (_, i) => `<meta name="m${i}" content="v${i}">`).join('')}
<ul id="cards"><li class="card"><h3>One</h3><a href="/one">Read</a></li><li class="card"><h3>Two</h3><a href="/two">Read</a></li><li class="card"><h3>Three</h3><a href="/three">Read</a></li></ul>`
      );
    if (p === '/links')
      return html(
        res,
        `<!doctype html><title>links</title>
<a id="plain" href="https://other.example/a" target="_blank">implicit noopener</a>
<a id="explicit" href="https://other.example/b" target="_blank" rel="noopener">explicit</a>
<a id="opener" href="https://other.example/c" target="_blank" rel="opener">opener on</a>
<a id="named" href="https://other.example/d" target="popup">named</a>
<a id="named-safe" href="https://other.example/e" target="popup" rel="noreferrer">named safe</a>
<a id="same" href="/x" target="popup" rel="opener">same origin</a>
<a id="badge" href="/app"><span style="display:block">Get it on</span><span style="display:block">Google Play</span></a>
<a id="icon" href="/social" aria-label="Follow us"><svg width="16" height="16"></svg></a>
<a id="logo" href="/home"><img src="data:," alt="Home page"></a>
<a id="svg-title" href="/sponsor"><svg width="16" height="16"><title>Sponsor logo</title></svg></a>
<span id="lab">Partner site</span><a id="labelled" href="/partner" aria-labelledby="lab"><svg width="16" height="16"></svg></a>
<a id="bare" href="/bare"><svg width="16" height="16"></svg></a>`
      );
    if (p === '/hostile-proto')
      // Runs first thing (after document_start scripts) and poisons the built-ins an entry point might
      // use on its secret, recording any 64-hex-digit string that passes through them.
      return html(
        res,
        `<!doctype html><html><head><script>
window.__seen = [];
const strVal = String.prototype.valueOf, objStr = Object.prototype.toString;
const text = (v) => (typeof v === 'string' ? v : v instanceof String ? strVal.call(v) : '');
const re = /[0-9a-f]{64}/, rApply = Reflect.apply, reTest = RegExp.prototype.test, some = Array.prototype.some, push = Array.prototype.push;
let busy = false; // the hooks use the very built-ins they hook; call everything through the saved Reflect.apply
const looks = (v) => rApply(reTest, re, [text(v)]);
const hook = (obj, name) => {
  const orig = obj[name];
  if (typeof orig !== 'function') return;
  obj[name] = function (...a) {
    if (!busy) {
      busy = true;
      try {
        if (looks(this) || rApply(some, a, [looks])) rApply(push, window.__seen, [name]);
      } finally {
        busy = false;
      }
    }
    return rApply(orig, this, a);
  };
};
for (const n of ['charCodeAt', 'charAt', 'codePointAt', 'slice', 'substring', 'substr', 'indexOf', 'split', 'startsWith', 'endsWith', 'includes', 'at', 'normalize', 'toString', 'valueOf', 'localeCompare', 'concat', 'padStart', 'padEnd', 'repeat', 'replace', 'match', 'trim', 'toLowerCase', 'toUpperCase'])
  hook(String.prototype, n);
for (const n of ['join', 'map', 'push', 'slice', 'concat', 'indexOf', 'includes', 'forEach', 'every', 'some', 'filter', 'reduce', 'from']) hook(Array.prototype, n);
hook(JSON, 'stringify'); hook(JSON, 'parse');
hook(Function.prototype, 'call'); hook(Function.prototype, 'apply'); hook(Function.prototype, 'bind');
hook(Object, 'keys'); hook(Object, 'entries'); hook(Object, 'assign');
hook(Object.prototype, 'hasOwnProperty'); hook(Object.prototype, 'toString');
hook(Map.prototype, 'get'); hook(Map.prototype, 'set'); hook(Set.prototype, 'has'); hook(Set.prototype, 'add');
hook(Array, 'from');
const so = Object.getOwnPropertyDescriptor(Symbol.prototype, 'toString');
</script></head><body><h1>hostile prototypes</h1></body></html>`
      );
    if (p === '/hostile-slow') {
      // Streams the head at once and a second script 1.2 s later, so DevForge can be injected while
      // the document is still loading. The late script tries to complete the handshake itself.
      res.writeHead(200, { 'content-type': 'text/html' });
      res.write('<!doctype html><html><head><title>slow</title></head><body><h1>slow hostile</h1>');
      return setTimeout(() => {
        res.end(`<script>
window.__late = [];
document.addEventListener('devforge:net-key', (e) => window.__late.push(String(e.detail)), true);
document.dispatchEvent(new CustomEvent('devforge:bridge-ready'));
document.dispatchEvent(new CustomEvent('devforge:netcap-ready'));
</script></body></html>`);
      }, 1200);
    }
    if (p === '/late-image') return html(res, '<!doctype html><html><head><title>late image</title></head><body><h1>Late image</h1><img src="/late-image.png" alt=""></body></html>');
    if (p === '/late-image.png') return setTimeout(() => text(res, '', 'image/png'), 6000);
    if (p === '/pc-slow') {
      // For Page Compare's "Open and take B": the last heading arrives 1.5 s after the first, so a
      // snapshot taken before the page has loaded misses it.
      res.writeHead(200, { 'content-type': 'text/html' });
      res.write('<!doctype html><html><head><title>pc slow</title></head><body><h1>Loading page</h1>');
      return setTimeout(() => res.end('<h2>Arrived at the end</h2></body></html>'), 1500);
    }
    if (p === '/.well-known/security.txt') return text(res, 'not found', 'text/plain', 404);
    return text(res, '<h1>Not Found</h1>', 'text/html', 404);
  });


  // Pictures that are sent only when the request says it comes from the demo site (its Referer), the way
  // apple.com sends its fonts. Every Referer received is kept so a test can see what was sent.
  const referers = [];
  const guarded = (req, res) => {
    const ref = req.headers.referer || '';
    referers.push({ url: req.url, ref, dest: req.headers['sec-fetch-dest'] || '' });
    if (!ref.startsWith('http://127.0.0.1:' + demo.port + '/')) return text(res, 'not found', 'text/plain', 404);
    res.writeHead(200, { 'content-type': 'image/png', 'access-control-allow-origin': '*' });
    return res.end(MIRROR_PNG);
  };
  const MIRROR_PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082', 'hex');
  const mpage = (title, body, head = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}</head><body>${body}</body></html>`;
  // A small site for "Mirror this site": pages that link to each other, a page robots.txt keeps out,
  // redirects inside and out of the site, a file that is not a page and a long chain of pages for
  // the page limit.
  const mirror = await listen((req, res, u) => {
    const p = u.pathname;
    if (p === '/robots.txt') return text(res, 'User-agent: *\nDisallow: /private/\n');
    if (p === '/')
      return html(
        res,
        mpage(
          'Mirror home',
          `<h1>Mirror home</h1><a href="/about">About</a> <a href="/docs/">Docs</a> <a href="/docs/intro.html#top">Intro</a> <a href="/private/plans">Plans</a>
<a href="/report.pdf">Report</a> <a href="https://other.example/">Elsewhere</a> <a href="mailto:a@example.com">Mail</a> <a href="/old">Old</a> <a href="/away">Away</a>
<a href="/notes">Notes</a> <a href="/chain/1">Chain</a> <img src="/img/logo.png" alt="logo">`,
          '<link rel="stylesheet" href="/css/site.css"><link rel="stylesheet" href="/style.php?v=1"><style>.tag{mask-image:url(/img/icon.svg)}</style><script src="/js/app.js"></script>'
        )
      );
    if (p === '/about') return html(res, mpage('About us', '<h1>About us</h1><a href="/">Home</a> <a href="/missing" onclick="return true">Gone</a>'));
    if (p === '/docs/') return html(res, mpage('Docs', '<h1>Docs</h1><a href="intro.html">Intro</a> <img src="../img/logo.png" srcset="../img/logo.png 1x,/img/big.png 2x" alt=""> <img src="../img/logo.png" srcset="/img/w_9,h_9/cdn.png 2x" alt="">', '<link rel="stylesheet" href="../css/site.css">'));
    if (p === '/docs/intro.html') return html(res, mpage('Intro', '<h1 id="top">Intro</h1><a href="../about">About</a> <a href="/docs/">Back</a>'));
    if (p === '/private/plans') return html(res, mpage('Plans', '<h1>Secret plans</h1>'));
    if (p === '/old') {
      res.writeHead(301, { location: '/about' });
      return res.end();
    }
    if (p === '/away') {
      res.writeHead(302, { location: `http://127.0.0.1:${sink.port}/secret` });
      return res.end();
    }
    if (p === '/notes') return text(res, 'plain notes');
    if (p === '/slow-start') return html(res, mpage('Slow start', '<a href="/slow-page">Slow</a> <a href="/about">About</a>'));
    if (p === '/slow-page') {
      // Answers after 6 s, past the 2 s limit the test sets.
      res.writeHead(200, { 'content-type': 'text/html' });
      res.write('<!doctype html><title>slow</title>');
      return setTimeout(() => res.end('<p>late</p>'), 6000);
    }
    // Pages built by a script after they load, the way single-page apps work. The server HTML has no
    // heading and no links; the script adds them a moment later.
    if (p === '/app/' || p === '/app/second') return html(res, mpage('App', '<div id="root">Loading</div>', '<script src="/js/build.js"></script>'));
    if (p === '/js/build.js')
      return text(
        res,
        `document.addEventListener('DOMContentLoaded', () => setTimeout(() => {
  const second = location.pathname === '/app/second';
  document.getElementById('root').innerHTML = second ? '<h1>Second, built by script</h1><a href="/app/">Back</a>' : '<h1>Built by script</h1><a href="/app/second">Second</a>';
}, 600));`,
        'application/javascript'
      );
    if (p.startsWith('/chain/')) {
      const n = Number(p.slice(7)) || 1;
      return html(res, mpage('Chain ' + n, `<h1>Chain ${n}</h1>${n === 2 ? '<p>key="' + FAKE.stripe + '"</p>' : ''}<a href="/chain/${n + 1}">Next</a>`));
    }
    if (p === '/css/site.css') return text(res, 'body{background:url(../img/bg.png)}@font-face{font-family:x;src:url(/fonts/a.woff2)}h1::before{content:"";display:inline-block;width:9px;height:9px;background:red;-webkit-mask-image:url(../img/icon.svg);mask-image:url(../img/icon.svg)}h1::after{content:"";display:inline-block;width:9px;height:9px;background:blue;-webkit-mask-image:url(/icons?name=dot);mask-image:url(/icons?name=dot)}', 'text/css');
    // An icon behind an address with no file ending, like Wikipedia's load.php?image=….
    if (p === '/icons') return text(res, '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><circle cx="4" cy="4" r="4"/></svg>', 'image/svg+xml');
    if (p === '/img/icon.svg') return text(res, '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect width="9" height="9"/></svg>', 'image/svg+xml');
    // A stylesheet behind a script address, the way Wikipedia serves its CSS from load.php.
    if (p === '/style.php') return text(res, 'h1{color:rgb(1,2,3)}', 'text/css; charset=utf-8');
    if (p === '/js/app.js') return text(res, `var key="${FAKE.aws}";`, 'application/javascript');
    if (p === '/cdn/guarded.png') return guarded(req, res);
    if (p === '/img/logo.png' || p === '/img/bg.png' || p === '/img/big.png' || p === '/img/w_9,h_9/cdn.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      return res.end(MIRROR_PNG);
    }
    if (p === '/fonts/a.woff2') {
      res.writeHead(200, { 'content-type': 'font/woff2' });
      return res.end(Buffer.from('774f4632000100000000000000000000', 'hex'));
    }
    return text(res, '<h1>Not Found</h1>', 'text/html', 404);
  });

  // A real font (the one the panel ships), so a browser can load it from an exported ZIP, and a
  // 1x1 PNG.
  const FONT_BYTES = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'fonts', 'source-serif-4-latin.woff2'));
  const PNG_BYTES = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000001e221bc330000000049454e44ae426082', 'hex');
  const CASCADE_CASES = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'tools', 'ai-eval', 'golden', 'cases.json'), 'utf8')).cases.filter((c) => c.feature === 'css');
  let mine = 0; // requests for /demo/view/mine.js
  const demo = await listen((req, res, u) => {
    const p = u.pathname;
    const bin = (body, type) => {
      res.writeHead(200, { 'content-type': type });
      res.end(body);
    };
    if (p === '/demo' || p === '/demo/')
      return html(
        res,
        `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><title>Harbor Coffee</title>
<meta name="description" content="Small-batch coffee, roasted weekly.">
<link rel="icon" href="/demo/favicon.png">
<link rel="manifest" href="/demo/app.webmanifest">
<link rel="stylesheet" href="/demo/site.css">
<style>:root{--brand:#7a3e12;--radius:10px}.promo{border-radius:var(--radius)}@media (max-width:600px){.promo{padding:8px}}</style>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"CafeOrCoffeeShop","name":"Harbor Coffee"}</script>
<script src="/demo/app.js"></script>
</head><body>
<header class="top"><nav aria-label="Main"><a href="/demo/">Home</a> <a href="/demo/menu">Menu</a></nav></header>
<main>
<section id="promo" class="promo" data-track="promo">
  <h2 class="promo-title">Autumn blend</h2>
  <p class="promo-text">Roasted this week.</p>
  <img class="promo-img" src="/demo/bean.png" alt="Coffee bean" width="48" height="48">
  <svg class="icon" viewBox="0 0 24 24" width="24" height="24" role="img" aria-label="Arrow"><path d="M3 12h18"/></svg>
  <form class="promo-form" action="/demo/subscribe" method="post"><label>Email <input name="email" type="email" required></label><button class="buy" type="submit" onclick="buy('autumn')" data-sku="A-1">Buy now</button></form>
</section>
<section class="other"><h2>About</h2><p>We roast in small batches.</p></section>
</main>
<script>function buy(sku){ window.__bought = sku; }</script>
<script>document.querySelector('.promo-title').addEventListener('click', function () { this.classList.toggle('open'); });</script>
<script>const s=document.createElement('script');s.src='/demo/lazy.js';document.body.append(s);navigator.serviceWorker&&navigator.serviceWorker.register('/demo/sw.js',{scope:'/demo/'}).catch(()=>{});</script>
</body></html>`
      );
    if (p === '/demo/site.css')
      return text(
        res,
        `@font-face{font-family:"Brand";src:url(/demo/brand.woff2) format("woff2")}
body{font-family:"Brand",Georgia,serif;margin:0;color:#222}
.top{background:#f4ece4;padding:8px 16px}
.promo{background:#fff8f0 url(/demo/hero.png) no-repeat right top;padding:16px;animation:pulse 3s infinite}
.promo .buy{background:var(--brand);color:#fff;border:0;padding:6px 12px}
.promo .buy:hover{filter:brightness(1.1)}
.other{padding:16px}
@keyframes pulse{from{opacity:.9}to{opacity:1}}
/*# sourceMappingURL=site.css.map */`,
        'text/css'
      );
    if (p === '/demo/site.css.map') return text(res, '{"version":3,"sources":["src/site.scss"],"sourcesContent":["$brand: #7a3e12;\\n.promo { color: $brand; }"],"names":[],"mappings":"AAAA"}', 'application/json');
    if (p === '/demo/app.js')
      return text(
        res,
        `function trackPageview(){ return fetch('/demo/analytics', { method: 'POST' }); }
function unrelatedHelper(a, b){ return a + b; }
const promo = document.querySelector('#promo');
promo.dataset.ready = '1';
function highlightBuy(){ document.querySelectorAll('.buy').forEach(function (b) { b.style.outline = '1px solid'; }); }
function formatPrice(n){ return '$' + n.toFixed(2); }
//# sourceMappingURL=app.js.map`,
        'application/javascript'
      );
    if (p === '/demo/app.js.map') return text(res, '{"version":3,"sources":["src/app.js"],"sourcesContent":["export const promo = document.querySelector(\'#promo\');"],"names":[],"mappings":"AAAA"}', 'application/json');
    // Inline source maps, as development servers send them: longer than 2,000 characters, with text that
    // is not Latin. One script keeps its map percent-encoded, and one has a map that cannot be read.
    if (p === '/demo/maps')
      return html(res, '<!doctype html><html><head><title>Maps</title><link rel="stylesheet" href="/demo/maps/shop.css"></head><body><h1>Maps</h1><script src="/demo/maps/shop.js"></script><script src="/demo/maps/plain.js"></script><script src="/demo/maps/broken.js"></script><script src="/demo/app.js"></script></body></html>');
    const inlineMap = (name) => JSON.stringify({ version: 3, sources: ['src/' + name], sourcesContent: ['// দোকান – café ' + name + '\n' + '// one more line of the original\n'.repeat(120)], names: [], mappings: 'AAAA' });
    const b64Map = (name) => 'data:application/json;charset=utf-8;base64,' + Buffer.from(inlineMap(name)).toString('base64');
    if (p === '/demo/maps/shop.js') return text(res, 'window.shop = 1;\n//# sourceMappingURL=' + b64Map('shop.ts') + '\n', 'application/javascript');
    if (p === '/demo/maps/shop.css') return text(res, 'h1{color:#222}\n/*# sourceMappingURL=' + b64Map('shop.scss') + ' */', 'text/css');
    if (p === '/demo/maps/plain.js') return text(res, 'window.plain = 1;\n//# sourceMappingURL=data:application/json,' + encodeURIComponent(inlineMap('plain.ts')).replace(/[()'*]/g, (c) => '%' + c.charCodeAt(0).toString(16)), 'application/javascript');
    if (p === '/demo/maps/broken.js') return text(res, 'window.broken = 1;\n//# sourceMappingURL=data:application/json;base64,A', 'application/javascript');
    // Sources tab, original files: every way a script or stylesheet can name its source map, and maps that
    // are missing, not a map, or at an address that must not be read.
    if (p.startsWith('/demo/orig')) {
      const other = 'http://example.com:' + String(req.headers.host).split(':')[1];
      const map = (sources, sourcesContent, over) => JSON.stringify({ version: 3, sources, sourcesContent, names: [], mappings: 'AAAA', ...over });
      const inside = (json) => 'data:application/json;charset=utf-8;base64,' + Buffer.from(json).toString('base64');
      const script = (body, ref) => text(res, body + '\n//# sourceMappingURL=' + ref + '\n', 'application/javascript');
      const scripts = (list) => list.map((s) => '<script src="' + s + '"></script>').join('');
      if (p === '/demo/originals')
        return html(res, '<!doctype html><html><head><title>Originals</title><link rel="stylesheet" href="/demo/orig/app.css"></head><body><h1>Originals</h1>' + scripts(['/demo/orig/app.js', '/demo/orig/app-again.js', '/demo/orig/plain.js', '/demo/orig/head.js', '/demo/orig/dev.js', '/demo/orig/gone.js', '/demo/orig/page.js', '/demo/orig/home.js', '/demo/orig/odd.js', other + '/demo/orig/away.js']) + '<script>window.own = 1;\n//# sourceMappingURL=' + inside(map(['own.ts'], ['let own = 1;'])) + '\n</script><iframe src="/demo/orig/box.html"></iframe><script>addEventListener("load", () => (window.ready = true))</script></body></html>');
      if (p === '/demo/orig/box.html') return html(res, '<!doctype html><title>Box</title>' + scripts(['/demo/orig/app.js', '/demo/orig/boxed.js']) + '<script>window.box = 1;\n//# sourceMappingURL=' + inside(map(['in-box.ts'], ['let box = 1;'])) + '\n</script>');
      if (p === '/demo/orig/app.js') return script('window.app = 1;', 'app.js.map');
      if (p === '/demo/orig/app-again.js') return script('window.app = 2;', '/demo/orig/app.js.map#x');
      if (p === '/demo/orig/app.js.map')
        return text(res, map(['webpack://shop/./src/pages/cart.ts', 'webpack://shop/./src/pages/home.tsx', 'webpack://shop/./node_modules/tiny/index.js', '../view/latin.css', 'webpack://shop/external "x"', 'webpack://shop/./src/\u202egnp.ts', 'webpack://shop/./src/App.vue?1a2b'], ['// দোকান – café\nexport const total: number = 1;\nconst mark = "' + '<img src=x onerror=alert(1)>";\n', 'export const Home = () => <h1>Home</h1>;\n', 'module.exports=function(a){return a?1:2};', null, null, '', '<template><p>{{ x }}</p></template>\n']), 'application/json');
      if (p === '/demo/orig/app.css') return text(res, 'h1{color:#222}\n/*# sourceMappingURL=' + inside(map(['scss/_shop.scss'], ['$ink: #222; // ink\nh1 { color: $ink; }\n'])) + ' */', 'text/css');
      if (p === '/demo/orig/plain.js') return text(res, 'window.plain = 1;', 'application/javascript');
      if (p === '/demo/orig/head.js') {
        res.setHeader('SourceMap', '/demo/orig/head.map');
        return text(res, 'window.head = 1;', 'application/javascript');
      }
      if (p === '/demo/orig/head.map') return text(res, ")]}'\n" + JSON.stringify({ version: 3, sections: [{ offset: { line: 0, column: 0 }, map: JSON.parse(map(['head/one.js'], ['one'])) }, { offset: { line: 1, column: 0 }, map: JSON.parse(map(['head/two.js'], ['two'])) }] }), 'application/json');
      if (p === '/demo/orig/dev.js')
        return text(res, ['a', 'b'].map((n) => 'eval("window.' + n + ' = 1;//# sourceURL=[module]\\n//# sourceMappingURL=' + inside(map(['webpack://dev/./src/' + n + '.ts'], ['let ' + n + ';'])) + '\\n//# sourceURL=webpack-internal:///./src/' + n + '.ts\\n");').join('\n') + '\n/* ' + 'runtime '.repeat(400) + '*/', 'application/javascript');
      if (p === '/demo/orig/gone.js') return script('window.gone = 1;', 'gone.js.map');
      if (p === '/demo/orig/page.js') return script('window.page = 1;', 'page.js.map');
      if (p === '/demo/orig/page.js.map') return html(res, '<!doctype html><title>Shop</title>');
      if (p === '/demo/orig/home.js') return script('window.home = 1;', 'http://192.168.1.1/home.js.map');
      if (p === '/demo/orig/odd.js') return script('window.odd = 1;', 'chrome-extension://abc/odd.map');
      if (p === '/demo/orig/away.js') return script('window.away = 1;', 'away.js.map');
      if (p === '/demo/orig/away.js.map') return text(res, map(['away/index.ts'], [(/session=/.test(req.headers.cookie || '') ? 'with' : 'without') + ' the cookie']), 'application/json');
      if (p === '/demo/orig/boxed.js') return script('window.boxed = 1;', inside(map(['boxed.ts'], ['let boxed;'])));
      // Twelve scripts that take their time.
      if (p === '/demo/orig-slow') return html(res, '<!doctype html><html><head><title>Slow maps</title></head><body><h1>Slow maps</h1>' + scripts(Array.from({ length: 12 }, (_, i) => '/demo/orig/slow-' + i + '.js')) + '<script>window.ready = true;</script></body></html>');
      if (p === '/demo/orig/late.js') return void setTimeout(() => script('window.late = 1;'), 1500);
      const slow = /^\/demo\/orig\/slow-(\d+)\.(js|map)$/.exec(p);
      if (slow) return void setTimeout(() => (slow[2] === 'js' ? script('window.s' + slow[1] + ' = 1;', 'slow-' + slow[1] + '.map') : text(res, map(['slow/' + slow[1] + '.ts'], ['let s' + slow[1] + ';']), 'application/json')), 300);
    }
    // Sources tab, saving: a file that is not UTF-8 and holds a made-up key, one too big to show, one too big
    // to save, one that needs the cookie, one from another site, and one at an address that must not be read.
    if (p.startsWith('/demo/save')) {
      const js = 'application/javascript';
      const other = 'http://example.com:' + String(req.headers.host).split(':')[1];
      const cookie = () => (/save=1/.test(req.headers.cookie || '') ? 'with' : 'without') + ' the cookie';
      if (p === '/demo/save') {
        res.setHeader('set-cookie', 'save=1; path=/demo');
        return html(res, '<!doctype html><html><head><title>Save</title><link rel="stylesheet" href="/demo/save/css/main.css"><link rel="stylesheet" href="/demo/save/css/big.css" media="print"><style>h1{margin:0}</style></head><body><h1>Save</h1><img src="/demo/bean.png" alt=""><video preload="none" src="/demo/save/huge.mp4"></video><audio preload="none" src="/demo/save/tone.mp3"></audio>' + ['/demo/save/js/pack.min.js', '/demo/save/js/pack.min.js?v=2', '/demo/save/js/keys.js', '/demo/save/js/mine.js', '/demo/save/js/gone.js', other + '/demo/save/away.js', 'http://192.168.1.1/home.js'].map((x) => '<script src="' + x + '"' + (/192/.test(x) ? ' type="text/none"' : '') + '></script>').join('') + '<iframe src="/demo/save/box.html" title="Box"></iframe><script>window.ready = "inline é";</script></body></html>');
      }
      if (p === '/demo/save/css/main.css') return text(res, 'h1{color:#222}', 'text/css');
      if (p === '/demo/save/css/big.css') return text(res, '/* ' + cookie() + ' big'.repeat(2.3 * 1024 * 1024) + '*/', 'text/css');
      if (p === '/demo/save/js/pack.min.js') return text(res, 'function a(b){return b?{c:1,d:"x;y"}:null}var e=a(1);' + 'if(e){e.c++}'.repeat(40) + '\n//# sourceMappingURL=data:application/json,' + encodeURIComponent(JSON.stringify({ version: 3, sources: ['webpack://shop/./src/a.ts', 'webpack://shop/./src/App.vue?1a2b', 'webpack://shop/external "x"', 'mine.js'], sourcesContent: ['let a: number;', '<template/>'], mappings: '' })), js);
      if (p === '/demo/save/js/keys.js') {
        res.writeHead(200, { 'content-type': js + '; charset=windows-1252' });
        return res.end(Buffer.from('/* café */ window.k = "sk_' + 'live_4eC39HqLyjWDarjtT1zdp7dc"; // é', 'latin1'));
      }
      if (p === '/demo/save/js/mine.js') return text(res, 'window.mine = "' + cookie() + '";', js);
      if (p === '/demo/save/away.js') return text(res, 'window.away = "' + cookie() + '";', js);
      if (p === '/demo/save/tone.mp3') return bin(Buffer.from([0xff, 0xfb, 0x90, 0, 1, 2, 3]), 'audio/mpeg');
      if (p === '/demo/save/huge.mp4') {
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': 25 * 1024 * 1024 + 1 });
        return res.write('x');
      }
      if (p === '/demo/save/box.html') return html(res, '<!doctype html><title>Box</title><script src="/demo/save/js/mine.js"></script><script src="/demo/save/js/box.js"></script><script>window.box = 1;</script>');
      if (p === '/demo/save/js/box.js') return text(res, 'window.boxed = 1;', js);
      if (p === '/demo/save-slow') return html(res, '<!doctype html><html><head><title>Slow</title></head><body><h1>Slow</h1>' + (/key/.test(req.url) ? '<script src="/demo/save/js/keys.js"></script>' : '') + Array.from({ length: 14 }, (_, i) => '<script src="/demo/save/slow-' + i + '.js"></script>').join('') + '<script>window.ready = true;</script></body></html>');
      if (/slow-\d+\.js$/.test(p)) return void setTimeout(() => text(res, 'window.s = 1;', js), 300);
    }
    // Sources tab, notes on one file: keys far down a file, maps that are there, gone the first time, or no map at all,
    // and packages in two versions, twice in the same version, and in two files of the page.
    if (p.startsWith('/demo/notes')) {
      const js = 'application/javascript';
      const map = (files) => text(res, JSON.stringify({ version: 3, sources: Object.keys(files), sourcesContent: Object.values(files), names: [], mappings: 'AAAA' }), 'application/json');
      const pnpm = (folder, name) => 'webpack://shop/./node_modules/.pnpm/' + folder + '/node_modules/' + name + '/index.js';
      if (p === '/demo/notes') return html(res, '<!doctype html><title>Notes</title><img src="/demo/bean.png" alt="">' + ['keys.js', 'app.js', 'extra.js', 'again.js', 'head.js', 'lost.js', 'page.js', 'plain.js', 'long.js'].map((x) => '<script src="/demo/notes/' + x + '"></script>').join(''));
      if (p === '/demo/notes/keys.js') return text(res, 'step();\n'.repeat(299) + 'let pay = "' + FAKE.stripe + '";\n\nlet password = "' + FAKE.word + '";\n', js);
      if (p === '/demo/notes/long.js') return text(res, 'function a(b){return b}' + 'a(1);'.repeat(9000) + 'let pay="' + FAKE.stripe + '";' + 'a(2);'.repeat(9000), js);
      if (p === '/demo/notes/app.js') return text(res, 'window.app = 1;\n//# sourceMappingURL=app.js.map', js);
      if (p === '/demo/notes/app.js.map')
        return map({
          'webpack://shop/./src/index.ts': 'let app;',
          [pnpm('pair@1.0.0', 'pair')]: 'one',
          [pnpm('pair@2.1.0', 'pair')]: 'two',
          [pnpm('@kit+ui@0.2.6_a@1.0.0', '@kit/ui')]: 'ui',
          [pnpm('@kit+ui@0.2.6_b@1.0.0', '@kit/ui')]: 'ui',
          'webpack://shop/./node_modules/twin/index.js': 'twin',
          'webpack://shop/./node_modules/odd/a.js': 'a',
          'webpack://shop/./node_modules/twin/node_modules/odd/b.js': 'b',
          'webpack://shop/./node_modules/single/index.js': 'single',
        });
      if (p === '/demo/notes/extra.js') return text(res, 'window.extra = 1;\n//# sourceMappingURL=extra.js.map', js);
      if (p === '/demo/notes/extra.js.map') return map({ 'webpack://shop/./node_modules/twin/index.js': 'twin' });
      if (p === '/demo/notes/again.js') return text(res, 'window.extra = 2;\n//# sourceMappingURL=extra.js.map', js);
      if (p === '/demo/notes/head.js') {
        res.setHeader('SourceMap', 'extra.js.map');
        return text(res, 'window.head = 1;', js);
      }
      if (p === '/demo/notes/lost.js') return text(res, 'window.lost = 1;\n//# sourceMappingURL=lost.js.map', js);
      if (p === '/demo/notes/lost.js.map') return notesLost++ ? map({ 'webpack://shop/./node_modules/single/index.js': 'single' }) : void setTimeout(() => text(res, 'gone', 'text/plain', 404), 1500);
      if (p === '/demo/notes/page.js') return text(res, 'window.page = 1;\n//# sourceMappingURL=page.js.map', js);
      if (p === '/demo/notes/page.js.map') return html(res, '<!doctype html><title>Shop</title>');
      if (p === '/demo/notes/plain.js') return text(res, 'window.plain = 1;', js);
    }
    // Sources tab, search: a minified file, one that is not UTF-8, one of another site, one too big, one missing,
    // three that a bad pattern never finishes, and a frame. "needle" is in most of them.
    if (p.startsWith('/demo/find')) {
      const js = 'application/javascript';
      const other = 'http://example.com:' + String(req.headers.host).split(':')[1];
      if (p === '/demo/find')
        return html(res, '<!doctype html><html><head><title>Find</title><link rel="stylesheet" href="/demo/find/main.css"></head><body><h1>needle</h1><img src="/demo/bean.png" alt="">' + ['a.js', 'min.js', 'latin.js', 'gone.js', 'huge.js'].map((x) => '<script src="/demo/find/' + x + '"></script>').join('') + '<script src="' + other + '/demo/find/away.js"></script><iframe src="/demo/find/box.html" title="Box"></iframe><script>let inline = "Needle";</script></body></html>');
      if (p === '/demo/find-slow') return html(res, '<!doctype html><title>Slow</title>' + [1, 2, 3, 4].map((i) => '<script src="/demo/find/trap-' + i + '.js"></script>').join('') + '<script src="/demo/find/a.js"></script>');
      if (p === '/demo/find-many') return html(res, '<!doctype html><title>Many</title>' + Array.from({ length: 12 }, (_, i) => '<script src="/demo/find/many-' + i + '.js"></script>').join(''));
      if (p === '/demo/find-big') return html(res, '<!doctype html><title>Big</title>' + Array.from({ length: 30 }, (_, i) => '<script src="/demo/find/big-' + i + '.js"></script>').join(''));
      if (p === '/demo/find-more') return html(res, '<!doctype html><title>More</title>' + ['shop.js', 'keys.js', 'long.js', 'thin.js'].map((x) => '<script src="/demo/find/' + x + '"></script>').join(''));
      // The key is in the address of the script, not in a line that is found.
      if (p === '/demo/find-address') return html(res, '<!doctype html><title>Address</title><script src="/demo/find/thin.js?key=' + FAKE.stripe + '"></script>');
      if (p === '/demo/find/shop.js') return text(res, 'window.shop = "needle";\n//# sourceMappingURL=shop.js.map', js);
      if (p === '/demo/find/shop.js.map') {
        const map = { version: 3, sources: ['webpack://shop/./src/cart.ts', 'webpack://shop/./src/index.ts', 'webpack://shop/./lib/index.ts', 'webpack://shop/./src/gone.ts'], sourcesContent: ['type Needle = string;\nconst needle: Needle = "' + FAKE.stripe + '";\n', 'import "./cart"; // needle\n', 'export {}; // needle\n', null], names: [], mappings: 'AAAA' };
        return void setTimeout(() => text(res, JSON.stringify(map), 'application/json'), 500);
      }
      if (p === '/demo/find/keys.js') return text(res, 'let password = "' + FAKE.stripe.slice(8) + '", needle = 1;\nlet needle2 = "' + FAKE.stripe + '";\nlet needle3 = `a`;\n', js);
      if (p === '/demo/find/long.js') return text(res, Array.from({ length: 3000 }, (_, i) => (i % 1000 === 499 ? 'let Zebra' + i + ' = 1;' : 'step(' + i + ');')).join('\n'), js);
      if (p === '/demo/find/thin.js') return text(res, Array.from({ length: 900 }, (_, i) => (i % 300 === 150 ? 'if(a){zebra(' + i + ')}' : 'f(' + i + ');')).join(''), js);
      if (p === '/demo/find/main.css') return text(res, '.needle {\n  color: red;\n}\n', 'text/css');
      if (p === '/demo/find/a.js') return text(res, 'let a = 1;\r\nlet needles = [];\r\n' + 'call();\r\n'.repeat(300) + 'let needle = "NEEDLE";\r\n' + 'end();\r\n'.repeat(300), js);
      if (p === '/demo/find/min.js') return text(res, 'function f(a,b){return a?b:0}'.repeat(3000) + 'var needle=1;' + 'function g(a,b){return a?b:0}'.repeat(3000), js);
      if (p === '/demo/find/latin.js') return bin(Buffer.from('// caf\xe9 needle', 'latin1'), js + '; charset=iso-8859-1');
      if (p === '/demo/find/huge.js') return text(res, 'needle'.repeat(1.5 * 1024 * 1024), js);
      if (p === '/demo/find/away.js') return text(res, 'let away = "needle";', js);
      if (p === '/demo/find/box.html') return html(res, '<!doctype html><title>Box</title><style>.needle{}</style><script>let box = "needle";</script>');
      if (/trap-\d\.js$/.test(p)) return text(res, '// ' + 'a'.repeat(60) + '!', js);
      const many = /many-(\d+)\.js$/.exec(p);
      if (many) return void setTimeout(() => text(res, 'x();\n'.repeat(700), js), 200);
      if (/big-\d+\.js$/.test(p)) return text(res, 'function needle(a, b) {\n  return a.className === "btn" ? b : null;\n}\n'.repeat(27000), js);
    }
    // Sources tab: where the classes of an element are in the CSS files. Two stylesheets, one of them on one long
    // line, one built from SCSS, one missing, and a style block.
    if (p.startsWith('/demo/classes')) {
      const css = 'text/css';
      const link = (x) => '<link rel="stylesheet" href="/demo/classes/' + x + '">';
      const utils = Array.from({ length: 30 }, (_, i) => 'u-' + (i + 1)).join(' ');
      if (p === '/demo/classes')
        return html(
          res,
          '<!doctype html><title>Classes</title>' + ['main.css', 'min.css', 'app.css', 'gone.css'].map(link).join('') + '<style>.card .btn { margin: 0; }</style>' +
            '<button id="one" class="btn md:flex btn-primary w-1/2 js-go">One</button><p id="none">None</p><div id="many" class="' + utils + '">Many</div><a id="two" class="card">Two</a><div id="host"></div>' +
            '<script>let btn = ".btn {";document.querySelector("#host").attachShadow({ mode: "open" }).innerHTML = "<style>.btn{}</style><i class=btn>In</i>";</script>'
        );
      if (p === '/demo/classes-slow') return html(res, '<!doctype html><title>Slow classes</title>' + [1, 2, 3, 4, 5, 6].map((i) => link('slow-' + i + '.css')).join('') + '<button id="one" class="btn">One</button><a id="two" class="card">Two</a>');
      if (p === '/demo/classes-none') return html(res, '<!doctype html><title>No CSS</title><button id="one" class="btn">One</button>');
      if (p === '/demo/classes/main.css')
        return text(
          res,
          [
            '/* .btn { } */', '.btn { color: red; }', '.btn:hover { color: blue; }', '.a .btn { }', '.btn.active { }', 'h1, .btn, h2 { }', '.btn-primary { }', '.mybtn { } #btn { }', '@media (min-width: 1px) { .btn { } }',
            '@supports (display: grid) { .btn { } }', '@layer base { .btn { } }', '.md\\:flex { display: flex; }', '.w-1\\/2 { width: 50%; }', 'a { content: ".btn {"; }', '.u-1 { }',
          ].join('\n'),
          css
        );
      if (p === '/demo/classes/min.css') return text(res, '.x{color:red}'.repeat(9000) + '.nav .btn:focus{color:#fff;background:#000;border:0}' + '.y{color:red}'.repeat(9000) + '.u-1{top:0}'.repeat(150) + '.u-2{top:0}', css);
      if (p === '/demo/classes/app.css') return text(res, '.btn{top:0}.btn-primary{top:1px}\n/*# sourceMappingURL=app.css.map */', css);
      if (p === '/demo/classes/app.css.map')
        return text(res, JSON.stringify({ version: 3, sources: ['../scss/_btn.scss', '../scss/_old.sass'], sourcesContent: ['// .btn { }\n.btn {\n  top: 0;\n  &-primary { top: 1px; }\n}\n', '.btn\n  top: 0\n'], mappings: '' }), 'application/json');
      if (/slow-\d\.css$/.test(p)) return void setTimeout(() => text(res, '.btn{top:0}.card{top:1px}', css), 400);
    }
    // Sources tab: a page whose files are others after /demo/loads/turn: some new, some gone, some with another hash
    // in their name. Of "/demo/loads-held" A cannot hold any file. "/demo/loads-slow" takes its time.
    if (p.startsWith('/demo/loads')) {
      const js = 'application/javascript';
      const b = loadsTurned;
      if (p === '/demo/loads/turn') {
        loadsTurned = !req.url.endsWith('?a');
        linesMoved = req.url.endsWith('?c');
        return text(res, 'ok');
      }
      if (p === '/demo/loads') {
        const other = 'http://example.com:' + String(req.headers.host).split(':')[1];
        const scripts = ['same.js', 'edit.js', 'here.js', 'late.js', 'cut.js', 'jump.js', 'lib.3c4d5e6f.js', b ? 'app.9f8e.js' : 'app.1a2b.js', b ? 'lib.7a8b9c0d.js' : '', b ? 'part.5e6f.js' : 'part.1a2b.js', b ? 'part.7a8b.js' : 'part.3c4d.js', b ? 'ver.js?v=2' : 'ver.js?v=1', b ? 'say.js?lang=bn' : 'say.js?lang=en', b ? 'new.js' : 'old.js'].filter((x) => x && !(b && x === 'lib.3c4d5e6f.js'));
        const pics = ['same.png', 'pic.png', b ? 'logo.9f8e7d6c.png' : 'logo.1a2b3c4d.png', b ? '' : 'gone.png'].filter(Boolean);
        return html(res, '<!doctype html><title>Loads</title><link rel="icon" href="data:,"><style>h1{margin:0}</style><script>let kept = 1;</script><script>let turn = "' + (b ? 'b' : 'a') + '";</script>' + scripts.map((x) => '<script src="/demo/loads/' + x + '"></script>').join('') + pics.map((x) => '<img src="/demo/loads/' + x + '" alt="">').join('') + '<img src="' + other + '/demo/loads/away.png" alt="">');
      }
      // First a script that is too long for the list, one that leads away and one that is missing; then 250 styles.
      if (p === '/demo/loads-held') return html(res, '<!doctype html><title>Held</title><link rel="icon" href="data:,">' + (b ? '<style>i{top:0}</style>'.repeat(250) : '<script>//' + 'x'.repeat(2100000) + '</script><script src="/demo/loads/jump.js"></script><script src="/demo/loads/late.js"></script>'));
      if (p === '/demo/loads-slow') return html(res, '<!doctype html><title>Slow loads</title><link rel="icon" href="data:,">' + [1, 2, 3, 4, 5, 6].map((i) => '<script async src="/demo/loads/slow-' + i + '.js"></script>').join(''));
      if (p === '/demo/loads-other') return html(res, '<!doctype html><title>Other</title><link rel="icon" href="data:,"><script src="/demo/loads/same.js"></script>');
      if (/slow-\d\.js$/.test(p)) return void setTimeout(() => text(res, '// slow', js), 400);
      if (/\.png$/.test(p)) return bin(Buffer.concat([PNG_BYTES, Buffer.alloc(b && p.endsWith('/pic.png') ? 7 : 0)]), 'image/png');
      if ((b && p.endsWith('/here.js')) || (!b && p.endsWith('/late.js'))) return text(res, 'not here', 'text/plain', 404);
      if (b && p.endsWith('/cut.js')) return void res.destroy();
      if (p.endsWith('/jump.js')) return void res.writeHead(302, { location: 'http://example.com:' + String(req.headers.host).split(':')[1] + '/demo/loads/same.js' }).end();
      if (p.endsWith('/edit.js')) return text(res, 'let edit = ' + (b ? 2 : 1) + ';', js);
      if (p.endsWith('/ver.js')) return text(res, '// ver ' + b, js);
      if (p.endsWith('/app.9f8e.js')) return text(res, 'let app = "longer";', js);
      if (p.endsWith('/old.js')) return text(res, 'let old = "only in A";', js);
      return text(res, '// ' + p.split('/').pop().replace(/\..*/, ''), js);
    }
    // Sources tab: files to compare line by line, in two forms. After /demo/loads/turn?c some are another one again.
    if (p.startsWith('/demo/lines')) {
      const b = loadsTurned;
      const c = linesMoved;
      const js = (body) => text(res, body, 'application/javascript');
      const named = ['edit.js', 'same.js', 'min.js', 'odd.js', 'space.js', 'ends.js', 'big.js', 'key.js', 'pem.js', 'bin.js', 'moved.js', 'back.js', 'gone.js', 'away.js', 'small.js', 'large.js', 'half.js', 'far.js', 'nul.js', 'text.js', 'late404.js', 'slow.js', 'keys.js', b ? 'new.js' : 'old.js'];
      if (p === '/demo/lines') return html(res, '<!doctype html><title>Lines</title><link rel="icon" href="data:,">\n<script>let inline = ' + (b ? 2 : 1) + ';</script>' + [...named.map((x) => '/demo/lines/' + x), '/demo/loads/jump.js', '/demo/loads/late.js', '/demo/loads/here.js'].map((x) => '\n<script src="' + x + '"></script>').join('') + '\n<img src="/demo/loads/pic.png" alt=""><object data-src="/demo/lines/list.txt"></object><object data-src="/demo/lines/tint.scss"></object>');
      switch (p.split('/').pop()) {
        case 'edit.js': return js(Array.from({ length: 30 }, (_, i) => (b && i === 24 ? '' : 'let n' + (i + 1) + ' = ' + (b && i === 4 ? '"five"' : i) + ';\n') + (b && i === 27 ? 'let more = 1;\n' : '')).join(''));
        case 'min.js': return js(Array.from({ length: 300 }, (_, i) => 'function f' + i + '(a,b){return a' + (b && i === 150 ? '*' : '+') + 'b+' + i + '}').join(''));
        case 'odd.js': return js('let s=1\\`x`;f(s);' + 'g();'.repeat(100) + (b ? 'h(2)' : 'h(1)'));
        case 'space.js': return js((b ? 'function g(a) {return  a}  ' : 'function g(a){return a}').repeat(40));
        case 'ends.js': return js(b ? 'one\r\ntwo\r\n' : 'one\ntwo\n');
        case 'big.js': return js((b ? 'y' : 'x') + '\n'.repeat(b ? 200005 : 200001));
        case 'key.js': return js('let a = ' + (b ? 2 : 1) + ';\nlet key = "sk_' + 'live_4eC39HqLyjWDarjtT1zdp7dc";\n');
        // One secret is gone and another one came.
        case 'keys.js': return js('let one = ' + (b ? 1 : '"sk_' + 'live_4eC39HqLyjWDarjtT1zdp7dc"') + ';\nlet two = ' + (b ? '"AKI' + 'AJ7Q2ZX4M9T5RW8KD"' : 2) + ';\n');
        case 'pem.js': return js('const pem = `-----BEGIN ' + 'PRIVATE KEY-----\n' + Array.from({ length: 20 }, (_, i) => 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC' + (b && i === 10 ? 'new' : 'K') + i).join('\n') + '\n-----END ' + 'PRIVATE KEY-----`;\n');
        case 'bin.js': return bin(Buffer.concat([Buffer.alloc(200), Buffer.from(b ? 'b' : 'a')]), 'application/javascript');
        case 'nul.js': case 'text.js': return b === p.endsWith('/nul.js') ? bin(Buffer.alloc(300), 'application/javascript') : js('let text = 1;\n');
        case 'far.js': return js(Array.from({ length: 1200 }, (_, i) => 'let f' + i + ' = ' + (b && i === 1100 ? 0 : 1) + ';\n').join(''));
        case 'moved.js': return js('let moved = ' + (c ? 3 : b ? 2 : 1) + ';\n');
        case 'back.js': return js('let back = ' + (b && !c ? 2 : 1) + ';\n');
        case 'gone.js': return c ? text(res, 'not here', 'text/plain', 404) : js('let gone = ' + b + ';\n');
        case 'away.js': return c ? void res.writeHead(302, { location: 'http://example.com:' + String(req.headers.host).split(':')[1] + '/demo/lines/edit.js' }).end() : js('let away = ' + b + ';\n');
        // One of the two is minified, or only one of them can be pretty printed.
        case 'small.js': return js(b ? 'function s(a) {\n  return a * 2\n}\n' : 'function s(a){return a+2}' + ';'.repeat(600));
        case 'large.js': return js(b ? 'function s(a){return a*2}' + ';'.repeat(600) : 'function s(a) {\n  return a + 2\n}\n');
        case 'half.js': return js((b ? 'let s=1\\`x`;' : 'let s=1;') + 'g();'.repeat(150));
        case 'list.txt': return text(res, 'one, two, three; '.repeat(40) + b, 'text/plain');
        case 'tint.scss': return text(res, '.a{&:hover{color:red}}'.repeat(40) + '.b{margin:' + (b ? 2 : 1) + 'px}', 'text/plain');
        case 'late404.js': return c ? void setTimeout(() => text(res, 'not here', 'text/plain', 404), 700) : js('let late = ' + b + ';\n');
        case 'slow.js': return void setTimeout(() => js('let slow = ' + b + ';\n'), c ? 1200 : 0);
        default: return js('// ' + p.split('/').pop());
      }
    }
    // Sources tab: one of each kind of file, some of them from another site, one missing, one empty.
    if (p === '/demo/sources')
      return html(
        res,
        `<!doctype html><html><head><title>Sources</title>
<link rel="manifest" href="/demo/app.webmanifest"><link rel="stylesheet" href="/demo/src/main.css"><link rel="stylesheet" href="/demo/src/empty.css">
<style>h1{margin:0}</style><script type="application/ld+json">{"@type":"Thing"}</script><script type="importmap">{"imports":{"dep":"/demo/src/dep.js"}}</script>
</head><body><h1>Sources</h1><img src="/demo/bean.png" alt=""><img src="/demo/src/missing.png" alt=""><iframe src="/demo/src/frame.html" title="Frame"></iframe>
<script src="http://example.com:${req.headers.host.split(':')[1]}/demo/src/cdn.js"></script><script type="module">import "dep";</script>
<script>new Worker('/demo/src/worker.js');fetch('/demo/src/data.json');fetch('/demo/src/calc.wasm');navigator.serviceWorker.register('/demo/sw.js',{scope:'/demo/'});
window.addEventListener('load',()=>setTimeout(()=>{window.ready=true},400));</script></body></html>`
      );
    // Files that come after the first render, asked for by a <link> or by CSS, without a name that says what they are.
    if (p === '/demo/src/preload')
      return html(res, `<!doctype html><title>Preload</title><link rel="icon" href="data:,"><style>.on{background:url(/demo/src/ask/back)}</style><h1>Preload</h1><script>
addEventListener('load', () => setTimeout(() => {
  for (const [rel, as, x] of [['preload', 'fetch', 'anim.riv'], ['preload', 'fetch', 'model'], ['preload', 'style', 'early'], ['prefetch', '', 'next'], ['stylesheet', '', 'sheet']]) document.head.append(Object.assign(document.createElement('link'), { rel, as, href: '/demo/src/ask/' + x, crossOrigin: as === 'fetch' ? 'anonymous' : null }));
  document.querySelector('h1').className = 'on';
  const seen = () => performance.getEntriesByType('resource').filter((r) => /ask/.test(r.name)).length;
  const t = setInterval(() => { if (seen() >= 6) { clearInterval(t); window.ready = true; } }, 30);
}, 100));</script>`);
    if (p.startsWith('/demo/src/ask/')) return text(res, /sheet|early/.test(p) ? 'h2{color:red}' : 'data', /sheet|early/.test(p) ? 'text/css' : 'application/octet-stream');
    if (p === '/demo/src/main.css') return text(res, '@font-face{font-family:B;src:url(/demo/brand.woff2)}h1{font-family:B}', 'text/css');
    if (p === '/demo/src/empty.css') return text(res, '', 'text/css');
    if (p === '/demo/src/dep.js' || p === '/demo/src/cdn.js' || p === '/demo/src/worker.js') return text(res, '/* ' + p + ' */', 'application/javascript');
    if (p === '/demo/src/frame.html') return html(res, '<!doctype html><title>Frame</title><script src="/demo/src/in-frame.js"></script>');
    // Sources tab, frames: one of this site, one of another with a frame in it, one with its HTML in the
    // page, an empty one, one that cannot load, one in a shadow root and one that never finishes loading.
    if (p === '/demo/frames')
      return html(
        res,
        `<!doctype html><title>Frames</title><link rel="icon" href="data:,"><script src="/demo/src/dep.js"></script><iframe src="/demo/src/frame.html"></iframe>
<iframe src="http://example.com:${req.headers.host.split(':')[1]}/demo/src/box.html"></iframe><iframe srcdoc="<script>1;</script>"></iframe><iframe></iframe>
<iframe src="http://127.0.0.1:1/"></iframe><iframe sandbox="allow-scripts" src="/demo/src/boxed.html"></iframe><div id="host"></div>
<script>host.attachShadow({mode:'open'}).innerHTML='<iframe src="/demo/src/shadow.html"></iframe>';
setTimeout(()=>{const f=document.createElement('iframe');f.src='/demo/src/stuck.html';document.body.append(f);window.ready=true},600)</script>`
      );
    if (p === '/demo/src/box.html') return html(res, '<!doctype html><title>Box</title><link rel="stylesheet" href="/demo/src/main.css"><style>p{}</style><img name="querySelectorAll" src="/demo/bean.png"><iframe src="/demo/src/inner.html"></iframe><script>fetch("/demo/src/data.json");fetch("/demo/src/calc.wasm")</script>');
    if (p === '/demo/src/inner.html') return html(res, '<!doctype html><title>Inner</title><script src="/demo/src/worker.js"></script>');
    if (p === '/demo/src/boxed.html') return html(res, '<!doctype html><title>Boxed</title><script src="/demo/src/dep.js"></script>');
    if (p === '/demo/src/shadow.html') return html(res, '<!doctype html><title>Shadow</title><script src="/demo/src/dep.js"></script>');
    if (p === '/demo/src/stuck.html') { res.writeHead(200, { 'content-type': 'text/html' }); return res.write('<!doctype html><title>Stuck</title><script src="/demo/src/dep.js"></script><p>wait'); }
    // A big page: 4,000 files in folders, for the time and memory of the list.
    if (p === '/demo/big') return html(res, '<!doctype html><title>Big</title><h1>Big</h1>' + Array.from({ length: 4000 }, (_, i) => `<img loading="lazy" data-src="/demo/big/${i % 7}/part-${i % 90}/picture-${i}.png">`).join('') + '<script>window.ready=true</script>');
    // Sources tab, one open file: long, on one line, in an old encoding, changing with every request, only for
    // who has the cookie, slow, too big, and in a frame of another site.
    if (p === '/demo/viewer')
      return html(
        res,
        `<!doctype html><title>Viewer</title><link rel="stylesheet" href="/demo/view/latin.css"><script>document.cookie='viewer=1;path=/';</script>
<script src="/demo/view/long.js"></script><script src="/demo/view/line.js"></script><script src="/demo/view/mine.js"></script><script src="http://example.com:${req.headers.host.split(':')[1]}/demo/view/mine.js"></script>
<img src="/demo/view/pic.png"><img data-src="/demo/view/slow.js"><img data-src="/demo/view/huge.js"><img data-src="/demo/view/gone.js"><img data-src="/demo/view/mixed.js"><img data-src="/demo/view/min.js"><img data-src="/demo/view/min.css"><img data-src="/demo/view/min.json"><img data-src="/demo/view/odd.js"><img data-src="/demo/view/notes.txt"><audio preload="none" src="/demo/view/song.mp3"></audio>
<iframe src="http://example.com:${req.headers.host.split(':')[1]}/demo/view/box.html"></iframe><script>let first = 1;
let second = '<b>';
fetch('/demo/src/calc.wasm').then(() => (window.ready = true));</script>`
      );
    if (p === '/demo/view/long.js') return text(res, Array.from({ length: 3000 }, (_, i) => `const n${i + 1} = ${i}; // ${i % 10 ? 'short' : 'a comment that is too long for one row of a side panel, however wide the user makes it, so it has to go on in the next one'}`).join('\n'), 'application/javascript');
    if (p === '/demo/view/line.js') return text(res, 'f(a,b)?c:d;'.repeat(100000), 'application/javascript');
    if (p === '/demo/view/mixed.js') return text(res, 'short();\n'.repeat(200) + 'call(1);'.repeat(600) + '\n' + 'last();\n'.repeat(200), 'application/javascript');
    if (p === '/demo/view/min.js') return text(res, Array.from({ length: 4000 }, (_, i) => `function f${i}(a,b){return a&&b?a.g(b,"s${i}"):/[/]x/.test(b)}`).join(''), 'application/javascript');
    if (p === '/demo/view/min.css') return text(res, '/*! c */.a:hover,.b>c{color:#fff;background:url(data:x;base64,A/+=)}@media print{.d{margin:0 -1px}}', 'text/css');
    if (p === '/demo/view/min.json') return text(res, '{"big":12345678901234567890,"list":[1,2,3],"o":{"k":"v, w"},"big":null}', 'application/json');
    if (p === '/demo/view/odd.js') return text(res, 'let s=1\\`x`;f(s)', 'application/javascript; charset=utf-8');
    if (p === '/demo/view/notes.txt') return text(res, 'just a note', 'text/plain');
    if (p === '/demo/view/latin.css') return bin(Buffer.from('/* caf\xe9 */\n', 'latin1'), 'text/css; charset=iso-8859-1');
    if (p === '/demo/view/mine.js') return text(res, '// ' + (/viewer=1/.test(req.headers.cookie) ? 'with' : 'without') + ' the cookie, request ' + ++mine, 'application/javascript');
    if (p === '/demo/view/slow.js') return setTimeout(() => text(res, 'slow', 'application/javascript'), 1500);
    if (p === '/demo/view/huge.js') return text(res, 'x'.repeat(9 * 1024 * 1024), 'application/javascript');
    if (p === '/demo/view/pic.png') return bin(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'icons', 'icon48.png')), 'image/png');
    if (p === '/demo/view/box.html') return bin(Buffer.from('<!doctype html><title>Box</title><style>p{}</style><script>let inBox = 1;\nlet more = 2;</script><script src="/demo/view/old.js"></script>'), 'text/html; charset=windows-1252');
    if (p === '/demo/view/old.js') return bin(Buffer.from('// caf\xe9', 'latin1'), 'application/javascript');
    if (p === '/demo/src/data.json') return text(res, '{"a":1}', 'application/json');
    if (p === '/demo/src/calc.wasm') return bin(Buffer.from('0061736d01000000', 'hex'), 'application/wasm');
    if (p === '/demo/src/missing.png') { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not here'); }
    // A stylesheet the server answers with "not changed" the second time, and three failed files. Outside /demo/, where the
    // service worker would answer.
    if (p === '/kept/page')
      return html(res, '<!doctype html><html><head><title>Cached</title><link rel="stylesheet" href="/kept/again.css"></head><body><img src="/kept/gone.png" alt=""><script src="/kept/broken.js"></script><iframe src="/kept/gone.html" title="Gone"></iframe></body></html>');
    // The picture takes 3 seconds, so the page is there long before its load is complete.
    if (p === '/kept/slow') return html(res, '<!doctype html><html><head><title>Slow</title></head><body><p>Here</p><img src="/kept/slow.png" alt=""></body></html>');
    if (p === '/kept/slow.png') return setTimeout(() => { res.writeHead(200, { 'content-type': 'image/png' }); res.end(); }, 3000);
    if (p === '/kept/again.css') {
      const head = { 'content-type': 'text/css', etag: '"again"', 'cache-control': 'max-age=0' };
      const same = req.headers['if-none-match'] === head.etag;
      res.writeHead(same ? 304 : 200, head);
      return res.end(same ? undefined : 'h1{color:#123}');
    }
    if (p === '/kept/gone.png' || p === '/kept/gone.html') { res.writeHead(404, { 'content-type': 'text/html' }); return res.end('<!doctype html><title>404</title>No such page'); }
    if (p === '/kept/broken.js') { res.writeHead(500, { 'content-type': 'text/html' }); return res.end('<!doctype html><title>500</title>'); }
    // More files than one screenful, and more than the browser keeps load records for.
    if (p === '/demo/src/many')
      return html(res, '<!doctype html><html><head><title>Many</title></head><body>' + Array.from({ length: 450 }, (_, i) => `<img src="/demo/img/m${i}.png" alt="">`).join('') + '</body></html>');
    if (p === '/demo/lazy.js') return text(res, 'window.__lazy = "loaded";', 'application/javascript');
    if (p === '/demo/sw.js') return text(res, "self.addEventListener('fetch', function () {});", 'application/javascript');
    if (p === '/demo/app.webmanifest') return text(res, '{"name":"Harbor Coffee","short_name":"Harbor","start_url":"/demo/","display":"standalone"}', 'application/manifest+json');
    if (p === '/demo/brand.woff2') return bin(FONT_BYTES, 'font/woff2');
    if (p === '/demo/bean.png' || p === '/demo/hero.png' || p === '/demo/favicon.png') return bin(PNG_BYTES, 'image/png');
    if (/^\/demo\/img\/(?:[\w,]+\/)?[\w-]+\.png$/.test(p)) return bin(PNG_BYTES, 'image/png');
    // A part whose one picture offers 90 sizes (srcset), on a page with a web font: more files than an
    // export downloads.
    if (p === '/demo/sizes')
      return html(
        res,
        '<!doctype html><html><head><title>Sizes</title><link rel="stylesheet" href="/demo/site.css"></head><body><section id="many"><h2>Many sizes</h2>' +
          '<img src="/demo/img/q.png?w=48&h=48" alt="Query" width="48" height="48">' +
          '<img src="/demo/img/s0.png" alt="Bean" width="48" height="48" srcset="' +
          Array.from({ length: 90 }, (_, i) => '/demo/img/s' + (i + 1) + '.png ' + (i + 1) * 20 + 'w').join(', ') +
          '"></section></body></html>'
      );
    // A fixed header bar and a sticky side box taller than the window, for the full-page screenshot.
    if (p === '/demo/sticky')
      return html(
        res,
        '<!doctype html><html><head><title>Sticky</title><style>body{margin:0;padding-top:40px;background:#fff}#bar{position:fixed;top:0;left:0;right:0;height:40px;background:#00f}' +
          '#wrap{display:flex}#side{position:sticky;top:40px;align-self:flex-start;width:200px;height:1300px;background:#0a0}#main{flex:1;height:3200px}</style></head>' +
          '<body><div id="bar"></div><div id="wrap"><aside id="side"></aside><main id="main"><h1>Sticky</h1></main></div></body></html>'
      );
    // A page held still the way cookie boxes do it: the body is fixed in place, so nothing scrolls and
    // a part further down cannot be brought into the window.
    if (p === '/demo/locked')
      return html(
        res,
        '<!doctype html><html><head><title>Locked</title><style>body{position:fixed;top:0;left:0;right:0;margin:0;overflow:hidden}#far{margin-top:3000px;height:60px;background:#c00}</style></head>' +
          '<body><h1>Locked</h1><div id="far">Far down</div></body></html>'
      );
    // One family in two weights, each offered in three formats, of which the page uses weight 400 only.
    if (p === '/demo/fonts') {
      const face = (w) => `@font-face{font-family:"Brand Two";font-weight:${w};src:url(/demo/f/brand-${w}.woff2) format("woff2"),url(/demo/f/brand-${w}.woff) format("woff"),url(/demo/f/brand-${w}.ttf) format("truetype")}`;
      return html(res, `<!doctype html><html><head><title>Fonts</title><style>${face(900)}${face(400)}#part h2{font-family:"Brand Two";font-weight:400}#part b{font-family:"Brand Two";font-weight:900;display:none}</style></head><body><section id="part"><h2>Two weights</h2><b>never shown</b><img src="/demo/bean.png" alt="Bean" width="20" height="20"></section></body></html>`);
    }
    if (/^\/demo\/f\/brand-\d+\.(woff2|woff|ttf)$/.test(p)) return bin(FONT_BYTES, 'font/woff2');
    if (p === '/demo/guarded.png') return guarded(req, res);
    // One picture from the site itself and one from another address, both sent only with the site's Referer.
    if (p === '/demo/guarded')
      return html(
        res,
        `<!doctype html><html><head><title>Guarded</title></head><body><section id="g"><h2>Guarded pictures</h2><img src="/demo/guarded.png" alt="Own" width="20" height="20"><img src="http://127.0.0.1:${mirror.port}/cdn/guarded.png" alt="Other" width="20" height="20"></section></body></html>`
      );
    if (p === '/demo/rich')
      return html(
        res,
        `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Rich parts</title>
<link rel="stylesheet" href="/demo/rich.css">
<script>
class FancyCard extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>.inner{color:#a00;padding:6px;background:url(/demo/img/shadow-bg.png)}button{font-weight:700}</style><div class="inner"><slot></slot><button class="go">Go</button></div>';
  }
}
customElements.define('fancy-card', FancyCard);
</script></head><body>
<main>
<section id="rich" class="rich">
  <picture><source srcset="/demo/img/bean-2x.png 2x, /demo/img/bean-1x.png 1x" media="(min-width:1px)"><img id="pic" src="/demo/img/bean-1x.png" srcset="/demo/img/bean-1x.png 1x, /demo/img/bean-2x.png 2x" alt="Bean" width="40" height="40"></picture>
  <img id="tight" src="/demo/img/tight-1x.png" srcset="/demo/img/tight-1x.png 1x,/demo/img/tight-2x.png 2x" alt="" width="10" height="10"><img id="cdn" src="/demo/img/bean-1x.png" srcset="/demo/img/w_40,h_40/cdn.png 2x" alt="" width="10" height="10">
  <video id="clip" poster="/demo/img/poster.png" width="80" height="45" muted><source src="/demo/img/clip.mp4" type="video/mp4"></video>
  <div class="badge" style="background-image:url(/demo/img/badge.png)">New</div>
  <p class="note">Fresh</p>
  <fancy-card id="card"><span class="slotted">Hello</span></fancy-card>
  <div class="vue-like" data-v-7ba5bd90 _ngcontent-abc-c12>Scoped</div>
</section>
</main></body></html>`
      );
    if (p === '/demo/rich.css')
      return text(
        res,
        `.rich{font-family:Georgia,serif;color:#333;line-height:1.4}
.rich .badge{background-size:cover;padding:4px;-webkit-mask-image:url(/demo/img/mask.png);mask-image:url(/demo/img/mask.png)}
.rich .note::before{content:url(/demo/img/icon-before.png)}
.rich .vue-like[data-v-7ba5bd90]{color:#06c}
.unrelated-sheet-rule{color:red}`,
        'text/css'
      );
    // Smooth scrolling on the page and on a scrolling box inside it, with a heading far down in each.
    if (p === '/demo/smooth')
      return html(
        res,
        '<!doctype html><html><head><title>Smooth</title><style>html{scroll-behavior:smooth}body{margin:0;font:16px sans-serif;background:#fff7f0}' +
          'h2{margin:0 0 0 250px;width:224px;font-size:30px;color:#000}#box{height:300px;overflow:auto;scroll-behavior:smooth}</style></head><body>' +
          '<h2 id="top">Top Offers</h2><div style="height:4600px"></div><h2 id="far">Weekly Offers</h2><div style="height:600px"></div>' +
          '<div id="box"><div style="height:2000px"></div><h2 id="inner">Inner Offers</h2><div style="height:600px"></div></div><div style="height:2000px"></div>' +
          // The page itself keeps scrolling for about a second, as some sites do on their own.
          '<script>window.glide=function(){var n=0,t=setInterval(function(){scrollBy({top:n%2?300:-300,behavior:"smooth"});if(++n>9)clearInterval(t)},100)}</script></body></html>'
      );
    // A page with fake credentials in an inline script and in a script file, for the Secrets check.
    if (p === '/demo/leaky')
      return html(
        res,
        '<!doctype html><html><head><title>Leaky</title></head><body><div id="cfg" class="cfg">Settings</div>' +
          "<script>function initCfg(){ var el = document.querySelector('#cfg'); el.setAttribute('data-k', '" + FAKE.stripe + "'); }</script>" +
          '<script src="/demo/leaky.js"></script></body></html>'
      );
    // A part with a key in a picture, and a line whose own name is one.
    if (p === '/demo/leaky-part') return html(res, '<!doctype html><title>Leaky part</title><div id="box"><img src="/demo/leaky-icon.svg" alt="">Icon</div><p id="' + FAKE.stripe + '">Named</p>');
    if (p === '/demo/leaky-icon.svg') return text(res, '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><desc>' + FAKE.stripe + '</desc><rect width="9" height="9"/></svg>', 'image/svg+xml');
    // Its script is clean, but the original file in the script's source map holds a key.
    if (p === '/demo/leaky-map') return html(res, '<!doctype html><html><head><title>Leaky map</title></head><body><p>Map</p><script src="/demo/leaky-map.js"></script></body></html>');
    if (p === '/demo/leaky-map.js') return text(res, 'window.map = 1;\n//# sourceMappingURL=/demo/leaky-map.js.map', 'application/javascript');
    if (p === '/demo/leaky-map.js.map') return text(res, JSON.stringify({ version: 3, sources: ['key.ts', 'plain.ts'], sourcesContent: ['const key = "' + FAKE.stripe + '";', 'const plain = 1;'], names: [], mappings: 'AAAA' }), 'application/json');
    if (p === '/demo/leaky.js') return text(res, 'window.cfg = { awsKeyId: "' + FAKE.aws + '" };', 'application/javascript');
    // Elements named after built-in properties (DOM clobbering), and an inline script that uses the
    // id DevForge once used for its own bridge script.
    if (p === '/demo/clobber')
      return html(
        res,
        '<!doctype html><html><head><title>Clobber</title></head><body>' +
          '<form id="f1" action="/submit" method="post" autocomplete="off">' +
          CLOBBER_NAMES.map((n) => '<input name="' + n + '" value="v">')
            .join('') +
          '<input type="password" name="pw"><input type="file" name="up"></form>' +
          '<form name="querySelectorAll"></form><img name="forms"><img name="getElementById"><embed name="body"><form name="documentElement"></form>' +
          '<img name="cookie"><img name="createElement"><img name="head"><img name="querySelector">' +
          '<script id="__df_bridge">window.__hiddenByName = "inline code that must be listed";</script>' +
          '</body></html>'
      );
    // Third-party files for the Hardening helpers: the page is on 127.0.0.1 and loads them from
    // example.com (mapped to 127.0.0.1 by the browser flag), so they count as another origin.
    if (p === '/demo/hardening') {
      const tp = 'http://example.com:' + String(req.headers.host).split(':')[1];
      const lo = 'http://localhost:' + String(req.headers.host).split(':')[1];
      return html(
        res,
        '<!doctype html><html><head><title>Hardening</title>' +
          '<link rel="stylesheet" href="' + tp + '/vendor/lib.css">' +
          '<script src="' + tp + '/vendor/lib.js"></script>' +
          '<script src="' + tp + '/vendor/known.js" integrity="' + VENDOR.knownIntegrity + '" crossorigin="anonymous"></script>' +
          '<script src="' + tp + '/vendor/stale.js" integrity="sha384-' + 'A'.repeat(64) + '" crossorigin="anonymous"></script>' +
          '<script src="' + tp + '/vendor/changing.js" async></script>' +
          '<script src="' + lo + '/vendor/lib.js"></script>' +
          '<style>' + VENDOR.inlineStyle + '</style></head><body><h1>Hardening</h1>' +
          '<img src="' + tp + '/vendor/pic.png" alt="">' +
          '<div id="styled" style="color:blue">x</div>' +
          '<script>' + VENDOR.inlineScript.replace('TP', tp) + '</script></body></html>'
      );
    }
    if (p === '/vendor/lib.js') return text(res, VENDOR.lib, 'application/javascript');
    if (p === '/vendor/lib.css') return text(res, VENDOR.css, 'text/css');
    if (p === '/vendor/known.js') return text(res, VENDOR.known, 'application/javascript');
    if (p === '/vendor/stale.js') return text(res, VENDOR.stale, 'application/javascript');
    if (p === '/vendor/changing.js') return text(res, 'window.__c = ' + Math.random() + ';', 'application/javascript');
    if (p === '/vendor/data.json') return text(res, '{"ok":true}', 'application/json');
    // Late-loading test page: a script arrives after three seconds, a stylesheet and a request follow a click.
    if (p === '/late-demo/') {
      return text(res, `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Late demo</title></head><body><h1 id="title">Late demo</h1><button id="css">Load style</button> <button id="data">Fetch data</button><script>
setTimeout(function () { var s = document.createElement('script'); s.src = '/late-demo/late.js'; document.body.appendChild(s); }, 3000);
document.getElementById('css').addEventListener('click', function () { var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = '/late-demo/late.css'; document.head.appendChild(l); });
document.getElementById('data').addEventListener('click', function () { fetch('/late-demo/data.json').then(function (r) { return r.text(); }); });
</script></body></html>`, 'text/html');
    }
    if (p === '/late-demo/late.js') return text(res, 'window.lateRan = true;', 'application/javascript');
    if (p === '/late-demo/late.css') return text(res, '#title { color: teal; }', 'text/css');
    if (p === '/late-demo/data.json') return text(res, '{"ok":true}', 'application/json');
    // Storage tab test page: an IndexedDB database, a cache and a service worker, made by the page.
    if (p === '/storage-lab/') {
      return text(res, `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Storage lab</title></head><body><script>
(async () => {
  const open = (name, opts, stores) => new Promise((resolve, reject) => {
    const r = indexedDB.open(name, 1);
    r.onupgradeneeded = () => { const db = r.result; for (const s of stores) db.createObjectStore(s.name, s.opts); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  const db = await open('labdb', 1, [{ name: 'notes', opts: {} }, { name: 'people', opts: { keyPath: 'id' } }]);
  await new Promise((res, rej) => { const tx = db.transaction('notes', 'readwrite'); const os = tx.objectStore('notes'); os.put({ text: 'hello' }, 'n1'); os.put({ text: 'second' }, 'n2'); os.put({ text: 'third' }, 7); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
  await new Promise((res, rej) => { const tx = db.transaction('people', 'readwrite'); tx.objectStore('people').put({ id: 'p1', name: 'Ana' }); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
  db.close();
  const cache = await caches.open('lab-cache');
  await cache.put('/storage-lab/data/a.txt', new Response('alpha', { headers: { 'content-type': 'text/plain' } }));
  await cache.put('/storage-lab/data/b.txt', new Response('bravo', { headers: { 'content-type': 'text/plain' } }));
  await navigator.serviceWorker.register('/storage-lab/sw.js', { scope: '/storage-lab/' });
  await navigator.serviceWorker.ready;
  window.labReady = true;
})().catch((e) => { window.labError = String(e); window.labReady = true; });
</script></body></html>`, 'text/html');
    }
    if (p === '/storage-lab/sw.js') return text(res, "self.addEventListener('install', () => self.skipWaiting());\nself.addEventListener('activate', () => self.clients.claim());", 'application/javascript');
    if (p === '/vendor/pic.png') return bin(PNG_BYTES, 'image/png');
    if (p === '/demo/menu') return html(res, '<!doctype html><title>Menu</title><h1>Menu</h1>');
    // One page with something for every tab the AI tasks read: a cascade, a low-contrast line, an
    // image with no alt and a button with no name.
    if (p === '/ai-evidence')
      return html(
        res,
        `<!doctype html><html><head><meta charset="utf-8"><title>AI evidence</title><style>
body { background: #ffffff; color: #222222; font: 16px/1.5 sans-serif; margin: 20px; }
.card { color: rgb(40, 40, 40); }
#lead.card { color: rgb(10, 20, 30); }
.note { color: #999999; }
</style></head><body><main><h1 id="lead" class="card">Our shop</h1>
<p class="note">Free delivery on every order</p>
<img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" width="40" height="40">
<button class="close"><svg aria-hidden="true" width="10" height="10"></svg></button>
<p>Opening hours: 9 to 5. <a href="/help">Help</a></p></main></body></html>`
      );
    // Declarations that set a property under another name: shorthands, logical properties, `all`.
    // Every competing value differs, so the computed value shows which one won.
    if (p === '/cascade-shorthand')
      return html(
        res,
        `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Shorthands</title><style>
.outer { font-size: 18px; }
h1 { border-bottom: 1px solid var(--line, rgb(162, 169, 177)); padding-bottom: 5px; }
.bar .t { border: 0px; padding: 2px; }
#imp { padding-top: 7px !important; }
.bar #imp { padding: 3px; }
@media (max-width: 10px) { .bar .t { overflow: hidden; } }
#inl { padding-left: 8px; color: rgb(200, 0, 0) !important; }
.log { margin-left: 9px; margin-right: 1px; }
.log.x { margin-inline-start: 4px; }
.f { font: italic 20px/1.5 serif; }
.f.g { font-size: 13px; }
.wrap { font: 22px serif; }
b { font-weight: 900; }
.z { all: unset; }
a { color: rgb(1, 1, 1); }
a:where(:not([role="button"])) { color: rgb(2, 2, 2); }
a#lk2.two { color: rgb(3, 3, 3); }
a.two:not(:is(.nope, #nope)) { color: rgb(4, 4, 4); }
ul li.x { color: rgb(5, 5, 5); }
li:nth-child(1 of .x) { color: rgb(6, 6, 6); }
a.w { color: rgb(7, 7, 7); }
a:where(.w) { color: rgb(8, 8, 8); }
</style></head><body><div class="outer"><div class="bar"><h1 class="t" id="t1">Title</h1><h1 class="t" id="imp">Second</h1></div>
<div id="inl" style="padding: 6px; color: rgb(0, 0, 200)">Inline</div>
<p class="log x" id="lg">Left to right</p><p class="log x" id="lgr" dir="rtl">Right to left</p>
<p class="f g" id="fg">Font and <b class="z" id="z">size</b></p><p class="f" id="fonly">Font only</p>
<div class="wrap"><span id="kid">Inherits the font</span></div>
<p><a href="#a" id="lk1">Where</a> <a href="#b" id="lk2" class="two">Not is</a> <a href="#c" id="lk3" class="w">Where counts nothing</a></p><ul><li>One</li><li class="x" id="li2">Two</li></ul></div></body></html>`
      );
    // One page per CSS case of the AI release set, built from its rules and DOM, so the agent's
    // cascade can be checked against the case. The element the case asks about has data-target.
    const cascade = /^\/cascade-lab\/(css-[\w-]+)$/.exec(p);
    if (cascade) {
      const c = CASCADE_CASES.find((x) => x.id === cascade[1]);
      if (!c) return text(res, 'no such case', 'text/plain', 404);
      const node = (n) => {
        const attrs = { ...(n.attrs || {}), ...(n.target ? { 'data-target': '' } : {}) };
        const a = Object.entries(attrs).map(([k, v]) => ` ${k}="${String(v).replace(/"/g, '&quot;')}"`).join('');
        return `<${n.tag}${a}>${(n.children || []).map(node).join('') || n.text || ''}</${n.tag}>`;
      };
      return html(res, `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${c.id}</title><style>${c.rules.join('\n')}</style></head><body>${node(c.dom)}</body></html>`);
    }
    return text(res, 'not found', 'text/plain', 404);
  });

  vulnPort = vuln.port;
  vuln.fix = (what) => (vulnFixed[what] = true);

  const SHELL = '<!doctype html><html><head><title>App</title></head><body><div id="root"></div><script src="/assets/app.js"></script></body></html>';
  const spa = await listen((req, res, u) => {
    const secure = {
      'content-security-policy': "default-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'permissions-policy': 'camera=()',
    };
    if (u.pathname === '/.well-known/security.txt')
      return text(res, `Contact: mailto:security@example.com\nExpires: ${new Date(Date.now() + 86400e3 * 200).toISOString()}\n`);
    if (u.pathname === '/assets/app.js') return text(res, 'console.log("spa")', 'application/javascript');
    // Every other path, including /.env and /.git/HEAD, gets the same 200 shell.
    return html(res, SHELL, secure);
  });

  return {
    referers,
    vuln,
    spa,
    sink,
    demo,
    mirror,
    FAKE,
    async close() {
      for (const s of [vuln, spa, sink, demo, mirror]) await new Promise((r) => s.server.close(r));
    },
  };
}

module.exports = { startFixtures, FAKE, CLOBBER_NAMES, VENDOR };

if (require.main === module) {
  startFixtures().then((f) => {
    console.log(`vulnerable training site: http://127.0.0.1:${f.vuln.port}/\nclean SPA site:           http://127.0.0.1:${f.spa.port}/`);
  });
}
