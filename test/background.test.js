const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');

// Runs the service worker against a stand-in chrome object and keeps what it registers and sends.
function load() {
  const on = {};
  const sent = [];
  const stored = [];
  const opened = [];
  const listen = (name) => ({ addListener: (fn) => (on[name] = fn) });
  const done = () => Promise.resolve();
  const chrome = {
    runtime: { getManifest: () => ({ version: '1.0.0' }), onInstalled: listen('installed'), sendMessage: (m) => (sent.push(m), done()) },
    action: { setTitle: done },
    sidePanel: { setPanelBehavior: done, open: (o) => (opened.push(o), done()) },
    contextMenus: { removeAll: (cb) => cb(), create: () => {}, onClicked: listen('menu') },
    commands: { onCommand: listen('command') },
    storage: { session: { set: (o) => (stored.push(o), done()) } },
  };
  vm.runInNewContext(src, { chrome, console });
  // Objects made inside the sandbox have its own prototypes; compare plain copies.
  const plain = (list) => () => JSON.parse(JSON.stringify(list));
  return { on, sent: plain(sent), stored: plain(stored), opened: plain(opened) };
}

test('the Pick shortcut names the window it was pressed in', () => {
  const bg = load();
  bg.on.command('pick-element', { id: 7, windowId: 3 });
  assert.deepEqual(bg.opened(), [{ tabId: 7 }]);
  assert.deepEqual(bg.sent(), [{ type: 'df:command', command: 'pick', windowId: 3 }]);
  assert.equal(bg.stored()[0].pendingCommand.command, 'pick');
  assert.equal(bg.stored()[0].pendingCommand.windowId, 3);
});

test('"Inspect with DevForge" names the window it was clicked in', () => {
  const bg = load();
  bg.on.menu({ menuItemId: 'devforge-inspect' }, { id: 9, windowId: 4 });
  assert.deepEqual(bg.sent(), [{ type: 'df:command', command: 'inspect-context', windowId: 4 }]);
  assert.equal(bg.stored()[0].pendingCommand.windowId, 4);
});

test('other commands and menu items are ignored, and a missing tab opens nothing', () => {
  const bg = load();
  bg.on.command('something-else', { id: 7, windowId: 3 });
  bg.on.menu({ menuItemId: 'other' }, { id: 9, windowId: 4 });
  assert.deepEqual(bg.sent(), []);
  bg.on.command('pick-element', undefined);
  assert.deepEqual(bg.opened(), []);
  assert.deepEqual(bg.sent(), [{ type: 'df:command', command: 'pick' }]);
});
