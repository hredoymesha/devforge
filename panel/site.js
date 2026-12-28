// Site tab: scan the page, then download its code and assets (HTML snapshot, CSS, JS,
// source maps, images, fonts) as one ZIP.
const siteS = { scan: null, cancel: false, running: false };
const b64ToBytes = (b64) => {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const TECH_URL = [
  [/jquery/i, 'jQuery'],
  [/react(\.|-dom|\/)/i, 'React'],
  [/vue(\.|\/)/i, 'Vue'],
  [/angular/i, 'Angular'],
  [/bootstrap(?!cdn\.com)/i, 'Bootstrap'],
  [/tailwind/i, 'Tailwind CSS'],
  [/\/_next\//, 'Next.js'],
  [/\/_nuxt\//, 'Nuxt'],
  [/gatsby/i, 'Gatsby'],
  [/wp-content|wp-includes/, 'WordPress'],
  [/cdn\.shopify|shopify/i, 'Shopify'],
  [/googletagmanager|google-analytics|gtag/i, 'Google Analytics/Tag Manager'],
  [/fonts\.googleapis|fonts\.gstatic/, 'Google Fonts'],
  [/^https?:\/\/static\.cloudflareinsights\.com\//i, 'Cloudflare Web Analytics'],
  [/^https?:\/\/challenges\.cloudflare\.com\//i, 'Cloudflare Turnstile'],
  [/webpack/i, 'webpack bundle'],
  [/\bsvelte/i, 'Svelte'],
  [/htmx/i, 'htmx'],
  [/alpine/i, 'Alpine.js'],
  [/stripe\.com|js\.stripe/i, 'Stripe'],
  [/lodash/i, 'lodash'],
  [/d3(\.v\d|\.min|\/)/i, 'D3'],
  [/three(\.min|\.module|\/)/i, 'three.js'],
  [/gsap|greensock/i, 'GSAP'],
];
// A picture linked from another site says how that site is built, not this one.
const TECH_SITE = ['Next.js', 'Nuxt', 'Gatsby', 'WordPress', 'Shopify'];
async function detectTech(scan) {
  const found = new Map();
  const add = (n, ev) => {
    if (!found.has(n)) found.set(n, []);
    found.get(n).push(ev);
  };
  scan.resources.forEach((r) =>
    TECH_URL.forEach(([re, n]) => {
      const linked = r.third && (r.kind === 'image' || r.kind === 'media');
      if (re.test(r.url) && !(linked && TECH_SITE.includes(n))) add(n, 'resource URL');
    })
  );
  // Cloudflare serves its own scripts under the address of a site it is in front of. A library from
  // cdnjs.cloudflare.com says nothing about where the site is.
  if (scan.resources.some((r) => !r.third && /^https?:\/\/[^/]+\/cdn-cgi\//i.test(r.url))) add('Cloudflare', 'resource URL');
  if (scan.metaGenerator) add('Generator: ' + scan.metaGenerator, 'meta generator tag');
  try {
    const g = await exec(
      () => {
        const o = {};
        const t = (k, f) => {
          try {
            if (f()) o[k] = 1;
          } catch (_) {
            /* a feature probe that throws means "not supported" */
          }
        };
        t('React', () => window.React || window.__REACT_DEVTOOLS_GLOBAL_HOOK__);
        t('Vue', () => window.Vue || window.__VUE__);
        t('jQuery', () => window.jQuery);
        t('Angular', () => window.ng || window.getAllAngularRootElements);
        t('Next.js', () => window.__NEXT_DATA__);
        t('Nuxt', () => window.__NUXT__);
        t('Shopify', () => window.Shopify);
        t('Alpine.js', () => window.Alpine);
        t('htmx', () => window.htmx);
        t('Backbone', () => window.Backbone);
        t('D3', () => window.d3);
        t('three.js', () => window.THREE);
        t('GSAP', () => window.gsap);
        t('Google Analytics/Tag Manager', () => window.dataLayer || window.ga);
        return o;
      },
      [],
      'MAIN'
    );
    Object.keys(g || {}).forEach((k) => add(k, 'page global (MAIN world)'));
  } catch (_) {
    /* restricted: URL evidence only */
  }
  return [...found.entries()].map(([name, ev]) => ({
    name,
    evidence: [...new Set(ev)].join(', '),
  }));
}
// The document in front, asked of the page itself: docOrigin lags behind while a page is loading.
const siteDoc = () => exec(() => performance.timeOrigin + ' ' + location.href.split('#')[0]);
async function scanSite() {
  const doc = await siteDoc();
  const scan = await call('siteResources');
  scan.doc = doc;
  scan.of = pageKey();
  let captured = [];
  try {
    captured = (await netCall('captured')) || [];
  } catch (_) {
    /* capture is not running, so nothing was captured */
  }
  scan.captured = captured;
  scan.host = new URL(scan.page).hostname;
  scan.resources.forEach((r) => {
    r.third = DFSite.isThirdParty(r.url, scan.host);
  });
  scan.tech = await detectTech(scan);
  siteS.scan = scan;
  return scan;
}

async function runSiteDownload(scan, opts, ui) {
  const pageUrl = scan.page,
    pageOrigin = new URL(pageUrl).origin,
    pageHost = new URL(pageUrl).hostname;
  const LIM = { files: 1500, total: 150 * 1048576, file: 25 * 1048576, inPage: 8 * 1048576 };
  const used = new Map(),
    okMap = new Map(),
    seen = new Set(),
    queue = [],
    files = [],
    report = [],
    fetched = new Map(),
    inline = new Map();
  const counts = { saved: 0, failed: 0, skipped: 0, mapFiles: 0 };
  let total = 0,
    inflight = 0,
    idx = 0,
    capHit = false;
  const allow = (k) =>
    ['html', 'css', 'js', 'json', 'map', 'wasm', 'data'].includes(k)
      ? true
      : k === 'image'
        ? opts.images
        : k === 'font'
          ? opts.fonts
          : k === 'media'
            ? opts.media
            : k === 'api'
              ? false
              : opts.other;
  const skip = (url, kind, why) => {
    counts.skipped++;
    if (report.length < 3000) report.push({ url, kind, status: 'skipped', reason: why });
  };
  const enqueue = (url, kind, via) => {
    let n;
    try {
      n = DFSite.norm(url);
    } catch (_) {
      return;
    }
    if (!n || !/^https?:/i.test(n) || seen.has(n)) return;
    seen.add(n);
    kind = kind && kind !== 'other' ? kind : DFSite.kindFromUrl(n) || 'other';
    if (!allow(kind))
      return skip(
        n,
        kind,
        kind === 'api'
          ? 'API/XHR URL: not re-requested (see captured responses)'
          : 'excluded by options (' + kind + ')'
      );
    if (!opts.thirdParty && DFSite.isThirdParty(n, pageHost))
      return skip(n, kind, 'third-party excluded by options');
    if (queue.length >= LIM.files) {
      capHit = true;
      return skip(n, kind, 'file-count cap (' + LIM.files + ')');
    }
    const path = DFSite.urlToPath(n, used);
    queue.push({ url: n, kind, path, via });
  };
  // The scan lists a url() from a stylesheet with no known ending as "other"; it is an image (an
  // icon from load.php?image=…), so the images option decides.
  const fromCss = (r) => (r.via || []).some((v) => v === 'css url()' || v === 'style attr');
  scan.resources.forEach((r) => enqueue(r.url, (!r.kind || r.kind === 'other') && fromCss(r) ? 'image' : r.kind, (r.via || [])[0]));
  // Resources the page loaded after its first render, when the user watched for them (agent/late.js).
  if (opts.late) {
    const got = await call('lateList').catch(() => null);
    if (got) {
      for (const it of DFLate.merge(got.timing || [], got.observed || [])) {
        const kind = { script: 'js', stylesheet: 'css', image: 'image', media: 'media' }[it.kind] || 'api';
        enqueue(it.url, kind, 'loaded later');
      }
    }
  }
  if (opts.originalHtml) enqueue(pageUrl, 'html', 'page');
  ui.update({ total: queue.length, done: 0, bytes: 0, current: 'starting…' });

  // What comes from the page itself is read before the files: by the time they are here, another page
  // can be in front.
  const read = (p) => p.then((value) => ({ value }), (error) => ({ error }));
  const dom = await read(call('fullDom', !!opts.keepScripts));
  const app = await read(buildBundle(['manifest', 'sw'], [], { mask: true }));
  const about = await read(
    (async () => {
      const facts = await call('elementFacts', '@page');
      if (!facts) throw new Error('The page agent returned nothing for this page, so its title, headings and metadata were not saved. Reload the page and export again.');
      return { facts, meta: await call('extractData', 'metadata') };
    })()
  );
  if (scan.doc !== (await siteDoc().catch(() => null))) throw new Error('Another page came to the front while DevForge was reading this one, so nothing was saved. Press Download again.');

  async function fetchOne(it) {
    const sameOrigin = new URL(it.url).origin === pageOrigin;
    if (!sameOrigin && blocksPrivate(it.url, pageUrl))
      throw new Error('blocked: private/loopback address the page itself is not on');
    if (sameOrigin) {
      try {
        const r = await call('fetchInPage', it.url, LIM.inPage);
        if (!r.ok) {
          const e = new Error('HTTP ' + r.status);
          e.http = true;
          throw e;
        }
        return { bytes: b64ToBytes(r.b64), type: r.type };
      } catch (e) {
        if (e.http) throw e; /* too large / transient: retry via the extension with host access */
      }
    }
    return await fetchBytes(it.url, LIM.file);
  }
  const dec = new TextDecoder('utf-8'),
    enc = new TextEncoder();
  async function handle(it) {
    ui.update({ current: it.url });
    let r;
    try {
      r = await fetchOne(it);
    } catch (e) {
      counts.failed++;
      report.push({
        url: it.url,
        kind: it.kind,
        status: 'failed',
        reason:
          e.message +
          (!/HTTP|blocked|too large|timed out/.test(e.message)
            ? ' (no site permission for this origin, or blocked by the network)'
            : ''),
      });
      return;
    }
    if (total + r.bytes.length > LIM.total) {
      capHit = true;
      return skip(it.url, it.kind, 'total size cap (' + fmtBytes(LIM.total) + ')');
    }
    total += r.bytes.length;
    counts.saved++;
    // Saved under the ending its type calls for, so the snapshot opens from disk (a stylesheet sent
    // from load.php is saved as load.php….css). Small SVGs and fonts also go into the stylesheets.
    const typed = DFMirror.fileUrlFor(it.url, r.type);
    if (typed !== it.url) it.path = DFSite.urlToPath(typed, used);
    if (/^text\/css\b/i.test(r.type || '') && it.kind !== 'css') it.kind = 'css';
    const mime = DFMirror.inlineType(r.type, r.bytes.length);
    if (mime) inline.set(it.url, DFMirror.dataUrl(mime, r.bytes));
    okMap.set(it.url, it.path);
    files.push({ path: it.path, data: r.bytes });
    report.push({
      url: it.url,
      path: it.path,
      kind: it.kind,
      status: 'saved',
      bytes: r.bytes.length,
      via: it.via,
    });
    if (it.kind === 'css' || it.kind === 'js' || it.kind === 'html' || it.kind === 'map') {
      const text = r.bytes.length < 12e6 ? dec.decode(r.bytes) : '';
      if (it.kind === 'css') {
        fetched.set(it.url, { text, path: it.path, kind: 'css' });
        // A stylesheet names images and fonts. One without a known ending (an icon served from
        // load.php?image=…) counts as an image, so the images option decides, not "unknown types".
        DFSite.discoverCssUrls(text, it.url).forEach((u) => enqueue(u, DFSite.kindFromUrl(u) || 'image', 'css:' + it.path));
      }
      if (it.kind === 'html') fetched.set(it.url, { text, path: it.path, kind: 'html' });
      if ((it.kind === 'css' || it.kind === 'js') && opts.sourceMaps) {
        const ref = DFSite.sourceMapUrlOf(text);
        if (ref) {
          if (/^data:/i.test(ref)) extractMap(DFSite.inlineMapText(ref) || '', it.path + '.inline-map');
          else {
            try {
              enqueue(new URL(ref, it.url).href, 'map', 'sourceMappingURL of ' + it.path);
            } catch (_) {
              /* an unusable sourceMappingURL is skipped */
            }
          }
        }
      }
      if (it.kind === 'map' && opts.sourceMaps) extractMap(text, it.path);
    }
  }
  function extractMap(text, mapPath) {
    const res = DFSite.mapSources(text, mapPath);
    const dir = '_sourcemaps/' + DFSite.sanitizePath(mapPath.replace(/^site\//, ''));
    res.files.forEach((f) => {
      const data = enc.encode(f.content);
      files.push({ path: dir + '/' + f.path, data });
      counts.mapFiles++;
      total += data.length;
    });
    report.push({
      url: mapPath,
      kind: 'sourcemap',
      status: res.error ? 'failed' : 'extracted',
      reason:
        res.error ||
        plural(res.files.length, 'original source file') + ' with embedded content; ' + res.skippedNoContent + ' listed without content',
      path: dir,
    });
  }

  const workers = Array.from({ length: 6 }, async () => {
    for (;;) {
      if (siteS.cancel) return;
      const it = queue[idx];
      if (!it) {
        if (inflight === 0) return;
        await new Promise((r) => setTimeout(r, 25));
        continue;
      }
      idx++;
      inflight++;
      try {
        await handle(it);
      } catch (e) {
        counts.failed++;
        report.push({
          url: it.url,
          kind: it.kind,
          status: 'failed',
          reason: 'internal: ' + e.message,
        });
      } finally {
        inflight--;
        ui.update({ done: counts.saved + counts.failed, total: queue.length, bytes: total });
      }
    }
  });
  await Promise.all(workers);
  const cancelled = siteS.cancel;

  // Point links only at files that were saved.
  let rewrittenCss = 0;
  for (const [url, f] of fetched) {
    if (f.kind === 'css' && f.text) {
      const out = DFSite.rewriteCss(DFMirror.inlineCss(f.text, url, (u) => inline.get(u)), url, f.path, okMap);
      if (out !== f.text) rewrittenCss++;
      const e = files.find((x) => x.path === f.path);
      if (e) e.data = enc.encode(out);
    } else if (f.kind === 'html' && f.text && url !== DFSite.norm(pageUrl)) {
      const out = DFSite.rewriteHtml(f.text, url, f.path, okMap, { css: (t) => DFMirror.inlineCss(t, url, (u) => inline.get(u)) }).html;
      const e = files.find((x) => x.path === f.path);
      if (e) e.data = enc.encode(out);
    }
  }
  const extra = [];
  let snapshot = null;
  try {
    if (dom.error) throw dom.error;
    const rw = DFSite.rewriteHtml(dom.value, scan.base, 'index.html', okMap, { css: (t) => DFMirror.inlineCss(t, scan.base, (u) => inline.get(u)) });
    snapshot = rw.rewritten;
    extra.push({ path: 'index.html', data: enc.encode(rw.html) });
  } catch (e) {
    report.push({ url: pageUrl, kind: 'snapshot', status: 'failed', reason: e.message });
  }
  if (opts.originalHtml) {
    const o = fetched.get(DFSite.norm(pageUrl));
    if (o) {
      const i = files.findIndex((x) => x.path === o.path);
      if (i >= 0) {
        extra.push({ path: '_original/page.html', data: files[i].data });
        files.splice(i, 1);
        report.find((r) => r.path === o.path).path = '_original/page.html';
      }
    }
  }
  scan.inlineScripts.forEach((s, i) =>
    extra.push({
      path:
        'inline/script-' + String(i + 1).padStart(3, '0') + (s.type === 'module' ? '.mjs' : '.js'),
      data: enc.encode((s.truncated ? '/* truncated at 2 MB */\n' : '') + s.code),
    })
  );
  scan.inlineStyles.forEach((s, i) =>
    extra.push({
      path: 'inline/style-' + String(i + 1).padStart(3, '0') + '.css',
      data: enc.encode(s.css),
    })
  );
  if (opts.api && scan.captured.length)
    scan.captured.forEach((c, i) => {
      const body = redactBody(c.body);
      const nm = DFSite.sanitizePath(new URL(c.url).host + new URL(c.url).pathname)
        .replace(/\//g, '_')
        .slice(0, 60);
      extra.push({
        path:
          '_captured-api/' + String(i + 1).padStart(3, '0') + '-' + c.method + '-' + nm + '.txt',
        data: enc.encode(
          'URL: ' +
            redactUrl(c.url) +
            '\nMETHOD: ' +
            c.method +
            '\nSTATUS: ' +
            c.status +
            '\n(secrets redacted; body truncated at 200 KB)\n\n' +
            body
        ),
      });
    });
  // Web app manifest and service worker scripts, which pages register from script and which a
  // plain list of <script> tags therefore misses.
  try {
    if (app.error) throw app.error;
    for (const f of app.value.files.filter((x) => x.path.startsWith('app/'))) {
      if (f.source && okMap.has(DFSite.norm(f.source))) continue; // already mirrored under site/
      extra.push({ path: f.path, data: f.data });
      counts.saved++;
      total += f.data.length;
      report.push({ url: f.source || f.path, path: f.path, kind: 'app', status: 'saved', bytes: f.data.length });
    }
    for (const it of app.value.report) for (const p of it.problems) report.push({ url: it.item, kind: 'app', status: 'failed', reason: p });
  } catch (e) {
    report.push({ url: pageUrl, kind: 'app', status: 'failed', reason: e.message });
  }
  const { facts, meta } = about.value || { facts: null };
  if (facts) {
    extra.push({
      path: 'data/page.json',
      data: enc.encode(JSON.stringify({ url: pageUrl, title: facts.pageTitle, language: facts.lang, headings: facts.headings, metadata: meta, jsonLd: facts.jsonLd, microdata: facts.microdata, forms: facts.forms, links: facts.links.slice(0, 200) }, null, 2)),
    });
    if ((facts.jsonLd || []).length) extra.push({ path: 'data/json-ld.json', data: enc.encode(JSON.stringify(facts.jsonLd, null, 2)) });
  } else report.push({ url: pageUrl, kind: 'page-data', status: 'failed', reason: about.error.message });
  const generatedAt = new Date().toISOString();
  // What is in the ZIP after the Secrets check: left are the paths it took out, now the files as they are.
  const tally = ({ left = [], files: now = [] } = {}) => {
    const out = new Set(left);
    const grew = resized([...extra, ...files], now);
    const resources = report.map((r) => {
      if (r.status === 'saved' && out.has(r.path)) return { ...r, status: 'left out', reason: DFExportGuard.GONE };
      if (r.status === 'saved' && grew.has(r.path)) return { ...r, bytes: r.bytes + grew.get(r.path) };
      const n = r.status === 'extracted' ? left.filter((p) => p.startsWith(r.path + '/')).length : 0;
      return n ? { ...r, reason: r.reason + '; ' + n + ' ' + DFExportGuard.GONE } : r;
    });
    const gone = resources.filter((r) => r.status === 'left out');
    const originals = files.filter((f) => f.path.startsWith('_sourcemaps/'));
    const maps = originals.filter((f) => out.has(f.path));
    const masked = [...resources.filter((r) => r.status === 'saved'), ...originals].reduce((n, f) => n + (grew.get(f.path) || 0), 0);
    return {
      resources,
      summary: {
        generatedAt,
        page: pageUrl,
        cancelled,
        counts: { ...counts, saved: counts.saved - gone.length, mapFiles: counts.mapFiles - maps.length, ...(left.length ? { leftOut: left.length } : {}) },
        totalBytes: total - gone.reduce((n, r) => n + (r.bytes || 0), 0) - maps.reduce((n, f) => n + f.data.length, 0) + masked,
        capsHit: capHit,
        snapshotLinksRewritten: snapshot,
        cssFilesRewritten: rewrittenCss,
        technologiesInferred: scan.tech,
        options: opts,
      },
    };
  };
  const kindsOf = (resources) => {
    const n = {};
    for (const r of resources) if (r.status === 'saved') n[r.kind] = (n[r.kind] || 0) + 1;
    return Object.entries(n);
  };
  const problems = report.filter((r) => r.status === 'failed');
  const reportJson = (change) => {
    const t = tally(change);
    return JSON.stringify({ summary: change ? { ...t.summary, secretsCheck: DFExportGuard.summary(change) } : t.summary, resources: t.resources }, null, 2);
  };
  const readme = (change) => {
    const { resources, summary } = tally(change);
    const c = summary.counts;
    const paths = (change ? change.files : [...extra, ...files]).map((f) => f.path);
    const has = (p) => paths.some((x) => (p.endsWith('/') ? x.startsWith(p) : x === p));
    const masked = change && change.choice === 'masked' ? change.found : [];
    const rows = [
      ['index.html', 'The page as it looked when exported, with links to downloaded files pointed at the local copies. ' + (opts.keepScripts ? "Its scripts are kept, so opening it runs the site's own JavaScript and may contact the original servers." : 'Scripts were removed.')],
      ['_original/page.html', 'The HTML ' + (masked.includes('_original/page.html') ? 'as the server sent it, with the values masked' : 'exactly as the server sent it') + ', before any script ran.'],
      ['site/', 'Every downloaded file, laid out like its address (a query string becomes a short suffix).', 'site/<host>/…'],
      ['inline/', 'Each inline `<script>` and `<style>` block as its own file.'],
      ['app/', 'The web app manifest and service worker scripts.'],
      ['data/page.json', 'Title, meta tags, headings, forms and links.'],
      ['data/json-ld.json', 'Structured data (JSON-LD).'],
      ['_sourcemaps/', 'Original sources recovered from source maps, only where a map with embedded sources is published.'],
      ['_captured-api/', 'Responses seen while Network capture was on, with secrets masked. Nothing was requested again.'],
      ['docs/OVERVIEW.md', 'A plain description of the page.'],
      ['_devforge/report.json', 'Every file with its result: saved, failed or skipped, and why.'],
    ].filter(([p]) => has(p));
    return [
      '# ' + (facts && facts.pageTitle ? facts.pageTitle : scan.host),
      '',
      'A copy of the files that ' + pageUrl + ' loads, made on ' + generatedAt + (cancelled ? ' (cancelled, so it is partial)' : '') + '.',
      '',
      'Saved: ' + plural(c.saved, 'file') + ' (' + (kindsOf(resources).map(([k, n]) => n + ' ' + k).join(', ') || 'none') + '), ' + fmtBytes(summary.totalBytes) + ' in total. ' + c.failed + ' could not be downloaded and ' + c.skipped + ' were skipped' + (has('_devforge/report.json') ? ' (`_devforge/report.json` gives the reason for each)' : '') + '. ' + (c.mapFiles ? plural(c.mapFiles, 'original source file') + ' came back from source maps.' : counts.mapFiles ? 'The original source files from source maps were ' + DFExportGuard.GONE + '.' : 'No source maps with embedded sources were found.'),
      '',
      '## Where things are',
      '',
      '| Path | What it is |',
      '| --- | --- |',
      ...rows.map(([p, what, shown]) => '| `' + (shown || p) + '` | ' + what + ' |'),
      '',
      problems.length ? '## Not downloaded\n\n' + problems.slice(0, 25).map((p) => '- `' + p.url + '`: ' + p.reason).join('\n') + (problems.length > 25 ? '\n- … ' + (problems.length - 25) + ' more' + (has('_devforge/report.json') ? ' in `_devforge/report.json`' : '') : '') + '\n' : '',
      '## What cannot be here',
      '',
      'Server-side code and databases, private APIs, credentials, content the page never requested, and original sources when no source map is published. Files that load only after a user action are included only if the page had already requested them.',
      '',
      'Use this only for sites you are allowed to copy. The snapshot can contain personal data visible in your session.',
      '',
    ].join('\n');
  };
  const overview = (change) => {
    const paths = (change ? change.files : [...extra, ...files]).map((f) => f.path);
    return DFElementDoc.pageReadme({
      facts,
      manifest: { items: kindsOf(tally(change).resources).map(([k, n]) => ({ item: k + ' files', status: 'saved', files: n })).concat(problems.length ? [{ item: 'Files that failed', status: 'failed', files: problems.length, problems: problems.slice(0, 10).map((p) => p.url + ': ' + p.reason) }] : []) },
      files: [
        { path: 'index.html', note: 'The rendered page.' },
        { path: 'site/', note: 'All downloaded files.' },
        { path: 'inline/', note: 'Inline scripts and styles.' },
        { path: 'data/page.json', note: 'Metadata, headings, forms, links.' },
      ].filter((x) => paths.some((p) => p.startsWith(x.path))),
      created: generatedAt,
      tool: 'DevForge ' + chrome.runtime.getManifest().version,
      pageUrl,
    });
  };
  // These describe the ZIP, so the Secrets check has them written again when it changes what is in it.
  const described = [['_devforge/report.json', reportJson], ['README.md', readme]];
  if (facts) described.push(['docs/OVERVIEW.md', overview]);
  for (const [path] of described) extra.push({ path, data: '' });
  for (const [path, write] of described) Object.assign(extra.find((f) => f.path === path), { data: enc.encode(write()), redo: write });
  return { files: [...extra, ...files], report, tally };
}

registerTab('site', 'Site', async (v) => {
  const out = h('div'),
    prog = h('div');
  const O = {
    images: true,
    fonts: true,
    media: false,
    other: false,
    thirdParty: true,
    sourceMaps: true,
    keepScripts: true,
    originalHtml: true,
    api: true,
    late: false,
  };
  const optRow = h(
    'div',
    { class: 'row' },
    [
      ['images', 'images'],
      ['fonts', 'fonts'],
      ['media', 'audio/video (large)'],
      ['other', 'unknown types'],
      ['thirdParty', 'third-party hosts'],
      ['sourceMaps', 'extract source maps'],
      ['keepScripts', 'keep scripts in snapshot'],
      ['originalHtml', 'original HTML'],
      ['api', 'captured API responses'],
      ['late', 'resources that load after the page (watch first in Export)'],
    ].map(([k, l]) =>
      h(
        'label',
        null,
        h('input', {
          type: 'checkbox',
          checked: O[k],
          on: { change: (e) => (O[k] = e.target.checked) },
        }),
        ' ' + l
      )
    )
  );
  const draw = () => {
    clear(out);
    const s = siteS.scan;
    if (!s) return;
    if (s.of !== pageKey()) {
      out.append(h('div', { class: 'sev-info' }, 'The page changed after the last scan. Download scans it again first.'));
      return;
    }
    const byKind = {};
    s.resources.forEach((r) => {
      const k = (byKind[r.kind] = byKind[r.kind] || { n: 0, third: 0 });
      k.n++;
      if (r.third) k.third++;
    });
    out.append(
      h(
        'div',
        { class: 'sev-info' },
        `${plural(s.resources.length, 'resource URL')} discovered (DOM + readable CSS + Performance entries), ${plural(s.inlineScripts.length, 'inline script')}, ${plural(s.inlineStyles.length, 'inline style block')}. Observed, not exhaustive: lazy-loaded files not yet requested are not listed.`
      ),
      table(
        ['Kind', 'URLs', 'Third-party'],
        Object.entries(byKind)
          .sort((a, b) => b[1].n - a[1].n)
          .map(([k, x]) => [k, x.n, x.third])
      ),
      s.unreadableSheets.length
        ? h(
            'div',
            { class: 'sev-warn' },
            plural(s.unreadableSheets.length, 'cross-origin stylesheet') + ' with rules that cannot be read. They are still downloaded as files, which also shows their @imports and fonts.'
          )
        : '',
      s.tech.length
        ? h(
            'div',
            null,
            h('h2', null, 'Technologies ', tagEl('inferred')),
            table(
              ['Name', 'Evidence'],
              s.tech.map((t) => [t.name, t.evidence])
            )
          )
        : '',
      s.captured.length
        ? h(
            'div',
            { class: 'sev-info' },
            plural(s.captured.length, 'API response') + ' from Network capture can be included (nothing is requested again).'
          )
        : h(
            'div',
            { class: 'sev-info' },
            'Turn on Network capture and reload the page to include the API responses it receives.'
          )
    );
  };
  v.append(
    h(
      'div',
      { class: 'card sev-warn' },
      'Finds every file this page uses and downloads it from where it came from. It cannot see server-side code. Where a site publishes source maps, original unminified sources are recovered. Use only on sites you are allowed to copy; the snapshot contains whatever you can see in your session.'
    ),
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        {
          class: 'primary',
          on: {
            click: async () => {
              clear(out).append(loading('Scanning page'));
              try {
                await scanSite();
                draw();
              } catch (e) {
                clear(out).append(h('div', { class: 'card sev-error' }, e.message));
              }
            },
          },
        },
        'Scan this page'
      ),
      h('span', { class: 'sev-info' }, 'Step 1')
    ),
    section(
      'Options',
      optRow,
      h(
        'div',
        { class: 'sev-info' },
        'Limits: 1500 files, 25 MB per file, 150 MB total. Cross-origin files need site permission (asked once, for the hosts involved). Private/loopback addresses the page is not itself on are never fetched.'
      )
    ),
    h(
      'div',
      { class: 'row' },
      h(
        'button',
        {
          class: 'primary',
          id: 'site-go',
          on: {
            click: async (e) => {
              if (siteS.running) return;
              try {
                let scan = siteS.scan;
                // A page still loading can bring more files, or be another page.
                if (!scan || scan.of !== pageKey() || !docOrigin.has(DF.state.tabId) || navPending.has(DF.state.tabId)) {
                  clear(out).append(loading('Scanning page'));
                  scan = await scanSite().finally(draw);
                }
                const hosts = scan.resources
                  .filter((r) => O.thirdParty || !r.third)
                  .map((r) => r.url);
                const perm = await ensureOrigins(
                  hosts.filter((u) => new URL(u).origin !== new URL(scan.page).origin)
                );
                siteS.running = true;
                siteS.cancel = false;
                e.target.disabled = true;
                $('#site-cancel').disabled = false;
                const bar = h('div', { class: 'bar' }, h('i', { style: { width: '0%' } })),
                  line = h('div', { class: 'mono sev-info' }, ''),
                  stat = h('div', null, '');
                clear(prog).append(stat, bar, line);
                let last = 0;
                const ui = {
                  st: { done: 0, total: 0, bytes: 0, current: '' },
                  update(p) {
                    Object.assign(this.st, p);
                    const n = Date.now();
                    if (n - last < 120) return;
                    last = n;
                    stat.textContent = `${this.st.done} / ${this.st.total} files · ${fmtBytes(this.st.bytes)}`;
                    bar.firstChild.style.width =
                      (this.st.total ? Math.min(100, (this.st.done / this.st.total) * 100) : 0) +
                      '%';
                    line.textContent = this.st.current.slice(0, 120);
                  },
                };
                const res = await runSiteDownload(scan, O, ui);
                const safe = await guardFiles(res.files);
                if (!safe) {
                  clear(prog);
                  return;
                }
                const zip = await DFZip.buildAsync(safe);
                download(
                  'site-' + slug(scan.host) + '-' + stamp() + '.zip',
                  zip,
                  'application/zip'
                );
                const left = leftOut(res.files, safe),
                  now = res.tally({ left: left.map((f) => f.path), files: safe }).summary,
                  c = now.counts,
                  fails = res.report.filter((r) => r.status === 'failed'),
                  skips = res.report.filter((r) => r.status === 'skipped');
                clear(prog).append(
                  h(
                    'div',
                    { class: c.failed ? 'sev-warn' : 'sev-ok' },
                    `${now.cancelled ? 'Cancelled, so the download is partial. ' : ''}Saved ${plural(c.saved, 'file')} (${fmtBytes(now.totalBytes)}), ${plural(c.mapFiles, 'original source file')} from source maps, ${c.failed} failed, ${c.skipped} skipped${left.length ? `, ${left.length} left out by the Secrets check` : ''}. ZIP: ${plural(safe.length, 'entry', 'entries')}.`
                  ),
                  perm.denied.length
                    ? h(
                        'div',
                        { class: 'sev-warn' },
                        'Site permission not granted for: ' +
                          perm.denied.join(', ') +
                          ' - those hosts will show as failed.'
                      )
                    : '',
                  now.capsHit
                    ? h(
                        'div',
                        { class: 'sev-warn' },
                        'A size/count cap was reached; see report.json.'
                      )
                    : '',
                  fails.length
                    ? h(
                        'details',
                        { open: true },
                        h('summary', null, fails.length + ' failed'),
                        table(
                          ['URL', 'Reason'],
                          fails.slice(0, 100).map((f) => [mono(f.url.slice(0, 100)), f.reason])
                        )
                      )
                    : '',
                  skips.length
                    ? h(
                        'details',
                        null,
                        h('summary', null, skips.length + ' skipped'),
                        table(
                          ['URL', 'Reason'],
                          skips.slice(0, 100).map((f) => [mono(f.url.slice(0, 100)), f.reason])
                        )
                      )
                    : ''
                );
              } catch (err) {
                clear(prog).append(h('div', { class: 'card sev-error' }, err.message));
                status(err.message, 'err');
              } finally {
                siteS.running = false;
                e.target.disabled = false;
                const cb = $('#site-cancel');
                if (cb) cb.disabled = true;
              }
            },
          },
        },
        '⬇ Download all site code (ZIP)'
      ),
      h(
        'button',
        {
          id: 'site-cancel',
          disabled: true,
          class: 'danger',
          on: {
            click: () => {
              siteS.cancel = true;
              toast('Cancelling after in-flight files finish…');
            },
          },
        },
        'Cancel'
      ),
      h('span', { class: 'sev-info' }, 'Step 2')
    ),
    prog,
    out,
    siteMirrorSection(),
    siteBundleSection()
  );
  draw();
  onPage(draw);
});

// Bundle analysis: a Site ZIP read in the panel. For each script with a source map, the bytes of the
// script are split between the original files the map names. Sizes are estimates from the mapping.
function siteBundleSection() {
  const input = h('input', { type: 'file', accept: '.zip', id: 'site-bundle-zip', 'aria-label': 'Site ZIP' });
  const out = h('div', { id: 'site-bundle-out' });
  return section(
    'Bundle analysis',
    h(
      'div',
      { class: 'sev-info' },
      'Pick a ZIP from Download all site code. For each script that has a source map, the script is split between the original files named in the map. Sizes are estimates from the mapping. Nothing is uploaded.'
    ),
    h(
      'div',
      { class: 'row' },
      h('label', null, 'Site ZIP ', input),
      h('button', { id: 'site-bundle-run', class: 'primary', on: { click: () => analyseSiteBundles(input, out) } }, 'Analyse')
    ),
    out
  );
}

// The path inside the ZIP that a map reference names. Addresses with a scheme are not followed.
function siteBundleRef(scriptPath, ref) {
  if (/^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith('//')) return null;
  const clean = ref.split(/[?#]/)[0];
  const parts = clean.startsWith('/') ? [] : scriptPath.split('/').slice(0, -1);
  for (const seg of clean.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  try {
    return decodeURIComponent(parts.join('/'));
  } catch (_) {
    return null;
  }
}

async function analyseSiteBundles(input, out) {
  clear(out);
  const file = input.files[0];
  if (!file) {
    out.append(h('div', { class: 'card sev-error' }, 'Choose a Site ZIP first.'));
    return;
  }
  try {
    const res = await busy('Reading the bundles', async () => {
      const zip = await DFZip.read(file);
      const byPath = new Map(zip.files.map((f) => [f.path, f.data]));
      const dec = new TextDecoder('utf-8');
      const results = [];
      const notes = [];
      for (const f of zip.files.filter((x) => /\.m?js$/i.test(x.path))) {
        const code = dec.decode(f.data);
        const ref = DFSite.sourceMapUrlOf(code);
        let mapText = null;
        let mapName = null;
        if (ref) {
          if (/^data:/i.test(ref)) mapText = DFSite.inlineMapText(ref);
          else mapName = siteBundleRef(f.path, ref);
        } else if (byPath.has(f.path + '.map')) {
          mapName = f.path + '.map';
        }
        if (!mapText && mapName && byPath.has(mapName)) mapText = dec.decode(byPath.get(mapName));
        if (!mapText) continue;
        try {
          results.push(DFSourceMap.analyse(f.path, code, DFSourceMap.parseMap(mapText)));
        } catch (e) {
          notes.push({ script: f.path, note: e.message });
        }
      }
      return { results, notes };
    });
    const modules = DFSourceMap.modulesOf(res.results);
    const dups = DFSourceMap.duplicates(modules);
    const total = res.results.reduce((n, r) => n + r.total, 0);
    const withText = res.results.reduce((n, r) => n + r.sourcesWithContent, 0);
    const files = res.results.reduce((n, r) => n + r.sourceCount, 0);
    const summary = {
      scripts: res.results.length,
      originalFiles: files,
      filesWithText: withText,
      bytes: total,
      notes: res.notes,
      modules: modules.slice(0, 200),
      duplicates: dups,
    };
    if (!res.results.length) {
      out.append(h('div', { class: 'card' }, 'No script in this ZIP has a source map that is also in the ZIP. Source maps are the .map files next to the scripts, or inline maps.'));
      return;
    }
    const share = (b) => (total ? ((b / total) * 100).toFixed(1) + '%' : '0%');
    const stampNow = stamp();
    // A part that does not apply is null and is left out: append() would write it as the text "null".
    const parts = [
      h('div', { class: 'card' },
        h('b', null, res.results.length + ' script' + (res.results.length === 1 ? '' : 's') + ' with a source map. '),
        h('span', { class: 'sev-info' }, files + ' original files, ' + total + ' bytes of script.'),
        withText === 0
          ? h('div', { class: 'sev-info' }, 'None of these source maps includes the original source text. The file names and sizes come from the map alone.')
          : h('div', { class: 'sev-info' }, withText + ' of the original files have their source text in the map.')
      ),
      table(
        ['Original file', 'Bytes', 'Share'],
        modules.slice(0, 50).map((m) => [m.path.slice(0, 120), String(m.bytes), share(m.bytes)])
      ),
      modules.length > 50 ? h('div', { class: 'sev-info' }, 'Showing the 50 largest of ' + modules.length + ' files. The save has all of them.') : null,
      dups.length
        ? table(
            ['Package in more than one folder', 'Copies', 'Bytes'],
            dups.slice(0, 30).map((d) => [d.name, String(d.copies), String(d.bytes)])
          )
        : h('div', { class: 'sev-info' }, 'No package appears in more than one folder.'),
      res.notes.length ? h('div', { class: 'sev-info' }, res.notes.map((n) => n.script + ': ' + n.note).join('. ')) : null,
      h('div', { class: 'row' }, h('button', { on: { click: () => saveGuarded('bundles-' + stampNow + '.json', JSON.stringify(summary, null, 2) + '\n', 'application/json') } }, icon('download', 13), ' Save JSON')),
    ];
    out.append(...parts.filter(Boolean));
  } catch (e) {
    out.append(h('div', { class: 'card sev-error' }, e.message));
    status(e.message, 'err');
  }
}

