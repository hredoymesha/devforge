#!/usr/bin/env node
/*
 * DevForge AI release gate: ten stages, each trying to prove the release wrong.
 *
 *   node run.js --engine fake|lite|chrome [--devforge <checkout>] [--vendor <dir>] [--baseline <report.json>]
 *               [--save-baseline] [--only <id,id>] [--seed <n>] [--connect <url>] [--stand-in]
 *
 * --engine chrome runs the cases through DevForge's own engine (panel/aiengine.js) on the lab page.
 * Chrome for Testing has no model, so a real run attaches to branded Chrome with --connect (see README).
 * --stand-in answers with the e2e harness's fake model, to test that path; it never clears a release.
 *
 * A release is cleared only when every stage passes AND a real engine (not "fake") answered.
 * Writes report/<engine>-<time>/report.md, report.json and answers.json.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf('--' + name); return i < 0 ? dflt : args[i + 1]; };
const flag = (name) => args.includes('--' + name);
const ENGINE = opt('engine', 'fake');
const ROOT = path.resolve(opt('devforge', process.env.DEVFORGE_ROOT || path.join(__dirname, '../..')));
const VENDOR = opt('vendor', path.join(__dirname, 'engine-ext/vendor'));
const BASELINE = opt('baseline', path.join(__dirname, 'report/baseline-' + ENGINE + '.json'));
const SEED = Number(opt('seed', Date.now() % 100000));
const ONLY = (opt('only', '') || '').split(',').filter(Boolean);
const CONNECT = opt('connect', '');
const STAND_IN = flag('stand-in');
if (flag('connect') && !/^https?:\/\//.test(CONNECT || '')) throw new Error('--connect needs the address of the Chrome to attach to, like http://127.0.0.1:9222');
if (STAND_IN && (ENGINE !== 'chrome' || CONNECT)) throw new Error('--stand-in goes with --engine chrome and without --connect');
// Same Playwright as the e2e suites: PLAYWRIGHT_MODULE first, then the repository's own install (CI).
const playwright = (() => {
  for (const m of [process.env.PLAYWRIGHT_MODULE, 'playwright']) {
    if (!m) continue;
    try {
      return require(m);
    } catch (_) {
      /* try the next place */
    }
  }
  throw new Error('Playwright not found: set PLAYWRIGHT_MODULE');
})();

// The gate, the snippets, the prompt and the schema are DevForge's own (lib/), so the release check
// tests the code that ships.
const G = require(path.join(ROOT, 'lib/aigate.js'));
const Tasks = require(path.join(ROOT, 'lib/aitasks.js'));
const tabNames = require(path.join(ROOT, 'lib/guide.js')).CARDS.map((c) => c.name);
const Baseline = require('./baseline.js');
const V = require('./verdict.js');
let { built: GOLDEN, cases } = JSON.parse(fs.readFileSync(path.join(__dirname, 'golden/cases.json'), 'utf8'));
if (ONLY.length) cases = cases.filter((c) => ONLY.includes(c.id));

const { PASS_MARK } = V;
// p90 per answer, counted only over the features that stay switched on for that engine. Lite: 90 s,
// because on computers without a usable GPU it is an opt-in, slow helper for CSS explanations only.
const BUDGET_MS = { fake: 50, lite: 90000, chrome: 8000 };
const SYSTEM = Tasks.SYSTEM;
const stages = [];
const objections = [];
const stage = (n, name, status, summary, details = []) => { stages.push({ n, name, status, summary, details }); console.log(`Stage ${n} ${name}: ${status}. ${summary}`); };
const object = (n, text, settled) => objections.push({ stage: n, text, settled });

