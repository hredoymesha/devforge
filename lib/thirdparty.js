/*
 * Which other sites a page talks to, from the requests the Network tab already holds: per site, how
 * many requests, how much data and of what kind. It only reads that list; nothing is fetched.
 *
 * A "site" is the registrable part of the host name (cdn.example.com and www.example.com are both
 * example.com), the same rule the Site tab uses for "third-party".
 */
const DFThirdParty = (() => {
  const Site = typeof DFSite !== 'undefined' ? DFSite : require('./site.js');

  // Bytes for one request: what crossed the network, or the file size when it came from the cache.
  // Sites that do not send Timing-Allow-Origin hide both from the page; then it is unknown (null).
  function bytesOf(r) {
    if (r.transfer > 0) return r.transfer;
    if (r.size > 0) return r.size;
    return null;
  }

  function summarize(rows, pageUrl) {
    let pageSite = '';
    try {
      pageSite = Site.baseDomain(new URL(pageUrl).hostname);
    } catch (_) {
      /* no page address: every site counts as another site */
    }
    const groups = new Map();
    let skipped = 0;
    for (const r of rows || []) {
      let u;
      try {
        u = new URL(r.url);
      } catch (_) {
        skipped++;
        continue;
      }
      if (!/^(https?|wss?):$/.test(u.protocol)) {
        skipped++;
        continue;
      }
      const site = Site.baseDomain(u.hostname);
      let g = groups.get(site);
      if (!g) {
        g = { site, firstParty: site === pageSite, hosts: new Set(), requests: 0, bytes: 0, unknownSize: 0, kinds: {} };
        groups.set(site, g);
      }
      g.hosts.add(u.hostname);
      g.requests++;
      const b = bytesOf(r);
      if (b == null) g.unknownSize++;
      else g.bytes += b;
      const k = r.cat || 'other';
      g.kinds[k] = (g.kinds[k] || 0) + 1;
    }
    const all = [...groups.values()].map((g) => ({ ...g, hosts: [...g.hosts].sort() }));
    const others = all.filter((g) => !g.firstParty).sort((a, b) => b.requests - a.requests || b.bytes - a.bytes || (a.site < b.site ? -1 : 1));
    return {
      pageSite,
      own: all.find((g) => g.firstParty) || null,
      others,
      requests: all.reduce((n, g) => n + g.requests, 0),
      skipped,
    };
  }

  const KIND_NAMES = {
    js: ['script', 'scripts'],
    css: ['stylesheet', 'stylesheets'],
    img: ['image', 'images'],
    font: ['font', 'fonts'],
    api: ['data call', 'data calls'],
    doc: ['page or frame', 'pages and frames'],
    media: ['media file', 'media files'],
    ws: ['live connection', 'live connections'],
    other: ['other', 'other'],
  };
  const kindText = (kinds) =>
    Object.entries(kinds)
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => n + ' ' + (KIND_NAMES[k] ? KIND_NAMES[k][n === 1 ? 0 : 1] : k))
      .join(', ');

  return { summarize, kindText, bytesOf };
})();
if (typeof module !== 'undefined') module.exports = DFThirdParty;
