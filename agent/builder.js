/*
 * Builder: places library sections on the page. Injected after agent.js and lib/buildtree.js.
 *
 * Everything is temporary. The sections are ordinary elements in this tab's DOM, marked with
 * data-df-build, and their CSS is one adopted stylesheet. Reload the page, or Remove all, and the page
 * is as the site sent it. Each tree is checked again here (DFBuildTree.sanitize) before any node is
 * made, and nodes are made one by one, never from an HTML string.
 */
(() => {
  const DF = window.__DF;
  const DFBuildTree = window.DFBuildTree;
  if (!DF || DF.builderInsert || !DFBuildTree) return;
  const { target, handleOf, drawBox, clip, onDestroy, dom, isOwn, label } = DF.kit;

  // Taken once, so a page element named "createElement" or "insertBefore" cannot get in the way.
  const createElement = Document.prototype.createElement;
  const createTextNode = Document.prototype.createTextNode;
  const insertBefore = Node.prototype.insertBefore;
  const appendChild = Node.prototype.appendChild;
  const ops = {
    el: (t) => createElement.call(document, t),
    attr: (el, k, v) => dom.setAttribute(el, k, v),
    text: (s) => createTextNode.call(document, s),
    add: (p, c) => appendChild.call(p, c),
  };

  const MAX_ITEMS = 200;
  const st = {
    items: new Map(), // id -> { el, kind, name, mode }
    css: new Map(), // kind -> css text
    sheet: null,
    style: null,
    seq: 0,
    placing: null, // { spec, where, port }
    host: null,
    line: null,
    tag: null,
    at: null, // { el, where } under the mouse
    done: [], // changes that can be undone, oldest first: { what, undo(), redo() }
    undone: [], // changes that were undone and can be done again
    arrange: null, // { port, drag, press } while sections can be dragged on the page
    edit: null, // { port, el, before } while text in the sections can be edited
    stylePreview: null, // { it, before } while a style slider is being moved
    codePreview: null, // { it, el, css, port } while typed code is shown before it is applied
    grip: null,
    outline: null,
    ghost: null,
    gap: null,
  };

  /* ---------- stylesheet ---------- */
  const varsRule = (vars) =>
    Object.entries(vars)
      .filter(([k, v]) => /^--dfb-[a-z-]{1,30}$/.test(k) && !/[{};<>\\]|\/\*|url\(|@import|expression/i.test(v))
      .map(([k, v]) => k + ':' + v)
      .join(';');
  function syncCss() {
    // A section's own extra CSS comes after the library CSS, scoped to that one section.
    const extra = [...st.items].filter(([, it]) => it.mode === 'css' && it.extraCss).map(([id, it]) => DFBuildTree.scopeCss(it.extraCss, it.kind, id).css);
    // Each section keeps the colours it was placed with, even when another section of the same kind
    // came with other colours (the library CSS is kept once per kind).
    const own = [...st.items].filter(([, it]) => it.mode === 'css' && Object.keys(it.vars).length).map(([id, it]) => '[data-df-build="' + id + '"]:not(#dfb-none):not(#dfb-none):not(#dfb-none){' + varsRule(it.vars) + '}');
    const text = [...st.css.values(), ...own, ...extra].filter(Boolean).join('\n');
    if (!text) {
      if (st.sheet) document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== st.sheet);
      if (st.style) dom.remove(st.style);
      st.sheet = st.style = null;
      return;
    }
    if (!st.sheet && !st.style) {
      try {
        st.sheet = new CSSStyleSheet();
        DF.kit.ownSheets.add(st.sheet);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, st.sheet];
      } catch (_) {
        st.sheet = null;
        st.style = ops.el('style');
        dom.setAttribute(st.style, 'id', '__df_build_css');
        appendChild.call(document.head || document.documentElement, st.style);
      }
    }
    if (st.sheet) st.sheet.replaceSync(text);
    else st.style.textContent = text;
  }

  // An inserted contact form must not send anything anywhere.
  const onSubmit = (e) => {
    const f = e.target;
    if (f instanceof Element && dom.closest(f, '[data-df-build]')) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };

  /* ---------- placing ---------- */
  function ensureHost() {
    if (st.host && st.host.isConnected) return;
    const host = ops.el('div');
    dom.setAttribute(host, 'id', '__df_build_host');
    host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647';
    const sh = host.attachShadow({ mode: 'closed' });
    const line = ops.el('div');
    line.style.cssText = 'position:fixed;display:none;box-sizing:border-box;pointer-events:none';
    const tag = ops.el('div');
    tag.style.cssText = 'position:fixed;display:none;background:#2563eb;color:#fff;font:12px/1.4 system-ui,sans-serif;padding:2px 6px;border-radius:3px;white-space:nowrap;pointer-events:none';
    sh.append(line, tag);
    appendChild.call(document.documentElement, host);
    // The shadow root is closed, so it is only reachable through this reference.
    Object.assign(st, { host, shadow: sh, line, tag, grip: null, outline: null, ghost: null });
  }
  const PHRASING = new Set([
    'a',
    'span',
    'strong',
    'em',
    'b',
    'i',
    'small',
    'img',
    'svg',
    'button',
    'input',
    'label',
    'select',
    'textarea',
    'code',
    'br',
    'path',
    'use',
    'abbr',
    'mark',
    'sup',
    'sub',
    'time',
    'picture',
    'source',
    'video',
    'canvas',
    'iframe',
  ]);
  // The element a section would go next to: the nearest ancestor that is a block on the page, and
  // a whole inserted section rather than a part of one.
  function blockAt(x, y) {
    let el = document.elementFromPoint(x, y);
    if (!el || isOwn(el)) return null;
    const built = dom.closest(el, '[data-df-build]');
    if (built) return built;
    while (el && el !== document.body && el !== document.documentElement) {
      const tag = String(dom.localName(el) || '').toLowerCase();
      const disp = getComputedStyle(el).display;
      if (!PHRASING.has(tag) && !/^(inline|contents|table-cell|table-row)/.test(disp)) break;
      el = dom.parentElement(el);
    }
    return el && el !== document.documentElement ? el : document.body;
  }
  function whereFor(el, y, mode) {
    if (el === document.body || mode === 'inside') return 'inside';
    const r = dom.getBoundingClientRect(el);
    return y < r.top + r.height / 2 ? 'before' : 'after';
  }
  const WHERE_TEXT = { before: 'Above', after: 'Below', inside: 'Inside, at the end of' };
  function drawLine(el, where) {
    ensureHost();
    const r = dom.getBoundingClientRect(el);
    const s = st.line.style;
    s.display = st.tag.style.display = 'block';
    s.left = Math.max(0, r.left) + 'px';
    s.width = Math.max(40, Math.min(r.width, innerWidth - Math.max(0, r.left))) + 'px';
    if (where === 'inside') {
      Object.assign(s, {
        top: Math.max(0, r.top) + 'px',
        height: Math.max(8, Math.min(r.height, innerHeight)) + 'px',
        border: '2px dashed #2563eb',
        background: 'rgba(37,99,235,.08)',
      });
    } else {
      const y = where === 'before' ? r.top : r.bottom;
      Object.assign(s, {
        top: Math.min(innerHeight - 4, Math.max(0, y - 2)) + 'px',
        height: '4px',
        border: '0',
        background: '#2563eb',
      });
    }
    st.tag.textContent = WHERE_TEXT[where] + ' ' + label(el);
    st.tag.style.left = Math.max(0, r.left) + 'px';
    const top = where === 'after' ? r.bottom + 4 : Math.max(0, r.top) - 22;
    st.tag.style.top = Math.min(innerHeight - 22, Math.max(0, top)) + 'px';
  }
  const hideLine = () => {
    if (st.line) st.line.style.display = st.tag.style.display = 'none';
  };

  const onMove = (e) => {
    if (!st.placing || !e.isTrusted) return;
    const el = blockAt(e.clientX, e.clientY);
    if (!el) return;
    const where = whereFor(el, e.clientY, st.placing.where);
    st.at = { el, where };
    drawLine(el, where);
  };
  const tell = (msg) => {
    try {
      chrome.runtime.sendMessage({ type: 'df:builder', ...msg });
    } catch (_) {
      /* panel closed */
    }
  };
  const swallow = (e) => {
    if (!st.placing) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };
  const onClick = (e) => {
    if (!st.placing || !e.isTrusted) return;
    swallow(e);
    const el = blockAt(e.clientX, e.clientY);
    if (!el) return;
    const where = whereFor(el, e.clientY, st.placing.where);
    const spec = st.placing.spec;
    stopPlacing();
    try {
      const r = placed(place(spec, el, where), 'Added');
      tell({ event: 'inserted', id: r.id });
    } catch (err) {
      tell({ event: 'failed' });
    }
  };
  const onKey = (e) => {
    if (st.placing && e.isTrusted && e.key === 'Escape') {
      swallow(e);
      stopPlacing();
      tell({ event: 'cancelled' });
    }
  };
  const BLOCKED = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'auxclick', 'contextmenu'];

  function stopPlacing() {
    const p = st.placing;
    st.placing = null;
    st.at = null;
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
    BLOCKED.forEach((n) => document.removeEventListener(n, swallow, true));
    hideLine();
    if (p && p.port) {
      try {
        p.port.disconnect();
      } catch (_) {
        /* already closed */
      }
    }
    return { placing: false };
  }

  // Starts placing: the next real click on the page puts the section there. Esc cancels. Like pick
  // mode it holds a port to the panel, so closing the panel ends it.
  function builderStartPlacing(spec, opts = {}) {
    checkSpec(spec);
    if (st.items.size >= MAX_ITEMS) throw new Error('There are already ' + MAX_ITEMS + ' sections on this page. Remove some first.');
    if (st.placing) stopPlacing();
    if (st.arrange) stopArrange();
    if (st.edit) stopEdit();
    if (DF.kit.state.picking) DF.stopPick();
    st.placing = { spec, where: opts.where === 'inside' ? 'inside' : 'auto', port: null };
    ensureHost();
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);
    BLOCKED.forEach((n) => document.addEventListener(n, swallow, true));
    try {
      const port = chrome.runtime.connect({ name: 'df-pick' });
      st.placing.port = port;
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (st.placing && st.placing.port === port) stopPlacing();
      });
    } catch (_) {
      /* the extension was reloaded: Esc still ends placing */
    }
    return { placing: true };
  }

  function checkSpec(spec) {
    if (!spec || typeof spec !== 'object' || !spec.tree) throw new Error('No section to insert.');
    if (!/^[a-z][a-z0-9-]{0,30}$/.test(String(spec.kind || ''))) throw new Error('A section needs a short lower-case name.');
  }

  // Puts a node above, below or inside an element, with the methods taken at start.
  function putNear(node, el, where) {
    const parent = dom.parentNode(el);
    if (where === 'inside' || !parent || el === document.body) appendChild.call(el, node);
    else insertBefore.call(parent, node, where === 'before' ? el : dom.nextSibling(el));
  }

  function place(spec, el, where) {
    checkSpec(spec);
    if (st.items.size >= MAX_ITEMS) throw new Error('There are already ' + MAX_ITEMS + ' sections on this page.');
    if (!el || !el.isConnected) throw new Error('That part of the page is gone. Try again.');
    const mode = spec.mode === 'tw' ? 'tw' : 'css';
    const { root, removed } = DFBuildTree.build(spec.tree, spec.kind, mode, ops);
    const id = 'b' + ++st.seq;
    dom.setAttribute(root, 'data-df-build', id);
    putNear(root, el, where);
    if (mode === 'css' && spec.css) st.css.set(spec.kind, String(spec.css).slice(0, 200000));
    syncCss();
    if (st.items.size === 0) document.addEventListener('submit', onSubmit, true);
    const item = { el: root, kind: spec.kind, name: clip(spec.name || spec.kind, 60), mode, spec, css: mode === 'css' ? String(spec.css || '').slice(0, 200000) : '', hidden: false, vars: {} };
    // A section saved to the Workspace comes back with its style and extra CSS, checked here again.
    if (mode === 'css') {
      styleApply(root, DFBuildTree.cleanStyle(spec.style || {}));
      if (spec.extraCss) item.extraCss = String(spec.extraCss).slice(0, 20000);
      for (const [k, v] of Object.entries(spec.vars && typeof spec.vars === 'object' ? spec.vars : {}).slice(0, 40)) {
        if (/^--dfb-[a-z-]{1,30}$/.test(k) && typeof v === 'string' && v.length <= 200) item.vars[k] = v;
      }
    }
    st.items.set(id, item);
    if (item.extraCss) syncCss();
    watchPage();
    return { id, handle: handleOf(root), removed, item };
  }

  // Inserts without a click: next to an element (handle or selector), or at the end of the page.
  function builderInsert(spec, opts = {}) {
    let el = document.body;
    if (opts.handle) el = target(opts.handle);
    else if (opts.selector) el = document.querySelector(String(opts.selector)) || null;
    if (!el) throw new Error('Nothing on the page matches ' + clip(opts.selector, 80) + '.');
    const where = ['before', 'after', 'inside'].includes(opts.where) ? opts.where : 'inside';
    return placed(place(spec, el, where), 'Added');
  }

  function builderList() {
    // pos: where it is in the page, top first (null when it is not on the page).
    const on = [...st.items.values()].filter((it) => it.el.isConnected).map((it) => it.el);
    on.sort((a, b) => (a === b ? 0 : a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    return [...st.items].map(([id, it]) => ({
      id,
      pos: it.el.isConnected ? on.indexOf(it.el) : null,
      kind: it.kind,
      name: it.name,
      mode: it.mode,
      onPage: it.el.isConnected,
      away: it.el.isConnected ? null : AWAY_TEXT[it.away] || 'the page removed it',
      hidden: it.hidden,
      label: label(it.el),
      handle: it.el.isConnected ? handleOf(it.el) : null,
    }));
  }
  function dropCssIfUnused(kind) {
    if (![...st.items.values()].some((it) => it.kind === kind && it.mode === 'css')) st.css.delete(kind);
  }
  const itemOf = (id) => {
    const it = st.items.get(id);
    if (!it) throw new Error('That section is no longer listed.');
    return it;
  };

  /* ---------- changes that can be undone ---------- */
  // Builder keeps its own history, apart from Inspect's live edits, so its list only shows what was
  // done to the sections. A section taken off the page is kept here so undo can put it back.
  const MAX_HISTORY = 300;
  function record(what, undo, redo) {
    if (st.codePreview) commitCode();
    st.done.push({ what: clip(what, 120), undo, redo });
    if (st.done.length > MAX_HISTORY) st.done.shift();
    st.undone.length = 0;
  }
  // Where an element sits now, so it can be put back there.
  const spot = (el) => ({ parent: dom.parentNode(el), next: dom.nextSibling(el) });
  function putAt(el, at) {
    if (!at || !at.parent || !at.parent.isConnected) throw new Error('The place it was in is gone from the page.');
    const next = at.next && dom.parentNode(at.next) === at.parent ? at.next : null;
    insertBefore.call(at.parent, el, next);
  }
  function afterChange() {
    syncCss();
    if (gripFor && !st.items.has(gripFor)) hideGrip();
    if (st.items.size) document.addEventListener('submit', onSubmit, true);
    else document.removeEventListener('submit', onSubmit, true);
    watchPage();
  }
  // Takes a section off the page and out of the list; returns what is needed to put it back.
  function detach(id) {
    const it = itemOf(id);
    const at = it.el.isConnected ? spot(it.el) : null;
    dom.remove(it.el);
    st.items.delete(id);
    dropCssIfUnused(it.kind);
    return { id, it, at };
  }
  function attach({ id, it, at }) {
    if (st.items.size >= MAX_ITEMS) throw new Error('There are already ' + MAX_ITEMS + ' sections on this page.');
    // After the page drew that part again the old spot is gone; the noted spot is the same place in the new one.
    try {
      putAt(it.el, at);
    } catch (e) {
      if (!putBack(it)) throw e;
    }
    st.items.set(id, it);
    if (it.css) st.css.set(it.kind, it.css);
  }
  // Records a section that was just placed (or copied), so undo takes it away again.
  function placed(r, verb) {
    const id = r.id;
    const it = r.item;
    let kept = null;
    record(
      verb + ' ' + it.name,
      () => {
        kept = detach(id);
        afterChange();
      },
      () => {
        attach(kept);
        afterChange();
      }
    );
    return { id, handle: r.handle, removed: r.removed };
  }

  function builderRemove(id) {
    commitEdit();
    const kept = detach(id);
    afterChange();
    record(
      'Removed ' + kept.it.name,
      () => {
        attach(kept);
        afterChange();
      },
      () => {
        detach(id);
        afterChange();
      }
    );
    if (!st.items.size && !st.arrange && st.host) {
      dom.remove(st.host);
      st.host = null;
    }
    return { removed: id };
  }
  // Every section off the page in one step that undo can reverse.
  function builderRemoveAll() {
    stopPlacing();
    commitEdit();
    const ids = [...st.items.keys()];
    if (!ids.length) return { removed: 0 };
    let kept = ids.map(detach);
    afterChange();
    record(
      'Removed all ' + ids.length + ' sections',
      () => {
        for (const k of kept.slice().reverse()) attach(k);
        afterChange();
      },
      () => {
        kept = ids.map(detach);
        afterChange();
      }
    );
    if (!st.arrange && st.host) {
      dom.remove(st.host);
      st.host = null;
    }
    return { removed: ids.length };
  }
  // Forgets everything, history included: used when the agent goes away.
  function builderClear() {
    stopPlacing();
    stopArrange();
    stopEdit();
    for (const it of st.items.values()) dom.remove(it.el);
    st.items.clear();
    st.css.clear();
    st.done.length = st.undone.length = 0;
    st.stylePreview = null;
    if (st.codePreview) closePort(st.codePreview.port);
    st.codePreview = null;
    syncCss();
    watchPage();
    document.removeEventListener('submit', onSubmit, true);
    if (st.host) dom.remove(st.host);
    st.host = null;
    return { cleared: true };
  }

  /* ---------- move, copy, hide ---------- */
  function moveTo(id, el, where) {
    const it = itemOf(id);
    if (!it.el.isConnected) throw new Error('That section is not on the page any more.');
    if (!el || !el.isConnected || el === it.el || dom.contains(it.el, el)) throw new Error('A section cannot go inside itself.');
    const from = spot(it.el);
    putNear(it.el, el, where);
    const to = spot(it.el);
    record(
      'Moved ' + it.name,
      () => putAt(it.el, from),
      () => putAt(it.el, to)
    );
    return { moved: id };
  }
  // The element next to a section in its block that a person can see, skipping DevForge's own
  // elements and things the page does not draw (scripts, styles, hidden parts). Moving past those
  // would look like nothing happened.
  const drawn = (n) => !isOwn(n) && getComputedStyle(n).display !== 'none';
  function neighbour(el, dir) {
    let n = el;
    do n = dir < 0 ? dom.previousElementSibling(n) : dom.nextElementSibling(n);
    while (n && !drawn(n));
    return n;
  }
  function builderMoveStep(id, dir) {
    commitEdit();
    const it = itemOf(id);
    if (!it.el.isConnected) throw new Error('That section is not on the page any more.');
    const n = neighbour(it.el, dir);
    if (!n) throw new Error(dir < 0 ? it.name + ' is already first in its part of the page.' : it.name + ' is already last in its part of the page.');
    return moveTo(id, n, dir < 0 ? 'before' : 'after');
  }
  // The copy is made from the section as it is now, so text edited on the page is copied too.
  function builderDuplicate(id) {
    const it = itemOf(id);
    if (!it.el.isConnected) throw new Error('That section is not on the page any more.');
    if (st.items.size >= MAX_ITEMS) throw new Error('There are already ' + MAX_ITEMS + ' sections on this page.');
    commitEdit();
    commitCode();
    const root = dom.cloneNode(it.el, true);
    for (const n of [root, ...dom.querySelectorAll(root, '[contenteditable]')]) dom.removeAttribute(n, 'contenteditable');
    root.style.removeProperty('opacity');
    const nid = 'b' + ++st.seq;
    dom.setAttribute(root, 'data-df-build', nid);
    putNear(root, it.el, 'after');
    const item = { ...it, el: root };
    st.items.set(nid, item);
    afterChange();
    return placed({ id: nid, handle: handleOf(root), removed: [], item }, 'Copied');
  }
  // A site's CSS may style [hidden], so the section is hidden with an inline rule that wins.
  function setHidden(it, on) {
    it.hidden = on;
    if (on) it.el.style.setProperty('display', 'none', 'important');
    else it.el.style.removeProperty('display');
  }
  // For the before and after pictures: every shown section is out of view for a moment, with no step in
  // the history. They come back by themselves after 15 seconds if the panel never asks.
  function builderPeek(off) {
    clearTimeout(st.peekTimer);
    if (st.peek) for (const it of st.peek) if (!it.hidden) it.el.style.removeProperty('display');
    st.peek = null;
    if (!off) return { off: 0 };
    commitEdit();
    st.peek = [...st.items.values()].filter((it) => it.el.isConnected && !it.hidden);
    for (const it of st.peek) it.el.style.setProperty('display', 'none', 'important');
    st.peekTimer = setTimeout(() => builderPeek(false), 15000);
    return { off: st.peek.length };
  }
  function builderHide(id, on) {
    commitEdit();
    const it = itemOf(id);
    const was = it.hidden;
    if (was === !!on) return { hidden: was };
    setHidden(it, !!on);
    record(
      (on ? 'Hid ' : 'Showed ') + it.name,
      () => setHidden(it, was),
      () => setHidden(it, !!on)
    );
    return { hidden: !!on };
  }

  /* ---------- the page draws a part again ---------- */
  // Sites made with React, Vue and the like can draw a part of the page again and drop what they did not
  // make. Each section remembers the elements around it as paths from <body> (tag and place among the
  // siblings with that tag, Builder's sections and DevForge's own elements not counted), so the paths
  // still fit the newly drawn elements. A section that is gone goes back next to them. It is left off
  // when the page went to another address (it comes back if the page returns there), when the spot is
  // not there any more, or when the page removed it again and again in a short time.
  const BACK_LIMIT = 5;
  const BACK_WINDOW_MS = 10000;
  const mine = (n) => !!n && dom.nodeType(n) === 1 && (dom.hasAttribute(n, 'data-df-build') || isOwn(n));
  // A hash that starts with "#/" or "#!" is a route on sites that keep their pages there; others are
  // jumps within the page and do not count. "#/" alone is the same first page as no hash.
  const here = () => {
    const route = /^#[/!]/.test(location.hash) && !/^#!?\/?$/.test(location.hash) ? location.hash : '';
    return location.origin + location.pathname + location.search + route;
  };
  function pathOf(el) {
    const steps = [];
    let n = el;
    while (n && n !== document.body) {
      const id = dom.getAttribute(n, 'id');
      if (id && document.getElementById(id) === n) {
        steps.unshift({ id });
        return steps;
      }
      const p = dom.parentElement(n);
      if (!p || steps.length >= 40) return null;
      const tag = dom.localName(n);
      let i = 0;
      for (const c of dom.children(p)) {
        if (c === n) break;
        if (dom.localName(c) === tag && !mine(c)) i++;
      }
      steps.unshift({ tag, i });
      n = p;
    }
    return n === document.body ? steps : null;
  }
  function resolve(path) {
    if (!path) return null;
    let n = document.body;
    for (const step of path) {
      if (step.id) {
        n = document.getElementById(step.id);
        if (!n || mine(n)) return null;
        continue;
      }
      let i = step.i;
      let found = null;
      for (const c of dom.children(n)) {
        if (dom.localName(c) !== step.tag || mine(c)) continue;
        if (i-- === 0) {
          found = c;
          break;
        }
      }
      if (!found) return null;
      n = found;
    }
    return n;
  }
  const sideOf = (el, dir) => {
    let n = el;
    do n = dir < 0 ? dom.previousElementSibling(n) : dom.nextElementSibling(n);
    while (n && mine(n));
    return n;
  };
  // Notes where every section on the page is now. A section inside another section goes along with it.
  function remember() {
    if (!st.items.size) return;
    const on = [...st.items.values()].filter((it) => it.el.isConnected);
    const order = on.slice().sort((a, b) => (a.el === b.el ? 0 : a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    order.forEach((it, i) => {
      const parent = dom.parentElement(it.el);
      if (!parent) return;
      it.rank = i;
      if (dom.closest(parent, '[data-df-build]')) {
        it.home = { inSection: true };
        return;
      }
      const prev = sideOf(it.el, -1);
      const next = sideOf(it.el, 1);
      const nextTo = (n) => (n && dom.nodeType(n) === 1 && dom.hasAttribute(n, 'data-df-build') ? dom.getAttribute(n, 'data-df-build') : null);
      it.home = {
        url: here(),
        parent: pathOf(parent),
        prev: prev && pathOf(prev),
        next: next && pathOf(next),
        prevSection: nextTo(dom.previousElementSibling(it.el)),
        nextSection: nextTo(dom.nextElementSibling(it.el)),
      };
      if (it.away) {
        it.away = null;
        it.backAt = [];
      }
    });
  }
  // Next to the section it sat beside when that one is on the page, else after the element before it
  // (past any sections there), so sections that sat together keep their order.
  function putBack(it) {
    const h = it.home;
    if (!h || h.inSection) return false;
    const beside = (id) => {
      const o = id && st.items.get(id);
      return o && o !== it && o.el.isConnected ? o.el : null;
    };
    const before = beside(h.prevSection);
    if (before) {
      insertBefore.call(dom.parentNode(before), it.el, dom.nextSibling(before));
      return true;
    }
    const after = beside(h.nextSection);
    if (after) {
      insertBefore.call(dom.parentNode(after), it.el, after);
      return true;
    }
    const prev = resolve(h.prev);
    if (prev) {
      let at = dom.nextSibling(prev);
      while (at && (mine(at) || dom.nodeType(at) !== 1)) at = dom.nextSibling(at);
      insertBefore.call(dom.parentNode(prev), it.el, at);
      return true;
    }
    const next = resolve(h.next);
    if (next) {
      insertBefore.call(dom.parentNode(next), it.el, next);
      return true;
    }
    const parent = resolve(h.parent);
    if (parent && !h.prev && !h.next) {
      appendChild.call(parent, it.el);
      return true;
    }
    return false;
  }
  // Short, for the panel's list; the panel's message says more.
  const AWAY_TEXT = {
    address: 'the page is at another address',
    gone: 'its spot is gone',
    keeps: 'the page keeps removing it',
  };
  function setAway(id, it, why) {
    if (it.away === why) return;
    it.away = why;
    tell({ event: 'away', id, why });
  }
  let watching = null;
  let rememberTimer = 0;
  function checkGone() {
    const gone = [...st.items].filter(([, it]) => !it.el.isConnected && it.home && !it.home.inSection && it.away !== 'keeps');
    if (!gone.length) {
      clearTimeout(rememberTimer);
      rememberTimer = setTimeout(remember, 300);
      return;
    }
    const now = Date.now();
    const back = [];
    for (const [id, it] of gone.sort(([, a], [, b]) => (a.rank || 0) - (b.rank || 0))) {
      if (it.home.url !== here()) {
        setAway(id, it, 'address');
        continue;
      }
      it.backAt = (it.backAt || []).filter((t) => now - t < BACK_WINDOW_MS);
      if (it.backAt.length >= BACK_LIMIT) {
        setAway(id, it, 'keeps');
        continue;
      }
      if (!putBack(it)) {
        setAway(id, it, 'gone');
        continue;
      }
      it.backAt.push(now);
      it.away = null;
      back.push(id);
    }
    if (back.length) {
      syncCss();
      tell({ event: 'back', ids: back });
    }
  }
  function watchPage() {
    if (st.items.size && !watching) {
      watching = new MutationObserver(checkGone);
      watching.observe(document.documentElement, { childList: true, subtree: true });
    } else if (!st.items.size && watching) {
      watching.disconnect();
      watching = null;
      clearTimeout(rememberTimer);
    }
  }
  // The panel's "Put back": next to where it was if that spot is there, else at the end of the page.
  function builderPutBack(id) {
    const it = itemOf(id);
    if (it.el.isConnected) return { back: id, where: 'already' };
    const near = (!it.home || it.home.url === here()) && putBack(it);
    if (!near) appendChild.call(document.body, it.el);
    it.away = null;
    it.backAt = [];
    syncCss();
    remember();
    return { back: id, where: near ? 'spot' : 'end' };
  }

  /* ---------- style panel ---------- */
  // Inline styles on the section's root, checked by DFBuildTree.cleanStyle. While a slider is moved the
  // panel sends previews; the change is recorded once, when it is let go, so one move is one undo step.
  const styleRead = (el, names) => Object.fromEntries(names.map((n) => [n, el.style.getPropertyValue(n)]));
  function styleApply(el, values) {
    for (const [n, v] of Object.entries(values)) {
      if (v) el.style.setProperty(n, v);
      else el.style.removeProperty(n);
    }
  }
  function styleOf(it) {
    const cs = getComputedStyle(it.el);
    const now = {};
    for (const n of Object.keys(DFBuildTree.STYLE)) {
      now[n] = it.el.style.getPropertyValue(n) || (n === 'padding-block' ? cs.paddingTop : n === 'padding-inline' ? cs.paddingLeft : cs.getPropertyValue(n).trim());
    }
    const set = Object.keys(DFBuildTree.STYLE).filter((n) => it.el.style.getPropertyValue(n));
    return { id: idOf(it.el), name: it.name, mode: it.mode, values: now, set };
  }
  function builderStyleOf(id) {
    const it = itemOf(id);
    if (!it.el.isConnected) throw new Error(it.name + ' is not on the page any more.');
    return styleOf(it);
  }
  function commitStyle() {
    const p = st.stylePreview;
    st.stylePreview = null;
    if (!p || !p.it.el.isConnected) return;
    const names = Object.keys(p.before);
    const after = styleRead(p.it.el, names);
    if (names.every((n) => after[n] === p.before[n])) return;
    const { it, before } = p;
    record(
      'Changed the style of ' + it.name,
      () => styleApply(it.el, before),
      () => styleApply(it.el, after)
    );
  }
  function builderStyle(id, props, opts = {}) {
    commitEdit();
    const it = itemOf(id);
    if (!it.el.isConnected) throw new Error(it.name + ' is not on the page any more.');
    if (it.mode !== 'css') throw new Error(it.name + ' uses Tailwind classes, so its look comes from those classes.');
    if (st.stylePreview && st.stylePreview.it !== it) commitStyle();
    const clean = DFBuildTree.cleanStyle(props);
    const p = st.stylePreview || (st.stylePreview = { it, before: {} });
    for (const n of Object.keys(clean)) if (!(n in p.before)) p.before[n] = it.el.style.getPropertyValue(n);
    styleApply(it.el, clean);
    if (!opts.preview) commitStyle();
    return styleOf(it);
  }

  /* ---------- code editor ---------- */
  // The panel shows a section's HTML (short class names) and its extra CSS, and sends back a tree it
  // read from what was typed. The tree is checked again here and built into a new root, which takes the
  // old root's place; the old root is kept, so undo puts back the very same nodes and the changes made
  // to them before stay undoable. Inline styles (the style panel, Hide) move over to whichever root is
  // on the page.
  function swapRoot(it, el, css) {
    const old = it.el;
    if (old !== el) {
      const style = dom.getAttribute(old, 'style');
      if (style) dom.setAttribute(el, 'style', style);
      else dom.removeAttribute(el, 'style');
      const parent = dom.parentNode(old);
      if (parent) {
        insertBefore.call(parent, el, old);
        dom.remove(old);
      }
      it.el = el;
    }
    it.extraCss = css;
    syncCss();
  }
  function commitCode() {
    const p = st.codePreview;
    st.codePreview = null;
    if (!p) return;
    closePort(p.port);
    const { it } = p;
    const after = { el: it.el, css: it.extraCss || '' };
    if (after.el === p.el && after.css === p.css) return;
    record(
      'Changed the code of ' + it.name,
      () => swapRoot(it, p.el, p.css),
      () => swapRoot(it, after.el, after.css)
    );
  }
  function codeItem(id) {
    const it = itemOf(id);
    if (!it.el.isConnected) throw new Error(it.name + ' is not on the page any more.');
    if (it.mode !== 'css') throw new Error(it.name + ' uses Tailwind classes; its look comes from those classes.');
    return it;
  }
  function builderCodeOf(id) {
    commitEdit();
    const it = codeItem(id);
    return { id, name: it.name, kind: it.kind, tree: DFBuildTree.fromDom(it.el, { kind: it.kind, scoped: true }), css: it.extraCss || '' };
  }
  function builderSetCode(id, code, opts = {}) {
    commitEdit();
    if (st.stylePreview) commitStyle();
    const it = codeItem(id);
    if (st.codePreview && st.codePreview.it !== it) commitCode();
    const css = String((code && code.css) || '').slice(0, 20000);
    const { root, removed } = DFBuildTree.build(code && code.tree, it.kind, 'css', ops);
    dom.setAttribute(root, 'data-df-build', id);
    if (!st.codePreview) {
      // Closing the panel is a Close without Apply.
      const p = (st.codePreview = { it, el: it.el, css: it.extraCss || '', port: null });
      p.port = panelPort((port) => {
        if (st.codePreview === p && p.port === port) builderCodeCancel();
      });
    }
    swapRoot(it, root, css);
    const scoped = DFBuildTree.scopeCss(css, it.kind, id);
    if (!opts.preview) commitCode();
    return { id, removed, cssRemoved: scoped.removed, handle: handleOf(root) };
  }
  // The section as it is on the page now, for Copy code and Save: its tree read back from the page,
  // the style panel's values, its extra CSS and the site values it was placed with.
  function builderSnapshot(id) {
    commitEdit();
    const it = itemOf(id);
    if (!it.el.isConnected) throw new Error(it.name + ' is not on the page any more.');
    const style = it.mode === 'css' ? DFBuildTree.cleanStyle(styleRead(it.el, Object.keys(DFBuildTree.STYLE))) : {};
    for (const k of Object.keys(style)) if (!style[k]) delete style[k];
    return { version: 1, kind: it.kind, name: it.name, mode: it.mode, tree: DFBuildTree.fromDom(it.el, { kind: it.kind, scoped: true, tw: it.mode === 'tw' }), extraCss: it.mode === 'css' ? it.extraCss || '' : '', style, vars: { ...it.vars } };
  }

  // Close without Apply: the section goes back to how it was before the typing started.
  function builderCodeCancel() {
    const p = st.codePreview;
    st.codePreview = null;
    if (p) {
      closePort(p.port);
      swapRoot(p.it, p.el, p.css);
    }
    return { cancelled: !!p };
  }

  function step(from, to, name) {
    const op = from[from.length - 1];
    if (!op) throw new Error('Nothing to ' + name + '.');
    op[name](); // if this throws (the page took the place away) the change stays where it was
    from.pop();
    to.push(op);
    return { what: op.what };
  }
  // A text edit still open is kept first, so it becomes the change that undo takes back.
  const builderUndo = () => (commitEdit(), commitStyle(), commitCode(), step(st.done, st.undone, 'undo'));
  const builderRedo = () => (commitEdit(), commitStyle(), commitCode(), step(st.undone, st.done, 'redo'));
  const builderHistory = () => ({ done: st.done.map((o) => o.what), undone: st.undone.map((o) => o.what).reverse() });

  /* ---------- dragging sections on the page ---------- */
  // While arranging, the section under the mouse gets an outline and a grip. Press anywhere on it and
  // move a few pixels to drag it; a plain click still reaches the page. While dragging, the section is
  // dimmed, a label follows the mouse, a gap opens where it will land, and the page scrolls by itself
  // near the top and bottom of the window. Letting go moves it, Esc cancels. Closing the panel ends it.
  const DRAG_START_PX = 6;
  const EDGE_PX = 70;
  function ensureArrangeUi() {
    ensureHost();
    if (st.grip) return;
    const outline = ops.el('div');
    outline.style.cssText = 'position:fixed;display:none;pointer-events:none;box-sizing:border-box;border:2px dashed #2563eb;border-radius:4px;background:rgba(37,99,235,.04)';
    const grip = ops.el('div');
    grip.style.cssText =
      'position:fixed;display:none;pointer-events:auto;cursor:grab;user-select:none;touch-action:none;background:#2563eb;color:#fff;font:600 13px/1.3 system-ui,sans-serif;padding:6px 12px;border-radius:6px;box-shadow:0 2px 6px rgba(0,0,0,.3)';
    dom.setAttribute(grip, 'role', 'button');
    dom.setAttribute(grip, 'aria-label', 'Drag to move this section');
    const ghost = ops.el('div');
    ghost.style.cssText =
      'position:fixed;display:none;pointer-events:none;box-sizing:border-box;max-width:320px;background:rgba(219,234,254,.92);border:2px solid #2563eb;border-radius:6px;color:#1e3a8a;font:600 13px/1.3 system-ui,sans-serif;padding:10px 14px;box-shadow:0 8px 24px rgba(0,0,0,.25);white-space:nowrap;overflow:hidden;text-overflow:ellipsis';
    st.shadow.append(outline, grip, ghost);
    Object.assign(st, { outline, grip, ghost });
    grip.addEventListener('pointerdown', onGripDown);
  }
  // The gap is a real element in the page, so the content around it makes room. Its id starts with
  // __df_, so audits, exports and the mutation log leave it out.
  function gapEl() {
    if (st.gap) return st.gap;
    const g = ops.el('div');
    dom.setAttribute(g, 'id', '__df_build_gap');
    g.style.cssText =
      'all:initial;display:flex;align-items:center;justify-content:center;box-sizing:border-box;height:56px;margin:8px 0;border:2px dashed #2563eb;border-radius:6px;background:rgba(37,99,235,.08);color:#1d4ed8;font:600 13px/1.3 system-ui,sans-serif';
    g.append(ops.text('Drop here'));
    st.gap = g;
    return g;
  }
  const removeGap = () => {
    if (st.gap) dom.remove(st.gap);
  };
  const rectOf = (el) => (el instanceof Range ? Range.prototype.getBoundingClientRect.call(el) : dom.getBoundingClientRect(el));
  function outlineAt(el, text) {
    ensureArrangeUi();
    const r = rectOf(el);
    Object.assign(st.outline.style, { display: 'block', left: r.left - 2 + 'px', top: r.top - 2 + 'px', width: r.width + 4 + 'px', height: r.height + 4 + 'px' });
    if (text) {
      st.tag.textContent = text;
      st.tag.style.display = 'block';
      st.tag.style.left = Math.max(0, r.left) + 'px';
      st.tag.style.top = Math.min(innerHeight - 22, Math.max(0, r.top - 24)) + 'px';
    }
  }
  function hideOutline() {
    if (st.outline) st.outline.style.display = 'none';
    if (st.tag) st.tag.style.display = 'none';
  }
  let gripFor = null; // id of the section the grip belongs to
  function showGrip(id) {
    const it = st.items.get(id);
    if (!it || !it.el.isConnected || it.hidden) return hideGrip();
    const r = rectOf(it.el);
    if (r.bottom < 0 || r.top > innerHeight) return hideGrip();
    ensureArrangeUi();
    gripFor = id;
    outlineAt(it.el);
    const g = st.grip;
    g.textContent = '⠿ Drag ' + it.name;
    g.style.display = 'block';
    g.style.left = Math.max(4, r.left + 4) + 'px';
    g.style.top = Math.min(innerHeight - 34, Math.max(4, r.top + 4)) + 'px';
  }
  function hideGrip() {
    gripFor = null;
    if (st.grip) st.grip.style.display = 'none';
    hideOutline();
  }
  const idOf = (el) => {
    const s = el instanceof Element ? dom.closest(el, '[data-df-build]') : null;
    return s ? dom.getAttribute(s, 'data-df-build') : null;
  };

  function startDrag(id, x, y) {
    const a = st.arrange;
    const it = st.items.get(id);
    a.press = null;
    if (!it || !it.el.isConnected || it.hidden) return;
    ensureArrangeUi();
    const de = document.documentElement;
    a.drag = {
      id,
      x,
      y,
      raf: 0,
      opacity: [it.el.style.getPropertyValue('opacity'), it.el.style.getPropertyPriority('opacity')],
      select: [de.style.getPropertyValue('user-select'), de.style.getPropertyPriority('user-select')],
    };
    it.el.style.setProperty('opacity', '0.35', 'important');
    de.style.setProperty('user-select', 'none', 'important');
    try {
      getSelection().removeAllRanges();
    } catch (_) {
      /* no selection to clear */
    }
    hideGrip();
    st.ghost.textContent = 'Moving ' + it.name;
    st.ghost.style.display = 'block';
    trackDrag();
    const d = a.drag;
    const scroll = () => {
      if (!st.arrange || st.arrange.drag !== d) return;
      let v = 0;
      if (d.y < EDGE_PX) v = -Math.ceil((EDGE_PX - d.y) / 4);
      else if (d.y > innerHeight - EDGE_PX) v = Math.ceil((d.y - (innerHeight - EDGE_PX)) / 4);
      if (v) {
        const before = scrollY;
        scrollBy(0, v);
        if (scrollY !== before) trackDrag();
      }
      d.raf = requestAnimationFrame(scroll);
    };
    d.raf = requestAnimationFrame(scroll);
  }
  // Moves the label to the mouse and opens the gap where the section would land.
  function trackDrag() {
    const d = st.arrange && st.arrange.drag;
    if (!d) return;
    st.ghost.style.left = Math.min(innerWidth - 40, d.x + 14) + 'px';
    st.ghost.style.top = Math.min(innerHeight - 40, d.y + 14) + 'px';
    const under = document.elementFromPoint(d.x, d.y);
    if (under && st.gap && (under === st.gap || dom.contains(st.gap, under))) return; // over the gap: keep it
    const el = blockAt(d.x, d.y);
    const it = st.items.get(d.id);
    if (!el || !it || el === it.el || dom.contains(it.el, el)) {
      st.at = null;
      removeGap();
      return;
    }
    const where = whereFor(el, d.y, 'auto');
    if (st.at && st.at.el === el && st.at.where === where && st.gap && st.gap.isConnected) return;
    st.at = { el, where };
    putNear(gapEl(), el, where);
  }
  function endDrag() {
    const a = st.arrange;
    if (!a) return;
    a.press = null;
    const d = a.drag;
    a.drag = null;
    st.at = null;
    removeGap();
    hideLine();
    if (st.ghost) st.ghost.style.display = 'none';
    document.removeEventListener('pointerup', onArrangeUp, true);
    if (!d) return;
    cancelAnimationFrame(d.raf);
    const it = st.items.get(d.id);
    if (it) {
      it.el.style.removeProperty('opacity');
      if (d.opacity[0]) it.el.style.setProperty('opacity', d.opacity[0], d.opacity[1]);
    }
    const de = document.documentElement;
    de.style.removeProperty('user-select');
    if (d.select[0]) de.style.setProperty('user-select', d.select[0], d.select[1]);
  }
  const onArrangeMove = (e) => {
    if (!st.arrange || !e.isTrusted) return;
    const a = st.arrange;
    if (a.press && !a.drag && Math.hypot(e.clientX - a.press.x, e.clientY - a.press.y) >= DRAG_START_PX) startDrag(a.press.id, e.clientX, e.clientY);
    if (a.drag) {
      e.preventDefault();
      a.drag.x = e.clientX;
      a.drag.y = e.clientY;
      trackDrag();
      return;
    }
    if (a.press || isOwn(e.target)) return; // pressed but not moved yet, or over the grip itself
    const id = idOf(e.target);
    if (id) showGrip(id);
    else hideGrip();
  };
  // A press on a section may become a drag. Form fields inside it keep working.
  const onSectionDown = (e) => {
    const a = st.arrange;
    if (!a || !e.isTrusted || e.button !== 0 || a.drag || isOwn(e.target)) return;
    const id = idOf(e.target);
    const it = id && st.items.get(id);
    if (!it || it.hidden || dom.closest(e.target, 'input,textarea,select')) return;
    a.press = { id, x: e.clientX, y: e.clientY };
    document.addEventListener('pointerup', onArrangeUp, true);
  };
  function onGripDown(e) {
    if (!st.arrange || !e.isTrusted || e.button !== 0 || !gripFor) return;
    e.preventDefault();
    e.stopPropagation();
    document.addEventListener('pointerup', onArrangeUp, true);
    startDrag(gripFor, e.clientX, e.clientY);
  }
  // The one click that follows letting go must not reach the page (a link under the mouse would open).
  // Later clicks go through.
  let swallowClickUntil = 0;
  const onArrangeClick = (e) => {
    if (Date.now() >= swallowClickUntil) return;
    swallowClickUntil = 0;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };
  function onArrangeUp(e) {
    const a = st.arrange;
    if (!a || !e.isTrusted) return;
    if (!a.drag) return endDrag(); // a plain click: let it through
    e.preventDefault();
    e.stopPropagation();
    const id = a.drag.id;
    const at = st.at;
    endDrag();
    swallowClickUntil = Date.now() + 400;
    if (!at) return;
    try {
      moveTo(id, at.el, at.where);
      tell({ event: 'moved', id });
    } catch (_) {
      tell({ event: 'move-failed' });
    }
    showGrip(id);
  }
  const onArrangeKey = (e) => {
    if (st.arrange && st.arrange.drag && e.isTrusted && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      endDrag();
      swallowClickUntil = Date.now() + 400;
    }
  };
  const onArrangeScroll = () => {
    if (!st.arrange) return;
    if (st.arrange.drag) trackDrag();
    else hideGrip();
  };
  // While a press may turn into a drag, the page must not start selecting text or dragging a link.
  const onArrangeNative = (e) => {
    if (st.arrange && (st.arrange.press || st.arrange.drag)) e.preventDefault();
  };
  const ARRANGE_EVENTS = [
    ['pointermove', onArrangeMove],
    ['pointerdown', onSectionDown],
    ['pointercancel', endDrag],
    ['click', onArrangeClick],
    ['keydown', onArrangeKey],
    ['dragstart', onArrangeNative],
    ['selectstart', onArrangeNative],
  ];
  // Holds a port to the panel, as pick mode does, so closing the panel ends the mode.
  function panelPort(onClose) {
    try {
      const port = chrome.runtime.connect({ name: 'df-pick' });
      port.onDisconnect.addListener(() => {
        void chrome.runtime.lastError; // read, so Chrome does not list it as unchecked
        onClose(port);
      });
      return port;
    } catch (_) {
      return null; // the extension was reloaded: the panel's button still ends it
    }
  }
  const closePort = (port) => {
    try {
      if (port) port.disconnect();
    } catch (_) {
      /* already closed */
    }
  };
  function builderStartArrange() {
    if (st.placing) stopPlacing();
    if (st.edit) stopEdit();
    if (DF.kit.state.picking) DF.stopPick();
    if (st.arrange) return { arranging: true };
    st.arrange = { port: null, drag: null, press: null };
    ensureArrangeUi();
    ARRANGE_EVENTS.forEach(([n, fn]) => document.addEventListener(n, fn, true));
    window.addEventListener('scroll', onArrangeScroll, { capture: true, passive: true });
    st.arrange.port = panelPort((port) => {
      if (st.arrange && st.arrange.port === port) stopArrange();
    });
    return { arranging: true };
  }
  function stopArrange() {
    const a = st.arrange;
    if (!a) return { arranging: false };
    endDrag();
    st.arrange = null;
    hideGrip();
    ARRANGE_EVENTS.forEach(([n, fn]) => document.removeEventListener(n, fn, true));
    window.removeEventListener('scroll', onArrangeScroll, true);
    closePort(a.port);
    return { arranging: false };
  }

  /* ---------- editing text on the page ---------- */
  // Click a piece of text in a section to change it; Enter or a click elsewhere keeps it, Esc puts the
  // old text back. Only elements that hold nothing but text can be edited, so a link or an icon inside
  // cannot be lost. While this is on, links and buttons in the sections do nothing.
  const TEXT_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'a', 'button', 'span', 'li', 'label', 'blockquote', 'figcaption', 'small', 'strong', 'em', 'b', 'i', 'td', 'th', 'dt', 'dd', 'summary', 'cite']);
  const MAX_TEXT = 2000;
  const setText = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent').set;
  // With the "site's own text" option, text outside Builder's sections can be edited too. The site's own
  // fields and editors are left alone.
  function textTarget(n) {
    const el = n instanceof Element ? n : null;
    if (!el || isOwn(el) || !TEXT_TAGS.has(String(dom.localName(el)).toLowerCase())) return null;
    const id = idOf(el);
    const it = id && st.items.get(id);
    if (id ? !it || it.hidden : !(st.edit && st.edit.site)) return null;
    if (!id && dom.closest(el, '[contenteditable],input,textarea,select,svg,math')) return null;
    const kids = [...dom.childNodes(el)];
    if (!kids.length || kids.some((k) => dom.nodeType(k) !== 3)) return null;
    return String(dom.textContent(el)).trim() ? el : null;
  }
  // On the site's own pages most text sits next to links or inside wrappers (headings with icons,
  // paragraphs with links, pages run through a translator). There the piece of text under the mouse is
  // edited on its own, so the elements around it stay as they are.
  const EDIT_SKIP = '[contenteditable],input,textarea,select,option,svg,math,script,style,noscript,[id^="__df_"]';
  const caretAt = Document.prototype.caretRangeFromPoint;
  function runAt(x, y) {
    if (!st.edit || !st.edit.site || typeof caretAt !== 'function') return null;
    let r;
    try {
      r = caretAt.call(document, x, y);
    } catch (_) {
      return null;
    }
    const n = r && r.startContainer;
    if (!n || dom.nodeType(n) !== 3 || !String(dom.textContent(n)).trim()) return null;
    const parent = dom.parentNode(n);
    if (!(parent instanceof Element) || dom.closest(parent, EDIT_SKIP)) return null;
    const range = document.createRange();
    range.selectNodeContents(n);
    const over = [...range.getClientRects()].some((b) => x >= b.left - 1 && x <= b.right + 1 && y >= b.top - 1 && y <= b.bottom + 1);
    return over ? range : null;
  }
  function beginRun(range) {
    const node = range.startContainer;
    commitEdit();
    const parent = dom.parentNode(node);
    if (!parent) return;
    const wrap = document.createElement('span');
    dom.setAttribute(wrap, 'data-df-edit', '');
    insertBefore.call(parent, wrap, node);
    appendChild.call(wrap, node);
    beginEdit(wrap);
    st.edit.run = node;
  }
  function beginEdit(el) {
    commitEdit();
    const e = st.edit;
    e.el = el;
    e.before = dom.textContent(el);
    dom.setAttribute(el, 'contenteditable', 'plaintext-only');
    el.focus();
    try {
      const sel = getSelection();
      sel.selectAllChildren(el);
      sel.collapseToEnd();
    } catch (_) {
      /* the caret stays where the browser put it */
    }
    outlineAt(el, 'Enter keeps it, Esc puts the old text back');
  }
  function finishEdit(keep) {
    const e = st.edit;
    const el = e && e.el;
    if (!el) return;
    e.el = null;
    dom.removeAttribute(el, 'contenteditable');
    hideOutline();
    const before = e.before;
    const run = e.run;
    e.run = null;
    if (run) return finishRun(el, run, before, keep);
    let after = String(dom.textContent(el)).replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
    if (!keep || !after) after = before;
    setText.call(el, after);
    if (after === before) return;
    const id = idOf(el);
    const it = id && st.items.get(id);
    record(
      it ? 'Edited text in ' + it.name : 'Edited page text: ' + clip(after, 40),
      () => setText.call(el, before),
      () => setText.call(el, after)
    );
    tell(id ? { event: 'edited', id } : { event: 'edited' });
  }
  // The text goes back as the same text node, without the wrapper, keeping the spaces that separated it
  // from the links around it.
  function finishRun(wrap, run, before, keep) {
    const typed = String(dom.textContent(wrap)).replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
    const after = keep && typed ? before.match(/^\s*/)[0] + typed + before.match(/\s*$/)[0] : before;
    const parent = dom.parentNode(wrap);
    if (parent) insertBefore.call(parent, run, wrap);
    dom.remove(wrap);
    setText.call(run, after);
    if (after === before) return;
    record(
      'Edited page text: ' + clip(typed, 40),
      () => setText.call(run, before),
      () => setText.call(run, after)
    );
    tell({ event: 'edited' });
  }
  const commitEdit = () => finishEdit(true);
  const onEditMove = (e) => {
    if (!st.edit || !e.isTrusted || st.edit.el) return;
    const t = textTarget(e.target) || runAt(e.clientX, e.clientY);
    if (t) outlineAt(t, 'Click to edit this text');
    else hideOutline();
  };
  // In the sections, links and buttons do nothing while editing; with the site option, on the whole page.
  const onEditClick = (e) => {
    if (!st.edit || !e.isTrusted || !(e.target instanceof Element) || isOwn(e.target)) return;
    if (!st.edit.site && !dom.closest(e.target, '[data-df-build]')) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    if (st.edit.el && dom.contains(st.edit.el, e.target)) return;
    const t = textTarget(e.target);
    if (t) return beginEdit(t);
    const run = runAt(e.clientX, e.clientY);
    if (run) beginRun(run);
  };
  const onEditKey = (e) => {
    const el = st.edit && st.edit.el;
    if (!el || !e.isTrusted || e.target !== el) return;
    e.stopPropagation(); // typing must not reach the page's own shortcuts
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      finishEdit(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      finishEdit(false);
    }
  };
  const onEditBlur = (e) => {
    if (st.edit && st.edit.el && e.target === st.edit.el) finishEdit(true);
  };
  const onEditScroll = () => {
    if (st.edit && !st.edit.el) hideOutline();
  };
  const EDIT_EVENTS = [
    ['pointermove', onEditMove],
    ['click', onEditClick],
    ['keydown', onEditKey],
    ['focusout', onEditBlur],
  ];
  function builderStartEdit(opts = {}) {
    if (st.placing) stopPlacing();
    if (st.arrange) stopArrange();
    if (DF.kit.state.picking) DF.stopPick();
    const site = !!(opts && opts.site);
    if (st.edit) {
      if (st.edit.site && !site && st.edit.el && !idOf(st.edit.el)) commitEdit();
      st.edit.site = site;
      return { editing: true, site };
    }
    st.edit = { port: null, el: null, before: '', site };
    ensureArrangeUi();
    EDIT_EVENTS.forEach(([n, fn]) => document.addEventListener(n, fn, true));
    window.addEventListener('scroll', onEditScroll, { capture: true, passive: true });
    st.edit.port = panelPort((port) => {
      if (st.edit && st.edit.port === port) stopEdit();
    });
    return { editing: true, site };
  }
  function stopEdit() {
    const e = st.edit;
    if (!e) return { editing: false };
    commitEdit();
    st.edit = null;
    hideOutline();
    EDIT_EVENTS.forEach(([n, fn]) => document.removeEventListener(n, fn, true));
    window.removeEventListener('scroll', onEditScroll, true);
    closePort(e.port);
    return { editing: false };
  }

  function builderShow(id) {
    const it = st.items.get(id);
    if (!it || !it.el.isConnected) throw new Error('That section is not on the page any more.');
    if (it.hidden) throw new Error(it.name + ' is hidden. Show it again first.');
    it.el.scrollIntoView({ block: 'center' });
    drawBox(it.el, it.name);
    return { shown: id };
  }
  const builderState = () => ({ placing: !!st.placing, arranging: !!st.arrange, editing: !!st.edit, editSite: !!(st.edit && st.edit.site), code: st.codePreview ? idOf(st.codePreview.it.el) : null, count: st.items.size, undo: st.done.length, redo: st.undone.length });

  /* ---------- the site's own look ---------- */
  // Any CSS colour (oklch, color(), names) as [r, g, b, a], by letting a canvas draw it.
  const paint = (() => {
    let ctx = null;
    return (c) => {
      try {
        ctx =
          ctx ||
          new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = '#000';
        ctx.fillStyle = c;
        ctx.fillRect(0, 0, 1, 1);
        return [...ctx.getImageData(0, 0, 1, 1).data];
      } catch (_) {
        return null;
      }
    };
  })();
  const hex = (p) =>
    '#' +
    p
      .slice(0, 3)
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('');
  const lum = (p) => {
    const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(p[0]) + 0.7152 * f(p[1]) + 0.0722 * f(p[2]);
  };
  const contrast = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
  const visible = (el) => {
    const r = dom.getBoundingClientRect(el);
    return r.width > 0 && r.height > 0 && !isOwn(el) && !dom.closest(el, '[data-df-build]');
  };
  // Seen by a person: not hidden, not see-through, and not parked beside the page (a slider's other
  // slides, a closed menu). checkVisibility also looks at the parents; Chrome 116 does not have it.
  const inSight = (el, cs) => {
    const r = dom.getBoundingClientRect(el);
    if (r.right <= 0 || r.left >= innerWidth || cs.visibility !== 'visible' || parseFloat(cs.opacity) < 0.1) return false;
    // Chrome before 121 knows these options as checkOpacity and checkVisibilityCSS and ignores the new names.
    return typeof el.checkVisibility !== 'function' || el.checkVisibility({ opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true });
  };
  const chroma = (p) => Math.max(p[0], p[1], p[2]) - Math.min(p[0], p[1], p[2]);

  // Reads the page's text font, text and background colours, an accent colour (the most used filled
  // button, else the link colour) and the button corner radius. Values are what the browser draws.
  function builderSiteLook() {
    const body = document.body || document.documentElement;
    const bcs = getComputedStyle(body);
    let bg = paint(bcs.backgroundColor);
    if (!bg || bg[3] === 0) bg = paint(getComputedStyle(document.documentElement).backgroundColor);
    if (!bg || bg[3] === 0) bg = [255, 255, 255, 255];
    const text = paint(bcs.color) || [17, 24, 39, 255];
    const byColour = new Map(); // hex -> { n, radii: [{ r, pill }] }
    for (const el of [...document.querySelectorAll('button, a, [role="button"], input[type="submit"]')].slice(0, 1500)) {
      if (!visible(el)) continue;
      const cs = getComputedStyle(el);
      const p = paint(cs.backgroundColor);
      if (!p || p[3] <= 200 || contrast(p, bg) <= 1.6 || !inSight(el, cs)) continue;
      const k = hex(p);
      const e = byColour.get(k) || { n: 0, radii: [] };
      e.n++;
      const r = parseFloat(cs.borderTopLeftRadius);
      const half = dom.getBoundingClientRect(el).height / 2;
      if (r >= 0) e.radii.push({ r: Math.min(r, half), pill: r >= 12 && r >= half - 1 });
      byColour.set(k, e);
    }
    let accent = null;
    let accentFrom = '';
    let radii = [];
    // Black, white and grey buttons are often controls (close, play, a menu); a brand colour has a hue,
    // so a coloured button counts twice.
    const score = ([k, e]) => e.n * (chroma(paint(k)) > 40 ? 2 : 1);
    const top = [...byColour].sort((a, b) => score(b) - score(a))[0];
    if (top) {
      accent = paint(top[0]);
      accentFrom = 'buttons';
      radii = top[1].radii;
    } else {
      const link = [...document.querySelectorAll('a[href]')].slice(0, 200).find(visible);
      const p = link && paint(getComputedStyle(link).color);
      if (p && contrast(p, bg) > 1.6 && hex(p) !== hex(text)) {
        accent = p;
        accentFrom = 'links';
      }
    }
    const vars = {
      '--dfb-text': hex(text),
      '--dfb-bg': hex(bg),
      '--dfb-muted': 'color-mix(in srgb, ' + hex(text) + ' 70%, ' + hex(bg) + ')',
      '--dfb-surface': 'color-mix(in srgb, ' + hex(text) + ' 4%, ' + hex(bg) + ')',
      '--dfb-border': 'color-mix(in srgb, ' + hex(text) + ' 15%, ' + hex(bg) + ')',
      '--dfb-font': clip(bcs.fontFamily, 200),
    };
    if (accent) {
      vars['--dfb-accent'] = hex(accent);
      vars['--dfb-on-accent'] = contrast(accent, [255, 255, 255]) >= contrast(accent, [17, 24, 39]) ? '#ffffff' : '#111827';
    }
    // A button whose corners are half its height or more is a pill. Sections get pill buttons too, but
    // their cards and fields keep the default corners, since a card with a 999px radius is a capsule.
    if (radii.length) {
      if (radii.filter((x) => x.pill).length * 2 > radii.length) vars['--dfb-btn-radius'] = '999px';
      else {
        const r = Math.round(radii.map((x) => x.r).sort((a, b) => a - b)[Math.floor(radii.length / 2)]);
        vars['--dfb-radius'] = vars['--dfb-btn-radius'] = r + 'px';
      }
    }
    // Tailwind's CSS always declares --tw-* custom properties (v4 through @property rules), so a
    // readable stylesheet says for certain. Class names are only a guess, used when some CSS cannot be
    // read (a stylesheet from another site).
    let twCss = false;
    let unreadable = 0;
    let seen = 0;
    const scan = (list) => {
      for (const r of list) {
        if (twCss || ++seen > 30000) return;
        if (r.name && String(r.name).startsWith('--tw-')) twCss = true;
        else if (r.style) for (let i = 0; i < r.style.length && !twCss; i++) twCss = r.style[i].startsWith('--tw-');
        if (r.cssRules) scan(r.cssRules);
      }
    };
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      if (sheet === st.sheet) continue;
      try {
        scan(sheet.cssRules);
      } catch (_) {
        unreadable++;
      }
    }
    const sample = [...document.querySelectorAll('[class]')].slice(0, 600).map((e) => String(dom.getAttribute(e, 'class')));
    const utility = sample.filter((c) => /(^|\s)(flex|grid|hidden|p[xytblr]?-\d|m[xytblr]?-\d|text-(xs|sm|base|lg|xl)|bg-[a-z]+-\d{2,3}|rounded(-\w+)?)(\s|$)/.test(c)).length;
    return {
      vars,
      font: clip(bcs.fontFamily, 120),
      accentFrom,
      // 'css': found in the page's stylesheets. 'classes': only the class names suggest it.
      tailwind: twCss ? 'css' : unreadable && utility >= 8 ? 'classes' : '',
    };
  }

  // Which of the given class names the page's own readable stylesheets define. Tailwind only ships
  // the classes a site uses, so a stock class can be missing even on a Tailwind site.
  function builderClassCoverage(names) {
    const want = new Set((Array.isArray(names) ? names : []).slice(0, 2000).map(String));
    const defined = new Set();
    let unreadable = 0;
    let rules = 0;
    const take = (sel) => {
      for (const m of String(sel).matchAll(/\.((?:\\.|[\w-])+)/g)) {
        const name = m[1].replace(/\\(.)/g, '$1');
        if (want.has(name)) defined.add(name);
      }
    };
    const walk = (list) => {
      for (const r of list) {
        if (++rules > 60000) return;
        if (r.selectorText) take(r.selectorText);
        if (r.cssRules) walk(r.cssRules);
      }
    };
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      if (sheet === st.sheet) continue;
      try {
        walk(sheet.cssRules);
      } catch (_) {
        unreadable++;
      }
    }
    return {
      defined: [...defined],
      missing: [...want].filter((n) => !defined.has(n)),
      unreadable,
    };
  }

  // Before the page goes into the back/forward cache: end placing, dragging and editing, and close their
  // ports here, so the panel sees a plain close and nothing is still on when the page comes back.
  window.addEventListener('pagehide', () => {
    stopPlacing();
    stopArrange();
    stopEdit();
  });

  onDestroy && onDestroy(builderClear);
  // Every call from the panel may have moved a section, so the spots are noted again after it.
  const noting = (fns) =>
    Object.fromEntries(
      Object.entries(fns).map(([name, fn]) => [
        name,
        (...args) => {
          const r = fn(...args);
          if (r && typeof r.then === 'function') return r.finally(remember);
          remember();
          return r;
        },
      ])
    );
  DF.extend(noting({
    builderStartPlacing,
    builderStopPlacing: stopPlacing,
    builderInsert,
    builderList,
    builderRemove,
    builderRemoveAll,
    builderClear,
    builderMoveStep,
    builderDuplicate,
    builderHide,
    builderUndo,
    builderRedo,
    builderHistory,
    builderStartArrange,
    builderStopArrange: stopArrange,
    builderStartEdit,
    builderStopEdit: stopEdit,
    builderShow,
    builderStyle,
    builderStyleOf,
    builderCodeOf,
    builderSetCode,
    builderCodeCancel,
    builderSnapshot,
    builderState,
    builderSiteLook,
    builderClassCoverage,
    builderPutBack,
    builderPeek,
  }));
})();
