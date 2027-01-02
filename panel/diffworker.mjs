// Two forms of one file line by line, off the panel's own thread: minified code is pretty printed first. See
// panel/sourcediff.js. First the changes go out, then the places in them that look like secrets: only an export
// needs those.
import '../lib/beautifier.min.js';
import { printed } from '../lib/codepretty.mjs';
import { compare, cover, minified } from '../lib/linediff.mjs';

// The Secrets check is a plain script. It hands itself over through `module`, as it does in Node.
async function loadGuard() {
  self.module = {};
  await import('../lib/secprobe.js');
  self.DFSecProbe = self.module.exports;
  await import('../lib/exportguard.js');
  return self.module.exports;
}

self.onmessage = async ({ data: { a, b, lang } }) => {
  try {
    const print = !!lang && (minified(a) || minified(b));
    const own = print ? [a, b].map((text) => printed(text, lang, self.beautifier)) : [];
    const both = print && own.every(Boolean);
    if (both) [a, b] = own.map((x) => x.text);
    const found = { ...compare(a, b), printed: both, unprinted: print && !both };
    // A line of its own for the last line end would look like a part of the file.
    if (found.text) found.text = found.text.slice(0, -1);
    self.postMessage({ text: '', found });
    const { spansOf } = found.text ? await loadGuard() : {};
    self.postMessage(found.text ? cover(found, spansOf(a), spansOf(b)) : {});
  } catch (_) {
    self.postMessage({ failed: true }); // a text too long for the browser
  }
};
