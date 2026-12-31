const test = require('node:test');
const assert = require('node:assert/strict');
const Site = require('../lib/site.js');
const Zip = require('../lib/zip.js');

const MAP = new Map([[Site.norm('https://a.example/img/a.png'), 'site/a.example/img/a.png']]);
const rewrite = (css) => Site.rewriteCss(css, 'https://a.example/s/x.css', 'site/a.example/s/x.css', MAP);

test('cssUrlTokens reads quoted, unquoted and spaced url() tokens and reports their span', () => {
  const css = 'a{background:url(a.png)} b{background:URL( "b.png" )} c{background:url(\'c.png\')}';
  const toks = Site.cssUrlTokens(css);
  assert.deepEqual(toks.map((t) => t.value), ['a.png', 'b.png', 'c.png']);
  for (const t of toks) assert.match(css.slice(t.start, t.end), /^url\(/i);
  assert.equal(css.slice(toks[1].start, toks[1].end), 'URL( "b.png" )');
});

test('cssUrlTokens skips tokens that never close, are empty, or are too long', () => {
  assert.deepEqual(Site.cssUrlTokens('url(').length, 0);
  assert.deepEqual(Site.cssUrlTokens('url("abc').length, 0);
  assert.deepEqual(Site.cssUrlTokens('url()').length, 0);
  assert.deepEqual(Site.cssUrlTokens('url(   )').length, 0);
  assert.deepEqual(Site.cssUrlTokens('url("a\nb")').length, 0, 'a quoted value cannot span a line');
  assert.deepEqual(Site.cssUrlTokens('url(' + 'a'.repeat(3000) + ')').length, 0);
  assert.equal(Site.cssUrlTokens('url(' + 'a'.repeat(2000) + ')').length, 1);
  // a token that never closes does not hide the one after it
  assert.deepEqual(Site.cssUrlTokens('url("x url(ok.png)').map((t) => t.value), ['ok.png']);
});

test('rewriteCss points saved files at their local copy, in any letter case and quote style', () => {
  for (const css of ['a{b:url(/img/a.png)}', 'a{b:URL("/img/a.png")}', "a{b:url( '/img/a.png' )}"]) {
    assert.match(rewrite(css), /\{b:url\("\.\.\/\.\.\/\.\.\/img\/a\.png"\)\}$|url\("[^"]*img\/a\.png"\)/, css);
  }
  assert.equal(rewrite('a{b:url(/img/other.png)}'), 'a{b:url(/img/other.png)}');
  assert.equal(rewrite('a{b:url(data:image/png;base64,AAAA)}'), 'a{b:url(data:image/png;base64,AAAA)}');
});

test('discoverCssUrls lists web addresses once, ignores data: and fragments', () => {
  const css = '@import "/more.css"; a{b:url(/i.png)} c{d:url("/i.png")} e{f:url(data:x)} g{h:url(#frag)} @import url("https://cdn.example/f.css");';
  assert.deepEqual(Site.discoverCssUrls(css, 'https://a.example/s/x.css').sort(), ['https://a.example/i.png', 'https://a.example/more.css', 'https://cdn.example/f.css']);
});

test('a stylesheet of "url(" and spaces is rewritten quickly', () => {
  const hostile = 'url(' + ' '.repeat(8000);
  const t = Date.now();
  Site.rewriteCss(hostile, 'https://a.example/x.css', 'x.css', MAP);
  Site.discoverCssUrls(hostile, 'https://a.example/x.css');
  // A backtracking regular expression takes more than eight seconds for 8 KB of this.
  assert.ok(Date.now() - t < 500, 'took ' + (Date.now() - t) + ' ms');
});

test('file names cannot carry control or direction-changing characters', () => {
  const rlo = String.fromCharCode(0x202e);
  assert.ok(!Site.sanitizePath('photo' + rlo + 'gpj.exe').includes(rlo));
  assert.equal(Site.sanitizePath('a/b' + String.fromCharCode(0) + 'c'), 'a/b_c');
});

test('ZIP entry names drop NUL and direction controls, trailing dots and colons', async () => {
  const names = async (paths) => {
    const buf = Buffer.from(await Zip.build(paths.map((p) => ({ path: p, data: 'x' }))).arrayBuffer());
    const out = [];
    const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    let p = buf.readUInt32LE(end + 16);
    for (let i = 0; i < buf.readUInt16LE(end + 10); i++) {
      const n = buf.readUInt16LE(p + 28);
      out.push(buf.subarray(p + 46, p + 46 + n).toString('utf8'));
      p += 46 + n + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    }
    return out;
  };
  assert.deepEqual(await names(['a/..\u0000b', 'a/.. /b', 'a/.../b', 'x\u202egpj.exe']), ['a/..b', 'a/b', 'a/b (2)', 'xgpj.exe']);
  assert.deepEqual(await names(['..\u0000/x', '.\u0000./y']), ['x', 'y']);
  assert.deepEqual(await names(['c:x.txt', 'C:\\win\\f.txt', '.\\/..\\c:C:<', 'a.txt:stream']), ['x.txt', 'win/f.txt', 'c_C_<', 'a.txt_stream']);
});

test('srcsetList reads a srcset the way browsers do', () => {
  const urls = (v) => Site.srcsetList(v).map((c) => c.url + '|' + c.desc);
  assert.deepEqual(urls('a.png 1x, b.png 2x'), ['a.png|1x', 'b.png|2x']);
  // no space after the comma
  assert.deepEqual(urls('a.png 1024w,https://x.test/b.png 1536w'), ['a.png|1024w', 'https://x.test/b.png|1536w']);
  // commas inside an address (image CDNs), and a data: address
  assert.deepEqual(urls('https://cdn.test/w_40,h_40/c.png 2x'), ['https://cdn.test/w_40,h_40/c.png|2x']);
  assert.deepEqual(urls('data:image/png;base64,AAAA 1x, b.png 2x'), ['data:image/png;base64,AAAA|1x', 'b.png|2x']);
  // an address alone, trailing commas, extra spaces, empty
  assert.deepEqual(urls('  a.png,, b.png  2x ,'), ['a.png|', 'b.png|2x']);
  assert.deepEqual(urls(''), []);
  assert.deepEqual(urls(null), []);
});

test('mapSrcset changes each address and keeps its size', () => {
  assert.equal(Site.mapSrcset('a.png 1x,b.png 2x', (u) => 'x/' + u), 'x/a.png 1x, x/b.png 2x');
  assert.equal(Site.mapSrcset('/w_9,h_9/c.png 2x', (u) => u.toUpperCase()), '/W_9,H_9/C.PNG 2x');
  assert.equal(Site.mapSrcset('a.png', (u) => u), 'a.png');
});

test('the page agent reads a srcset with the same code', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const body = (file) => {
    const s = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const at = s.indexOf('  function srcsetList(v) {');
    assert.ok(at > 0, file);
    return s.slice(at, s.indexOf('\n  }\n', at));
  };
  assert.equal(body('agent.js'), body('lib/site.js'));
});

const inlineMap = (text, meta = 'application/json;charset=utf-8;base64') => {
  const body = /base64$/.test(meta) ? Buffer.from(text).toString('base64') : encodeURIComponent(text);
  return 'data:' + meta + ',' + body;
};
const MAP_JSON = JSON.stringify({ version: 3, sources: ['src/shop.js'], sourcesContent: ['const title = "দোকান – café";\n' + '// a line\n'.repeat(400)], mappings: 'AAAA' });

test('sourceMapUrlOf finds an inline map of any length', () => {
  for (const size of [100, 1900, 2100, 50000, 3e6]) {
    const ref = 'data:application/json;base64,' + 'A'.repeat(size);
    assert.equal(Site.sourceMapUrlOf('x();\n//# sourceMappingURL=' + ref), ref, 'script, ' + size);
    assert.equal(Site.sourceMapUrlOf('a{}\n/*# sourceMappingURL=' + ref + ' */\n'), ref, 'stylesheet, ' + size);
  }
});

test('sourceMapUrlOf still reads the last short reference, and takes no reference from the middle of a file', () => {
  assert.equal(Site.sourceMapUrlOf('x();\n//# sourceMappingURL=a.js.map'), 'a.js.map');
  assert.equal(Site.sourceMapUrlOf('x();\n//@ sourceMappingURL=old.js.map\n//# sourceMappingURL=new.js.map\n'), 'new.js.map');
  assert.equal(Site.sourceMapUrlOf('var a = 1;'), null);
  const code = 'var tail = 1;\n'.repeat(500);
  // A build tool's own code names the comment; so can a string that holds a whole small file.
  assert.equal(Site.sourceMapUrlOf('out("//# sourceMappingURL=" + name);\n' + code), null);
  assert.equal(Site.sourceMapUrlOf('var s = "//# sourceMappingURL=data:application/json;base64,AAAA";\n' + code), null);
  assert.equal(Site.sourceMapUrlOf('?sourceMappingURL=data:application/json;base64,' + 'A'.repeat(3000)), null, 'not a comment');
});

test('inlineMapText reads the map as UTF-8, base64 or percent-encoded', () => {
  for (const meta of ['application/json;base64', 'application/json;charset=utf-8;base64', 'application/json', 'application/json;charset=utf-8'])
    assert.equal(Site.inlineMapText(inlineMap(MAP_JSON, meta)), MAP_JSON, meta);
  const files = Site.mapSources(Site.inlineMapText(inlineMap(MAP_JSON)), 'x').files;
  assert.match(files[0].content, /^const title = "দোকান – café";/);
});

test('a percent-encoded inline map may hold a star; the end of a CSS comment still ends it', () => {
  const json = JSON.stringify({ version: 3, sources: ['a.js'], sourcesContent: ['/* a */ x();'.repeat(300)], mappings: 'AAAA' });
  const ref = 'data:application/json,' + encodeURIComponent(json).replace(/\*%2F/g, '%2A%2F');
  assert.ok(ref.includes('*'));
  for (const text of ['x();\n//# sourceMappingURL=' + ref, 'a{}\n/*# sourceMappingURL=' + ref + '*/']) assert.equal(Site.inlineMapText(Site.sourceMapUrlOf(text)), json);
  assert.equal(Site.sourceMapUrlOf('a{}/*# sourceMappingURL=a.css.map*/'), 'a.css.map');
});

test('inlineMapText gives null for an address and for data that cannot be read', () => {
  for (const ref of ['app.js.map', 'https://a.example/app.js.map', 'data:application/json;base64,%%%', 'data:application/json;base64,A', 'data:application/json,%E0%A4%A', 'data:nothing', '', null]) assert.equal(Site.inlineMapText(ref), null, String(ref));
});

test('an address that is a file and a folder too gets two names that can be unpacked', () => {
  for (const urls of [['a', 'a/b.js', 'a/c/d.js', 'A/b.js'], ['a/b.js', 'a']]) {
    const used = new Map();
    const paths = urls.map((u) => Site.urlToPath('https://h.test/' + u, used));
    const low = paths.map((p) => p.toLowerCase());
    assert.equal(new Set(low).size, paths.length, paths.join(' '));
    for (const p of low) assert.ok(!low.some((q) => q.startsWith(p + '/')), paths.join(' '));
    assert.ok(!paths.some((p) => /\/\w{6}_/.test(p)), paths.join(' '));
    assert.equal(Site.urlToPath('https://h.test/' + urls[1], used), paths[1]);
  }
});
