// Builder sections are small JSON trees, not HTML strings. This file checks a tree against an
// allow-list, builds real DOM nodes from it, and writes it out as HTML text for copying. It is loaded
// by the panel and by the page agent, so a tree is checked again on the page before it is built.
//
// A node is { t: tag, c: class names, tw: Tailwind classes, a: attributes, k: children }. A child is
// a node or a string. `c` is turned into scoped class names (dfb-<section>__<name>) for the live
// insert; `tw` is used instead when the section is copied or inserted with Tailwind classes.
// var, not const: the panel loads this file into the page again when the page holds an older copy,
// and a second const with the same name would stop the new copy from running.
var DFBuildTree = (() => {
  const TAGS = new Set(
    'section header footer nav main aside article div span h1 h2 h3 h4 h5 h6 p a ul ol li strong em small b i br hr blockquote figure figcaption cite button form label input textarea select option details summary dl dt dd img table thead tbody tr th td time mark code pre'.split(
      ' '
    )
  );
  const VOID = new Set(['br', 'hr', 'img', 'input']);
  // Attributes allowed on every tag, then per tag. Event handlers, style, id and src on anything but
  // img are never on these lists, so they are dropped.
  const GLOBAL = new Set(['title', 'role', 'lang', 'dir', 'hidden']);
  const PER_TAG = {
    a: ['href', 'target', 'rel'],
    img: ['src', 'alt', 'width', 'height', 'loading'],
    button: ['type'],
    input: ['type', 'name', 'placeholder', 'required', 'value', 'min', 'max', 'step', 'checked', 'autocomplete'],
    textarea: ['name', 'placeholder', 'rows', 'required'],
    select: ['name', 'required'],
    option: ['value', 'selected'],
    th: ['colspan', 'rowspan', 'scope'],
    td: ['colspan', 'rowspan'],
    time: ['datetime'],
    details: ['open'],
    ol: ['start'],
    li: ['value'],
  };
  const INPUT_TYPES = new Set(['text', 'email', 'tel', 'url', 'number', 'search', 'checkbox', 'radio', 'date']);
  const BUTTON_TYPES = new Set(['button', 'submit', 'reset']);
  const LIMITS = { depth: 30, nodes: 2000, text: 5000, attr: 500 };

  // Control characters and spaces are removed before the scheme is read, so "java\tscript:" is seen
  // as javascript:.
  const scheme = (v) => {
    let s = '';
    for (const ch of String(v)) {
      const c = ch.charCodeAt(0);
      if (c > 0x20 && !(c >= 0x7f && c <= 0x9f)) s += ch;
    }
    const m = /^([a-z][a-z0-9+.-]*):/i.exec(s);
    return m ? m[1].toLowerCase() : '';
  };
  function safeHref(v) {
    const s = scheme(v);
    return s === '' || s === 'http' || s === 'https' || s === 'mailto' || s === 'tel';
  }
  function safeSrc(v) {
    const s = scheme(v);
    if (s === '' || s === 'http' || s === 'https') return true;
    return s === 'data' && /^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(String(v).trim());
  }
  const okName = (n) => /^[a-z][a-z0-9_-]{0,40}$/i.test(n);
  const okClassList = (v) => typeof v === 'string' && /^[\w\s:/.[\]%#()-]*$/.test(v) && v.length <= LIMITS.attr;

  function cleanAttrs(tag, attrs, removed) {
    const out = {};
    if (!attrs || typeof attrs !== 'object') return out;
    const allowed = PER_TAG[tag] || [];
    for (const [rawName, rawValue] of Object.entries(attrs)) {
      const name = String(rawName).toLowerCase();
      const value = rawValue === true ? '' : String(rawValue == null ? '' : rawValue).slice(0, LIMITS.attr);
      const aria = /^aria-[a-z]+$/.test(name);
      const data = /^data-[a-z0-9-]+$/.test(name) && !name.startsWith('data-df');
      if (!(GLOBAL.has(name) || allowed.includes(name) || aria || data)) {
        removed.push(name.startsWith('on') ? 'event handler ' + name : name + ' attribute on <' + tag + '>');
        continue;
      }
      if (name === 'href' && !safeHref(value)) {
        removed.push((scheme(value) || 'unsafe') + ': link');
        continue;
      }
      if (name === 'src' && !safeSrc(value)) {
        removed.push((scheme(value) || 'unsafe') + ': image address');
        continue;
      }
      if (name === 'type' && tag === 'input' && !INPUT_TYPES.has(value.toLowerCase())) {
        removed.push('input type "' + value + '"');
        continue;
      }
      if (name === 'type' && tag === 'button' && !BUTTON_TYPES.has(value.toLowerCase())) {
        removed.push('button type "' + value + '"');
        continue;
      }
      if (name === 'target' && value !== '_blank' && value !== '_self') {
        removed.push('target "' + value + '"');
        continue;
      }
      out[name] = value;
    }
    // A link that opens a new tab must not hand the new page a reference back to this one.
    if (tag === 'a' && out.target === '_blank') out.rel = 'noopener noreferrer';
    return out;
  }

  // Returns a new tree with only allowed tags and attributes, and a list of what was left out.
  function sanitize(tree) {
    const removed = [];
    let count = 0;
    const walk = (n, depth) => {
      if (typeof n === 'string' || typeof n === 'number') return String(n).slice(0, LIMITS.text);
      if (!n || typeof n !== 'object' || Array.isArray(n)) return null;
      if (depth > LIMITS.depth || ++count > LIMITS.nodes) {
        removed.push('content past the size limit');
        return null;
      }
      const tag = String(n.t || '').toLowerCase();
      if (!TAGS.has(tag)) {
        removed.push('<' + (tag || '?') + '> element');
        return null;
      }
      const out = { t: tag, a: cleanAttrs(tag, n.a, removed) };
      const names = (Array.isArray(n.c) ? n.c : n.c ? String(n.c).split(/\s+/) : []).filter(Boolean);
      if (names.every(okName)) {
        if (names.length) out.c = names;
      } else removed.push('class names on <' + tag + '>');
      if (n.tw != null) {
        if (okClassList(n.tw)) out.tw = String(n.tw).trim();
        else removed.push('Tailwind classes on <' + tag + '>');
      }
      if (!VOID.has(tag) && Array.isArray(n.k)) out.k = n.k.map((x) => walk(x, depth + 1)).filter((x) => x != null);
      return out;
    };
    const root = walk(tree, 0);
    return { tree: root, removed: [...new Set(removed)] };
  }

  // 'short' is the code editor's view: the names as they are in the tree, without the section prefix.
  const classOf = (node, section, mode, isRoot) => {
    if (mode === 'tw') return node.tw || '';
    if (mode === 'short') return (node.c || []).join(' ');
    const names = (node.c || []).map((n) => 'dfb-' + section + '__' + n);
    return (isRoot ? ['dfb', 'dfb-' + section] : []).concat(names).join(' ');
  };

  // Builds DOM nodes through `ops`, so the page agent can pass its own wrappers for the DOM calls a
  // page could have replaced. ops: { el(tag), attr(el, name, value), text(str), add(parent, child) }.
  function build(tree, section, mode, ops) {
    const { tree: clean, removed } = sanitize(tree);
    if (!clean || typeof clean === 'string') throw new Error('The section has no element to insert.');
    const make = (n, isRoot) => {
      if (typeof n === 'string') return ops.text(n);
      const el = ops.el(n.t);
      const cls = classOf(n, section, mode, isRoot);
      if (cls) ops.attr(el, 'class', cls);
      for (const [k, v] of Object.entries(n.a)) ops.attr(el, k, v);
      for (const k of n.k || []) ops.add(el, make(k, false));
      return el;
    };
    return { root: make(clean, true), removed };
  }

  const escText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const escAttr = (s) => escText(s).replace(/"/g, '&quot;');

  // HTML text for copying and export. Never inserted into a page as a string.
  function toHtml(tree, section, mode = 'css') {
    const { tree: clean } = sanitize(tree);
    const lines = [];
    const inlineOnly = (n) => (n.k || []).every((k) => typeof k === 'string' || ['strong', 'em', 'small', 'b', 'i', 'span', 'br', 'code', 'mark', 'a', 'time', 'cite'].includes(k.t));
    const walk = (n, depth, isRoot) => {
      const pad = '  '.repeat(depth);
      if (typeof n === 'string') return escText(n);
      const cls = classOf(n, section, mode, isRoot);
      const attrs = (cls ? ' class="' + escAttr(cls) + '"' : '') + Object.entries(n.a).map(([k, v]) => (v === '' ? ' ' + k : ' ' + k + '="' + escAttr(v) + '"')).join('');
      const open = '<' + n.t + attrs + '>';
      if (VOID.has(n.t)) return open;
      if (inlineOnly(n)) return open + (n.k || []).map((k) => walk(k, 0, false)).join('') + '</' + n.t + '>';
      const inner = (n.k || []).map((k) => pad + '  ' + walk(k, depth + 1, false));
      return [open, ...inner, pad + '</' + n.t + '>'].join('\n');
    };
    if (clean && typeof clean === 'object') lines.push(walk(clean, 0, true));
    return lines.join('\n') + '\n';
  }

  // The cleaned tree in the shape lib/gen.js writes React, Vue and Web Component code from:
  // { tag, attrs, cls, children } and { text }. rootClass is added to the outer element.
  function toGen(tree, section, mode = 'css', rootClass = '') {
    const { tree: clean } = sanitize(tree);
    const walk = (n, isRoot) => {
      if (typeof n === 'string') return { text: n };
      const cls = [classOf(n, section, mode, isRoot), isRoot ? rootClass : ''].filter(Boolean).join(' ');
      return { tag: n.t, attrs: { ...n.a }, cls, children: (n.k || []).map((k) => walk(k, false)) };
    };
    return clean && typeof clean === 'object' ? walk(clean, true) : null;
  }

  // Reads an element back into a tree: from the live page (scoped class names, the section prefix is
  // taken off) or from the code editor (short names as written). Only tag names, attributes, class names
  // and text are read; sanitize() decides what of it may stay. The readers come from the prototypes, so
  // a form control named "attributes" or "childNodes" cannot change what is read.
  const R =
    typeof Element !== 'undefined'
      ? {
          type: (n) => Object.getOwnPropertyDescriptor(Node.prototype, 'nodeType').get.call(n),
          kids: (n) => Object.getOwnPropertyDescriptor(Node.prototype, 'childNodes').get.call(n),
          tag: (n) => Object.getOwnPropertyDescriptor(Element.prototype, 'localName').get.call(n),
          names: (n) => Element.prototype.getAttributeNames.call(n),
          attr: (n, a) => Element.prototype.getAttribute.call(n, a),
          text: (n) => Object.getOwnPropertyDescriptor(Node.prototype, 'nodeValue').get.call(n),
        }
      : null;
  // The browser reports every on... attribute it parses on an extension page as a blocked inline
  // script, even in a document that is never shown. Typed HTML has them renamed before it is parsed,
  // and fromDom() gives them their names back, so sanitize() still lists them as left out.
  const MUTED = 'df-muted-';
  // Walks the tags the way the HTML tokenizer does: a quote only starts a value right after "=", and a
  // ">" inside a quoted value does not end the tag. prefix: the Site copy uses its own, so it can take
  // the prefix out of the finished copy again (lib/site.js).
  function muteHandlers(html, prefix = MUTED) {
    const s = String(html);
    const space = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
    let out = '';
    let i = 0;
    while (i < s.length) {
      const lt = s.indexOf('<', i);
      if (lt < 0) return out + s.slice(i);
      out += s.slice(i, lt);
      i = lt + 1;
      if (!/[a-zA-Z]/.test(s[i] || '')) {
        out += '<';
        continue;
      }
      while (i < s.length && !space(s[i]) && s[i] !== '/' && s[i] !== '>') i++;
      out += s.slice(lt, i);
      while (i < s.length && s[i] !== '>') {
        if (space(s[i]) || s[i] === '/') {
          out += s[i++];
          continue;
        }
        let k = i + 1;
        while (k < s.length && !space(s[k]) && s[k] !== '/' && s[k] !== '>' && s[k] !== '=') k++;
        const name = s.slice(i, k);
        out += /^on/i.test(name) ? prefix + name : name;
        i = k;
        let m = i;
        while (space(s[m])) m++;
        if (s[m] !== '=') continue;
        m++;
        while (space(s[m])) m++;
        let end = m;
        if (s[m] === '"' || s[m] === "'") {
          end = s.indexOf(s[m], m + 1);
          end = end < 0 ? s.length : end + 1;
        } else while (end < s.length && !space(s[end]) && s[end] !== '>') end++;
        out += s.slice(i, end);
        i = end;
      }
    }
    return out;
  }
  // With tw (a section placed with Tailwind classes) the class names are kept as they are, as `tw`.
  function fromDom(el, { kind, scoped, tw }, read = R) {
    const prefix = 'dfb-' + kind + '__';
    let count = 0;
    // Line breaks and indents in typed HTML are layout of the text, not content: a run of only those
    // is dropped, and at the ends of a text they become one space. Inside <pre> text stays as it is.
    const tidy = (s, pre) => (pre || scoped ? s : /^\s*$/.test(s) && /\n/.test(s) ? '' : s.replace(/^\s*\n\s*|\s*\n\s*$/g, ' '));
    const walk = (n, depth, pre) => {
      const type = read.type(n);
      if (type === 3) return [tidy(String(read.text(n) || ''), pre)];
      if (type !== 1 || depth > LIMITS.depth || ++count > LIMITS.nodes) return [];
      const tag = String(read.tag(n)).toLowerCase();
      // Chrome's page translation wraps text in <font>; the text is kept, the wrapper is not.
      if (tag === 'font' && depth > 0) return kidsOf(n, depth, pre);
      const out = { t: tag, a: {}, k: kidsOf(n, depth, pre || tag === 'pre') };
      for (const name of read.names(n)) {
        const value = read.attr(n, name);
        if (name === 'class') {
          const all = String(value).split(/\s+/).filter(Boolean);
          if (tw) {
            if (all.length) out.tw = all.join(' ');
            continue;
          }
          const names = scoped ? all.filter((c) => c.startsWith(prefix)).map((c) => c.slice(prefix.length)) : all;
          if (names.length) out.c = names;
        } else if (!scoped) out.a[name.startsWith(MUTED) ? name.slice(MUTED.length) : name] = value;
        else if (name !== 'style' && name !== 'contenteditable' && !name.startsWith('data-df')) out.a[name] = value;
      }
      return [out];
    };
    const kidsOf = (n, depth, pre) => {
      const out = [];
      for (const k of read.kids(n)) for (const x of walk(k, depth + 1, pre)) if (x !== '') out.push(x);
      return out;
    };
    return walk(el, 0, false)[0] || null;
  }

  // Extra CSS for one placed section. Every rule is limited to that section, and anything that could
  // load something (url(), @import, image-set()) or hide what it is (backslash escapes, comments) is
  // left out. Class names are the short ones the code editor shows; they are turned into the section's
  // scoped names. Rules carry more weight than the section's own, so they win over them.
  const CSS_MAX = 20000;
  const BAD_VALUE = /url\(|image-set\(|image\(|element\(|cross-fade\(|src\(|expression|@|<|javascript:/i;
  const PSEUDO_END = /(::?(?:before|after|placeholder|marker|selection|first-line|first-letter|file-selector-button))$/i;
  function splitAt(text, sep) {
    const parts = [];
    let depth = 0;
    let quote = '';
    let from = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth--;
      else if (ch === sep && depth === 0) {
        parts.push(text.slice(from, i));
        from = i + 1;
      }
    }
    return parts.concat(text.slice(from));
  }
  // Quotes closed, brackets never close more than they open and all end closed, no braces at all.
  // A selector or value that fails this could close the section's rule early and reach the rest of
  // the page, so it is left out whole.
  function balanced(text) {
    let depth = 0;
    let quote = '';
    for (const ch of text) {
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') {
        if (--depth < 0) return false;
      } else if (ch === '{' || ch === '}') return false;
    }
    return !quote && depth === 0 && !/[{}]/.test(text);
  }
  // Top-level blocks: [{ prelude, body }] or { prelude, body: null } for a statement ending in ';'.
  function blocks(text) {
    const out = [];
    let i = 0;
    while (i < text.length) {
      let quote = '';
      let j = i;
      for (; j < text.length; j++) {
        const ch = text[j];
        if (quote) {
          if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '{' || ch === ';' || ch === '}') break;
      }
      const prelude = text.slice(i, j).trim();
      if (j >= text.length) {
        if (prelude) out.push({ prelude, body: null });
        break;
      }
      if (text[j] !== '{') {
        if (prelude) out.push({ prelude, body: null });
        i = j + 1;
        continue;
      }
      let depth = 1;
      let k = j + 1;
      quote = '';
      for (; k < text.length && depth; k++) {
        const ch = text[k];
        if (quote) {
          if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '{') depth++;
        else if (ch === '}') depth--;
      }
      out.push({ prelude, body: text.slice(j + 1, depth ? k : k - 1) });
      i = k;
    }
    return out;
  }
  // .name -> .dfb-<kind>__name, outside strings and attribute selectors.
  function scopeClasses(sel, kind) {
    let out = '';
    let quote = '';
    let inAttr = 0;
    for (let i = 0; i < sel.length; i++) {
      const ch = sel[i];
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '[') inAttr++;
      else if (ch === ']') inAttr--;
      else if (ch === '.' && !inAttr && /[-_a-zA-Z]/.test(sel[i + 1] || '')) {
        out += '.dfb-' + kind + '__';
        continue;
      }
      out += ch;
    }
    return out;
  }
  // With copy, the rules are for code copied out of the page: scoped to the section's class, without
  // the extra weight the live page needs.
  function scopeCss(text, kind, id, opts = {}) {
    const removed = [];
    if (!/^[a-z][a-z0-9-]{0,30}$/.test(String(kind)) || (!opts.copy && !/^b\d{1,6}$/.test(String(id)))) return { css: '', removed: ['all of it (no section)'] };
    let src = String(text == null ? '' : text);
    if (src.length > CSS_MAX) {
      src = src.slice(0, CSS_MAX);
      removed.push('CSS past ' + CSS_MAX + ' characters');
    }
    // Line breaks go first: a string cut by one ends early in the browser, and what follows would be
    // read as page CSS.
    src = src.replace(/[\r\n\f]+/g, ' ').replace(/\/\*[\s\S]*?(\*\/|$)/g, ' ');
    if (src.includes('\\')) {
      src = src.replace(/\\/g, '');
      removed.push('backslash escapes');
    }
    // An export can name one section's own class instead (".dfb-s2"), so two copies keep their own CSS.
    const own = opts.copy && /^\.dfb-s\d{1,4}$/.test(String(opts.scope || '')) ? opts.scope : '';
    const scope = opts.copy ? own || '.dfb-' + kind : '[data-df-build="' + id + '"]:not(#dfb-none):not(#dfb-none):not(#dfb-none)';
    const decls = (body) => {
      const keep = [];
      for (const d of splitAt(body, ';')) {
        if (!d.trim()) continue;
        const at = d.indexOf(':');
        const prop = at > 0 ? d.slice(0, at).trim() : '';
        const value = at > 0 ? d.slice(at + 1).trim() : '';
        if (!/^-{0,2}[a-zA-Z][a-zA-Z0-9-]*$/.test(prop) || !value || value.length > 1000 || !balanced(value)) {
          removed.push('a declaration it could not read');
          continue;
        }
        if (BAD_VALUE.test(value)) {
          removed.push('url() and other values that load or run something');
          continue;
        }
        keep.push(prop + ':' + value);
      }
      return keep.join(';');
    };
    const rule = (prelude, body) => {
      if (blocks(body).some((x) => x.body != null)) {
        removed.push('nested rules');
        return '';
      }
      const sels = [];
      for (const raw of splitAt(prelude, ',')) {
        const sel = raw.trim();
        if (!sel) continue;
        if (/[{};@<]/.test(sel) || !balanced(sel) || /(^|[\s>+~(,])(html|body|head|:root)(?![-\w])/i.test(sel)) {
          removed.push('selectors that reach outside the section');
          continue;
        }
        if (sel === '&' || sel === ':scope') {
          sels.push(scope);
          continue;
        }
        const m = PSEUDO_END.exec(sel);
        const base = scopeClasses(m ? sel.slice(0, m.index) : sel, kind).trim() || '*';
        const end = m ? m[1] : '';
        sels.push(scope + ':is(' + base + ')' + end, scope + ' :is(' + base + ')' + end);
      }
      const d = decls(body);
      return sels.length && d ? sels.join(',') + '{' + d + '}' : '';
    };
    const out = [];
    for (const b of blocks(src)) {
      if (b.body == null) {
        if (b.prelude) removed.push(b.prelude.startsWith('@') ? b.prelude.split(/\s/)[0] + ' rules' : 'text outside a rule');
        continue;
      }
      if (b.prelude.startsWith('@')) {
        const m = /^@(media|supports)\s+([^{};@]+)$/i.exec(b.prelude);
        if (!m || BAD_VALUE.test(m[2])) {
          removed.push(b.prelude.split(/[\s{]/)[0] + ' rules');
          continue;
        }
        const inner = blocks(b.body)
          .map((x) => (x.body == null || x.prelude.startsWith('@') ? (removed.push('rules inside @' + m[1] + ' it could not use'), '') : rule(x.prelude, x.body)))
          .filter(Boolean);
        if (inner.length) out.push('@' + m[1].toLowerCase() + ' ' + m[2].trim() + '{' + inner.join('') + '}');
        continue;
      }
      const r = rule(b.prelude, b.body);
      if (r) out.push(r);
    }
    return { css: out.join('\n'), removed: [...new Set(removed)] };
  }

  // Every Tailwind class a tree uses, for checking which ones a page's own CSS defines.
  function tailwindClasses(tree) {
    const out = new Set();
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      for (const c of String(n.tw || '').split(/\s+/)) if (c) out.add(c);
      (n.k || []).forEach(walk);
    };
    walk(tree);
    return [...out];
  }

  // What the style panel may set on a placed section, as inline styles on its root. Colours and the
  // corner radius are the section's own custom properties, so its rules pick them up everywhere.
  const STYLE = {
    '--dfb-bg': 'color',
    '--dfb-text': 'color',
    '--dfb-muted': 'color',
    '--dfb-accent': 'color',
    '--dfb-radius': [0, 40],
    'padding-block': [0, 200],
    'padding-inline': [0, 120],
    'text-align': ['left', 'center', 'right'],
  };
  // Returns only known names with a checked value. An empty value means "back to the section's own".
  function cleanStyle(props) {
    const out = {};
    if (!props || typeof props !== 'object') return out;
    for (const [name, raw] of Object.entries(props)) {
      const rule = Object.prototype.hasOwnProperty.call(STYLE, name) ? STYLE[name] : null;
      if (!rule) continue;
      const v = String(raw == null ? '' : raw).trim().toLowerCase();
      if (v === '') out[name] = '';
      else if (rule === 'color') {
        if (/^#[0-9a-f]{6}$/.test(v)) out[name] = v;
      } else if (typeof rule[0] === 'number') {
        const m = /^(\d{1,3})(px)?$/.exec(v);
        if (m && +m[1] >= rule[0] && +m[1] <= rule[1]) out[name] = +m[1] + 'px';
      } else if (rule.includes(v)) out[name] = v;
    }
    return out;
  }

  return { sanitize, build, toHtml, toGen, fromDom, muteHandlers, scopeCss, tailwindClasses, cleanStyle, STYLE, safeHref, safeSrc, TAGS, LIMITS };
})();
// The page agent runs in the isolated world, where a top-level const is not a window property.
if (typeof window !== 'undefined') window.DFBuildTree = DFBuildTree;
if (typeof module !== 'undefined') module.exports = DFBuildTree;
