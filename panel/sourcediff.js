// Sources tab: what changed in one file between A and the load in front, line by line. The file is read once more for
// it, A has its bytes. The lines are compared in panel/diffworker.mjs, what is said about it is in lib/loads.js.

// The texts of both, { a, b, lang, now }, or { binary, now }. now: { hash, len, own, at } of the file as it is now.
async function readBoth({ a, b }, scan) {
  const at = clockNow();
  const got = await loadBytes(b.file, scan, 0);
  if (got.why) throw new Error(got.why);
  const worker = loadWorker();
  const { hash, bytes, why } = await worker.run(got.bytes, true);
  worker.stop();
  if (why) throw new Error(why);
  const now = { hash, len: bytes.length, own: got.own, at };
  const [x, y] = [DFCode.decode(a.bytes, a.type, charsetOf(a, scan)), DFCode.decode(bytes, got.type, charsetOf(b, scan))];
  if (!x || !y) return { binary: true, now };
  const lang = DFCode.langOf(b.file, got.type, y.text);
  return { a: x.text, b: y.text, lang: lang === 'scss' ? null : lang, now };
}

// Fills view.changes: first `said` and `notes`, then `safe`, which an export needs. tell hears of both. Returns a
// function that ends the work: nothing is told after that.
function compareLines(view, scan, tell) {
  const own = (view.changes = { at: view.changes ? view.changes.at : view.at, said: '', notes: [] });
  let over = false;
  let end = () => {};
  const say = (r, now) => {
    Object.assign(own, r, DFLoads.changes(r, view.pair, now, fmtBytes), { read: now.at });
    tell();
  };
  readBoth(view.pair, scan).then(
    ({ now, binary, ...job }) => {
      if (over) return;
      if (binary) return say({ binary }, now);
      end = codeWork(job, (answer) => {
        if (answer.found) return say(answer.found, now);
        if (!own.said) return say(answer, now);
        Object.assign(own, answer);
        tell();
      }, 'panel/diffworker.mjs');
    },
    (e) => {
      if (over) return;
      own.said = 'The file could not be read again: ' + e.message.replace(/\.$/, '') + '.';
      tell();
    }
  );
  return () => {
    over = true;
    end();
  };
}

// The changes past the Secrets check, or null.
function guardChanges({ changes, pair }, name) {
  if (!changes.safe) throw new Error('The Secrets check of these changes could not be completed, so nothing was saved or copied.');
  const write = (choice, found) => DFLoads.patch(changes, pair, choice, found);
  return guardText(write('keep', []), name, { findings: changes.kinds.map((k) => ({ ...k, file: k.gone ? pair.a.name + ' (A)' : pair.b.name })), write });
}
