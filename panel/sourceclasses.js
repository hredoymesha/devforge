// Sources tab: where the classes of the element selected in Inspect are in the CSS files of the page. It runs as a
// search does, see panel/sourcesearch.js. Where it looks and what it says and lists is in lib/classuse.js.

// What the places belong to. Another element or other classes on it make them old, and so does a reload: a page that
// is loaded again gives the same element another handle.
const classKey = () => (DF.state.info ? JSON.stringify([DF.state.h, DF.state.info.classes]) : '');
const isOld = (job) => !!job.classes && job.key !== classKey();

function dropClasses() {
  const { scan } = srcS;
  endFind(scan.find);
  srcS.at = scan.find.was;
  scan.find = null;
}

function startClasses() {
  const { info } = DF.state;
  const { files, bare } = DFClasses.files(DFSources.every(srcS.scan));
  return startFind(files, null, bare, { classes: DFClasses.start(info.classes), query: { names: info.classes }, key: classKey(), who: DFClasses.who(info), inShadow: info.inShadow, scss: false, anyway: true });
}

// The button in Inspect. The tab reads its list first, if it has none.
function classesInSources() {
  srcS.view = null;
  srcS.wish = true;
  show('sources');
}
