/*
 * Page agent. Injected into the active tab only when the panel needs it, in the isolated world.
 * Everything it returns is plain JSON. Values that are guesses rather than readings carry a
 * provenance tag: observed | extracted | inferred | generated | unavailable.
 */
(() => {
  if (window.__DF && window.__DF.version) return;

  const AGENT_VERSION = 48; // must match AGENT_VERSION in panel/core.js
  const MAX_NODES = 20000;
  const state = {
    selected: null,
    picking: false,
    pickWatch: null, // set while picking: ends it when the panel goes away
    overlay: null,
    hoverBox: null,
    boxed: null, // {el, label, kind} currently outlined by the overlay box
    lastContext: null, // last right-clicked element, for the context menu entry
    undo: [],
    redo: [],
    styleEl: null,
    changeLog: [],
  };

  // helpers
  const isEl = (n) => n && dom.nodeType(n) === 1;
  const lc = (s) => (s || '').toLowerCase();
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
  const clip = (s, n = 400) =>
    s == null ? '' : String(s).length > n ? String(s).slice(0, n) + '…' : String(s);
  const safe = (fn, fallback = null) => {
    try {
      return fn();
    } catch (e) {
      return fallback;
    }
  };
  const prov = (value, provenance, extra) => ({ value, provenance, ...(extra || {}) });

  // A form answers to the names of its controls before its own properties. A page can name an input
  // "getAttribute", "tagName" or "parentElement" and form.getAttribute then returns that input, which
  // makes a read throw, or a loop that walks parentElement go round forever (DOM clobbering). Every
  // read of an element in the agent goes through `dom`. It finds the property or method on the
  // element's prototype chain, which the page cannot shadow, and calls it on the element. A value
  // that is not an element is read the ordinary way. eslint (no-restricted-syntax) keeps new code
  // from calling these directly.
  const dom = (() => {
    const find = (el, name) => {
      for (let p = Object.getPrototypeOf(el); p; p = Object.getPrototypeOf(p)) {
        const d = Object.getOwnPropertyDescriptor(p, name);
        if (d) return d;
      }
      return null;
    };
    const out = {};
    for (const name of ['tagName', 'attributes', 'children', 'parentElement', 'parentNode', 'childNodes', 'firstChild', 'lastChild', 'nextSibling', 'previousSibling', 'firstElementChild', 'lastElementChild', 'nextElementSibling', 'previousElementSibling', 'textContent', 'innerText', 'classList', 'localName', 'nodeName', 'nodeType', 'shadowRoot']) {
      out[name] = (el) => {
        const d = el instanceof Element ? find(el, name) : null;
        return d && d.get ? d.get.call(el) : el[name];
      };
    }
    for (const name of ['getAttribute', 'hasAttribute', 'setAttribute', 'removeAttribute', 'getAttributeNames', 'querySelector', 'querySelectorAll', 'matches', 'closest', 'getBoundingClientRect', 'cloneNode', 'contains', 'getRootNode', 'remove']) {
      out[name] = (el, ...args) => {
        const d = el instanceof Element ? find(el, name) : null;
        return (d && typeof d.value === 'function' ? d.value : el[name]).apply(el, args);
      };
    }
    // The form's own properties: <input name="action"> hides form.action.
    for (const name of ['action', 'method', 'elements', 'autocomplete']) {
      out['form' + name[0].toUpperCase() + name.slice(1)] = (f) => {
        const d = f instanceof HTMLFormElement ? find(f, name) : null;
        return d && d.get ? d.get.call(f) : f[name];
      };
    }
    return out;
  })();

  // Every url(...) reference in a CSS string, found in one pass with bounded look-ahead. A regex with a
  // lazy `.*?` and a back-reference goes quadratic on text with many unclosed "url(" (80 KB takes
  // seconds), which a hostile page could use to freeze its own tab.
  function cssUrls(text, max = 400) {
    const out = [];
    const src = String(text).slice(0, 400000);
    const low = src.toLowerCase();
    let i = 0;
    while (out.length < max && (i = low.indexOf('url(', i)) !== -1) {
      let j = i + 4;
      while (j < src.length && src.charCodeAt(j) <= 32 && j - i < 64) j++;
      const q = src[j] === '"' || src[j] === "'" ? src[j] : '';
      const window = src.slice(j + (q ? 1 : 0), j + (q ? 1 : 0) + 2050);
      const end = window.indexOf(q || ')');
      if (end === -1 || end > 2048) {
        i += 4;
        continue;
      }
      const value = window.slice(0, end).trim();
      let close = j + (q ? 1 : 0) + end + (q ? 1 : 0);
      while (close < src.length && src.charCodeAt(close) <= 32 && close - i < 4200) close++;
      if (src[close] !== ')') {
        i += 4;
        continue;
      }
      out.push({ value, start: i, end: close + 1 });
      i = close + 1;
    }
    return out;
  }
  function parentOf(el) {
    if (!el) return null;
    if (dom.parentElement(el)) return dom.parentElement(el);
    const root = el.getRootNode && dom.getRootNode(el);
    return root && root.host ? root.host : null; // pierce shadow boundary
  }

  function deepestAt(x, y) {
    let el = document.elementFromPoint(x, y);
    while (el && dom.shadowRoot(el)) {
      const inner = dom.shadowRoot(el).elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  }

  // selector generation + stability scoring
  const AUTO_ID =
    /(\d{4,}|[a-f0-9]{8,}|^:r|^ember\d|^react-|__|css-[a-z0-9]{5,}|^radix-|^headlessui-)/i;
  const AUTO_CLASS =
    /(^css-[a-z0-9]{5,}$|^sc-[a-zA-Z]{5,}|^_[a-zA-Z0-9]{5,}$|^[a-z]{1,2}[A-Za-z0-9]{6,}$|\d{4,}|^jsx-\d+|^svelte-[a-z0-9]+$|^[A-Za-z]+_[A-Za-z]+__[A-Za-z0-9_-]{5}$)/;

  function cssEsc(s) {
    return window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/([^\w-])/g, '\\$1');
  }
  function countMatches(root, sel) {
    return safe(() => dom.querySelectorAll(root, sel).length, -1);
  }

  function selectorsFor(el) {
    const root = el.getRootNode ? dom.getRootNode(el) : document;
    const scope = root.querySelectorAll ? root : document;
    const out = [];
    const tag = lc(dom.tagName(el));
    const unique = (sel) => countMatches(scope, sel) === 1 && dom.querySelector(scope, sel) === el;

    if (el.id) {
      const sel = '#' + cssEsc(el.id);
      if (unique(sel))
        out.push({ kind: 'id', selector: sel, score: AUTO_ID.test(el.id) ? 45 : 92 });
    }
    for (const a of [
      'data-testid',
      'data-test',
      'data-cy',
      'data-qa',
      'data-test-id',
      'aria-label',
      'name',
      'role',
      'type',
      'placeholder',
      'title',
      'alt',
      'href',
    ]) {
      const v = el.getAttribute && dom.getAttribute(el, a);
      // Backslash is escaped as well as the quote (an unescaped one lets the value close the string),
      // and values with control characters are skipped rather than quoted.
      // eslint-disable-next-line no-control-regex -- control characters are exactly what is being rejected
      if (!v || v.length > 80 || /[\u0000-\u001f\u007f]/.test(v)) continue;
      const sel = `${tag}[${a}="${v.replace(/[\\"]/g, '\\$&')}"]`;
      if (unique(sel)) {
        const base =
          a.startsWith('data-test') || a === 'data-cy' || a === 'data-qa'
            ? 90
            : a === 'aria-label' || a === 'name'
              ? 78
              : 60;
        out.push({ kind: 'attribute', selector: sel, score: base });
        break;
      }
    }
    const stable = [...(dom.classList(el) || [])].filter((c) => !AUTO_CLASS.test(c));
    if (stable.length) {
      for (let n = 1; n <= Math.min(3, stable.length); n++) {
        const sel =
          tag +
          stable
            .slice(0, n)
            .map((c) => '.' + cssEsc(c))
            .join('');
        if (unique(sel)) {
          out.push({ kind: 'class', selector: sel, score: 70 - (n - 1) * 3 });
          break;
        }
      }
    }
    // structural path (always works, fragile)
    const parts = [];
    let cur = el;
    let depth = 0;
    while (cur && isEl(cur) && depth < 12) {
      const p = dom.parentElement(cur);
      let part = lc(dom.tagName(cur));
      if (cur.id && !AUTO_ID.test(cur.id) && countMatches(document, '#' + cssEsc(cur.id)) === 1) {
        parts.unshift('#' + cssEsc(cur.id));
        break;
      }
      if (p) {
        const same = [...dom.children(p)].filter((c) => dom.tagName(c) === dom.tagName(cur));
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(cur) + 1})`;
      }
      parts.unshift(part);
      cur = p;
      depth++;
      if (!p) break;
    }
    const pathSel = parts.join(' > ');
    out.push({
      kind: 'path',
      selector: pathSel,
      score: Math.max(8, 38 - parts.length * 3),
      verified: safe(() => dom.querySelector(scope, pathSel) === el, false),
    });
    const txt = (dom.textContent(el) || '').trim().replace(/\s+/g, ' ');
    const xp = xpathFor(el);
    out.push({ kind: 'xpath', selector: xp, score: txt && txt.length < 40 ? 55 : 30 });
    if (txt && txt.length > 0 && txt.length < 40 && !dom.children(el).length) {
      out.push({
        kind: 'xpath-text',
        selector: `//${tag}[normalize-space(.)=${xpathStr(txt)}]`,
        score: 50,
      });
    }
    out.sort((a, b) => b.score - a.score);
    return out;
  }
  function xpathStr(s) {
    return s.includes("'")
      ? s.includes('"')
        ? `concat('${s.split("'").join(`',"'",'`)}')`
        : `"${s}"`
      : `'${s}'`;
  }
  function xpathFor(el) {
    const parts = [];
    let cur = el;
    while (cur && isEl(cur)) {
      const p = dom.parentElement(cur);
      const same = p ? [...dom.children(p)].filter((c) => dom.tagName(c) === dom.tagName(cur)) : [cur];
      parts.unshift(lc(dom.tagName(cur)) + (same.length > 1 ? `[${same.indexOf(cur) + 1}]` : ''));
      cur = p;
    }
    return '/' + parts.join('/');
  }
  function stabilityLabel(score) {
    return score >= 80 ? 'Stable' : score >= 50 ? 'Medium' : 'Fragile';
  }

  // element registry (stable handles across calls)
  const handles = new Map(); // handle -> WeakRef(element)
  const handleIds = new WeakMap(); // element -> handle (no expando on page nodes)
  // Each copy of the agent marks its handles, so a handle kept from before a reload or from another tab
  // names nothing here instead of whatever element got the same number.
  const handleMark = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => (b % 36).toString(36)).join('');
  let handleSeq = 1,
    sinceSweep = 0;
  function sweepHandles() {
    for (const [k, r] of handles) {
      const e = r.deref();
      if (!e || !e.isConnected) handles.delete(k);
    }
  }
  function handleOf(el) {
    let id = handleIds.get(el);
    if (!id) {
      id = 'h' + handleSeq++ + '-' + handleMark;
      handleIds.set(el, id);
    }
    if (!handles.has(id)) handles.set(id, new WeakRef(el));
    if (++sinceSweep >= 500) {
      sinceSweep = 0;
      sweepHandles();
    }
    return id;
  }
  function byHandle(h) {
    const r = handles.get(h);
    const el = r && r.deref();
    return el && el.isConnected ? el : null;
  }
  function target(h) {
    const el = h ? byHandle(h) : state.selected;
    if (!el || !el.isConnected)
      throw new Error(
        'Element is no longer in the page (it may have been removed or re-rendered). Re-select it.'
      );
    return el;
  }

  // picker
  function ensureOverlay() {
    // The page can remove the host element; build a new one instead of drawing into a detached node.
    if (state.overlay && state.overlay.isConnected) return;
    const host = document.createElement('div');
    host.id = '__df_overlay_host';
    host.style.cssText =
      'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647';
    const sh = host.attachShadow({ mode: 'closed' });
    const box = document.createElement('div');
    box.style.cssText =
      'position:fixed;left:0;top:0;border:2px solid #4f8cff;background:rgba(79,140,255,.18);display:none;pointer-events:none;box-sizing:border-box;font:11px monospace';
    const label = document.createElement('div');
    label.style.cssText =
      'position:absolute;top:-20px;left:-2px;background:#4f8cff;color:#fff;padding:1px 5px;border-radius:2px;white-space:nowrap';
    box.appendChild(label);
    sh.appendChild(box);
    document.documentElement.appendChild(host);
    state.overlay = host;
    state.hoverBox = { box, label };
  }
  // kind marks a box drawn for a hovered tree row, so unhighlight() takes back only that one.
  function drawBox(el, fixedLabel, kind) {
    ensureOverlay();
    const { box, label } = state.hoverBox;
    if (!el || !el.getBoundingClientRect || !el.isConnected) {
      box.style.display = 'none';
      state.boxed = null;
      return;
    }
    // Remember what the box is attached to so scrolling/resizing can keep it glued to the element.
    state.boxed = { el, label: fixedLabel, kind };
    const r = dom.getBoundingClientRect(el);
    // An element that is not rendered (<head>, <script>, display: none) has no box to draw, and a
    // label alone in the page corner points at nothing.
    if (!r.width && !r.height) {
      box.style.display = 'none';
      return false;
    }
    box.style.display = 'block';
    // Moved with transform, not left/top: Chrome counts a moved box as a layout shift of the page, and
    // the Perf tab would then report DevForge's own box in the page's CLS.
    box.style.transform = `translate(${r.left}px, ${r.top}px)`;
    box.style.width = r.width + 'px';
    box.style.height = r.height + 'px';
    label.textContent =
      fixedLabel ||
      lc(dom.tagName(el)) +
        (el.id ? '#' + el.id : '') +
        ' ' +
        Math.round(r.width) +
        '×' +
        Math.round(r.height);
    // Keep the label on screen when the element touches the top edge.
    label.style.transform = r.top < 22 ? 'translateY(20px)' : '';
    return true;
  }
  let reflowQueued = false;
  const onViewportChange = () => {
    if (reflowQueued || !state.boxed || state.picking) return;
    reflowQueued = true;
    requestAnimationFrame(() => {
      reflowQueued = false;
      if (state.boxed) drawBox(state.boxed.el, state.boxed.label, state.boxed.kind);
    });
  };
  window.addEventListener('scroll', onViewportChange, { capture: true, passive: true });
  window.addEventListener('resize', onViewportChange, { passive: true });
  // Remember the last right-clicked element for the "Inspect with DevForge" context menu entry.
  // Page scripts can dispatch synthetic events into this world's listeners; only real user input may
  // steer what the inspector selects or cancels.
  const onContextMenu = (e) => {
    if (!e.isTrusted) return;
    const path = e.composedPath ? e.composedPath() : [];
    const el = path.find(isEl) || e.target;
    if (isEl(el)) state.lastContext = { el, t: Date.now() };
  };
  document.addEventListener('contextmenu', onContextMenu, true);
  const onMove = (e) => {
    if (!state.picking || !e.isTrusted) return;
    const el = deepestAt(e.clientX, e.clientY);
    if (el && el !== state.overlay) drawBox(el);
  };
  const onClick = (e) => {
    if (!state.picking || !e.isTrusted) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const el = deepestAt(e.clientX, e.clientY);
    if (el && el !== state.overlay) {
      // stopPick() hides the hover box, so it has to run before select() draws the selection.
      stopPick();
      select(el);
      try {
        chrome.runtime.sendMessage({ type: 'df:selected', handle: handleOf(el) });
      } catch (_) {
        /* panel closed */
      }
    }
  };
  const onKey = (e) => {
    if (state.picking && e.isTrusted && e.key === 'Escape') {
      stopPick();
      try {
        chrome.runtime.sendMessage({ type: 'df:pick-cancelled' });
      } catch (_) {
        /* panel closed */
      }
    }
  };
  const blockers = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick', 'contextmenu'];
  const blockEv = (e) => {
    if (state.picking) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }
  };
  /*
   * The panel working on this tab holds a port into it, opened from the panel with chrome.tabs.connect so it
   * reaches this tab only. (A port opened from here would reach every open DevForge panel, and a panel for
   * another tab, in another window, would close it.) Pick mode and the Builder's modes swallow the page's
   * clicks, so they end when the last such port drops: the panel closed, or the page went into the
   * back/forward cache.
   */
  const panelPorts = new Set();
  const panelWatchers = new Set();
  const watchPanel = (fn) => {
    panelWatchers.add(fn);
    return fn;
  };
  const unwatchPanel = (fn) => panelWatchers.delete(fn);
  const onPanelConnect = (port) => {
    if (port.name !== 'df-panel' || !port.sender || port.sender.id !== chrome.runtime.id) return port.disconnect();
    panelPorts.add(port);
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError; // read, so Chrome does not list it as unchecked
      panelPorts.delete(port);
      if (panelPorts.size) return;
      for (const fn of [...panelWatchers]) {
        panelWatchers.delete(fn);
        safe(fn);
      }
    });
  };
  try {
    chrome.runtime.onConnect.addListener(onPanelConnect);
  } catch (_) {
    /* the extension was reloaded: Esc and the panel's buttons still end the modes */
  }
  function startPick() {
    if (state.picking) return { ok: true };
    state.picking = true;
    ensureOverlay();
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);
    blockers.forEach((n) => document.addEventListener(n, blockEv, true));
    state.pickWatch = watchPanel(() => {
      state.pickWatch = null;
      if (state.picking) stopPick();
    });
    return { ok: true };
  }
  // A page kept in the back/forward cache loses the port to the panel. Picking ends before that, so it is
  // not still on (swallowing clicks) when the page is shown again.
  window.addEventListener('pagehide', () => {
    if (state.picking) stopPick();
  });
  function stopPick() {
    state.picking = false;
    if (state.pickWatch) unwatchPanel(state.pickWatch);
    state.pickWatch = null;
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
    blockers.forEach((n) => document.removeEventListener(n, blockEv, true));
    if (state.hoverBox) state.hoverBox.box.style.display = 'none';
    state.boxed = null;
    return { ok: true };
  }
  function select(el) {
    if (!isEl(el)) throw new Error('That is not an element. Pick an element, not text or an attribute.');
    state.selected = el;
    handleOf(el);
    drawBox(el, 'selected');
  }

  function selectBySelector(sel, kind) {
    let el;
    if (kind === 'xpath')
      el = document.evaluate(
        sel,
        document,
        null,
        XPathResult.FIRST_ORDERED_NODE_TYPE,
        null
      ).singleNodeValue;
    else el = document.querySelector(sel);
    if (!el)
      throw new Error('No element matches that ' + (kind === 'xpath' ? 'XPath' : 'selector') + '.');
    select(el);
    el.scrollIntoView({ block: 'center', inline: 'center' });
    return describe(el);
  }

  function relative(h, dir) {
    const el = target(h);
    let n = null;
    if (dir === 'parent') n = parentOf(el);
    else if (dir === 'child')
      n = dom.firstElementChild(el) || (dom.shadowRoot(el) && dom.firstElementChild(dom.shadowRoot(el)));
    else if (dir === 'next') n = dom.nextElementSibling(el);
    else if (dir === 'prev') n = dom.previousElementSibling(el);
    if (!n || !isEl(n)) throw new Error('No ' + dir + ' element.');
    select(n);
    return describe(n);
  }

  // DOM tree
  function nodeBrief(el) {
    return {
      h: handleOf(el),
      tag: lc(dom.tagName(el)),
      id: el.id || '',
      cls:
        typeof el.className === 'string'
          ? el.className
          : (el.getAttribute && dom.getAttribute(el, 'class')) || '',
      kids: dom.children(el).length + (dom.shadowRoot(el) ? 1 : 0),
      shadow: !!dom.shadowRoot(el),
      text: dom.children(el).length ? '' : clip((dom.textContent(el) || '').trim(), 40),
      frame: dom.tagName(el) === 'IFRAME' || dom.tagName(el) === 'FRAME',
    };
  }
  function children(h) {
    const el = h ? target(h) : document.documentElement;
    // DevForge's own overlay/helper nodes ("__df_" ids) are not part of the page.
    // Cap before building rows: each row also registers a handle, and a page can have a million children.
    const out = [...dom.children(el)].filter((c) => !/^__df_/.test(c.id)).slice(0, 501).map(nodeBrief);
    let shadow = null;
    if (dom.shadowRoot(el)) shadow = [...dom.children(dom.shadowRoot(el))].slice(0, 500).map(nodeBrief);
    let frame = null;
    if (dom.tagName(el) === 'IFRAME') {
      try {
        const d = el.contentDocument;
        frame = d
          ? prov('accessible', 'observed')
          : prov('cross-origin iframe: content not accessible from this context', 'unavailable');
        if (d) for (const c of [...dom.children(d.documentElement)].slice(0, 500)) out.push(nodeBrief(c));
      } catch (_) {
        frame = prov('cross-origin iframe', 'unavailable');
      }
    }
    return { nodes: out.slice(0, 500), truncated: out.length > 500, shadow, frame };
  }
  function ancestry(el) {
    const chain = [];
    let c = el,
      n = 0;
    while (c && n++ < 60) {
      chain.unshift({
        h: handleOf(c),
        label:
          lc(dom.tagName(c)) +
          (c.id ? '#' + c.id : '') +
          (dom.classList(c) && dom.classList(c).length ? '.' + [...dom.classList(c)].slice(0, 2).join('.') : ''),
      });
      c = parentOf(c);
    }
    return chain;
  }

  function search(q, mode) {
    const res = [];
    if (!q) return res;
    try {
      if (mode === 'xpath') {
        const it = document.evaluate(
          q,
          document,
          null,
          XPathResult.ORDERED_NODE_SNAPSHOT_TYPE,
          null
        );
        for (let i = 0; i < Math.min(it.snapshotLength, 200); i++) {
          const n = it.snapshotItem(i);
          if (isEl(n)) res.push(nodeBrief(n));
        }
      } else if (mode === 'css') {
        document.querySelectorAll(q).forEach((n, i) => {
          if (i < 200) res.push(nodeBrief(n));
        });
      } else {
        const ql = q.toLowerCase();
        const w = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT);
        let n = 0;
        while (w.nextNode() && n++ < MAX_NODES && res.length < 200) {
          const el = w.currentNode;
          const hay = (
            lc(dom.tagName(el)) +
            ' ' +
            el.id +
            ' ' +
            (dom.getAttribute(el, 'class') || '') +
            ' ' +
            (dom.children(el).length ? '' : dom.textContent(el))
          ).toLowerCase();
          if (hay.includes(ql)) res.push(nodeBrief(el));
        }
      }
    } catch (e) {
      throw new Error('Invalid ' + mode + ' query: ' + e.message);
    }
    return res;
  }

  // describe (inspector)
  function contextInfo(el) {
    const cs = getComputedStyle(el);
    const out = {};
    // positioning context
    let c = parentOf(el),
      pos = 'initial containing block';
    while (c && isEl(c)) {
      const p = getComputedStyle(c).position;
      if (p !== 'static') {
        pos = lc(dom.tagName(c)) + (c.id ? '#' + c.id : '');
        break;
      }
      c = parentOf(c);
    }
    out.positioningContext = prov(cs.position === 'static' ? 'n/a (static)' : pos, 'observed');
    // stacking context
    const reasons = [];
    const stackingOf = (s, e) => {
      const r = [];
      if (s.position !== 'static' && s.zIndex !== 'auto') r.push('positioned + z-index');
      if (s.position === 'fixed' || s.position === 'sticky') r.push(s.position);
      if (parseFloat(s.opacity) < 1) r.push('opacity<1');
      if (s.transform !== 'none') r.push('transform');
      if (s.filter !== 'none') r.push('filter');
      if (s.perspective !== 'none') r.push('perspective');
      if (s.isolation === 'isolate') r.push('isolation');
      if (s.mixBlendMode !== 'normal') r.push('mix-blend-mode');
      if (/(transform|opacity|filter)/.test(s.willChange)) r.push('will-change');
      if (s.contain && /(layout|paint|strict|content)/.test(s.contain)) r.push('contain');
      const pe = dom.parentElement(e) && getComputedStyle(dom.parentElement(e));
      if (pe && /(flex|grid)/.test(pe.display) && s.zIndex !== 'auto')
        r.push('flex/grid item + z-index');
      return r;
    };
    reasons.push(...stackingOf(cs, el));
    out.createsStackingContext = prov(reasons.length > 0, 'observed', { reasons });
    // nearest stacking context ancestor
    let a = parentOf(el),
      nearest = 'root';
    while (a && isEl(a)) {
      if (stackingOf(getComputedStyle(a), a).length) {
        nearest = lc(dom.tagName(a)) + (a.id ? '#' + a.id : '');
        break;
      }
      a = parentOf(a);
    }
    out.nearestStackingAncestor = prov(nearest, 'observed');
    out.zIndex = cs.zIndex;
    return out;
  }

  function a11yInfo(el) {
    const role = dom.getAttribute(el, 'role') || implicitRole(el);
    let name = dom.getAttribute(el, 'aria-label') || '';
    const lb = dom.getAttribute(el, 'aria-labelledby');
    if (!name && lb)
      name = lb
        .split(/\s+/)
        .map((id) => {
          const n = document.getElementById(id);
          return n ? dom.textContent(n).trim() : '';
        })
        .join(' ')
        .trim();
    if (!name && el.labels && el.labels.length)
      name = [...el.labels].map((l) => dom.textContent(l).trim()).join(' ');
    if (!name && dom.tagName(el) === 'IMG') name = dom.getAttribute(el, 'alt') || '';
    if (!name && /^(A|BUTTON|SUMMARY|LABEL)$/.test(dom.tagName(el)))
      name = (dom.textContent(el) || '').trim();
    if (!name) name = dom.getAttribute(el, 'title') || '';
    const aria = {};
    for (const a of dom.attributes(el)) if (a.name.startsWith('aria-')) aria[a.name] = a.value;
    return {
      role: prov(role || null, role ? 'inferred' : 'unavailable'),
      accessibleName: prov(clip(name, 200) || null, name ? 'inferred' : 'unavailable', {
        note: 'Approximation of the accessible-name algorithm, not the browser accessibility tree.',
      }),
      aria,
      tabbable: el.tabIndex >= 0,
      tabIndex: el.tabIndex,
    };
  }
  function implicitRole(el) {
    const t = lc(dom.tagName(el));
    const map = {
      a: dom.hasAttribute(el, 'href') ? 'link' : null,
      button: 'button',
      nav: 'navigation',
      main: 'main',
      header: 'banner',
      footer: 'contentinfo',
      aside: 'complementary',
      form: 'form',
      ul: 'list',
      ol: 'list',
      li: 'listitem',
      table: 'table',
      img: dom.getAttribute(el, 'alt') === '' ? 'presentation' : 'img',
      h1: 'heading',
      h2: 'heading',
      h3: 'heading',
      h4: 'heading',
      h5: 'heading',
      h6: 'heading',
      select: 'combobox',
      textarea: 'textbox',
      dialog: 'dialog',
      section: null,
      article: 'article',
    };
    if (t === 'input') {
      const ty = lc(el.type);
      return (
        {
          checkbox: 'checkbox',
          radio: 'radio',
          button: 'button',
          submit: 'button',
          range: 'slider',
          search: 'searchbox',
          email: 'textbox',
          text: 'textbox',
          password: 'textbox',
        }[ty] || 'textbox'
      );
    }
    return map[t] || null;
  }

  function pseudoInfo(el) {
    const out = {};
    for (const p of ['::before', '::after', '::marker', '::placeholder', '::first-line']) {
      const s = safe(() => getComputedStyle(el, p));
      if (!s) continue;
      const content = s.content;
      if (p === '::before' || p === '::after') {
        if (content && content !== 'none' && content !== 'normal')
          out[p] = {
            content,
            display: s.display,
            color: s.color,
            position: s.position,
            width: s.width,
            height: s.height,
          };
      }
    }
    return out;
  }

  function describe(el) {
    const r = dom.getBoundingClientRect(el);
    const cs = getComputedStyle(el);
    const attrs = {};
    for (const a of dom.attributes(el)) attrs[a.name] = clip(a.value, 300);
    const sels = selectorsFor(el);
    return {
      h: handleOf(el),
      tag: lc(dom.tagName(el)),
      ancestry: ancestry(el),
      attributes: prov(attrs, 'observed'),
      id: el.id || '',
      classes: [...(dom.classList(el) || [])],
      htmlPreview: clip(el.outerHTML, 2500),
      htmlLength: el.outerHTML.length,
      text: clip((dom.textContent(el) || '').trim().replace(/\s+/g, ' '), 300),
      inShadow: !!(el.getRootNode && dom.getRootNode(el).host),
      shadowRoot: dom.shadowRoot(el)
        ? prov('open', 'observed')
        : prov('none or closed (closed roots cannot be inspected)', 'unavailable'),
      box: {
        x: Math.round(r.x * 10) / 10,
        y: Math.round(r.y * 10) / 10,
        width: Math.round(r.width * 10) / 10,
        height: Math.round(r.height * 10) / 10,
        pageX: Math.round(r.x + scrollX),
        pageY: Math.round(r.y + scrollY),
        margin: [cs.marginTop, cs.marginRight, cs.marginBottom, cs.marginLeft],
        padding: [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft],
        border: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth],
        display: cs.display,
        position: cs.position,
      },
      typography: {
        fontFamily: cs.fontFamily,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        lineHeight: cs.lineHeight,
        letterSpacing: cs.letterSpacing,
        color: cs.color,
        textAlign: cs.textAlign,
      },
      visual: {
        background: cs.backgroundColor,
        backgroundImage: clip(cs.backgroundImage, 200),
        boxShadow: cs.boxShadow,
        textShadow: cs.textShadow,
        transform: cs.transform,
        opacity: cs.opacity,
        borderRadius: cs.borderRadius,
        filter: cs.filter,
      },
      motion: {
        animationName: cs.animationName,
        animationDuration: cs.animationDuration,
        transition: cs.transition,
      },
      context: contextInfo(el),
      pseudo: pseudoInfo(el),
      accessibility: a11yInfo(el),
      form: formInfo(el),
      inlineHandlers: prov(inlineHandlers(el), 'observed', {
        note: 'Only handlers written as on… attributes are listed. An extension cannot see listeners added with addEventListener.',
      }),
      framework: prov(detectFramework(el), 'inferred'),
      assets: assetsOf(el),
      selectors: sels.map((s) => ({ ...s, label: stabilityLabel(s.score) })),
      stabilityBasis:
        'Heuristic: ids/test attributes score high; auto-generated ids/classes, long structural paths and positional indexes score low. It is a ranking heuristic, not a measured probability.',
    };
  }
  function formInfo(el) {
    const f = el.form || (lc(dom.tagName(el)) === 'form' ? el : null);
    if (!f && !/^(input|select|textarea|button)$/.test(lc(dom.tagName(el)))) return null;
    return {
      name: el.name || null,
      type: el.type || null,
      required: !!el.required,
      disabled: !!el.disabled,
      form: f
        ? { action: dom.getAttribute(f, 'action'), method: dom.formMethod(f), fields: dom.formElements(f).length }
        : null,
    };
  }
  function inlineHandlers(el) {
    const out = [];
    for (const a of dom.attributes(el))
      if (/^on/i.test(a.name)) out.push({ attr: a.name, code: clip(a.value, 200) });
    return out;
  }
  // Class names only one of the two frameworks has, compared without any md:/hover: prefix. Bootstrap
  // spacing stops at 5, so p-6 or mt-2.5 is Tailwind. Names both have (container, flex, mb-3,
  // text-balance, bg-primary) go to SHARED_CLASSES.
  const COLOURS =
    'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
  const TAILWIND_ONLY = new RegExp(
    '^(tw-.+' +
      '|(bg|text|border|ring|divide|outline|decoration|fill|stroke|from|via|to|shadow|accent|caret|placeholder)-(' +
      COLOURS +
      ')-\\d{2,3}' +
      '|text-(xs|sm|base|lg|xl|[2-9]xl)|font-(thin|extralight|light|normal|medium|semibold|bold|extrabold|black)' +
      '|leading-.+|tracking-.+|space-[xy]-.+|rounded-(md|xl|[23]xl|full)|shadow-(md|xl|2xl|inner)' +
      '|[pm][xytblr]?-(\\d+\\.5|[6-9]|\\d{2,})|-m[xytblr]?-.+|[wh]-(full|screen|px|fit|min|max|[sdl]vh)' +
      '|(min|max)-[wh]-.+|items-(start|end|center|baseline|stretch)|justify-(start|end|center|between|around|evenly)' +
      '|grid-cols-.+|col-span-.+|row-span-.+|inset-.+|z-[1-5]0)$'
  );
  const BOOTSTRAP_ONLY = new RegExp(
    '^(btn(-.+)?|row|row-cols-.+|col(-(sm|md|lg|xl|xxl))?(-(\\d+|auto))?|offset-((sm|md|lg|xl|xxl)-)?\\d+|g[xy]?-\\d' +
      '|fw-.+|fs-\\d|lh-(1|sm|base|lg)|d-((sm|md|lg|xl|xxl)-)?(none|inline|inline-block|block|flex|inline-flex|grid|table)' +
      '|align-items-.+|justify-content-.+|text-body(-.+)?|text-bg-.+|bg-body(-.+)?|navbar-expand(-.+)?|nav-link' +
      '|form-(select|check|label|floating|range|switch).*|visually-hidden(-focusable)?|rounded-(pill|circle))$'
  );
  const SHARED_CLASSES = /^(container|flex|grid|bg-.+|text-.+|[pm][xytblrse]?-(\d+|auto))$/;
  // Only DOM-visible hints here. Framework internals (React fibers, Vue instances) live in JS
  // expandos owned by the page's main world, which this isolated world cannot see; the panel
  // reads those through a separate main-world probe (see probeDispatch).
  function detectFramework(el) {
    const found = [];
    if (dom.hasAttribute(el, 'data-reactroot') || dom.closest(el, '[data-reactroot]'))
      found.push('React (data-reactroot)');
    if ([...dom.attributes(el)].some((a) => /^data-v-[0-9a-f]{6,}$/.test(a.name)))
      found.push('Vue (scoped style attribute)');
    if ([...dom.classList(el)].some((c) => /^svelte-/.test(c))) found.push('Svelte');
    if (
      [...dom.attributes(el)].some((a) => /^_ng(content|host)|^ng-/.test(a.name)) ||
      dom.hasAttribute(el, 'ng-version')
    )
      found.push('Angular');
    // window.customElements is null in an extension's isolated world, so the registry can't be
    // consulted here; a defined custom element is recognisable by its upgraded shadow root instead.
    if (dom.tagName(el).includes('-'))
      found.push(
        'Custom element <' + lc(dom.tagName(el)) + '>' + (dom.shadowRoot(el) ? ' (open shadow root)' : '')
      );
    // Both frameworks write breakpoint and state prefixes (md:flex in Tailwind, lg:col-10 in
    // Bootstrap 6), so the prefix is dropped and only the class itself is compared.
    // Square brackets (w-[37px], [&>*]:p-2) and slashes (bg-black/50, w-1/2) are Tailwind's own.
    const classes = [...dom.classList(el)];
    const bare = classes.map((c) => c.slice(c.lastIndexOf(':') + 1));
    const tailwind = classes.some((c) => /[[/]/.test(c)) || bare.some((c) => TAILWIND_ONLY.test(c));
    const bootstrap = bare.some((c) => BOOTSTRAP_ONLY.test(c));
    if (tailwind) found.push('Tailwind-style utility classes');
    if (bootstrap) found.push('Bootstrap-style classes');
    if (!tailwind && !bootstrap && bare.some((c) => SHARED_CLASSES.test(c)))
      found.push('Tailwind- or Bootstrap-style classes');
    return found;
  }
  function absUrl(u) {
    return safe(() => new URL(u, document.baseURI).href, u);
  }
  // Every file a part refers to: images (all srcset candidates and lazy-load attributes), media and
  // posters, tracks, fonts via the CSS pass, CSS images (background, mask, border, list marker,
  // generated content of ::before/::after), and references that are listed but not downloaded
  // (frames, linked documents, <use> sprites). Open shadow roots are searched too.
  function assetsOf(el) {
    const out = [];
    const add = (type, url, via) => {
      if (url && !/^(javascript:|about:)/i.test(url)) out.push({ type, url: /^data:/i.test(url) ? url : absUrl(url), via });
    };
    const srcsetUrls = (v) => srcsetList(v).map((c) => c.url);
    const nodes = [];
    const gather = (root) => {
      for (const n of [root, ...dom.querySelectorAll(root, '*')]) {
        if (nodes.length >= 1500) return;
        nodes.push(n);
        if (dom.shadowRoot(n)) for (const c of dom.children(dom.shadowRoot(n))) gather(c);
      }
    };
    gather(el);
    const cssImages = (cs, via) => {
      for (const prop of ['backgroundImage', 'webkitMaskImage', 'maskImage', 'listStyleImage', 'borderImageSource', 'content'])
        if (cs[prop] && /url\(/.test(cs[prop])) cssUrls(cs[prop], 20).forEach((u) => add('background-image', u.value, via + ' ' + prop));
    };
    for (const n of nodes) {
      const t = lc(dom.tagName(n));
      if (t === 'img') {
        if (n.currentSrc || n.src) add('image', n.currentSrc || n.src, 'img');
        if (n.srcset) srcsetUrls(n.srcset).forEach((u) => add('image', u, 'img srcset'));
      }
      if (t === 'source' && n.srcset) srcsetUrls(n.srcset).forEach((u) => add('image', u, 'picture source srcset'));
      if (t === 'source' && dom.getAttribute(n, 'src')) add('media', dom.getAttribute(n, 'src'), 'source');
      if (t === 'video' || t === 'audio') {
        if (n.currentSrc) add('media', n.currentSrc, t);
        if (dom.getAttribute(n, 'poster')) add('image', dom.getAttribute(n, 'poster'), 'video poster');
      }
      if (t === 'track' && dom.getAttribute(n, 'src')) add('media', dom.getAttribute(n, 'src'), 'track');
      if (t === 'object' && dom.getAttribute(n, 'data')) add('media', dom.getAttribute(n, 'data'), 'object');
      if (t === 'embed' && dom.getAttribute(n, 'src')) add('media', dom.getAttribute(n, 'src'), 'embed');
      if (t === 'input' && n.type === 'image' && dom.getAttribute(n, 'src')) add('image', dom.getAttribute(n, 'src'), 'input image');
      if (t === 'iframe' && dom.getAttribute(n, 'src')) add('frame', dom.getAttribute(n, 'src'), 'iframe (not downloaded)');
      if (t === 'link' && dom.getAttribute(n, 'href') && /icon|stylesheet|preload/i.test(n.rel || '')) add(/stylesheet/i.test(n.rel) ? 'stylesheet' : 'image', dom.getAttribute(n, 'href'), 'link rel=' + n.rel);
      if (t === 'svg') out.push({ type: 'svg-inline', url: null });
      if (t === 'image' && (dom.getAttribute(n, 'href') || dom.getAttribute(n, 'xlink:href'))) add('image', dom.getAttribute(n, 'href') || dom.getAttribute(n, 'xlink:href'), 'svg image');
      if (t === 'use') {
        const hr = dom.getAttribute(n, 'href') || dom.getAttribute(n, 'xlink:href');
        if (hr) out.push({ type: 'svg-use', url: hr });
      }
      for (const lazy of ['data-src', 'data-lazy-src', 'data-original', 'data-bg'])
        if (n.getAttribute && dom.getAttribute(n, lazy) && /^(https?:|\/|\.)/.test(dom.getAttribute(n, lazy))) add('image', dom.getAttribute(n, lazy), 'lazy-load attribute ' + lazy);
      if (n.getAttribute && dom.getAttribute(n, 'data-srcset')) srcsetUrls(dom.getAttribute(n, 'data-srcset')).forEach((u) => add('image', u, 'lazy-load data-srcset'));
      if (t === 'a' && /\.(pdf|zip|docx?|xlsx?|pptx?|csv|txt)(\?|#|$)/i.test(dom.getAttribute(n, 'href') || '')) add('document', dom.getAttribute(n, 'href'), 'link (not downloaded)');
      cssImages(getComputedStyle(n), 'css');
      if (nodes.length < 600) {
        for (const pe of ['::before', '::after']) {
          const pcs = getComputedStyle(n, pe);
          if (pcs.content && pcs.content !== 'none' && pcs.content !== 'normal') cssImages(pcs, pe);
        }
      }
    }
    const seen = new Set();
    return out
      .filter((x) => {
        const k = x.type + x.url;
        if (seen.has(k) && x.url) return false;
        seen.add(k);
        return true;
      })
      .slice(0, 300);
  }

  // CSS engine
  // Splits a selector list at top-level commas in one linear pass (commas inside (), [] or quotes
  // stay). A regex would rescan to the end of the text for every comma, so a rule with a very long
  // selector list could stall the tab. Anything over 4 KB is not matched at all.
  function splitSelectors(sel) {
    const text = String(sel);
    if (text.length > 4000) return [];
    const out = [];
    let depth = 0;
    let quote = '';
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
      else if (c === ',' && depth === 0) {
        out.push(text.slice(start, i));
        start = i + 1;
      }
    }
    out.push(text.slice(start));
    return out;
  }

  // [a,b,c] for a single complex selector. The argument of :is(), :not(), :has() and :nth-child(… of S)
  // counts as its most specific selector and :where() counts nothing; their brackets are matched, so a
  // nested one such as a:where(:not([role="button"])) still counts the a.
  function specificity(sel) {
    let a = 0,
      b = 0,
      c = 0;
    const add = (list) => {
      const best = splitSelectors(list)
        .map((x) => specificity(x.trim()))
        .sort((x, y) => cmpSpec(y, x))[0] || [0, 0, 0];
      a += best[0];
      b += best[1];
      c += best[2];
    };
    const src = sel.replace(/\\./g, 'x').replace(/"[^"]*"|'[^']*'/g, '""');
    let s = '';
    for (let i = 0; i < src.length; ) {
      const m = src[i] === ':' && src[i - 1] !== ':' && /^:(where|is|not|has|matches|-webkit-any|nth-child|nth-last-child)\(/i.exec(src.slice(i, i + 20));
      if (!m) {
        s += src[i++];
        continue;
      }
      let end = i + m[0].length;
      for (let depth = 1; end < src.length && depth; end++) depth += src[end] === '(' ? 1 : src[end] === ')' ? -1 : 0;
      const inner = src.slice(i + m[0].length, end - 1);
      const name = m[1].toLowerCase();
      if (name.startsWith('nth-')) {
        b++;
        const of = /\bof\s+([\s\S]+)$/i.exec(inner);
        if (of) add(of[1]);
      } else if (name !== 'where') add(inner);
      i = end;
    }
    s = s.replace(/\[[^\]]*\]/g, () => {
      b++;
      return '';
    });
    s = s.replace(/#[\w-]+/g, () => {
      a++;
      return '';
    });
    s = s.replace(/\.[\w-]+/g, () => {
      b++;
      return '';
    });
    s = s.replace(/::[\w-]+(\([^)]*\))?/g, () => {
      c++;
      return '';
    });
    s = s.replace(/:[\w-]+(\([^)]*\))?/g, () => {
      b++;
      return '';
    });
    s = s.replace(/[>+~]/g, ' ');
    s.split(/\s+/).forEach((t) => {
      if (/^[a-zA-Z][\w-]*$/.test(t)) c++;
    });
    return [a, b, c];
  }
  function cmpSpec(x, y) {
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
  }

  function sheetLabel(sheet, idx) {
    if (sheet.href) return sheet.href;
    const o = sheet.ownerNode;
    if (o && dom.tagName(o) === 'STYLE') return `<style> #${idx}` + (o.id ? ' (#' + o.id + ')' : '');
    return `adopted/constructed stylesheet #${idx}`;
  }

  function allSheets(rootNode) {
    const sheets = [];
    const roots = rootNode && rootNode.styleSheets ? rootNode : document;
    for (const s of roots.styleSheets) sheets.push(s);
    if (roots.adoptedStyleSheets) for (const s of roots.adoptedStyleSheets) sheets.push(s);
    return sheets;
  }

  function parseDecls(style) {
    const txt = style.cssText || '';
    const out = [];
    let cur = '',
      depth = 0,
      q = null;
    const flush = () => {
      const i = cur.indexOf(':');
      if (i > 0) {
        let v = cur.slice(i + 1).trim();
        const imp = /!\s*important\s*$/i.test(v);
        v = v.replace(/!\s*important\s*$/i, '').trim();
        out.push({ prop: cur.slice(0, i).trim(), value: v, important: imp });
      }
      cur = '';
    };
    for (const ch of txt) {
      if (q) {
        cur += ch;
        if (ch === q) q = null;
        continue;
      }
      if (ch === '"' || ch === "'") {
        q = ch;
        cur += ch;
        continue;
      }
      if (ch === '(') depth++;
      if (ch === ')') depth--;
      if (ch === ';' && depth === 0) {
        flush();
        continue;
      }
      cur += ch;
    }
    if (cur.trim()) flush();
    return out;
  }
  // Calls fn(rule, ctx, sheet, si, order) for each style rule in the sheets that can apply to el, in
  // sheet order, going into @media, @supports, @import, @layer and @container blocks. ctx lists the
  // blocks around the rule; order counts every rule passed, blocks included.
  function eachStyleRule(el, fn, onBlocked) {
    const root = el.getRootNode && dom.getRootNode(el);
    const sheets = [...allSheets(root && root.styleSheets ? root : document)];
    if (root !== document) sheets.push(...allSheets(document)); // light-DOM sheets still can match via :host/::slotted; keep simple
    let order = 0;
    sheets.forEach((sheet, si) => {
      let rules;
      try {
        rules = sheet.cssRules;
      } catch (e) {
        if (onBlocked) onBlocked(sheet, si);
        return;
      }
      const walkRules = (list, ctx) => {
        for (const rule of list) {
          order++;
          if (rule.type === 1) fn(rule, ctx, sheet, si, order);
          else if (
            rule.type === 4 ||
            rule.type === 12 ||
            rule.type === 3 ||
            (rule.cssRules && rule.conditionText != null) ||
            rule.constructor.name === 'CSSContainerRule' ||
            rule.constructor.name === 'CSSLayerBlockRule'
          ) {
            let ok = true;
            if (rule.type === 4)
              ok = safe(
                () => matchMedia(rule.conditionText || rule.media.mediaText).matches,
                false
              );
            else if (rule.type === 12) ok = safe(() => CSS.supports(rule.conditionText), true);
            const label =
              rule.type === 4
                ? '@media ' + (rule.conditionText || rule.media.mediaText)
                : rule.type === 12
                  ? '@supports ' + rule.conditionText
                  : rule.cssText.split('{')[0].trim();
            // An @import rule has no cssRules of its own; its rules live in the imported sheet.
            const inner = rule.type === 3 ? safe(() => rule.styleSheet.cssRules, null) : rule.cssRules;
            if (inner) walkRules(inner, [...ctx, label + (ok ? '' : ' (not currently active)')]);
          }
        }
      };
      walkRules(rules, []);
    });
  }
  // The selector of a style rule that matches el, the most specific one when several in the list do;
  // null when none does.
  function ruleHit(el, rule) {
    // Most rules do not match: one test of the whole list skips them without splitting it.
    // A list the browser will not test as a whole falls through to the per-selector check.
    if (safe(() => !dom.matches(el, rule.selectorText), false)) return null;
    let hit = null;
    for (const s of splitSelectors(rule.selectorText).map((x) => x.trim())) {
      if (safe(() => dom.matches(el, s), false)) {
        const sp = specificity(s);
        if (!hit || cmpSpec(sp, hit.spec) > 0) hit = { s, spec: sp };
      }
    }
    return hit;
  }
  function matchedRules(el) {
    const matches = [];
    const blocked = [];
    eachStyleRule(
      el,
      (rule, ctx, sheet, si, order) => {
        const hit = ruleHit(el, rule);
        if (!hit) return;
        matches.push({
          selector: hit.s,
          ruleSelector: rule.selectorText,
          specificity: hit.spec,
          source: sheetLabel(sheet, si),
          context: ctx.slice(),
          declarations: parseDecls(rule.style),
          order,
          cssText: rule.cssText,
        });
      },
      (sheet, si) =>
        blocked.push({
          source: sheetLabel(sheet, si),
          reason:
            'Cross-origin stylesheet: rules are blocked by the browser (no CORS access). Use "Fetch blocked stylesheets" to try the extension network path.',
        })
    );
    return { matches, blocked };
  }

  const INHERITED_PROPS = [
    'color',
    'font-family',
    'font-size',
    'font-weight',
    'line-height',
    'text-align',
    'visibility',
    'cursor',
    'letter-spacing',
  ];
  // A cheap look at a rule's text: does it set an inherited text property, or font, which sets several?
  const INHERITED_RE =
    /(?:^|;)\s*(?:color|font|font-family|font-size|font-weight|line-height|text-align|visibility|cursor|letter-spacing)\s*:/;

  // The longhands a declaration sets, as the browser expands it: border gives border-top-width and
  // the rest, -webkit-box-shadow gives box-shadow, a longhand gives itself. Read off the style of an
  // element that never joins the page. The browser keeps `all` whole; keysOf() expands it.
  const longhandCache = new Map();
  let scratchStyle = null;
  function longhandsOf(p) {
    if (p.startsWith('--')) return [p];
    let list = longhandCache.get(p);
    if (!list) {
      // An HTML element even in an SVG or XML document, where a plain createElement has no style.
      scratchStyle = scratchStyle || document.createElementNS('http://www.w3.org/1999/xhtml', 'div').style;
      list = safe(() => {
        scratchStyle.cssText = '';
        scratchStyle.setProperty(p, 'initial');
        const got = Array.from(scratchStyle);
        scratchStyle.cssText = '';
        return got;
      }, []);
      if (!list.length) list = [p];
      longhandCache.set(p, list);
    }
    return list;
  }
  // A logical longhand (margin-inline-start, inset-block-end, inline-size) shares its value with the
  // physical one the element's writing mode and direction pick, and the two cascade as one property.
  function physicalOf(cs) {
    const wm = cs.writingMode || 'horizontal-tb';
    const vertical = /^(vertical|sideways)/.test(wm);
    const block = !vertical ? ['top', 'bottom'] : /-lr$/.test(wm) ? ['left', 'right'] : ['right', 'left'];
    let inline = vertical ? ['top', 'bottom'] : ['left', 'right'];
    if ((cs.direction === 'rtl') !== (wm === 'sideways-lr')) inline = [inline[1], inline[0]];
    const side = { 'block-start': block[0], 'block-end': block[1], 'inline-start': inline[0], 'inline-end': inline[1] };
    const size = { inline: vertical ? 'height' : 'width', block: vertical ? 'width' : 'height' };
    return (l) => {
      if (l.startsWith('--')) return l;
      let m;
      if ((m = /^inset-(block|inline)-(start|end)$/.exec(l))) return side[m[1] + '-' + m[2]];
      if ((m = /^border-(start|end)-(start|end)-radius$/.exec(l))) {
        const two = [side['block-' + m[1]], side['inline-' + m[2]]];
        const tb = two.find((s) => s === 'top' || s === 'bottom');
        return `border-${tb}-${two.find((s) => s !== tb)}-radius`;
      }
      if ((m = /^(.+)-(block|inline)-(start|end)(-.+)?$/.exec(l))) return `${m[1]}-${side[m[2] + '-' + m[3]]}${m[4] || ''}`;
      if ((m = /^(min-|max-|contain-intrinsic-)?(inline|block)-size$/.exec(l))) return (m[1] || '') + size[m[2]];
      if ((m = /^(overflow|overscroll-behavior)-(inline|block)$/.exec(l))) return `${m[1]}-${size[m[2]] === 'width' ? 'x' : 'y'}`;
      return l;
    };
  }
  // The cascade, one property at a time. A candidate is a declaration with { prop, important, source
  // ('rule' or 'inline'), specificity, order, index }. A shorthand competes through each longhand it
  // sets, so `border: 0` on a more specific rule beats `border-bottom: 1px solid` on a weaker one.
  // !important first, then the style attribute, then specificity, then the later rule, then the later
  // declaration in the same rule.
  const rankOf = (c) => [c.important ? 1 : 0, c.source === 'inline' ? 1 : 0, ...c.specificity, c.order, c.index || 0];
  function byRank(a, b) {
    const x = rankOf(a),
      y = rankOf(b);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return y[i] - x[i];
    return 0;
  }
  // `all` sets every property but direction, unicode-bidi and the custom ones.
  const ALL_SKIPS = /^(--|direction$|unicode-bidi$)/;
  function keysOf(el) {
    const phys = physicalOf(getComputedStyle(el));
    return (p, pool) => (p === 'all' ? pool.filter((k) => !ALL_SKIPS.test(k)) : longhandsOf(p).map(phys));
  }
  // Map of each property in `pool` to the candidate that sets it.
  function settle(cands, keys, pool) {
    const best = new Map();
    const want = new Set(pool);
    for (const c of cands)
      for (const k of keys(c.prop, pool)) {
        if (!want.has(k)) continue;
        const b = best.get(k);
        if (!b || byRank(c, b) < 0) best.set(k, c);
      }
    return best;
  }

  function cssFor(el) {
    const { matches, blocked } = matchedRules(el);
    const cands = [];
    for (const m of matches) {
      if (m.context.some((c) => c.includes('(not currently active)'))) continue;
      m.declarations.forEach((d, index) =>
        cands.push({ ...d, source: 'rule', selector: m.selector, sheet: m.source, specificity: m.specificity, order: m.order, index })
      );
    }
    const inline = parseDecls(el.style);
    inline.forEach((d, index) =>
      cands.push({ ...d, source: 'inline', selector: 'element.style', sheet: 'inline style attribute', specificity: [0, 0, 0], order: 0, index })
    );
    // Only one declaration of a name can win anything: two of the same name set the same longhands.
    const keys = keysOf(el);
    const pool = [...new Set(cands.flatMap((c) => (c.prop === 'all' ? [] : keys(c.prop, []))).concat(INHERITED_PROPS))];
    const best = settle(cands, keys, pool);
    const winners = {};
    for (const w of new Set(best.values())) winners[w.prop] = { value: w.value, from: w.selector, source: w.sheet };
    // variables referenced
    const vars = {};
    const cs = getComputedStyle(el);
    const varNames = new Set();
    for (const m of matches)
      for (const d of m.declarations) {
        (d.value.match(/var\((--[\w-]+)/g) || []).forEach((v) => varNames.add(v.slice(4)));
        if (d.prop.startsWith('--')) varNames.add(d.prop);
      }
    inline.forEach((d) =>
      (d.value.match(/var\((--[\w-]+)/g) || []).forEach((v) => varNames.add(v.slice(4)))
    );
    varNames.forEach((v) => {
      vars[v] = cs.getPropertyValue(v).trim();
    });
    // Inherited text properties: for each one the element does not set, the nearest ancestor with a rule
    // that sets it. Only rules that set one of these properties are tested against the ancestors, and
    // they are collected once per tree (page or shadow root): testing every rule of every ancestor takes
    // seconds on pages with large stylesheets.
    const inherited = {};
    const need = INHERITED_PROPS.filter((p) => !best.has(p));
    const setters = new Map();
    const settersFor = (a) => {
      const root = a.getRootNode && dom.getRootNode(a);
      const key = root && root.styleSheets ? root : document;
      if (!setters.has(key)) {
        const list = [];
        eachStyleRule(a, (rule) => {
          // A cheap look at the text first; the parse below decides.
          if (!INHERITED_RE.test(rule.style.cssText || '')) return;
          const props = [...new Set(parseDecls(rule.style).flatMap((d) => longhandsOf(d.prop)))].filter((p) =>
            INHERITED_PROPS.includes(p)
          );
          if (props.length) list.push({ rule, props });
        });
        setters.set(key, list);
      }
      return setters.get(key);
    };
    const found = {};
    let left = need.slice();
    for (let a = parentOf(el); left.length && a && isEl(a); a = parentOf(a)) {
      for (const { rule, props } of settersFor(a)) {
        if (!props.some((p) => left.includes(p)) || !ruleHit(a, rule)) continue;
        for (const p of props) if (left.includes(p)) found[p] = a;
        left = left.filter((p) => !found[p]);
        if (!left.length) break;
      }
    }
    for (const p of need)
      if (found[p])
        inherited[p] = {
          value: getComputedStyle(el).getPropertyValue(p),
          inheritedFrom: lc(dom.tagName(found[p])) + (found[p].id ? '#' + found[p].id : ''),
        };
    return {
      rules: matches.map((m) => ({
        selector: m.selector,
        specificity: m.specificity.join(','),
        source: m.source,
        context: m.context,
        declarations: m.declarations,
        order: m.order,
      })),
      winners,
      variables: vars,
      inherited,
      inline,
      blockedSheets: blocked,
      fonts: fontsOf(el),
      keyframes: keyframesFor(cs.animationName),
      confidence: blocked.length
        ? prov('partial', 'observed', {
            note: plural(blocked.length, 'stylesheet') + ' could not be read, so some matching rules may be missing.',
          })
        : prov('complete for readable stylesheets', 'observed'),
      pseudoStates: prov(
        'Rules using :hover/:focus/:active are listed when their selector matches the current state; use "Force state" to toggle.',
        'observed'
      ),
    };
  }

  // Properties that inherit when nothing sets them on the element. Custom properties inherit too.
  const INHERITS_RE =
    /^(--.+|color|font(-.+)?|line-height|letter-spacing|word-spacing|white-space|text-(align|align-last|indent|transform|shadow|rendering|justify)|visibility|cursor|direction|writing-mode|quotes|tab-size|word-break|overflow-wrap|hyphens|list-style(-.+)?|caption-side|border-collapse|border-spacing|empty-cells|orphans|widows)$/;
  // Why the element has its value for one property, for the AI card's evidence: the declaration that
  // wins (!important first, then the style attribute, then specificity, then order), the other rules
  // that set it on the element, or the nearest ancestor it inherits the value from. Only reads.
  function cascadeFor(el, property) {
    const raw = String(property || '').trim();
    const prop = raw.startsWith('--') ? raw : raw.toLowerCase();
    if (!prop) throw new Error('No property given.');
    const decl = (d) => `${d.prop}: ${d.value}${d.important ? ' !important' : ''}`;
    const notes = [];
    const note = (n) => notes.includes(n) || notes.push(n);
    const inactive = (ctx) => ctx.some((c) => c.includes('(not currently active)'));
    // What the property stands for: its longhands, physical sides for logical ones. A declaration takes
    // part when it sets one of them, under its own name or as a shorthand (font, border, all).
    const keys = keysOf(el);
    const pool = prop === 'all' ? ['all'] : keys(prop, []);
    const sets = (p) => p === prop || keys(p, pool).some((k) => pool.includes(k));
    const cand = (d, index, extra) => ({ prop: d.prop, declaration: decl(d), important: d.important, index, ...extra });
    const fromInline = (e) => {
      const out = [];
      parseDecls(e.style).forEach((d, i) => sets(d.prop) && out.push(cand(d, i, { source: 'inline', specificity: [0, 0, 0], order: 0 })));
      return out;
    };
    const where = (c) => (c.source === 'inline' ? `the style attribute (${c.declaration})` : `${c.selector} { ${c.declaration} }`);
    const few = (list) => (list.length > 4 ? `${list.slice(0, 4).join(', ')} and ${list.length - 4} more` : list.join(', '));
    // The declaration that sets most of the property; ties go to the stronger one.
    const pick = (cands) => {
      const best = settle(cands, keys, pool);
      const groups = new Map();
      for (const [k, c] of best) groups.set(c, [...(groups.get(c) || []), k]);
      const order = [...groups].sort((a, b) => b[1].length - a[1].length || byRank(a[0], b[0]));
      return { top: order.length ? order[0][0] : null, rest: order.slice(1), unset: pool.filter((k) => !best.has(k)) };
    };

    const { matches, blocked } = matchedRules(el);
    const found = [];
    const asleep = [];
    for (const m of matches)
      m.declarations.forEach((d, i) => {
        if (!sets(d.prop)) return;
        if (inactive(m.context)) return asleep.push(m);
        if (m.context.some((c) => /^@(layer|container|scope)\b/.test(c)))
          note(`${m.selector} sits in ${m.context.join(' › ')}; layer, container and scope order are not taken into account.`);
        found.push(cand(d, i, { source: 'rule', selector: m.selector, specificity: m.specificity, sheet: m.source, order: m.order }));
      });
    found.push(...fromInline(el));
    if (blocked.length) note(plural(blocked.length, 'stylesheet') + ' could not be read, so a rule that sets it may be missing.');
    const computed = getComputedStyle(el).getPropertyValue(prop).trim();
    const strip = ({ order, index, prop: p, ...c }) => c;
    const { top, rest, unset } = pick(found);
    const winner = top ? strip(top) : null;
    const others = found
      .filter((c) => c !== top && c.source === 'rule')
      .sort((a, b) => a.order - b.order || a.index - b.index)
      .map(strip);
    const inline = (dom.getAttribute(el, 'style') || '').trim() || null;
    const out = { property: prop, computed, winner, others, inline, notes };
    if (top) {
      if (top.prop !== prop && !rest.length && !unset.length)
        note(
          top.prop === 'all' || longhandsOf(top.prop).length > 1
            ? `${top.declaration} is a shorthand; it sets ${prop} too.`
            : `${top.declaration} is the same property as ${prop} for this element's writing mode and direction.`
        );
      for (const [c, ks] of rest) note(`${few(ks)} ${ks.length > 1 ? 'come' : 'comes'} from ${where(c)}.`);
      if (unset.length) note(`Nothing on this element sets ${few(unset)}; ${unset.length > 1 ? 'those parts keep' : 'that part keeps'} the default or inherited value.`);
      return out;
    }
    // A rule that would set it if its @media or @supports block applied now.
    for (const m of asleep)
      note(`${m.selector} sets ${prop} only inside ${m.context.filter((c) => c.includes('(not currently active)')).map((c) => c.replace(' (not currently active)', '')).join(' › ')}, which does not apply now.`);
    if (!INHERITS_RE.test(prop)) {
      note(`No rule on the page sets ${prop} on this element; the value is the browser's default.`);
      return out;
    }
    // The nearest ancestor that sets it. Only rules that set the property are tested against the
    // ancestors, collected once per tree: testing every rule on every ancestor is slow on big pages.
    // The names in a rule's text are looked at before it is parsed.
    const named = new Map();
    const setters = new Map();
    const settersFor = (a) => {
      const root = a.getRootNode && dom.getRootNode(a);
      const key = root && root.styleSheets ? root : document;
      if (!setters.has(key)) {
        const list = [];
        eachStyleRule(a, (rule, ctx, sheet, si, order) => {
          if (inactive(ctx)) return;
          const names = (rule.style.cssText || '').match(/(?:^|;)\s*[-\w]+(?=\s*:)/g) || [];
          if (!names.some((n) => {
            n = n.replace(/^;?\s*/, '');
            if (!named.has(n)) named.set(n, sets(n));
            return named.get(n);
          })) return;
          const ds = [];
          parseDecls(rule.style).forEach((d, index) => sets(d.prop) && ds.push({ d, index }));
          if (ds.length) list.push({ rule, ds, order });
        });
        setters.set(key, list);
      }
      return setters.get(key);
    };
    for (let a = parentOf(el); a && isEl(a); a = parentOf(a)) {
      const cands = fromInline(a);
      for (const { rule, ds, order } of settersFor(a)) {
        const hit = ruleHit(a, rule);
        if (hit) for (const { d, index } of ds) cands.push(cand(d, index, { source: 'rule', selector: hit.s, specificity: hit.spec, order }));
      }
      if (!cands.length) continue;
      const { top } = pick(cands);
      const name = lc(dom.tagName(a)) + (a.id ? '#' + a.id : '');
      // A browser default on the element (a link's colour, a button's font) stops inheritance.
      if (getComputedStyle(a).getPropertyValue(prop).trim() !== computed) {
        note(`${name} sets ${prop}, but this element has another value, most likely from the browser's default style.`);
        return out;
      }
      out.winner = {
        source: 'inherited',
        selector: top.source === 'inline' ? name + '[style]' : top.selector,
        declaration: top.declaration,
        specificity: top.specificity,
        important: top.important,
        from: name,
      };
      return out;
    }
    note(`No rule on the page sets ${prop} here or on an ancestor; the value is the browser's default.`);
    return out;
  }

  function fontsOf(el) {
    const cs = getComputedStyle(el);
    const fams = cs.fontFamily.split(',').map((f) => f.trim().replace(/^["']|["']$/g, ''));
    const faces = [];
    for (const sheet of allSheets(document)) {
      let rules;
      try {
        rules = sheet.cssRules;
      } catch (_) {
        continue;
      }
      for (const r of rules)
        if (r.type === 5) {
          const fam = r.style.getPropertyValue('font-family').replace(/^["']|["']$/g, '');
          if (fams.includes(fam))
            faces.push({
              family: fam,
              src: clip(r.style.getPropertyValue('src'), 300),
              weight: r.style.getPropertyValue('font-weight'),
              style: r.style.getPropertyValue('font-style'),
            });
        }
    }
    const loaded = [];
    try {
      document.fonts.forEach((f) => {
        if (fams.includes(f.family.replace(/^["']|["']$/g, '')) && f.status === 'loaded')
          loaded.push({ family: f.family, weight: f.weight, style: f.style });
      });
    } catch (_) {
      /* document.fonts can be unavailable; return what was collected */
    }
    return { stack: fams, fontFaceRules: faces, loadedFaces: loaded };
  }
  function keyframesFor(names) {
    if (!names || names === 'none') return [];
    const want = names.split(',').map((s) => s.trim());
    const out = [];
    for (const sheet of allSheets(document)) {
      let rules;
      try {
        rules = sheet.cssRules;
      } catch (_) {
        continue;
      }
      for (const r of rules)
        if (r.type === 7 && want.includes(r.name)) out.push({ name: r.name, css: clip(r.cssText, 5000) });
    }
    return out;
  }

  function computedAll(h) {
    const el = target(h);
    const cs = getComputedStyle(el);
    const o = {};
    for (let i = 0; i < cs.length; i++) o[cs[i]] = cs.getPropertyValue(cs[i]);
    return o;
  }

  // live edit with undo/redo + change tracking
  function ensureStyleEl() {
    // The page can remove the override sheet; put the same element back so edits keep applying.
    if (state.styleEl && !state.styleEl.isConnected) document.documentElement.appendChild(state.styleEl);
    if (!state.styleEl) {
      state.styleEl = document.createElement('style');
      state.styleEl.id = '__df_overrides';
      document.documentElement.appendChild(state.styleEl);
    }
  }
  function applyOp(op, dir) {
    // op kinds: style, text, html, attr, remove, hide, css-rule
    const el = op.h ? byHandle(op.h) : null;
    const v = dir === 'undo' ? 'before' : 'after';
    if (op.kind === 'style') {
      if (!el) throw new Error('Element no longer exists');
      const val = op[v];
      // Live edits win with !important; undo restores the declaration's original priority.
      const prio = dir === 'undo' ? op.beforePriority || '' : 'important';
      if (val == null || val === '') el.style.removeProperty(op.prop);
      else el.style.setProperty(op.prop, val, prio);
    } else if (op.kind === 'text') {
      if (!el) throw new Error('Element no longer exists');
      if (dir === 'undo') el.innerHTML = op.beforeHTML;
      else el.textContent = op.after;
    } else if (op.kind === 'html') {
      if (!el) throw new Error('Element no longer exists');
      el.innerHTML = op[v];
    } else if (op.kind === 'attr') {
      if (!el) throw new Error('Element no longer exists');
      if (op[v] == null) dom.removeAttribute(el, op.prop);
      else dom.setAttribute(el, op.prop, op[v]);
    } else if (op.kind === 'css-rule') {
      ensureStyleEl();
      state.styleEl.textContent = op[v] || '';
    } else if (op.kind === 'remove') {
      // byHandle() ignores detached nodes, so redo has to use the node kept on the op itself.
      const node = op._node || el;
      if (dir === 'do') {
        if (!node || !node.isConnected) throw new Error('Element no longer exists');
        op._parent = dom.parentNode(node);
        op._next = dom.nextSibling(node);
        dom.remove(node);
      } else if (op._parent) {
        const next = op._next && dom.parentNode(op._next) === op._parent ? op._next : null;
        op._parent.insertBefore(node, next);
      }
    } else if (op.kind === 'hide') {
      if (!el) throw new Error('Element no longer exists');
      if (dir === 'undo') {
        if (op.before) el.style.setProperty('visibility', op.before, op.beforePriority);
        else el.style.removeProperty('visibility');
      } else el.style.setProperty('visibility', 'hidden', 'important');
    }
  }
  function doOp(op) {
    if (op.kind === 'remove') {
      const el = byHandle(op.h);
      if (!el) throw new Error('Element no longer exists');
      op._node = el;
    }
    applyOp(op, 'do');
    state.undo.push(op);
    state.redo.length = 0;
    if (state.changeLog.length > 500) state.changeLog.splice(0, 100);
    if (state.undo.length > 1000) state.undo.splice(0, 200);
    state.changeLog.push({
      t: Date.now(),
      kind: op.kind,
      h: op.h,
      prop: op.prop,
      before: clip(op.before, 500),
      after: clip(op.after, 500),
      selector: op.selector,
    });
    return history();
  }
  function edit(spec) {
    const el = spec.h ? target(spec.h) : state.selected;
    if (!el) throw new Error('Nothing selected');
    const h = handleOf(el);
    const sel = (selectorsFor(el)[0] || {}).selector;
    let op;
    if (spec.kind === 'style') {
      const prop = String(spec.prop || '').trim();
      if (!prop) throw new Error('Enter a CSS property name.');
      if (spec.value && !prop.startsWith('--') && !CSS.supports(prop, spec.value))
        throw new Error(
          `The browser rejects "${prop}: ${spec.value}" (typo or unsupported value).`
        );
      op = {
        kind: 'style',
        h,
        prop,
        before: el.style.getPropertyValue(prop),
        beforePriority: el.style.getPropertyPriority(prop),
        after: spec.value,
        selector: sel,
      };
    } else if (spec.kind === 'hide')
      op = {
        kind: 'hide',
        h,
        prop: 'visibility',
        before: el.style.getPropertyValue('visibility'),
        beforePriority: el.style.getPropertyPriority('visibility'),
        after: 'hidden',
        selector: sel,
      };
    else if (spec.kind === 'text')
      op = {
        kind: 'text',
        h,
        before: dom.textContent(el),
        beforeHTML: el.innerHTML,
        after: spec.value,
        selector: sel,
      };
    else if (spec.kind === 'html')
      // Assigning innerHTML from a string would run event-handler attributes, which the attr kind
      // refuses. No panel needs it, so it is not offered.
      throw new Error('Replacing HTML is not supported; edit text or attributes instead.');
    else if (spec.kind === 'attr') {
      const name = String(spec.prop || '').trim();
      if (!/^[^\s"'>/=]+$/.test(name)) throw new Error('Invalid attribute name.');
      if (/^on/i.test(name))
        throw new Error('Event handler attributes are not editable here (they would run code).');
      op = {
        kind: 'attr',
        h,
        prop: name,
        before: dom.getAttribute(el, name),
        after: spec.value,
        selector: sel,
      };
    } else if (spec.kind === 'remove')
      op = { kind: 'remove', h, before: el.outerHTML, after: '', selector: sel };
    else if (spec.kind === 'css-rule') {
      ensureStyleEl();
      op = {
        kind: 'css-rule',
        before: dom.textContent(state.styleEl),
        after: spec.value,
        selector: '(override stylesheet)',
      };
    } else throw new Error('Unknown edit kind ' + spec.kind);
    if (spec.kind === 'css-rule') {
      // validate CSS before applying
      const txt = String(spec.value || '');
      let dep = 0,
        qq = null,
        com = false;
      for (let i = 0; i < txt.length; i++) {
        const c = txt[i],
          n = txt[i + 1];
        if (com) {
          if (c === '*' && n === '/') {
            com = false;
            i++;
          }
          continue;
        }
        if (qq) {
          if (c === '\\') i++;
          else if (c === qq) qq = null;
          continue;
        }
        if (c === '/' && n === '*') {
          com = true;
          i++;
          continue;
        }
        if (c === '"' || c === "'") {
          qq = c;
          continue;
        }
        if (c === '{') dep++;
        if (c === '}') {
          dep--;
          if (dep < 0) throw new Error('Invalid CSS: unmatched }');
        }
      }
      if (dep !== 0) throw new Error('Invalid CSS: ' + plural(dep, 'unclosed { block'));
      if (qq || com) throw new Error('Invalid CSS: unterminated ' + (com ? 'comment' : 'string'));
      if (txt.trim()) {
        const probe = new CSSStyleSheet();
        probe.replaceSync(txt);
        if (!probe.cssRules.length)
          throw new Error('Invalid CSS: the browser parsed no valid rules from this text.');
      }
    }
    return doOp(op);
  }
  function history() {
    return { undo: state.undo.length, redo: state.redo.length, log: state.changeLog.slice(-100) };
  }
  function undo() {
    const op = state.undo[state.undo.length - 1];
    if (!op) throw new Error('Nothing to undo');
    applyOp(op, 'undo'); // if this throws (the element is gone) the op stays on the stack
    state.undo.pop();
    state.redo.push(op);
    state.changeLog.push({
      t: Date.now(),
      kind: 'undo:' + op.kind,
      prop: op.prop,
      selector: op.selector,
    });
    return history();
  }
  function redo() {
    const op = state.redo[state.redo.length - 1];
    if (!op) throw new Error('Nothing to redo');
    applyOp(op, 'do');
    state.redo.pop();
    state.undo.push(op);
    return history();
  }
  function resetAll() {
    while (state.undo.length) {
      const op = state.undo.pop();
      try {
        applyOp(op, 'undo');
      } catch (_) {
        /* the element is gone, so there is nothing left to revert */
      }
    }
    state.redo.length = 0;
    if (state.styleEl) state.styleEl.textContent = '';
    state.changeLog.push({ t: Date.now(), kind: 'reset-all' });
    return history();
  }
  function patch() {
    // Page-controlled text goes into comments; it must not be able to close one and add CSS.
    const cm = (v) => String(v == null ? '' : v).replace(/\*\//g, '* /').replace(/[\r\n]+/g, ' ');
    const lines = [];
    for (const op of state.undo) {
      if (op.kind === 'style')
        lines.push(
          `${cm(op.selector)} { ${cm(op.prop)}: ${cm(op.after)}; } /* was: ${cm(op.before) || '(unset)'} */`
        );
      else if (op.kind === 'css-rule') lines.push('/* override stylesheet */\n' + op.after);
      else if (op.kind === 'text')
        lines.push(
          `/* text @ ${cm(op.selector)}\n--- ${cm(clip(op.before, 200))}\n+++ ${cm(clip(op.after, 200))} */`
        );
      else if (op.kind === 'attr')
        lines.push(`/* attr ${cm(op.prop)} @ ${cm(op.selector)}: ${cm(op.before)} -> ${cm(op.after)} */`);
      else if (op.kind === 'remove') lines.push(`/* removed ${cm(op.selector)} */`);
      else if (op.kind === 'hide') lines.push(`${cm(op.selector)} { visibility: hidden; }`);
      else if (op.kind === 'html') lines.push(`/* innerHTML replaced @ ${cm(op.selector)} */`);
    }
    return { count: state.undo.length, patch: lines.join('\n') };
  }
  function forceState(h, st, on) {
    // Real :hover/:focus forcing needs the debugger permission, which we don't ask for.
    // Instead, copy the matching :state declarations into the override sheet.
    const el = target(h);
    if (!['hover', 'focus', 'active', 'focus-visible', 'focus-within'].includes(st)) throw new Error('Unsupported state: ' + st);
    const pseudo = ':' + st;
    let css = '';
    for (const sheet of allSheets(document)) {
      let rules;
      try {
        rules = sheet.cssRules;
      } catch (_) {
        continue;
      }
      for (const r of rules)
        if (r.type === 1 && r.selectorText.includes(pseudo)) {
          const sels = r.selectorText
            .split(',')
            .map((s) => s.trim())
            .filter((s) => s.includes(pseudo));
          sels.forEach((s) => {
            // Drop the pseudo-class only where it is a whole token (":hover", not ":hover-intent").
            const base = s.replace(new RegExp(pseudo + '(?![\\w-])', 'g'), '') || '*';
            if (!safe(() => dom.matches(el, base), false)) return;
            // Declarations that are already !important must not get a second "!important".
            const decls = parseDecls(r.style)
              .map((d) => `${d.prop}: ${d.value} !important;`)
              .join(' ');
            if (decls) css += `${base} { ${decls} }\n`;
          });
        }
    }
    if (!css)
      return {
        applied: false,
        note: 'No ' + pseudo + ' rules match this element in readable stylesheets.',
      };
    ensureStyleEl();
    return {
      applied: true,
      css,
      note:
        'Emulated by applying the :' +
        st +
        ' declarations as overrides. Stored in the Override CSS tab as a preview, not a native state.',
    };
  }

  // Mutation tracking lives in agent/mutations.js.

  // scripts / JS analysis
  function scriptsInfo() {
    const out = [];
    document.querySelectorAll('script').forEach((s, i) => {
      const src = s.src || null;
      const code = dom.textContent(s) || '';
      const minified =
        code.length > 500 &&
        (code.split('\n').length < 5 || code.length / Math.max(1, code.split('\n').length) > 300);
      out.push({
        index: i,
        kind: src ? 'external' : 'inline',
        type: s.type || 'classic',
        module: s.type === 'module',
        async: s.async,
        defer: s.defer,
        src,
        size: src ? null : code.length,
        minified: src
          ? prov('unknown without fetching', 'unavailable')
          : prov(minified, 'inferred'),
        sourceMapComment:
          !src && /\/\/[#@] sourceMappingURL=/.test(code)
            ? clip((code.match(/sourceMappingURL=(\S{1,2000})/) || [])[1], 300)
            : null,
        preview: src ? null : clip(code.trim(), 300),
        dynamic: !!s.__dfDyn,
      });
    });
    const res = performance
      .getEntriesByType('resource')
      .filter((r) => r.initiatorType === 'script' || /\.m?js(\?|$)/.test(r.name))
      .map((r) => ({
        url: r.name,
        transferSize: r.transferSize,
        duration: Math.round(r.duration),
      }));
    return {
      scripts: out,
      loaded: res,
      availability: {
        inlineSource: 'available',
        externalSource:
          'Not readable from the page for cross-origin scripts; fetched on demand with host permission only for the active site.',
        serverSide: 'unavailable',
      },
    };
  }

  // Accessibility
  function luminance(r, g, b) {
    const a = [r, g, b].map((v) => {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2];
  }
  // Computed colours keep the author's colour space, so a Tailwind 4 page reports oklch() and oklab().
  // Painting the colour on a detached 1x1 canvas lets Chrome do the conversion to sRGB for any syntax.
  const colourCache = new Map();
  let colourCtx = null;
  function parseRGBA(s) {
    const m = (s || '').match(/^rgba?\(([^)]+)\)$/);
    if (m) {
      const p = m[1]
        .split(/[ ,/]+/)
        .filter(Boolean)
        .map(parseFloat);
      return { r: p[0], g: p[1], b: p[2], a: p[3] == null || isNaN(p[3]) ? 1 : p[3] };
    }
    if (!s || s.length > 200) return null;
    if (colourCache.has(s)) return colourCache.get(s);
    let out = null;
    try {
      colourCtx = colourCtx || document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      colourCtx.clearRect(0, 0, 1, 1);
      colourCtx.fillStyle = '#010203';
      colourCtx.fillStyle = s;
      // An unparsable value leaves the sentinel in place.
      if (colourCtx.fillStyle !== '#010203' || /^#010203$/i.test(s)) {
        colourCtx.fillRect(0, 0, 1, 1);
        const d = colourCtx.getImageData(0, 0, 1, 1).data;
        const a = d[3] / 255;
        // getImageData returns un-premultiplied values, so a fully transparent pixel has no colour.
        out = a === 0 ? { r: 0, g: 0, b: 0, a: 0 } : { r: d[0], g: d[1], b: d[2], a };
      }
    } catch (_) {
      out = null;
    }
    colourCache.set(s, out);
    return out;
  }
  function effectiveBg(el) {
    let c = el;
    let layers = [];
    while (c && isEl(c)) {
      const cs = getComputedStyle(c);
      if (cs.backgroundImage !== 'none')
        return { unknown: true, reason: 'background image/gradient' };
      const bg = parseRGBA(cs.backgroundColor);
      if (bg && bg.a > 0) {
        layers.push(bg);
        if (bg.a >= 1) break;
      }
      c = parentOf(c);
    }
    let base = { r: 255, g: 255, b: 255 };
    for (let i = layers.length - 1; i >= 0; i--) {
      const l = layers[i];
      base = {
        r: l.r * l.a + base.r * (1 - l.a),
        g: l.g * l.a + base.g * (1 - l.a),
        b: l.b * l.a + base.b * (1 - l.a),
      };
    }
    return base;
  }
  function contrastOf(el) {
    const cs = getComputedStyle(el);
    const fg = parseRGBA(cs.color);
    // Gradient text: the glyphs are cut out of a background image, and the text colour is see-through.
    const fill = parseRGBA(cs.webkitTextFillColor || cs.color);
    if ((fill && fill.a === 0) || (fg && fg.a === 0) || /\btext\b/.test(cs.backgroundClip || cs.webkitBackgroundClip || ''))
      return { unknown: true, reason: 'see-through text' };
    const bg = effectiveBg(el);
    if (!fg || bg.unknown) return { unknown: true, reason: bg.reason || 'unparsable color' };
    const fgc =
      fg.a < 1
        ? {
            r: fg.r * fg.a + bg.r * (1 - fg.a),
            g: fg.g * fg.a + bg.g * (1 - fg.a),
            b: fg.b * fg.a + bg.b * (1 - fg.a),
          }
        : fg;
    const l1 = luminance(fgc.r, fgc.g, fgc.b),
      l2 = luminance(bg.r, bg.g, bg.b);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const size = parseFloat(cs.fontSize),
      bold = parseInt(cs.fontWeight, 10) >= 700;
    const large = size >= 24 || (size >= 18.66 && bold);
    const hx = (c) =>
      '#' +
      [c.r, c.g, c.b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
    // ratio is rounded for display; `exact` is what is compared with the requirement, so 4.496 (shown
    // as 4.5) does not pass AA.
    return { ratio: Math.round(ratio * 100) / 100, exact: ratio, large, required: large ? 3 : 4.5, fg: hx(fgc), bg: hx(bg) };
  }

  // Every distinct text-colour / background pair on the page (or inside one element), worst first.
  // Pairs whose background is an image or gradient cannot be measured and are only counted.
  function contrastScan(h) {
    const root = h ? target(h) : document.body || document.documentElement;
    const pairs = new Map();
    const seen = new Set();
    let scanned = 0,
      unknown = 0;
    const unknownWhy = {};
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n && scanned < 4000; n = walker.nextNode()) {
      if (!n.nodeValue.trim()) continue;
      const el = dom.parentElement(n);
      if (!el || seen.has(el) || kit.isOwn(el)) continue;
      seen.add(el);
      const tn = lc(dom.tagName(el));
      if (tn === 'script' || tn === 'style' || tn === 'noscript' || tn === 'template') continue;
      if (!visible(el)) continue;
      scanned++;
      const c = contrastOf(el);
      if (c.unknown) {
        unknown++;
        unknownWhy[c.reason] = (unknownWhy[c.reason] || 0) + 1;
        continue;
      }
      const key = c.fg + '|' + c.bg + '|' + (c.large ? 'L' : 'N');
      let e = pairs.get(key);
      if (!e) {
        e = {
          fg: c.fg,
          bg: c.bg,
          large: c.large,
          ratio: c.ratio,
          exact: c.exact,
          required: c.required,
          count: 0,
          h: handleOf(el),
          sample: clip(n.nodeValue.trim(), 60),
          selector: (selectorsFor(el)[0] || {}).selector,
        };
        pairs.set(key, e);
      }
      e.count++;
    }
    return {
      scanned,
      unknown,
      unknownWhy,
      scope: h ? kit.label(root) : 'page',
      pairs: [...pairs.values()].sort((a, b) => a.ratio - b.ratio).slice(0, 300),
      provenance: 'observed (computed colours of visible text)',
    };
  }
  function visible(el) {
    const cs = getComputedStyle(el);
    const r = dom.getBoundingClientRect(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && (r.width > 0 || r.height > 0);
  }

  function accessibilityAudit(h) {
    const root = h ? target(h) : document.documentElement;
    const issues = [];
    const add = (sev, rule, el, msg, fix, extra) =>
      issues.push({
        severity: sev,
        rule,
        selector: (selectorsFor(el)[0] || {}).selector,
        h: handleOf(el),
        message: msg,
        fix,
        snippet: clip(el.outerHTML, 160),
        ...extra,
      });
    const all = [root, ...dom.querySelectorAll(root, '*')];
    let checked = 0;
    for (const el of all.slice(0, MAX_NODES)) {
      checked++;
      const t = lc(dom.tagName(el));
      if (t === 'img' && !dom.hasAttribute(el, 'alt') && dom.getAttribute(el, 'role') !== 'presentation')
        add(
          'error',
          'img-alt',
          el,
          'Image has no alt attribute.',
          'Add alt="description", or alt="" if purely decorative.'
        );
      if (t === 'button' || dom.getAttribute(el, 'role') === 'button') {
        if (!a11yInfo(el).accessibleName.value)
          add(
            'error',
            'button-name',
            el,
            'Button has no accessible name.',
            'Add visible text, aria-label, or aria-labelledby.'
          );
      }
      if (t === 'a') {
        if (!dom.hasAttribute(el, 'href') && !dom.getAttribute(el, 'role'))
          add(
            'warn',
            'link-href',
            el,
            'Anchor without href is not keyboard focusable or announced as a link.',
            'Add href or use a <button>.'
          );
        else if (!a11yInfo(el).accessibleName.value && !dom.querySelector(el, 'img[alt]'))
          add(
            'error',
            'link-name',
            el,
            'Link has no discernible text.',
            'Add text content or aria-label.'
          );
      }
      if (
        /^(input|select|textarea)$/.test(t) &&
        !/^(hidden|submit|button|reset|image)$/.test(lc(el.type))
      ) {
        if (!a11yInfo(el).accessibleName.value)
          add(
            'error',
            'form-label',
            el,
            'Form control has no label.',
            'Associate a <label for>, wrap with <label>, or add aria-label.'
          );
      }
      if (dom.hasAttribute(el, 'aria-labelledby'))
        dom.getAttribute(el, 'aria-labelledby')
          .split(/\s+/)
          .forEach((id) => {
            if (!document.getElementById(id))
              add(
                'error',
                'aria-ref',
                el,
                'aria-labelledby references missing id "' + id + '".',
                'Fix or remove the reference.'
              );
          });
      if (dom.hasAttribute(el, 'aria-describedby'))
        dom.getAttribute(el, 'aria-describedby')
          .split(/\s+/)
          .forEach((id) => {
            if (!document.getElementById(id))
              add(
                'error',
                'aria-ref',
                el,
                'aria-describedby references missing id "' + id + '".',
                'Fix or remove the reference.'
              );
          });
      if (
        dom.getAttribute(el, 'aria-hidden') === 'true' &&
        dom.matches(el, 'a,button,input,select,textarea,[tabindex]:not([tabindex="-1"])')
      )
        add(
          'error',
          'aria-hidden-focusable',
          el,
          'Focusable element is hidden from assistive tech.',
          'Remove aria-hidden or make it non-focusable.'
        );
      if (dom.hasAttribute(el, 'tabindex') && parseInt(dom.getAttribute(el, 'tabindex'), 10) > 0)
        add(
          'warn',
          'tabindex-positive',
          el,
          'Positive tabindex disrupts natural tab order.',
          'Use tabindex="0" or restructure DOM order.'
        );
      if (
        (el.onclick || dom.hasAttribute(el, 'onclick')) &&
        !dom.matches(el, 'a[href],button,input,select,textarea,summary,[tabindex],[role=button],[role=link]')
      )
        add(
          'warn',
          'click-not-keyboard',
          el,
          'Click handler on a non-interactive element: not keyboard accessible.',
          'Use <button> or add role, tabindex="0" and key handlers.'
        );
      if (el.hasChildNodes() && visible(el)) {
        const direct = [...dom.childNodes(el)].some((n) => dom.nodeType(n) === 3 && dom.textContent(n).trim());
        if (direct) {
          const c = contrastOf(el);
          if (!c.unknown && c.exact < c.required)
            add(
              'warn',
              'color-contrast',
              el,
              `Contrast ${c.ratio}:1 is below ${c.required}:1.`,
              'Darken text or lighten background to reach ' + c.required + ':1.',
              // The measured pair, so the panel can compute a colour that passes.
              { contrast: { fg: c.fg, bg: c.bg, ratio: c.ratio, required: c.required } }
            );
        }
      }
    }
    const heads = [...dom.querySelectorAll(root, 'h1,h2,h3,h4,h5,h6')].filter(visible);
    let prev = 0;
    heads.forEach((hd) => {
      const l = parseInt(dom.tagName(hd)[1], 10);
      if (prev && l > prev + 1)
        add(
          'warn',
          'heading-order',
          hd,
          `Heading jumps from h${prev} to h${l}.`,
          'Do not skip heading levels.'
        );
      prev = l;
    });
    if (root === document.documentElement) {
      if (!document.documentElement.lang)
        issues.push({
          severity: 'error',
          rule: 'html-lang',
          message: '<html> has no lang attribute.',
          fix: 'Add lang="en" (or the right language).',
        });
      if (!document.title)
        issues.push({
          severity: 'error',
          rule: 'doc-title',
          message: 'Document has no <title>.',
          fix: 'Add a descriptive title.',
        });
      if (heads.filter((x) => dom.tagName(x) === 'H1').length !== 1)
        issues.push({
          severity: 'warn',
          rule: 'h1-count',
          message: `Page has ${heads.filter((x) => dom.tagName(x) === 'H1').length} h1 elements.`,
          fix: 'Use exactly one h1.',
        });
      if (!document.querySelector('main,[role=main]'))
        issues.push({
          severity: 'warn',
          rule: 'landmark-main',
          message: 'No <main> landmark.',
          fix: 'Wrap primary content in <main>.',
        });
    }
    return {
      issues,
      checked,
      truncated: all.length > MAX_NODES,
      summary: {
        error: issues.filter((i) => i.severity === 'error').length,
        warn: issues.filter((i) => i.severity === 'warn').length,
      },
      limits: [
        'Contrast is skipped for elements over images/gradients.',
        'Keyboard operability and focus order cannot be fully verified statically; only structural indicators are checked.',
        'Accessible names are approximated, not read from the browser accessibility tree.',
      ],
    };
  }

  // Performance
  function performanceAudit() {
    const nav = performance.getEntriesByType('navigation')[0];
    const res = performance.getEntriesByType('resource');
    const byType = {};
    res.forEach((r) => {
      const t = r.initiatorType || 'other';
      byType[t] = byType[t] || { count: 0, transfer: 0, decoded: 0 };
      byType[t].count++;
      byType[t].transfer += r.transferSize || 0;
      byType[t].decoded += r.decodedBodySize || 0;
    });
    const big = res
      .filter((r) => (r.transferSize || r.decodedBodySize) > 200 * 1024)
      .map((r) => ({ url: r.name, kb: Math.round((r.transferSize || r.decodedBodySize) / 1024) }))
      .sort((a, b) => b.kb - a.kb)
      .slice(0, 15);
    const slow = res
      .filter((r) => r.duration > 800)
      .map((r) => ({ url: r.name, ms: Math.round(r.duration) }))
      .sort((a, b) => b.ms - a.ms)
      .slice(0, 15);
    const domCount = document.getElementsByTagName('*').length;
    let maxDepth = 0;
    const w = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT);
    let n = 0;
    while (w.nextNode() && n++ < MAX_NODES) {
      let d = 0,
        c = w.currentNode;
      while (dom.parentElement(c)) {
        d++;
        c = dom.parentElement(c);
      }
      if (d > maxDepth) maxDepth = d;
    }
    const tips = [];
    if (domCount > 1500)
      tips.push(
        `The page has ${domCount} elements; Lighthouse warns above about 1,500. A long list could draw only the rows on screen.`
      );
    if (maxDepth > 32) tips.push(`DOM depth is ${maxDepth}; deep trees slow style/layout.`);
    big.forEach((b) => tips.push(`Large resource (${b.kb} KB): ${b.url}`));
    const imgs = [...document.images];
    const noDim = imgs.filter(
      (i) => !dom.getAttribute(i, 'width') && !dom.getAttribute(i, 'height') && !i.style.aspectRatio
    ).length;
    if (noDim) tips.push(`${plural(noDim, 'image')} without width/height, which can cause layout shift.`);
    const lazyMiss = imgs.filter(
      (i) => dom.getBoundingClientRect(i).top > innerHeight * 2 && i.loading !== 'lazy'
    ).length;
    if (lazyMiss) tips.push(`${plural(lazyMiss, 'below-the-fold image')} without loading="lazy".`);
    const blocking = [
      ...document.querySelectorAll('head script[src]:not([async]):not([defer]):not([type=module])'),
    ].length;
    if (blocking) tips.push(`${plural(blocking, 'render-blocking script')} in <head>; add defer or async.`);
    const paints = {};
    performance.getEntriesByType('paint').forEach((p) => {
      paints[p.name] = Math.round(p.startTime);
    });
    return {
      timing: nav
        ? {
            domContentLoaded: Math.round(nav.domContentLoadedEventEnd),
            load: Math.round(nav.loadEventEnd),
            ttfb: Math.round(nav.responseStart),
            transferSize: nav.transferSize,
          }
        : null,
      paints,
      domCount,
      maxDepth,
      resourceCount: res.length,
      byType,
      big,
      slow,
      tips,
      longTasks: prov(
        window.__dfLongTasks ||
          'not measured yet: press Start observing long tasks below, use the page, then run Performance again',
        window.__dfLongTasks ? 'observed' : 'unavailable'
      ),
      note: 'Files from other sites report a size of 0 unless they send Timing-Allow-Origin, so the totals can be too low.',
    };
  }
  function observeLongTasks() {
    if (window.__dfLT) return { observing: true, tasks: window.__dfLongTasks || [] };
    window.__dfLongTasks = [];
    try {
      window.__dfLT = new PerformanceObserver((l) =>
        l.getEntries().forEach((e) => {
          if (window.__dfLongTasks.length < 200)
            window.__dfLongTasks.push({
              start: Math.round(e.startTime),
              ms: Math.round(e.duration),
            });
        })
      );
      window.__dfLT.observe({ type: 'longtask', buffered: true });
    } catch (e) {
      window.__dfLT = null;
      window.__dfLongTasks = null;
      throw new Error('Long Task API not available here: ' + e.message);
    }
    return { observing: true, tasks: [] };
  }

  // Security
  function securityAudit() {
    const issues = [];
    const add = (sev, rule, msg, detail) =>
      issues.push({ severity: sev, rule, message: msg, detail });
    if (location.protocol === 'http:') add('error', 'insecure-page', 'Page is served over HTTP.');
    performance.getEntriesByType('resource').forEach((r) => {
      if (location.protocol === 'https:' && r.name.startsWith('http://'))
        add('error', 'mixed-content', 'Mixed content resource', r.name);
    });
    document.querySelectorAll('[src],[href],[action]').forEach((el) => {
      const u = dom.getAttribute(el, 'src') || dom.getAttribute(el, 'href') || dom.getAttribute(el, 'action');
      if (u && /^http:\/\//i.test(u) && location.protocol === 'https:')
        add('warn', 'http-url', 'http:// URL in markup', `<${lc(dom.tagName(el))}> ${clip(u, 120)}`);
      if (u && /^\s*javascript:/i.test(u))
        // eslint-disable-next-line no-script-url -- this is the pattern for DETECTING javascript: addresses, not one
        add('warn', 'javascript-url', 'javascript: URL', `<${lc(dom.tagName(el))}> ${clip(u, 120)}`);
    });
    // Browsers (Chrome 88+, Firefox 79+, Safari 12.1+) give target=_blank links noopener by default,
    // so a missing rel=noopener on _blank is no longer a finding. The opener is still exposed to a
    // cross-origin page when rel=opener turns it back on, or when the target is a named window
    // (target="somename"), which never got the implicit protection.
    document.querySelectorAll('a[target][href]').forEach((a) => {
      const dest = safe(() => new URL(a.href, location.href));
      if (!dest || !/^https?:$/.test(dest.protocol) || dest.origin === location.origin) return;
      const rel = (dom.getAttribute(a, 'rel') || '').toLowerCase().split(/\s+/);
      const target = (dom.getAttribute(a, 'target') || '').toLowerCase();
      if (rel.includes('noopener') || rel.includes('noreferrer')) return;
      if (rel.includes('opener') && target !== '_self' && target !== '_parent' && target !== '_top')
        add('warn', 'opener-exposed', 'rel=opener gives the linked page window.opener', clip(a.href, 100));
      else if (!['_blank', '_self', '_parent', '_top'].includes(target))
        add('warn', 'named-target-opener', 'Named target without rel=noopener', clip(a.href, 100));
    });
    let inl = 0;
    document.querySelectorAll('*').forEach((el) => {
      for (const a of dom.attributes(el)) if (/^on/i.test(a.name)) inl++;
    });
    if (inl)
      add(
        'info',
        'inline-handlers',
        plural(inl, 'inline event handler attribute'),
        'Prevents a strict CSP without unsafe-inline.'
      );
    document.querySelectorAll('form').forEach((f) => {
      if (dom.querySelector(f, 'input[type=password]') && (dom.formAction(f) || '').startsWith('http://'))
        add('error', 'password-http', 'Password form posts over HTTP', dom.formAction(f));
      if (dom.querySelector(f, 'input[type=password]') && dom.formAutocomplete(f) === 'off')
        add('info', 'autocomplete-off', 'Password form disables autocomplete');
    });
    const ext = new Set();
    document.querySelectorAll('script[src]').forEach((s) => {
      const u = safe(() => new URL(s.src));
      if (u && u.origin !== location.origin) {
        ext.add(u.host);
        if (!s.integrity)
          add('info', 'sri-missing', 'Third-party script without Subresource Integrity', s.src);
      }
    });
    document.querySelectorAll('iframe').forEach((f) => {
      if (
        !dom.hasAttribute(f, 'sandbox') &&
        safe(() => new URL(f.src).origin !== location.origin, false)
      )
        add('info', 'iframe-sandbox', 'Cross-origin iframe without sandbox', clip(f.src, 100));
    });
    const secretRe =
      /(api[_-]?key|secret|token|passwd|password)\s*[:=]\s*['"][A-Za-z0-9_-]{16,}['"]/i;
    document.querySelectorAll('script:not([src])').forEach((s) => {
      const m = (dom.textContent(s) || '').match(secretRe);
      if (m)
        add(
          'warn',
          'possible-secret',
          'Possible hard-coded credential-like string in inline script',
          clip(m[0].replace(/(['"])[A-Za-z0-9_-]{16,}\1/, '$1[redacted]$1'), 80)
        );
    });
    const sinks = [];
    document.querySelectorAll('script:not([src])').forEach((s) => {
      const c = dom.textContent(s) || '';
      ['innerHTML', 'document.write', 'eval(', 'outerHTML', 'insertAdjacentHTML'].forEach((k) => {
        if (c.includes(k)) sinks.push(k);
      });
    });
    if (sinks.length)
      add(
        'info',
        'dom-sinks',
        'Inline scripts reference DOM injection sinks',
        [...new Set(sinks)].join(', ') + ' (patterns only, not proof of a vulnerability)'
      );
    const meta = document.querySelector('meta[http-equiv="Content-Security-Policy" i]');
    return {
      issues,
      thirdPartyHosts: [...ext],
      csp: meta
        ? prov(meta.content, 'observed')
        : prov(
            'No CSP <meta>. A CSP delivered as an HTTP header is checked in the Network tab by "Fetch headers".',
            'unavailable'
          ),
      note: 'Passive analysis only. Findings are patterns, not confirmed vulnerabilities.',
    };
  }

  /*
   * Saved files must not carry the page's active content. This is the one place that decides what
   * that means, used by every export that offers a script-free mode:
   *  - on* handler attributes, srcdoc, <meta http-equiv=refresh>, <object>, <embed> are removed;
   *  - javascript:, vbscript: and data:text/html addresses are replaced, after dropping the control
   *    characters and spaces the URL parser ignores ("java\tscript:" is still javascript:);
   *  - end tags inside raw-text elements are broken up, because a page script can build a <noscript>
   *    whose text is "</noscript><img onerror=...>" and outerHTML writes that text out unescaped.
   */
  const URL_ATTRS = /^(href|src|action|formaction|xlink:href|data|poster|ping|background|cite|longdesc|manifest)$/i;
  // eslint-disable-next-line no-control-regex -- the URL parser ignores these characters, so they are removed before testing the scheme
  const deadlyUrl = (v) => /^(javascript|vbscript|data:text\/html)/i.test(String(v).replace(/[\u0000-\u0020\u00a0\u1680\u2000-\u200b\u2028\u2029\u202f\u205f\u3000\ufeff]+/g, ''));
  const RAW_TEXT = 'noscript,xmp,iframe,noembed,noframes,plaintext';
  function escapeRawText(root) {
    dom.querySelectorAll(root, RAW_TEXT).forEach((n) => {
      for (const c of dom.childNodes(n))
        if (dom.nodeType(c) === 3) c.nodeValue = c.nodeValue.replace(/<\/(noscript|xmp|iframe|noembed|noframes|plaintext|style|script)/gi, '<\\/$1');
    });
  }
  function neutralizeTree(root) {
    dom.querySelectorAll(root, 'object,embed,meta[http-equiv]').forEach((n) => {
      if (dom.localName(n) !== 'meta' || /refresh/i.test(dom.getAttribute(n, 'http-equiv'))) dom.remove(n);
    });
    [root, ...dom.querySelectorAll(root, '*')].forEach((n) => {
      for (const a of [...dom.attributes(n)]) {
        if (/^on/i.test(a.name) || /^srcdoc$/i.test(a.name)) dom.removeAttribute(n, a.name);
        else if (URL_ATTRS.test(a.name) && deadlyUrl(a.value)) dom.setAttribute(n, a.name, '#');
      }
    });
    escapeRawText(root);
  }

  // Component export collection
  const SKIP_URL = /^(data:|blob:|javascript:|mailto:|tel:|#|about:)/i;
  function absCssUrls(text, base) {
    const src = String(text);
    let out = '';
    let at = 0;
    for (const m of cssUrls(src, 2000)) {
      out += src.slice(at, m.start);
      at = m.end;
      const whole = src.slice(m.start, m.end);
      if (!m.value || SKIP_URL.test(m.value)) {
        out += whole;
        continue;
      }
      try {
        out += 'url("' + new URL(m.value, base).href + '")';
      } catch (_) {
        out += whole; // an address the browser cannot parse is left exactly as the page wrote it
      }
    }
    return out + src.slice(at);
  }
  // The pictures of a srcset, read the way browsers read it: an address runs to the next space, so it
  // can hold commas (image CDNs write w_40,h_40), and a comma right after a size ("1x,b.png 2x") starts
  // the next picture.
  function srcsetList(v) {
    const s = String(v || '');
    const out = [];
    let i = 0;
    while (i < s.length) {
      while (i < s.length && /[\s,]/.test(s[i])) i++;
      let j = i;
      while (j < s.length && !/\s/.test(s[j])) j++;
      let url = s.slice(i, j);
      let desc = '';
      if (url.endsWith(',')) url = url.replace(/,+$/, '');
      else {
        let depth = 0;
        let k = j;
        for (; k < s.length && (s[k] !== ',' || depth); k++) depth = s[k] === '(' ? depth + 1 : s[k] === ')' ? Math.max(0, depth - 1) : depth;
        desc = s.slice(j, k).trim();
        j = k;
      }
      if (url) out.push({ url, desc });
      i = j;
    }
    return out;
  }
  function absolutizeTree(root) {
    const attrs = ['src', 'href', 'poster', 'data-src', 'action'];
    const all = [root, ...dom.querySelectorAll(root, '*')];
    for (const n of all) {
      for (const a of attrs) {
        const v = n.getAttribute && dom.getAttribute(n, a);
        if (v && !SKIP_URL.test(v)) {
          try {
            dom.setAttribute(n, a, new URL(v, document.baseURI).href);
          } catch (_) {
            /* an unparseable address is left exactly as the page wrote it */
          }
        }
      }
      const ss = n.getAttribute && dom.getAttribute(n, 'srcset');
      if (ss)
        dom.setAttribute(n, 'srcset',
          srcsetList(ss)
            .map((c) => {
              let u = c.url;
              try {
                u = new URL(u, document.baseURI).href;
              } catch (_) {
                /* left as the page wrote it */
              }
              return c.desc ? u + ' ' + c.desc : u;
            })
            .join(', '));
      const st = n.getAttribute && dom.getAttribute(n, 'style');
      if (st && st.includes('url(')) dom.setAttribute(n, 'style', absCssUrls(st, document.baseURI));
    }
  }
  function collectComponent(h, opts) {
    opts = opts || {};
    const el = target(h);
    const nodes = [el, ...dom.querySelectorAll(el, '*')];
    const limited = nodes.slice(0, 3000);
    const ruleSeen = new Set();
    const blocked = [];
    const usedKeyframes = new Set();
    const usedFamilies = new Set();
    const varNames = new Set();
    const allSheetsList = allSheets(
      el.getRootNode && dom.getRootNode(el).styleSheets ? dom.getRootNode(el) : document
    );
    if (dom.getRootNode(el) !== document) allSheetsList.push(...allSheets(document));
    limited.forEach((n) => {
      const cs = getComputedStyle(n);
      if (cs.animationName !== 'none')
        cs.animationName.split(',').forEach((a) => usedKeyframes.add(a.trim()));
      cs.fontFamily
        .split(',')
        .forEach((f) => usedFamilies.add(f.trim().replace(/^["']|["']$/g, '')));
    });
    const matchesAny = (sel) => {
      for (const part of splitSelectors(sel)) {
        const s =
          part
            .trim()
            .replace(
              /:(hover|focus|active|focus-visible|focus-within|visited|checked|disabled)\b/g,
              ''
            )
            .replace(
              /::?(before|after|placeholder|marker|selection|first-line|first-letter|-webkit-[\w-]+)/g,
              ''
            ) || '*';
        if (limited.some((n) => safe(() => dom.matches(n, s), false))) return true;
      }
      return false;
    };
    let curBase = document.baseURI;
    const fontUrls = [];
    const walk = (list) => {
      let out = '';
      for (const rule of list) {
        if (rule.type === 1) {
          if (matchesAny(rule.selectorText)) {
            out += absCssUrls(rule.cssText, curBase) + '\n';
            (rule.cssText.match(/var\((--[\w-]+)/g) || []).forEach((v) => varNames.add(v.slice(4)));
          }
        } else if (
          rule.type === 4 ||
          rule.type === 12 ||
          rule.constructor.name === 'CSSContainerRule' ||
          rule.constructor.name === 'CSSLayerBlockRule'
        ) {
          const inner = walk(rule.cssRules);
          if (inner)
            out +=
              rule.cssText.split('{')[0].trim() +
              ' {\n' +
              inner
                .split('\n')
                .map((l) => (l ? '  ' + l : l))
                .join('\n') +
              '}\n';
        } else if (rule.type === 7) {
          if (usedKeyframes.has(rule.name)) out += rule.cssText + '\n';
        } else if (rule.type === 5) {
          const fam = rule.style.getPropertyValue('font-family').replace(/^["']|["']$/g, '');
          if (usedFamilies.has(fam)) {
            const t = absCssUrls(rule.cssText, curBase);
            out += t + '\n';
            // One file per face: the first one Chrome can use (woff2, woff, TrueType or OpenType). The
            // other formats in src are older copies of the same font. A face the page never loaded is
            // marked, so the export saves it after the pictures.
            const srcs = (absCssUrls(rule.style.getPropertyValue('src') || '', curBase).match(/url\("[^"]+"\)(\s*format\([^)]*\))?/g) || []).map((m) => ({ u: m.match(/url\("([^"]+)"\)/)[1], f: (m.match(/format\(\s*["']?([\w-]+)/) || [])[1] || '' }));
            const usable = (x) => (x.f ? /^(woff2|woff|truetype|opentype)$/i.test(x.f) : !/\.eot(\?|#|$)/i.test(x.u));
            const pick = srcs.find(usable) || srcs[0];
            if (pick) {
              const norm = (v) => String(v || '').replace(/^["']|["']$/g, '').trim().toLowerCase();
              const weight = norm(rule.style.getPropertyValue('font-weight')) || 'normal';
              const style = norm(rule.style.getPropertyValue('font-style')) || 'normal';
              let loaded = false;
              safe(() => document.fonts.forEach((f) => {
                if (f.status === 'loaded' && norm(f.family) === norm(fam) && norm(f.weight) === weight && norm(f.style) === style) loaded = true;
              }));
              fontUrls.push({ url: pick.u, loaded });
            }
          }
        }
      }
      return out;
    };
    let css = '';
    allSheetsList.forEach((sheet, i) => {
      let r;
      try {
        r = sheet.cssRules;
      } catch (_) {
        blocked.push(sheetLabel(sheet, i));
        return;
      }
      curBase = sheet.href || document.baseURI;
      const part = walk(r);
      if (part && !ruleSeen.has(part)) {
        ruleSeen.add(part);
        css += `/* source: ${sheetLabel(sheet, i).replace(/\*\//g, '* /').replace(/[\r\n]+/g, ' ')} */\n${part}\n`;
      }
    });
    // :root variables used
    let varCss = '';
    const elCS = getComputedStyle(el);
    [...varNames].forEach((v) => {
      const val = elCS.getPropertyValue(v).trim();
      if (val) varCss += `  ${v}: ${val};\n`;
    });
    if (varCss) css = `:root {\n${varCss}}\n\n` + css;
    // clone html, strip our own marks
    const clone = dom.cloneNode(el, true);
    const sweep = (c) => {
      if (c.removeAttribute) {
        dom.removeAttribute(c, 'data-df');
      }
      [...(dom.children(c) || [])].forEach(sweep);
    };
    sweep(clone);
    dom.querySelectorAll(clone, 'script').forEach((s) => dom.remove(s));
    absolutizeTree(clone);
    dom.querySelectorAll(clone, 'style').forEach((st) => {
      st.textContent = dom.textContent(st).replace(/</g, '\\3c ');
    });
    // A second copy with handlers and dangerous addresses removed, for a file meant to be opened to look at.
    let htmlSafe = null;
    if (opts.alsoSafe) {
      const safeClone = dom.cloneNode(clone, true);
      neutralizeTree(safeClone);
      htmlSafe = safeClone.outerHTML;
    }
    if (opts.stripHandlers) neutralizeTree(clone);
    else escapeRawText(clone); // the end-tag break-out works whether or not handlers are kept
    // scripts in page that mention the component's id/classes (inferred relation)
    const keys = new Set([el.id, ...dom.classList(el)].filter(Boolean));
    nodes.slice(0, 400).forEach((n) => {
      if (n.id) keys.add(n.id);
    });
    const related = [];
    document.querySelectorAll('script:not([src])').forEach((s, i) => {
      const c = dom.textContent(s) || '';
      const hit = [...keys].filter((k) => k.length > 2 && c.includes(k));
      if (hit.length && related.length < 20)
        related.push({
          kind: 'inline',
          index: i,
          matchedOn: hit.slice(0, 5),
          code: c.length > 60000 ? c.slice(0, 60000) + '\n/* truncated */' : c,
        });
    });
    const externalScripts = [...document.querySelectorAll('script[src]')].map((s) => s.src);
    const assets = assetsOf(el);
    fontUrls.forEach(({ url, loaded }) => {
      if (!assets.some((a) => a.url === url)) assets.push({ type: 'font', url, via: loaded ? '@font-face' : '@font-face, not loaded on this page' });
    });
    const handlers = [];
    nodes.forEach((n) =>
      inlineHandlers(n).forEach((hd) =>
        handlers.push({ selector: (selectorsFor(n)[0] || {}).selector, ...hd })
      )
    );
    // Open shadow roots inside the part: declarative shadow DOM markup (renders when parsed), and the
    // styles found inside them. Built in an inert document so custom elements are not upgraded.
    let htmlShadow = null;
    let htmlShadowSafe = null;
    let shadowCss = '';
    const hasShadow = nodes.some((n) => dom.shadowRoot(n));
    if (hasShadow) {
      const inert = document.implementation.createHTMLDocument('');
      let budget = 3000;
      const sheetText = (sheet) => {
        try {
          return [...sheet.cssRules].map((r) => r.cssText).join('\n');
        } catch (_) {
          return null;
        }
      };
      const deep = (n, depth) => {
        if (budget-- <= 0) return null;
        if (dom.nodeType(n) !== 1) return dom.nodeType(n) === 3 || dom.nodeType(n) === 8 ? inert.importNode(n, false) : null;
        if (lc(dom.tagName(n)) === 'script') return null;
        const c = inert.importNode(n, false);
        dom.removeAttribute(c, 'data-df');
        if (dom.shadowRoot(n) && depth < 8) {
          const t = inert.createElement('template');
          dom.setAttribute(t, 'shadowrootmode', 'open');
          for (const k of dom.childNodes(dom.shadowRoot(n))) {
            const kc = deep(k, depth + 1);
            if (kc) t.content.append(kc);
            if (dom.nodeType(k) === 1 && lc(dom.tagName(k)) === 'style') shadowCss += '/* shadow root of ' + ((selectorsFor(n)[0] || {}).selector || lc(dom.tagName(n))) + ' */\n' + dom.textContent(k) + '\n\n';
          }
          for (const sheet of dom.shadowRoot(n).adoptedStyleSheets || []) {
            const txt = sheetText(sheet);
            if (txt) {
              const st = inert.createElement('style');
              st.textContent = txt;
              t.content.append(st);
              shadowCss += '/* adopted stylesheet of ' + ((selectorsFor(n)[0] || {}).selector || lc(dom.tagName(n))) + ' */\n' + txt + '\n\n';
            }
          }
          c.append(t);
        }
        for (const k of dom.childNodes(n)) {
          const kc = deep(k, depth);
          if (kc) c.append(kc);
        }
        return c;
      };
      const fixContent = (frag, strip) => {
        const div = frag.ownerDocument.createElement('div');
        div.append(...dom.childNodes(frag));
        absolutizeTree(div);
        if (strip) neutralizeTree(div);
        else escapeRawText(div);
        dom.querySelectorAll(div, 'template[shadowrootmode]').forEach((t) => fixContent(t.content, strip));
        frag.append(...dom.childNodes(div));
      };
      const build = (strip) => {
        budget = 3000;
        const root = deep(el, 0);
        if (!root) return null;
        const holder = inert.createElement('div');
        holder.append(root);
        absolutizeTree(holder);
        if (strip) neutralizeTree(holder);
        else escapeRawText(holder);
        dom.querySelectorAll(holder, 'template[shadowrootmode]').forEach((t) => fixContent(t.content, strip));
        return holder.innerHTML;
      };
      htmlShadow = build(!!opts.stripHandlers);
      if (opts.alsoSafe) htmlShadowSafe = build(true);
      shadowCss = shadowCss.trim();
    }
    // Where the part sits: the opening tags of its ancestors and its neighbours.
    const attrText = (n) =>
      ['id', 'class', 'role', 'lang', 'dir']
        .concat([...dom.attributes(n)].map((x) => x.name).filter((x) => /^data-(?!df)/.test(x)))
        .filter((k, i, arr) => arr.indexOf(k) === i && dom.hasAttribute(n, k))
        .slice(0, 8)
        .map((k) => k + '="' + clip(dom.getAttribute(n, k), 80).replace(/"/g, '&quot;') + '"')
        .join(' ');
    const chain = [];
    for (let p = parentOf(el); p && chain.length < 14; p = parentOf(p)) chain.unshift({ tag: lc(dom.tagName(p)), attrs: attrText(p), shadowHost: !dom.parentElement(el) && p === parentOf(el) });
    const context = {
      chain,
      previous: dom.previousElementSibling(el) ? lc(dom.tagName(dom.previousElementSibling(el))) + (dom.previousElementSibling(el).id ? '#' + dom.previousElementSibling(el).id : '') : null,
      next: dom.nextElementSibling(el) ? lc(dom.tagName(dom.nextElementSibling(el))) + (dom.nextElementSibling(el).id ? '#' + dom.nextElementSibling(el).id : '') : null,
      siblings: parentOf(el) ? dom.children(parentOf(el)).length : 0,
    };
    // Inherited values: for each ancestor, the inheritable properties it sets itself (its value
    // differs from its own parent's), which is where this part's font, colour and so on come from.
    const inherited = [];
    for (let p = parentOf(el), i = 0; p && i < 8; p = parentOf(p), i++) {
      const pc = getComputedStyle(p);
      const up = parentOf(p) ? getComputedStyle(parentOf(p)) : null;
      const set = {};
      INHERITED.forEach((prop) => {
        const v = pc.getPropertyValue(prop);
        if (v !== '' && (!up || up.getPropertyValue(prop) !== v)) set[prop] = v;
      });
      if (Object.keys(set).length) inherited.push({ from: (selectorsFor(p)[0] || {}).selector || lc(dom.tagName(p)), tag: lc(dom.tagName(p)), set });
    }
    // Generated content (::before / ::after) cannot be seen in the DOM.
    const pseudo = [];
    for (const n of limited.slice(0, 600)) {
      for (const which of ['::before', '::after']) {
        const pcs = getComputedStyle(n, which);
        if (pcs.content && pcs.content !== 'none' && pcs.content !== 'normal' && pseudo.length < 60)
          pseudo.push({ element: (selectorsFor(n)[0] || {}).selector || lc(dom.tagName(n)), pseudo: which, content: clip(pcs.content, 200), display: pcs.display, color: pcs.color });
      }
    }
    // Attributes that frameworks add to markup and that scoped styles may depend on.
    const frameworkAttrs = {};
    for (const n of nodes.slice(0, 1500)) {
      for (const at of dom.attributes(n)) {
        const m = /^(data-v-[0-9a-f]{6,}|_ngcontent-[\w-]+|_nghost-[\w-]+|ng-version|data-reactroot|data-reactid|data-svelte-h|data-astro-cid-[\w]+|data-server-rendered|data-radix-[\w-]+|data-testid)$/.exec(at.name);
        if (m) frameworkAttrs[m[1]] = (frameworkAttrs[m[1]] || 0) + 1;
      }
    }
    const base = location.href;
    const htmlOut = clone.outerHTML;
    // Computed values of the selected element that differ from the browser's defaults for its tag.
    const defs = defaultsFor(lc(dom.tagName(el)), el.namespaceURI === 'http://www.w3.org/2000/svg' ? 'svg' : 'html');
    const computedRoot = {};
    for (let i = 0; i < elCS.length && Object.keys(computedRoot).length < 300; i++) {
      const k = elCS[i];
      const v = elCS.getPropertyValue(k);
      if (v !== '' && defs[k] !== v) computedRoot[k] = v;
    }
    return {
      title: document.title,
      base,
      html: htmlOut,
      htmlSafe,
      htmlShadow,
      htmlShadowSafe,
      shadowCss,
      context,
      inherited,
      pseudo,
      frameworkAttrs,
      innerHtml: clone.innerHTML,
      computedRoot,
      css,
      blockedSheets: blocked,
      assets,
      relatedScripts: related,
      externalScripts,
      handlers,
      framework: detectFramework(el),
      cssVariables: Object.fromEntries(
        [...varNames].map((v) => [v, elCS.getPropertyValue(v).trim()])
      ),
      counts: { elements: nodes.length, truncated: nodes.length > limited.length },
      htmlStyleRoot: {
        bodyBg: getComputedStyle(document.body).backgroundColor,
        bodyFont: getComputedStyle(document.body).fontFamily,
        bodyColor: getComputedStyle(document.body).color,
      },
      provenance: {
        html: 'extracted (DOM at capture time, scripts stripped)',
        css: 'extracted (readable stylesheets only)',
        scripts: 'inferred (name/id matching only; behaviour is not guaranteed)',
        serverSide: 'unavailable',
      },
      confidence: {
        html: prov(100, 'observed', { basis: 'serialized from the live DOM' }),
        css: prov(blocked.length ? 'partial' : 'complete', 'observed', {
          basis: blocked.length
            ? plural(blocked.length, 'unreadable stylesheet')
            : 'all stylesheets readable',
        }),
        javascript: prov('inferred', 'inferred', {
          basis: 'string matching between script text and component ids/classes',
        }),
        backend: prov('unavailable', 'unavailable'),
      },
    };
  }

  // Facts about a selected part of the page for the Export tab: what it is made of, the text it
  // shows, its forms, links, images, inline SVG and JSON-LD, and the names a script would use to
  // find it. Read-only; nothing here touches the page.
  function elementFacts(h) {
    const el = h === '@page' ? document.documentElement : target(h);
    const all = [el, ...dom.querySelectorAll(el, '*')];
    const nodes = all.slice(0, 3000);
    const pageCount = document.getElementsByTagName('*').length;
    const isPage = el === document.documentElement || el === document.body || (pageCount > 20 && all.length / pageCount >= 0.9);
    const tagCount = {};
    for (const n of nodes) tagCount[lc(dom.tagName(n))] = (tagCount[lc(dom.tagName(n))] || 0) + 1;
    const ownText = (n) =>
      clip([...dom.childNodes(n)].filter((c) => dom.nodeType(c) === 3).map((c) => c.nodeValue).join(' ').replace(/\s+/g, ' ').trim(), 60);
    const attrs = { data: {}, aria: {}, other: {} };
    for (const a of dom.attributes(el)) {
      if (/^on/i.test(a.name)) continue;
      const bucket = a.name.startsWith('data-') ? attrs.data : a.name.startsWith('aria-') ? attrs.aria : attrs.other;
      bucket[a.name] = clip(a.value, 200);
    }
    const outline = [];
    const walk = (n, depth) => {
      if (outline.length >= 150 || depth > 8) return;
      outline.push({
        depth,
        tag: lc(dom.tagName(n)),
        id: n.id || '',
        classes: [...(dom.classList(n) || [])].slice(0, 4),
        role: dom.getAttribute(n, 'role') || '',
        text: ownText(n),
      });
      for (const c of dom.children(n)) walk(c, depth + 1);
    };
    walk(el, 0);
    const nameOf = (f) => {
      const id = f.id && safe(() => document.querySelector('label[for="' + CSS.escape(f.id) + '"]'));
      const wrap = f.closest && dom.closest(f, 'label');
      const l = id || wrap;
      return clip(dom.getAttribute(f, 'aria-label') || (l && dom.textContent(l).trim().replace(/\s+/g, ' ')) || dom.getAttribute(f, 'placeholder') || '', 60);
    };
    const forms = [...(lc(dom.tagName(el)) === 'form' ? [el] : []), ...dom.querySelectorAll(el, 'form')].slice(0, 20).map((f) => ({
      action: safe(() => new URL(dom.getAttribute(f, 'action') || '', document.baseURI).href, dom.getAttribute(f, 'action') || ''),
      method: lc(dom.getAttribute(f, 'method') || 'get'),
      fields: [...dom.formElements(f)]
        .filter((x) => x.name || x.id)
        .slice(0, 40)
        .map((x) => ({ tag: lc(dom.tagName(x)), type: x.type || '', name: x.name || x.id, required: !!x.required, label: nameOf(x) })),
    }));
    const links = [...dom.querySelectorAll(el, 'a[href]')].slice(0, 100).map((a) => ({
      text: clip((dom.textContent(a) || dom.getAttribute(a, 'aria-label') || '').trim().replace(/\s+/g, ' '), 60),
      href: safe(() => new URL(dom.getAttribute(a, 'href'), document.baseURI).href, dom.getAttribute(a, 'href')),
    }));
    const images = [...dom.querySelectorAll(el, 'img')].slice(0, 60).map((i) => ({
      src: i.currentSrc || i.src || '',
      alt: dom.getAttribute(i, 'alt'),
      width: i.naturalWidth || i.width || 0,
      height: i.naturalHeight || i.height || 0,
    }));
    const svgRoots = [...(lc(dom.tagName(el)) === 'svg' ? [el] : []), ...[...dom.querySelectorAll(el, 'svg')].filter((s) => !dom.parentElement(s) || !dom.closest(dom.parentElement(s), 'svg'))].slice(0, 30);
    const svgs = svgRoots.map((s) => {
      const c = dom.cloneNode(s, true);
      dom.querySelectorAll(c, 'script').forEach((x) => dom.remove(x));
      neutralizeTree(c);
      return { label: dom.getAttribute(s, 'aria-label') || dom.getAttribute(s, 'class') || s.id || '', markup: clip(c.outerHTML, 60000) };
    });
    const jsonLd = [...dom.querySelectorAll(el, 'script[type="application/ld+json"]')].slice(0, 10).map((x) => clip(dom.textContent(x) || '', 40000));
    const idSet = new Set();
    const classCount = new Map();
    const dataAttrs = new Set();
    const customTags = new Set();
    for (const n of nodes.slice(0, 1500)) {
      if (n.id) idSet.add(n.id);
      for (const c of dom.classList(n) || []) classCount.set(c, (classCount.get(c) || 0) + 1);
      for (const a of dom.attributes(n)) if (a.name.startsWith('data-') && !/^data-df/.test(a.name)) dataAttrs.add(a.name);
      if (dom.tagName(n).includes('-')) customTags.add(lc(dom.tagName(n)));
    }
    const r = dom.getBoundingClientRect(el);
    const cs = getComputedStyle(el);
    const ancestors = [];
    for (let p = dom.parentElement(el); p && ancestors.length < 6; p = dom.parentElement(p))
      ancestors.push({ tag: lc(dom.tagName(p)), id: p.id || '', classes: [...dom.classList(p)].slice(0, 3) });
    return {
      tag: lc(dom.tagName(el)),
      id: el.id || '',
      classes: [...dom.classList(el)],
      selector: (selectorsFor(el)[0] || {}).selector || lc(dom.tagName(el)),
      role: dom.getAttribute(el, 'role') || '',
      isWholePage: isPage,
      share: Math.round((all.length / Math.max(pageCount, 1)) * 1000) / 1000,
      elementCount: all.length,
      truncated: all.length > nodes.length,
      tagCount,
      attributes: attrs,
      outline,
      headings: [...dom.querySelectorAll(el, 'h1,h2,h3,h4,h5,h6')].slice(0, 30).map((x) => ({ level: +dom.tagName(x)[1], text: clip(dom.textContent(x).trim().replace(/\s+/g, ' '), 80) })),
      forms,
      links,
      images,
      svgs,
      jsonLd,
      microdata: [...new Set([...dom.querySelectorAll(el, '[itemtype]')].map((x) => dom.getAttribute(x, 'itemtype')))].slice(0, 20),
      text: clip((el.innerText || dom.textContent(el) || '').trim(), 20000),
      box: { width: Math.round(r.width), height: Math.round(r.height), pageX: Math.round(r.x + scrollX), pageY: Math.round(r.y + scrollY) },
      display: cs.display,
      position: cs.position,
      ancestors,
      keys: {
        ids: [...idSet].slice(0, 200),
        classes: [...classCount].sort((a, b) => b[1] - a[1]).map((x) => x[0]).slice(0, 300),
        dataAttrs: [...dataAttrs].slice(0, 60),
        customTags: [...customTags],
      },
      shadowRoot: !!dom.shadowRoot(el),
      inShadow: !!(el.getRootNode && dom.getRootNode(el).host),
      pageTitle: document.title,
      pageUrl: location.href,
      lang: document.documentElement.lang || '',
      provenance: 'observed (live DOM and computed styles at the time of export)',
    };
  }

  // Recreation (clean computed-style based)
  let defaultsFrame = null;
  const defaultCache = new Map();
  function defaultsFor(tag, ns, link) {
    const key = ns + ':' + tag + (link ? ':link' : '');
    if (defaultCache.has(key)) return defaultCache.get(key);
    // The page can remove the helper frame; build a fresh one (and drop cached values from the old).
    if (defaultsFrame && (!defaultsFrame.isConnected || !defaultsFrame.contentDocument)) {
      defaultsFrame = null;
      defaultCache.clear();
    }
    if (!defaultsFrame) {
      defaultsFrame = document.createElement('iframe');
      defaultsFrame.id = '__df_defaults';
      dom.setAttribute(defaultsFrame, 'sandbox', 'allow-same-origin');
      defaultsFrame.style.cssText =
        'position:fixed;left:-99999px;width:1200px;height:800px;visibility:hidden;border:0';
      document.documentElement.appendChild(defaultsFrame);
      defaultsFrame.contentDocument.open();
      defaultsFrame.contentDocument.write('<!doctype html><html><body></body></html>');
      defaultsFrame.contentDocument.close();
    }
    const d = defaultsFrame.contentDocument;
    const e =
      ns === 'svg' ? d.createElementNS('http://www.w3.org/2000/svg', tag) : d.createElement(tag);
    // Only an <a> with an href gets the browser's link colour and underline.
    if (link) dom.setAttribute(e, 'href', '#');
    d.body.appendChild(e);
    const cs = defaultsFrame.contentWindow.getComputedStyle(e);
    const o = {};
    for (let i = 0; i < cs.length; i++) o[cs[i]] = cs.getPropertyValue(cs[i]);
    dom.remove(e);
    defaultCache.set(key, o);
    return o;
  }
  const SKIP_PROPS =
    /^(-webkit-|-moz-|inline-size|block-size|perspective-origin|transform-origin|width|height|min-|max-|inset|block-|inline-|margin-block|margin-inline|padding-block|padding-inline|border-block|border-inline|border-start|border-end|scroll-|overscroll|container|view-|app-region|anchor|position-|text-size-adjust|caret|d$|cx|cy|r$|rx|ry|x$|y$|offset|math-|speak)/;
  const SIZE_KEEP = new Set(['width', 'height']);
  const INHERITED = new Set([
    'color',
    'font-family',
    'font-size',
    'font-style',
    'font-weight',
    'line-height',
    'letter-spacing',
    'text-align',
    'text-transform',
    'text-indent',
    'white-space',
    'word-spacing',
    'visibility',
    'cursor',
    'list-style-type',
    'list-style-position',
    'direction',
    'text-shadow',
    'font-variant',
    'border-collapse',
  ]);

  const CURRENT_COLOR_NOISE =
    /^(column-rule-color|outline-color|text-decoration-color|text-emphasis-color|caret-color)$/;
  function collapse4(d, a, b, c, e, name) {
    const keys = [a, b, c, e];
    if (keys.every((k) => d[k] != null) && new Set(keys.map((k) => d[k])).size === 1) {
      d[name] = d[a];
      keys.forEach((k) => delete d[k]);
    } else if (keys.every((k) => d[k] != null)) {
      const [t, r, bo, l] = keys.map((k) => d[k]);
      d[name] = t === bo && r === l ? t + ' ' + r : [t, r, bo, l].join(' ');
      keys.forEach((k) => delete d[k]);
    }
  }
  function tidyDecls(d) {
    for (const k of Object.keys(d)) if (CURRENT_COLOR_NOISE.test(k)) delete d[k];
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const w = d['border-' + side + '-width'],
        st = d['border-' + side + '-style'];
      if (!st || st === 'none' || w === '0px') delete d['border-' + side + '-color']; // color is irrelevant when nothing is drawn; width/style are kept because they may differ from UA defaults
    }
    if (d['outline-style'] === 'none' || d['outline-width'] === '0px') delete d['outline-color'];
    collapse4(d, 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'margin');
    collapse4(d, 'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'padding');
    collapse4(
      d,
      'border-top-left-radius',
      'border-top-right-radius',
      'border-bottom-right-radius',
      'border-bottom-left-radius',
      'border-radius'
    );
    const bw = [
        'border-top-width',
        'border-right-width',
        'border-bottom-width',
        'border-left-width',
      ],
      bs = bw.map((k) => k.replace('width', 'style')),
      bc = bw.map((k) => k.replace('width', 'color'));
    const same = (ks) => ks.every((k) => d[k] != null) && new Set(ks.map((k) => d[k])).size === 1;
    if (same(bw) && same(bs) && same(bc) && d[bw[0]] !== '0px' && d[bs[0]] !== 'none') {
      d.border = d[bw[0]] + ' ' + d[bs[0]] + ' ' + d[bc[0]];
      [...bw, ...bs, ...bc].forEach((k) => delete d[k]);
    } else {
      if (same(bw)) {
        d['border-width'] = d[bw[0]];
        bw.forEach((k) => delete d[k]);
      }
      if (same(bs)) {
        d['border-style'] = d[bs[0]];
        bs.forEach((k) => delete d[k]);
      }
      if (same(bc)) {
        d['border-color'] = d[bc[0]];
        bc.forEach((k) => delete d[k]);
      }
    }
    for (const k of ['background-position-x', 'background-position-y'])
      if (d[k] === '0%') delete d[k];
    return d;
  }
  function animatedProps(el) {
    const drop = new Set(),
      finalVals = {},
      anims = [];
    let list = [];
    try {
      list = el.getAnimations({ subtree: false });
    } catch (_) {
      /* getAnimations is not available in every document */
    }
    for (const a of list) {
      let frames = [];
      try {
        frames = a.effect.getKeyframes();
      } catch (_) {
        /* getKeyframes can throw for some effects */
      }
      const isCSSAnim = a.constructor && a.constructor.name === 'CSSAnimation';
      for (const f of frames)
        for (const k of Object.keys(f)) {
          if (['offset', 'computedOffset', 'easing', 'composite'].includes(k)) continue;
          const prop = k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase()).replace(/^css-/, '');
          if (isCSSAnim) drop.add(prop === 'css-float' ? 'float' : prop);
          else finalVals[prop] = f[k];
        }
      if (isCSSAnim) anims.push(a.animationName);
    }
    return { drop, finalVals, anims };
  }
  const RECREATE_MAX = 2500;
  function recreate(h, opts) {
    opts = opts || {};
    const root = target(h);
    // Above the cap the walk below stops early and the copy is a fragment, so say so before starting.
    const count = [root, ...dom.querySelectorAll(root, '*')].filter((el) => !/^(script|style|link|meta|noscript|template)$/.test(lc(dom.tagName(el)))).length;
    if (count > RECREATE_MAX) throw new Error('This part has ' + count.toLocaleString('en') + ' elements. Recreate works on up to ' + RECREATE_MAX.toLocaleString('en') + '. Pick a smaller part, such as one section or card.');
    const nodes = [];
    const keyframeNames = new Set();
    const walker = (el, parentComputed) => {
      // Hard cap: computed-style diffing is expensive and a huge subtree (say <body>) would
      // otherwise freeze the page for seconds.
      if (nodes.length >= RECREATE_MAX) return null;
      const tag = lc(dom.tagName(el));
      if (/^(script|style|link|meta|noscript|template)$/.test(tag)) return null;
      nodes.push(el);
      const ns = el instanceof SVGElement ? 'svg' : 'html';
      const cs = getComputedStyle(el);
      const def = defaultsFor(tag, ns, tag === 'a' && dom.hasAttribute(el, 'href'));
      const plain = defaultsFor('div', 'html');
      const declared = {};
      for (let i = 0; i < cs.length; i++) {
        const p = cs[i];
        if (SKIP_PROPS.test(p) && !SIZE_KEEP.has(p)) continue;
        const v = cs.getPropertyValue(p);
        if (def[p] === v) continue;
        // Inheritance only carries a value the browser does not set for this tag itself (a link's
        // colour, a button's font). Where it does, the value has to be written out.
        if (INHERITED.has(p) && parentComputed && parentComputed[p] === v && def[p] === plain[p]) continue;
        if (p === 'width' || p === 'height') continue; // sizes come from content/flow; dimension check done in compare
        declared[p] = v;
      }
      const an = animatedProps(el);
      an.drop.forEach((k) => delete declared[k]);
      Object.assign(declared, an.finalVals);
      an.anims.forEach((n) => keyframeNames.add(n));
      // A width equal to the default is skipped above, but with no style the default width counts as 0.
      // Once the style is copied the width falls back to medium (3px), so carry the real width with it.
      for (const side of ['border-top', 'border-right', 'border-bottom', 'border-left', 'outline']) {
        const st = declared[side + '-style'];
        if (st && st !== 'none' && declared[side + '-width'] == null) declared[side + '-width'] = cs.getPropertyValue(side + '-width');
      }
      if (opts.pin === 'all' && ns === 'html' && cs.display !== 'inline' && cs.display !== 'none') {
        const rr = dom.getBoundingClientRect(el);
        declared.width = Math.round(rr.width * 100) / 100 + 'px';
        declared.height = Math.round(rr.height * 100) / 100 + 'px';
        declared['box-sizing'] = 'border-box';
      }
      tidyDecls(declared);
      const parentSnap = {};
      INHERITED.forEach((p) => {
        parentSnap[p] = cs.getPropertyValue(p);
      });
      const attrs = {};
      for (const a of dom.attributes(el)) {
        if (/^(class|style|id|data-df.*)$/.test(a.name) || /^on/i.test(a.name) || /^(srcdoc|formaction)$/i.test(a.name)) continue;
        attrs[a.name] = URL_ATTRS.test(a.name) && deadlyUrl(a.value) ? '#' : a.value;
      }
      if (tag === 'img') {
        attrs.src = el.currentSrc || el.src;
        delete attrs.srcset;
        delete attrs.sizes;
        delete attrs.loading;
      }
      if (tag === 'a' && attrs.href && attrs.href !== '#') attrs.href = absUrl(attrs.href);
      const node = { tag, ns, attrs, style: declared, children: [], id: el.id || null, pseudo: {} };
      for (const p of ['::before', '::after']) {
        const ps = getComputedStyle(el, p);
        if (ps.content && ps.content !== 'none' && ps.content !== 'normal') {
          const o = {};
          [
            'content',
            'display',
            'color',
            'background-color',
            'font-size',
            'width',
            'height',
            'position',
            'margin',
            'padding',
            'border',
            'border-radius',
            'top',
            'left',
            'right',
            'bottom',
            'transform',
          ].forEach((k) => {
            const v = ps.getPropertyValue(k);
            if (v && v !== 'auto' && v !== 'none' && v !== 'normal' && v !== '0px') o[k] = v;
          });
          node.pseudo[p] = o;
        }
      }
      for (const c of dom.childNodes(el)) {
        if (dom.nodeType(c) === 3) {
          if (dom.textContent(c).length) dom.children(node).push({ text: dom.textContent(c) });
        } else if (dom.nodeType(c) === 1) {
          const k = walker(c, parentSnap);
          if (k) dom.children(node).push(k);
        }
      }
      if (dom.shadowRoot(el))
        for (const c of dom.children(dom.shadowRoot(el))) {
          const k = walker(c, parentSnap);
          if (k) dom.children(node).push(k);
        }
      return node;
    };
    const rootNode = walker(root, null);
    const kfCss = [...keyframeNames]
      .map((n) =>
        keyframesFor(n)
          .map((k) => k.css)
          .join('\n')
      )
      .join('\n');
    // root needs width constraints
    const r = dom.getBoundingClientRect(root);
    if (!rootNode) throw new Error('This element cannot be recreated (script, style, link, meta, noscript and template are skipped). Select a visible element.');
    rootNode.style.width = getComputedStyle(root).width; // used content width, consistent with the carried box-sizing
    // assign class names
    const uniq = new Map();
    let seq = 0;
    const baseName = (n) => (n.id ? n.id.replace(/[^\w-]/g, '-') : n.tag);
    const classify = (n) => {
      if (n.text != null) return;
      const key = JSON.stringify([n.tag, n.style, n.pseudo]);
      if (Object.keys(n.style).length || Object.keys(n.pseudo).length) {
        if (!uniq.has(key))
          uniq.set(key, {
            cls: 'c' + ++seq + '-' + baseName(n),
            style: n.style,
            pseudo: n.pseudo,
            tag: n.tag,
          });
        n.cls = uniq.get(key).cls;
      }
      dom.children(n).forEach(classify);
    };
    classify(rootNode);
    const rulesCss = [...uniq.values()]
      .map((u) => {
        let out =
          `.${u.cls} {\n` +
          Object.entries(u.style)
            .map(([p, v]) => `  ${p}: ${v};`)
            .join('\n') +
          '\n}\n';
        for (const [p, o] of Object.entries(u.pseudo))
          out +=
            `.${u.cls}${p} {\n` +
            Object.entries(o)
              .map(([k, v]) => `  ${k}: ${v};`)
              .join('\n') +
            '\n}\n';
        return out;
      })
      .join('\n');
    return {
      tree: rootNode,
      css: rulesCss + (kfCss ? '\n' + kfCss + '\n' : ''),
      classCount: uniq.size,
      nodeCount: countTree(rootNode),
      rect: { w: Math.round(r.width), h: Math.round(r.height) },
      truncated: nodes.length >= 2500,
    };
  }
  function countTree(n) {
    return n.text != null ? 0 : 1 + dom.children(n).reduce((a, c) => a + countTree(c), 0);
  }

  /* Layout comparison: render generated doc in a hidden iframe, compare per-element boxes and key styles */
  async function compareRecreation(h, doc) {
    const orig = target(h);
    const f = document.createElement('iframe');
    f.id = '__df_compare';
    dom.setAttribute(f, 'sandbox', 'allow-same-origin'); // no allow-scripts: generated markup can never execute in the page's origin
    const r = dom.getBoundingClientRect(orig);
    f.style.cssText = `position:fixed;left:-99999px;top:0;width:${Math.max(400, Math.ceil(r.width) + 40)}px;height:${Math.max(400, Math.ceil(r.height) + 40)}px;border:0;visibility:hidden`;
    document.documentElement.appendChild(f);
    try {
      await new Promise((res) => {
        f.onload = res;
        f.srcdoc = doc;
        setTimeout(res, 3000);
      });
      await new Promise((res) => setTimeout(res, 300));
      const d = f.contentDocument;
      const root = dom.querySelector(d, '[data-df-root]') || dom.firstElementChild(d.body);
      if (!root) throw new Error('Generated document has no root element to compare.');
      const a = [orig, ...dom.querySelectorAll(orig, '*')].filter(
        (e) => !/^(script|style|link|meta|noscript|template)$/i.test(dom.tagName(e))
      );
      const b = [root, ...dom.querySelectorAll(root, '*')].filter(
        (e) => !/^(script|style|link|meta|noscript|template)$/i.test(dom.tagName(e))
      );
      const n = Math.min(a.length, b.length);
      const orR = dom.getBoundingClientRect(orig),
        nwR = dom.getBoundingClientRect(root);
      let posOk = 0,
        sizeOk = 0,
        styleOk = 0,
        styleTotal = 0,
        tagOk = 0;
      const diffs = [];
      const props = [
        'color',
        'background-color',
        'font-size',
        'font-weight',
        'font-family',
        'display',
        'border-top-width',
        'border-top-color',
        'border-radius',
        'opacity',
        'box-shadow',
        'text-align',
      ];
      for (let i = 0; i < n; i++) {
        const A = a[i],
          B = b[i];
        if (dom.tagName(A) === dom.tagName(B)) tagOk++;
        const ra = dom.getBoundingClientRect(A),
          rb = dom.getBoundingClientRect(B);
        const dx = Math.abs(ra.left - orR.left - (rb.left - nwR.left)),
          dy = Math.abs(ra.top - orR.top - (rb.top - nwR.top));
        const dw = Math.abs(ra.width - rb.width),
          dh = Math.abs(ra.height - rb.height);
        if (dx <= 2 && dy <= 2) posOk++;
        else if (diffs.length < 25)
          diffs.push({
            kind: 'position',
            el: lc(dom.tagName(A)) + (A.id ? '#' + A.id : ''),
            original: [Math.round(ra.left - orR.left), Math.round(ra.top - orR.top)],
            recreated: [Math.round(rb.left - nwR.left), Math.round(rb.top - nwR.top)],
          });
        if (dw <= 2 && dh <= 2) sizeOk++;
        else if (diffs.length < 25)
          diffs.push({
            kind: 'size',
            el: lc(dom.tagName(A)) + (A.id ? '#' + A.id : ''),
            original: [Math.round(ra.width), Math.round(ra.height)],
            recreated: [Math.round(rb.width), Math.round(rb.height)],
          });
        const sa = getComputedStyle(A),
          sb = f.contentWindow.getComputedStyle(B);
        const animated = new Set();
        try {
          A.getAnimations().forEach((an) => {
            try {
              an.effect
                .getKeyframes()
                .forEach((k) =>
                  Object.keys(k).forEach((x) =>
                    animated.add(x.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase()))
                  )
                );
            } catch (_) {
              /* a keyframe set the browser cannot read is skipped */
            }
          });
        } catch (_) {
          /* an animation the browser cannot read is skipped */
        }
        props
          .filter(
            (p) =>
              !animated.has(p) &&
              !(
                /^border-(top|right|bottom|left)-color$/.test(p) &&
                sa.getPropertyValue(p.replace('color', 'width')) === '0px'
              )
          )
          .forEach((p) => {
            styleTotal++;
            if (sa.getPropertyValue(p) === sb.getPropertyValue(p)) styleOk++;
            else if (diffs.length < 25 && p !== 'font-family')
              diffs.push({
                kind: 'style:' + p,
                el: lc(dom.tagName(A)),
                original: sa.getPropertyValue(p),
                recreated: sb.getPropertyValue(p),
              });
          });
      }
      const pct = (x, t) => (t ? Math.round((x / t) * 1000) / 10 : 0);
      const result = {
        elementCountOriginal: a.length,
        elementCountRecreated: b.length,
        compared: n,
        structure: pct(tagOk, Math.max(a.length, b.length)),
        position: pct(posOk, n),
        size: pct(sizeOk, n),
        style: pct(styleOk, styleTotal),
        rootSize: {
          original: [Math.round(orR.width), Math.round(orR.height)],
          recreated: [Math.round(nwR.width), Math.round(nwR.height)],
        },
        diffs,
      };
      result.similarity =
        Math.round(
          (result.structure * 0.2 +
            result.position * 0.3 +
            result.size * 0.3 +
            result.style * 0.2) *
            10
        ) / 10;
      result.basis =
        'The share of elements with matching tag order, position (±2px), size (±2px) and 12 key computed styles. It is not a pixel diff.';
      return result;
    } finally {
      dom.remove(f);
    }
  }

  // Data extraction
  // innerText keeps the line breaks between block children ("Get it on" / "Google Play"), which
  // textContent runs together. Icon and image links have no text, so fall back to what a screen
  // reader would announce.
  function linkText(a) {
    const text = (dom.innerText(a) || dom.textContent(a) || '').trim().replace(/\s+/g, ' ');
    if (text) return text;
    const img = dom.querySelector(a, 'img[alt]');
    const ids = (dom.getAttribute(a, 'aria-labelledby') || '').split(/\s+/).filter(Boolean);
    const labelled = ids.map((id) => document.getElementById(id)).filter(Boolean).map((el) => dom.textContent(el)).join(' ');
    return (dom.getAttribute(a, 'aria-label') || labelled || dom.getAttribute(a, 'title') || (img && dom.getAttribute(img, 'alt')) || '').trim().replace(/\s+/g, ' ');
  }
  function extractData(kind, h) {
    const root = h ? target(h) : document;
    if (kind === 'links')
      return [...dom.querySelectorAll(root, 'a[href]')].slice(0, 5000).map((a) => ({
        text: clip(linkText(a), 120),
        href: absUrl(dom.getAttribute(a, 'href')),
        rel: a.rel || '',
      }));
    if (kind === 'images')
      return [...dom.querySelectorAll(root, 'img')].slice(0, 3000).map((i) => ({
        src: i.currentSrc || i.src,
        alt: i.alt,
        width: i.naturalWidth,
        height: i.naturalHeight,
      }));
    if (kind === 'tables')
      return [...dom.querySelectorAll(root, 'table')].slice(0, 100).map((t, ti) => ({
        index: ti,
        rows: [...t.rows]
          .slice(0, 2000)
          .map((r) => [...r.cells].map((c) => dom.textContent(c).trim().replace(/\s+/g, ' '))),
      }));
    if (kind === 'forms')
      return [...dom.querySelectorAll(root, 'form')].map((f) => ({
        action: dom.getAttribute(f, 'action'),
        method: dom.formMethod(f),
        fields: [...dom.formElements(f)].map((e) => ({
          tag: lc(dom.tagName(e)),
          type: e.type,
          name: e.name,
          id: e.id,
          required: e.required,
          placeholder: e.placeholder || null,
        })),
      }));
    if (kind === 'headings')
      return [...dom.querySelectorAll(root, 'h1,h2,h3,h4,h5,h6')].map((x) => ({
        level: +dom.tagName(x)[1],
        text: dom.textContent(x).trim(),
      }));
    if (kind === 'metadata') {
      const m = {};
      document.querySelectorAll('meta').forEach((x) => {
        const k =
          dom.getAttribute(x, 'name') || dom.getAttribute(x, 'property') || dom.getAttribute(x, 'http-equiv');
        if (k) m[k] = x.content;
      });
      const ld = [...document.querySelectorAll('script[type="application/ld+json"]')].map((s) =>
        safe(() => JSON.parse(dom.textContent(s)), { error: 'invalid JSON-LD' })
      );
      return {
        title: document.title,
        url: location.href,
        lang: document.documentElement.lang,
        canonical: (document.querySelector('link[rel=canonical]') || {}).href || null,
        meta: m,
        jsonLd: ld,
      };
    }
    if (kind === 'repeated') return repeated(root);
    throw new Error('Unknown extraction kind: ' + kind);
  }
  function repeated(root) {
    // find parent with >=3 children sharing tag+class signature; extract text/links/images per child
    const best = { score: 0, parent: null, sig: null };
    const scope = root.querySelectorAll ? root : document;
    // <head> is full of same-tag siblings (meta, link) that nobody wants as rows.
    const NOT_CONTENT = /^(head|meta|link|script|style|template|noscript|title|base)$/;
    const hasContent = (c) => !!(dom.textContent(c) || '').trim() || !!dom.querySelector(c, 'img,a[href],svg,video,picture');
    const els = [...dom.querySelectorAll(scope, '*')].slice(0, 6000);
    for (const p of els) {
      if (dom.children(p).length < 3 || NOT_CONTENT.test(lc(dom.tagName(p))) || dom.closest(p, 'head')) continue;
      const groups = {};
      for (const c of dom.children(p)) {
        const tag = lc(dom.tagName(c));
        if (NOT_CONTENT.test(tag)) continue;
        const sig = tag + '.' + [...dom.classList(c)].sort().join('.');
        (groups[sig] = groups[sig] || []).push(c);
      }
      for (const [sig, list] of Object.entries(groups)) {
        if (!hasContent(list[0])) continue;
        const score = list.length * Math.min(5, 1 + (dom.textContent(list[0]).length > 20));
        if (list.length >= 3 && score > best.score) {
          best.score = score;
          best.parent = p;
          best.sig = sig;
          best.list = list;
        }
      }
    }
    if (!best.parent)
      return { found: false, rows: [], note: 'No repeated sibling structure (3+ items) found.' };
    const rows = best.list.slice(0, 1000).map((c) => ({
      text: clip(dom.textContent(c).trim().replace(/\s+/g, ' '), 300),
      link: (dom.querySelector(c, 'a[href]') || {}).href || null,
      image: (dom.querySelector(c, 'img') || {}).currentSrc || null,
      heading: (dom.textContent(dom.querySelector(c, 'h1,h2,h3,h4,h5,h6') || {}) || '').trim() || null,
    }));
    return {
      found: true,
      container: (selectorsFor(best.parent)[0] || {}).selector,
      itemSignature: best.sig,
      count: best.list.length,
      rows,
      provenance: 'inferred (sibling pattern detection)',
    };
  }

  // Resource map
  function resourceMap() {
    const nodes = [],
      edges = [];
    const known = new Set();
    const add = (id, type, label, extra) => {
      if (known.has(id)) return;
      known.add(id);
      nodes.push({ id, type, label: clip(label, 70), ...(extra || {}) });
    };
    const edge = (a, b, rel) => edges.push({ from: a, to: b, rel });
    add('page', 'page', location.href);
    const perf = performance.getEntriesByType('resource');
    const typeOf = (n) =>
      /\.(css)(\?|$)/.test(n)
        ? 'css'
        : /\.m?js(\?|$)/.test(n)
          ? 'js'
          : /\.(png|jpe?g|gif|webp|avif|svg|ico)(\?|$)/i.test(n)
            ? 'image'
            : /\.(woff2?|ttf|otf|eot)(\?|$)/i.test(n)
              ? 'font'
              : /\.(mp4|webm|mp3|ogg)(\?|$)/.test(n)
                ? 'media'
                : 'other';
    document.querySelectorAll('link[rel~=stylesheet]').forEach((l) => {
      add(l.href, 'css', l.href);
      edge('page', l.href, 'link');
    });
    document.querySelectorAll('script[src]').forEach((s) => {
      add(s.src, 'js', s.src);
      edge('page', s.src, 'script');
    });
    document.querySelectorAll('img[src]').forEach((i) => {
      const u = i.currentSrc || i.src;
      add(u, 'image', u);
      edge('page', u, 'img');
    });
    for (const sheet of allSheets(document)) {
      let rules;
      try {
        rules = sheet.cssRules;
      } catch (_) {
        continue;
      }
      const from = sheet.href || 'inline-style';
      if (!sheet.href) add('inline-style', 'css', '<style> (inline)');
      const walk = (list) => {
        for (const r of list) {
          if (r.type === 3) {
            const u = absUrl(r.href);
            add(u, 'css', u);
            edge(from, u, '@import');
          } else if (r.type === 5) {
            const first = cssUrls(r.style.getPropertyValue('src'), 1)[0];
            const u = first && safe(() => new URL(first.value, sheet.href || document.baseURI).href);
            if (u) {
              add(u, 'font', u);
              edge(from, u, '@font-face');
            }
          } else if (r.type === 1) {
            cssUrls(r.style.cssText, 3).forEach((x) => {
              if (x.value.startsWith('data:')) return;
              const u = safe(() => new URL(x.value, sheet.href || document.baseURI).href);
              if (!u) return;
              add(u, typeOf(u) === 'font' ? 'font' : 'image', u);
              edge(from, u, 'url()');
            });
          } else if (r.cssRules) walk(r.cssRules);
        }
      };
      walk(rules);
    }
    perf.forEach((r) => {
      const t = r.initiatorType;
      if (t === 'fetch' || t === 'xmlhttprequest' || t === 'beacon') {
        add(r.name, 'api', r.name);
        edge('page', r.name, t);
      } else if (!nodes.find((n) => n.id === r.name)) {
        add(r.name, typeOf(r.name), r.name);
        edge('page', r.name, t || 'resource');
      }
    });
    document.querySelectorAll('iframe[src]').forEach((f) => {
      add(f.src, 'iframe', f.src);
      edge('page', f.src, 'iframe');
    });
    const origin = location.origin;
    nodes.forEach((n) => {
      if (/^https?:/.test(n.id)) {
        const o = safe(() => new URL(n.id).origin); // an unparseable address (e.g. http://[ ) stays unclassified
        if (o) n.external = o !== origin;
      }
    });
    return {
      nodes: nodes.slice(0, 1500),
      edges: edges.slice(0, 3000),
      truncated: nodes.length > 1500,
      provenance:
        'read from the DOM, the readable CSS and the Performance entries. Which script loaded which file is not shown, because that cannot be read without running the code.',
    };
  }

  // Page overview / misc
  function pageInfo() {
    const doc = document;
    return {
      url: location.href,
      title: doc.title,
      doctype: doc.doctype ? doc.doctype.name : null,
      domCount: doc.getElementsByTagName('*').length,
      iframes: [...dom.querySelectorAll(doc, 'iframe')].map((f) => {
        let ok = false;
        try {
          ok = !!f.contentDocument;
        } catch (_) {
          /* a cross-origin frame cannot be read; it is reported as not accessible */
        }
        return { src: f.src, accessible: ok };
      }),
      shadowHosts: countShadow(),
      viewport: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
      scrollHeight: doc.documentElement.scrollHeight,
      readyState: doc.readyState,
    };
  }
  function countShadow() {
    let n = 0,
      i = 0;
    const w = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT);
    while (w.nextNode() && i++ < MAX_NODES) if (dom.shadowRoot(w.currentNode)) n++;
    return n;
  }

  function fullDom(keepScripts) {
    const clone = dom.cloneNode(document.documentElement, true);
    // Everything DevForge adds to the page uses an "__df_" id prefix.
    dom.querySelectorAll(clone, '[id^="__df_"]' + (keepScripts ? '' : ',script'))
      .forEach((n) => dom.remove(n));
    dom.querySelectorAll(clone, 'style').forEach((st) => {
      st.textContent = dom.textContent(st).replace(/<\/style/gi, '\\3c /style');
    });
    // Without scripts the saved file should hold no active content at all; with scripts kept the
    // user asked for the page as it is, but raw-text end tags are still broken up.
    if (keepScripts) escapeRawText(clone);
    else neutralizeTree(clone);
    return '<!DOCTYPE html>\n' + clone.outerHTML;
  }

  function responsiveReport() {
    const scrollW = document.documentElement.scrollWidth,
      cw = document.documentElement.clientWidth;
    const overflowing = [];
    if (scrollW > cw) {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
      let n = 0;
      while (w.nextNode() && n++ < MAX_NODES && overflowing.length < 25) {
        const el = w.currentNode;
        const r = dom.getBoundingClientRect(el);
        if (r.right > cw + 1 && r.width > 0)
          overflowing.push({
            h: handleOf(el),
            el:
              lc(dom.tagName(el)) +
              (el.id ? '#' + el.id : '') +
              (dom.classList(el)[0] ? '.' + dom.classList(el)[0] : ''),
            right: Math.round(r.right),
            width: Math.round(r.width),
          });
      }
    }
    const bps = new Set();
    for (const sheet of allSheets(document)) {
      let rules;
      try {
        rules = sheet.cssRules;
      } catch (_) {
        continue;
      }
      const walk = (l) => {
        for (const r of l) {
          if (r.type === 4) {
            (r.conditionText || r.media.mediaText)
              .match(/\d+(\.\d+)?(px|em|rem)/g)
              ?.forEach((x) => bps.add(x));
          }
          if (r.cssRules) walk(r.cssRules);
        }
      };
      walk(rules);
    }
    const hasViewportMeta = !!document.querySelector('meta[name=viewport]');
    return {
      viewportWidth: cw,
      scrollWidth: scrollW,
      horizontalOverflow: scrollW > cw,
      overflowing,
      breakpointsInCss: [...bps].sort((a, b) => parseFloat(a) - parseFloat(b)),
      viewportMeta: hasViewportMeta,
      note: 'Run at several widths using the panel (window resize via the tab). Cross-origin stylesheets are not included.',
    };
  }

  // Workflow recording / replay
  const rec = { on: false, steps: [], last: 0 };
  // Values that must not be written into a recorded workflow: passwords, hidden fields, one-time
  // codes, card numbers, and fields whose name suggests a secret.
  const secretField = (el) =>
    /^(password|hidden)$/i.test(el.type || '') ||
    /(^|\s)(cc-|one-time-code|new-password|current-password)/i.test(dom.getAttribute(el, 'autocomplete') || '') ||
    /(pass|pwd|secret|token|otp|cvv|cvc|card|ssn|iban|api.?key)/i.test((dom.getAttribute(el, 'name') || '') + ' ' + (el.id || ''));
  const recHandler = (e) => {
    // Only real user input is recorded; a page script could otherwise plant steps with its own
    // selectors and values.
    if (!rec.on || !e.isTrusted) return;
    const el = e.target;
    if (!isEl(el) || el.id === '__df_overlay_host') return;
    const sels = selectorsFor(el);
    const step = {
      t: Date.now() - rec.last,
      selector: sels[0].selector,
      alt: sels.slice(1, 3).map((s) => s.selector),
    };
    if (e.type === 'click') step.action = 'click';
    else if (e.type === 'change' || e.type === 'input') {
      if (e.type === 'input' && !/^(INPUT|TEXTAREA)$/.test(dom.tagName(el))) return;
      step.action = 'type';
      const secret = secretField(el);
      step.value = secret ? '' : el.value;
      if (secret) step.note = 'value not recorded (looks like a secret)';
      const last = rec.steps[rec.steps.length - 1];
      if (last && last.action === 'type' && last.selector === step.selector) {
        last.value = step.value;
        return;
      }
    } else return;
    rec.steps.push(step);
    rec.last = Date.now();
  };
  function record(on) {
    if (on && !rec.on) {
      rec.on = true;
      rec.steps = [];
      rec.last = Date.now();
      ['click', 'input', 'change'].forEach((n) => document.addEventListener(n, recHandler, true));
    } else if (!on && rec.on) {
      rec.on = false;
      ['click', 'input', 'change'].forEach((n) =>
        document.removeEventListener(n, recHandler, true)
      );
    }
    return { recording: rec.on, steps: rec.steps };
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  function resolveSel(sel, alts) {
    for (const s of [sel, ...(alts || [])]) {
      const el =
        s &&
        (s.startsWith('/')
          ? document.evaluate(s, document, null, 9, null).singleNodeValue
          : safe(() => document.querySelector(s)));
      if (el) return el;
    }
    return null;
  }
  function setValue(el, v) {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : el instanceof HTMLSelectElement
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  const WORKFLOW = { running: false, cancelled: false, MAX_STEPS: 200, MAX_MS: 10 * 60 * 1000 };
  async function runWorkflow(steps) {
    if (!Array.isArray(steps)) throw new Error('A workflow is a list of steps.');
    if (steps.length > WORKFLOW.MAX_STEPS) throw new Error('A workflow can have at most ' + WORKFLOW.MAX_STEPS + ' steps.');
    if (WORKFLOW.running) throw new Error('A workflow is already running on this page.');
    WORKFLOW.running = true;
    WORKFLOW.cancelled = false;
    const t0 = Date.now();
    try {
      return await runSteps(steps, t0);
    } finally {
      WORKFLOW.running = false;
    }
  }
  async function runSteps(steps, t0) {
    const log = [];
    const data = {};
    for (let i = 0; i < steps.length; i++) {
      if (WORKFLOW.cancelled || Date.now() - t0 > WORKFLOW.MAX_MS) {
        log.push({ i, ok: false, action: 'stop', error: WORKFLOW.cancelled ? 'Cancelled.' : 'Stopped: the run took longer than 10 minutes.' });
        return { log, data, failedAt: i };
      }
      const s = steps[i];
      try {
        if (s.action === 'wait') {
          await sleep(Math.min(+s.ms || 500, 30000));
          log.push({ i, ok: true, action: 'wait' });
          continue;
        }
        if (s.action === 'waitFor') {
          const to = Date.now() + Math.min(+s.timeout || 5000, 30000);
          let el;
          while (!(el = resolveSel(s.selector, s.alt)) && Date.now() < to) await sleep(100);
          if (!el) throw new Error('Timed out waiting for ' + s.selector);
          log.push({ i, ok: true, action: 'waitFor' });
          continue;
        }
        if (s.action === 'navigate') {
          // A workflow can be pasted from anywhere. Assigning a javascript: URL to location would
          // run it as page script, so only web addresses are followed.
          const dest = safe(() => new URL(s.url, location.href));
          if (!dest || !/^https?:$/.test(dest.protocol))
            throw new Error('Navigate only follows http and https addresses.');
          log.push({
            i,
            ok: true,
            action: 'navigate',
            note: 'navigation ends this run; re-run from the next step',
          });
          location.href = dest.href;
          return { log, data, interrupted: true };
        }
        const el = resolveSel(s.selector, s.alt);
        if (!el) throw new Error('Element not found: ' + s.selector);
        if (s.action === 'click') {
          el.scrollIntoView({ block: 'center' });
          el.click();
        } else if (s.action === 'type') {
          el.focus();
          setValue(el, s.value || '');
        } else if (s.action === 'extract') {
          data[s.name || 'step' + i] = s.attr
            ? dom.getAttribute(el, s.attr)
            : dom.textContent(el).trim().replace(/\s+/g, ' ');
        } else throw new Error('Unknown action ' + s.action);
        log.push({ i, ok: true, action: s.action, selector: s.selector });
        await sleep(Math.min(Math.max(+s.delay || 80, 0), 30000));
      } catch (e) {
        log.push({ i, ok: false, action: s.action, error: e.message });
        if (!s.continueOnError) return { log, data, failedAt: i };
      }
    }
    return { log, data };
  }

  // Site resource discovery (for "download all code")
  const EXT_KIND = {
    js: 'js',
    mjs: 'js',
    cjs: 'js',
    css: 'css',
    html: 'html',
    htm: 'html',
    xhtml: 'html',
    json: 'json',
    webmanifest: 'json',
    map: 'map',
    wasm: 'wasm',
    xml: 'data',
    txt: 'data',
    png: 'image',
    jpg: 'image',
    jpeg: 'image',
    gif: 'image',
    webp: 'image',
    avif: 'image',
    svg: 'image',
    ico: 'image',
    bmp: 'image',
    woff: 'font',
    woff2: 'font',
    ttf: 'font',
    otf: 'font',
    eot: 'font',
    mp4: 'media',
    webm: 'media',
    mp3: 'media',
    ogg: 'media',
    wav: 'media',
    m4a: 'media',
    m3u8: 'media',
    mov: 'media',
  };
  function kindFromUrl(u) {
    try {
      const p = new URL(u).pathname;
      const m = p.match(/\.([a-z0-9]{1,6})$/i);
      return m ? EXT_KIND[m[1].toLowerCase()] || null : null;
    } catch (_) {
      return null;
    }
  }
  function siteResources() {
    const out = new Map();
    const add = (u, kind, via) => {
      if (!u || SKIP_URL.test(u)) return;
      let a;
      try {
        a = new URL(u, document.baseURI);
      } catch (_) {
        return;
      }
      if (!/^https?:$/.test(a.protocol)) return;
      a.hash = '';
      const href = a.href;
      const k = kind || kindFromUrl(href) || 'other';
      const e = out.get(href);
      if (!e) out.set(href, { url: href, kind: k, via: [via] });
      else {
        if (!e.via.includes(via)) e.via.push(via);
        if (e.kind === 'other' && k !== 'other') e.kind = k;
      }
    };
    document.querySelectorAll('link[href]').forEach((l) => {
      const rel = lc(l.rel);
      let k = null;
      if (/stylesheet/.test(rel)) k = 'css';
      else if (/icon|apple-touch|mask-icon/.test(rel)) k = 'image';
      else if (/manifest/.test(rel)) k = 'json';
      else if (/modulepreload/.test(rel)) k = 'js';
      else if (/preload|prefetch/.test(rel))
        k = { script: 'js', style: 'css', font: 'font', image: 'image' }[lc(l.as)] || null;
      if (k) add(l.href, k, 'link[' + rel + ']');
    });
    document.querySelectorAll('script[src]').forEach((s) => add(s.src, 'js', 'script'));
    document
      .querySelectorAll('img,source,video,audio,track,embed,object,iframe,frame,input[type=image]')
      .forEach((n) => {
        const t = lc(dom.tagName(n));
        const k =
          t === 'iframe' || t === 'frame'
            ? 'html'
            : t === 'track'
              ? 'data'
              : t === 'video' ||
                  t === 'audio' ||
                  (t === 'source' &&
                    dom.parentElement(n) &&
                    /^(video|audio)$/i.test(dom.tagName(dom.parentElement(n))))
                ? 'media'
                : t === 'object' || t === 'embed'
                  ? null
                  : 'image';
        ['src', 'data', 'poster', 'data-src'].forEach((a) => {
          const v = dom.getAttribute(n, a);
          if (v) add(v, a === 'poster' ? 'image' : k, t + '[' + a + ']');
        });
        const ss = dom.getAttribute(n, 'srcset') || dom.getAttribute(n, 'data-srcset');
        if (ss)
          srcsetList(ss).forEach((c) => add(c.url, 'image', t + '[srcset]'));
      });
    document.querySelectorAll('use[href],use[xlink\\:href]').forEach((n) => {
      const v = dom.getAttribute(n, 'href') || dom.getAttribute(n, 'xlink:href');
      if (v && !v.startsWith('#')) add(v.split('#')[0], 'image', 'svg use');
    });
    document.querySelectorAll('[style*="url("]').forEach((n) => {
      cssUrls(dom.getAttribute(n, 'style'), 50).forEach((m) => add(m.value, null, 'style attr'));
    });
    const unreadable = [];
    for (const sheet of allSheets(document)) {
      let rules;
      try {
        rules = sheet.cssRules;
      } catch (_) {
        if (sheet.href) unreadable.push(sheet.href);
        continue;
      }
      const base = sheet.href || document.baseURI;
      const walk = (list) => {
        for (const r of list) {
          if (r.type === 3) {
            const dest = safe(() => new URL(r.href, base).href);
            if (dest) add(dest, 'css', '@import');
          } else if (r.type === 5 || r.type === 1) {
            cssUrls(r.cssText, 200).forEach((m) => {
              if (/^data:/i.test(m.value)) return;
              const dest = safe(() => new URL(m.value, base).href);
              if (dest) add(dest, r.type === 5 ? 'font' : null, r.type === 5 ? '@font-face' : 'css url()');
            });
          } else if (r.cssRules) walk(r.cssRules);
        }
      };
      walk(rules);
    }
    performance.getEntriesByType('resource').forEach((r) => {
      const it = r.initiatorType;
      if (it === 'fetch' || it === 'xmlhttprequest' || it === 'beacon') {
        try {
          const a = new URL(r.name);
          a.hash = '';
          if (!out.has(a.href)) out.set(a.href, { url: a.href, kind: 'api', via: ['perf:' + it] });
        } catch (_) {
          /* an unparseable address is not listed */
        }
        return;
      }
      const k = it === 'script' ? 'js' : it === 'img' ? 'image' : it === 'iframe' ? 'html' : null;
      add(r.name, k, 'perf:' + it);
    });
    const inlineScripts = [],
      inlineStyles = [];
    // Caps on how much inline code one call returns; "truncated" tells the panel when they apply.
    let inlineBudget = 20 * 1024 * 1024;
    document.querySelectorAll('script:not([src])').forEach((s, i) => {
      const t = dom.textContent(s) || '';
      if (t.trim() && inlineScripts.length < 500 && inlineBudget > 0) {
        inlineBudget -= Math.min(t.length, 2e6);
        inlineScripts.push({
          index: i,
          type: s.type || 'classic',
          code: t.length > 2e6 ? t.slice(0, 2e6) : t,
          truncated: t.length > 2e6,
        });
      }
    });
    document.querySelectorAll('style').forEach((s, i) => {
      if (s.id === '__df_overrides') return;
      const t = dom.textContent(s) || '';
      if (t.trim()) inlineStyles.push({ index: i, css: t.length > 2e6 ? t.slice(0, 2e6) : t });
    });
    return {
      page: location.href,
      base: document.baseURI,
      title: document.title,
      resources: [...out.values()].slice(0, 5000),
      inlineScripts,
      inlineStyles,
      unreadableSheets: unreadable,
      metaGenerator: (document.querySelector('meta[name=generator]') || {}).content || null,
    };
  }
  async function fetchInPage(url, maxBytes, timeoutMs) {
    // The limit is mandatory and enforced while reading, not only from Content-Length (a chunked
    // response has none).
    const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.min(maxBytes, 50 * 1024 * 1024) : 0;
    if (!limit) throw new Error('A size limit is required.');
    const u = new URL(url, document.baseURI);
    if (!/^https?:$/.test(u.protocol) || u.origin !== location.origin) throw new Error('not same-origin');
    // An optional time limit covers the whole request, reading the body included.
    const ctl = new AbortController();
    const timer = Number.isFinite(timeoutMs) && timeoutMs > 0 ? setTimeout(() => ctl.abort(), timeoutMs) : 0;
    try {
      return await readSameOrigin(u, limit, ctl.signal);
    } catch (e) {
      if (ctl.signal.aborted) throw new Error('timed out after ' + Math.round(timeoutMs / 1000) + ' s');
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  async function readSameOrigin(u, limit, signal) {
    // no-cache: revalidate, so a changed file is not exported from a stale copy.
    const r = await fetch(u.href, { credentials: 'same-origin', cache: 'no-cache', signal });
    if (new URL(r.url).origin !== location.origin) {
      if (r.body) r.body.cancel().catch(() => {});
      throw new Error('redirected to another origin');
    }
    const len = +r.headers.get('content-length') || 0;
    if (len > limit) throw new Error('too large (' + len + ' bytes)');
    const reader = r.body.getReader();
    const chunks = [];
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > limit) {
        reader.cancel().catch(() => {});
        throw new Error('too large (> ' + limit + ' bytes)');
      }
      chunks.push(value);
    }
    const buf = new Uint8Array(n);
    let at = 0;
    for (const c of chunks) {
      buf.set(c, at);
      at += c.length;
    }
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000)
      bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return {
      status: r.status,
      ok: r.ok,
      type: r.headers.get('content-type') || '',
      map: r.headers.get('sourcemap') || r.headers.get('x-sourcemap') || '',
      url: r.url,
      b64: btoa(bin),
      bytes: buf.length,
    };
  }

  // Screenshot support
  // Where the element is now, without scrolling.
  function rectNow(h) {
    const r = dom.getBoundingClientRect(target(h));
    return { x: r.x, y: r.y, w: r.width, h: r.height, vw: innerWidth, vh: innerHeight, dpr: devicePixelRatio, sy: scrollY };
  }
  // 'instant' skips the page's smooth scrolling where Chrome supports it; the panel still waits until the
  // page stands still, because older Chrome (116) ignores it in scrollIntoView and a page can keep scrolling.
  function scrollToY(y) {
    scrollTo({ top: y, behavior: 'instant' });
    return scrollY;
  }
  // Scrolls the element into view and reports where it ended up, for cropping a visible capture.
  function rectOf(h) {
    const el = target(h);
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    // Chrome 116 ignores 'instant' in scrollIntoView and glides there when the page asks for smooth
    // scrolling. scrollBy keeps it, so move each scrolling box and then the page by what is left.
    // A fixed element does not move with the page, so the page is left where it is.
    const scrollBy = Element.prototype.scrollBy;
    let fixed = getComputedStyle(el).position === 'fixed';
    for (let p = parentOf(el); p && p !== document.body && p !== document.documentElement; p = parentOf(p)) {
      const cs = getComputedStyle(p);
      if (cs.position === 'fixed') fixed = true;
      if (!/auto|scroll|overlay/.test(cs.overflowX + ' ' + cs.overflowY)) continue;
      const r = dom.getBoundingClientRect(el);
      const pr = dom.getBoundingClientRect(p);
      scrollBy.call(p, { top: r.top + r.height / 2 - (pr.top + pr.height / 2), left: r.left + r.width / 2 - (pr.left + pr.width / 2), behavior: 'instant' });
    }
    const r0 = dom.getBoundingClientRect(el);
    if (!fixed) window.scrollBy({ top: r0.top + r0.height / 2 - innerHeight / 2, left: r0.left + r0.width / 2 - innerWidth / 2, behavior: 'instant' });
    const r = dom.getBoundingClientRect(el);
    return {
      x: r.x,
      y: r.y,
      w: r.width,
      h: r.height,
      vw: innerWidth,
      vh: innerHeight,
      dpr: devicePixelRatio,
    };
  }
  // Fixed and sticky bars repeat on every frame of a stitched capture. The panel hides them after
  // the first frame and restores the exact inline values afterwards.
  let hiddenFixed = null;
  function fixedToggle(hide) {
    if (hide && !hiddenFixed) {
      hiddenFixed = [];
      const w = document.createTreeWalker(document.body || document.documentElement, 1);
      let n = 0;
      while (w.nextNode() && n++ < MAX_NODES) {
        const el = w.currentNode;
        const pos = getComputedStyle(el).position;
        if (pos !== 'fixed' && pos !== 'sticky') continue;
        // A fixed element (a header bar) is hidden so it does not repeat on every slice. A sticky one
        // keeps its place in the page, so it is drawn where it sits before it sticks (position static)
        // and comes out whole across slices (hiding it would cut off the part below the first slice).
        const prop = pos === 'sticky' ? 'position' : 'visibility';
        hiddenFixed.push({
          el,
          prop,
          value: el.style.getPropertyValue(prop),
          prio: el.style.getPropertyPriority(prop),
        });
        el.style.setProperty(prop, pos === 'sticky' ? 'static' : 'hidden', 'important');
      }
      if (state.overlay) state.overlay.style.display = 'none';
      return { hidden: hiddenFixed.length };
    }
    if (!hide && hiddenFixed) {
      for (const { el, prop, value, prio } of hiddenFixed) {
        if (value) el.style.setProperty(prop, value, prio);
        else el.style.removeProperty(prop);
      }
      const count = hiddenFixed.length;
      hiddenFixed = null;
      if (state.overlay) state.overlay.style.display = '';
      return { restored: count };
    }
    return { hidden: hiddenFixed ? hiddenFixed.length : 0 };
  }

  /*
   * Bridge to the page's main world. The panel installs a one-shot listener there, then asks us to
   * fire this event on the element. Event targets are shared between worlds, so the main-world
   * listener receives the real node (even inside an open shadow root) without any DOM marking.
   */
  function probeDispatch(h) {
    const el = target(h);
    el.dispatchEvent(new CustomEvent('__df_probe', { bubbles: true, composed: true }));
    return { ok: true };
  }

  function takeContextTarget() {
    const c = state.lastContext;
    state.lastContext = null;
    if (!c || Date.now() - c.t > 60000 || !c.el.isConnected) return null;
    select(c.el);
    return describe(c.el);
  }

  // Layout X-ray: outlines every box so spacing, overflow and alignment problems become visible.
  function xray(on) {
    let st = document.getElementById('__df_xray');
    if (on && !st) {
      st = document.createElement('style');
      st.id = '__df_xray';
      st.textContent =
        '*:not(#__df_overlay_host){outline:1px solid rgba(255,0,110,.45)!important;outline-offset:-1px!important}' +
        '*:not(#__df_overlay_host):hover{outline-color:rgba(0,180,255,.9)!important}';
      document.documentElement.appendChild(st);
    } else if (!on && st) dom.remove(st);
    return { on: !!document.getElementById('__df_xray') };
  }

  // Extension points for the agent/*.js modules injected right after this file.
  const destroyHooks = [];
  const kit = {
    state,
    target,
    byHandle,
    handleOf,
    selectorsFor,
    drawBox,
    clip,
    safe,
    prov,
    lc,
    isEl,
    dom,
    parentOf,
    allSheets,
    // Stylesheets DevForge adds to the page, left out of anything that reads the page's CSS.
    ownSheets: new WeakSet(),
    MAX_NODES,
    label: (el) =>
      isEl(el)
        ? lc(dom.tagName(el)) +
          (el.id ? '#' + el.id : '') +
          (dom.classList(el) && dom.classList(el).length ? '.' + [...dom.classList(el)].slice(0, 2).join('.') : '')
        : el && dom.nodeType(el) === 3
          ? '#text'
          : String(el && dom.nodeName(el)),
    onDestroy: (fn) => destroyHooks.push(fn),
    watchPanel,
    unwatchPanel,
  };
  // Our own nodes should never show up in audits, mutation logs or exports.
  kit.isOwn = (n) => {
    const el = isEl(n) ? n : n && dom.parentElement(n);
    return !!(el && el.closest && dom.closest(el, '[id^="__df_"]'));
  };

  // Exposed API
  window.__DF = {
    version: AGENT_VERSION,
    ping: () => ({ ok: true, url: location.href }),
    kit,
    extend(api) {
      for (const [k, fn] of Object.entries(api)) if (!(k in this)) this[k] = fn;
    },
    rectOf,
    rectNow,
    scrollToY,
    fixedToggle,
    probeDispatch,
    takeContextTarget,
    xray,
    pageInfo,
    startPick,
    stopPick,
    select: (h) => {
      const el = target(h);
      select(el);
      return describe(el);
    },
    selectBySelector,
    relative,
    describe: (h) => describe(target(h)),
    children,
    search,
    css: (h) => cssFor(target(h)),
    cascadeFor: (h, property) => cascadeFor(target(h), property),
    computedAll,
    edit,
    undo,
    redo,
    resetAll,
    history,
    patch,
    forceState,
    scriptsInfo,
    accessibilityAudit,
    contrastScan,
    performanceAudit,
    observeLongTasks,
    securityAudit,
    collectComponent,
    elementFacts,
    recreate,
    compareRecreation,
    extractData,
    resourceMap,
    fullDom,
    responsiveReport,
    siteResources,
    fetchInPage,
    record,
    runWorkflow,
    highlight: (h) => {
      const el = byHandle(h);
      // Labelled like pick mode (tag, #id, size), so the box says which element the row is.
      const shown = !!el && drawBox(el, null, 'highlight');
      if (shown) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      return { ok: !!el, shown };
    },
    clearHighlight: () => {
      if (state.hoverBox) state.hoverBox.box.style.display = 'none';
      // Forget the element too, or the next scroll or resize draws the box again (into a picture).
      state.boxed = null;
      return { ok: true };
    },
    // Takes back only a box that highlight() drew: the selected element gets its box again, or there is none.
    unhighlight: () => {
      if (!state.boxed || state.boxed.kind !== 'highlight') return { ok: true };
      if (state.selected && state.selected.isConnected) drawBox(state.selected, 'selected');
      else {
        state.hoverBox.box.style.display = 'none';
        state.boxed = null;
      }
      return { ok: true };
    },
    selectedHandle: () =>
      state.selected && state.selected.isConnected ? handleOf(state.selected) : null,
    destroy: () => {
      for (const fn of destroyHooks.splice(0)) safe(fn);
      stopPick();
      panelWatchers.clear();
      safe(() => chrome.runtime.onConnect.removeListener(onPanelConnect));
      for (const port of panelPorts) safe(() => port.disconnect());
      panelPorts.clear();
      record(false);
      WORKFLOW.cancelled = true;
      safe(resetAll);
      fixedToggle(false);
      xray(false);
      window.removeEventListener('scroll', onViewportChange, true);
      window.removeEventListener('resize', onViewportChange);
      document.removeEventListener('contextmenu', onContextMenu, true);
      if (state.overlay) dom.remove(state.overlay);
      if (state.styleEl) dom.remove(state.styleEl);
      if (defaultsFrame) dom.remove(defaultsFrame);
      delete window.__DF;
      return { ok: true };
    },
    _selectorsFor: (h) => selectorsFor(target(h)),
    _stats: () => ({
      handles: handles.size,
      undo: state.undo.length,
      redo: state.redo.length,
      changeLog: state.changeLog.length,
    }),
  };
})();
