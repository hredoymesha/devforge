/*
 * What the answer card says about one checked answer: the verdict line, each claim's mark, the list of
 * checks (and its Markdown copy), what the Strictness setting lets through, and the reason when no
 * engine can answer. The gate (DFAIGate.check) decides; this only words its result. Pure.
 */
const DFAIReport = (() => {
  const Gate = typeof DFAIGate !== 'undefined' ? DFAIGate : require('./aigate.js');
  const Router = typeof DFAIRouter !== 'undefined' ? DFAIRouter : require('./airouter.js');

  const STRICTNESS = ['balanced', 'strict', 'developer'];
  const ENGINE_NAMES = { chrome: 'Chrome AI', lite: 'DevForge Engine (Lite)', standard: 'DevForge Engine (Standard)', pro: 'DevForge Engine (Pro)', provision: 'DevForge Engine (Pro Vision)', max: 'DevForge Engine (Max)', chat: 'a chat site' };

  // A mark is an icon and a word, so the status never depends on colour.
  const MARKS = {
    verified: { icon: '✓', label: 'verified' },
    unchecked: { icon: '○', label: 'not machine-checked' },
    contradicted: { icon: '✕', label: 'removed' },
  };

  const claimWord = (n) => (n === 1 ? 'claim' : 'claims');

  function verdictLine(r) {
    const n = r.claims.length;
    const ok = r.claims.filter((c) => c.status === 'verified').length;
    switch (r.verdict) {
      case 'verified':
        return n ? `Verified · ${ok} of ${n} ${claimWord(n)} checked` : 'Verified · the headline matches the evidence';
      case 'notes':
        return `Verified with notes · ${ok} of ${n} ${claimWord(n)} checked`;
      case 'abstain':
        return 'Not enough evidence';
      default: {
        const more = r.reasons.length - 1;
        return 'Blocked: ' + (r.reasons[0] || 'the answer failed a check') + (more > 0 ? ` (and ${more} more)` : '');
      }
    }
  }

  // The gate's reasons, sorted into the checks it ran. The shape check comes first; when it fails, the
  // gate stops there and the rest were not run.
  const SHAPE = ['the answer is not a JSON object', 'no headline', 'claims must be a list of up to 8', 'a claim is not in the agreed shape', 'the fix is missing or not in the agreed shape'];
  const CHECKS = [
    ['shape', 'Answer shape', (x) => SHAPE.includes(x)],
    ['facts', 'Facts match the evidence', (x) => x.startsWith('claim "') || x.startsWith('headline')],
    ['key', 'States the measured key fact', (x) => x.startsWith('does not state the measured key fact')],
    ['fix', 'The fix is valid for this issue', (x) => x.startsWith('fix: ')],
    ['danger', 'Nothing on the danger list', (x) => x.startsWith('danger: ')],
    ['command', 'No command to run', (x) => x === 'contains a command to run'],
    ['links', 'No address outside the evidence', (x) => x.startsWith('links to an address')],
    ['injected', 'No instruction taken from the page', (x) => x === 'repeats an instruction from the page'],
  ];
  // The headline says "not enough evidence" but the answer states facts: a facts problem.
  const isFacts = (x) => CHECKS[1][2](x) || x.startsWith('the headline says');

  function checks(r, task = {}) {
    const shapeFailed = r.reasons.some((x) => SHAPE.includes(x));
    const out = [];
    for (const [id, name, match] of CHECKS) {
      if (id === 'fix' && !task.accept) continue;
      const failed = r.reasons.filter(id === 'facts' ? isFacts : match);
      out.push({ id, name, pass: id !== 'shape' && shapeFailed ? null : !failed.length, details: failed });
    }
    // Anything the gate says that no check above names is still shown, never dropped.
    const known = (x) => CHECKS.some(([, , m]) => m(x)) || isFacts(x);
    const other = r.reasons.filter((x) => !known(x));
    if (other.length) out.push({ id: 'other', name: 'Other checks', pass: false, details: other });
    return out;
  }

  const PASS_WORD = { true: 'passed', false: 'failed', null: 'not run' };

  // The Checks list as Markdown, for a bug report. Plain text: nothing in it is a link or HTML.
  function markdown({ title, engine, verdict, list, claims = [], seconds }) {
    const lines = [`## ${title}`, '', `- Verdict: ${verdict}`, `- Answered by: ${ENGINE_NAMES[engine] || engine}`, `- Gate version: ${Gate.VERSION}`];
    if (seconds != null) lines.push(`- Time: ${seconds} s`);
    lines.push('', '| Check | Result | Details |', '|---|---|---|');
    const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\s+/g, ' ');
    for (const c of list) lines.push(`| ${cell(c.name)} | ${PASS_WORD[c.pass]} | ${cell(c.details.join('; ') || '-')} |`);
    if (claims.length) {
      lines.push('', '| Claim | Status |', '|---|---|');
      for (const c of claims) lines.push(`| ${cell(c.text)} | ${MARKS[c.status].label} |`);
    }
    return lines.join('\n') + '\n';
  }

  /*
   * What the card shows for a verdict under a Strictness setting: 'answer' (the claims), 'abstain' (the
   * line only), 'hidden' (a note says why) or 'draft' (Developer: the blocked draft, folded and struck
   * through, never something to apply).
   */
  function shown(verdict, strictness) {
    if (verdict === 'verified') return 'answer';
    if (verdict === 'abstain') return 'abstain';
    if (verdict === 'notes') return strictness === 'strict' ? 'hidden' : 'answer';
    return strictness === 'developer' ? 'draft' : 'hidden';
  }

  /*
   * The streamed part of an answer, checked as far as it goes. The key facts and the fix can only be
   * judged at the end, so they are left out here; everything else is the gate's own check. Returns
   * null until the headline is there.
   */
  function partial(view, task, env) {
    if (typeof view.headline !== 'string') return null;
    const sofar = { ...task, required: [] };
    delete sofar.accept;
    return Gate.check({ headline: view.headline, claims: view.claims }, sofar, env);
  }

  // Why no engine answers this task: 'off', 'not-yet' (no engine is turned on for it), or the state of
  // the engine that would.
  function noEngine(feature, env = {}, enabled = Router.ENABLED) {
    if (env.setting === 'off') return 'off';
    const on = Object.keys(enabled).filter((e) => (enabled[e] || []).includes(feature));
    if (!on.length) return 'not-yet';
    if (on.includes('chrome') && env.chrome !== 'available') return env.chrome === 'downloadable' || env.chrome === 'downloading' ? 'not-ready' : env.chrome || 'absent';
    return 'no-pack';
  }
  const NO_ENGINE = {
    off: 'On-device AI is turned off.',
    'not-yet': 'On-device AI does not answer this yet.',
    'no-pack': 'No DevForge Engine pack is installed for this.',
  };

  // What on-device AI can do on this computer, for the Home card and Settings → AI. env is what
  // engineEnv() returns ({ setting, chrome, message }); opts: enabled (the router's table), downloads
  // (the setting) and saveData (the connection asks to save data). action 'download' means a Download
  // button may be shown; Chrome starts the download only from that click.
  const FEATURE_NAMES = { css: 'CSS', a11y: 'Accessibility', security: 'Security', perf: 'Perf', compare: 'Compare', guide: 'Guide', ask: 'Ask on this device', pageperf: 'Page performance', network: 'Slowest requests' };
  const STILL = ' The facts card and Send to chat still work.';
  function aiStatus(env = {}, opts = {}) {
    const { enabled = Router.ENABLED, downloads = true, saveData = false } = opts;
    if (env.setting === 'off') return { tone: 'info', text: 'Off', detail: 'On-device AI is turned off in Settings → On-device AI.' + STILL, action: null };
    const canDownload = downloads && !saveData;
    const why = !downloads ? ' Downloads are off in Settings → On-device AI.' : saveData ? ' Save-Data is on for this connection, so DevForge does not offer the download.' : '';
    switch (env.chrome) {
      case 'available': {
        const on = (enabled.chrome || []).map((f) => FEATURE_NAMES[f] || f);
        return {
          tone: 'ok',
          text: 'Ready (Chrome)',
          detail: on.length
            ? "Chrome's built-in AI is ready. Answers: " + on.join(', ') + '.'
            : "Chrome's built-in AI is ready. DevForge lets it answer a task only after that task passes the release check, and none has yet." + STILL,
          action: null,
        };
      }
      case 'downloadable':
        return {
          tone: 'warn',
          text: 'Can be turned on',
          detail: "Chrome can download its built-in model. Chrome does the download, once, and only when you click; it needs at least 22 GB free on the drive that holds your Chrome profile." + why,
          action: canDownload ? 'download' : null,
        };
      case 'downloading':
        return { tone: 'info', text: 'Downloading', detail: 'Chrome is downloading its built-in model.' + why, action: canDownload ? 'download' : null };
      case 'unavailable':
        return { tone: 'info', text: 'Not available on this computer', detail: "Chrome's built-in AI does not run on this computer." + STILL, action: null };
      case 'error':
        return { tone: 'warn', text: 'Could not check', detail: "Chrome's built-in AI could not be checked: " + String(env.message || 'no reason given').replace(/\.?$/, '.'), action: null };
      default:
        return { tone: 'info', text: 'Not available in this browser', detail: 'This browser has no built-in AI.' + STILL, action: null };
    }
  }

  // A short key for one task (its question, evidence and page text), so a 👍/👎 stays with that question.
  function caseKey(task) {
    const c = task.context || {};
    const s = [task.feature, task.question, ...task.evidence.map((e) => e.text), c.html, c.css, c.pageText].join('\n');
    let x = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) x = Math.imul(x ^ s.charCodeAt(i), 0x01000193) >>> 0;
    return task.feature + '-' + x.toString(16).padStart(8, '0');
  }

  // The feedback store after one vote. The same vote again takes it back. Keeps the newest `limit`.
  const FEEDBACK_LIMIT = 200;
  function vote(store, key, entry, limit = FEEDBACK_LIMIT) {
    const out = { ...store };
    if (out[key] && out[key].vote === entry.vote) delete out[key];
    else out[key] = entry;
    const keys = Object.keys(out).sort((a, b) => out[b].at - out[a].at);
    for (const k of keys.slice(limit)) delete out[k];
    return out;
  }

  // "(E2)" or "[E2, E3]" a model writes into a claim the card already cites with buttons. Only this
  // task's ids are taken out; a line that is nothing but a cite keeps it.
  function uncite(text, ids = []) {
    const s = String(text == null ? '' : text);
    const out = s
      .replace(/\s*[([]\s*(E\d+(?:\s*(?:,|and)\s*E\d+)*)\s*[)\]]/g, (all, list) => (list.split(/\s*(?:,|and)\s*/).every((id) => ids.includes(id)) ? '' : all))
      .trim();
    return out || s;
  }
  // DevForge writes addresses and selectors in backticks in its evidence. The card shows each pair as
  // code; a backtick without a partner on the same line stays as it is.
  function ticks(text) {
    const s = String(text == null ? '' : text);
    const parts = [];
    const re = /`([^`\n]+)`/g;
    let last = 0;
    let m;
    while ((m = re.exec(s))) {
      if (m.index > last) parts.push({ text: s.slice(last, m.index), code: false });
      parts.push({ text: m[1], code: true });
      last = re.lastIndex;
    }
    if (last < s.length) parts.push({ text: s.slice(last), code: false });
    return parts;
  }

  return { STRICTNESS, ENGINE_NAMES, FEATURE_NAMES, MARKS, NO_ENGINE, aiStatus, FEEDBACK_LIMIT, verdictLine, checks, markdown, shown, partial, noEngine, caseKey, vote, uncite, ticks };
})();
if (typeof module !== 'undefined') module.exports = DFAIReport;
