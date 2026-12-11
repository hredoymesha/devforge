/*
 * Unused CSS, as a guess: for each style rule in the page's stylesheets, does its selector match
 * anything on the page right now? States (:hover, :focus, ::before and the like) are taken off the
 * selector first, so "a:hover" counts as used when there is a link. Rules inside an @media that does
 * not apply now are counted apart: they are for another screen size or for print, not unused.
 *
 * Only what the page shows now is checked. A rule can be for another page, a menu that is closed, or
 * content that loads later, so nothing here proves a rule can go.
 */
(() => {
  const DF = window.__DF;
  if (!DF || DF.cssUsage) return;
  const { isOwn, allSheets, dom, ownSheets } = DF.kit;

  const MAX_RULES = 20000;
  const MAX_LISTED = 300;
  const MAX_MS = 4000;

  // Pseudo-classes that depend on what the person does or on a passing state, and pseudo-elements.
  const STATE =
    /::?(?:hover|focus|focus-within|focus-visible|active|visited|target|checked|indeterminate|placeholder-shown|autofill|-webkit-autofill|invalid|valid|user-invalid|user-valid|open|popover-open|modal|fullscreen|playing|paused|before|after|first-letter|first-line|placeholder|selection|marker|backdrop|file-selector-button|-webkit-[a-z-]+|-moz-[a-z-]+|-ms-[a-z-]+)(?![\w-])(?:\([^()]*\))?/gi;

  function testable(sel) {
    let s = sel.replace(STATE, '').trim();
    if (!s) return '*';
    if (/[>+~]$/.test(s)) s += ' *';
    return s;
  }

  // 'used', 'unused' or 'unknown' (the browser cannot test the selector).
  function status(selectorText) {
    let used = false;
    let unknown = false;
    for (const part of splitList(selectorText)) {
      const s = testable(part);
      let hit;
      try {
        hit = document.querySelector(s);
        if (hit && isOwn(hit)) hit = [...document.querySelectorAll(s)].some((el) => !isOwn(el));
      } catch (_) {
        unknown = true;
        continue;
      }
      if (hit) {
        used = true;
        break;
      }
    }
    return used ? 'used' : unknown ? 'unknown' : 'unused';
  }

  // Splits "a, b:is(c, d)" at the top-level commas only.
  function splitList(text) {
    const out = [];
    let depth = 0;
    let cur = '';
    let quote = null;
    for (const ch of text) {
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '(' || ch === '[') depth++;
      else if (ch === ')' || ch === ']') depth--;
      else if (ch === ',' && depth === 0) {
        out.push(cur.trim());
        cur = '';
        continue;
      }
      cur += ch;
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function label(sheet, idx) {
    if (sheet.href) return sheet.href;
    const o = sheet.ownerNode;
    if (o && dom.tagName(o) === 'STYLE') return '<style> #' + (idx + 1) + (o.id ? ' (#' + o.id + ')' : '');
    return 'stylesheet made by a script #' + (idx + 1);
  }

  const mediaOn = (text) => {
    try {
      return !text || window.matchMedia(text).matches;
    } catch (_) {
      return true;
    }
  };

  function cssUsage() {
    const t0 = performance.now();
    const sheets = [];
    let checked = 0;
    let stopped = false;
    allSheets(document).forEach((sheet, idx) => {
      if (ownSheets.has(sheet) || (sheet.ownerNode && isOwn(sheet.ownerNode))) return;
      const row = { source: label(sheet, idx), readable: true, rules: 0, used: 0, unused: 0, inactive: 0, unknown: 0, bytes: 0, unusedBytes: 0, list: [] };
      sheets.push(row);
      let rules;
      try {
        rules = sheet.cssRules;
      } catch (_) {
        row.readable = false;
        return;
      }
      const walk = (list, active) => {
        for (const r of list) {
          if (stopped) return;
          if (checked >= MAX_RULES || performance.now() - t0 > MAX_MS) {
            stopped = true;
            return;
          }
          if (r.type === 1) {
            checked++;
            row.rules++;
            const size = (r.cssText || '').length;
            row.bytes += size;
            if (!active) {
              row.inactive++;
              continue;
            }
            const st = status(r.selectorText || '');
            row[st]++;
            if (st === 'unused') {
              row.unusedBytes += size;
              if (row.list.length < MAX_LISTED) row.list.push({ selector: String(r.selectorText).slice(0, 300), bytes: size });
            }
          } else if (r.type === 4) walk(r.cssRules, active && mediaOn(r.media && r.media.mediaText));
          else if (r.cssRules) walk(r.cssRules, active && (r.type !== 12 || CSS.supports(r.conditionText || '')));
        }
      };
      walk(rules, !sheet.disabled && mediaOn(sheet.media && sheet.media.mediaText));
    });
    return { sheets, checked, stopped, ms: Math.round(performance.now() - t0) };
  }

  DF.extend({ cssUsage });
})();
