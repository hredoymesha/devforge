// One item of the Workspace as a file, off the panel's own thread: see panel/hiddenitems.js. A picture becomes a
// picture, anything else the JSON that the Workspace tab gives for a smaller item.
// The files it needs are plain scripts. Each hands itself over through `module`, as it does in Node.
const NEEDS = [['DFOwner', 'owner'], ['DFWsSeal', 'wsseal'], ['DFStored', 'stored'], ['DFStore', 'store']];
const PICTURE = /^data:image\/(png|jpeg|webp);base64,/;

function pictureOf(url) {
  const m = typeof url === 'string' && PICTURE.exec(url);
  try {
    return m && { end: '.' + m[1].replace('jpeg', 'jpg'), file: new Blob([Uint8Array.from(atob(url.slice(m[0].length)), (c) => c.charCodeAt(0))], { type: 'image/' + m[1] }) };
  } catch (_) {
    return null; // not base64 after all
  }
}

self.onmessage = async ({ data: { id, key } }) => {
  try {
    for (const [name, file] of NEEDS) {
      self.module = {};
      await import('../lib/' + file + '.js');
      self[name] = self.module.exports;
    }
    let item = await self.DFStore.rawItem(id);
    if (!item) return self.postMessage({ why: 'it is not there any more' });
    if (item.sealed) {
      item = await self.DFWsSeal.revealItem(key, item).catch(() => null);
      if (!item) return self.postMessage({ why: 'it was sealed with a different passphrase or has been altered' });
    }
    const title = String(item.title || '').slice(0, 200);
    const picture = pictureOf(item.payload && item.payload.dataUrl);
    if (picture) self.postMessage({ title, ...picture });
    else self.postMessage({ title, end: '.json', file: new Blob([JSON.stringify(item, null, 2)], { type: 'application/json' }) });
  } catch (_) {
    self.postMessage({});
  }
};
