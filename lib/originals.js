// The original files behind a script or stylesheet, as its source map lists them. Pure, so a Node test can
// check it. Site and Export read maps to save them (lib/site.js); this is for looking at them.
const DFOriginals = (() => {
  const Site = typeof DFSite !== 'undefined' ? DFSite : require('./site.js');
  const MAX = { files: 20000, depth: 60, name: 80 };

  // Where the maps of a text are: none, one, or many when a development bundle runs each module with eval,
  // which puts a map inside the string of every module. header: what the server says in SourceMap.
  function refs(text, header) {
    const said = String(header || '').trim();
    if (said) return [said];
    const own = Site.sourceMapUrlOf(text);
    if (own && !own.includes('\\')) return [own];
    const parts = String(text).matchAll(/[#@]\s*sourceMappingURL=(data:application\/json;[\w=;.-]*base64,[\w+/=]+)\\/g);
    return Array.from(parts, (m) => m[1]);
  }

  // A direction mark in a name could show another ending than the real one.
  // eslint-disable-next-line no-control-regex
  const UNSEEN = /[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
  const cut = (s) => (s.length > MAX.name ? s.slice(0, MAX.name - 1) + '…' : s);
  const SCHEME = /^[a-z][a-z\d+.-]+:/i; // two letters or more: "C:" is a disk

  // "webpack://my-app/./src/App.vue?1a2b" is App.vue?1a2b in my-app > src.
  function place(path) {
    const [, way, query] = /^([^?]*)(.*)$/s.exec(path.replace(SCHEME, ''));
    const segs = [];
    for (const s of way.split(/[\\/]/)) {
      if (s === '..') segs.pop();
      else if (s && s !== '.') segs.push(s);
    }
    const last = segs.pop();
    const dirs = segs.length > MAX.depth ? [segs.slice(0, 1 - MAX.depth).join('/').slice(0, MAX.name), ...segs.slice(1 - MAX.depth)] : segs;
    return { dirs, name: last ? cut(last + query) : '(no name)' };
  }

  // The address of a map or of a source whose text the map does not hold. Only a web address can be read.
  function address(path, mapUrl) {
    if (/^[a-z]:/i.test(path)) return '';
    try {
      const u = new URL(path, mapUrl);
      u.hash = '';
      return /^https?:$/.test(u.protocol) ? u.href : '';
    } catch (_) {
      return '';
    }
  }

  // { files: [{ path, name, dirs, text, size, url }], more } or { files: [], error }. path is the name in the
  // map. text is missing when the map does not hold it; url is then its address, if it has one.
  function read(json, mapUrl) {
    const fail = (error) => ({ files: [], error });
    if (typeof json !== 'string') return fail('the map in it is damaged');
    let j;
    try {
      // Some servers put a line in front that keeps the file from running as a script.
      j = JSON.parse(json.replace(/^\ufeff/, '').replace(/^\)\]\}[^\n{]*\n?/, ''));
    } catch (_) {
      return fail('what came is not a source map');
    }
    const all = j && Array.isArray(j.sections) ? j.sections.map((s) => s && s.map) : [j];
    const maps = all.filter((m) => m && Array.isArray(m.sources));
    if (!maps.length) return fail('what came is not a source map');
    const files = [];
    const bytes = new TextEncoder();
    let more = 0;
    for (const m of maps) {
      const root = typeof m.sourceRoot === 'string' && m.sourceRoot ? m.sourceRoot.replace(/\/?$/, '/') : '';
      const texts = Array.isArray(m.sourcesContent) ? m.sourcesContent : [];
      m.sources.forEach((source, i) => {
        if (files.length >= MAX.files) return more++;
        const own = typeof source === 'string' || typeof source === 'number' ? String(source) : '';
        const full = own && root && !SCHEME.test(own) ? root + own.replace(/^\//, '') : own;
        const text = typeof texts[i] === 'string' ? texts[i] : undefined;
        const { dirs, name } = place(full.replace(UNSEEN, '\ufffd'));
        files.push({
          path: full.replace(UNSEEN, '\ufffd').slice(0, 2000) || '(no name)',
          name,
          dirs,
          text,
          size: text === undefined ? null : bytes.encode(text).length,
          url: text === undefined && own ? address(full, mapUrl) : '',
        });
      });
    }
    return files.length ? { files, more } : fail('the map names no original files');
  }

  return { MAX, refs, address, read };
})();
if (typeof module !== 'undefined') module.exports = DFOriginals;
