const test = require('node:test');
const assert = require('node:assert/strict');
const N = require('../lib/tabnav.js');

const loading = (url) => (url === undefined ? { status: 'loading' } : { status: 'loading', url });

// What Chrome 158 and 159 send to tabs.onUpdated, read with a probe extension.
test('a link to a #part of the same page is not a new page', () => {
  assert.equal(N.kind('https://a.test/docs/', loading('https://a.test/docs/#why')), 'hash');
  assert.equal(N.kind('https://a.test/docs/#why', loading('https://a.test/docs/#install')), 'hash');
  assert.equal(N.kind('https://a.test/y#a', loading('https://a.test/y#')), 'hash');
  assert.equal(N.kind('https://a.test/p?q=1', loading('https://a.test/p?q=1#top')), 'hash');
});

test('no address in the change can be a reload or a same-page step, so the page must be asked', () => {
  // A reload, the same #link clicked twice and pushState to the same address all look like this.
  assert.equal(N.kind('https://a.test/docs/#why', loading()), 'unknown');
  assert.equal(N.kind('https://a.test/', loading()), 'unknown');
});

test('a different address, or the #part taken away, can be a new document', () => {
  assert.equal(N.kind('https://a.test/docs/', loading('https://a.test/other')), 'page');
  assert.equal(N.kind('https://a.test/docs/', loading('https://b.test/docs/#why')), 'page');
  assert.equal(N.kind('https://a.test/docs/', loading('https://a.test/docs/?x=1#why')), 'page');
  // location.href without the #part loads the page again; going back to it does not. Both say 'page'.
  assert.equal(N.kind('https://a.test/y#a', loading('https://a.test/y')), 'page');
  assert.equal(N.kind('', loading('https://a.test/docs/#why')), 'page');
  assert.equal(N.kind('not a url', loading('not a url#x')), 'page');
});

test('only the start of a load counts', () => {
  assert.equal(N.kind('https://a.test/', { status: 'complete' }), 'none');
  assert.equal(N.kind('https://a.test/', { title: 'New title' }), 'none');
  assert.equal(N.kind('https://a.test/', { url: 'https://a.test/#x' }), 'none');
});
