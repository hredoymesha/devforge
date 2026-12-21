// Opens the answer card on the CSS tab's "color" row and checks a pasted reply, so the a11y and layout
// sweeps see the card with claims, marks and a verdict. Runs in the panel; the selected element must have
// an author rule that sets color. stage 'checks' also opens the Checks list and presses 👍.
// { stage, where: 'audit' } opens the card of the first issue in the Audit tab's accessibility results.
async function openAnswerCard(opts) {
  const { stage, where = 'css' } = typeof opts === 'string' ? { stage: opts } : opts;
  const wait = async (f) => {
    for (let i = 0; i < 80 && !f(); i++) await new Promise((r) => setTimeout(r, 100));
    return f();
  };
  const audit = where === 'audit';
  const explain = await wait(() => document.querySelector(audit ? '#view .audit-issues button[aria-expanded]' : '#view .css-explain[aria-label="Explain color"]'));
  if (!explain) throw new Error(audit ? 'no Explain button in the accessibility results' : 'no Explain button for color on the CSS tab');
  explain.click();
  const card = await wait(() => document.querySelector('.ai-card .ai-facts .ai-headline') && document.querySelector('.ai-card'));
  let reply;
  if (audit) {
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
