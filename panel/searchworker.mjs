// Searches one text at a time for the Sources tab, off the panel's own thread. panel/sourcesearch.js ends it when
// a text takes too long: nothing else stops a pattern that is running.
import { scan, seal } from '../lib/searchtext.mjs';
import { find } from '../lib/classfind.mjs';

// The Secrets check is a plain script. It hands itself over through `module`, as it does in Node.
let guard = null;
async function loadGuard() {
  self.module = {};
  await import('../lib/secprobe.js');
  self.DFSecProbe = self.module.exports;
  await import('../lib/exportguard.js');
  guard = self.module.exports;
}

self.onmessage = async ({ data: { text, query, room } }) => {
  try {
    const got = query.names ? find(text, query.names, room) : scan(text, query, room);
    self.postMessage('found'); // the pattern has done its work, what follows takes no longer than the text is long
    // Only the results of a search can be saved.
    if (got.hits.length && !query.names) {
      if (!guard) await loadGuard();
      seal(text, got, guard.spansOf(text));
    }
    delete got.pieces;
    self.postMessage(got);
  } catch (e) {
    // SyntaxError: the browser takes a pattern apart only when it is used, and says then that it is too large.
    self.postMessage({ error: e.message.slice(e.message.lastIndexOf(': ') + 1).trim(), bad: e.name === 'SyntaxError' });
  }
};
self.postMessage('ready');
