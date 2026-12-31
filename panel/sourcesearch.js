// Sources tab: search in all files. The files are read again one after the other, a few ahead, and each text goes
// to the worker and is let go: only the results stay. What is looked for and what is said is in lib/search.js.
const FIND_AHEAD = 4;
const FIND_OPEN = 200; // results drawn before the files after them start closed

// Gives one text at a time to panel/searchworker.mjs. run() resolves to what scan() found, { error, bad },
// { slow } or { ended }.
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
          worker.onmessage = ({ data }) => end(data);
          worker.postMessage({ text, query, room });
        });
      }),
  };
}

// The text of a file as the file view shows it, and how much was downloaded for it.
async function findText(f, scan) {
  if (f.inline) return { text: (await readSource(f, scan)).text, bytes: 0 };
  const max = DFCode.MAX.bytes;
  if (f.size > max) throw new Error('over ' + fmtBytes(max));
  const r = await fetchWhole(f.url, scan, 20000, max, max);
  const got = DFCode.decode(r.bytes, r.type, charsetOf(f, scan));
  if (!got) throw new Error('not text');
  return { text: got.text, bytes: r.bytes.length };
}

// files: where to look, in the order of the list.
function startFind(files, query) {
  const scan = srcS.scan;
  if (scan.find) endFind(scan.find);
  const job = (scan.find = {
    query, of: scan.of, ids: files.map((f) => f.id), all: files.length, state: 'stopped', done: 0, list: [], count: 0, kept: 0, size: 0,
    empty: false, slow: [], missed: [], anyway: false, opened: new Map(), was: scan.find ? scan.find.was : srcS.at, turn: null, worker: null,
  });
  srcS.at = '';
  return goOnFind(job);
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
  const live = () => job.turn === mine && !!srcS.scan && srcS.scan.find === job && inFront(srcS.scan);
  const worker = (job.worker = findWorker(job.query));
  job.state = 'busy';
  srcS.tellFind();
  const files = new Map(scan.files.map((f) => [f.id, f]));
  const off = job.ids.slice(job.done).map((id) => files.get(id)).filter((f) => f && f.url && offPage(f.url, scan)).map((f) => f.url);
  // Must stay the first await, or Chrome does not ask.
  if (off.length) await ensureOrigins(off);
  let bytes = 0;
  const ahead = new Map();
  const read = (n) => {
    if (ahead.has(n) || n >= job.all) return;
    const f = files.get(job.ids[n]);
    ahead.set(n, (f ? findText(f, srcS.scan) : Promise.reject(new Error('not on the page any more'))).catch((e) => ({ error: e.message.replace(/\.$/, '') })));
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
    const name = f ? f.name : job.ids[n];
    const got = error ? { error } : await worker.run(text, DFSearch.MAX.hits - job.kept);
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
    if (got.count) {
      job.list.push({ id: f.id, name, title: f.url || f.name, count: got.count, open: job.kept < FIND_OPEN, hits: got.hits });
      job.count += got.count;
      job.kept += got.hits.length;
      for (const x of got.hits) job.size += 80 + x.before.length + x.hit.length + x.after.length;
    }
    job.empty = job.empty || !!got.empty;
    srcS.tellFind();
  }
  worker.stop();
  if (job.turn === mine) endFind(job, job.done < job.all ? 'stopped' : 'done');
  if (srcS.scan && srcS.scan.find === job) srcS.tellFind();
}
