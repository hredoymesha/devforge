// Searches one text at a time for the Sources tab, off the panel's own thread. panel/sourcesearch.js ends it when
// a text takes too long: nothing else stops a pattern that is running.
import { scan } from '../lib/searchtext.mjs';

self.onmessage = ({ data: { text, query, room } }) => {
  try {
    self.postMessage(scan(text, query, room));
  } catch (e) {
    // SyntaxError: the browser takes a pattern apart only when it is used, and says then that it is too large.
    self.postMessage({ error: e.message.slice(e.message.lastIndexOf(': ') + 1).trim(), bad: e.name === 'SyntaxError' });
  }
};
self.postMessage('ready');
