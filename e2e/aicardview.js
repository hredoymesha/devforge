// Opens the answer card on the CSS tab's "color" row and checks a pasted reply, so the a11y and layout
// sweeps see the card with claims, marks and a verdict. Runs in the panel; the selected element must have
// an author rule that sets color. stage 'checks' also opens the Checks list and presses 👍.
// where opens the card somewhere else, on the tab that is showing:
//   'audit'    the first issue in the Audit tab's accessibility results
//   'security' the first finding in the Security tab's findings list (after a scan)
//   'perf'     the first Explain button under the Perf tab's vitals
//   'guide'    a question asked in the Guide tab
//   'ai'       a question about the selected element in the AI tab's Ask on this device
async function openAnswerCard(opts) {
  const { stage, where = 'css' } = typeof opts === 'string' ? { stage: opts } : opts;
  const wait = async (f) => {
    for (let i = 0; i < 80 && !f(); i++) await new Promise((r) => setTimeout(r, 100));
    return f();
  };
  const OPEN = {
    css: '#view .css-explain[aria-label="Explain color"]',
    audit: '#view .audit-issues button[aria-expanded]',
    security: '#view .sec-finding button[aria-label^="Explain in plain words"]',
    perf: '#view .perf-explain button',
    guide: '#guide-q',
    ai: '#ai-ask-q',
  };
  const explain = await wait(() => document.querySelector(OPEN[where]));
  if (!explain) throw new Error('nothing to open the answer card with: ' + OPEN[where] + ' | ' + document.querySelector('#view').innerText.slice(0, 600));
  if (where === 'guide' || where === 'ai') {
    explain.value = where === 'ai' ? 'Why is this element this colour?' : 'Where can I edit cookies?';
    explain.form.requestSubmit();
  } else {
    const box = explain.closest('details');
    if (box) box.open = true;
    explain.click();
  }
  const card = await wait(() => document.querySelector('.ai-card .ai-facts .ai-headline') && document.querySelector('.ai-card'));
  if (!card) throw new Error('the answer card did not open (' + where + ')');
  let reply;
  if (where !== 'css') {
    reply = { headline: card.querySelector('.ai-facts .ai-headline').textContent, claims: [{ text: 'Fix it on the element the audit names.', kind: 'advice', evidence: [] }] };
  } else {
    const task = await DFAIEvidence.css(DF.state.h, 'color');
    reply = {
      headline: 'The text colour is ' + task.evidence[0].text.split(': ').pop() + '.',
      claims: [
        { text: 'The winning declaration sets it.', kind: 'fact', evidence: ['E2'] },
        { text: 'A more specific selector would override it.', kind: 'advice', evidence: [] },
      ],
    };
  }
  const button = (box, label) => [...card.querySelectorAll(box + ' button')].find((b) => b.textContent === label);
  button('.ai-buttons', 'Send to chat').click();
  card.querySelector('.ai-chat textarea').value = JSON.stringify(reply);
  button('.ai-chat', 'Check reply').click();
  if (!(await wait(() => button('.ai-buttons', 'Checks')))) throw new Error('the pasted reply was not checked');
  if (stage === 'checks') {
    button('.ai-buttons', 'Checks').click();
    // Also press 👍, so the sweeps see a vote button in its pressed colours.
    // The vote is stored, so a later sweep finds it pressed already; a second click would take it back.
    const up = card.querySelector('.ai-buttons button[aria-label="Good answer"]');
    if (up.getAttribute('aria-pressed') !== 'true') up.click();
    if (!(await wait(() => card.querySelector('.ai-buttons button[aria-label="Good answer"][aria-pressed="true"]')))) throw new Error('the vote did not stick');
  }
  return card.querySelector('.ai-verdict').textContent;
}
module.exports = { openAnswerCard };
