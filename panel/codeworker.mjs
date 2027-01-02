// The slow work on an open file, off the panel's own thread: pretty print and colours. panel/codeview.js
// starts one of these for each piece of work and ends it after the answer. It has no access to the page or
// to the extension, and it runs only the files named here.
import '../lib/beautifier.min.js';
import { colors } from '../lib/codecolor.mjs';
import { printed } from '../lib/codepretty.mjs';

self.onmessage = ({ data: { text, lang, print } }) => {
  let marks = colors(text, lang);
  if (print) {
    const code = printed(text, lang, self.beautifier, marks);
    if (!code) return self.postMessage({ failed: true });
    self.postMessage({ text: code.text });
    marks = code.marks;
  }
  self.postMessage({ marks }, [marks.buffer]);
};
