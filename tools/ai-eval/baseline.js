// The regression check compares a case with the baseline only when the model was asked the same
// thing: same golden set, same prompt and schema. A changed case is listed, not counted as worse.
const crypto = require('crypto');

// opts.engine: each engine may be asked in its own form (Chrome AI gets the brief one).
const inputOf = (c, Tasks, opts = {}) => crypto.createHash('sha256').update(Tasks.prompt(c, opts).text + '\n' + JSON.stringify(Tasks.schema(c, opts))).digest('hex').slice(0, 16);
const inputsOf = (cases, Tasks, opts = {}) => Object.fromEntries(cases.map((c) => [c.id, inputOf(c, Tasks, opts)]));
const shown = (r) => (r.verdict === 'verified' || r.verdict === 'notes') && r.correct;

// base and now are { golden, inputs: { id: hash }, results: [{ id, verdict, correct }] }.
function compare(base, now) {
  const out = { comparable: false, reason: '', regressions: [], changed: [] };
  if (!base.golden || !base.inputs) {
    out.reason = 'the baseline has no golden version or case inputs (saved by an older run.js); save a new one with --save-baseline';
    return out;
  }
  if (base.golden !== now.golden) {
    out.reason = `the baseline is for ${base.golden}, this run uses ${now.golden}; save a new one with --save-baseline`;
    return out;
  }
  out.comparable = true;
  const before = Object.fromEntries((base.results || []).map((r) => [r.id, r]));
  for (const r of now.results) {
    const b = before[r.id];
    if (!b) continue;
    if (base.inputs[r.id] !== now.inputs[r.id]) out.changed.push(r.id);
    else if (shown(b) && !shown(r)) out.regressions.push(r.id);
  }
  return out;
}

module.exports = { inputOf, inputsOf, compare };
