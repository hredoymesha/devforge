// Workspace tab: items over 25 MB, which an older version could save and no list shows. One line says how many
// there are. They can be saved as files or deleted; nothing of them is drawn here.

// One item as a file, made in panel/itemworker.mjs: to read and write 25 MB and more would stop the panel.
const hiddenFile = ({ id, sealed }) =>
  new Promise((resolve, reject) => {
    const key = sealed && DFOwnerSession.isUnlocked() ? DFOwnerSession.workspaceKey() : null;
    codeWork({ id, key }, (r) => {
      if (r.file) resolve(r);
      else reject(new Error(r.why || (r.slow ? 'it took too long' : 'it could not be read')));
    }, 'panel/itemworker.mjs');
  });

// show(items, where) takes what the list left out: see DFStored.records. changed() hears that some were deleted.
function hiddenItems(changed) {
  const count = h('span', { id: 'work-hidden-count' });
  const said = h('div', { id: 'work-hidden-said', class: 'sev-info', role: 'status' });
  const save = h('button', { id: 'work-hidden-save', on: { click: () => run(saveAll) } }, 'Download');
  const remove = h('button', { id: 'work-hidden-delete', class: 'danger', on: { click: () => run(deleteAll) } }, 'Delete');
  const row = h('div', { class: 'row' }, count, save, remove);
  const el = h('div', { id: 'work-hidden', hidden: true });
  let items = [];

  async function run(work) {
    save.disabled = remove.disabled = true;
    said.textContent = '';
    try {
      await work(items);
    } catch (e) {
      said.textContent = e.message;
    }
    save.disabled = remove.disabled = false;
  }
  async function saveAll(list) {
    if (list.some((x) => x.sealed) && !DFOwnerSession.isUnlocked() && (await DFOwnerSession.exists())) throw new Error(WORK_LOCKED);
    const lost = [];
    for (const [n, x] of list.entries()) {
      said.textContent = 'Saving ' + (n + 1) + ' of ' + list.length + '…';
      try {
        const { file, title, end } = await hiddenFile(x);
        download(slug(title) + end, file);
      } catch (e) {
        lost.push(e.message);
      }
    }
    const good = list.length - lost.length;
    said.textContent =
      (good ? 'Saved ' + plural(good, 'file') + ' to your downloads folder.' : 'Nothing was saved.') +
      (lost.length ? ' ' + plural(lost.length, 'item') + ' could not be saved: ' + [...new Set(lost)].join('; ') + '.' : '');
  }
  async function deleteAll(list) {
    const one = list.length === 1;
    if (!confirm('Delete ' + count.textContent + '?\n\nThis cannot be undone. Download ' + (one ? 'it' : 'them') + ' first if you want to keep ' + (one ? 'it' : 'them') + '.')) return;
    for (const { id } of list) await DFStore.deleteItem(id);
    await changed();
  }
  return {
    el,
    show(list, where) {
      const same = list.map((x) => x.id).join() === items.map((x) => x.id).join();
      items = list;
      el.hidden = !list.length;
      if (!list.length) clear(el);
      else if (!row.parentNode) el.append(row, said);
      count.textContent = plural(list.length, 'hidden item') + ' in ' + where + ', ' + (list.length === 1 ? '' : 'each ') + 'over 25 MB';
      if (!same) said.textContent = '';
    },
  };
}
