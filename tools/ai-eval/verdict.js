/*
 * The release verdict. Only a fresh, full run in which a real engine answered can clear a release:
 * the fake engine, a stand-in for Chrome's model, and a LanguageModel that is not Chrome's own never do.
 */

// A feature is switched on for an engine only when this share of its cases was shown and right in
// stage 6. Every kind of task DevForge sends has a mark and cases (test/aigate.test.js).
const PASS_MARK = { coverage: { css: 0.8, a11y: 0.7, security: 0.7, perf: 0.8, compare: 0.8, guide: 0.8, ask: 0.8, pageperf: 0.8, network: 0.8 } };

// Did a real model answer? For Chrome, the API on the lab page must also be the browser's own.
function realEngine({ engine, answers, standIn, native }) {
  if (engine === 'fake' || !answers || !answers.length || standIn) return false;
  return engine !== 'chrome' || native === true;
}

function verdictOf({ failed = 0, skipped = 0, subset = 0, replay = false, real = false }) {
  if (failed) return 'NOT CLEARED: ' + failed + ' stage(s) failed';
  if (subset) return 'SUBSET RUN: ' + subset + ' cases only, so this is not a release decision';
  if (replay) return 'REPLAY PASSED: saved answers re-checked; run the engine fresh against this checkout for a release decision';
  if (!real) return 'HARNESS OK: no real engine answered, so this is not a release decision';
  if (skipped) return 'NOT CLEARED: ' + skipped + ' stage(s) skipped';
  return "CLEARED for this engine (pending the maintainer's sign-off)";
}

// Chrome's id for an extension with a "key" in its manifest: the first 32 hex digits of the SHA-256 of
// the public key, written with the letters a to p.
function extensionId(key) {
  const hex = require('crypto').createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32);
  return [...hex].map((d) => String.fromCharCode(97 + parseInt(d, 16))).join('');
}

module.exports = { PASS_MARK, realEngine, verdictOf, extensionId };
