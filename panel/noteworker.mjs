// Looks for secrets in an open file, off the panel's own thread: see lib/filenotes.js. panel/sourcenotes.js starts
// one for each file and ends it after the answer.
// The files it needs are plain scripts. Each hands itself over through `module`, as it does in Node.
self.onmessage = async ({ data: { text } }) => {
  for (const [name, file] of [['DFSecProbe', 'secprobe'], ['DFExportGuard', 'exportguard'], ['DFSourceMap', 'sourcemap'], ['DFNotes', 'filenotes']]) {
    self.module = {};
    await import('../lib/' + file + '.js');
    self[name] = self.module.exports;
  }
  self.postMessage({ found: self.DFNotes.secrets(text) });
};
