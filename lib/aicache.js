/*
 * Answers kept for the rest of the browser session (plan 4.4, item 5): the same question about the
 * same facts, asked of the same engines, is answered at once. Pure: the panel keeps the store in
 * memory and in chrome.storage.session, and drops a tab's answers when its page navigates or closes.
 * Only answers the gate let through are kept, and the panel checks a kept answer again before showing
 * it, so nothing in the store is shown on trust.
 */
const DFAICache = (() => {
  const Report = typeof DFAIReport !== 'undefined' ? DFAIReport : require('./aireport.js');
  const LIMIT = 30; // the same limit as DFStored.aiAnswers
  const KEEP = ['verified', 'notes', 'abstain'];

  // The key: the tab and its site, the question and every piece of evidence with the page text around
  // it (DFAIReport.caseKey), the explanation level and the engines to ask, in order. The evidence names
  // the element, so a different element with different facts never shares an answer.
  function key({ tabId, origin, task, engines }) {
    return [tabId, origin, Report.caseKey(task), task.level || 'beginner', engines.join('>')].join('|');
  }

  // The site part of the key: an address's origin, or '' for one that has none.
  function origin(url) {
    try {
      const o = new URL(url).origin;
      return o === 'null' ? '' : o;
    } catch (_) {
      return '';
    }
  }

  const keeps = (verdict) => KEEP.includes(verdict);

  // The store after one answer. The oldest go past the limit.
  function put(store, k, entry, limit = LIMIT) {
    const out = { ...store, [k]: entry };
    const keys = Object.keys(out).sort((a, b) => out[b].at - out[a].at);
    for (const x of keys.slice(limit)) delete out[x];
    return out;
  }

  // The store without one tab's answers; the same store when that tab had none.
  function dropTab(store, tabId) {
    const out = {};
    let dropped = false;
    for (const [k, e] of Object.entries(store)) {
      if (e.tabId !== tabId) out[k] = e;
      else dropped = true;
    }
    return dropped ? out : store;
  }

  return { LIMIT, KEEP, key, origin, keeps, put, dropTab };
})();
if (typeof module !== 'undefined') module.exports = DFAICache;
