// Parts of each tab that the command palette can find and jump to. Data and a pure search, so a Node
// test can check them. `title` is the heading as the panel shows it (a heading that ends in a count,
// such as "Interception rules (0 active of 0)", is found by its start). `words` are other words people
// might type for that part. A browser test opens every entry and fails if its heading is not there,
// except entries marked `sometimes` (shown only on some pages), which give a note instead.
const DFTopics = (() => {
  const PLACES = [
    ['home', 'Start here', 'start jobs tiles'],
    ['home', 'At a glance', 'status access page'],
    ['inspect', 'DOM tree', 'elements html structure nodes'],
    ['inspect', 'Selected element', 'selector box model styles size'],
    ['network', 'Interception rules', 'block delay mock rewrite fake response'],
    ['network', 'Saved captures and compare', 'har save diff'],
    ['network', 'Other sites this page uses', 'third party domains trackers'],
    ['network', 'What can and cannot be captured', 'limits websocket'],
    ['perf', 'Largest Contentful Paint', 'lcp web vitals'],
    ['perf', 'Layout shifts (largest first)', 'cls web vitals', true],
    ['perf', 'Navigation', 'timing ttfb load'],
    ['perf', 'Main-thread blocking', 'long tasks tbt inp'],
    ['perf', 'JS heap', 'memory'],
    ['perf', 'History for this page', 'trend earlier readings'],
    ['perf', 'Frame-rate profiler', 'fps jank'],
    ['storage', 'Quota', 'disk space usage'],
    ['storage', 'IndexedDB', 'database'],
    ['storage', 'Cache Storage', 'offline caches'],
    ['storage', 'Service workers', 'sw offline'],
    ['tokens', 'Colour readability checker', 'contrast color colors'],
    ['tokens', 'How it looks with colour-vision deficiencies', 'color blindness simulate'],
    ["tokens", "Does the page's text meet WCAG?", 'contrast accessibility a11y'],
    ['export', 'Selected part', 'component element code'],
    ['export', 'Whole page', 'html css copy'],
    ['export', 'Page bundle (pick what to export)', 'zip everything'],
    ['export', 'Project export', 'react vue zip'],
    ['export', 'Screenshots', 'picture image png capture'],
    ['export', 'Before / after pixel diff', 'visual compare screenshot'],
    ['export', 'Compare two exports', 'diff'],
    ['site', 'Options', 'site zip download code'],
    ['site', 'Mirror this site', 'copy offline pages crawl'],
    ['site', 'Bundle analysis', 'javascript size source map'],
    ['security', 'Website security assessment', 'scan headers vulnerabilities'],
    ['security', 'Request limits', 'rate requests', true],
    ['security', 'Hardening helpers', 'csp sri subresource integrity'],
    ['owner', 'About Owner mode', 'passphrase key'],
    ['ai', 'Ask on this device', 'question element explain model chrome built-in'],
    ['ai', '1 · Build task', 'prompt'],
    ['ai', '2 · Review the reply', 'answer check'],
    ['build', 'Sections', 'hero footer pricing navigation contact form library'],
    ['build', 'On this page', 'added sections history'],
    ['build', 'Saved in Workspace', 'my sections'],
    ['compare', 'Page Compare', 'snapshot before after diff'],
    ['play', 'Preview (sandboxed, offline, no extension access)', 'playground run'],
    ['play', 'Console / errors', 'log playground'],
    ['auto', 'Record', 'recorder steps clicks'],
    ['auto', 'Add step', 'click type wait'],
    ['auto', 'Workflow', 'playwright cypress test run'],
    ['auto', 'Edit as JSON', 'workflow file'],
    ['settings', 'Appearance', 'theme dark light density compact start tab'],
    ['settings', 'On-device AI', 'ai engine chrome model download strictness explanation level beginner expert'],
    ['settings', 'Stored data', 'ignored invalid'],
    ['settings', 'Back up settings', 'save load file import export backup restore'],
    ['settings', 'In-panel shortcuts', 'keys keyboard'],
    ['settings', 'Permissions - why each exists', 'access'],
    ['settings', 'Site access', 'allow sites list limit'],
    ['settings', 'Sites DevForge worked on', 'log history'],
    ['settings', 'Scan history', 'security scans keep'],
    ['settings', 'Network capture size', 'body limit entries'],
    ['settings', 'Temporary data and clean-up', 'delete clear'],
    ['settings', 'Saving files', 'downloads folder'],
    ['settings', 'What websites can see of DevForge', 'detect fingerprint'],
    ['settings', 'Privacy', 'data analytics'],
    ['settings', 'What DevForge can and cannot do', 'limits'],
    ['settings', 'What the labels mean', 'severity legend'],
    ['guide', 'First 5 minutes', 'start beginner tutorial'],
    ['guide', 'Common problems', 'help trouble'],
    ['guide', 'Privacy: what stays on your computer', 'data'],
    ['guide', 'Shortcuts', 'keys keyboard'],
    ['guide', 'Glossary', 'words meaning terms'],
  ].map(([tab, title, words, sometimes]) => ({ tab, title, words, ...(sometimes ? { sometimes } : {}) }));

  // Every query word has to be found. A word at the start of a title word counts most, anywhere in
  // the title next, and in the extra words least. Equal scores keep the order they came in.
  function score(item, words) {
    const title = item.title.toLowerCase();
    const extra = (item.words || '').toLowerCase();
    let total = 0;
    for (const w of words) {
      if (new RegExp('(^|[^a-z0-9])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(title)) total += 3;
      else if (title.includes(w)) total += 2;
      else if (extra.includes(w)) total += 1;
      else return 0;
    }
    return total;
  }
  function search(query, items) {
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    return items
      .map((item, i) => ({ item, i, s: score(item, words) }))
      .filter((r) => r.s > 0)
      .sort((a, b) => b.s - a.s || a.i - b.i)
      .map((r) => r.item);
  }
  // A heading on screen matches a place when its text starts with the place's title.
  const matches = (place, text) => String(text).replace(/\s+/g, ' ').trim().startsWith(place.title);

  return { PLACES, search, matches };
})();
if (typeof module !== 'undefined') module.exports = DFTopics;
