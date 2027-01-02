// Sources tab: two loads of one page, file by file. A is the load the user kept, srcS.a: the list of its files and
// the bytes of each text file, in the memory of the panel only. It is of one tab and one address, and goes with that
// tab. srcS.reading is the load that is read to become A, and A stays what it was until that is complete.
// What belongs together and what is said is in lib/loads.js.
const LOAD_AHEAD = 4;
const clockNow = () => new Date().toLocaleTimeString('en-GB');
const loadHere = () => ({ tab: DF.state.tabId, page: DFSite.norm(DF.state.url), of: pageKey() });
// The page that `scan` lists, loaded only once since.
const sameLoad = (scan) => inFront(scan) && scan.of === pageKey();
// That changes only when a new page is complete, so at the end the page itself is asked.
const askLoad = async (scan) => sameLoad(scan) && (await exec(() => performance.timeOrigin).catch(() => null)) === docOrigin.get(scan.tab) && sameLoad(scan);

// A line under the buttons, for this load only, or, when it says why something ended, for the next one.
function sayLoad(text, next = false) {
  srcS.loadSaid = { text, next };
  srcS.tellLoad();
}
// Another load of a page is listed.
function loadListed() {
  if (srcS.loadSaid.next) srcS.loadSaid.next = false;
  else srcS.loadSaid = { text: '', next: false };
}

// Gives one file at a time to panel/loadworker.mjs. run() resolves to { hash, bytes }, or to { why }.
function loadWorker() {
  const worker = new Worker(DFTrusted.scriptUrl('panel/loadworker.mjs'), { type: 'module' });
  let end = () => {};
  let broken = null;
  const stop = (why) => {
    worker.terminate();
    broken = { why };
    end(broken);
  };
  worker.onmessage = ({ data }) => end(data);
  worker.onerror = () => stop('its content could not be checked');
  return {
    stop: () => stop('stopped'),
    run: (bytes, back) =>
      new Promise((resolve) => {
        end = resolve;
        if (broken) resolve(broken);
        else worker.postMessage({ bytes, back }, [bytes.buffer]);
      }),
  };
}

// The bytes of a file, { bytes, type, own }, or { why } when it is not read. read: bytes that were read before it.
async function loadBytes(f, scan, read) {
  const max = DFCode.MAX.bytes;
  if (f.truncated) return { why: 'over 2 MB, so only its start is known' };
  if (f.size > max) return { why: 'over ' + fmtBytes(max) };
  if (read + (f.size || 0) > DFLoads.MAX.bytes) return { why: 'over ' + fmtBytes(DFLoads.MAX.bytes) + ' together' };
  try {
    if (f.inline) return { bytes: new TextEncoder().encode((await readSource(f, scan)).text), type: '', own: true };
    return await fetchWhole(f.url, scan, 20000, max, max);
  } catch (e) {
    // Not the fault of the file: it is big, DevForge does not go where it leads, or its frame is another one now.
    if (/^(over|redirect|blocked|The frame)/.test(e.message)) return { why: e.message };
    throw e;
  }
}

// Reads entries one after the other, a few ahead, and notes on each what came. job.worker ends it.
async function readLoad(job, entries, scan, live, back) {
  const off = entries.filter((e) => e.url && offPage(e.url, scan)).map((e) => e.url);
  // Must stay the first await, or Chrome does not ask.
  if (off.length) await ensureOrigins(off);
  const ahead = new Map();
  let read = 0;
  const begin = (n) => {
    if (n < entries.length && !ahead.has(n)) ahead.set(n, loadBytes(entries[n].file, scan, read).catch((e) => ({ failed: e.message.replace(/\.$/, '') })));
  };
  while (job.done < entries.length && live()) {
    const n = job.done;
    for (let i = n; i < n + LOAD_AHEAD; i++) begin(i);
    let got = await ahead.get(n);
    ahead.delete(n);
    if (!live()) return;
    if (got.bytes) {
      const len = got.bytes.length;
      read += len;
      if (read > DFLoads.MAX.bytes) got = { why: 'over ' + fmtBytes(DFLoads.MAX.bytes) + ' together' };
      else {
        const { type, own } = got;
        got = { type, own, len, ...(await job.worker.run(got.bytes, back)) };
        if (!live()) return;
        if (back && got.bytes) job.size += len;
      }
    }
    Object.assign(entries[n], got);
    job.done++;
    job.tell(entries[n]);
  }
}

