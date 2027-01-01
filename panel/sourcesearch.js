// Sources tab: search in all files. The files are read again one after the other, a few ahead, and each text goes
// to the worker and is let go: only the results stay. What is looked for and what is said is in lib/search.js.
const FIND_AHEAD = 4;
const FIND_OPEN = 200; // results drawn before the files after them start closed

// Gives one text at a time to panel/searchworker.mjs. run() resolves to { hits, count, empty }, for classes to
// { hits, counts }, or to { error, bad }, { slow } or { ended }.
function findWorker(query) {
  let worker = null;
  let ready;
  let end = () => {};
  const kill = (answer) => {
    if (worker) worker.terminate();
    worker = null;
    end(answer);
  };
  function start() {
    const own = (worker = new Worker(DFTrusted.scriptUrl('panel/searchworker.mjs'), { type: 'module' }));
    ready = new Promise((resolve) => {
      own.onmessage = resolve;
      own.onerror = () => kill({ error: 'the search could not start' });
    });
  }
  return {
    stop: () => kill({ ended: true }),
    run: (text, room) =>
      new Promise((resolve) => {
        let timer;
        end = (answer) => {
          clearTimeout(timer);
          end = () => {};
          resolve(answer);
        };
        const mine = end;
        if (!worker) start();
        // A slow PC can take a while to start it, and that is not the fault of the pattern.
        ready.then(() => {
          if (end !== mine) return;
          timer = setTimeout(() => kill({ slow: true }), DFSearch.MAX.secs * 1000);
          worker.onmessage = ({ data }) => (data === 'found' ? clearTimeout(timer) : end(data));
          worker.postMessage({ text, query, room });
        });
      }),
  };
}

// The text of a file as the file view shows it, and how much was downloaded for it.
async function findText(f, scan) {
  if (f.kind === 'source') return { text: f.text, bytes: 0 };
  if (f.inline) return { text: (await readSource(f, scan)).text, bytes: 0 };
  const max = DFCode.MAX.bytes;
  if (f.size > max) throw new Error('over ' + fmtBytes(max));
  const r = await fetchWhole(f.url, scan, 20000, max, max);
  const got = DFCode.decode(r.bytes, r.type, charsetOf(f, scan));
  if (!got) throw new Error('not text');
  return { text: got.text, bytes: r.bytes.length };
}

// files: where to look, in the order of the list. look: what the fields ask. bare: original files without text.
// own: what is different when classes are looked for, see panel/sourceclasses.js.
function startFind(files, look, bare, own) {
  const scan = srcS.scan;
  if (scan.find) endFind(scan.find);
  const job = (scan.find = {
    look: { ...look }, query: look && DFSearch.compile(look.text, look), bare, of: scan.of, ids: files.map((f) => f.id), all: files.length, state: 'stopped', done: 0, list: [], count: 0, kept: 0, size: 0,
    empty: false, slow: [], missed: [], anyway: false, opened: new Map(), was: scan.find ? scan.find.was : srcS.at, turn: null, worker: null, ...own,
  });
  srcS.at = '';
  return goOnFind(job);
}

// Original files that were read after the search began.
function addToFind(job, files, bare) {
  job.ids.push(...files.map((f) => f.id));
  job.all = job.ids.length;
  job.bare = bare;
  if (job.state === 'done' || job.state === 'stopped') return goOnFind(job);
  srcS.tellFind();
}

function endFind(job, state = 'stopped') {
  if (job.state === 'busy') job.state = state;
  job.turn = null;
  if (job.worker) job.worker.stop();
  job.worker = null;
}

// Starts a search, or goes on where it stopped.
async function goOnFind(job) {
  const scan = srcS.scan;
  if (job.state === 'slow') job.anyway = true;
  const mine = (job.turn = {});
  const live = () => job.turn === mine && !!srcS.scan && srcS.scan.find === job && inFront(srcS.scan) && !isOld(job);
  const worker = (job.worker = findWorker(job.query));
  job.state = 'busy';
  srcS.tellFind();
  const files = new Map(DFSources.every(scan).map((f) => [f.id, f]));
  const off = job.ids.slice(job.done).map((id) => files.get(id)).filter((f) => f && f.kind !== 'source' && f.url && offPage(f.url, scan)).map((f) => f.url);
  // Must stay the first await, or Chrome does not ask.
  if (off.length) await ensureOrigins(off);
  let bytes = 0;
  const ahead = new Map();
  const read = (n) => {
    if (ahead.has(n) || n >= job.all) return;
    const f = files.get(job.ids[n]);
    const why = !f ? 'not on the page any more' : job.classes && DFClasses.unfit(f);
    ahead.set(n, (why ? Promise.reject(new Error(why)) : findText(f, srcS.scan)).catch((e) => ({ error: e.message.replace(/\.$/, '') })));
  };
  while (live() && job.done < job.all) {
    if (bytes >= DFSearch.MAX.bytes) {
      endFind(job, 'full');
      break;
    }
    const n = job.done;
    for (let i = n; i < n + FIND_AHEAD; i++) read(i);
    const { text, bytes: size, error } = await ahead.get(n);
    ahead.delete(n);
    if (!live()) break;
    const f = files.get(job.ids[n]);
    const name = f ? DFSearch.nameOf(f) : job.ids[n];
    const got = error ? { error } : await worker.run(text, job.classes ? { ...DFClasses.room(job.classes), scss: DFClasses.isScss(f) } : DFSearch.MAX.hits - job.kept);
    if (!live()) break;
    if (got.bad) {
      job.why = got.error;
      endFind(job, 'bad');
      break;
    }
    job.done++;
    bytes += size || 0;
    if (got.error) job.missed.push({ name, why: got.error });
    else if (f.truncated) job.missed.push({ name, why: 'after its first 2 MB' });
    if (got.slow) {
      job.slow.push(name);
      if (!job.anyway && job.slow.length >= DFSearch.MAX.tries) endFind(job, 'slow');
    }
    if (got.counts) {
      DFClasses.add(job.classes, f, got);
      job.scss = job.scss || DFClasses.isScss(f);
    }
    if (got.count) {
      job.list.push({ id: f.id, name, title: DFSearch.titleOf(f), count: got.count, open: job.kept < FIND_OPEN, hits: got.hits });
      job.count += got.count;
      job.kept += got.hits.length;
      for (const x of got.hits) job.size += (x.safe ? 400 : 80) + x.before.length + x.hit.length + x.after.length;
    }
    job.empty = job.empty || !!got.empty;
    srcS.tellFind();
  }
  worker.stop();
  if (job.turn === mine) endFind(job, job.done < job.all ? 'stopped' : 'done');
  if (srcS.scan && srcS.scan.find === job) srcS.tellFind();
}

// The results as a Markdown or JSON file, past the Secrets check.
async function saveFound(job, format) {
  const scan = srcS.scan;
  const about = { page: scan.page, at: new Date().toISOString(), reloaded: job.of !== scan.of, format };
  const write = (choice, found) => DFSearch.report(job, { ...about, choice, found });
  const name = 'search-' + slug(new URL(scan.page).hostname) + '-' + stamp() + '.' + format;
  const safe = await guardText(write('keep', []), name, { findings: DFSearch.secrets(job.list), write });
  if (safe !== null) download(name, safe, format === 'json' ? 'application/json' : 'text/markdown');
}
