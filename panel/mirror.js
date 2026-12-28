// Site tab, "Mirror this site": copies up to 50 pages of the site the open tab is on, with the files
// they use, into one ZIP. Only pages with the same scheme, host and port are followed, one page at a
// time with a pause between them, and robots.txt is respected. Pages are read as the server sends
// them, through the open tab (so a site you are logged in to gives your view of it); nothing on them
// runs here. With "Let each page's scripts run first", each page is also loaded in a background tab and
// copied as it looks after its scripts ran, for sites that build their pages in the browser. The rules
// are in lib/mirror.js.
const MIRROR = {
  running: false,
  cancel: false,
  delay: DFMirror.LIMITS.delay,
  pageTimeout: DFMirror.LIMITS.pageTimeout,
  totalTime: DFMirror.LIMITS.totalTime,
  pages: DFMirror.LIMITS.defaultPages,
  allowed: false,
  render: false,
  tab: 0, // the background tab while pages are rendered
  settle: 8000, // longest wait for a page's scripts to stop changing it
};

// The background tab for "Let each page's scripts run first". It opens next to the open tab without
// taking focus, and is closed when the mirror ends, however it ends.
async function mirrorTabOpen() {
  const t = await activeTab();
  const made = await chrome.tabs.create({ url: 'about:blank', active: false, windowId: t.windowId, index: t.index + 1 });
  return made.id;
}
// Under load Chrome can drop the first address sent to a tab it has just made: the tab stays "unloaded"
// with no address and never loads. So every retryMs a tab that is not loading and still has no web
// address is sent it again.
function mirrorTabLoad(tabId, url, timeoutMs, retryMs = 1000) {
  return new Promise((resolve, reject) => {
    let done = false;
    let timer = 0;
    let retry = 0;
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(retry);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      if (err) reject(err);
      else resolve();
    };
    const onUpdated = (id, info, tab) => {
      if (id === tabId && info.status === 'complete' && tab.url && tab.url !== 'about:blank') finish();
    };
    const onRemoved = (id) => {
      if (id === tabId) finish(new Error('tab closed'));
    };
    timer = setTimeout(() => finish(new Error('timed out after ' + Math.round(timeoutMs / 1000) + ' s')), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.update(tabId, { url }).catch(finish);
    retry = setInterval(() => {
      chrome.tabs.get(tabId).then(
        (t) => {
          if (!done && t.status !== 'loading' && !/^https?:/.test(t.pendingUrl || t.url || '')) chrome.tabs.update(tabId, { url }).catch(() => {});
        },
        () => {}
      );
    }, retryMs);
  });
}
const inTab = async (tabId, func, args = []) => {
  const [r] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  return r ? r.result : undefined;
};
function mirrorTabClose() {
  if (MIRROR.tab) chrome.tabs.remove(MIRROR.tab).catch(() => {});
  MIRROR.tab = 0;
}
// Loads one page in the background tab, waits until its scripts stop changing it (two readings in a
// row the same, at most MIRROR.settle), and returns the page as it is then, without its scripts.
async function mirrorRender(tabId, url, origin) {
  await mirrorTabLoad(tabId, url, MIRROR.pageTimeout);
  const sizeNow = () => document.getElementsByTagName('*').length + ':' + (document.body ? document.body.textContent.length : 0);
  let last = '';
  let same = 0;
  const end = Date.now() + MIRROR.settle;
  while (Date.now() < end && same < 2) {
    await sleep(400);
    const now = await inTab(tabId, sizeNow);
    same = now === last ? same + 1 : 0;
    last = now;
  }
  const at = await inTab(tabId, () => location.href);
  if (!at || new URL(at).origin !== origin) throw new Error('the page moved to ' + String(at).slice(0, 80));
  await chrome.scripting.executeScript({ target: { tabId }, files: AGENT_FILES });
  const r = await inTab(tabId, invokeAgent, ['fullDom', [false], AGENT_VERSION]);
  if (!r || !r.ok) throw new Error((r && r.e) || 'the page agent did not answer');
  return { html: r.v, url: at };
}

