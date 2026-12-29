// The slow work on an open file, off the panel's own thread: pretty print and colours. panel/codeview.js
// starts one of these for each piece of work and ends it after the answer. It has no access to the page or
// to the extension, and it runs only the files named here.
import '../lib/beautifier.min.js';
import { colors } from '../lib/codecolor.mjs';
import { pretty, same } from '../lib/codepretty.mjs';

const MAX = 48 * 1024 * 1024; // deeply nested code gets an indent longer than itself

self.onmessage = ({ data: { text, lang, print } }) => {
  let marks = colors(text, lang);
  if (print) {
    let code;
    try {
      code = pretty(text, lang, self.beautifier);
    } catch (_) {
      return self.postMessage({ failed: true }); // code that js-beautify cannot read, or a text too long for the browser
    }
    const now = code.length > MAX ? null : colors(code, lang);
    if (!now || !same(text, code, lang !== 'html' && marks, now)) return self.postMessage({ failed: true });
    self.postMessage({ text: code });
    marks = now;
  }
  self.postMessage({ marks }, [marks.buffer]);
};
