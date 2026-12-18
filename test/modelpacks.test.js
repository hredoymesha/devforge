const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../lib/modelpacks.js');

test('every pack is pinned: a commit, and a size and SHA-256 for every file', () => {
  assert.deepEqual(M.PACKS.map((p) => p.id), ['lite', 'standard', 'pro', 'provision', 'max']);
  for (const p of M.PACKS) {
    assert.match(p.commit, /^[0-9a-f]{40}$/, p.id);
    assert.match(p.repo, /^onnx-community\/[\w.-]+$/, p.id);
    assert.ok(M.LICENCES.includes(p.licence), p.id + ' licence ' + p.licence);
    for (const [group, list] of Object.entries(p.files)) {
      assert.ok(['text', 'vision'].includes(group), p.id + ' group ' + group);
      for (const [path, size, sha] of list) {
        assert.ok(Number.isSafeInteger(size) && size > 0, p.id + ' ' + path);
        assert.match(sha, /^[0-9a-f]{64}$/, p.id + ' ' + path);
        assert.match(path, /^(onnx\/)?[\w.-]+\.(onnx|onnx_data(_\d+)?|json|jinja)$/, p.id + ' ' + path);
        assert.ok(!path.includes('..'), path);
      }
    }
  }
});

test('a text load has the model config, the tokenizer and the weights of the pack dtype only', () => {
  for (const p of M.PACKS) {
    const paths = p.files.text.map((f) => f[0]);
    for (const need of ['config.json', 'generation_config.json', 'tokenizer.json', 'tokenizer_config.json']) assert.ok(paths.includes(need), p.id + ' ' + need);
    const graphs = paths.filter((x) => x.endsWith('.onnx'));
    assert.ok(graphs.length, p.id + ' has no weights');
    for (const g of graphs) assert.ok(g.endsWith('_' + p.dtype + '.onnx'), p.id + ': ' + g + ' is not ' + p.dtype);
    // External weight data belongs to a graph in the same pack.
    for (const [group, list] of Object.entries(p.files)) {
      for (const [path] of list) {
        const m = path.match(/^(.*\.onnx)_data(_\d+)?$/);
        if (m) assert.ok(list.some((f) => f[0] === m[1]), p.id + ' ' + group + ': ' + path + ' has no graph');
      }
    }
  }
});

test('a file repeated inside a pack is fetched once', () => {
  const pro = M.byId('pro');
  assert.deepEqual(M.files(pro, ['text', 'vision']).map((f) => f.path), pro.files.text.concat(pro.files.vision).map((f) => f[0]));
  const text = M.files(pro);
  const twice = text.filter((f) => f.same);
  assert.equal(twice.length, 1, 'the Pro decoder keeps a copy of the embeddings');
  assert.equal(twice[0].sha256, text.find((f) => f.path === twice[0].same).sha256);
  const all = text.reduce((n, f) => n + f.size, 0);
  assert.equal(M.downloadBytes(pro), all - twice[0].size);
  assert.equal(M.byId('nope'), null);
});

test('download sizes, as the pack picker will show them', () => {
  const gb = (id) => +(M.downloadBytes(M.byId(id)) / 1e9).toFixed(2);
  assert.equal(gb('lite'), 0.63);
  assert.equal(gb('standard'), 1.4);
  assert.equal(gb('pro'), 2.45);
  assert.equal(gb('provision'), 3.13);
  assert.equal(gb('max'), 12.65);
});
