// Sources tab: saving. One file as it came or pretty-printed, or many files in one ZIP. The limits are those of
// the Site tab, and what is saved passes the Secrets check. Names and folders are in lib/sourcesave.js.
const SAVE_WAIT = 60000; // ms for one file on the page's own site
const SAVE_AWAY = 'Another page came to the front, so nothing was saved.';

// The bytes of a file as it came, and its type. got: what the viewer has of it. inPage: see fetchWhole. Six big
// files at once would be too much for a small PC that way, one is not.
async function bytesOf(f, scan, got, inPage) {
  if (got && got.bytes) return { data: got.bytes, type: got.type };
  let text = got ? got.text : f.kind === 'source' ? f.text : undefined;
  if (text === undefined && f.inline) text = (await readSource(f, scan)).text;
  if (text !== undefined) return { data: new TextEncoder().encode(text), type: '' };
  if (!f.url) throw new Error('its source map holds no text or web address for it');
  const r = await fetchWhole(f.url, scan, SAVE_WAIT, inPage);
  return { data: r.bytes, type: r.type, bare: !r.own && !offPage(f.url, scan) };
}

const prettyOf = (got) =>
  new Promise((resolve, reject) => {
    const stop = codeWork({ text: got.text, lang: got.lang, print: true }, (answer) => {
      stop();
      if (answer.text !== undefined) resolve(answer.text);
      else reject(new Error(answer.slow ? 'Pretty printing took too long, so nothing was saved.' : 'This file cannot be pretty-printed without changing its code, so nothing was saved.'));
    });
  });

async function saveOne(view, pretty) {
  const { file, got, print } = view;
  let data, type;
  if (pretty) data = print ? print.text : await prettyOf(got);
  else {
    // Must stay the first await, or Chrome does not ask.
    if (!(got && got.bytes) && file.url && offPage(file.url, srcS.scan)) await ensureOrigins([file.url]);
    try {
      ({ data, type } = await bytesOf(file, srcS.scan, got, SITE_MAX.file));
    } catch (e) {
      throw new Error('The file could not be saved: ' + e.message);
    }
  }
  const name = DFSave.nameOf(file, type || (got && got.type), pretty);
  const safe = await guardText(data, name);
  if (safe !== null) download(name, safe, 'application/octet-stream');
}

function stopSave(why) {
  srcS.save = null;
  srcS.said = why;
  srcS.tellSave();
}

// files as one ZIP. cut and what: see DFSave. Of everything, an original file without its text in the map is left
// out: only what was read already is saved. A folder with such files was asked for, so they are read.
async function saveFiles(files, { cut, what }) {
  const scan = srcS.scan;
  const job = (srcS.save = { done: 0, text: 'Starting…' });
  const mine = () => srcS.save === job;
  const say = (text) => {
    job.text = text;
    srcS.tellSave();
  };
  srcS.said = '';
  const textless = what ? [] : files.filter((f) => f.kind === 'source' && f.text === undefined);
  const seen = new Set();
  const once = (f) => !f.url || (!seen.has(f.kind === 'source' ? f.id : f.url) && seen.add(f.kind === 'source' ? f.id : f.url));
  const list = files.filter((f) => !textless.includes(f) && once(f));
  const got = [];
  const missed = [];
  let bytes = 0;
  let asked = 0;
  say('Reading 0 of ' + list.length + '…');
  const off = list.filter((f) => f.url && offPage(f.url, scan)).map((f) => f.url);
  // Must stay the first await, or Chrome does not ask.
  if (off.length) await ensureOrigins(off);
  const room = (n) => {
    if (bytes + n > SITE_MAX.total) throw new Error('over ' + fmtBytes(SITE_MAX.total) + ' together with the files before it');
  };
  let next = 0;
  const lane = async () => {
    while (next < list.length && mine() && inFront(scan)) {
      const n = next++;
      const f = list[n];
      try {
        if (f.url && f.size > SITE_MAX.file) throw new Error('over ' + fmtBytes(SITE_MAX.file));
        if (f.url && ++asked > SITE_MAX.files) throw new Error('more than ' + SITE_MAX.files.toLocaleString('en-US') + ' files');
        room(f.size || 0);
        const r = await bytesOf(f, scan);
        room(r.data.length);
        bytes += r.data.length;
        got[n] = { file: f, ...r };
      } catch (e) {
        missed[n] = { name: f.name, url: f.url, why: e.message.replace(/\.$/, '') };
      }
      job.done++;
      if (mine()) say('Reading ' + job.done + ' of ' + list.length + '…');
    }
  };
  await Promise.all(Array.from({ length: 6 }, lane));
  if (!mine()) return;
  if (!inFront(scan)) return stopSave(SAVE_AWAY);
  const lost = missed.filter(Boolean);
  const names = lost.slice(0, 3).map((m) => m.name + ' (' + m.why + ')').join(', ') + (lost.length > 3 ? ' and ' + (lost.length - 3) + ' more' : '');
  const out = DFSave.pack(got.filter(Boolean), cut);
  if (!out.length) return stopSave('Nothing was saved. ' + (names ? 'Not read: ' + names + '.' : 'The source maps name these files without their text.'));
  const parts = list.filter((f, n) => f.truncated && got[n]).map((f) => f.name);
  out.unshift({ path: 'README.md', data: DFSave.readme({ page: scan.page, at: new Date().toISOString(), what, missed: lost, bare: got.filter((r) => r && r.bare).map((r) => r.file.name), textless: textless.length, cut: parts, paths: out.map((f) => f.path) }) });
  say('Making the ZIP…');
  try {
    const safe = await guardFiles(out);
    if (!mine()) return;
    if (!safe) return stopSave('');
    const zip = await DFZip.buildAsync(safe);
    if (!mine()) return;
    download('sources-' + slug(new URL(scan.page).hostname + (what ? '-' + what : '')) + '-' + stamp() + '.zip', zip, 'application/zip');
    const saved = out.slice(1);
    const left = leftOut(saved, safe).length;
    stopSave(
      'Saved ' + plural(saved.length - left, 'file') + ' (' + fmtBytes(bytes) + ').' +
        (lost.length ? ' ' + plural(lost.length, 'file') + ' could not be read: ' + names + '. README.md in the ZIP lists ' + (lost.length === 1 ? 'it' : 'them') + '.' : '') +
        (textless.length ? ' ' + plural(textless.length, 'original file is', 'original files are') + ' not in the map with their text, so not in the ZIP.' : '') +
        leftNote(saved, safe)
    );
  } catch (e) {
    if (mine()) stopSave('The ZIP could not be made: ' + e.message);
  }
}
