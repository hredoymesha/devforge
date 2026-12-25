/*
 * Turns what a tab measured into an AI task (DFAITasks.build). Each adapter takes the same data the
 * tab shows, so the numbers in the task are the ones on screen: nothing here measures again or
 * rounds its own way. Only the CSS one asks the page, for the cascade of one property.
 */
const DFAIEvidence = {
  // The cascade of one property on a picked element, with its markup and the rules that set it.
  async css(h, property) {
    const [c, d] = await Promise.all([call('cascadeFor', h, property), call('describe', h)]);
    const rule = (r) => `${r.selector} { ${r.declaration} }`;
    const rules = [c.winner && c.winner.source === 'rule' ? c.winner : null, ...(c.others || [])].filter(Boolean);
    return DFAITasks.build('css', { ...c, page: { html: d.htmlPreview, css: rules.map(rule).join('\n') } });
  },
  // One issue from accessibilityAudit(); a contrast issue gets its fix colour computed.
  a11y: (issue) => DFAITasks.build('a11y', issue),
  // One finding from the Security tab's report.
  security: (finding) => DFAITasks.build('security', finding),
  // One metric ('lcp', 'inp', 'cls', 'fcp', 'ttfb' or 'loaf') from vitals(); null when it has no value yet.
  perf(vitals, metric) {
    const d = DFAITasks.fromVitals(vitals, metric);
    return d && DFAITasks.build('perf', d);
  },
  // The Compare tab's result: DFPageCompare.compare() and the screenshot difference, when there is one.
  compare: (result, pixels) => DFAITasks.build('compare', result, pixels),
  // A question typed in the Guide tab, answered from the tab cards that match it.
  guide: (question) => DFAITasks.build('guide', { question, cards: DFGuide.CARDS }),
  // A free question about the picked element (AI tab), with what Inspect reads for it now.
  async ask(h, question) {
    return DFAITasks.build('ask', { question, element: await call('describe', h) });
  },
  // The AI tab's ready-made questions about the whole page: what the Perf tab reads (vitals()) and the
  // Resource Timing records the Network tab reads (readResourceTimings() in network.js), both read now.
  pageperf: async () => DFAITasks.build('pageperf', await call('vitals')),
  network: async () => DFAITasks.build('network', { requests: await exec(readResourceTimings, []) }),
};