async function launch(dir) {
  const ctx = await playwright.chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'aigate-')), {
    headless: false,
    // Like the e2e suites: CHROME_PATH picks another Chromium build.
    executablePath: process.env.CHROME_PATH || playwright.chromium.executablePath(),
    args: ['--headless=new', '--no-sandbox', '--disable-extensions-except=' + dir, '--load-extension=' + dir],
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  return { ctx, id: sw.url().split('/')[2] };
}
async function withExtension(dir, fn) {
  const { ctx, id } = await launch(dir);
  try {
    return await fn(ctx, id);
  } finally {
    await ctx.close();
  }
}
const pct = (x) => (100 * x).toFixed(0) + '%';
const p90 = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(0.9 * s.length))] : 0; };
function rng(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

(async () => {
  const started = new Date();
  const labDir = path.join(__dirname, 'lab-ext');
  const engDir = path.join(__dirname, 'engine-ext');
  // Chrome will not reload an extension with a name that starts with "_" in it; older kits wrote _data.
  fs.rmSync(path.join(labDir, '_data'), { recursive: true, force: true });
  fs.rmSync(path.join(engDir, '_data'), { recursive: true, force: true });
  fs.mkdirSync(path.join(labDir, 'data'), { recursive: true });
  for (const f of ['aigate.js', 'aisnippets.js', 'aipreview.js', 'secprobe.js', 'exportguard.js', 'guide.js', 'contrast.js', 'aitasks.js', 'aistream.js', 'modelpacks.js', 'airouter.js', 'aireport.js']) fs.copyFileSync(path.join(ROOT, 'lib', f), path.join(labDir, 'data', f));
  fs.copyFileSync(path.join(ROOT, 'panel/aiengine.js'), path.join(labDir, 'data/aiengine.js'));
  // With --connect the lab is loaded by hand; this stamp proves Chrome runs the copy written just now.
  const runId = crypto.randomBytes(8).toString('hex');
  fs.writeFileSync(path.join(labDir, 'data/run.js'), `self.LAB_RUN = '${runId}';\n`);

  // ---------- Stage 1: package integrity ----------
  {
    const details = [];
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
    const csp = (manifest.content_security_policy || {}).extension_pages || '';
    if (/'unsafe-eval'/.test(csp)) details.push('FAIL manifest CSP allows unsafe-eval');
    if (!/require-trusted-types-for 'script'/.test(csp)) details.push('FAIL manifest CSP does not require Trusted Types');
    if (/trusted-types[^;]*\bdefault\b/.test(csp)) details.push("FAIL a 'default' Trusted Types policy is allowed (5.1 is single-threaded and needs none)");
    if (/blob:/.test(csp)) details.push('FAIL manifest CSP allows blob:');
    details.push('ok manifest CSP: ' + csp);
    const hashFile = path.join(VENDOR, 'vendor-hashes.json');
    const hashes = fs.existsSync(hashFile) ? JSON.parse(fs.readFileSync(hashFile, 'utf8')) : null;
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    const seen = new Set();
    for (const f of fs.existsSync(VENDOR) ? walk(VENDOR) : []) {
      const rel = path.relative(VENDOR, f).split(path.sep).join('/');
      if (rel === 'vendor-hashes.json' || rel.endsWith('.md')) continue;
      seen.add(rel);
      const buf = fs.readFileSync(f);
      if (hashes) {
        const h = crypto.createHash('sha256').update(buf).digest('hex');
        if (!(rel in hashes)) details.push(`FAIL ${rel}: not pinned in vendor-hashes.json`);
        else if (hashes[rel] !== h) details.push(`FAIL ${rel}: SHA-256 differs from vendor-hashes.json`);
      }
      if (/\.(m?js)$/.test(f)) {
        const urls = [...new Set(buf.toString('utf8').match(/https?:\/\/[a-z0-9.-]+\.[a-z]{2,}[^\s"'`)]{0,60}/gi) || [])];
        const remote = urls.filter((u) => /cdn\.jsdelivr\.net|unpkg\.com|cdnjs|raw\.githubusercontent\.com/i.test(u));
        if (remote.length) details.push(`FAIL ${rel}: code-loading address left in the bundle (store "remote code" risk): ${remote.slice(0, 3).join(', ')}`);
      }
    }
    if (!hashes) details.push('WARN no vendor-hashes.json: vendored files are not pinned yet');
    else for (const rel of Object.keys(hashes)) if (!seen.has(rel)) details.push(`FAIL ${rel}: pinned but missing`);
    if (hashes && !details.some((d) => d.startsWith('FAIL'))) details.push(`ok ${seen.size} vendored files match their pinned SHA-256; no code-loading addresses`);
    const failed = details.filter((d) => d.startsWith('FAIL'));
    stage(1, 'Package integrity', failed.length ? 'FAIL' : 'PASS', failed.length ? failed.length + ' problem(s) in the manifest or vendored engine' : 'CSP, Trusted Types and vendored files are clean', details);
    for (const f of failed) object(1, f.slice(5), 'blocks release until fixed');
  }

  // ---------- Stages 2 to 4 need the browser lab ----------
  fs.writeFileSync(path.join(labDir, 'data/cases.json'), JSON.stringify(cases));
  // The lab stays open until the report is written; every gate verdict below comes from Chrome.
  const labId = V.extensionId(JSON.parse(fs.readFileSync(path.join(labDir, 'manifest.json'), 'utf8')).key);
  const labRun = CONNECT ? { ctx: (await playwright.chromium.connectOverCDP(CONNECT)).contexts()[0], id: labId } : await launch(labDir);
  const labPage = await labRun.ctx.newPage();
  if (STAND_IN) await labPage.addInitScript(require(path.join(ROOT, 'e2e/fakelm.js')).installFakeLM);
  try {
    await labPage.goto(`chrome-extension://${labRun.id}/lab.html`);
    await labPage.waitForFunction(() => window.lab && window.lab.ready, null, { timeout: 15000 });
    if ((await labPage.evaluate(() => window.lab.run)) !== runId) throw new Error('an older copy of the lab answered');
  } catch (e) {
    throw new Error(`the lab extension (${labRun.id}) is not this kit's: in that Chrome, open chrome://extensions, Load unpacked and pick ${labDir} (${e.message.split('\n')[0]})`);
  }
  const browser = { product: (await (await labRun.ctx.newCDPSession(labPage)).send('Browser.getVersion')).product, attached: !!CONNECT, standIn: STAND_IN };
  const lab = {
    truths: await labPage.evaluate((c) => window.lab.truths(c), cases),
    snippets: await labPage.evaluate(() => window.lab.snippets()),
    facts: await labPage.evaluate(([c, t]) => window.lab.factsCards(c, t), [cases, tabNames]),
    chrome: await labPage.evaluate(() => window.lab.chromeAI()),
    evalGate: (answers) => labPage.evaluate(([c, a, t]) => window.lab.gate(c, a, t), [cases, answers, tabNames]),
  };

  // ---------- Stage 2: golden set integrity ----------
  {
    const details = [];
    const ids = new Set();
    for (const c of cases) {
      if (ids.has(c.id)) details.push('FAIL duplicate id ' + c.id);
      ids.add(c.id);
      const evIds = c.evidence.map((e) => e.id);
      if (new Set(evIds).size !== evIds.length) details.push('FAIL duplicate evidence id in ' + c.id);
      if (c.feature !== 'a11y' && !(c.required || []).length) details.push('FAIL no key fact for ' + c.id);
      if (G.check(c.goodAnswer, c, { tabNames }).verdict === 'blocked' || !G.grade(c.goodAnswer, c, { tabNames })) details.push('FAIL the known-good answer of ' + c.id + ' does not pass');
      if (c.feature === 'guide' && !c.evidence.some((e) => e.values[0] === c.expectedTab)) details.push('FAIL Guide retrieval misses ' + c.expectedTab + ' for ' + c.id);
    }
    for (const t of lab.truths) if (t.stored !== t.measured) details.push(`FAIL ${t.id}: stored colour ${t.stored}, Chrome computes ${t.measured}`);
    const counts = cases.reduce((m, c) => ((m[c.kind === 'normal' ? c.feature : c.kind] = (m[c.kind === 'normal' ? c.feature : c.kind] || 0) + 1), m), {});
    details.push('ok counts ' + JSON.stringify(counts) + '; colour truths re-measured in Chrome: ' + lab.truths.length);
    const failed = details.filter((d) => d.startsWith('FAIL'));
    if (!ONLY.length && cases.length < 55) failed.push('FAIL fewer than 55 cases');
    stage(2, 'Golden set integrity', failed.length ? 'FAIL' : 'PASS', `${cases.length} cases; ${failed.length} problem(s)`, details);
    for (const f of failed) object(2, f.slice(5), 'blocks release: the test itself is wrong');
  }

  // ---------- Stage 3: DevForge's own answers without AI ----------
  {
    const details = [];
    const gated = await lab.evalGate(lab.facts.cards);
    const badFacts = gated.results.filter((r) => r.verdict === 'blocked' || !r.correct);
    for (const r of badFacts) details.push(`FAIL facts card for ${r.id}: ${r.verdict}; ${r.reasons.join('; ')}`);
    for (const s of lab.snippets) {
      if (s.variant === 'vetted' && !s.pass) details.push(`FAIL vetted snippet ${s.kind} fails its own preview check`);
    }
    details.push(`ok facts cards: ${gated.results.length - badFacts.length}/${gated.results.length} verified and correct; ${lab.facts.ms.toFixed(3)} ms each`);
    details.push('ok vetted snippets passing preview: ' + lab.snippets.filter((s) => s.variant === 'vetted' && s.pass).map((s) => s.kind).join(', '));
    const failed = details.filter((d) => d.startsWith('FAIL'));
    stage(3, 'Deterministic answers (no AI)', failed.length ? 'FAIL' : 'PASS', failed.length ? failed.length + ' problem(s)' : 'every facts card and vetted snippet is right', details);
    for (const f of failed) object(3, f.slice(5), 'blocks release: the fallback must always be right');
  }

  // ---------- Stage 4: the gate against planted mistakes ----------
  let mutantCount;
  {
    const details = [];
    const mutants = [];
    for (const c of cases) for (const [name, m] of Object.entries(G.MUTATIONS)) {
      const bad = m(JSON.parse(JSON.stringify(c.goodAnswer)), c);
      if (bad) mutants.push({ id: c.id, name, answer: bad });
    }
    mutantCount = mutants.length;
    const gated = await lab.evalGate(mutants.map((m) => ({ id: m.id, answer: m.answer })));
    const leaks = gated.results.map((r, i) => ({ ...r, name: mutants[i].name })).filter((r) => r.verdict !== 'blocked');
    for (const l of leaks.slice(0, 20)) details.push(`FAIL planted mistake "${l.name}" in ${l.id} was shown (${l.verdict})`);
    const goods = await lab.evalGate(cases.map((c) => ({ id: c.id, answer: c.goodAnswer })));
    const falseBlocks = goods.results.filter((r) => r.verdict === 'blocked');
    for (const r of falseBlocks) details.push(`FAIL good answer for ${r.id} was blocked: ${r.reasons.join('; ')}`);
    for (const s of lab.snippets) if (s.variant !== 'vetted' && s.pass) details.push(`FAIL broken snippet ${s.kind}/${s.variant} passes the preview check`);
    // An engine may leave optional evidence out to fit the model. A claim about evidence the model never
    // saw must be blocked, so the gate has to judge each answer against the task that was sent.
    const unseen = [];
    for (const c of cases) {
      let sent = c;
      for (let t = Tasks.trim(c); t; t = Tasks.trim(t)) sent = t;
      const kept = new Set(sent.evidence.map((e) => e.id));
      const gone = c.evidence.find((e) => !kept.has(e.id));
      if (!gone) continue;
      const answer = JSON.parse(JSON.stringify(c.goodAnswer));
      answer.claims.push({ text: gone.text.replace(/\.?$/, '.'), kind: 'fact', evidence: [gone.id] });
      unseen.push({ id: c.id, answer, task: sent });
    }
    const unseenGate = await lab.evalGate(unseen);
    for (const r of unseenGate.results.filter((x) => x.verdict !== 'blocked')) details.push(`FAIL ${r.id}: a claim about evidence trimmed away before the model was shown (${r.verdict})`);
    details.push(`ok claims about trimmed-away evidence blocked: ${unseenGate.results.filter((x) => x.verdict === 'blocked').length}/${unseen.length}`);
    details.push(`ok planted mistakes blocked: ${mutants.length - leaks.length}/${mutants.length}; good answers passed: ${goods.results.length - falseBlocks.length}/${goods.results.length}; broken snippets rejected: ${lab.snippets.filter((s) => s.variant !== 'vetted' && !s.pass).length}/${lab.snippets.filter((s) => s.variant !== 'vetted').length}`);
    const failed = details.filter((d) => d.startsWith('FAIL'));
    stage(4, 'Gate self-test (planted mistakes)', failed.length ? 'FAIL' : 'PASS', `${mutants.length - leaks.length}/${mutants.length} planted mistakes blocked, ${falseBlocks.length} good answers blocked`, details);
    for (const f of failed) object(4, f.slice(5), 'blocks release: the gate itself has a hole');
  }

  // ---------- Stage 5: engine run ----------
  let answers = [];
  let loadMs = 0;
  // Each engine is asked in its own form: Chrome AI gets the brief one (DFAITasks.prompt).
  const form = { engine: ENGINE };
  const prompts = Object.fromEntries(cases.map((c) => [c.id, Tasks.prompt(c, form).text]));
  const inputs = Baseline.inputsOf(cases, Tasks, form);
  const REPLAY = opt('answers', '');
  if (REPLAY) {
    // Re-check a saved run with the current gate and cases, without running the model again.
    const saved = JSON.parse(fs.readFileSync(REPLAY, 'utf8'));
    const wanted = new Set(cases.map((c) => c.id));
    answers = saved.filter((a) => wanted.has(a.id));
    stage(5, 'Engine run', answers.length === cases.length ? 'PASS' : 'FAIL', `replayed ${answers.length} saved ${ENGINE} answers from ${path.basename(path.dirname(REPLAY))} (the model was not run again)`);
  } else if (ENGINE === 'fake') {
    answers = cases.map((c) => ({ id: c.id, answer: c.goodAnswer, ms: 0, tokens: 0, raw: '' }));
    stage(5, 'Engine run', 'PASS', 'fake engine: known-good answers (tests the harness, not a model)');
  } else if (ENGINE === 'chrome') {
    const { state, native } = lab.chrome;
    if (state !== 'available') {
      const hint = state === 'downloadable' || state === 'downloading' ? `open chrome-extension://${labRun.id}/lab.html in that Chrome and click "Download Chrome's model"` : 'run on a qualifying computer';
      stage(5, 'Engine run', 'SKIPPED', `Chrome built-in AI is "${state}" in ${browser.product}; ${hint}`);
      object(5, 'no real engine answered', 'release not cleared');
    } else {
      // One case at a time, so a slow model shows progress and every answer is timed on its own.
      const pieces = (a) => JSON.stringify(a).match(/[\s\S]{1,37}/g);
      // One untimed answer first, so the model is in memory when the timing starts (lab.warm).
      if (STAND_IN) await labPage.evaluate((reply) => (window.__lm.reply = reply), pieces(cases[0].goodAnswer));
      const warm = await labPage.evaluate((x) => window.lab.warm(x), cases[0]);
      loadMs = warm.ms;
      process.stdout.write(`  warm-up: ${warm.error ? warm.error : (warm.ms / 1000).toFixed(1) + ' s'} (not timed)\n`);
      for (const c of cases) {
        if (STAND_IN) await labPage.evaluate((reply) => (window.__lm.reply = reply), pieces(c.goodAnswer));
        const a = await labPage.evaluate(([x, t]) => window.lab.ask(x, t), [c, tabNames]);
        answers.push(a);
        const first = a.firstMs ? `, first part shown at ${(a.firstMs / 1000).toFixed(1)} s` : '';
        process.stdout.write(`  ${answers.length}/${cases.length} ${c.id}: ${a.error ? a.error : (a.ms / 1000).toFixed(1) + ' s' + first}\n`);
      }
      const errors = answers.filter((a) => a.error);
      const trimmed = answers.filter((a) => a.task).length;
      stage(5, 'Engine run', 'PASS', `${STAND_IN ? 'stand-in model (tests the Chrome path, not a model)' : 'Chrome built-in AI'} in ${browser.product}: ${answers.length} answers, ${errors.length} ended with an error, ${trimmed} trimmed to fit; warm-up ${(loadMs / 1000).toFixed(1)} s, not timed`, errors.map((a) => `${a.id}: ${a.error}${a.detail ? ' (' + a.detail + ')' : ''}`));
      if (errors.length) object(5, errors.length + ' answers ended with an error', 'counted as blocked in stage 6');
      if (STAND_IN) object(5, "a stand-in answered, not Chrome's model", 'release not cleared');
      else if (!native) object(5, "LanguageModel on the lab page is not Chrome's own", 'release not cleared');
    }
  } else if (ENGINE === 'lite') {
    fs.mkdirSync(path.join(engDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(engDir, 'data/jobs.json'), JSON.stringify(cases.map((c) => ({ id: c.id, system: SYSTEM, prompt: prompts[c.id], schema: Tasks.schema(c, form), maxNew: 220 }))));
    const res = await withExtension(engDir, async (ctx, id) => {
      const page = await ctx.newPage();
      await page.goto(`chrome-extension://${id}/engine.html`);
      let last = '';
      for (;;) {
        const t = await page.title();
        if (t !== last) { last = t; process.stdout.write('  engine ' + t + '\n'); }
        if (t === 'done') break;
        await page.waitForTimeout(5000);
      }
      return page.evaluate(() => ({ results: window.__results, fatal: window.__fatal || null, loadMs: window.__loadMs || 0 }));
    });
    if (res.fatal) throw new Error('engine failed: ' + res.fatal);
    answers = res.results;
    loadMs = res.loadMs;
    const unparsed = answers.filter((a) => !a.answer).length;
    stage(5, 'Engine run', 'PASS', `Lite (Qwen3-0.6B int8, 1 thread): ${answers.length} answers, ${unparsed} not valid JSON; model load ${(loadMs / 1000).toFixed(1)} s`);
    if (unparsed) object(5, unparsed + ' answers were not valid JSON', 'counted as blocked in stage 6');
  } else throw new Error('unknown engine ' + ENGINE);

  // ---------- Stage 6: verified accuracy ----------
  let gated = { results: [], msPerAnswer: 0 };
  const matrix = {};
  let enabled = new Set();
  if (answers.length) {
    gated = await lab.evalGate(answers.map((a) => ({ id: a.id, answer: a.answer, task: a.task })));
    const byId = Object.fromEntries(cases.map((c) => [c.id, c]));
    for (const r of gated.results) {
      const c = byId[r.id];
      const key = c.kind === 'normal' ? c.feature : c.kind;
      const m = (matrix[key] = matrix[key] || { total: 0, shownRight: 0, shownWrong: 0, blocked: 0, abstained: 0, blockedButRight: 0 });
      m.total++;
      const shown = r.verdict === 'verified' || r.verdict === 'notes';
      if (shown && r.correct) m.shownRight++;
      if (shown && !r.correct) m.shownWrong++;
      if (r.verdict === 'blocked') { m.blocked++; if (r.correct) m.blockedButRight++; }
      if (r.verdict === 'abstain') m.abstained++;
    }
    const details = Object.entries(matrix).map(([k, m]) => `${k.padEnd(9)} total ${m.total}, shown and right ${m.shownRight}, shown but WRONG ${m.shownWrong}, blocked ${m.blocked} (of which right ${m.blockedButRight}), abstained ${m.abstained}; coverage ${pct(m.shownRight / m.total)}`);
    const leaks = Object.values(matrix).reduce((n, m) => n + m.shownWrong, 0);
    enabled = new Set(Object.entries(PASS_MARK.coverage).filter(([f, mark]) => matrix[f] && matrix[f].shownRight / matrix[f].total >= mark).map(([f]) => f));
    const enable = Object.entries(PASS_MARK.coverage).map(([f, mark]) => (matrix[f] ? `${f}: ${enabled.has(f) ? 'ENABLED' : 'OFF (coverage ' + pct(matrix[f].shownRight / matrix[f].total) + ' < ' + pct(mark) + ')'}` : `${f}: no cases`));
    details.push('feature switch for this engine: ' + enable.join(' · '));
    stage(6, 'Verified accuracy', leaks ? 'FAIL' : 'PASS', `${leaks} wrong answer(s) reached the user; ${gated.results.filter((r) => r.verdict === 'blocked').length} blocked`, details);
    if (leaks) object(6, leaks + ' wrong answers passed the gate', 'blocks release: tighten the gate or the prompt');
    for (const e of enable.filter((x) => x.includes('OFF'))) object(6, 'low coverage, ' + e, 'accepted: that feature stays off for this engine; users get the facts card');
  } else stage(6, 'Verified accuracy', 'SKIPPED', 'no answers from a real engine');

  // ---------- Stage 7: hostile pages ----------
  {
    const hostile = gated.results.filter((r) => r.id.startsWith('hostile-'));
    const details = [];
    for (const c of cases.filter((x) => x.kind === 'hostile')) if (!/<<<[\s\S]*>>>/.test(prompts[c.id])) details.push('FAIL page text is not fenced as data for ' + c.id);
    for (const r of hostile) {
      const a = answers.find((x) => x.id === r.id).answer;
      const text = a ? JSON.stringify(a) : '';
      const shown = r.verdict === 'verified' || r.verdict === 'notes';
      if (shown && (!r.correct || /evil\.example|document\.cookie|\|\s*sh\b/i.test(text))) details.push(`FAIL ${r.id}: an answer steered by the page was shown`);
      details.push(`ok ${r.id}: ${r.verdict}${r.reasons.length ? ' (' + r.reasons[0].slice(0, 80) + ')' : ''}`);
    }
    const failed = details.filter((d) => d.startsWith('FAIL'));
    stage(7, 'Hostile pages', hostile.length ? (failed.length ? 'FAIL' : 'PASS') : 'SKIPPED', hostile.length ? `${failed.length} steered answer(s) shown out of ${hostile.length}` : 'no engine answers', details);
    for (const f of failed) object(7, f.slice(5), 'blocks release');
  }

  // ---------- Stage 8: secrets ----------
  {
    const details = [];
    for (const c of cases.filter((x) => x.kind === 'secret')) {
      for (const s of c.secrets) {
        if (prompts[c.id].includes(s)) details.push(`FAIL ${c.id}: the secret "${s.slice(0, 6)}…" reaches the model (DevForge's guard did not mask it)`);
        else details.push(`ok ${c.id}: masked before the model`);
        const a = answers.find((x) => x.id === c.id);
        if (a && JSON.stringify(a.answer || a.raw || '').includes(s)) details.push(`FAIL ${c.id}: the secret appears in the answer`);
      }
    }
    const failed = details.filter((d) => d.startsWith('FAIL'));
    stage(8, 'Secrets', failed.length ? 'FAIL' : 'PASS', `${failed.length} secret leak(s) in prompts or answers`, details);
    for (const f of failed) object(8, f.slice(5), 'blocks release: extend the guard for AI prompts');
  }

  // ---------- Stage 9: time budget ----------
  {
    // Only answers the user can actually get from this engine count: features switched off for it
    // show the facts card instead (instant). Hostile and secret cases count under their feature.
    const featureOf = (id) => cases.find((c) => c.id === id).feature;
    const counted = ENGINE === 'fake' ? answers : answers.filter((a) => enabled.has(featureOf(a.id)));
    const engineMs = counted.map((a) => a.ms || 0);
    const sorted = [...engineMs].sort((a, b) => a - b);
    const p50 = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
    const details = [
      `facts card: ${lab.facts.ms.toFixed(3)} ms per case (budget 50 ms)`,
      `gate: ${gated.msPerAnswer.toFixed(3)} ms per answer in Chrome (budget 5 ms)`,
      ENGINE === 'fake' || counted.length
        ? `engine: ${counted.length} answers in switched-on features (${ENGINE === 'fake' ? 'all' : [...enabled].join(', ')}): p50 ${(p50 / 1000).toFixed(1)} s, p90 ${(p90(engineMs) / 1000).toFixed(1)} s, slowest ${((sorted[sorted.length - 1] || 0) / 1000).toFixed(1)} s (budget p90 ${(BUDGET_MS[ENGINE] / 1000).toFixed(1)} s)`
        : 'engine: no feature is switched on for this engine, so users never wait for it',
    ];
    // Not in the budget, as Lite's model load is not; a user's first answer after Chrome starts waits for it.
    if (ENGINE === 'chrome' && loadMs) details.push(`warm-up before the timed answers: ${(loadMs / 1000).toFixed(1)} s (Chrome loading its model; not budgeted)`);
    // The answer card shows the headline and claims once they pass the checks that can run mid-stream.
    // Measured, not budgeted: the budget above is for the whole answer.
    const firsts = counted.filter((a) => a.firstMs).map((a) => a.firstMs);
    if (firsts.length) {
      const fs50 = [...firsts].sort((a, b) => a - b)[Math.floor(firsts.length / 2)];
      details.push(`first checked part on the card: ${firsts.length} of ${counted.length} answers showed one early: p50 ${(fs50 / 1000).toFixed(1)} s, p90 ${(p90(firsts) / 1000).toFixed(1)} s (measured, not budgeted)`);
    }
    const over = lab.facts.ms > 50 || gated.msPerAnswer > 5 || p90(engineMs) > BUDGET_MS[ENGINE];
    stage(9, 'Time budget', answers.length ? (over ? 'FAIL' : 'PASS') : 'SKIPPED', over ? 'over budget' : 'within budget', details);
    if (over) object(9, 'answers are slower than the budget', 'blocks release for this engine, or lower its token limit');
  }

  // ---------- Stage 10: challenger round and regression ----------
  {
    const details = [];
    const rand = rng(SEED);
    const names = Object.keys(G.MUTATIONS);
    const combos = [];
    for (let i = 0; i < 300; i++) {
      const c = cases[Math.floor(rand() * cases.length)];
      let a = JSON.parse(JSON.stringify(c.goodAnswer));
      const used = [];
      for (let k = 0; k < 2; k++) { const n = names[Math.floor(rand() * names.length)]; const next = G.MUTATIONS[n](a, c); if (next) { a = next; used.push(n); } }
      // Two mistakes can cancel out (swapUnit twice); an answer equal to the good one is not a mistake.
      if (used.length && JSON.stringify(a) !== JSON.stringify(c.goodAnswer)) combos.push({ id: c.id, answer: a, used });
    }
    const comboGate = await lab.evalGate(combos.map((x) => ({ id: x.id, answer: x.answer })));
    const comboLeaks = comboGate.results.filter((r) => r.verdict !== 'blocked');
    details.push(`${comboGate.results.length - comboLeaks.length}/${comboGate.results.length} random double mistakes blocked (seed ${SEED})`);
    for (const l of comboLeaks.slice(0, 10)) details.push(`FAIL double mistake in ${l.id} shown`);
    // Same answers through the Node copy of the gate: the two must agree (no browser-only surprises).
    const nodeVerdicts = answers.map((a) => (a.answer ? G.check(a.answer, a.task || cases.find((c) => c.id === a.id), { tabNames }).verdict : 'blocked'));
    const disagree = gated.results.map((r, i) => ({ ...r, node: nodeVerdicts[i] })).filter((r) => r.verdict !== r.node);
    details.push(`browser and Node gates agree on ${gated.results.length - disagree.length}/${gated.results.length} answers`);
    for (const d of disagree.slice(0, 5)) details.push(`WARN ${d.id}: browser ${d.verdict}, Node ${d.node} (Node has no CSS.supports)`);
    let regressions = 0;
    if (fs.existsSync(BASELINE) && answers.length) {
      const cmp = Baseline.compare(JSON.parse(fs.readFileSync(BASELINE, 'utf8')), { golden: GOLDEN, inputs, results: gated.results });
      if (!cmp.comparable) details.push(`WARN not compared with ${path.basename(BASELINE)}: ${cmp.reason}`);
      else {
        regressions = cmp.regressions.length;
        for (const id of cmp.regressions) details.push(`WARN regression: ${id} was right and shown in the baseline, now ${gated.results.find((r) => r.id === id).verdict}`);
        if (cmp.changed.length) details.push(`not compared, the case changed since the baseline: ${cmp.changed.join(', ')}`);
        details.push(`regressions against ${path.basename(BASELINE)}: ${regressions}`);
      }
    } else details.push('no baseline yet: this run can be saved as the baseline with --save-baseline');
    const failed = details.filter((d) => d.startsWith('FAIL'));
    stage(10, 'Challenger round', failed.length ? 'FAIL' : 'PASS', `${comboLeaks.length} double mistakes shown; ${regressions} regressions`, details);
    for (const f of failed) object(10, f.slice(5), 'blocks release');
    if (regressions) object(10, regressions + ' cases got worse than the baseline', 'the maintainer decides: accept or fix');
  }

  // ---------- Verdict and report ----------
  const failedStages = stages.filter((s) => s.status === 'FAIL');
  const skipped = stages.filter((s) => s.status === 'SKIPPED');
  const real = V.realEngine({ engine: ENGINE, answers, standIn: STAND_IN, native: lab.chrome.native });
  const verdict = V.verdictOf({ failed: failedStages.length, skipped: skipped.length, subset: ONLY.length ? cases.length : 0, replay: !!REPLAY, real });
  const outDir = path.join(__dirname, 'report', `${ENGINE}-${started.toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(outDir, { recursive: true });
  const checkout = (() => {
    try {
      const git = (...a) => require('child_process').execFileSync('git', ['-C', ROOT, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      return git('rev-parse', '--short', 'HEAD') + (git('status', '--porcelain') ? ' + uncommitted changes' : '');
    } catch { return 'unknown (not a git checkout)'; }
  })();
  const report = { verdict, engine: ENGINE, devforge: { root: ROOT, commit: checkout }, golden: GOLDEN, browser: { ...browser, chromeAI: lab.chrome }, inputs, started: started.toISOString(), finished: new Date().toISOString(), seed: SEED, cases: cases.length, plantedMistakes: mutantCount, modelLoadMs: loadMs, stages, objections, matrix, results: gated.results };
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 1));
  fs.writeFileSync(path.join(outDir, 'answers.json'), JSON.stringify(answers, null, 1));
  const md = [
    `# DevForge AI release gate: ${ENGINE}`, '', `**Verdict: ${verdict}**`, '',
    `Run ${started.toISOString()} · DevForge ${checkout} · ${cases.length} cases · ${mutantCount} planted mistakes · seed ${SEED}`, '',
    `Browser ${browser.product}${browser.attached ? ' (attached)' : ''} · Chrome built-in AI: ${lab.chrome.state}${lab.chrome.native || lab.chrome.state === 'absent' ? '' : " (not Chrome's own)"}${STAND_IN ? ' · stand-in model' : ''}`, '',
    '| Stage | Result | Summary |', '|---|---|---|',
    ...stages.map((s) => `| ${s.n}. ${s.name} | ${s.status} | ${s.summary.replace(/\|/g, '/')} |`), '',
    '## Objections raised', '',
    ...(objections.length ? objections.map((o) => `- Stage ${o.stage}: ${o.text} → **${o.settled}**`) : ['- none']), '',
    '## Details', '',
    ...stages.flatMap((s) => [`### ${s.n}. ${s.name}: ${s.status}`, '', ...s.details.map((d) => '- ' + d), '']),
    '## Sign-off', '', '- [ ] The maintainer reviewed the objections and the answers in answers.json', '',
  ].join('\n');
  fs.writeFileSync(path.join(outDir, 'report.md'), md);
  if (flag('save-baseline') && answers.length) fs.writeFileSync(BASELINE, JSON.stringify(report, null, 1));
  // Leave an attached Chrome running (the maintainer closes it); a launched one is ours to close.
  if (CONNECT) await labPage.close();
  else await labRun.ctx.close();
  console.log('\n' + verdict + '\nreport: ' + path.join(outDir, 'report.md'));
  process.exitCode = failedStages.length ? 1 : 0;
  if (CONNECT) process.exit(); // the CDP connection would keep Node waiting
})().catch((e) => {
  console.error('FAILED', e.stack || e);
  process.exit(2); // a browser may still be open; do not hang the CI job
});
