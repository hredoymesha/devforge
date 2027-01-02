// Sources tab: the notes on the open file, one line that opens. What they say is in lib/filenotes.js.
const NOTE_ROWS = 50; // secrets or packages listed, and copies of one package

// show(view) takes srcS.view, also when something about it changed: { file, got, print }. got.found keeps the secrets
// that were found, got.named whether the file names a source map. go(secret) marks the place of one in the code and
// returns whether that is in the rows on show; view.spot is that secret.
function fileNotes(go) {
  const sum = h('summary', { id: 'src-notes-sum' });
  const secrets = h('div', { id: 'src-notes-secrets' });
  const said = h('div', { id: 'src-notes-said', class: 'sev-info', role: 'status' });
  const map = h('div', { id: 'src-notes-map' });
  const packs = h('div', { id: 'src-notes-packs' });
  const goBundle = () => {
    show('site');
    const zip = $('#site-bundle-zip');
    zip.scrollIntoView({ block: 'center' });
    zip.focus();
  };
  const bundle = h('div', { class: 'row', hidden: true }, h('button', { id: 'src-notes-bundle', on: { click: goBundle } }, 'Bundle analysis'), h('span', { class: 'sev-info' }, 'shows their sizes, from a ZIP you save in the Site tab.'));
  const all = h('div', { id: 'src-notes-all', tabindex: 0, role: 'group', 'aria-label': 'Notes on this file' }, secrets, said, map, packs, bundle);
  const el = h('details', { id: 'src-notes', open: srcS.notes, hidden: true, on: { toggle: () => { srcS.notes = el.open; } } }, sum, all);
  let stop = () => {};
  let work = null; // the text that is looked at now

  function look(got) {
    if (got.found || got.unfound || work === got) return;
    stop();
    work = got;
    const end = codeWork({ text: got.text }, ({ found, slow }) => {
      work = null;
      if (found) got.found = found;
      else got.unfound = slow ? 'It took too long.' : 'The check did not work on this file.';
      if (srcS.view && srcS.view.got === got) draw(srcS.view);
    }, 'panel/noteworker.mjs');
    stop = () => {
      work = null;
      end();
    };
  }
  const list = (items, row) => h('ul', null, ...items.slice(0, NOTE_ROWS).map(row), items.length > NOTE_ROWS && h('li', null, 'and ' + (items.length - NOTE_ROWS).toLocaleString('en-US') + ' more'));

  function drawSecrets({ file, got, print }) {
    const { found, unfound } = got;
    const cut = file.truncated ? ' Only the first 2 MB were checked.' : '';
    const at = [...secrets.querySelectorAll('button')].indexOf(document.activeElement);
    clear(secrets).append(
      ...(unfound
        ? ['Secrets: not checked. ' + unfound]
        : !found
          ? ['Looking for secrets…']
          : !found.length
            ? ['No secrets found.' + cut]
            : [(found.length === 1 ? '1 place looks' : found.length.toLocaleString('en-US') + ' places look') + ' like a secret:' + cut, list(found, (s) => h('li', null, h('button', { class: 'link', on: { click: () => point(s) } }, DFNotes.saySecret(s))))])
    );
    if (at >= 0) (secrets.querySelectorAll('button')[at] || all).focus();
    if (found && found.length && srcS.pretty && print) secrets.append(h('div', { class: 'sev-info' }, 'Lines are those of the file as it came.'));
  }

  function point(secret) {
    const { print } = srcS.view;
    const line = srcS.pretty && print ? 'The place' : 'Line ' + secret.line.toLocaleString('en-US');
    // First, because this line takes its room from the code.
    said.textContent = line + ' is marked in the code.';
    if (!go(secret)) said.textContent = line + ' is after the rows that are shown.';
  }

  // The packages of this file that are on the page more than once.
  function packsOf(file, m) {
    const { maps } = srcS.scan;
    if (!maps || maps.busy) return [];
    const read = maps.list.filter((x) => x.state === 'read').length;
    if (!maps.packs || maps.packs.read !== read) maps.packs = { read, list: DFNotes.packages(maps.list) };
    const own = file.kind === 'source' && DFNotes.packageOf(file.path);
    const id = own ? +file.id.split(':')[1] : m && m.id;
    return maps.packs.list.filter((p) => (!own || p.name === own.name) && p.copies.some((c) => c.at.some((x) => x.id === id)));
  }
  function drawPacks(file, m, found) {
    const { maps } = srcS.scan;
    const waits = m && (m.state === 'there' || m.state === 'busy' || (m.state === 'read' && maps.busy));
    const names = new Map(maps ? maps.list.map((x) => [x.id, x.name]) : []);
    // "a.js, b.js: node_modules/tiny", and when one of them writes the folder in another way, that after it.
    const places = ({ at }) => [...new Set(at.map((x) => x.folder))].map((folder) => at.filter((x) => x.folder === folder).map((x) => names.get(x.id)).join(', ') + ': ' + folder).join(' + ');
    clear(packs).append(
      ...(waits
        ? ['Packages: not checked yet. That takes the source maps.']
        : found.length
          ? ['Packages in more than one copy:', list(found, (p) => h('li', null, h('div', null, DFNotes.sayPackage(p)), ...p.copies.slice(0, NOTE_ROWS).map((c) => h('div', { class: 'mono' }, places(c)))))]
          : m && m.state === 'read'
            ? ['Packages: none in more than one copy, in the source maps that were read.']
            : [])
    );
    bundle.hidden = !found.length;
  }

  function draw(view) {
    const { file, got } = view;
    const m = DFNotes.mapOf(file, got.named, srcS.scan.maps);
    const found = packsOf(file, m);
    sum.textContent = DFNotes.sum({ found: got.found, failed: !!got.unfound, map: m, packs: found.length });
    drawSecrets(view);
    if (!view.spot) said.textContent = '';
    map.textContent = m ? DFNotes.sayMap(m) : '';
    drawPacks(file, m, found);
  }
  return {
    el,
    show(view) {
      const got = view && view.got;
      el.hidden = !got || got.text === undefined;
      if (el.hidden) return stop();
      look(got);
      draw(view);
    },
    stop: () => stop(),
  };
}
