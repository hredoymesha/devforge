// The hash of one file at a time, off the panel's own thread, for panel/sourceloads.js. The bytes move here and,
// with `back`, home again, so there is no second copy of them.
const hex = (buffer) => Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');

self.onmessage = async ({ data: { bytes, back } }) => {
  const hash = hex(await crypto.subtle.digest('SHA-256', bytes));
  if (back) self.postMessage({ hash, bytes }, [bytes.buffer]);
  else self.postMessage({ hash });
};
