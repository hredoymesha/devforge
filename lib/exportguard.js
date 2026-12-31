// Looks for credential-like values in files that are about to leave the panel (ZIPs, single files,
// AI prompts) and, if the user asks, masks them or leaves those files out. Pure: it takes and
// returns data and touches no browser API. A finding names the type, the file and the line. It never
// holds the value, so a finding list can be shown, copied or put in a report.
const DFExportGuard = (() => {
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many || one + 's');
  const Probe = typeof DFSecProbe !== 'undefined' ? DFSecProbe : require('./secprobe.js');

  const WINDOW = 1000000;
  const OVERLAP = 4096; // longer than any single credential, so a value on a window edge is not missed
  const PEM_END = /-----END [A-Z ]*PRIVATE KEY-----/g;
  const BINARY = /\.(png|jpe?g|gif|webp|avif|ico|bmp|woff2?|ttf|otf|eot|zip|gz|br|mp[34]|webm|ogg|wav|pdf|wasm)$/i;
  const enc = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

  const maskFor = (type) => '[REDACTED:' + type + ']';

  // The characters of a file and back, so that a masked file keeps its encoding. What is neither UTF-8 nor
  // UTF-16 with its mark is taken byte by byte: the values looked for are plain ASCII in all the others.
  const wideOf = (b) => (b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : null);
  function read(bytes) {
    try {
      return { text: new TextDecoder(wideOf(bytes) || 'utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), utf: true };
    } catch (_) {
      let text = '';
      for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return { text, utf: false };
    }
  }
  // text as bytes, in the encoding `was` has.
  function write(text, was) {
    const wide = wideOf(was);
    if (!read(was).utf) return Uint8Array.from(text, (c) => c.charCodeAt(0));
    if (!wide) return enc.encode(text);
    const out = new DataView(new ArrayBuffer(text.length * 2));
    for (let i = 0; i < text.length; i++) out.setUint16(i * 2, text.charCodeAt(i), wide === 'utf-16le');
    return new Uint8Array(out.buffer);
  }

  // The text of a file, or null for a file that is not text. String data counts as text.
  function textOf(file) {
    if (typeof file.data === 'string') return file.data;
    if (!(file.data instanceof Uint8Array) || BINARY.test(file.path || '')) return null;
    if (!wideOf(file.data) && file.data.subarray(0, 8192).includes(0)) return null;
    return read(file.data).text;
  }

  // Spans of one text, found window by window so a very large file is checked in full.
  function spansOf(text) {
    const found = [];
    const seen = new Set();
    for (let at = 0; ; at += WINDOW - OVERLAP) {
      for (const s of Probe.scanSecretSpans(text.slice(at, at + WINDOW))) {
        const start = at + s.start;
        if (seen.has(start)) continue;
        seen.add(start);
        found.push({ ...s, start, end: at + s.end });
      }
      if (at + WINDOW >= text.length) break;
    }
    // The key rule matches only the opening line. The key itself follows, so cover it up to the end line.
    for (const s of found) {
      if (s.type !== 'private-key-block') continue;
      PEM_END.lastIndex = s.end;
      const m = PEM_END.exec(text);
      s.end = m && m.index - s.end < 20000 ? m.index + m[0].length : Math.min(text.length, s.end + 4096);
    }
    found.sort((a, b) => a.start - b.start);
    const merged = [];
    for (const s of found) {
      const last = merged[merged.length - 1];
      if (last && s.start < last.end) last.end = Math.max(last.end, s.end);
      else merged.push(s);
    }
    return merged;
  }

  function lineOf(text, offset, cache) {
    if (!cache.starts) {
      cache.starts = [0];
      for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) cache.starts.push(i + 1);
    }
    let lo = 0;
    let hi = cache.starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (cache.starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return { line: lo + 1, column: offset - cache.starts[lo] + 1 };
  }

  const finding = (s, file, pos) => ({ type: s.type, label: s.label, severity: s.severity, file, line: pos.line, column: pos.column });

  // [{ path, data }] -> { findings, scanned, skipped }. Findings carry no value.
  function scan(files) {
    const findings = [];
    let scanned = 0;
    let skipped = 0;
    for (const f of files) {
      const text = textOf(f);
      if (text == null) {
        skipped++;
        continue;
      }
      scanned++;
      const spans = spansOf(text);
      const cache = {};
      for (const s of spans) findings.push(finding(s, f.path, lineOf(text, s.start, cache)));
    }
    return { findings, scanned, skipped };
  }

  function maskText(text) {
    let out = '';
    let last = 0;
    const spans = spansOf(text);
    for (const s of spans) {
      out += text.slice(last, s.start) + maskFor(s.type);
      last = s.end;
    }
    return { text: out + text.slice(last), count: spans.length };
  }

  // One text or the bytes of one file, with its values masked.
  const mask = (data) => (typeof data === 'string' ? maskText(data).text : write(maskText(textOf({ data })).text, data));

  const countBy = (findings, key) => {
    const o = {};
    for (const f of findings) o[f[key]] = (o[f[key]] || 0) + 1;
    return o;
  };

  // Markdown report for the ZIP. Type, file and line only.
  function reportMarkdown(result, mode) {
    const f = result.findings;
    const how = { mask: 'The values were replaced with [REDACTED:type].', keep: 'The files were left as they are. Treat this ZIP as sensitive.', omit: 'The files listed below were left out of the ZIP.' }[mode] || '';
    const rows = f.slice(0, 500).map((x) => '| ' + x.label + ' | ' + x.file + ' | ' + x.line + ' |');
    return [
      '# Secrets check',
      '',
      plural(f.length, 'credential-like value') + ' found in ' + plural(new Set(f.map((x) => x.file)).size, 'file') + '. ' + how,
      'These are matches on shape. Some may be public keys or examples, and some real secrets may not match any shape.',
      'The values are not written here.',
      '',
      '| Kind | File | Line |',
      '| --- | --- | --- |',
      ...rows,
      f.length > rows.length ? '\n…and ' + (f.length - rows.length) + ' more.' : '',
      '',
    ].join('\n');
  }

  const REPORT_PATH = '_devforge-secrets.md';
  const CHOICES = { mask: 'masked', keep: 'kept', omit: 'left out' };
  const GONE = 'left out by the Secrets check';

  // The same for the reader of the export's own README, under its title.
  function noteLine({ choice, values, found }) {
    const shown = found.slice(0, 10).map((p) => '`' + p.replace(/[`\r\n]/g, "'") + '`');
    const names = shown.join(', ') + (found.length > shown.length ? ' and ' + (found.length - shown.length) + ' more' : '');
    const one = values === 1;
    const what = one ? '1 value that looks like a secret ' : values + ' values that look like secrets ';
    const said = {
      masked: what + (one ? 'was' : 'were') + ' replaced with [REDACTED:type], in ' + names + '.',
      kept: what + (one ? 'is' : 'are') + ' still in this ZIP, in ' + names + '. Treat it as sensitive.',
      'left out': (found.length === 1 ? '1 file that holds ' : found.length + ' files that hold ') + (one ? 'a value that looks like a secret' : 'values that look like secrets') + (found.length === 1 ? ' was' : ' were') + ' left out of this ZIP: ' + names + '. Links to them from other files do not open.',
    }[choice];
    return '> Secrets check: ' + said + ' See `' + REPORT_PATH + '`.';
  }
  function withNote(text, line) {
    const title = /^# [^\n]*\n+/.exec(text);
    const at = title ? title[0].length : 0;
    return (title ? title[0].trimEnd() + '\n\n' : '') + line + '\n\n' + text.slice(at);
  }
  // Every mention of a file that is out says so. A folder is out with the last file in it.
  function markLeft(text, { left, files }) {
    const dirs = left.flatMap((p) => p.split('/').slice(0, -1).map((_, i, d) => d.slice(0, i + 1).join('/') + '/'));
    const gone = [...left, ...[...new Set(dirs)].filter((d) => !files.some((f) => f.path.startsWith(d)))];
    return gone.reduce((t, p) => t.split('`' + p + '`').join('`' + p + '` (' + GONE + ')'), text);
  }
  const NOTED = /^(README|docs\/OVERVIEW)\.md$/;

  // Applies the user's choice. mode: 'mask' | 'keep' | 'omit'. Adds the report file when anything was found.
  // A file that describes the export has redo(change), which writes it again for what is in the export now.
  // change: { choice, values, found (paths with a match), left (paths that are out), files }.
  function apply(files, mode) {
    const result = scan(files);
    if (!result.findings.length) return { files, ...result, mode, masked: 0, omitted: [] };
    const bad = new Set(result.findings.map((x) => x.file));
    let out = files;
    let masked = 0;
    const omitted = [];
    if (mode === 'omit') {
      for (const f of files) if (bad.has(f.path)) omitted.push(f.path);
      out = files.filter((f) => !bad.has(f.path));
    } else if (mode === 'mask') {
      out = files.map((f) => {
        if (!bad.has(f.path)) return f;
        const m = maskText(textOf(f));
        masked += m.count;
        return { ...f, data: typeof f.data === 'string' ? m.text : write(m.text, f.data) };
      });
    }
    const change = { choice: CHOICES[mode], values: result.findings.length, found: [...bad], left: omitted, files: out };
    out = out.map((f) => {
      const noted = NOTED.test(f.path) && textOf(f) !== null;
      if (!f.redo && !noted) return f;
      let text = f.redo ? f.redo(change) : textOf(f);
      if (noted) text = withNote(markLeft(text, change), noteLine(change));
      if (mode === 'mask') text = maskText(text).text;
      return { ...f, data: typeof f.data === 'string' ? text : enc.encode(text) };
    });
    return { files: [...out, { path: REPORT_PATH, data: reportMarkdown(result, mode) }], ...result, mode, masked, omitted };
  }

  // The same for one piece of text, such as an AI prompt or a single exported file.
  function checkText(text, name = 'text') {
    return scan([{ path: name, data: String(text) }]);
  }

  // A short line for the dialog: "Stripe live secret key · js/app.js · line 12".
  const describe = (x) => x.label + ' · ' + x.file + ' · line ' + x.line;

  // For a JSON file that describes the export.
  const summary = ({ choice, values, found }) => ({ choice, values, files: found });

  return { spansOf, scan, apply, summary, GONE, maskText, mask, checkText, reportMarkdown, describe, countBy, textOf, REPORT_PATH };
})();
if (typeof module !== 'undefined') module.exports = DFExportGuard;
