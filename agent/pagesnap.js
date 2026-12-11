/*
 * A snapshot of the page for Page Compare: what is on it (element counts, headings, text, links,
 * images, scripts, stylesheets, meta tags), the computed styles of the main elements, and what it
 * loaded. Tokens and Core Web Vitals come from their own modules; the panel adds them.
 *
 * Only this tab's DOM is read. DevForge's own elements are left out, and every list has a limit so a
 * huge page still gives a snapshot of a sensible size.
 */
(() => {
  const DF = window.__DF;
  if (!DF || DF.pageSnapshot) return;
  const { isOwn, dom, label } = DF.kit;

  const MAX_TEXT = 2000;
  const MAX_LINKS = 600;
  const MAX_IMAGES = 300;
  const MAX_FILES = 200;
  const MAX_HEADINGS = 200;
  const MAX_STYLED = 200;
  const PER_LABEL = 3;
  const MAX_MS = 4000;

  const TEXT_TAGS = 'h1,h2,h3,h4,h5,h6,p,li,td,th,dt,dd,figcaption,blockquote,button,label,summary,caption,legend';
  const STYLED =
    'html,body,header,nav,main,footer,aside,section,article,form,h1,h2,h3,p,a,button,input,select,textarea,label,ul,ol,li,img,table,[id]';
  const PROPS = [
    'color',
    'background-color',
    'background-image',
    'font-family',
    'font-size',
    'font-weight',
    'line-height',
    'letter-spacing',
    'text-transform',
    'text-decoration-line',
    'text-align',
    'display',
    'position',
    'margin',
    'padding',
    'border-width',
    'border-style',
    'border-color',
    'border-radius',
    'box-shadow',
    'opacity',
    'gap',
    'flex-direction',
    'justify-content',
    'align-items',
    'grid-template-columns',
    'z-index',
  ];

  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
  const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => {
    try {
      return el.checkVisibility ? el.checkVisibility({ visibilityProperty: true }) : el.getClientRects().length > 0;
    } catch (_) {
      return true;
    }
  };

  function meta() {
    const pick = (sel, attr) => {
      const el = document.querySelector(sel);
      return el ? squash(dom.getAttribute(el, attr)).slice(0, 300) : '';
    };
    return {
      description: pick('meta[name="description" i]', 'content'),
      robots: pick('meta[name="robots" i]', 'content'),
      viewport: pick('meta[name="viewport" i]', 'content'),
      canonical: pick('link[rel~="canonical" i]', 'href'),
      ogTitle: pick('meta[property="og:title" i]', 'content'),
      ogImage: pick('meta[property="og:image" i]', 'content'),
      charset: document.characterSet || '',
    };
  }

  // Adds to a list only once, up to a limit; `over` counts what did not fit.
  function bounded(max) {
    const seen = new Set();
    const list = [];
    let over = 0;
    return {
      add(v) {
        if (!v || seen.has(v)) return;
        seen.add(v);
        if (list.length < max) list.push(v);
        else over++;
      },
      out: () => ({ list, over }),
    };
  }

  function styleOf(el) {
    const cs = getComputedStyle(el);
    const o = {};
    for (const p of PROPS) {
      const v = cs.getPropertyValue(p);
      if (v !== '') o[p] = p === 'background-image' || p === 'box-shadow' || p === 'grid-template-columns' ? clip(v, 160) : v;
    }
    const r = dom.getBoundingClientRect(el);
    o.width = Math.round(r.width) + 'px';
    o.height = Math.round(r.height) + 'px';
    return o;
  }

  function pageSnapshot() {
    const t0 = performance.now();
    const tags = {};
    let elements = 0;
    let stopped = false;
    const headings = [];
    const text = [];
    let textOver = 0;
    const links = bounded(MAX_LINKS);
    const images = bounded(MAX_IMAGES);
    const scripts = bounded(MAX_FILES);
    const sheets = bounded(MAX_FILES);
    let forms = 0;
    let fields = 0;
    let inlineScripts = 0;

    const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT);
    for (let el = walker.currentNode; el; el = walker.nextNode()) {
      if (isOwn(el)) continue;
      if ((elements & 255) === 0 && performance.now() - t0 > MAX_MS) {
        stopped = true;
        break;
      }
      elements++;
      const tag = dom.tagName(el).toLowerCase();
      tags[tag] = (tags[tag] || 0) + 1;
      if (/^h[1-6]$/.test(tag) && headings.length < MAX_HEADINGS) {
        const t = squash(dom.textContent(el));
        if (t) headings.push({ level: +tag[1], text: clip(t, 160) });
      }
      if (tag === 'a' && dom.hasAttribute(el, 'href')) links.add(el.href);
      else if (tag === 'img') {
        const src = el.currentSrc || el.src;
        if (src && !src.startsWith('data:')) images.add(src);
      } else if (tag === 'script') {
        if (el.src) scripts.add(el.src);
        else inlineScripts++;
      } else if (tag === 'link' && /\bstylesheet\b/i.test(el.rel || '') && el.href) sheets.add(el.href);
      else if (tag === 'form') forms++;
      else if (tag === 'input' || tag === 'select' || tag === 'textarea') fields++;
      // Text by block: a list item that holds a paragraph counts once, as the list item.
      const parent = dom.parentElement(el);
      if (dom.matches(el, TEXT_TAGS) && !(parent && dom.closest(parent, TEXT_TAGS)) && visible(el)) {
        const t = squash(dom.innerText(el));
        if (t) {
          if (text.length < MAX_TEXT) text.push(clip(t, 200));
          else textOver++;
        }
      }
    }

    // Computed styles of the main elements, named by tag, id and first classes. The same name used
    // again gets a number, and only the first few of each name are kept.
    const styles = [];
    const seen = {};
    for (const el of document.querySelectorAll(STYLED)) {
      if (styles.length >= MAX_STYLED) break;
      if (isOwn(el)) continue;
      const tag = dom.tagName(el).toLowerCase();
      if (tag !== 'html' && tag !== 'body' && !visible(el)) continue;
      const name = label(el);
      const n = (seen[name] = (seen[name] || 0) + 1);
      if (n > PER_LABEL) continue;
      styles.push({ key: n > 1 ? name + ' (' + n + ')' : name, style: styleOf(el) });
    }

    const res = performance.getEntriesByType('resource');
    const byType = {};
    let transfer = 0;
    for (const r of res) {
      byType[r.initiatorType || 'other'] = (byType[r.initiatorType || 'other'] || 0) + 1;
      transfer += r.transferSize || 0;
    }

    return {
      url: location.href,
      title: clip(squash(document.title), 300),
      lang: document.documentElement.lang || '',
      viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
      pageHeight: document.documentElement.scrollHeight,
      meta: meta(),
      dom: {
        elements,
        tags,
        headings,
        text,
        textOver,
        links: links.out(),
        images: images.out(),
        scripts: scripts.out(),
        inlineScripts,
        stylesheets: sheets.out(),
        forms,
        fields,
      },
      styles,
      resources: { count: res.length, transfer, byType },
      stopped,
      ms: Math.round(performance.now() - t0),
    };
  }

  DF.extend({ pageSnapshot });
})();