// Half a load would look like a whole one, so nothing of it is kept.
function endReading(why) {
  const { reading, a } = srcS;
  srcS.reading = null;
  reading.worker.stop();
  sayLoad(DFLoads.ended(why, a, fmtBytes(DFLoads.MAX.bytes)), why !== 'stop' && why !== 'full');
}
function checkLoad() {
  const { reading } = srcS;
  if (reading && !inFront(reading)) endReading('away');
  else if (reading && reading.of !== pageKey()) endReading('load');
}
// A comparison with the A of before goes.
function setLoad(a) {
  srcS.a = a;
  if (srcS.scan && srcS.scan.find && isOld(srcS.scan.find)) {
    dropOld();
    srcS.tell();
  }
}

// A page that is still loading has no name of its own yet.
const settling = () => navPending.has(DF.state.tabId);
const SETTLING = 'The page is still loading. Click again when it is complete.';

async function keepLoad() {
  const { scan } = srcS;
  if (settling()) return sayLoad(SETTLING, true);
  if (srcS.a && srcS.a.tight === scan.of) setLoad(null);
  const old = srcS.a;
  const list = DFLoads.list(scan.files);
  const entries = list.filter((e) => e.read);
  const job = { tab: scan.tab, page: scan.page, of: scan.of, at: clockNow(), cut: DFLoads.cut(scan), state: 'busy', done: 0, all: entries.length, size: 0, list, worker: loadWorker() };
  srcS.reading = job;
  sayLoad('');
  // What both hold is there once, and together they stay under the limit for one.
  const held = new Map((old ? old.list : []).filter((e) => e.bytes).map((e) => [e.hash, e.bytes]));
  let both = old ? old.size : 0;
  job.tell = (e) => {
    // The older one went with its tab.
    if (srcS.a !== old) {
      held.clear();
      both = 0;
    }
    if (held.has(e.hash)) e.bytes = held.get(e.hash);
    else if (e.bytes) both += e.len;
    if (both > DFLoads.MAX.bytes) {
      old.tight = scan.of;
      endReading('full');
    } else srcS.tellLoad();
  };
  const live = () => {
    checkLoad();
    return srcS.reading === job;
  };
  await readLoad(job, entries, scan, live, true);
  job.worker.stop();
  const same = await askLoad(scan);
  if (!live()) return;
  if (!same) return endReading('load');
  srcS.reading = null;
  setLoad({ ...job, state: 'done', worker: null, tell: null, list: list.map(DFLoads.kept) });
  srcS.tellLoad();
}

// The comparison takes the place of the list, as a search does: scan.find, with `a` and, at the end, `list`.
async function compareLoads() {
  const { scan, a } = srcS;
  if (settling()) return sayLoad(SETTLING, true);
  const was = scan.find ? scan.find.was : srcS.at;
  if (scan.find) endFind(scan.find);
  const list = DFLoads.list(scan.files);
  // What A does not hold needs no reading now.
  const items = DFLoads.diff(a.list, list);
  const entries = items.filter(({ a: x, b: y }) => y && y.read && (y.inline || !(x && x.why))).map((x) => x.b);
  const job = (scan.find = { a, of: scan.of, at: clockNow(), cut: DFLoads.cut(scan), state: 'busy', done: 0, all: entries.length, size: 0, list: [], opened: new Map(), was, worker: loadWorker(), tell: () => srcS.tellFind() });
  srcS.at = '';
  sayLoad('');
  srcS.tellFind();
  const live = () => job.state === 'busy' && !!srcS.scan && srcS.scan.find === job && !isOld(job);
  const { worker } = job;
  await readLoad(job, entries, scan, live, false);
  worker.stop();
  const same = live() && (await askLoad(scan));
  if (live() && same) {
    job.list = DFLoads.diff(a.list, list);
    endFind(job, 'done');
    return srcS.tellFind();
  }
  // The page is not the same any more, and the panel has not heard of it yet.
  if (!srcS.scan || srcS.scan.find !== job) return;
  dropOld();
  srcS.tell();
}
function stopCompare() {
  endFind(srcS.scan.find);
  dropOld();
  sayLoad('The comparison was stopped.');
  srcS.tell();
}

chrome.tabs.onRemoved.addListener((id) => {
  if (srcS.a && srcS.a.tab === id) {
    setLoad(null);
    sayLoad('');
  }
  if (srcS.reading && srcS.reading.tab === id) endReading('away');
});
chrome.tabs.onReplaced.addListener((id, was) => {
  if (srcS.a && srcS.a.tab === was) srcS.a.tab = id;
  if (srcS.reading && srcS.reading.tab === was) endReading('tab');
});