// One request through the open tab, with a time limit on this side too: if the tab is closed or
// moves on, the call may never answer.
async function mirrorFetch(url, maxBytes) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('the tab did not answer within ' + Math.round((MIRROR.pageTimeout + 3000) / 1000) + ' s')), MIRROR.pageTimeout + 3000);
  });
  try {
    return await Promise.race([call('fetchInPage', url, maxBytes, MIRROR.pageTimeout), late]);
  } finally {
    clearTimeout(timer);
  }
}

function mirrorText(bytes, type) {
  const m = /charset\s*=\s*["']?([\w-]+)/i.exec(type || '');
  try {
    return new TextDecoder(m ? m[1] : 'utf-8').decode(bytes);
  } catch (_) {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

// The links and the files of one page, read from its HTML without running anything.
function mirrorRead(html, url, origin) {
  // Handler attributes are renamed first: nothing here reads them, and the browser would report each
  // one as a blocked inline script.
  const trusted = DFTrusted.html(DFBuildTree.muteHandlers(html));
  const doc = new DOMParser().parseFromString(trusted, 'text/html');
  let base = url;
  const b = doc.querySelector('base[href]');
  if (b) {
    try {
      base = new URL(b.getAttribute('href'), url).href;
    } catch (_) {
      /* a broken <base> is ignored, as the browser does */
    }
  }
  const links = new Set();
  doc.querySelectorAll('a[href], area[href]').forEach((a) => {
    const l = DFMirror.pageLink(a.getAttribute('href'), base, origin);
    if (l) links.add(l);
  });
  const files = new Set();
  const add = (v) => {
    const f = DFMirror.sameSiteFile(v, base, origin);
    if (f) files.add(f);
  };
  doc.querySelectorAll('link[href]').forEach((l) => {
    if (/\b(stylesheet|icon|apple-touch-icon|preload|modulepreload|manifest)\b/i.test(l.getAttribute('rel') || '')) add(l.getAttribute('href'));
  });
  doc.querySelectorAll('script[src], img[src], source[src], audio[src], video[src], input[type=image][src], embed[src]').forEach((el) => add(el.getAttribute('src')));
  doc.querySelectorAll('video[poster]').forEach((el) => add(el.getAttribute('poster')));
  doc.querySelectorAll('img[srcset], source[srcset]').forEach((el) =>
    DFSite.srcsetList(el.getAttribute('srcset')).forEach((c) => add(c.url))
  );
  doc.querySelectorAll('style').forEach((s) => DFSite.discoverCssUrls(s.textContent, base).forEach(add));
  doc.querySelectorAll('[style]').forEach((el) => {
    const st = el.getAttribute('style');
    if (st.includes('url(')) DFSite.discoverCssUrls(st, base).forEach(add);
  });
  const title = (doc.querySelector('title') && doc.querySelector('title').textContent.trim().slice(0, 200)) || '';
  return { links, files, base, title };
}

async function runMirror(startUrl, maxPages, ui) {
  const L = DFMirror.LIMITS;
  const start = DFMirror.startOf(startUrl);
  if (start.error) throw new Error(start.error);
  const began = Date.now();
  const used = new Map();
  const okMap = new Map();
  const pages = [];
  const report = [];
  const fileQueue = [];
  const seenFiles = new Set();
  const counts = { pages: 0, files: 0, failed: 0, skipped: 0, robots: 0, linksLeft: 0, rendered: 0, unrendered: 0 };
  let total = 0;
  let asked = 0; // page requests made, for the pause between them
  let stopped = '';
  const late = () => Date.now() - began > MIRROR.totalTime;
  const note = (url, kind, status, reason) => {
    if (report.length < 5000) report.push({ url, kind, status, reason });
  };

  // robots.txt first. A missing file means no rules.
  let rules = null;
  try {
    const r = await mirrorFetch(start.origin + '/robots.txt', 512 * 1024);
    if (r.ok) rules = DFMirror.robotsRules(mirrorText(b64ToBytes(r.b64), r.type));
  } catch (_) {
    /* no robots.txt, or it could not be read: no rules */
  }
  if (!DFMirror.robotsAllows(rules, start.url)) throw new Error("This site's robots.txt asks crawlers not to read this page, so nothing was copied.");
  const delay = DFMirror.delayFor(rules, MIRROR.delay);

  // Pages, one at a time.
  const queue = [start.url];
  const seen = new Set(queue);
  const aliases = new Map(); // an address that redirected to a page already copied
  while (queue.length && pages.length < maxPages) {
    if (MIRROR.cancel) {
      stopped = 'cancelled';
      break;
    }
    if (late()) {
      stopped = 'time';
      break;
    }
    const url = queue.shift();
    if (asked++ > 0) await sleep(delay);
    if (MIRROR.cancel) {
      stopped = 'cancelled';
      break;
    }
    ui.update({ page: pages.length + 1, max: maxPages, current: url });
    let r;
    try {
      r = await mirrorFetch(url, L.pageBytes);
    } catch (e) {
      if (/not same-origin/.test(e.message)) throw new Error('The tab left the site, so the mirror stopped. Open a page of the site again and start over.');
      counts.failed++;
      note(url, 'page', 'failed', e.message);
      continue;
    }
    if (!r.ok) {
      counts.failed++;
      note(url, 'page', 'failed', 'HTTP ' + r.status);
      continue;
    }
    const finalUrl = DFMirror.pageLink(r.url || url, start.origin, start.origin) || url;
    if (finalUrl !== url) {
      if (seen.has(finalUrl) || pages.some((p) => p.url === finalUrl)) {
        aliases.set(url, finalUrl);
        note(url, 'page', 'skipped', 'redirects to ' + finalUrl + ', copied once');
        counts.skipped++;
        continue;
      }
      seen.add(finalUrl);
    }
    if (!/^(text\/html|application\/xhtml\+xml)\b/i.test(r.type || '')) {
      counts.skipped++;
      note(url, 'page', 'skipped', 'not an HTML page (' + (r.type || 'no type') + ')');
      continue;
    }
    let html = mirrorText(b64ToBytes(r.b64), r.type);
    let why = '';
    if (MIRROR.render) {
      // The server said it is a page; now let its scripts build it. If that fails, the page is kept
      // as the server sent it, and the report says why.
      try {
        if (!MIRROR.tab) MIRROR.tab = await mirrorTabOpen();
        html = (await mirrorRender(MIRROR.tab, finalUrl, start.origin)).html;
        counts.rendered++;
      } catch (e) {
        if (/tab closed|No tab with id/.test(e.message)) throw new Error('The background tab was closed, so the mirror stopped. Start it again to copy the site.');
        counts.unrendered++;
        why = 'copied as the server sent it: ' + e.message;
      }
    }
    const bytes = new TextEncoder().encode(html);
    if (total + bytes.length > L.totalBytes) {
      stopped = 'size';
      break;
    }
    total += bytes.length;
    const got = mirrorRead(html, finalUrl, start.origin);
    const path = DFSite.urlToPath(DFMirror.pageFileUrl(finalUrl), used);
    pages.push({ url: finalUrl, path, html, bytes: bytes.length, base: got.base, title: got.title });
    okMap.set(finalUrl, path);
    if (finalUrl !== url) aliases.set(url, finalUrl);
    counts.pages++;
    note(finalUrl, 'page', 'saved', why);
    for (const l of got.links) {
      if (seen.has(l)) continue;
      seen.add(l);
      if (!DFMirror.robotsAllows(rules, l)) {
        counts.robots++;
        note(l, 'page', 'skipped', 'robots.txt asks crawlers not to read it');
        continue;
      }
      if (queue.length >= L.queue) {
        counts.linksLeft++;
        continue;
      }
      queue.push(l);
    }
    for (const f of got.files)
      if (!seenFiles.has(f) && !okMap.has(f)) {
        seenFiles.add(f);
        fileQueue.push(f);
      }
    ui.update({ pages: counts.pages, bytes: total });
  }
  counts.linksLeft += queue.length;
  mirrorTabClose();
  for (const [from, to] of aliases) if (okMap.has(to)) okMap.set(from, okMap.get(to));

  // The files those pages use, two at a time. Stylesheets can name more files (fonts, images).
  const files = [];
  const css = [];
  const inline = new Map();
  let next = 0;
  const worker = async () => {
    while (next < fileQueue.length && !stopped) {
      if (MIRROR.cancel) {
        stopped = 'cancelled';
        return;
      }
      if (late()) {
        stopped = 'time';
        return;
      }
      const url = fileQueue[next++];
      if (files.length >= L.files) {
        counts.skipped++;
        note(url, 'file', 'skipped', 'file-count limit (' + L.files + ')');
        continue;
      }
      ui.update({ current: url });
      let r;
      try {
        r = await mirrorFetch(url, L.fileBytes);
      } catch (e) {
        counts.failed++;
        note(url, 'file', 'failed', e.message);
        continue;
      }
      if (!r.ok) {
        counts.failed++;
        note(url, 'file', 'failed', 'HTTP ' + r.status);
        continue;
      }
      const bytes = b64ToBytes(r.b64);
      if (total + bytes.length > L.totalBytes) {
        counts.skipped++;
        note(url, 'file', 'skipped', 'total size limit (' + fmtBytes(L.totalBytes) + ')');
        continue;
      }
      total += bytes.length;
      const path = DFSite.urlToPath(DFMirror.fileUrlFor(url, r.type), used);
      okMap.set(url, path);
      const entry = { path, data: bytes, bytes: bytes.length };
      files.push(entry);
      counts.files++;
      note(url, 'file', 'saved', '');
      const mime = DFMirror.inlineType(r.type, bytes.length);
      if (mime) inline.set(url, 'data:' + mime + ';base64,' + r.b64);
      if (/\btext\/css\b/i.test(r.type) || /\.css$/i.test(new URL(url).pathname)) {
        const text = mirrorText(bytes, r.type);
        css.push({ url, path, text, entry });
        for (const u of DFSite.discoverCssUrls(text, url)) {
          const f = DFMirror.sameSiteFile(u, url, start.origin);
          if (f && !seenFiles.has(f)) {
            seenFiles.add(f);
            fileQueue.push(f);
          }
        }
      }
      ui.update({ files: counts.files, bytes: total });
    }
  };
  await Promise.all([worker(), worker()]);

  // Point pages and stylesheets at the copies. Links to pages that were not copied, and files that
  // were not, get their full live address so they still work from disk.
  const enc = new TextEncoder();
  const out = [];
  for (const p of pages) out.push({ path: p.path, data: enc.encode(DFSite.rewriteHtml(p.html, p.base, p.path, okMap, { pageLinks: true, absolute: true, css: (t) => DFMirror.inlineCss(t, p.base, (u) => inline.get(u)) }).html) });
  for (const c of css) c.entry.data = enc.encode(DFSite.rewriteCss(DFMirror.inlineCss(c.text, c.url, (u) => inline.get(u)), c.url, c.path, okMap));
  const generatedAt = new Date().toISOString();
  // What is in the ZIP after the Secrets check: left are the paths it took out, now the files as they are.
  const tally = ({ left = [], files: now = [] } = {}) => {
    const gone = new Set(left);
    const grew = resized([...out, ...files], now);
    const inZip = (list) => list.filter((f) => !gone.has(f.path));
    const at = (url) => okMap.get(url);
    const bytes = (list) => list.reduce((n, f) => n + (gone.has(f.path) ? f.bytes : -(grew.get(f.path) || 0)), 0);
    return {
      pages: inZip(pages),
      items: report.map((r) => (r.status === 'saved' && gone.has(at(r.url)) ? { ...r, status: 'left out', reason: DFExportGuard.GONE } : r)),
      counts: { ...counts, pages: inZip(pages).length, files: inZip(files).length, ...(left.length ? { leftOut: left.length } : {}) },
      totalBytes: total - bytes(pages) - bytes(files),
    };
  };
  const summary = {
    generatedAt,
    start: start.url,
    pagesAsked: maxPages,
    stopped: stopped || null,
    robotsTxt: rules ? { disallow: rules.disallow.length, allow: rules.allow.length, crawlDelay: rules.delay } : null,
    delayMs: delay,
    scriptsRan: MIRROR.render,
  };
  const stopWords = { cancelled: 'It was cancelled, so the copy is partial.', time: 'It stopped at the 15-minute limit, so the copy is partial.', size: 'It stopped at the 150 MB limit, so the copy is partial.' };
  const readme = ({ counts, totalBytes }) => [
    '# Copy of ' + start.url,
    '',
    'Made with DevForge on ' + summary.generatedAt + '. ' + (stopped ? stopWords[stopped] : ''),
    '',
    plural(counts.pages, 'page') + ' and ' + plural(counts.files, 'file') + ', ' + fmtBytes(totalBytes) + ' in all. ' + counts.failed + ' could not be read and ' + (counts.skipped + counts.robots) + ' were skipped' + (counts.robots ? ' (' + counts.robots + ' because robots.txt asks crawlers not to read them)' : '') + '. ' + (counts.linksLeft ? plural(counts.linksLeft, 'more link') + ' to pages of the site were not followed (page limit).' : ''),
    '',
    'Open `index.html` for the list of pages. Each page is saved as the server sent it, with links to the other copied pages and files pointed at the copies. Links to anything else point at the live site.',
    '',
    '| Path | What it is |',
    '| --- | --- |',
    '| `index.html` | The list of copied pages. |',
    '| `site/<host>/…` | The pages and files, laid out like their addresses. A page address without an ending gets `.html`, and a file whose ending does not match its type gets the right one (`load.php` sent as CSS becomes `load.php.css`), so the copy opens from disk. Small SVG images and fonts are also written into the stylesheets that use them. |',
    '| `_devforge/report.json` | Every page and file with its result (saved, failed or skipped) and why. |',
    '',
    'Pages were requested one at a time, ' + delay / 1000 + ' s apart, through your open tab, so they show what you can see there. ' +
      (MIRROR.render
        ? 'Each page was then loaded in a background tab and copied as it looked after its scripts ran, with the scripts taken out, so a copy does not change when opened. ' + (counts.unrendered ? plural(counts.unrendered, 'page was', 'pages were') + ' copied as the server sent them instead; the report says why.' : '')
        : 'Scripts on the pages are kept, so opening a copy may contact the live site. Pages that a script builds after loading are copied as the server sent them.'),
    '',
    'Use this only for sites you own or may copy.',
    '',
  ].join('\n');
  const indexOf = (t) => DFMirror.indexHtml(start.url, t.pages);
  const reportOf = (t, c) => JSON.stringify({ summary: { ...summary, counts: t.counts, totalBytes: t.totalBytes, ...(c ? { secretsCheck: DFExportGuard.summary(c) } : {}) }, items: t.items }, null, 2) + '\n';
  for (const [path, write] of [['index.html', indexOf], ['README.md', readme], ['_devforge/report.json', reportOf]])
    out.push({ path, data: enc.encode(write(tally())), redo: (c) => write(tally(c), c) });
  return { files: [...out, ...files], summary, report, tally };
}

function siteMirrorSection() {
  const prog = h('div', { id: 'mirror-progress' });
  const res = h('div', { id: 'mirror-out' });
  const go = h('button', { id: 'mirror-go', class: 'primary', disabled: !MIRROR.allowed || MIRROR.running, on: { click: () => startMirror() } }, 'Mirror this site (ZIP)');
  const stop = h(
    'button',
    {
      id: 'mirror-cancel',
      class: 'danger',
      disabled: !MIRROR.running,
      on: {
        click: () => {
          MIRROR.cancel = true;
          stop.disabled = true;
          toast('Stopping after the current request…');
        },
      },
    },
    'Cancel'
  );
  const count = h('input', {
    id: 'mirror-pages',
    type: 'number',
    min: '1',
    max: String(DFMirror.LIMITS.pages),
    value: String(MIRROR.pages),
    'aria-label': 'Pages to copy, at most ' + DFMirror.LIMITS.pages,
    on: { change: (e) => (MIRROR.pages = e.target.value = DFMirror.clampPages(e.target.value)) },
  });
  const ok = h('input', {
    id: 'mirror-allowed',
    type: 'checkbox',
    checked: MIRROR.allowed,
    on: {
      change: (e) => {
        MIRROR.allowed = e.target.checked;
        go.disabled = !MIRROR.allowed || MIRROR.running;
      },
    },
  });

  const render = h('input', {
    id: 'mirror-render',
    type: 'checkbox',
    checked: MIRROR.render,
    on: { change: (e) => (MIRROR.render = e.target.checked) },
  });

  async function startMirror() {
    if (MIRROR.running || !MIRROR.allowed) return;
    if (siteS.running) return status('Wait for the site download to finish first.', 'err');
    const tab = await activeTab();
    const start = DFMirror.startOf(tab && tab.url);
    if (start.error) return status(start.error, 'err');
    MIRROR.running = siteS.running = true;
    MIRROR.cancel = false;
    go.disabled = true;
    stop.disabled = false;
    const max = DFMirror.clampPages(MIRROR.pages);
    const stat = h('div', null, '');
    const bar = h('div', { class: 'bar' }, h('i', { style: { width: '0%' } }));
    const line = h('div', { class: 'mono sev-info' }, '');
    clear(prog).append(stat, bar, line);
    clear(res);
    const st = { page: 0, pages: 0, max, files: 0, bytes: 0, current: '' };
    const ui = {
      update(p) {
        Object.assign(st, p);
        stat.textContent = 'Page ' + Math.min(st.page, max) + ' of at most ' + max + ' · ' + plural(st.pages, 'page') + ' and ' + plural(st.files, 'file') + ' copied · ' + fmtBytes(st.bytes);
        bar.firstChild.style.width = Math.min(100, (st.pages / max) * 100) + '%';
        line.textContent = String(st.current).slice(0, 120);
      },
    };
    try {
      await ensureAgent();
      const r = await runMirror(start.url, max, ui);
      const safe = await guardFiles(r.files);
      if (!safe) {
        clear(prog);
        status('The mirror was not saved.', 'err');
        return;
      }
      const zip = await DFZip.buildAsync(safe);
      download('mirror-' + slug(new URL(start.url).host) + '-' + stamp() + '.zip', zip, 'application/zip');
      const now = r.tally({ left: leftOut(r.files, safe).map((f) => f.path), files: safe });
      const c = now.counts;
      const msg =
        (r.summary.stopped === 'cancelled' ? 'Cancelled. ' : '') +
        'Copied ' +
        plural(c.pages, 'page') +
        ' and ' +
        plural(c.files, 'file') +
        ' (' +
        fmtBytes(now.totalBytes) +
        ')' +
        (c.failed ? ', ' + c.failed + ' could not be read' : '') +
        (c.robots ? ', ' + c.robots + ' left out because of robots.txt' : '') +
        (c.unrendered ? ', ' + c.unrendered + ' copied without running scripts' : '') +
        '.' +
        leftNote(r.files, safe);
      clear(prog);
      status(msg, c.pages ? 'ok' : 'err');
      const bad = r.report.filter((x) => x.status !== 'saved');
      res.append(
        h('div', { class: c.failed ? 'sev-warn' : 'sev-ok', id: 'mirror-summary' }, msg),
        bad.length
          ? h(
              'details',
              null,
              h('summary', null, plural(bad.length, 'address', 'addresses') + ' not copied'),
              table(
                ['Address', 'Why'],
                bad.slice(0, 100).map((x) => [mono(x.url.slice(0, 100)), x.status + ': ' + x.reason])
              )
            )
          : ''
      );
    } catch (e) {
      clear(prog);
      status(e.message, 'err');
    } finally {
      mirrorTabClose();
      MIRROR.running = siteS.running = false;
      go.disabled = !MIRROR.allowed;
      stop.disabled = true;
    }
  }

  return section(
    'Mirror this site',
    h(
      'div',
      { class: 'sev-info' },
      'Copies pages of the site in the open tab, with their styles, scripts and images, into one ZIP. It follows links to pages with the same address start (for example https://example.com), one page a second, and skips what robots.txt asks crawlers to leave alone. Pages are copied as the server sends them.'
    ),
    h('div', { class: 'row' }, h('label', null, 'Pages (at most ' + DFMirror.LIMITS.pages + ') ', count)),
    h('div', { class: 'row' }, h('label', null, render, " Let each page's scripts run first (for sites that build their pages in the browser; opens a background tab, and each page is requested twice)")),
    h('div', { class: 'row' }, h('label', null, ok, ' I own this site, or I have permission to copy it.')),
    h('div', { class: 'row' }, go, stop),
    prog,
    res
  );
}
